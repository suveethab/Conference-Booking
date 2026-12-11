/**
 * M4: Natural-Language Booking Agent Service.
 * Handles requests such as:
 *   "Book a room for 6 people tomorrow at 3 PM with a projector."
 * Parses capacity, equipment, date/time, duration, hot-desk, and recurrence intents,
 * searches rooms via RoomService, creates bookings via BookingService (with clash detection),
 * and surfaces the resulting CalendarService .ics invite.
 */
class BookingAgentService {
  constructor(roomService, bookingService, calendarService, appConfig) {
    this.roomService = roomService;
    this.bookingService = bookingService;
    this.calendarService = calendarService;
    this.appConfig = appConfig;
  }

  /**
   * Process a natural-language user prompt as a given user actor.
   */
  handlePrompt(prompt, actor, options = {}) {
    if (!this.appConfig.isFeatureEnabled('AiBookingAgent')) {
      const err = new Error('AI Booking Agent is disabled by FeatureFlags:AiBookingAgent.');
      err.statusCode = 403;
      throw err;
    }

    const text = String(prompt || '').trim();
    if (!text) {
      const err = new Error('Please enter a request for the MeetingRooms Agent.');
      err.statusCode = 400;
      throw err;
    }

    const referenceNow = options.referenceDate ? new Date(options.referenceDate) : new Date();
    const parsed = this.parseNaturalLanguageRequest(text, referenceNow);
    const steps = [
      {
        step: 'Parse Intent & Entities',
        detail: `Intent=${parsed.intent}, Attendees=${parsed.attendeesCount}, Start=${parsed.startTimeLocalLabel}, Duration=${parsed.durationMinutes}m, Equipment=[${parsed.equipment.join(', ')}]${parsed.isHotDesk ? ', HotDesk=true' : ''}`,
      },
    ];

    if (parsed.intent === 'FIND_ROOMS') {
      return this._executeSearch(parsed, steps);
    }

    if (parsed.intent === 'LIST_MY_BOOKINGS') {
      const bookings = this.bookingService
        .listBookings({ userId: actor.id })
        .filter((b) => b.status === 'CONFIRMED' || b.status === 'CHECKED_IN');
      steps.push({
        step: 'Fetch User Bookings',
        detail: `Found ${bookings.length} active booking(s) for ${actor.name}.`,
      });
      return {
        status: 'INFO',
        message:
          bookings.length > 0
            ? `You have ${bookings.length} active booking(s).`
            : 'You currently have no active bookings.',
        parsed,
        steps,
        bookings,
      };
    }

    // Default: BOOK_ROOM
    return this._executeBooking(parsed, actor, steps);
  }

  parseNaturalLanguageRequest(text, referenceNow = new Date()) {
    const lower = text.toLowerCase();

    // 1. Intent detection
    let intent = 'BOOK_ROOM';
    if (/^(find|search|show|list|what rooms|which rooms|check availability)\b/i.test(lower)) {
      intent = 'FIND_ROOMS';
    } else if (/\b(my bookings|list bookings|show my reservations)\b/i.test(lower)) {
      intent = 'LIST_MY_BOOKINGS';
    }

    // 2. Hot-desk check
    const isHotDesk = /\bhot[\s-]?desk\b/i.test(lower);

    // 3. Attendees / capacity extraction
    let attendeesCount = isHotDesk ? 1 : 2;
    const capPatterns = [
      /\bfor\s+(\d+)\s*(?:people|persons|attendees|folks|members|guests|seats|pax)\b/i,
      /\b(\d+)\s*[-\s]?(?:people|person|seater|seat|attendee|pax)\b/i,
      /\bcapacity\s*(?:of\s*)?(\d+)\b/i,
    ];
    for (const pat of capPatterns) {
      const m = text.match(pat);
      if (m) {
        attendeesCount = Math.max(1, Number(m[1]));
        break;
      }
    }

    // 4. Equipment extraction against live catalog + common synonyms
    const catalogEquipment = this.roomService.listEquipment();
    const matchedEquipment = new Set();

    for (const eq of catalogEquipment) {
      const eqLower = eq.name.toLowerCase();
      if (lower.includes(eqLower)) {
        matchedEquipment.add(eq.name);
      }
    }

    const synonymMap = [
      { pattern: /\bprojector\b/i, name: 'Projector' },
      { pattern: /\bwhiteboard\b/i, name: 'Whiteboard' },
      { pattern: /\b(video\s*conferenc\w*|vc|zoom|teams|webcam)\b/i, name: 'Video Conferencing' },
      { pattern: /\b(4k|tv|display|monitor|screen)\b/i, name: '4K Display' },
      { pattern: /\b(mic|microphone|speakerphone)\b/i, name: 'Conference Mic' },
      { pattern: /\b(dock|usb-c)\b/i, name: 'USB-C Dock' },
    ];
    for (const syn of synonymMap) {
      if (syn.pattern.test(lower)) {
        matchedEquipment.add(syn.name);
      }
    }

    // 5. Date extraction (local date relative to referenceNow)
    const targetDate = this._extractDate(lower, referenceNow);

    // 6. Time & duration extraction
    const { hour, minute, durationMinutes } = this._extractTimeAndDuration(lower);

    const startDate = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      hour,
      minute,
      0,
      0
    );
    const endDate = new Date(startDate.getTime() + durationMinutes * 60 * 1000);

