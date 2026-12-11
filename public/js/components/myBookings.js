import { apiRequest } from '../api.js';
import { state, formatDateTime, escapeHtml, showToast } from '../state.js';

export async function renderMyBookings(container) {
  container.innerHTML = `<div class="card muted">Loading bookings and calendar invites...</div>`;

  try {
    const isAdmin = state.currentUser?.role === 'FACILITY_ADMIN';
    const [bookingsRes, invitesRes] = await Promise.all([
      apiRequest(`/api/bookings${isAdmin ? '' : '?mine=true'}`),
      apiRequest('/api/calendar/invites'),
    ]);

    const bookings = bookingsRes.bookings || [];
    const invites = invitesRes.invites || [];

    const inviteByBooking = new Map();
    for (const inv of invites) {
      if (!inviteByBooking.has(inv.bookingId)) {
        inviteByBooking.set(inv.bookingId, inv);
      }
    }

    container.innerHTML = `
      <div class="card">
        <div class="section-header">
          <div>
            <h2>${isAdmin ? 'All Campus Bookings' : 'My Bookings'}</h2>
            <div class="muted">Check in to confirmed meetings to prevent automatic no-show release, or download Calendar Service (.ics) invites.</div>
          </div>
          <span class="muted">${bookings.length} booking(s)</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Room</th>
                ${isAdmin ? '<th>Organizer</th>' : ''}
                <th>When</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                bookings.length === 0
                  ? `<tr><td colspan="${isAdmin ? 6 : 5}" class="muted">No bookings found.</td></tr>`
                  : bookings
                      .map((b) => {
                        const inv = inviteByBooking.get(b.id);
                        return `
                          <tr>
                            <td>
                              <strong>${escapeHtml(b.title)}</strong>
                              ${
                                b.recurrenceId
                                  ? `<div class="muted" style="font-size:0.75rem;">Recurring (${escapeHtml(
                                      b.recurrenceFrequency
                                    )})</div>`
                                  : ''
                              }
                            </td>
                            <td>
                              ${escapeHtml(b.roomName)} (${escapeHtml(b.roomCode)})
                              <div class="muted" style="font-size:0.75rem;">${escapeHtml(
                                b.buildingName
                              )} &bull; ${b.attendeesCount} pax</div>
                            </td>
                            ${isAdmin ? `<td>${escapeHtml(b.userName)}</td>` : ''}
                            <td>
                              <div>${formatDateTime(b.startTime)}</div>
                              <div class="muted" style="font-size:0.75rem;">to ${formatDateTime(
                                b.endTime
                              )}</div>
                            </td>
                            <td>
                              <span class="badge badge-${escapeHtml(b.status)}">${escapeHtml(
                          b.status.replace(/_/g, ' ')
                        )}</span>
                            </td>
                            <td>
                              <div style="display:flex;flex-wrap:wrap;gap:0.35rem;">
                                ${
                                  b.status === 'CONFIRMED'
                                    ? `<button class="btn btn-success btn-sm checkin-btn" data-id="${escapeHtml(
                                        b.id
                                      )}">Check In</button>`
                                    : ''
                                }
                                ${
                                  b.status === 'CONFIRMED' || b.status === 'CHECKED_IN'
                                    ? `<button class="btn btn-danger btn-sm cancel-btn" data-id="${escapeHtml(
                                        b.id
                                      )}">Cancel</button>`
                                    : ''
                                }
                                ${
                                  b.recurrenceId &&
                                  (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN')
                                    ? `<button class="btn btn-secondary btn-sm cancel-series-btn" data-id="${escapeHtml(
                                        b.id
                                      )}">Cancel Series</button>`
                                    : ''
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
                          </tr>
                        `;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="section-header">
          <div>
            <h2>Calendar Service Invites Outbox (M2)</h2>
            <div class="muted">RFC 5545 iCalendar invites automatically dispatched when <code>BookingCreated</code>, <code>BookingCancelled</code>, or <code>BookingReleased</code> events fire.</div>
          </div>
          <span class="muted">${invites.length} invite(s)</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Sent At</th>
                <th>Method</th>
                <th>Recipient</th>
                <th>Subject</th>
                <th>Status</th>
                <th>Payload</th>
              </tr>
            </thead>
            <tbody>
              ${
                invites.length === 0
                  ? `<tr><td colspan="6" class="muted">No calendar invites sent yet.</td></tr>`
                  : invites
                      .slice(0, 15)
                      .map(
                        (inv) => `
                          <tr>
                            <td>${formatDateTime(inv.sentAt)}</td>
                            <td><span class="badge badge-${escapeHtml(
                              inv.method
                            )}">${escapeHtml(inv.method)}</span></td>
                            <td>${escapeHtml(inv.recipientEmail)}</td>
                            <td>${escapeHtml(inv.subject)}</td>
                            <td><span class="badge badge-${escapeHtml(
                              inv.status
                            )}">${escapeHtml(inv.status)}</span></td>
                            <td>
                              <button class="btn btn-secondary btn-sm view-ics-btn" data-id="${escapeHtml(
                                inv.id
                              )}">View .ics</button>
                            </td>
                          </tr>
                        `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelectorAll('.checkin-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/bookings/${btn.dataset.id}/check-in`, { method: 'POST' });
          showToast('Checked in! Booking is protected from no-show release.', 'success');
          renderMyBookings(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('.cancel-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/bookings/${btn.dataset.id}/cancel`, {
            method: 'POST',
            body: JSON.stringify({ cancelSeries: false }),
          });
          showToast('Booking cancelled & cancellation invite sent.', 'success');
          renderMyBookings(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('.cancel-series-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiRequest(`/api/bookings/${btn.dataset.id}/cancel`, {
            method: 'POST',
            body: JSON.stringify({ cancelSeries: true }),
          });
          showToast(`Cancelled ${res.cancelledCount} bookings in series.`, 'success');
          renderMyBookings(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('.view-ics-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inv = invites.find((i) => i.id === btn.dataset.id);
        if (!inv) return;
        const modalRoot = document.getElementById('modalRoot');
        modalRoot.innerHTML = `
          <div class="modal-backdrop">
            <div class="modal-card">
              <div class="modal-header">
                <h3>iCalendar Invite (${escapeHtml(inv.method)})</h3>
                <button class="btn btn-secondary btn-sm" id="closeIcsBtn">Close</button>
              </div>
              <pre class="ics-preview">${escapeHtml(inv.icsContent)}</pre>
              <div class="modal-actions">
                <a class="btn btn-primary" href="/api/calendar/invites/${escapeHtml(
                  inv.id
                )}.ics">Download .ics File</a>
              </div>
            </div>
          </div>
        `;
        modalRoot.querySelector('#closeIcsBtn').addEventListener('click', () => {
          modalRoot.innerHTML = '';
        });
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
  }
}
