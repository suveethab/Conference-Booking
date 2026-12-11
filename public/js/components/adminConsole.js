import { apiRequest } from '../api.js';
import { state, formatDateTime, escapeHtml, showToast } from '../state.js';

export async function renderAdminConsole(container, onConfigChanged) {
  container.innerHTML = `<div class="card muted">Loading Facility Admin Console...</div>`;

  try {
    const [configRes, timerRes, eventsRes, roomsRes] = await Promise.all([
      apiRequest('/api/config'),
      apiRequest('/api/timer/runs'),
      apiRequest('/api/events'),
      apiRequest('/api/rooms?includeHotDesks=true&includeInactive=true'),
    ]);

    const flags = Object.entries(configRes.featureFlags || {});
    const settings = Object.entries(configRes.settings || {});
    const timerRuns = timerRes.runs || [];
    const events = eventsRes.events || [];
    const rooms = roomsRes.rooms || [];

    container.innerHTML = `
      <div class="admin-grid">
        <!-- M3: Feature Flags & App Configuration -->
        <div class="card">
          <div class="section-header">
            <div>
              <h2>App Configuration &amp; Feature Flags (M3)</h2>
              <div class="muted">Toggle Hot-Desk booking and configure system policies live</div>
            </div>
          </div>

          <h4 style="margin:0 0 0.5rem;">Feature Flags</h4>
          <div style="display:flex;flex-direction:column;gap:0.6rem;margin-bottom:1.1rem;">
            ${flags
              .map(
                ([name, meta]) => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;padding:0.6rem;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
                  <div>
                    <strong>${escapeHtml(name)}</strong>
                    <div class="muted" style="font-size:0.78rem;">${escapeHtml(meta.description)}</div>
                  </div>
                  <button
                    class="btn btn-sm ${meta.value ? 'btn-success' : 'btn-secondary'} toggle-flag-btn"
                    data-flag="${escapeHtml(name)}"
                    data-next="${!meta.value}"
                  >
                    ${meta.value ? 'ENABLED' : 'DISABLED'}
                  </button>
                </div>`
              )
              .join('')}
          </div>

          <h4 style="margin:0 0 0.5rem;">Application Settings</h4>
          <div style="display:flex;flex-direction:column;gap:0.55rem;">
            ${settings
              .map(
                ([key, meta]) => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.65rem;padding:0.55rem;border:1px solid var(--border);border-radius:8px;">
                  <div style="flex:1;">
                    <code style="font-size:0.8rem;font-weight:600;">${escapeHtml(key)}</code>
                    <div class="muted" style="font-size:0.75rem;">${escapeHtml(meta.description)}</div>
                  </div>
                  <div style="display:flex;gap:0.35rem;align-items:center;">
                    <input
                      type="${meta.valueType === 'number' ? 'number' : 'text'}"
                      value="${escapeHtml(meta.value)}"
                      class="setting-input"
                      data-key="${escapeHtml(key)}"
                      style="width:140px;padding:0.35rem 0.5rem;border:1px solid var(--border);border-radius:6px;font-size:0.85rem;"
                    />
                    <button class="btn btn-primary btn-sm save-setting-btn" data-key="${escapeHtml(
                      key
                    )}">Save</button>
                  </div>
                </div>`
              )
              .join('')}
          </div>
        </div>

        <!-- M2: Timer Function & No-Show Release -->
        <div class="card">
          <div class="section-header">
            <div>
              <h2>Timer Function — No-Show Release (M2)</h2>
              <div class="muted">Automatically releases CONFIRMED bookings without check-in past grace window</div>
            </div>
            <button id="runTimerNowBtn" class="btn btn-primary btn-sm">Run Timer Now</button>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ran At</th>
                  <th>Trigger</th>
                  <th>Released</th>
                  <th>Status</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                ${
                  timerRuns.length === 0
                    ? `<tr><td colspan="5" class="muted">No timer runs recorded yet. Click "Run Timer Now" to execute immediately.</td></tr>`
                    : timerRuns
                        .slice(0, 8)
                        .map(
                          (r) => `
                          <tr>
                            <td>${formatDateTime(r.ranAt)}</td>
                            <td>${escapeHtml(r.triggerType)}</td>
                            <td><strong>${r.releasedCount}</strong></td>
                            <td><span class="badge badge-${escapeHtml(r.status)}">${escapeHtml(
                            r.status
                          )}</span></td>
                            <td class="muted" style="font-size:0.8rem;">${escapeHtml(r.message)}</td>
                          </tr>`
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>

          <h3 style="margin:1.25rem 0 0.6rem;">Domain Event Bus Log (M2)</h3>
          <div class="table-wrap" style="max-height:280px;overflow-y:auto;">
            <table>
              <thead>
                <tr><th>Time</th><th>Event</th><th>Details</th></tr>
              </thead>
              <tbody>
                ${
                  events.length === 0
                    ? `<tr><td colspan="3" class="muted">No events published yet.</td></tr>`
                    : events
                        .slice(0, 12)
                        .map((ev) => {
                          const summary =
                            ev.payload?.booking?.roomName ||
                            ev.payload?.key ||
                            ev.payload?.roomName ||
                            ev.payload?.bookingId ||
                            '';
                          return `
                            <tr>
                              <td>${formatDateTime(ev.createdAt)}</td>
                              <td><code>${escapeHtml(ev.eventType)}</code></td>
                              <td class="muted" style="font-size:0.8rem;">${escapeHtml(summary)}</td>
                            </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- Core Entities: Manage Buildings, Floors, Rooms & Equipment -->
      <div class="card" style="margin-top:1rem;">
        <div class="section-header">
          <div>
            <h2>Facility Inventory (Building, Floor, Room, Equipment)</h2>
            <div class="muted">${rooms.length} configured spaces across ${state.buildings.length} buildings</div>
          </div>
          <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
            <button id="addRoomBtn" class="btn btn-primary btn-sm">+ Add Room / Hot-Desk</button>
            <button id="addBuildingBtn" class="btn btn-secondary btn-sm">+ Add Building</button>
          </div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Type</th>
                <th>Building &amp; Floor</th>
                <th>Capacity</th>
                <th>Equipment</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${rooms
                .map(
                  (r) => `
                  <tr>
                    <td><code>${escapeHtml(r.code)}</code></td>
                    <td><strong>${escapeHtml(r.name)}</strong></td>
                    <td><span class="badge badge-${escapeHtml(r.roomType)}">${escapeHtml(
                    r.roomType
                  )}</span></td>
                    <td>${escapeHtml(r.buildingName)} &bull; ${escapeHtml(r.floorName)}</td>
                    <td>${r.capacity}</td>
                    <td>${r.equipment.map((e) => escapeHtml(e.name)).join(', ') || '—'}</td>
                    <td>
                      <button class="btn btn-sm btn-secondary toggle-room-btn" data-id="${escapeHtml(
                        r.id
                      )}" data-active="${!r.isActive}">
                        ${r.isActive ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Feature flag toggle handlers
    container.querySelectorAll('.toggle-flag-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const flag = btn.dataset.flag;
        const enabled = btn.dataset.next === 'true';
        try {
          await apiRequest(`/api/config/flags/${encodeURIComponent(flag)}`, {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
          });
          showToast(`${flag} set to ${enabled ? 'ENABLED' : 'DISABLED'}.`, 'success');
          if (onConfigChanged) await onConfigChanged();
          renderAdminConsole(container, onConfigChanged);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // App setting save handlers
    container.querySelectorAll('.save-setting-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.key;
        const input = container.querySelector(`.setting-input[data-key="${key}"]`);
        try {
          await apiRequest(`/api/config/settings/${encodeURIComponent(key)}`, {
            method: 'PUT',
            body: JSON.stringify({ value: input.value }),
          });
          showToast(`Saved setting ${key}.`, 'success');
          if (onConfigChanged) await onConfigChanged();
          renderAdminConsole(container, onConfigChanged);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Manual Timer Function run
    container.querySelector('#runTimerNowBtn').addEventListener('click', async () => {
      try {
        const res = await apiRequest('/api/timer/run-now', { method: 'POST' });
        showToast(res.run.message, res.run.releasedCount > 0 ? 'success' : 'info');
        renderAdminConsole(container, onConfigChanged);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Toggle room active status
    container.querySelectorAll('.toggle-room-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/rooms/${btn.dataset.id}`, {
            method: 'PUT',
            body: JSON.stringify({ isActive: btn.dataset.active === 'true' }),
          });
          showToast('Room status updated.', 'success');
          renderAdminConsole(container, onConfigChanged);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelector('#addRoomBtn').addEventListener('click', () => {
      openAddRoomModal(async () => {
        if (onConfigChanged) await onConfigChanged();
        renderAdminConsole(container, onConfigChanged);
      });
    });

    container.querySelector('#addBuildingBtn').addEventListener('click', () => {
      openAddBuildingModal(async () => {
        if (onConfigChanged) await onConfigChanged();
        renderAdminConsole(container, onConfigChanged);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
  }
}

function openAddRoomModal(onDone) {
  const modalRoot = document.getElementById('modalRoot');
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-card">
        <div class="modal-header">
          <h3>Add Room or Hot-Desk</h3>
          <button class="btn btn-secondary btn-sm" id="closeAddRoom">Close</button>
        </div>
        <form id="addRoomForm">
          <div class="grid-filters" style="grid-template-columns:1fr 1fr;">
            <div class="field">
              <label for="arFloor">Floor</label>
              <select id="arFloor" required>
                ${state.floors
                  .map(
                    (f) =>
                      `<option value="${escapeHtml(f.id)}">${escapeHtml(
                        f.buildingName
                      )} - ${escapeHtml(f.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="arType">Room Type</label>
              <select id="arType">
                <option value="CONFERENCE">Conference Room</option>
                <option value="HUDDLE">Huddle Room</option>
                <option value="BOARDROOM">Boardroom</option>
                <option value="HOT_DESK">Hot-Desk</option>
              </select>
            </div>
            <div class="field">
              <label for="arName">Room Name</label>
              <input id="arName" required placeholder="e.g. Cauvery Suite" />
            </div>
            <div class="field">
              <label for="arCode">Room Code</label>
              <input id="arCode" required placeholder="e.g. TA-205" />
            </div>
            <div class="field">
              <label for="arCap">Capacity</label>
              <input id="arCap" type="number" min="1" max="100" required value="6" />
            </div>
          </div>

          <div style="margin-top:0.85rem;">
            <label style="font-size:0.78rem;font-weight:600;color:var(--text-muted);">Equipment</label>
            <div style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.35rem;">
              ${state.equipment
                .map(
                  (eq) =>
                    `<label style="display:flex;align-items:center;gap:0.3rem;font-size:0.85rem;">
                      <input type="checkbox" name="arEq" value="${escapeHtml(eq.id)}" />
                      ${escapeHtml(eq.name)}
                    </label>`
                )
                .join('')}
            </div>
          </div>

          <div class="modal-actions">
            <button type="submit" class="btn btn-primary">Create Room</button>
          </div>
        </form>
      </div>
    </div>
  `;

  modalRoot.querySelector('#closeAddRoom').addEventListener('click', () => {
    modalRoot.innerHTML = '';
  });

  modalRoot.querySelector('#addRoomForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const equipmentIds = Array.from(modalRoot.querySelectorAll('input[name="arEq"]:checked')).map(
      (el) => el.value
    );
    try {
      await apiRequest('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({
          floorId: modalRoot.querySelector('#arFloor').value,
          roomType: modalRoot.querySelector('#arType').value,
          name: modalRoot.querySelector('#arName').value,
          code: modalRoot.querySelector('#arCode').value,
          capacity: Number(modalRoot.querySelector('#arCap').value),
          equipmentIds,
        }),
      });
      modalRoot.innerHTML = '';
      showToast('Room created!', 'success');
      onDone();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function openAddBuildingModal(onDone) {
  const modalRoot = document.getElementById('modalRoot');
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-card">
        <div class="modal-header">
          <h3>Add Building</h3>
          <button class="btn btn-secondary btn-sm" id="closeAddBldg">Close</button>
        </div>
        <form id="addBldgForm">
          <div class="field" style="margin-bottom:0.65rem;">
            <label for="abName">Building Name</label>
            <input id="abName" required placeholder="e.g. Tech Park Tower C" />
          </div>
          <div class="field" style="margin-bottom:0.65rem;">
            <label for="abCode">Building Code</label>
            <input id="abCode" required placeholder="e.g. BLR-TC" />
          </div>
          <div class="field" style="margin-bottom:0.65rem;">
            <label for="abAddr">Address</label>
            <input id="abAddr" required placeholder="e.g. Whitefield, Bengaluru" />
          </div>
          <div class="modal-actions">
            <button type="submit" class="btn btn-primary">Create Building + Ground Floor</button>
          </div>
        </form>
      </div>
    </div>
  `;

  modalRoot.querySelector('#closeAddBldg').addEventListener('click', () => {
    modalRoot.innerHTML = '';
  });

  modalRoot.querySelector('#addBldgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest('/api/buildings', {
        method: 'POST',
        body: JSON.stringify({
          name: modalRoot.querySelector('#abName').value,
          code: modalRoot.querySelector('#abCode').value,
          address: modalRoot.querySelector('#abAddr').value,
        }),
      });
      // Also create Floor 1 automatically for convenience
      await apiRequest('/api/floors', {
        method: 'POST',
        body: JSON.stringify({
          buildingId: res.building.id,
          floorNumber: 1,
          name: 'Floor 1 - Main Wing',
        }),
      });
      modalRoot.innerHTML = '';
      showToast('Building and Floor 1 created!', 'success');
      onDone();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