    // 7. Recurrence extraction
    let recurrence = null;
    const recMatch = lower.match(/\bevery\s+(day|daily|week|weekly|monday|tuesday|wednesday|thursday|friday)(?:\s+for\s+(\d+)\s+(?:days|weeks|times|occurrences))?/i);
    if (recMatch) {
      const unit = recMatch[1].toLowerCase();
      const count = recMatch[2] ? Math.min(12, Math.max(2, Number(recMatch[2]))) : 4;
      const frequency = unit === 'day' || unit === 'daily' ? 'DAILY' : 'WEEKLY';
      recurrence = { frequency, occurrencesCount: count };
    }

    // 8. Title extraction
    let title = null;
    const quoteMatch = text.match(/["']([^"']+)["']/);
    const aboutMatch = text.match(/\b(?:titled|called|for\s+a|about)\s+([a-zA-Z0-9\s-]{3,40})(?:$|\.|,|\bon\b|\bat\b|\bwith\b)/i);
    if (quoteMatch) {
      title = quoteMatch[1].trim();
    } else if (aboutMatch && !/^\d+\s+people/i.test(aboutMatch[1].trim())) {
      title = aboutMatch[1].trim();
    } else {
      const eqSuffix = matchedEquipment.size > 0 ? ` (${Array.from(matchedEquipment).join(', ')})` : '';
      title = isHotDesk
        ? `Hot-Desk Reservation`
        : `Team Meeting for ${attendeesCount}${eqSuffix}`;
    }

