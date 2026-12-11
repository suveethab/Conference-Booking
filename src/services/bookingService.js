const crypto = require('node:crypto');
const { runInTransaction } = require('../db/database');

/**
 * M1 / M2 / M3: Booking Service.
 * Handles single & recurring bookings, strict clash detection, check-in,
 * no-show release, cancellation, and utilisation reporting.
 */
class BookingService {
  constructor(db, roomService, appConfig, eventBus) {
    this.db = db;
    this.roomService = roomService;
    this.appConfig = appConfig;
    this.eventBus = eventBus;
  }

  listBookings({ userId = null, roomId = null, status = null, from = null, to = null } = {}) {
    const conditions = [];
    const params = [];

    if (userId) {
      conditions.push('bk.user_id = ?');
      params.push(userId);
    }
    if (roomId) {
      conditions.push('bk.room_id = ?');
      params.push(roomId);
    }
    if (status) {
      conditions.push('bk.status = ?');
      params.push(status);
    }
    if (from) {
      conditions.push('bk.end_time > ?');
      params.push(new Date(from).toISOString());
    }
    if (to) {
      conditions.push('bk.start_time < ?');
      params.push(new Date(to).toISOString());
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT bk.*,
                r.name AS room_name, r.code AS room_code, r.capacity AS room_capacity, r.room_type,
                f.floor_number, f.name AS floor_name,
                bldg.id AS building_id, bldg.name AS building_name, bldg.code AS building_code,
                u.name AS user_name, u.email AS user_email, u.role AS user_role,
                rec.frequency AS recurrence_frequency, rec.occurrences_count AS recurrence_count
         FROM bookings bk
         JOIN rooms r ON bk.room_id = r.id
         JOIN floors f ON r.floor_id = f.id
         JOIN buildings bldg ON f.building_id = bldg.id
         JOIN users u ON bk.user_id = u.id
         LEFT JOIN recurrences rec ON bk.recurrence_id = rec.id
         ${whereClause}
         ORDER BY bk.start_time ASC`
      )
      .all(...params);

    return rows.map((row) => this._mapBookingRow(row));
  }

  getBookingById(bookingId) {
    const row = this.db
      .prepare(
        `SELECT bk.*,
                r.name AS room_name, r.code AS room_code, r.capacity AS room_capacity, r.room_type,
                f.floor_number, f.name AS floor_name,
                bldg.id AS building_id, bldg.name AS building_name, bldg.code AS building_code,
                u.name AS user_name, u.email AS user_email, u.role AS user_role,
                rec.frequency AS recurrence_frequency, rec.occurrences_count AS recurrence_count
         FROM bookings bk
         JOIN rooms r ON bk.room_id = r.id
         JOIN floors f ON r.floor_id = f.id
         JOIN buildings bldg ON f.building_id = bldg.id
         JOIN users u ON bk.user_id = u.id
         LEFT JOIN recurrences rec ON bk.recurrence_id = rec.id
         WHERE bk.id = ?`
      )
      .get(bookingId);
    return row ? this._mapBookingRow(row) : null;
  }

  findClashes(roomId, startIso, endIso) {
    return this.db
      .prepare(
        `SELECT bk.id, bk.title, bk.start_time, bk.end_time, bk.status, u.name AS organizer_name
         FROM bookings bk
         JOIN users u ON bk.user_id = u.id
         WHERE bk.room_id = ?
           AND bk.status IN ('CONFIRMED', 'CHECKED_IN')
           AND bk.start_time < ?
           AND bk.end_time > ?
         ORDER BY bk.start_time ASC`
      )
      .all(roomId, endIso, startIso)
      .map((c) => ({
        id: c.id,
        title: c.title,
        startTime: c.start_time,
        endTime: c.end_time,
        status: c.status,
        organizerName: c.organizer_name,
      }));
  }

  /**
   * Create a single booking with clash detection and BookingCreated event publication.
   */
  createBooking({ roomId, userId, title, attendeesCount = 1, startTime, endTime }) {
    const validated = this._validateBookingInput({
      roomId,
      userId,
      title,
      attendeesCount,
      startTime,
      endTime,
    });

    const bookingId = `bk-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    runInTransaction(this.db, () => {
      const clashes = this.findClashes(validated.room.id, validated.startIso, validated.endIso);
      if (clashes.length > 0) {
        const err = new Error(
          `Room '${validated.room.name}' is already booked during this time slot.`
        );
        err.statusCode = 409;
        err.conflicts = clashes;
        throw err;
      }

      this.db
        .prepare(
          `INSERT INTO bookings (
            id, room_id, user_id, recurrence_id, title, attendees_count,
            start_time, end_time, status, is_hot_desk, created_at
          ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 'CONFIRMED', ?, ?)`
        )
        .run(
          bookingId,
          validated.room.id,
          validated.user.id,
          validated.title,
          validated.attendeesCount,
          validated.startIso,
          validated.endIso,
          validated.room.isHotDesk ? 1 : 0,
          nowIso
        );
    });

    const created = this.getBookingById(bookingId);
    this._emitBookingCreated(created, validated.room);
    return created;
  }

  /**
   * M1: Create a recurring booking series with Recurrence entity & atomic clash detection.
   */
  createRecurringBooking({
    roomId,
    userId,
    title,
    attendeesCount = 1,
    startTime,
    endTime,
    recurrence,
  }) {
    if (!this.appConfig.isFeatureEnabled('RecurringBookings')) {
      const err = new Error('Recurring bookings are disabled by FeatureFlags:RecurringBookings.');
      err.statusCode = 403;
      throw err;
    }

    if (!recurrence || !recurrence.frequency) {
      const err = new Error('Recurrence configuration (frequency) is required.');
      err.statusCode = 400;
      throw err;
    }

    const validated = this._validateBookingInput({
      roomId,
      userId,
      title,
      attendeesCount,
      startTime,
      endTime,
    });

    const slots = this._generateRecurrenceSlots(
      new Date(validated.startIso),
      new Date(validated.endIso),
      recurrence
    );

    if (slots.length === 0) {
      const err = new Error('Recurrence rules produced zero occurrences.');
      err.statusCode = 400;
      throw err;
    }

    const recurrenceId = `rec-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const createdIds = [];

    runInTransaction(this.db, () => {
      const allClashes = [];
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const clashes = this.findClashes(validated.room.id, slot.startIso, slot.endIso);
        if (clashes.length > 0) {
          allClashes.push({
            occurrenceIndex: i + 1,
            startTime: slot.startIso,
            endTime: slot.endIso,
            conflicts: clashes,
          });
        }
      }

      if (allClashes.length > 0) {
        const err = new Error(
          `Recurring booking clashes on ${allClashes.length} of ${slots.length} occurrences.`
        );
        err.statusCode = 409;
        err.conflicts = allClashes;
        throw err;
      }

      this.db
        .prepare(
          `INSERT INTO recurrences (
            id, frequency, interval_count, days_of_week, occurrences_count, end_date, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          recurrenceId,
          String(recurrence.frequency).toUpperCase(),
          Number(recurrence.interval || 1),
          JSON.stringify(recurrence.daysOfWeek || []),
          slots.length,
          recurrence.endDate ? new Date(recurrence.endDate).toISOString() : null,
          validated.user.id,
          nowIso
        );

      const insertStmt = this.db.prepare(
        `INSERT INTO bookings (
          id, room_id, user_id, recurrence_id, title, attendees_count,
          start_time, end_time, status, is_hot_desk, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?)`
      );

      for (const slot of slots) {
        const bkId = `bk-${crypto.randomUUID().slice(0, 8)}`;
        insertStmt.run(
          bkId,
          validated.room.id,
          validated.user.id,
          recurrenceId,
          validated.title,
          validated.attendeesCount,
          slot.startIso,
          slot.endIso,
          validated.room.isHotDesk ? 1 : 0,
          nowIso
        );
        createdIds.push(bkId);
      }
    });

