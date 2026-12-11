const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, '..', '..', 'data', 'meetingrooms.db');

/**
 * Initialize SQLite database connection and apply schema migrations.
 * Supports ':memory:' for fast isolated unit/integration tests.
 */
function createDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  migrate(db);
  return db;
}

/**
 * Execute a callback inside an atomic SQLite transaction.
 */
function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {
      // ignore rollback errors if connection already rolled back
    }
    throw err;
  }
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('EMPLOYEE', 'FACILITY_ADMIN')),
      department TEXT NOT NULL DEFAULT 'Engineering',
      password_hash TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS buildings (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      address TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS floors (
      id TEXT PRIMARY KEY,
      building_id TEXT NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
      floor_number INTEGER NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (building_id, floor_number)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      capacity INTEGER NOT NULL CHECK (capacity >= 1),
      room_type TEXT NOT NULL CHECK (room_type IN ('CONFERENCE', 'HUDDLE', 'BOARDROOM', 'HOT_DESK')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS equipment (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS room_equipment (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      equipment_id TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
      PRIMARY KEY (room_id, equipment_id)
    );

    CREATE TABLE IF NOT EXISTS recurrences (
      id TEXT PRIMARY KEY,
      frequency TEXT NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
      interval_count INTEGER NOT NULL DEFAULT 1 CHECK (interval_count >= 1),
      days_of_week TEXT NOT NULL DEFAULT '[]',
      occurrences_count INTEGER NOT NULL CHECK (occurrences_count >= 1),
      end_date TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      recurrence_id TEXT REFERENCES recurrences(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      attendees_count INTEGER NOT NULL DEFAULT 1 CHECK (attendees_count >= 1),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'RELEASED_NO_SHOW', 'CANCELLED')),
      is_hot_desk INTEGER NOT NULL DEFAULT 0,
      checked_in_at TEXT,
      released_at TEXT,
      cancelled_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_room_time
      ON bookings (room_id, start_time, end_time, status);

    CREATE INDEX IF NOT EXISTS idx_bookings_user
      ON bookings (user_id, start_time);

    CREATE TABLE IF NOT EXISTS calendar_invites (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      organizer_email TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('REQUEST', 'CANCEL')),
      subject TEXT NOT NULL,
      ics_uid TEXT NOT NULL,
      ics_content TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('SENT', 'FAILED')),
      sent_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_configuration (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      value_type TEXT NOT NULL CHECK (value_type IN ('boolean', 'number', 'string')),
      category TEXT NOT NULL CHECK (category IN ('FEATURE_FLAG', 'SETTING')),
      description TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timer_runs (
      id TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('SCHEDULED', 'MANUAL')),
      ran_at TEXT NOT NULL,
      checked_count INTEGER NOT NULL DEFAULT 0,
      released_count INTEGER NOT NULL DEFAULT 0,
      released_booking_ids TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'SKIPPED', 'ERROR')),
      message TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS event_logs (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Ensure password_hash column exists on pre-existing databases
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((c) => c.name === 'password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT;');
  }
}

module.exports = {
  createDatabase,
  runInTransaction,
  DEFAULT_DB_PATH,
};
