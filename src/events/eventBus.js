const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');

/**
 * M2: Domain Event Bus.
 * Coordinates loosely-coupled Room, Booking, Calendar, and Timer services,
 * persisting an audit log of all emitted events in SQLite.
 */
class DomainEventBus {
  constructor(db) {
    this.db = db;
    this.emitter = new EventEmitter();
  }

  subscribe(eventType, handler) {
    this.emitter.on(eventType, handler);
    return () => this.emitter.off(eventType, handler);
  }

  publish(eventType, payload) {
    const event = {
      id: crypto.randomUUID(),
      eventType,
      payload,
      createdAt: new Date().toISOString(),
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO event_logs (id, event_type, payload, created_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(event.id, event.eventType, JSON.stringify(payload), event.createdAt);
    }

    this.emitter.emit(eventType, event);
    return event;
  }

  getRecentEvents(limit = 50) {
    if (!this.db) return [];
    const rows = this.db
      .prepare('SELECT * FROM event_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit);
    return rows.map((r) => ({
      id: r.id,
      eventType: r.event_type,
      payload: JSON.parse(r.payload),
      createdAt: r.created_at,
    }));
  }
}

module.exports = { DomainEventBus };
