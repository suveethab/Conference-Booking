import { apiRequest } from '../../api.js';
import { state, formatDateTime, escapeHtml, showToast } from '../../state.js';
import { renderUtilisationReport } from '../../components/utilisationReport.js';
import { renderAdminConsole } from '../../components/adminConsole.js';
import { renderMyBookings } from '../../components/myBookings.js';

const ADMIN_TABS = [
  { id: 'overview', label: 'Admin Overview' },
  { id: 'report', label: 'Utilisation Report' },
  { id: 'admin', label: 'App Config, Timer & Inventory' },
  { id: 'bookings', label: 'All Campus Bookings & Invites' },
];

export async function renderAdminDashboard(container, { onConfigChanged } = {}) {
  const activeSubTab = ADMIN_TABS.some((t) => t.id === state.activeTab)
    ? state.activeTab
    : 'overview';
  state.activeTab = activeSubTab;

  container.innerHTML = `
    <div class="dashboard-banner admin-banner">
      <div>
        <div class="banner-eyebrow">FACILITY ADMIN CONTROL CENTER</div>
        <h1 class="banner-title">Campus Operations — ${escapeHtml(
          state.currentUser?.name || 'Facility Admin'
        )}</h1>
        <div class="muted">${escapeHtml(state.currentUser?.department || 'Workplace Operations')} &bull; ${escapeHtml(
    state.currentUser?.email || ''
  )}</div>
      </div>
      <div class="banner-actions">
        <button class="btn btn-primary btn-sm" id="bannerRunTimerBtn">Run No-Show Timer</button>
        <button class="btn btn-secondary btn-sm" data-adm-nav="report">Utilisation Report</button>
      </div>
    </div>

    <div class="subnav-tabs" id="adminSubNav">
      ${ADMIN_TABS.map(
        (t) =>
          `<button class="subnav-tab ${t.id === activeSubTab ? 'active' : ''}" data-tab="${
            t.id
          }">${escapeHtml(t.label)}</button>`
      ).join('')}
    </div>

    <div id="adminTabContent" style="margin-top:1rem;"></div>
  `;

  container.querySelector('#bannerRunTimerBtn').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/timer/run-now', { method: 'POST' });
      showToast(res.run.message, res.run.releasedCount > 0 ? 'success' : 'info');
      renderAdminDashboard(container, { onConfigChanged });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-adm-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.admNav;
      renderAdminDashboard(container, { onConfigChanged });
    });
  });

  container.querySelector('#adminSubNav').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    state.activeTab = btn.dataset.tab;
    renderAdminDashboard(container, { onConfigChanged });
  });

  const contentEl = container.querySelector('#adminTabContent');

  if (activeSubTab === 'report') {
    await renderUtilisationReport(contentEl);
  } else if (activeSubTab === 'admin') {
    await renderAdminConsole(contentEl, onConfigChanged);
  } else if (activeSubTab === 'bookings') {
    await renderMyBookings(contentEl);
  } else {
    await renderAdminOverview(contentEl, async () => {
      if (onConfigChanged) await onConfigChanged();
      renderAdminDashboard(container, { onConfigChanged });
    });
  }
}

async function renderAdminOverview(container, refreshDashboard) {
  container.innerHTML = `<div class="card muted">Loading facility operations metrics...</div>`;

  try {
    const [reportRes, configRes, timerRes, roomsRes] = await Promise.all([
      apiRequest('/api/reports/utilisation'),
      apiRequest('/api/config'),
      apiRequest('/api/timer/runs'),
      apiRequest('/api/rooms?includeHotDesks=true&includeInactive=true'),
    ]);

    const report = reportRes.report;
    const summary = report.summary;
    const flags = Object.entries(configRes.featureFlags || {});
    const timerRuns = timerRes.runs || [];
    const rooms = roomsRes.rooms || [];

    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Campus Utilisation</div>
          <div class="kpi-value">${summary.overallUtilisationPercent}%</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Total Campus Bookings</div>
          <div class="kpi-value">${summary.totalBookings}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">No-Show Releases</div>
          <div class="kpi-value">${summary.totalNoShows} <span class="muted" style="font-size:0.85rem;">(${summary.noShowRatePercent}%)</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Managed Rooms &amp; Desks</div>
          <div class="kpi-value">${rooms.length}</div>
        </div>
      </div>

      <div class="admin-grid">
        <div class="card">
          <div class="section-header">
            <div>
              <h2>Live Feature Flags (M3)</h2>
              <div class="muted">Toggle capabilities across the campus immediately</div>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:0.55rem;">
            ${flags
              .map(
                ([name, meta]) => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;padding:0.55rem;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
                  <div>
                    <strong>${escapeHtml(name)}</strong>
                    <div class="muted" style="font-size:0.76rem;">${escapeHtml(meta.description)}</div>
                  </div>
                  <button
                    class="btn btn-sm ${meta.value ? 'btn-success' : 'btn-secondary'} ov-toggle-flag"
                    data-flag="${escapeHtml(name)}"
                    data-next="${!meta.value}"
                  >
                    ${meta.value ? 'ENABLED' : 'DISABLED'}
                  </button>
                </div>`
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="section-header">
            <div>
              <h2>Building Utilisation &amp; Timer Status</h2>
              <div class="muted">Real-time occupancy by tower and latest no-show sweep</div>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Building</th><th>Rooms</th><th>Booked</th><th>Utilisation</th></tr>
              </thead>
              <tbody>
                ${report.byBuilding
                  .map(
                    (b) => `
                    <tr>
                      <td><strong>${escapeHtml(b.buildingName)}</strong></td>
                      <td>${b.roomCount}</td>
                      <td>${b.bookedHours}h</td>
                      <td><strong>${b.utilisationPercent}%</strong></td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div style="margin-top:0.85rem;padding:0.65rem;border-radius:8px;background:var(--surface-alt);border:1px solid var(--border);font-size:0.82rem;">
            <strong>Latest Timer Run:</strong>
            ${
              timerRuns[0]
                ? `${formatDateTime(timerRuns[0].ranAt)} — ${escapeHtml(timerRuns[0].message)}`
                : 'No runs recorded yet. Click "Run No-Show Timer" above.'
            }
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('.ov-toggle-flag').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const enabled = btn.dataset.next === 'true';
          await apiRequest(`/api/config/flags/${encodeURIComponent(btn.dataset.flag)}`, {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
          });
          showToast(`${btn.dataset.flag} set to ${enabled ? 'ENABLED' : 'DISABLED'}.`, 'success');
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
