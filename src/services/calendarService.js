const crypto = require('node:crypto');

/**
 * M2: Calendar Service.
 * Subscribes to BookingCreated (and BookingCancelled / BookingReleased) events
 * on the DomainEventBus, generates RFC 5545 (.ics) calendar invites, and stores
 * sent invites in the calendar_invites outbox table.
 */
class CalendarService {
  constructor(db, appConfig, eventBus) {
    this.db = db;
    this.appConfig = appConfig;
    this.eventBus = eventBus;
    this._unsubscribers = [];

    if (this.eventBus) {
      this._unsubscribers.push(
        this.eventBus.subscribe('BookingCreated', (event) => {
          this.sendInviteForBooking(event.payload.booking, 'REQUEST');
        })
      );
      this._unsubscribers.push(
        this.eventBus.subscribe('BookingCancelled', (event) => {
          this.sendInviteForBooking(event.payload.booking, 'CANCEL');
        })
      );
      this._unsubscribers.push(
        this.eventBus.subscribe('BookingReleased', (event) => {
          this.sendInviteForBooking(event.payload.booking, 'CANCEL', 'Released due to No-Show');
        })
      );
    }
  }

  dispose() {
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
  }

  sendInviteForBooking(booking, method = 'REQUEST', reason = null) {
    if (!booking) return null;

    const organizerEmail = String(
      this.appConfig.get('Calendar:OrganizerEmail', 'meetingrooms@gmail.com')
    );
    const domain = String(this.appConfig.get('Calendar:Domain', 'meetingrooms.local'));
    const icsUid = `${booking.id}@${domain}`;
    const subject =
      method === 'CANCEL'
        ? `Cancelled: ${booking.title} (${booking.roomName})${reason ? ` - ${reason}` : ''}`
        : `Meeting Room Confirmed: ${booking.title} (${booking.roomName})`;

    const icsContent = this.buildIcsPayload({
      booking,
      organizerEmail,
      icsUid,
      method,
      reason,
    });

    const id = `inv-${crypto.randomUUID().slice(0, 8)}`;
    const sentAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO calendar_invites (
          id, booking_id, recipient_email, organizer_email, method,
          subject, ics_uid, ics_content, status, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SENT', ?)`
      )
      .run(
        id,
        booking.id,
        booking.userEmail,
        organizerEmail,
        method,
        subject,
        icsUid,
        icsContent,
        sentAt
      );

    return this.getInviteById(id);
  }

  buildIcsPayload({ booking, organizerEmail, icsUid, method = 'REQUEST', reason = null }) {
    const toIcsDate = (iso) =>
      new Date(iso)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z');

    const dtStamp = toIcsDate(new Date().toISOString());
    const dtStart = toIcsDate(booking.startTime);
    const dtEnd = toIcsDate(booking.endTime);
    const location = `${booking.roomName} (${booking.roomCode}), ${booking.floorName}, ${booking.buildingName}`;
    const status = method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED';
    const description = reason
      ? `Booking ${booking.id} - ${reason}`
      : `Booked via MeetingRooms for ${booking.attendeesCount} attendee(s). Room Capacity: ${booking.roomCapacity}.`;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//MeetingRooms//Calendar Service//EN',
      `METHOD:${method}`,
      'BEGIN:VEVENT',
      `UID:${icsUid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${this._escapeIcs(booking.title)}`,
      `DESCRIPTION:${this._escapeIcs(description)}`,
      `LOCATION:${this._escapeIcs(location)}`,
      `ORGANIZER;CN="MeetingRooms":mailto:${organizerEmail}`,
      `ATTENDEE;CN="${this._escapeIcs(booking.userName)}";RSVP=TRUE:mailto:${booking.userEmail}`,
      `STATUS:${status}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ];

    return lines.join('\r\n');
  }

  listInvites({ bookingId = null, recipientEmail = null } = {}) {
    const conditions = [];
    const params = [];
    if (bookingId) {
      conditions.push('booking_id = ?');
      params.push(bookingId);
    }
    if (recipientEmail) {
      conditions.push('recipient_email = ?');
      params.push(recipientEmail);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM calendar_invites ${whereClause} ORDER BY sent_at DESC`)
      .all(...params);
    return rows.map((r) => this._mapInvite(r));
  }

  getInviteById(id) {
    const row = this.db.prepare('SELECT * FROM calendar_invites WHERE id = ?').get(id);
    return row ? this._mapInvite(row) : null;
  }

  _escapeIcs(text) {
    return String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  _mapInvite(row) {
    return {
      id: row.id,
      bookingId: row.booking_id,
      recipientEmail: row.recipient_email,
      organizerEmail: row.organizer_email,
      method: row.method,
      subject: row.subject,
      icsUid: row.ics_uid,
      icsContent: row.ics_content,
      status: row.status,
      sentAt: row.sent_at,
    };
  }
}

module.exports = { CalendarService };
