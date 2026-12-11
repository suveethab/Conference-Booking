const { URL } = require('node:url');
const { resolveActor, requireAdmin, mapUser } = require('../middleware/auth');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    const err = new Error('Invalid JSON request body.');
    err.statusCode = 400;
    throw err;
  }
}

/**
 * REST API Router exposing Room, Booking, Calendar, App Configuration,
 * Utilisation Report, Timer Function, Event Bus, and Booking Agent endpoints.
 */
function createApiHandler(services) {
  const {
    db,
    authService,
    appConfig,
    eventBus,
    roomService,
    bookingService,
    calendarService,
    agentService,
    timerFunction,
  } = services;

  return async function handleApiRequest(req, res) {
    const parsedUrl = new URL(req.url, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const method = req.method.toUpperCase();

    try {
      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'MeetingRooms API Gateway',
          timestamp: new Date().toISOString(),
        });
      }

      // ----------------- Authentication (Register / Login / Session) -----------------
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const result = authService.register(body);
        return sendJson(res, 201, result);
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const result = authService.login(body);
        return sendJson(res, 200, result);
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const actor = resolveActor(db, req.headers);
        return sendJson(res, 200, { user: actor });
      }

      // Users & active actor
      if (method === 'GET' && pathname === '/api/users') {
        const users = db.prepare('SELECT * FROM users ORDER BY role ASC, name ASC').all().map(mapUser);
        return sendJson(res, 200, { users });
      }

      const actor = resolveActor(db, req.headers);

      if (method === 'GET' && pathname === '/api/me') {
        return sendJson(res, 200, { user: actor });
      }

      // ----------------- M3: App Configuration & Feature Flags -----------------
      if (method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, appConfig.getStructured());
      }

      if (method === 'PUT' && pathname.startsWith('/api/config/flags/')) {
        requireAdmin(actor);
        const flagName = decodeURIComponent(pathname.replace('/api/config/flags/', ''));
        const body = await readJsonBody(req);
        const updated = appConfig.setFeatureFlag(flagName, body.enabled, actor.email);
        return sendJson(res, 200, { setting: updated });
      }

      if (method === 'PUT' && pathname.startsWith('/api/config/settings/')) {
        requireAdmin(actor);
        const settingKey = decodeURIComponent(pathname.replace('/api/config/settings/', ''));
        const body = await readJsonBody(req);
        const updated = appConfig.set(settingKey, body.value, actor.email);
        return sendJson(res, 200, { setting: updated });
      }

      // ----------------- M1 / M2: Room Service -----------------
      if (method === 'GET' && pathname === '/api/buildings') {
        return sendJson(res, 200, { buildings: roomService.listBuildings() });
      }

      if (method === 'POST' && pathname === '/api/buildings') {
        requireAdmin(actor);
        const body = await readJsonBody(req);
        const building = roomService.createBuilding(body);
        return sendJson(res, 201, { building });
      }

      if (method === 'GET' && pathname === '/api/floors') {
        const buildingId = parsedUrl.searchParams.get('buildingId');
        return sendJson(res, 200, { floors: roomService.listFloors(buildingId) });
      }

      if (method === 'POST' && pathname === '/api/floors') {
        requireAdmin(actor);
        const body = await readJsonBody(req);
        const floor = roomService.createFloor(body);
        return sendJson(res, 201, { floor });
      }

      if (method === 'GET' && pathname === '/api/equipment') {
        return sendJson(res, 200, { equipment: roomService.listEquipment() });
      }

      if (method === 'POST' && pathname === '/api/equipment') {
        requireAdmin(actor);
        const body = await readJsonBody(req);
        const item = roomService.createEquipment(body);
        return sendJson(res, 201, { equipment: item });
      }

      if (method === 'GET' && pathname === '/api/rooms') {
        const q = parsedUrl.searchParams;
        const rooms = roomService.searchRooms({
          minCapacity: q.get('minCapacity') ? Number(q.get('minCapacity')) : 1,
          equipment: q.get('equipment') || '',
          buildingId: q.get('buildingId') || null,
          floorId: q.get('floorId') || null,
          roomType: q.get('roomType') || null,
          startTime: q.get('startTime') || null,
          endTime: q.get('endTime') || null,
          onlyAvailable: q.get('onlyAvailable') === 'true',
          includeHotDesks:
            q.has('includeHotDesks') ? q.get('includeHotDesks') === 'true' : null,
          includeInactive: q.get('includeInactive') === 'true' && actor.role === 'FACILITY_ADMIN',
        });
        return sendJson(res, 200, {
          rooms,
          hotDeskEnabled: appConfig.isFeatureEnabled('HotDeskBooking'),
        });
      }

      if (method === 'POST' && pathname === '/api/rooms') {
        requireAdmin(actor);
        const body = await readJsonBody(req);
        const room = roomService.createRoom(body);
        return sendJson(res, 201, { room });
      }

      const roomDetailMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
      if (roomDetailMatch) {
        const roomId = decodeURIComponent(roomDetailMatch[1]);
        if (method === 'GET') {
          const room = roomService.getRoomById(roomId);
          if (!room) return sendJson(res, 404, { error: 'Room not found.' });
          return sendJson(res, 200, { room });
        }
        if (method === 'PUT') {
          requireAdmin(actor);
          const body = await readJsonBody(req);
          const room = roomService.updateRoom(roomId, body);
          return sendJson(res, 200, { room });
        }
      }

      // ----------------- M1 / M2: Booking Service -----------------
      if (method === 'GET' && pathname === '/api/bookings') {
        const q = parsedUrl.searchParams;
        const mineOnly = q.get('mine') === 'true' || actor.role !== 'FACILITY_ADMIN';
        const bookings = bookingService.listBookings({
          userId: q.get('userId') || (mineOnly ? actor.id : null),
          roomId: q.get('roomId') || null,
          status: q.get('status') || null,
          from: q.get('from') || null,
          to: q.get('to') || null,
        });
        return sendJson(res, 200, { bookings });
      }

      if (method === 'POST' && pathname === '/api/bookings') {
        const body = await readJsonBody(req);
        const targetUserId =
          actor.role === 'FACILITY_ADMIN' && body.userId ? body.userId : actor.id;
        const booking = bookingService.createBooking({
          roomId: body.roomId,
          userId: targetUserId,
          title: body.title,
          attendeesCount: body.attendeesCount,
          startTime: body.startTime,
          endTime: body.endTime,
        });
        const invites = calendarService.listInvites({ bookingId: booking.id });
        return sendJson(res, 201, { booking, calendarInvite: invites[0] || null });
      }

      if (method === 'POST' && pathname === '/api/bookings/recurring') {
        const body = await readJsonBody(req);
        const targetUserId =
          actor.role === 'FACILITY_ADMIN' && body.userId ? body.userId : actor.id;
        const result = bookingService.createRecurringBooking({
          roomId: body.roomId,
          userId: targetUserId,
          title: body.title,
          attendeesCount: body.attendeesCount,
          startTime: body.startTime,
          endTime: body.endTime,
          recurrence: body.recurrence,
        });
        return sendJson(res, 201, result);
      }

      const checkInMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/check-in$/);
      if (method === 'POST' && checkInMatch) {
        const bookingId = decodeURIComponent(checkInMatch[1]);
        const booking = bookingService.checkIn(bookingId, actor);
        return sendJson(res, 200, { booking });
      }

      const cancelMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const bookingId = decodeURIComponent(cancelMatch[1]);
        const body = await readJsonBody(req);
        const result = bookingService.cancelBooking(bookingId, actor, {
          cancelSeries: Boolean(body.cancelSeries),
        });
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/bookings/release-no-shows') {
        requireAdmin(actor);
        const result = bookingService.releaseNoShowBookings(new Date());
        return sendJson(res, 200, result);
      }

      // ----------------- M1: Utilisation Report -----------------
      if (method === 'GET' && pathname === '/api/reports/utilisation') {
        requireAdmin(actor);
        const q = parsedUrl.searchParams;
        const report = bookingService.getUtilisationReport({
          from: q.get('from') || null,
          to: q.get('to') || null,
          buildingId: q.get('buildingId') || null,
        });
        return sendJson(res, 200, { report });
      }

      // ----------------- M2: Calendar Service -----------------
      if (method === 'GET' && pathname === '/api/calendar/invites') {
        const q = parsedUrl.searchParams;
        const recipientEmail =
          actor.role === 'FACILITY_ADMIN' ? q.get('recipientEmail') || null : actor.email;
        const invites = calendarService.listInvites({
          bookingId: q.get('bookingId') || null,
          recipientEmail,
        });
        return sendJson(res, 200, { invites });
      }

      const icsMatch = pathname.match(/^\/api\/calendar\/invites\/([^/]+)\.ics$/);
      if (method === 'GET' && icsMatch) {
        const inviteId = decodeURIComponent(icsMatch[1]);
        const invite = calendarService.getInviteById(inviteId);
        if (!invite) return sendJson(res, 404, { error: 'Calendar invite not found.' });
        res.writeHead(200, {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': `attachment; filename="${invite.bookingId}.ics"`,
        });
        return res.end(invite.icsContent);
      }

      // ----------------- M2: Timer Function & Event Bus -----------------
      if (method === 'GET' && pathname === '/api/timer/runs') {
        requireAdmin(actor);
        return sendJson(res, 200, { runs: timerFunction.getRecentRuns(25) });
      }

      if (method === 'POST' && pathname === '/api/timer/run-now') {
        requireAdmin(actor);
        const run = timerFunction.runOnce('MANUAL', new Date());
        return sendJson(res, 200, { run });
      }

      if (method === 'GET' && pathname === '/api/events') {
        requireAdmin(actor);
        return sendJson(res, 200, { events: eventBus.getRecentEvents(40) });
      }

      // ----------------- M4: Natural Language Booking Agent -----------------
      if (method === 'POST' && pathname === '/api/agent/chat') {
        const body = await readJsonBody(req);
        const result = agentService.handlePrompt(body.prompt, actor, {
          referenceDate: body.referenceDate || null,
        });
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: `Route ${method} ${pathname} not found.` });
    } catch (err) {
      const status = err.statusCode || 500;
      const response = { error: err.message || 'Internal Server Error' };
      if (err.conflicts) {
        response.conflicts = err.conflicts;
      }
      return sendJson(res, status, response);
    }
  };
}

module.exports = { createApiHandler };
