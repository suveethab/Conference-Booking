const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const { createApp } = require('../src/app');

/**
 * Dispatch a real Node http.IncomingMessage + http.ServerResponse through app.handleRequest
 * so HTTP routing, JSON body parsing, headers, and static serving are verified in-process.
 */
async function dispatchHttp(app, path, { method = 'GET', body = null, userId = 'user-emp-1', token = null } = {}) {
  const socket = new PassThrough();
  const req = new http.IncomingMessage(socket);
  req.method = method;
  req.url = path;
  req.headers = {
    'content-type': 'application/json',
  };
  if (token) {
    req.headers.authorization = `Bearer ${token}`;
  } else if (userId) {
    req.headers['x-user-id'] = userId;
  }

  if (body !== null) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    req.push(raw);
  }
  req.push(null);

  const res = new http.ServerResponse(req);
  const chunks = [];
  const capturedHeaders = {};
  const originalWriteHead = res.writeHead.bind(res);
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);

  return new Promise((resolve, reject) => {
    res.writeHead = (statusCode, reasonOrHeaders, maybeHeaders) => {
      const hdrs = typeof reasonOrHeaders === 'object' ? reasonOrHeaders : maybeHeaders;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          capturedHeaders[k.toLowerCase()] = v;
        }
      }
      return originalWriteHead(statusCode, reasonOrHeaders, maybeHeaders);
    };
    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      return originalWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      const result = originalEnd(chunk, encoding, cb);
      const rawText = Buffer.concat(chunks).toString('utf8');
      let data = rawText;
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        // non-JSON response (e.g. .ics or HTML)
      }
      resolve({
        status: res.statusCode,
        headers: { ...res.getHeaders(), ...capturedHeaders },
        text: rawText,
        data,
      });
      return result;
    };

    Promise.resolve(app.handleRequest(req, res)).catch(reject);
  });
}

