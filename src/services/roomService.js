const crypto = require('node:crypto');

/**
 * M1 / M2: Room Service.
 * Owns Buildings, Floors, Rooms, Equipment, and capacity/equipment/availability search.
 */
class RoomService {
  constructor(db, appConfig) {
    this.db = db;
    this.appConfig = appConfig;
  }

  listBuildings() {
    return this.db
      .prepare(
        `SELECT b.*,
          (SELECT COUNT(*) FROM floors f WHERE f.building_id = b.id) AS floor_count,
          (SELECT COUNT(*) FROM rooms r JOIN floors f ON r.floor_id = f.id WHERE f.building_id = b.id AND r.is_active = 1) AS room_count
         FROM buildings b
         ORDER BY b.name ASC`
      )
      .all()
      .map((b) => ({
        id: b.id,
        name: b.name,
        code: b.code,
        address: b.address,
        timezone: b.timezone,
        floorCount: b.floor_count,
        roomCount: b.room_count,
        createdAt: b.created_at,
      }));
  }

  createBuilding({ name, code, address, timezone = 'Asia/Kolkata' }) {
    if (!name || !code || !address) {
      const err = new Error('Building name, code, and address are required.');
      err.statusCode = 400;
      throw err;
    }
    const id = `bldg-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO buildings (id, name, code, address, timezone, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, name.trim(), code.trim().toUpperCase(), address.trim(), timezone, now);
    } catch (e) {
      if (e.message.includes('UNIQUE')) {
        const err = new Error(`Building code '${code}' already exists.`);
        err.statusCode = 409;
        throw err;
      }
      throw e;
    }
    return this.listBuildings().find((b) => b.id === id);
  }

  listFloors(buildingId = null) {
    const query = buildingId
      ? `SELECT f.*, b.name AS building_name, b.code AS building_code
         FROM floors f JOIN buildings b ON f.building_id = b.id
         WHERE f.building_id = ?
         ORDER BY f.floor_number ASC`
      : `SELECT f.*, b.name AS building_name, b.code AS building_code
         FROM floors f JOIN buildings b ON f.building_id = b.id
         ORDER BY b.name ASC, f.floor_number ASC`;

    const rows = buildingId
      ? this.db.prepare(query).all(buildingId)
      : this.db.prepare(query).all();

    return rows.map((f) => ({
      id: f.id,
      buildingId: f.building_id,
      buildingName: f.building_name,
      buildingCode: f.building_code,
      floorNumber: f.floor_number,
      name: f.name,
      createdAt: f.created_at,
    }));
  }

  createFloor({ buildingId, floorNumber, name }) {
    if (!buildingId || floorNumber === undefined || !name) {
      const err = new Error('buildingId, floorNumber, and name are required.');
      err.statusCode = 400;
      throw err;
    }
    const building = this.db.prepare('SELECT id FROM buildings WHERE id = ?').get(buildingId);
    if (!building) {
      const err = new Error(`Building '${buildingId}' not found.`);
      err.statusCode = 404;
      throw err;
    }
    const id = `floor-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO floors (id, building_id, floor_number, name, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(id, buildingId, Number(floorNumber), name.trim(), now);
    } catch (e) {
      if (e.message.includes('UNIQUE')) {
        const err = new Error(`Floor ${floorNumber} already exists in this building.`);
        err.statusCode = 409;
        throw err;
      }
      throw e;
    }
    return this.listFloors(buildingId).find((f) => f.id === id);
  }

  listEquipment() {
    return this.db
      .prepare('SELECT * FROM equipment ORDER BY category ASC, name ASC')
      .all()
      .map((e) => ({
        id: e.id,
        name: e.name,
        category: e.category,
        description: e.description,
      }));
  }

  createEquipment({ name, category = 'General', description = '' }) {
    if (!name || !name.trim()) {
      const err = new Error('Equipment name is required.');
      err.statusCode = 400;
      throw err;
    }
    const id = `eq-${crypto.randomUUID().slice(0, 8)}`;
    try {
      this.db
        .prepare(
          `INSERT INTO equipment (id, name, category, description)
           VALUES (?, ?, ?, ?)`
        )
        .run(id, name.trim(), category.trim(), description.trim());
    } catch (e) {
      if (e.message.includes('UNIQUE')) {
        const err = new Error(`Equipment '${name}' already exists.`);
        err.statusCode = 409;
        throw err;
      }
      throw e;
    }
    return this.db.prepare('SELECT * FROM equipment WHERE id = ?').get(id);
  }