    return {
      intent,
      isHotDesk,
      attendeesCount,
      equipment: Array.from(matchedEquipment),
      startTime: startDate.toISOString(),
      endTime: endDate.toISOString(),
      startTimeLocalLabel: this._formatLocalDateTime(startDate),
      endTimeLocalLabel: this._formatLocalTime(endDate),
      durationMinutes,
      recurrence,
      title,
    };
  }

  _executeSearch(parsed, steps) {
    let availableRooms = [];
    try {
      availableRooms = this.roomService.searchRooms({
        minCapacity: parsed.attendeesCount,
        equipment: parsed.equipment,
        roomType: parsed.isHotDesk ? 'HOT_DESK' : null,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        onlyAvailable: true,
      });
    } catch (err) {
      return {
        status: 'BLOCKED',
        message: err.message,
        parsed,
        steps,
        rooms: [],
      };
    }

    steps.push({
      step: 'Search Room Service',
      detail: `Found ${availableRooms.length} available room(s) for ${parsed.attendeesCount}+ people at ${parsed.startTimeLocalLabel}.`,
    });

    return {
      status: availableRooms.length > 0 ? 'FOUND' : 'NO_MATCH',
      message:
        availableRooms.length > 0
          ? `Found ${availableRooms.length} available ${parsed.isHotDesk ? 'hot-desk(s)' : 'room(s)'} for ${parsed.attendeesCount} people on ${parsed.startTimeLocalLabel}.`
          : `No available rooms matched ${parsed.attendeesCount} people with [${parsed.equipment.join(', ') || 'any equipment'}] at ${parsed.startTimeLocalLabel}.`,
      parsed,
      steps,
      rooms: availableRooms,
    };
  }

  _executeBooking(parsed, actor, steps) {
    if (parsed.isHotDesk && !this.appConfig.isFeatureEnabled('HotDeskBooking')) {
      steps.push({
        step: 'Check Feature Flag',
        detail: 'FeatureFlags:HotDeskBooking is OFF.',
      });
      return {
        status: 'BLOCKED',
        message:
          'Hot-desk booking is currently disabled by Facility Admin (FeatureFlags:HotDeskBooking = false). Please enable it in App Configuration first.',
        parsed,
        steps,
      };
    }

    // 1. Search candidate rooms matching capacity, equipment, and time availability
    const allMatchingSpec = this.roomService.searchRooms({
      minCapacity: parsed.attendeesCount,
      equipment: parsed.equipment,
      roomType: parsed.isHotDesk ? 'HOT_DESK' : null,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      onlyAvailable: false,
    });

    const availableRooms = allMatchingSpec.filter((r) => r.isAvailable);

    steps.push({
      step: 'Search Room Service',
      detail: `${allMatchingSpec.length} room(s) match capacity >= ${parsed.attendeesCount} & equipment [${parsed.equipment.join(', ') || 'none'}]; ${availableRooms.length} available at ${parsed.startTimeLocalLabel}.`,
    });

    if (allMatchingSpec.length === 0) {
      return {
        status: 'NO_MATCH',
        message: `No configured room supports ${parsed.attendeesCount} people with [${parsed.equipment.join(', ') || 'standard setup'}]. Try reducing capacity or equipment requirements.`,
        parsed,
        steps,
      };
    }

    if (availableRooms.length === 0) {
      // Suggest closest alternative times
      const alternatives = this._findAlternativeSlots(parsed);
      steps.push({
        step: 'Resolve Clash & Find Alternatives',
        detail: `All matching rooms are booked at ${parsed.startTimeLocalLabel}. Found ${alternatives.length} nearby alternative slot(s).`,
      });
      return {
        status: 'CONFLICT_SUGGESTIONS',
        message: `All ${allMatchingSpec.length} matching room(s) are already booked at ${parsed.startTimeLocalLabel}.`,
        parsed,
        steps,
        alternatives,
      };
    }

    // Best-fit selection: smallest sufficient room (already sorted capacity ASC)
    const chosenRoom = availableRooms[0];
    steps.push({
      step: 'Select Best-Fit Room',
      detail: `Selected ${chosenRoom.name} (${chosenRoom.code}, capacity ${chosenRoom.capacity}, ${chosenRoom.buildingName}).`,
    });

    // 2. Book single or recurring
    let booking;
    let recurrenceResult = null;
    if (parsed.recurrence) {
      recurrenceResult = this.bookingService.createRecurringBooking({
        roomId: chosenRoom.id,
        userId: actor.id,
        title: parsed.title,
        attendeesCount: parsed.attendeesCount,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        recurrence: parsed.recurrence,
      });
      booking = recurrenceResult.bookings[0];
      steps.push({
        step: 'Create Recurring Bookings',
        detail: `Created ${recurrenceResult.bookings.length} ${parsed.recurrence.frequency} occurrences (Series ${recurrenceResult.recurrence.id}).`,
      });
    } else {
      booking = this.bookingService.createBooking({
        roomId: chosenRoom.id,
        userId: actor.id,
        title: parsed.title,
        attendeesCount: parsed.attendeesCount,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
      });
      steps.push({
        step: 'Create Booking (Clash-Checked)',
        detail: `Confirmed booking ${booking.id} in ${chosenRoom.name}.`,
      });
    }

    // 3. Retrieve Calendar Invite generated by BookingCreated event
    const invites = this.calendarService.listInvites({ bookingId: booking.id });
    const latestInvite = invites[0] || null;
    steps.push({
      step: 'Calendar Service Event',
      detail: latestInvite
        ? `BookingCreated event dispatched .ics invite ${latestInvite.id} to ${latestInvite.recipientEmail}.`
        : 'BookingCreated event emitted.',
    });

    const recurrenceNote = recurrenceResult
      ? ` (${recurrenceResult.bookings.length} recurring ${parsed.recurrence.frequency.toLowerCase()} occurrences)`
      : '';

    return {
      status: 'BOOKED',
      message: `Booked **${chosenRoom.name}** (${chosenRoom.code}, Capacity ${chosenRoom.capacity}) on ${chosenRoom.floorName}, ${chosenRoom.buildingName} for ${parsed.startTimeLocalLabel} – ${parsed.endTimeLocalLabel}${recurrenceNote}. A calendar invite (.ics) has been sent to ${actor.email}.`,
      parsed,
      steps,
      matchedRoom: chosenRoom,
      booking,
      bookings: recurrenceResult ? recurrenceResult.bookings : [booking],
      calendarInvite: latestInvite,
    };
  }

  _findAlternativeSlots(parsed) {
    const offsetsMinutes = [60, -60, 120, -120];
    const alternatives = [];
    const baseStart = new Date(parsed.startTime);
    const baseEnd = new Date(parsed.endTime);

    for (const offset of offsetsMinutes) {
      const altStart = new Date(baseStart.getTime() + offset * 60 * 1000);
      const altEnd = new Date(baseEnd.getTime() + offset * 60 * 1000);
      if (altStart.getHours() < 8 || altEnd.getHours() > 21) continue;

      const rooms = this.roomService.searchRooms({
        minCapacity: parsed.attendeesCount,
        equipment: parsed.equipment,
        roomType: parsed.isHotDesk ? 'HOT_DESK' : null,
        startTime: altStart.toISOString(),
        endTime: altEnd.toISOString(),
        onlyAvailable: true,
      });

      if (rooms.length > 0) {
        alternatives.push({
          startTime: altStart.toISOString(),
          endTime: altEnd.toISOString(),
          label: `${this._formatLocalDateTime(altStart)} – ${this._formatLocalTime(altEnd)}`,
          room: rooms[0],
        });
      }
    }
    return alternatives;
  }

  _extractDate(lower, referenceNow) {
    const result = new Date(
      referenceNow.getFullYear(),
      referenceNow.getMonth(),
      referenceNow.getDate()
    );

    if (/\bday after tomorrow\b/.test(lower)) {
      result.setDate(result.getDate() + 2);
      return result;
    }
    if (/\btomorrow\b/.test(lower)) {
      result.setDate(result.getDate() + 1);
      return result;
    }
    if (/\btoday\b/.test(lower)) {
      return result;
    }

    // ISO date YYYY-MM-DD
    const isoMatch = lower.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
    if (isoMatch) {
      return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    }

    // Weekday names
    const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    for (let i = 0; i < weekdays.length; i++) {
      const rx = new RegExp(`\\b(?:next\\s+|this\\s+|on\\s+)?${weekdays[i]}\\b`, 'i');
      if (rx.test(lower)) {
        const currentDay = result.getDay();
        let diff = (i - currentDay + 7) % 7;
        if (diff === 0 || /\bnext\s+/.test(lower)) {
          diff = diff === 0 ? 7 : diff;
        }
        result.setDate(result.getDate() + diff);
        return result;
      }
    }

    // Default: today if time is still in the future, else tomorrow
    return result;
  }

  _extractTimeAndDuration(lower) {
    const defaultDuration = Number(
      this.appConfig.get('Booking:DefaultDurationMinutes', 60)
    );

    let durationMinutes = defaultDuration;
    const durHourMatch = lower.match(/\bfor\s+(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
    const durMinMatch = lower.match(/\bfor\s+(\d+)\s*(?:minutes?|mins?)\b/i);
    if (durHourMatch) {
      durationMinutes = Math.round(Number(durHourMatch[1]) * 60);
    } else if (durMinMatch) {
      durationMinutes = Number(durMinMatch[1]);
    }

    // Match "at 3 PM", "3:30pm", "15:00"
    let hour = 10;
    let minute = 0;

    const time12Match = lower.match(/\b(?:at\s+|from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
    const time24Match = lower.match(/\b(?:at\s+|from\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/);

    if (time12Match) {
      hour = Number(time12Match[1]);
      minute = time12Match[2] ? Number(time12Match[2]) : 0;
      const meridiem = time12Match[3].toLowerCase();
      if (meridiem === 'pm' && hour < 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
    } else if (time24Match) {
      hour = Number(time24Match[1]);
      minute = Number(time24Match[2]);
    } else if (/\bnoon\b/.test(lower)) {
      hour = 12;
      minute = 0;
    } else if (/\bafternoon\b/.test(lower)) {
      hour = 14;
      minute = 0;
    } else if (/\bevening\b/.test(lower)) {
      hour = 17;
      minute = 0;
    }

    return { hour, minute, durationMinutes };
  }

  _formatLocalDateTime(date) {
    return date.toLocaleString('en-IN', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  _formatLocalTime(date) {
    return date.toLocaleTimeString('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
    });
  }
}

module.exports = { BookingAgentService };