    const bookings = createdIds.map((id) => this.getBookingById(id));
    for (const bk of bookings) {
      this._emitBookingCreated(bk, validated.room);
    }

    const recurrenceRecord = this.db
      .prepare('SELECT * FROM recurrences WHERE id = ?')
      .get(recurrenceId);

    return {
      recurrence: {
        id: recurrenceRecord.id,
        frequency: recurrenceRecord.frequency,
        intervalCount: recurrenceRecord.interval_count,
        daysOfWeek: JSON.parse(recurrenceRecord.days_of_week),
        occurrencesCount: recurrenceRecord.occurrences_count,
        endDate: recurrenceRecord.end_date,
        createdBy: recurrenceRecord.created_by,
        createdAt: recurrenceRecord.created_at,
      },
      bookings,
    };
  }

  /**
   * Check in to a confirmed booking to prevent no-show auto-release.
   */
  checkIn(bookingId, actor) {
    const booking = this.getBookingById(bookingId);
    if (!booking) {
      const err = new Error(`Booking '${bookingId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    if (actor && actor.role !== 'FACILITY_ADMIN' && booking.userId !== actor.id) {
      const err = new Error('You can only check in to your own bookings.');
      err.statusCode = 403;
      throw err;
    }

    if (booking.status === 'CHECKED_IN') {
      return booking;
    }

    if (booking.status !== 'CONFIRMED') {
      const err = new Error(
        `Cannot check in because booking status is '${booking.status}'.`
      );
      err.statusCode = 409;
      throw err;
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bookings SET status = 'CHECKED_IN', checked_in_at = ? WHERE id = ?`
      )
      .run(nowIso, bookingId);

    const updated = this.getBookingById(bookingId);
    if (this.eventBus) {
      this.eventBus.publish('BookingCheckedIn', {
        bookingId: updated.id,
        roomId: updated.roomId,
        roomName: updated.roomName,
        userId: updated.userId,
        checkedInAt: nowIso,
      });
    }
    return updated;
  }

  /**
   * Cancel a single booking or an entire recurrence series.
   */
  cancelBooking(bookingId, actor, { cancelSeries = false } = {}) {
    const booking = this.getBookingById(bookingId);
    if (!booking) {
      const err = new Error(`Booking '${bookingId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    if (actor && actor.role !== 'FACILITY_ADMIN' && booking.userId !== actor.id) {
      const err = new Error('You can only cancel your own bookings.');
      err.statusCode = 403;
      throw err;
    }

    const nowIso = new Date().toISOString();
    let affectedIds = [];

    if (cancelSeries && booking.recurrenceId) {
      const rows = this.db
        .prepare(
          `SELECT id FROM bookings
           WHERE recurrence_id = ? AND status IN ('CONFIRMED', 'CHECKED_IN')`
        )
        .all(booking.recurrenceId);
      affectedIds = rows.map((r) => r.id);

      this.db
        .prepare(
          `UPDATE bookings
           SET status = 'CANCELLED', cancelled_at = ?
           WHERE recurrence_id = ? AND status IN ('CONFIRMED', 'CHECKED_IN')`
        )
        .run(nowIso, booking.recurrenceId);
    } else {
      if (booking.status === 'CANCELLED' || booking.status === 'RELEASED_NO_SHOW') {
        const err = new Error(`Booking is already '${booking.status}'.`);
        err.statusCode = 409;
        throw err;
      }
      affectedIds = [booking.id];
      this.db
        .prepare(`UPDATE bookings SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?`)
        .run(nowIso, booking.id);
    }

    const cancelled = affectedIds.map((id) => this.getBookingById(id));
    for (const bk of cancelled) {
      if (this.eventBus) {
        this.eventBus.publish('BookingCancelled', {
          booking: bk,
          cancelledBy: actor ? actor.id : 'system',
          cancelledAt: nowIso,
        });
      }
    }

    return {
      cancelledCount: cancelled.length,
      bookings: cancelled,
    };
  }

  /**
   * M1 / M2: Release un-checked-in bookings past startTime + NoShowGraceMinutes.
   */
  releaseNoShowBookings(nowDate = new Date()) {
    const graceMinutes = Number(this.appConfig.get('Booking:NoShowGraceMinutes', 15));
    const cutoffIso = new Date(nowDate.getTime() - graceMinutes * 60 * 1000).toISOString();
    const nowIso = nowDate.toISOString();

    const candidates = this.db
      .prepare(
        `SELECT id FROM bookings
         WHERE status = 'CONFIRMED'
           AND checked_in_at IS NULL
           AND start_time <= ?`
      )
      .all(cutoffIso);

    if (candidates.length === 0) {
      return {
        checkedAt: nowIso,
        graceMinutes,
        releasedCount: 0,
        releasedBookings: [],
      };
    }

    const updateStmt = this.db.prepare(
      `UPDATE bookings
       SET status = 'RELEASED_NO_SHOW', released_at = ?
       WHERE id = ? AND status = 'CONFIRMED'`
    );

    const releasedIds = [];
    runInTransaction(this.db, () => {
      for (const row of candidates) {
        const info = updateStmt.run(nowIso, row.id);
        if (info.changes > 0) {
          releasedIds.push(row.id);
        }
      }
    });

    const releasedBookings = releasedIds.map((id) => this.getBookingById(id));
    for (const bk of releasedBookings) {
      if (this.eventBus) {
        this.eventBus.publish('BookingReleased', {
          booking: bk,
          reason: 'NO_SHOW',
          graceMinutes,
          releasedAt: nowIso,
        });
      }
    }

    return {
      checkedAt: nowIso,
      graceMinutes,
      releasedCount: releasedBookings.length,
      releasedBookings,
    };
  }

  /**
   * M1: Utilisation report across buildings, rooms, and equipment.
   */
  getUtilisationReport({ from = null, to = null, buildingId = null } = {}) {
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const defaultTo = new Date(now.getTime() + 7 * 24 * 3600 * 1000);

    const fromDate = from ? new Date(from) : defaultFrom;
    const toDate = to ? new Date(to) : defaultTo;
    const fromIso = fromDate.toISOString();
    const toIso = toDate.toISOString();

    const startClock = String(this.appConfig.get('Booking:BusinessHoursStart', '08:00'));
    const endClock = String(this.appConfig.get('Booking:BusinessHoursEnd', '20:00'));
    const [sh, sm] = startClock.split(':').map(Number);
    const [eh, em] = endClock.split(':').map(Number);
    const dailyBusinessHours = Math.max(1, (eh * 60 + em - (sh * 60 + sm)) / 60);
    const spanDays = Math.max(1, Math.ceil((toDate - fromDate) / (24 * 3600 * 1000)));
    const availableHoursPerRoom = dailyBusinessHours * spanDays;

    const rooms = this.roomService.searchRooms({
      minCapacity: 1,
      buildingId,
      includeHotDesks: true,
    });

    const bookings = this.listBookings({ from: fromIso, to: toIso }).filter((b) =>
      buildingId ? b.buildingId === buildingId : true
    );

    const byRoom = rooms.map((room) => {
      const roomBookings = bookings.filter((b) => b.roomId === room.id);
      const activeOrCompleted = roomBookings.filter(
        (b) => b.status === 'CONFIRMED' || b.status === 'CHECKED_IN'
      );
      const noShows = roomBookings.filter((b) => b.status === 'RELEASED_NO_SHOW');
      const cancelled = roomBookings.filter((b) => b.status === 'CANCELLED');

      const bookedHours = activeOrCompleted.reduce((acc, b) => {
        const overlapStart = Math.max(new Date(b.startTime).getTime(), fromDate.getTime());
        const overlapEnd = Math.min(new Date(b.endTime).getTime(), toDate.getTime());
        return acc + Math.max(0, (overlapEnd - overlapStart) / 3600000);
      }, 0);

      const utilisationPercent = Math.min(
        100,
        Number(((bookedHours / availableHoursPerRoom) * 100).toFixed(1))
      );

      return {
        roomId: room.id,
        roomName: room.name,
        roomCode: room.code,
        roomType: room.roomType,
        capacity: room.capacity,
        buildingId: room.buildingId,
        buildingName: room.buildingName,
        floorName: room.floorName,
        totalBookings: roomBookings.length,
        confirmedOrCheckedIn: activeOrCompleted.length,
        checkedInCount: roomBookings.filter((b) => b.status === 'CHECKED_IN').length,
        noShowCount: noShows.length,
        cancelledCount: cancelled.length,
        bookedHours: Number(bookedHours.toFixed(2)),
        availableHours: Number(availableHoursPerRoom.toFixed(2)),
        utilisationPercent,
      };
    });

    // Aggregate by building
    const buildingMap = new Map();
    for (const r of byRoom) {
      if (!buildingMap.has(r.buildingId)) {
        buildingMap.set(r.buildingId, {
          buildingId: r.buildingId,
          buildingName: r.buildingName,
          roomCount: 0,
          totalBookings: 0,
          bookedHours: 0,
          availableHours: 0,
          noShowCount: 0,
        });
      }
      const entry = buildingMap.get(r.buildingId);
      entry.roomCount += 1;
      entry.totalBookings += r.totalBookings;
      entry.bookedHours += r.bookedHours;
      entry.availableHours += r.availableHours;
      entry.noShowCount += r.noShowCount;
    }

    const byBuilding = Array.from(buildingMap.values()).map((b) => ({
      ...b,
      bookedHours: Number(b.bookedHours.toFixed(2)),
      availableHours: Number(b.availableHours.toFixed(2)),
      utilisationPercent:
        b.availableHours > 0
          ? Math.min(100, Number(((b.bookedHours / b.availableHours) * 100).toFixed(1)))
          : 0,
    }));

    // Equipment demand across active bookings
    const eqDemandMap = new Map();
    for (const bk of bookings.filter((b) => b.status !== 'CANCELLED')) {
      const room = rooms.find((r) => r.id === bk.roomId);
      if (!room) continue;
      for (const eq of room.equipment) {
        eqDemandMap.set(eq.name, (eqDemandMap.get(eq.name) || 0) + 1);
      }
    }
    const equipmentDemand = Array.from(eqDemandMap.entries())
      .map(([name, bookingCount]) => ({ name, bookingCount }))
      .sort((a, b) => b.bookingCount - a.bookingCount);

    const totalBookings = bookings.length;
    const totalNoShows = bookings.filter((b) => b.status === 'RELEASED_NO_SHOW').length;
    const totalCheckedIn = bookings.filter((b) => b.status === 'CHECKED_IN').length;
    const totalBookedHours = Number(
      byRoom.reduce((sum, r) => sum + r.bookedHours, 0).toFixed(2)
    );
    const totalAvailableHours = Number(
      byRoom.reduce((sum, r) => sum + r.availableHours, 0).toFixed(2)
    );

    return {
      period: {
        from: fromIso,
        to: toIso,
        spanDays,
        businessHours: `${startClock}-${endClock}`,
      },
      summary: {
        totalRooms: byRoom.length,
        totalBookings,
        totalCheckedIn,
        totalNoShows,
        noShowRatePercent:
          totalBookings > 0 ? Number(((totalNoShows / totalBookings) * 100).toFixed(1)) : 0,
        totalBookedHours,
        totalAvailableHours,
        overallUtilisationPercent:
          totalAvailableHours > 0
            ? Math.min(100, Number(((totalBookedHours / totalAvailableHours) * 100).toFixed(1)))
            : 0,
      },
      byBuilding,
      byRoom,
      equipmentDemand,
    };
  }

  _validateBookingInput({ roomId, userId, title, attendeesCount, startTime, endTime }) {
    if (!roomId || !userId || !startTime || !endTime) {
      const err = new Error('roomId, userId, startTime, and endTime are required.');
      err.statusCode = 400;
      throw err;
    }

    const room = this.roomService.getRoomById(roomId);
    if (!room) {
      const err = new Error(`Room '${roomId}' not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (!room.isActive) {
      const err = new Error(`Room '${room.name}' is currently inactive.`);
      err.statusCode = 400;
      throw err;
    }

    // M3: Enforce Hot-Desk Feature Flag
    if (room.isHotDesk && !this.appConfig.isFeatureEnabled('HotDeskBooking')) {
      const err = new Error(
        'Hot-desk booking is currently disabled. Enable FeatureFlags:HotDeskBooking in App Configuration.'
      );
      err.statusCode = 403;
      throw err;
    }

    const user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) {
      const err = new Error(`User '${userId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const start = new Date(startTime);
    const end = new Date(endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      const err = new Error('Invalid startTime or endTime format.');
      err.statusCode = 400;
      throw err;
    }
    if (end <= start) {
      const err = new Error('endTime must be after startTime.');
      err.statusCode = 400;
      throw err;
    }

    const attendees = Number(attendeesCount || 1);
    if (!Number.isFinite(attendees) || attendees < 1) {
      const err = new Error('attendeesCount must be at least 1.');
      err.statusCode = 400;
      throw err;
    }
    if (attendees > room.capacity) {
      const err = new Error(
        `Attendees count (${attendees}) exceeds '${room.name}' capacity (${room.capacity}).`
      );
      err.statusCode = 400;
      throw err;
    }

    if (room.isHotDesk) {
      const maxHours = Number(this.appConfig.get('Booking:HotDeskMaxDurationHours', 8));
      const durationHours = (end - start) / 3600000;
      if (durationHours > maxHours) {
        const err = new Error(
          `Hot-desk booking duration (${durationHours.toFixed(1)}h) exceeds max allowed (${maxHours}h).`
        );
        err.statusCode = 400;
        throw err;
      }
    }

    const maxAdvanceDays = Number(this.appConfig.get('Booking:MaxAdvanceDays', 60));
    const maxAllowedDate = new Date(Date.now() + maxAdvanceDays * 24 * 3600 * 1000);
    if (start > maxAllowedDate) {
      const err = new Error(
        `Bookings cannot be made more than ${maxAdvanceDays} days in advance.`
      );
      err.statusCode = 400;
      throw err;
    }

    return {
      room,
      user,
      title: String(title || `${room.name} Meeting`).trim(),
      attendeesCount: attendees,
      startIso: start.toISOString(),
      endIso: end.toISOString(),
    };
  }

  _generateRecurrenceSlots(firstStart, firstEnd, recurrence) {
    const frequency = String(recurrence.frequency).toUpperCase();
    const interval = Math.max(1, Number(recurrence.interval || 1));
    const durationMs = firstEnd.getTime() - firstStart.getTime();
    const maxOccurrences = Math.min(52, Math.max(1, Number(recurrence.occurrencesCount || 4)));
    const endDate = recurrence.endDate ? new Date(recurrence.endDate) : null;
    const daysOfWeek = Array.isArray(recurrence.daysOfWeek)
      ? recurrence.daysOfWeek.map(Number)
      : [];

    const slots = [];

    if (frequency === 'WEEKLY' && daysOfWeek.length > 0) {
      // Iterate day by day from firstStart's week
      const cursor = new Date(firstStart);
      let safety = 0;
      while (slots.length < maxOccurrences && safety < 365) {
        safety += 1;
        const weeksDiff = Math.floor(
          (cursor.getTime() - firstStart.getTime()) / (7 * 24 * 3600 * 1000)
        );
        if (weeksDiff % interval === 0 && daysOfWeek.includes(cursor.getDay())) {
          const slotStart = new Date(cursor);
          const slotEnd = new Date(slotStart.getTime() + durationMs);
          if (endDate && slotStart > endDate) break;
          slots.push({
            startIso: slotStart.toISOString(),
            endIso: slotEnd.toISOString(),
          });
        }
        cursor.setDate(cursor.getDate() + 1);
      }
      return slots;
    }

    for (let i = 0; i < maxOccurrences; i++) {
      const slotStart = new Date(firstStart);
      if (frequency === 'DAILY') {
        slotStart.setDate(slotStart.getDate() + i * interval);
      } else if (frequency === 'WEEKLY') {
        slotStart.setDate(slotStart.getDate() + i * 7 * interval);
      } else if (frequency === 'MONTHLY') {
        slotStart.setMonth(slotStart.getMonth() + i * interval);
      } else {
        const err = new Error(`Unsupported recurrence frequency '${frequency}'.`);
        err.statusCode = 400;
        throw err;
      }

      if (endDate && slotStart > endDate) break;
      const slotEnd = new Date(slotStart.getTime() + durationMs);
      slots.push({
        startIso: slotStart.toISOString(),
        endIso: slotEnd.toISOString(),
      });
    }

    return slots;
  }

  _emitBookingCreated(booking, room) {
    if (!this.eventBus) return;
    this.eventBus.publish('BookingCreated', {
      booking,
      room,
      createdAt: booking.createdAt,
    });
  }

  _mapBookingRow(row) {
    return {
      id: row.id,
      roomId: row.room_id,
      roomName: row.room_name,
      roomCode: row.room_code,
      roomCapacity: row.room_capacity,
      roomType: row.room_type,
      floorNumber: row.floor_number,
      floorName: row.floor_name,
      buildingId: row.building_id,
      buildingName: row.building_name,
      buildingCode: row.building_code,
      userId: row.user_id,
      userName: row.user_name,
      userEmail: row.user_email,
      userRole: row.user_role,
      recurrenceId: row.recurrence_id,
      recurrenceFrequency: row.recurrence_frequency || null,
      recurrenceCount: row.recurrence_count || null,
      title: row.title,
      attendeesCount: row.attendees_count,
      startTime: row.start_time,
      endTime: row.end_time,
      status: row.status,
      isHotDesk: Boolean(row.is_hot_desk),
      checkedInAt: row.checked_in_at,
      releasedAt: row.released_at,
      cancelledAt: row.cancelled_at,
      createdAt: row.created_at,
    };
  }
}

module.exports = { BookingService };
