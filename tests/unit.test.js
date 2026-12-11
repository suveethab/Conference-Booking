const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db/database');
const { seedDatabase } = require('../src/db/seed');
const { DomainEventBus } = require('../src/events/eventBus');
const { AppConfigurationService } = require('../src/config/appConfiguration');
const { RoomService } = require('../src/services/roomService');
const { BookingService } = require('../src/services/bookingService');
const { CalendarService } = require('../src/services/calendarService');
const { BookingAgentService } = require('../src/services/bookingAgentService');
const { NoShowReleaseTimerFunction } = require('../src/functions/noShowReleaseTimer');

describe('MeetingRooms Core Services Unit Tests', () => {
  let db;
  let eventBus;
  let appConfig;
  let roomService;
  let bookingService;
  let calendarService;
  let agentService;
  let timerFn;
  let employee;

  beforeEach(() => {
    db = createDatabase(':memory:');
    eventBus = new DomainEventBus(db);
    appConfig = new AppConfigurationService(db, eventBus);
    seedDatabase(db);
    roomService = new RoomService(db, appConfig);
    bookingService = new BookingService(db, roomService, appConfig, eventBus);
    calendarService = new CalendarService(db, appConfig, eventBus);
    agentService = new BookingAgentService(roomService, bookingService, calendarService, appConfig);
    timerFn = new NoShowReleaseTimerFunction(db, bookingService, appConfig, eventBus);
    employee = db.prepare("SELECT * FROM users WHERE id = 'user-emp-1'").get();
  });

  afterEach(() => {
    calendarService.dispose();
    db.close();
  });

  it('M1: searches rooms by minimum capacity and required equipment', () => {
    const rooms = roomService.searchRooms({
      minCapacity: 6,
      equipment: ['Projector', 'Whiteboard'],
    });

    assert.ok(rooms.length >= 2);
    for (const r of rooms) {
      assert.ok(r.capacity >= 6);
      const eqNames = r.equipment.map((e) => e.name);
      assert.ok(eqNames.includes('Projector'));
      assert.ok(eqNames.includes('Whiteboard'));
    }
    // Krishna Sprint Room (cap 6) has no projector, so must be excluded
    assert.equal(rooms.some((r) => r.id === 'room-krishna'), false);
  });

  it('M1: detects booking clashes and allows back-to-back non-overlapping bookings', () => {
    const start1 = new Date(Date.now() + 2 * 24 * 3600 * 1000);
    start1.setHours(10, 0, 0, 0);
    const end1 = new Date(start1.getTime() + 60 * 60 * 1000);

    const bk1 = bookingService.createBooking({
      roomId: 'room-tunga',
      userId: employee.id,
      title: 'Design Sync',
      attendeesCount: 4,
      startTime: start1.toISOString(),
      endTime: end1.toISOString(),
    });
    assert.equal(bk1.status, 'CONFIRMED');

    // Overlapping slot (10:30 - 11:30) should throw 409
    const overlapStart = new Date(start1.getTime() + 30 * 60 * 1000);
    const overlapEnd = new Date(overlapStart.getTime() + 60 * 60 * 1000);
    assert.throws(
      () =>
        bookingService.createBooking({
          roomId: 'room-tunga',
          userId: employee.id,
          title: 'Clashing Meeting',
          attendeesCount: 3,
          startTime: overlapStart.toISOString(),
          endTime: overlapEnd.toISOString(),
        }),
      (err) => err.statusCode === 409 && Array.isArray(err.conflicts) && err.conflicts.length === 1
    );

    // Adjacent back-to-back slot (11:00 - 12:00) should succeed
    const adjacentEnd = new Date(end1.getTime() + 60 * 60 * 1000);
    const bk2 = bookingService.createBooking({
      roomId: 'room-tunga',
      userId: employee.id,
      title: 'Adjacent Meeting',
      attendeesCount: 4,
      startTime: end1.toISOString(),
      endTime: adjacentEnd.toISOString(),
    });
    assert.equal(bk2.status, 'CONFIRMED');
  });

  it('M1: creates recurring bookings and rolls back atomically on any occurrence clash', () => {
    const baseStart = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    baseStart.setHours(14, 0, 0, 0);
    const baseEnd = new Date(baseStart.getTime() + 60 * 60 * 1000);

    // Block occurrence #2 (next week)
    const week2Start = new Date(baseStart);
    week2Start.setDate(week2Start.getDate() + 7);
    const week2End = new Date(week2Start.getTime() + 60 * 60 * 1000);

    bookingService.createBooking({
      roomId: 'room-narmada',
      userId: employee.id,
      title: 'Existing Week 2 Blocker',
      attendeesCount: 5,
      startTime: week2Start.toISOString(),
      endTime: week2End.toISOString(),
    });

    // Attempting a 3-week series should fail atomically with 409
    assert.throws(
      () =>
        bookingService.createRecurringBooking({
          roomId: 'room-narmada',
          userId: employee.id,
          title: 'Weekly Standup',
          attendeesCount: 5,
          startTime: baseStart.toISOString(),
          endTime: baseEnd.toISOString(),
          recurrence: { frequency: 'WEEKLY', occurrencesCount: 3 },
        }),
      (err) => err.statusCode === 409 && err.conflicts.length === 1
    );

    // Verify occurrence #1 was NOT created
    const existing = bookingService.listBookings({
      roomId: 'room-narmada',
      from: baseStart.toISOString(),
      to: baseEnd.toISOString(),
    });
    assert.equal(existing.length, 0);

    // Now book a clean 3-week series on Tunga Conference
    const res = bookingService.createRecurringBooking({
      roomId: 'room-tunga',
      userId: employee.id,
      title: 'Weekly Engineering Sync',
      attendeesCount: 6,
      startTime: baseStart.toISOString(),
      endTime: baseEnd.toISOString(),
      recurrence: { frequency: 'WEEKLY', occurrencesCount: 3 },
    });
    assert.equal(res.bookings.length, 3);
    assert.equal(res.recurrence.frequency, 'WEEKLY');
  });

  it('M2: BookingCreated event triggers CalendarService .ics invite and Timer releases no-shows', () => {
    const start = new Date(Date.now() + 24 * 3600 * 1000);
    start.setHours(11, 0, 0, 0);
    const end = new Date(start.getTime() + 60 * 60 * 1000);

    const bk = bookingService.createBooking({
      roomId: 'room-tunga',
      userId: employee.id,
      title: 'Calendar Event Check',
      attendeesCount: 4,
      startTime: start.toISOString(),
      endTime: end.toISOString(),
    });

    const invites = calendarService.listInvites({ bookingId: bk.id });
    assert.equal(invites.length, 1);
    assert.equal(invites[0].method, 'REQUEST');
    assert.equal(invites[0].status, 'SENT');
    assert.match(invites[0].icsContent, /BEGIN:VCALENDAR/);
    assert.match(invites[0].icsContent, /SUMMARY:Calendar Event Check/);

    // Seeded overdue booking 'bk-seed-noshow' should be released by Timer Function
    const run = timerFn.runOnce('MANUAL', new Date());
    assert.equal(run.status, 'SUCCESS');
    assert.ok(run.releasedCount >= 1);
    assert.ok(run.releasedBookingIds.includes('bk-seed-noshow'));

    const released = bookingService.getBookingById('bk-seed-noshow');
    assert.equal(released.status, 'RELEASED_NO_SHOW');
  });

  it('M3: Hot-desk feature flag gates hot-desk search and booking via App Configuration', () => {
    assert.equal(appConfig.isFeatureEnabled('HotDeskBooking'), false);

    // Hot-desks excluded by default and rejected if requested
    assert.throws(
      () => roomService.searchRooms({ roomType: 'HOT_DESK' }),
      (err) => err.statusCode === 403
    );

    const start = new Date(Date.now() + 24 * 3600 * 1000);
    start.setHours(9, 0, 0, 0);
    const end = new Date(start.getTime() + 2 * 3600 * 1000);

    assert.throws(
      () =>
        bookingService.createBooking({
          roomId: 'desk-ta-01',
          userId: employee.id,
          title: 'Hot Desk Attempt',
          attendeesCount: 1,
          startTime: start.toISOString(),
          endTime: end.toISOString(),
        }),
      (err) => err.statusCode === 403
    );

    // Enable feature flag in App Configuration
    appConfig.setFeatureFlag('HotDeskBooking', true, 'priya.nair@gmail.com');
    assert.equal(appConfig.isFeatureEnabled('HotDeskBooking'), true);

    const desks = roomService.searchRooms({ roomType: 'HOT_DESK' });
    assert.ok(desks.length >= 3);

    const bookedDesk = bookingService.createBooking({
      roomId: 'desk-ta-01',
      userId: employee.id,
      title: 'Focus Desk',
      attendeesCount: 1,
      startTime: start.toISOString(),
      endTime: end.toISOString(),
    });
    assert.equal(bookedDesk.isHotDesk, true);
    assert.equal(bookedDesk.status, 'CONFIRMED');
  });

  it('M4: Agent handles "Book a room for 6 people tomorrow at 3 PM with a projector."', () => {
    const refNow = new Date(2026, 11, 4, 11, 0, 0, 0); // Dec 4, 2026 11:00 AM local
    const result = agentService.handlePrompt(
      'Book a room for 6 people tomorrow at 3 PM with a projector.',
      {
        id: employee.id,
        name: employee.name,
        email: employee.email,
        role: employee.role,
      },
      { referenceDate: refNow.toISOString() }
    );

    assert.equal(result.status, 'BOOKED');
    assert.ok(result.booking);
    assert.ok(result.matchedRoom.capacity >= 6);
    assert.ok(result.matchedRoom.equipment.some((e) => e.name === 'Projector'));
    assert.equal(result.matchedRoom.id, 'room-tunga'); // Best-fit 6-seater with Projector

    const bookedStart = new Date(result.booking.startTime);
    assert.equal(bookedStart.getFullYear(), 2026);
    assert.equal(bookedStart.getMonth(), 11);
    assert.equal(bookedStart.getDate(), 5);
    assert.equal(bookedStart.getHours(), 15);
    assert.equal(bookedStart.getMinutes(), 0);

    assert.ok(result.calendarInvite);
    assert.equal(result.calendarInvite.method, 'REQUEST');
    assert.equal(result.calendarInvite.status, 'SENT');
  });
});
