import { apiRequest } from '../api.js';
import { state, toLocalDateInput, escapeHtml, showToast } from '../state.js';

export async function renderUtilisationReport(container) {
  const now = new Date();
  const fromDefault = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const toDefault = new Date(now.getTime() + 7 * 24 * 3600 * 1000);

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2>Room &amp; Building Utilisation Report (M1)</h2>
          <div class="muted">Facility Admin analytics for space occupancy, no-show rates, and equipment demand</div>
        </div>
        <button id="exportCsvBtn" class="btn btn-secondary btn-sm">Export CSV</button>
      </div>

      <form id="reportFilterForm" class="grid-filters">
        <div class="field">
          <label for="repFrom">From Date</label>
          <input id="repFrom" type="date" value="${toLocalDateInput(fromDefault)}" />
        </div>
        <div class="field">
          <label for="repTo">To Date</label>
          <input id="repTo" type="date" value="${toLocalDateInput(toDefault)}" />
        </div>
        <div class="field">
          <label for="repBuilding">Building</label>
          <select id="repBuilding">
            <option value="">All Buildings</option>
            ${state.buildings
              .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="field">
          <button type="submit" class="btn btn-primary">Refresh Report</button>
        </div>
      </form>
    </div>

    <div id="reportBody" style="margin-top:1rem;"></div>
  `;

  let latestReport = null;

  async function loadReport() {
    const fromDate = container.querySelector('#repFrom').value;
    const toDate = container.querySelector('#repTo').value;
    const buildingId = container.querySelector('#repBuilding').value;

    const params = new URLSearchParams();
    if (fromDate) params.set('from', new Date(`${fromDate}T00:00:00`).toISOString());
    if (toDate) params.set('to', new Date(`${toDate}T23:59:59`).toISOString());
    if (buildingId) params.set('buildingId', buildingId);

    const body = container.querySelector('#reportBody');
    body.innerHTML = `<div class="card muted">Calculating utilisation metrics...</div>`;

    try {
      const data = await apiRequest(`/api/reports/utilisation?${params.toString()}`);
      latestReport = data.report;
      const s = latestReport.summary;

      body.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label">Overall Utilisation</div>
            <div class="kpi-value">${s.overallUtilisationPercent}%</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Total Booked Hours</div>
            <div class="kpi-value">${s.totalBookedHours}h</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Total Bookings</div>
            <div class="kpi-value">${s.totalBookings}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Checked-In</div>
            <div class="kpi-value">${s.totalCheckedIn}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">No-Show Rate</div>
            <div class="kpi-value">${s.noShowRatePercent}% <span class="muted" style="font-size:0.85rem;">(${s.totalNoShows})</span></div>
          </div>
        </div>

        <div class="admin-grid">
          <div class="card">
            <h3 style="margin-top:0;">Building Utilisation</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Building</th><th>Rooms</th><th>Booked / Avail</th><th>Utilisation</th></tr>
                </thead>
                <tbody>
                  ${latestReport.byBuilding
                    .map(
                      (b) => `
                      <tr>
                        <td><strong>${escapeHtml(b.buildingName)}</strong></td>
                        <td>${b.roomCount}</td>
                        <td>${b.bookedHours}h / ${b.availableHours}h</td>
                        <td>
                          <span class="progress-track"><span class="progress-fill" style="width:${Math.min(
                            100,
                            b.utilisationPercent
                          )}%"></span></span>
                          <strong>${b.utilisationPercent}%</strong>
                        </td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h3 style="margin-top:0;">Equipment Demand</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Equipment</th><th>Bookings</th></tr>
                </thead>
                <tbody>
                  ${
                    latestReport.equipmentDemand.length === 0
                      ? `<tr><td colspan="2" class="muted">No equipment demand data in range.</td></tr>`
                      : latestReport.equipmentDemand
                          .map(
                            (eq) => `
                            <tr>
                              <td><strong>${escapeHtml(eq.name)}</strong></td>
                              <td>${eq.bookingCount}</td>
                            </tr>`
                          )
                          .join('')
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="card" style="margin-top:1rem;">
          <h3 style="margin-top:0;">Room-by-Room Breakdown</h3>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Room</th>
                  <th>Building / Floor</th>
                  <th>Cap</th>
                  <th>Bookings</th>
                  <th>Checked-In</th>
                  <th>No-Shows</th>
                  <th>Booked Hrs</th>
                  <th>Utilisation</th>
                </tr>
              </thead>
              <tbody>
                ${latestReport.byRoom
                  .map(
                    (r) => `
                    <tr>
                      <td><strong>${escapeHtml(r.roomName)}</strong> <span class="muted">(${escapeHtml(
                      r.roomCode
                    )})</span></td>
                      <td>${escapeHtml(r.buildingName)} &bull; ${escapeHtml(r.floorName)}</td>
                      <td>${r.capacity}</td>
                      <td>${r.totalBookings}</td>
                      <td>${r.checkedInCount}</td>
                      <td>${r.noShowCount}</td>
                      <td>${r.bookedHours}h</td>
                      <td>
                        <span class="progress-track"><span class="progress-fill" style="width:${Math.min(
                          100,
                          r.utilisationPercent
                        )}%"></span></span>
                        ${r.utilisationPercent}%
                      </td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    }
  }

  container.querySelector('#reportFilterForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loadReport();
  });

  container.querySelector('#exportCsvBtn').addEventListener('click', () => {
    if (!latestReport) return;
    const headers = [
      'RoomCode',
      'RoomName',
      'Type',
      'Building',
      'Capacity',
      'TotalBookings',
      'CheckedIn',
      'NoShows',
      'BookedHours',
      'UtilisationPercent',
    ];
    const rows = latestReport.byRoom.map((r) =>
      [
        r.roomCode,
        `"${r.roomName}"`,
        r.roomType,
        `"${r.buildingName}"`,
        r.capacity,
        r.totalBookings,
        r.checkedInCount,
        r.noShowCount,
        r.bookedHours,
        r.utilisationPercent,
      ].join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meetingrooms-utilisation-report.csv';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported CSV report.', 'success');
  });

  await loadReport();
}
