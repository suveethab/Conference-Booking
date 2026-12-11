import { apiRequest } from '../api.js';
import { state, showToast, formatDateTime, toLocalDateInput, escapeHtml } from '../state.js';

export async function renderRoomSearch(container, onNavigate) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const defaultDate = toLocalDateInput(tomorrow);

  const hotDeskFlag = Boolean(state.config?.featureFlags?.HotDeskBooking?.value);
  const recurringFlag = Boolean(state.config?.featureFlags?.RecurringBookings?.value);

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2>Search Meeting Rooms &amp; Workspaces</h2>
          <div class="muted">Filter by capacity, required equipment, building, and live availability</div>
        </div>
        ${
          !hotDeskFlag
            ? `<span class="pill off" title="Toggle FeatureFlags:HotDeskBooking in Facility Admin Console">Hot-Desk Flag: OFF</span>`
            : `<span class="pill on">Hot-Desk Flag: ON</span>`
        }
      </div>

      <form id="roomSearchForm">
        <div class="grid-filters">
          <div class="field">
            <label for="fMinCap">Min Capacity</label>
            <input id="fMinCap" type="number" min="1" max="100" value="2" />
          </div>
          <div class="field">
            <label for="fDate">Date</label>
            <input id="fDate" type="date" value="${defaultDate}" />
          </div>
          <div class="field">
            <label for="fStart">Start Time</label>
            <input id="fStart" type="time" value="15:00" />
          </div>
          <div class="field">
            <label for="fEnd">End Time</label>
            <input id="fEnd" type="time" value="16:00" />
          </div>
          <div class="field">
            <label for="fBuilding">Building</label>
            <select id="fBuilding">
              <option value="">All Buildings</option>
              ${state.buildings
                .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="fType">Space Type</label>
            <select id="fType">
              <option value="">All Enabled Spaces</option>
              <option value="CONFERENCE">Conference Room</option>
              <option value="HUDDLE">Huddle Room</option>
              <option value="BOARDROOM">Boardroom</option>
              <option value="HOT_DESK" ${!hotDeskFlag ? 'disabled' : ''}>Hot-Desk ${!hotDeskFlag ? '(Flag OFF)' : ''}</option>
            </select>
          </div>
        </div>

        <div class="chip-group" id="eqChips">
          <span class="muted" style="align-self:center;margin-right:0.25rem;">Equipment:</span>
          ${state.equipment
            .map(
              (eq) =>
                `<button type="button" class="chip ${
                  state.selectedEquipment.has(eq.name) ? 'active' : ''
                }" data-eq="${escapeHtml(eq.name)}">${escapeHtml(eq.name)}</button>`
            )
            .join('')}
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:1rem;flex-wrap:wrap;gap:0.75rem;">
          <label style="display:flex;align-items:center;gap:0.45rem;font-size:0.875rem;cursor:pointer;">
            <input id="fOnlyAvail" type="checkbox" />
            Show only available rooms for this time slot
          </label>
          <div style="display:flex;gap:0.5rem;">
            <button type="button" id="resetFiltersBtn" class="btn btn-secondary">Reset</button>
            <button type="submit" class="btn btn-primary">Search Rooms</button>
          </div>
        </div>
      </form>
    </div>

    <div id="roomResults" class="room-grid"></div>
  `;

  const eqChips = container.querySelector('#eqChips');
  eqChips.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-eq]');
    if (!btn) return;
    const eqName = btn.dataset.eq;
    if (state.selectedEquipment.has(eqName)) {
      state.selectedEquipment.delete(eqName);
      btn.classList.remove('active');
    } else {
      state.selectedEquipment.add(eqName);
      btn.classList.add('active');
    }
    loadRooms();
  });

  container.querySelector('#resetFiltersBtn').addEventListener('click', () => {
    state.selectedEquipment.clear();
    renderRoomSearch(container, onNavigate);
  });

  container.querySelector('#roomSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loadRooms();
  });

  async function loadRooms() {
    const dateVal = container.querySelector('#fDate').value;
    const startVal = container.querySelector('#fStart').value;
    const endVal = container.querySelector('#fEnd').value;
    const minCapacity = container.querySelector('#fMinCap').value || '1';
    const buildingId = container.querySelector('#fBuilding').value;
    const roomType = container.querySelector('#fType').value;
    const onlyAvailable = container.querySelector('#fOnlyAvail').checked;

    const params = new URLSearchParams({ minCapacity });
    if (buildingId) params.set('buildingId', buildingId);
    if (roomType) params.set('roomType', roomType);
    if (onlyAvailable) params.set('onlyAvailable', 'true');
    if (state.selectedEquipment.size > 0) {
      params.set('equipment', Array.from(state.selectedEquipment).join(','));
    }

    let startIso = null;
    let endIso = null;
    if (dateVal && startVal && endVal) {
      startIso = new Date(`${dateVal}T${startVal}:00`).toISOString();
      endIso = new Date(`${dateVal}T${endVal}:00`).toISOString();
      params.set('startTime', startIso);
      params.set('endTime', endIso);
    }

    const resultsEl = container.querySelector('#roomResults');
    resultsEl.innerHTML = `<div class="card muted">Searching rooms...</div>`;

    try {
      const data = await apiRequest(`/api/rooms?${params.toString()}`);
      if (!data.rooms || data.rooms.length === 0) {
        resultsEl.innerHTML = `
          <div class="card" style="grid-column:1/-1;">
            <strong>No rooms matched your filters.</strong>
            <p class="muted">Try lowering the minimum capacity, unchecking some equipment filters, or changing the time slot.</p>
          </div>`;
        return;
      }

      resultsEl.innerHTML = data.rooms
        .map((room) => {
          const availBadge =
            room.isAvailable === undefined
              ? ''
              : room.isAvailable
              ? `<span class="badge badge-available">Available</span>`
              : `<span class="badge badge-conflict">Booked (${room.conflicts.length})</span>`;

          const conflictText =
            room.conflicts && room.conflicts.length > 0
              ? `<div class="muted" style="font-size:0.78rem;color:var(--danger);">Clash: ${escapeHtml(
                  room.conflicts[0].title
                )} (${formatDateTime(room.conflicts[0].startTime)})</div>`
              : '';

          return `
            <div class="room-card">
              <div>
                <div class="room-card-top">
                  <div>
                    <div class="room-title">${escapeHtml(room.name)}</div>
                    <div class="room-meta">${escapeHtml(room.code)} &bull; ${escapeHtml(
            room.floorName
          )} &bull; ${escapeHtml(room.buildingName)}</div>
                  </div>
                  <span class="badge badge-${escapeHtml(room.roomType)}">${escapeHtml(
            room.roomType.replace('_', ' ')
          )}</span>
                </div>

                <div style="display:flex;align-items:center;justify-content:space-between;margin:0.75rem 0 0.5rem;">
                  <strong>Capacity: ${room.capacity} ${room.capacity === 1 ? 'person' : 'people'}</strong>
                  ${availBadge}
                </div>

                <div class="eq-tags">
                  ${
                    room.equipment.length > 0
                      ? room.equipment
                          .map((eq) => `<span class="eq-tag">${escapeHtml(eq.name)}</span>`)
                          .join('')
                      : `<span class="muted">Standard room</span>`
                  }
                </div>
                ${conflictText}
              </div>

              <div style="display:flex;justify-content:flex-end;gap:0.5rem;padding-top:0.5rem;border-top:1px solid var(--border);">
                <button class="btn btn-primary btn-sm book-room-btn" data-room-id="${escapeHtml(
                  room.id
                )}">
                  Book ${room.isHotDesk ? 'Hot-Desk' : 'Room'}
                </button>
              </div>
            </div>
          `;
        })
        .join('');

      resultsEl.querySelectorAll('.book-room-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const room = data.rooms.find((r) => r.id === btn.dataset.roomId);
          openBookingModal(room, {
            dateVal,
            startVal,
            endVal,
            minCapacity: Number(minCapacity),
            recurringFlag,
            onSuccess: () => {
              loadRooms();
              if (onNavigate) onNavigate();
            },
          });
        });
      });
    } catch (err) {
      resultsEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    }
  }

  await loadRooms();
}

function openBookingModal(room, { dateVal, startVal, endVal, minCapacity, recurringFlag, onSuccess }) {
  const modalRoot = document.getElementById('modalRoot');
  const defaultAttendees = Math.min(room.capacity, Math.max(1, minCapacity || 1));

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="bookingModalBackdrop">
      <div class="modal-card">
        <div class="modal-header">
          <h3>Book ${escapeHtml(room.name)} (${escapeHtml(room.code)})</h3>
          <button type="button" class="btn btn-secondary btn-sm" id="closeModalBtn">Close</button>
        </div>

        <div class="muted" style="margin-bottom:0.85rem;">
          ${escapeHtml(room.buildingName)} &bull; ${escapeHtml(room.floorName)} &bull; Max Capacity: ${
    room.capacity
  }
        </div>

        <div id="modalError"></div>

        <form id="bookForm">
          <div class="field" style="margin-bottom:0.75rem;">
            <label for="bkTitle">Meeting Title</label>
            <input id="bkTitle" type="text" required value="${
              room.isHotDesk ? 'Focus Work Desk' : 'Team Sync'
            }" />
          </div>

          <div class="grid-filters" style="grid-template-columns:1fr 1fr;margin-bottom:0.75rem;">
            <div class="field">
              <label for="bkDate">Date</label>
              <input id="bkDate" type="date" required value="${escapeHtml(dateVal)}" />
            </div>
            <div class="field">
              <label for="bkAttendees">Attendees (Max ${room.capacity})</label>
              <input id="bkAttendees" type="number" min="1" max="${
                room.capacity
              }" required value="${defaultAttendees}" />
            </div>
            <div class="field">
              <label for="bkStart">Start Time</label>
              <input id="bkStart" type="time" required value="${escapeHtml(startVal)}" />
            </div>
            <div class="field">
              <label for="bkEnd">End Time</label>
              <input id="bkEnd" type="time" required value="${escapeHtml(endVal)}" />
            </div>
          </div>

          ${
            recurringFlag
              ? `
              <div style="border-top:1px solid var(--border);padding-top:0.75rem;margin-top:0.5rem;">
                <label style="display:flex;align-items:center;gap:0.45rem;font-weight:600;font-size:0.875rem;cursor:pointer;">
                  <input type="checkbox" id="bkRecurring" />
                  Make this a Recurring Booking
                </label>
                <div id="recOptions" style="display:none;margin-top:0.65rem;" class="grid-filters">
                  <div class="field">
                    <label for="bkFreq">Frequency</label>
                    <select id="bkFreq">
                      <option value="DAILY">Daily</option>
                      <option value="WEEKLY" selected>Weekly</option>
                      <option value="MONTHLY">Monthly</option>
                    </select>
                  </div>
                  <div class="field">
                    <label for="bkCount">Occurrences</label>
                    <input id="bkCount" type="number" min="2" max="20" value="3" />
                  </div>
                </div>
              </div>`
              : ''
          }

          <div class="modal-actions">
            <button type="button" class="btn btn-secondary" id="cancelModalBtn">Cancel</button>
            <button type="submit" class="btn btn-primary">Confirm Booking</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const close = () => {
    modalRoot.innerHTML = '';
  };

  modalRoot.querySelector('#closeModalBtn').addEventListener('click', close);
  modalRoot.querySelector('#cancelModalBtn').addEventListener('click', close);

  const recCheckbox = modalRoot.querySelector('#bkRecurring');
  if (recCheckbox) {
    recCheckbox.addEventListener('change', () => {
      modalRoot.querySelector('#recOptions').style.display = recCheckbox.checked ? 'grid' : 'none';
    });
  }

  modalRoot.querySelector('#bookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = modalRoot.querySelector('#modalError');
    errBox.innerHTML = '';

    const d = modalRoot.querySelector('#bkDate').value;
    const s = modalRoot.querySelector('#bkStart').value;
    const en = modalRoot.querySelector('#bkEnd').value;
    const startTime = new Date(`${d}T${s}:00`).toISOString();
    const endTime = new Date(`${d}T${en}:00`).toISOString();
    const title = modalRoot.querySelector('#bkTitle').value;
    const attendeesCount = Number(modalRoot.querySelector('#bkAttendees').value);
    const isRecurring = recCheckbox && recCheckbox.checked;

    try {
      if (isRecurring) {
        const frequency = modalRoot.querySelector('#bkFreq').value;
        const occurrencesCount = Number(modalRoot.querySelector('#bkCount').value);
        const res = await apiRequest('/api/bookings/recurring', {
          method: 'POST',
          body: JSON.stringify({
            roomId: room.id,
            title,
            attendeesCount,
            startTime,
            endTime,
            recurrence: { frequency, occurrencesCount },
          }),
        });
        showToast(
          `Booked ${res.bookings.length} recurring occurrences & sent .ics invites!`,
          'success'
        );
      } else {
        await apiRequest('/api/bookings', {
          method: 'POST',
          body: JSON.stringify({
            roomId: room.id,
            title,
            attendeesCount,
            startTime,
            endTime,
          }),
        });
        showToast(`Booked ${room.name} & Calendar Service sent .ics invite!`, 'success');
      }
      close();
      onSuccess();
    } catch (err) {
      let clashDetail = '';
      if (err.conflicts && err.conflicts.length > 0) {
        clashDetail = `<ul style="margin:0.4rem 0 0;padding-left:1.2rem;">${err.conflicts
          .map((c) => {
            if (c.occurrenceIndex) {
              return `<li>Occurrence #${c.occurrenceIndex} (${formatDateTime(
                c.startTime
              )}): clashes with "${escapeHtml(c.conflicts[0]?.title || 'existing booking')}"</li>`;
            }
            return `<li>${escapeHtml(c.title)} (${formatDateTime(c.startTime)} – ${formatDateTime(
              c.endTime
            )})</li>`;
          })
          .join('')}</ul>`;
      }
      errBox.innerHTML = `<div class="alert alert-danger"><strong>${escapeHtml(
        err.message
      )}</strong>${clashDetail}</div>`;
    }
  });
}