  getRoomById(roomId) {
    const row = this.db
      .prepare(
        `SELECT r.*, f.floor_number, f.name AS floor_name, f.building_id,
                b.name AS building_name, b.code AS building_code
         FROM rooms r
         JOIN floors f ON r.floor_id = f.id
         JOIN buildings b ON f.building_id = b.id
         WHERE r.id = ?`
      )
      .get(roomId);
    if (!row) return null;
    return this._hydrateRoom(row);
  }

  createRoom({ floorId, name, code, capacity, roomType = 'CONFERENCE', equipmentIds = [] }) {
    if (!floorId || !name || !code || !capacity) {
      const err = new Error('floorId, name, code, and capacity are required.');
      err.statusCode = 400;
      throw err;
    }
    const floor = this.db.prepare('SELECT id FROM floors WHERE id = ?').get(floorId);
    if (!floor) {
      const err = new Error(`Floor '${floorId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const allowedTypes = ['CONFERENCE', 'HUDDLE', 'BOARDROOM', 'HOT_DESK'];
    const normalizedType = String(roomType).toUpperCase();
    if (!allowedTypes.includes(normalizedType)) {
      const err = new Error(`Invalid roomType '${roomType}'.`);
      err.statusCode = 400;
      throw err;
    }

    const id = `${normalizedType === 'HOT_DESK' ? 'desk' : 'room'}-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    try {
      this.db
        .prepare(
          `INSERT INTO rooms (id, floor_id, name, code, capacity, room_type, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(id, floorId, name.trim(), code.trim().toUpperCase(), Number(capacity), normalizedType, now);
    } catch (e) {
      if (e.message.includes('UNIQUE')) {
        const err = new Error(`Room code '${code}' already exists.`);
        err.statusCode = 409;
        throw err;
      }
      throw e;
    }

    if (Array.isArray(equipmentIds) && equipmentIds.length > 0) {
      const insertEq = this.db.prepare(
        `INSERT OR IGNORE INTO room_equipment (room_id, equipment_id, quantity) VALUES (?, ?, 1)`
      );
      for (const eqId of equipmentIds) {
        insertEq.run(id, eqId);
      }
    }

    return this.getRoomById(id);
  }

  updateRoom(roomId, updates) {
    const existing = this.getRoomById(roomId);
    if (!existing) {
      const err = new Error(`Room '${roomId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const name = updates.name !== undefined ? String(updates.name).trim() : existing.name;
    const capacity = updates.capacity !== undefined ? Number(updates.capacity) : existing.capacity;
    const roomType = updates.roomType !== undefined ? String(updates.roomType).toUpperCase() : existing.roomType;
    const isActive = updates.isActive !== undefined ? (updates.isActive ? 1 : 0) : (existing.isActive ? 1 : 0);

    this.db
      .prepare(
        `UPDATE rooms SET name = ?, capacity = ?, room_type = ?, is_active = ? WHERE id = ?`
      )
      .run(name, capacity, roomType, isActive, roomId);

    if (Array.isArray(updates.equipmentIds)) {
      this.db.prepare('DELETE FROM room_equipment WHERE room_id = ?').run(roomId);
      const insertEq = this.db.prepare(
        `INSERT OR IGNORE INTO room_equipment (room_id, equipment_id, quantity) VALUES (?, ?, 1)`
      );
      for (const eqId of updates.equipmentIds) {
        insertEq.run(roomId, eqId);
      }
    }

    return this.getRoomById(roomId);
  }

  /**
   * M1 & M3: Search rooms by capacity, required equipment, building/floor,
   * room type / hot-desk feature flag, and optional time window availability.
   */
  searchRooms({
    minCapacity = 1,
    equipment = [],
    buildingId = null,
    floorId = null,
    roomType = null,
    startTime = null,
    endTime = null,
    onlyAvailable = false,
    includeHotDesks = null,
    includeInactive = false,
  } = {}) {
    const hotDeskEnabled = this.appConfig.isFeatureEnabled('HotDeskBooking');

    if (roomType && String(roomType).toUpperCase() === 'HOT_DESK' && !hotDeskEnabled) {
      const err = new Error('Hot-desk booking is currently disabled (FeatureFlags:HotDeskBooking = false).');
      err.statusCode = 403;
      throw err;
    }

    const effectiveIncludeHotDesks =
      includeHotDesks === null ? hotDeskEnabled : Boolean(includeHotDesks) && hotDeskEnabled;

    const conditions = [];
    const params = [];

    if (!includeInactive) {
      conditions.push('r.is_active = 1');
    }
    if (minCapacity && Number(minCapacity) > 0) {
      conditions.push('r.capacity >= ?');
      params.push(Number(minCapacity));
    }
    if (buildingId) {
      conditions.push('f.building_id = ?');
      params.push(buildingId);
    }
    if (floorId) {
      conditions.push('r.floor_id = ?');
      params.push(floorId);
    }
    if (roomType) {
      conditions.push('r.room_type = ?');
      params.push(String(roomType).toUpperCase());
    } else if (!effectiveIncludeHotDesks) {
      conditions.push("r.room_type != 'HOT_DESK'");
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT r.*, f.floor_number, f.name AS floor_name, f.building_id,
                b.name AS building_name, b.code AS building_code
         FROM rooms r
         JOIN floors f ON r.floor_id = f.id
         JOIN buildings b ON f.building_id = b.id
         ${whereClause}
         ORDER BY r.capacity ASC, r.name ASC`
      )
      .all(...params);

    let rooms = rows.map((row) => this._hydrateRoom(row));

    // Filter by ALL requested equipment items (matches by name or id, case-insensitive)
    const requiredEq = Array.isArray(equipment)
      ? equipment.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : String(equipment || '')
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);

    if (requiredEq.length > 0) {
      rooms = rooms.filter((room) =>
        requiredEq.every((req) =>
          room.equipment.some(
            (eq) =>
              eq.id.toLowerCase() === req ||
              eq.name.toLowerCase() === req ||
              eq.name.toLowerCase().includes(req)
          )
        )
      );
    }

    // Check availability if time window is provided
    if (startTime && endTime) {
      const startIso = new Date(startTime).toISOString();
      const endIso = new Date(endTime).toISOString();

      const clashStmt = this.db.prepare(
        `SELECT b.id, b.title, b.start_time, b.end_time, b.status, u.name AS organizer_name
         FROM bookings b
         JOIN users u ON b.user_id = u.id
         WHERE b.room_id = ?
           AND b.status IN ('CONFIRMED', 'CHECKED_IN')
           AND b.start_time < ?
           AND b.end_time > ?
         ORDER BY b.start_time ASC`
      );

      rooms = rooms.map((room) => {
        const conflicts = clashStmt.all(room.id, endIso, startIso).map((c) => ({
          id: c.id,
          title: c.title,
          startTime: c.start_time,
          endTime: c.end_time,
          status: c.status,
          organizerName: c.organizer_name,
        }));
        return {
          ...room,
          isAvailable: conflicts.length === 0,
          conflicts,
        };
      });

      if (onlyAvailable) {
        rooms = rooms.filter((r) => r.isAvailable);
      }
    }

    return rooms;
  }

  _hydrateRoom(row) {
    const eqRows = this.db
      .prepare(
        `SELECT e.id, e.name, e.category, e.description, re.quantity
         FROM room_equipment re
         JOIN equipment e ON re.equipment_id = e.id
         WHERE re.room_id = ?
         ORDER BY e.name ASC`
      )
      .all(row.id);

    return {
      id: row.id,
      floorId: row.floor_id,
      floorNumber: row.floor_number,
      floorName: row.floor_name,
      buildingId: row.building_id,
      buildingName: row.building_name,
      buildingCode: row.building_code,
      name: row.name,
      code: row.code,
      capacity: row.capacity,
      roomType: row.room_type,
      isHotDesk: row.room_type === 'HOT_DESK',
      isActive: Boolean(row.is_active),
      equipment: eqRows.map((e) => ({
        id: e.id,
        name: e.name,
        category: e.category,
        description: e.description,
        quantity: e.quantity,
      })),
      createdAt: row.created_at,
    };
  }
}

module.exports = { RoomService };
