import { apiRequest } from '../../api.js';
import { state, formatDateTime, escapeHtml, showToast } from '../../state.js';
import { renderRoomSearch } from '../../components/roomSearch.js';
import { renderAgentChat } from '../../components/agentChat.js';
import { renderMyBookings } from '../../components/myBookings.js';

const EMPLOYEE_TABS = [
  { id: 'overview', label: 'Employee Overview' },
  { id: 'search', label: 'Find & Book Room' },
  { id: 'agent', label: 'AI Booking Agent' },
  { id: 'bookings', label: 'My Bookings & Invites' },
];

export async function renderEmployeeDashboard(container, { onConfigChanged } = {}) {
  const activeSubTab = EMPLOYEE_TABS.some((t) => t.id === state.activeTab)
    ? state.activeTab
    : 'overview';
  state.activeTab = activeSubTab;

  container.innerHTML = `
    <div class="dashboard-banner employee-banner">
      <div>
        <div class="banner-eyebrow">EMPLOYEE WORKSPACE</div>
        <h1 class="banner-title">Welcome, ${escapeHtml(state.currentUser?.name || 'Employee')}</h1>
        <div class="muted">${escapeHtml(state.currentUser?.department || 'Engineering')} &bull; ${escapeHtml(
    state.currentUser?.email || ''
  )}</div>
      </div>
      <div class="banner-actions">
        <button class="btn btn-primary btn-sm" data-emp-nav="search">+ Book a Room</button>
        <button class="btn btn-secondary btn-sm" data-emp-nav="agent">Ask AI Agent</button>
      </div>
    </div>

    <div class="subnav-tabs" id="employeeSubNav">
      ${EMPLOYEE_TABS.map(
        (t) =>
          `<button class="subnav-tab ${t.id === activeSubTab ? 'active' : ''}" data-tab="${
            t.id
          }">${escapeHtml(t.label)}</button>`
      ).join('')}
    </div>

    <div id="employeeTabContent" style="margin-top:1rem;"></div>
  `;

  container.querySelectorAll('[data-emp-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.empNav;
      renderEmployeeDashboard(container, { onConfigChanged });
    });
  });

  container.querySelector('#employeeSubNav').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    state.activeTab = btn.dataset.tab;
    renderEmployeeDashboard(container, { onConfigChanged });
  });

  const contentEl = container.querySelector('#employeeTabContent');

  if (activeSubTab === 'search') {
    await renderRoomSearch(contentEl, () => {});
  } else if (activeSubTab === 'agent') {
    renderAgentChat(contentEl, () => {});
  } else if (activeSubTab === 'bookings') {
    await renderMyBookings(contentEl);
  } else {
    await renderEmployeeOverview(contentEl, () =>
      renderEmployeeDashboard(container, { onConfigChanged })
    );
  }
}

async function renderEmployeeOverview(container, refreshDashboard) {
  container.innerHTML = `<div class="card muted">Loading your employee workspace...</div>`;

  try {
    const [bookingsRes, invitesRes, roomsRes] = await Promise.all([
      apiRequest('/api/bookings?mine=true'),
      apiRequest('/api/calendar/invites'),
      apiRequest('/api/rooms'),
    ]);

    const bookings = bookingsRes.bookings || [];
    const invites = invitesRes.invites || [];
    const rooms = roomsRes.rooms || [];

    const active = bookings.filter((b) => b.status === 'CONFIRMED' || b.status === 'CHECKED_IN');
    const checkedIn = bookings.filter((b) => b.status === 'CHECKED_IN');
    const inviteByBooking = new Map();
    for (const inv of invites) {
      if (!inviteByBooking.has(inv.bookingId)) inviteByBooking.set(inv.bookingId, inv);
    }

    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">My Active Bookings</div>
          <div class="kpi-value">${active.length}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Checked-In Meetings</div>
          <div class="kpi-value">${checkedIn.length}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Calendar Invites (.ics)</div>
          <div class="kpi-value">${invites.length}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Available Spaces Configured</div>
          <div class="kpi-value">${rooms.length}</div>
        </div>
      </div>

      <div class="admin-grid">
        <div class="card">
          <div class="section-header">
            <div>
              <h2>Quick AI Room Booking</h2>
              <div class="muted">Try the natural-language assistant directly from your dashboard</div>
            </div>
          </div>
          <form id="quickAgentForm" class="agent-prompt-box" style="margin-top:0;">
            <input
              id="quickAgentInput"
              type="text"
              value="Book a room for 6 people tomorrow at 3 PM with a projector."
              required
            />
            <button type="submit" class="btn btn-primary">Book via Agent</button>
          </form>
          <div id="quickAgentResult" style="margin-top:0.75rem;"></div>
        </div>

        <div class="card">
          <div class="section-header">
            <div>
              <h2>Upcoming Meetings &amp; Check-In</h2>
              <div class="muted">Check in on time to avoid automatic no-show release</div>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Meeting</th><th>Room</th><th>Time</th><th>Action</th></tr>
              </thead>
              <tbody>
                ${
                  active.length === 0
                    ? `<tr><td colspan="4" class="muted">No upcoming meetings. Book a room or ask the AI Agent!</td></tr>`
                    : active
                        .slice(0, 5)
                        .map((b) => {
                          const inv = inviteByBooking.get(b.id);
                          return `
                            <tr>
                              <td><strong>${escapeHtml(b.title)}</strong></td>
                              <td>${escapeHtml(b.roomName)}</td>
                              <td>${formatDateTime(b.startTime)}</td>
                              <td>
                                <div style="display:flex;gap:0.35rem;">
                                  ${
                                    b.status === 'CONFIRMED'
                                      ? `<button class="btn btn-success btn-sm quick-checkin-btn" data-id="${escapeHtml(
                                          b.id
                                        )}">Check In</button>`
                                      : `<span class="badge badge-CHECKED_IN">Checked In</span>`
                                  }
                                  ${
                                    inv
                                      ? `<a class="btn btn-secondary btn-sm" href="/api/calendar/invites/${escapeHtml(
                                          inv.id
                                        )}.ics">.ics</a>`
                                      : ''
                                  }
                                </div>
                              </td>
                            </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#quickAgentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = container.querySelector('#quickAgentInput').value;
      const resultBox = container.querySelector('#quickAgentResult');
      resultBox.innerHTML = `<div class="muted">Running agent...</div>`;
      try {
        const res = await apiRequest('/api/agent/chat', {
          method: 'POST',
          body: JSON.stringify({ prompt }),
        });
        resultBox.innerHTML = `<div class="alert ${
          res.status === 'BOOKED' ? 'alert-success' : 'alert-warning'
        }">${escapeHtml(res.message.replace(/\*\*/g, ''))}</div>`;
        if (res.status === 'BOOKED') {
          showToast('Room booked via Agent & invite sent!', 'success');
          setTimeout(refreshDashboard, 600);
        }
      } catch (err) {
        resultBox.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
      }
    });

    container.querySelectorAll('.quick-checkin-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/bookings/${btn.dataset.id}/check-in`, { method: 'POST' });
          showToast('Checked in successfully!', 'success');
          refreshDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
  }
}