describe('MeetingRooms HTTP API Integration Tests', () => {
  let app;

  beforeEach(() => {
    app = createApp({ dbPath: ':memory:', startTimer: false });
  });

  afterEach(() => {
    app.close();
  });

  const api = (path, opts) => dispatchHttp(app, path, opts);

  it('serves the web UI static assets and health check', async () => {
    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    const index = await api('/');
    assert.equal(index.status, 200);
    assert.match(index.text, /MeetingRooms/);

    const js = await api('/js/main.js');
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /javascript/);

    // Verify separate auth & role-dashboard folders are served
    for (const asset of [
      '/js/auth/loginPage.js',
      '/js/auth/registerPage.js',
      '/js/dashboards/employee/employeeDashboard.js',
      '/js/dashboards/admin/adminDashboard.js',
    ]) {
      const res = await api(asset);
      assert.equal(res.status, 200, `Expected 200 for ${asset}`);
    }
  });

  it('supports user registration, login, Bearer token auth, and role-separated access', async () => {
    // Register a new Employee
    const regEmp = await api('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Karthik Sharma',
        email: 'karthik.sharma@gmail.com',
        password: 'password123',
        role: 'EMPLOYEE',
        department: 'Platform',
      },
      userId: null,
    });
    assert.equal(regEmp.status, 201);
    assert.equal(regEmp.data.user.role, 'EMPLOYEE');
    assert.ok(regEmp.data.token);

    // Duplicate email rejected with 409
    const dupReg = await api('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Karthik Duplicate',
        email: 'karthik.sharma@gmail.com',
        password: 'password123',
      },
      userId: null,
    });
    assert.equal(dupReg.status, 409);

    // Register a new Facility Admin
    const regAdmin = await api('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Meera Iyer',
        email: 'meera.iyer@gmail.com',
        password: 'adminpassword',
        role: 'FACILITY_ADMIN',
        department: 'Facilities',
      },
      userId: null,
    });
    assert.equal(regAdmin.status, 201);
    assert.equal(regAdmin.data.user.role, 'FACILITY_ADMIN');

    // Wrong password returns 401
    const badLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice.menon@gmail.com', password: 'wrong' },
      userId: null,
    });
    assert.equal(badLogin.status, 401);

    // Seeded login works with Bearer token
    const goodLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice.menon@gmail.com', password: 'employee123' },
      userId: null,
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.user.role, 'EMPLOYEE');

    const meRes = await api('/api/auth/me', { token: goodLogin.data.token, userId: null });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.email, 'alice.menon@gmail.com');

    // Employee token cannot access admin report; Admin token can
    const empReport = await api('/api/reports/utilisation', {
      token: regEmp.data.token,
      userId: null,
    });
    assert.equal(empReport.status, 403);

    const adminReport = await api('/api/reports/utilisation', {
      token: regAdmin.data.token,
      userId: null,
    });
    assert.equal(adminReport.status, 200);
  });

  it('enforces Employee vs Facility Admin RBAC and supports M1/M2/M3/M4 end-to-end', async () => {
    // 1. Employee cannot flip Feature Flags or view Utilisation Report
    const forbiddenFlag = await api('/api/config/flags/HotDeskBooking', {
      method: 'PUT',
      body: { enabled: true },
      userId: 'user-emp-1',
    });
    assert.equal(forbiddenFlag.status, 403);

    const forbiddenReport = await api('/api/reports/utilisation', {
      userId: 'user-emp-1',
    });
    assert.equal(forbiddenReport.status, 403);

    // 2. Facility Admin enables HotDeskBooking flag & adjusts App Configuration setting
    const enableFlag = await api('/api/config/flags/HotDeskBooking', {
      method: 'PUT',
      body: { enabled: true },
      userId: 'user-admin-1',
    });
    assert.equal(enableFlag.status, 200);
    assert.equal(enableFlag.data.setting.value, true);

    const updateGrace = await api('/api/config/settings/Booking:NoShowGraceMinutes', {
      method: 'PUT',
      body: { value: 10 },
      userId: 'user-admin-1',
    });
    assert.equal(updateGrace.status, 200);
    assert.equal(updateGrace.data.setting.value, 10);

    // 3. Employee searches Hot-Desks now that flag is ON and books one
    const desksRes = await api('/api/rooms?roomType=HOT_DESK');
    assert.equal(desksRes.status, 200);
    assert.ok(desksRes.data.rooms.length >= 3);

    // 4. M4 Agent books a room for 6 people tomorrow at 3 PM with a projector
    const agentRes = await api('/api/agent/chat', {
      method: 'POST',
      body: {
        prompt: 'Book a room for 6 people tomorrow at 3 PM with a projector.',
      },
      userId: 'user-emp-1',
    });
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.data.status, 'BOOKED');
    assert.equal(agentRes.data.booking.roomId, 'room-tunga');
    assert.ok(agentRes.data.calendarInvite);

    // 5. Download generated .ics calendar invite (M2)
    const icsRes = await api(
      `/api/calendar/invites/${agentRes.data.calendarInvite.id}.ics`,
      { userId: 'user-emp-1' }
    );
    assert.equal(icsRes.status, 200);
    assert.match(icsRes.headers['content-type'], /text\/calendar/);
    assert.match(icsRes.text, /BEGIN:VCALENDAR/);
    assert.match(icsRes.text, /Tunga Conference/);

    // 6. Employee checks in to booking (M1)
    const checkInRes = await api(`/api/bookings/${agentRes.data.booking.id}/check-in`, {
      method: 'POST',
      userId: 'user-emp-1',
    });
    assert.equal(checkInRes.status, 200);
    assert.equal(checkInRes.data.booking.status, 'CHECKED_IN');

    // 7. Facility Admin runs Timer Function to release overdue no-show booking (M2)
    const timerRes = await api('/api/timer/run-now', {
      method: 'POST',
      userId: 'user-admin-1',
    });
    assert.equal(timerRes.status, 200);
    assert.ok(timerRes.data.run.releasedCount >= 1);

    // 8. Facility Admin checks Utilisation Report (M1)
    const reportRes = await api('/api/reports/utilisation', {
      userId: 'user-admin-1',
    });
    assert.equal(reportRes.status, 200);
    assert.ok(reportRes.data.report.summary.totalBookings >= 3);
    assert.ok(reportRes.data.report.summary.totalNoShows >= 1);
    assert.ok(reportRes.data.report.byBuilding.length >= 2);
  });
});
