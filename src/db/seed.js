const { createDatabase, runInTransaction } = require('./database');
const { AppConfigurationService } = require('../config/appConfiguration');
const { DomainEventBus } = require('../events/eventBus');
const { hashPassword } = require('../auth/password');

/**
 * Seed initial Buildings, Floors, Rooms, Equipment, Users, and sample Bookings
 * idempotently (only if no buildings exist yet).
 */
function seedDatabase(db, options = {}) {
  // Backfill demo passwords for any pre-existing seeded users lacking password_hash
  const missingPwUsers = db
    .prepare('SELECT id, role FROM users WHERE password_hash IS NULL')
    .all();
  if (missingPwUsers.length > 0) {
    const updatePw = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
    for (const u of missingPwUsers) {
      const defaultPw = u.role === 'FACILITY_ADMIN' ? 'admin123' : 'employee123';
      updatePw.run(hashPassword(defaultPw), u.id);
    }
  }

  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM buildings').get();
  if (existing.cnt > 0 && !options.force) {
    return { seeded: false, reason: 'Database already contains data.' };
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // Helper to create relative ISO timestamps around today
  const hoursFromNow = (hours) => new Date(now.getTime() + hours * 3600 * 1000).toISOString();
  const daysFromNowAt = (days, hour, minute = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };

  runInTransaction(db, () => {
    if (options.force) {
      db.exec(`
        DELETE FROM calendar_invites;
        DELETE FROM bookings;
        DELETE FROM recurrences;
        DELETE FROM room_equipment;
        DELETE FROM rooms;
        DELETE FROM floors;
        DELETE FROM buildings;
        DELETE FROM equipment;
        DELETE FROM users;
        DELETE FROM timer_runs;
        DELETE FROM event_logs;
      `);
    }

    // 1. Users (Employee + Facility Admin) with salted scrypt passwords
    const insertUser = db.prepare(
      `INSERT INTO users (id, name, email, role, department, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertUser.run('user-emp-1', 'Alice Menon', 'alice.menon@gmail.com', 'EMPLOYEE', 'Product Engineering', hashPassword('employee123'), nowIso);
    insertUser.run('user-emp-2', 'Vikram Rao', 'vikram.rao@gmail.com', 'EMPLOYEE', 'Cloud Architecture', hashPassword('employee123'), nowIso);
    insertUser.run('user-admin-1', 'Priya Nair', 'priya.nair@gmail.com', 'FACILITY_ADMIN', 'Workplace Operations', hashPassword('admin123'), nowIso);

    // 2. Buildings
    const insertBuilding = db.prepare(
      `INSERT INTO buildings (id, name, code, address, timezone, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    insertBuilding.run(
      'bldg-1',
      'Tech Park - Tower A',
      'BLR-TA',
      'Electronic City Phase 1, Bengaluru',
      'Asia/Kolkata',
      nowIso
    );
    insertBuilding.run(
      'bldg-2',
      'Innovation Hub - Tower B',
      'BLR-TB',
      'Sarjapur Road Campus, Bengaluru',
      'Asia/Kolkata',
      nowIso
    );

    // 3. Floors
    const insertFloor = db.prepare(
      `INSERT INTO floors (id, building_id, floor_number, name, created_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    insertFloor.run('floor-a1', 'bldg-1', 1, 'Floor 1 - Collaboration Zone', nowIso);
    insertFloor.run('floor-a2', 'bldg-1', 2, 'Floor 2 - Engineering Wing', nowIso);
    insertFloor.run('floor-a3', 'bldg-1', 3, 'Floor 3 - Executive Suite', nowIso);
    insertFloor.run('floor-b1', 'bldg-2', 1, 'Floor 1 - Design Studio', nowIso);
    insertFloor.run('floor-b2', 'bldg-2', 2, 'Floor 2 - Cloud Lab', nowIso);

    // 4. Equipment
    const insertEquipment = db.prepare(
      `INSERT INTO equipment (id, name, category, description)
       VALUES (?, ?, ?, ?)`
    );
    insertEquipment.run('eq-projector', 'Projector', 'AV', 'Full HD Laser Ceiling Projector with HDMI/Wireless');
    insertEquipment.run('eq-vc', 'Video Conferencing', 'AV', 'Polycom/Teams Room Camera & Speakerbar');
    insertEquipment.run('eq-whiteboard', 'Whiteboard', 'Collaboration', 'Magnetic Glass Whiteboard with Markers');
    insertEquipment.run('eq-tv', '4K Display', 'AV', '65-inch 4K Smart Presentation Display');
    insertEquipment.run('eq-mic', 'Conference Mic', 'Audio', '360-degree Table Array Microphone');
    insertEquipment.run('eq-dock', 'USB-C Dock', 'Desk', 'Dual-monitor USB-C Docking Station');

    // 5. Rooms (Conference Rooms, Huddle, Boardroom, Hot-Desks)
    const insertRoom = db.prepare(
      `INSERT INTO rooms (id, floor_id, name, code, capacity, room_type, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    );
    insertRoom.run('room-kaveri', 'floor-a1', 'Kaveri Huddle', 'TA-101', 4, 'HUDDLE', nowIso);
    insertRoom.run('room-tunga', 'floor-a2', 'Tunga Conference', 'TA-201', 6, 'CONFERENCE', nowIso);
    insertRoom.run('room-narmada', 'floor-a2', 'Narmada Studio', 'TA-202', 8, 'CONFERENCE', nowIso);
    insertRoom.run('room-godavari', 'floor-a3', 'Godavari Boardroom', 'TA-301', 16, 'BOARDROOM', nowIso);
    insertRoom.run('room-krishna', 'floor-b1', 'Krishna Sprint Room', 'TB-101', 6, 'CONFERENCE', nowIso);
    insertRoom.run('room-yamuna', 'floor-b2', 'Yamuna Townhall', 'TB-201', 24, 'BOARDROOM', nowIso);
    insertRoom.run('desk-ta-01', 'floor-a1', 'Hot-Desk A1', 'HD-TA-01', 1, 'HOT_DESK', nowIso);
    insertRoom.run('desk-ta-02', 'floor-a1', 'Hot-Desk A2', 'HD-TA-02', 1, 'HOT_DESK', nowIso);
    insertRoom.run('desk-tb-01', 'floor-b1', 'Hot-Desk B1', 'HD-TB-01', 1, 'HOT_DESK', nowIso);

    // 6. Room-Equipment mappings
    const insertRoomEq = db.prepare(
      `INSERT INTO room_equipment (room_id, equipment_id, quantity)
       VALUES (?, ?, ?)`
    );
    const mappings = [
      ['room-kaveri', 'eq-whiteboard', 1],
      ['room-kaveri', 'eq-tv', 1],

      ['room-tunga', 'eq-projector', 1],
      ['room-tunga', 'eq-whiteboard', 1],
      ['room-tunga', 'eq-mic', 1],

      ['room-narmada', 'eq-projector', 1],
      ['room-narmada', 'eq-vc', 1],
      ['room-narmada', 'eq-whiteboard', 1],

      ['room-godavari', 'eq-projector', 1],
      ['room-godavari', 'eq-vc', 1],
      ['room-godavari', 'eq-tv', 1],
      ['room-godavari', 'eq-mic', 2],
      ['room-godavari', 'eq-whiteboard', 1],

      ['room-krishna', 'eq-tv', 1],
      ['room-krishna', 'eq-whiteboard', 2],
      ['room-krishna', 'eq-vc', 1],

      ['room-yamuna', 'eq-projector', 2],
      ['room-yamuna', 'eq-vc', 1],
      ['room-yamuna', 'eq-mic', 4],

      ['desk-ta-01', 'eq-dock', 1],
      ['desk-ta-01', 'eq-tv', 1],
      ['desk-ta-02', 'eq-dock', 1],
      ['desk-tb-01', 'eq-dock', 1],
      ['desk-tb-01', 'eq-tv', 1],
    ];
    for (const [roomId, eqId, qty] of mappings) {
      insertRoomEq.run(roomId, eqId, qty);
    }

    // 7. Sample Bookings (checked-in past/current, upcoming, and one overdue no-show ready for release)
    const insertBooking = db.prepare(
      `INSERT INTO bookings (
         id, room_id, user_id, recurrence_id, title, attendees_count,
         start_time, end_time, status, is_hot_desk, checked_in_at, released_at, cancelled_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // Checked-in booking yesterday (populates utilisation report)
    insertBooking.run(
      'bk-seed-1',
      'room-narmada',
      'user-emp-1',
      null,
      'Architecture Review',
      6,
      daysFromNowAt(-1, 10, 0),
      daysFromNowAt(-1, 12, 0),
      'CHECKED_IN',
      0,
      daysFromNowAt(-1, 10, 4),
      null,
      null,
      daysFromNowAt(-2, 14, 0)
    );

    // Checked-in booking yesterday in Godavari Boardroom
    insertBooking.run(
      'bk-seed-2',
      'room-godavari',
      'user-emp-2',
      null,
      'Quarterly Roadmap Sync',
      12,
      daysFromNowAt(-1, 14, 0),
      daysFromNowAt(-1, 16, 30),
      'CHECKED_IN',
      0,
      daysFromNowAt(-1, 14, 2),
      null,
      null,
      daysFromNowAt(-2, 15, 0)
    );

    // Overdue un-checked-in booking (started 35 mins ago, ends in 55 mins) -> demonstrates Timer Function no-show release!
    insertBooking.run(
      'bk-seed-noshow',
      'room-kaveri',
      'user-emp-2',
      null,
      'Quick Design Catchup (Unattended)',
      3,
      hoursFromNow(-0.6),
      hoursFromNow(0.9),
      'CONFIRMED',
      0,
      null,
      null,
      null,
      hoursFromNow(-24)
    );

    // Upcoming confirmed booking for Alice
    insertBooking.run(
      'bk-seed-upcoming',
      'room-krishna',
      'user-emp-1',
      null,
      'Sprint Planning',
      5,
      daysFromNowAt(1, 10, 0),
      daysFromNowAt(1, 11, 30),
      'CONFIRMED',
      0,
      null,
      null,
      null,
      nowIso
    );
  });

  return { seeded: true };
}

if (require.main === module) {
  const db = createDatabase();
  const eventBus = new DomainEventBus(db);
  new AppConfigurationService(db, eventBus);
  const res = seedDatabase(db, { force: process.argv.includes('--force') });
  console.log('Seed result:', res);
  db.close();
}

module.exports = { seedDatabase };
