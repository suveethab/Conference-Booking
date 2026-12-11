import { apiRequest } from '../api.js';
import { state, formatDateTime, escapeHtml, showToast } from '../state.js';

const SAMPLE_PROMPTS = [
  'Book a room for 6 people tomorrow at 3 PM with a projector.',
  'Find available rooms for 8 people tomorrow at 10 AM with Video Conferencing',
  'Book a room for 4 people tomorrow at 2 PM with a whiteboard for 2 hours',
  'Book a room for 6 people every Monday at 4 PM for 3 weeks with a projector',
  'Book a hot desk tomorrow at 9 AM for 4 hours',
];

export function renderAgentChat(container, onBooked) {
  container.innerHTML = `
    <div class="agent-layout">
      <div class="card">
        <div class="section-header">
          <div>
            <h2>MeetingRooms AI Booking Agent (M4)</h2>
            <div class="muted">Describe your meeting in plain English — the Agent parses capacity, equipment, date &amp; time, searches rooms, resolves clashes, books, and triggers Calendar Service invites.</div>
          </div>
        </div>

        <div class="agent-examples">
          ${SAMPLE_PROMPTS.map(
            (p) =>
              `<button type="button" class="chip sample-prompt-btn" data-prompt="${escapeHtml(
                p
              )}">${escapeHtml(p)}</button>`
          ).join('')}
        </div>

        <form id="agentForm" class="agent-prompt-box">
          <input
            id="agentPromptInput"
            type="text"
            placeholder='Try: "Book a room for 6 people tomorrow at 3 PM with a projector."'
            required
          />
          <button type="submit" class="btn btn-primary" id="agentSubmitBtn">Ask Agent</button>
        </form>
      </div>

      <div id="agentMessages" class="agent-messages"></div>
    </div>
  `;

  const inputEl = container.querySelector('#agentPromptInput');
  const messagesEl = container.querySelector('#agentMessages');

  function renderHistory() {
    if (state.agentHistory.length === 0) {
      messagesEl.innerHTML = `
        <div class="card muted">
          Click one of the sample prompts above (such as <strong>"Book a room for 6 people tomorrow at 3 PM with a projector."</strong>) or type your own request.
        </div>`;
      return;
    }

    messagesEl.innerHTML = state.agentHistory
      .slice()
      .reverse()
      .map((item) => {
        if (item.role === 'user') {
          return `<div class="agent-msg user"><strong>${escapeHtml(
            item.author
          )}:</strong> ${escapeHtml(item.text)}</div>`;
        }

        const res = item.response;
        const traceHtml =
          res.steps && res.steps.length > 0
            ? `<ol class="trace-list">${res.steps
                .map(
                  (s) =>
                    `<li><strong>${escapeHtml(s.step)}:</strong> ${escapeHtml(s.detail)}</li>`
                )
                .join('')}</ol>`
            : '';

        let detailHtml = '';
        if (res.status === 'BOOKED' && res.booking) {
          detailHtml = `
            <div class="booking-confirm-box">
              <div>
                <strong>${escapeHtml(res.booking.roomName)} (${escapeHtml(
            res.booking.roomCode
          )})</strong>
                <div class="muted">${formatDateTime(res.booking.startTime)} &ndash; ${formatDateTime(
            res.booking.endTime
          )} &bull; Booking ID: <code>${escapeHtml(res.booking.id)}</code></div>
              </div>
              <div style="display:flex;gap:0.5rem;">
                ${
                  res.calendarInvite
                    ? `<a class="btn btn-secondary btn-sm" href="/api/calendar/invites/${escapeHtml(
                        res.calendarInvite.id
                      )}.ics">Download .ics Invite</a>`
                    : ''
                }
              </div>
            </div>`;
        } else if (res.status === 'FOUND' && res.rooms?.length) {
          detailHtml = `
            <div style="margin-top:0.75rem;display:grid;gap:0.45rem;">
              ${res.rooms
                .map(
                  (r) =>
                    `<div class="eq-tag" style="padding:0.45rem 0.65rem;">
                      <strong>${escapeHtml(r.name)}</strong> (${escapeHtml(
                      r.code
                    )}) &bull; Capacity ${r.capacity} &bull; ${escapeHtml(
                      r.buildingName
                    )} &bull; [${r.equipment.map((e) => escapeHtml(e.name)).join(', ')}]
                    </div>`
                )
                .join('')}
            </div>`;
        } else if (res.status === 'CONFLICT_SUGGESTIONS' && res.alternatives?.length) {
          detailHtml = `
            <div style="margin-top:0.75rem;">
              <strong>Suggested nearby available slots:</strong>
              <div style="display:flex;flex-wrap:wrap;gap:0.45rem;margin-top:0.45rem;">
                ${res.alternatives
                  .map(
                    (alt) =>
                      `<button type="button" class="btn btn-secondary btn-sm book-alt-btn"
                        data-room-id="${escapeHtml(alt.room.id)}"
                        data-start="${escapeHtml(alt.startTime)}"
                        data-end="${escapeHtml(alt.endTime)}"
                        data-title="${escapeHtml(res.parsed?.title || 'Team Meeting')}"
                        data-cap="${res.parsed?.attendeesCount || 2}">
                        Book ${escapeHtml(alt.room.name)} (${escapeHtml(alt.label)})
                      </button>`
                  )
                  .join('')}
              </div>
            </div>`;
        }

        return `
          <div class="agent-msg">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
              <strong>MeetingRooms Agent</strong>
              <span class="badge badge-${
                res.status === 'BOOKED' || res.status === 'FOUND' ? 'SUCCESS' : 'SKIPPED'
              }">${escapeHtml(res.status)}</span>
            </div>
            <p style="margin:0.45rem 0;">${escapeHtml(res.message.replace(/\*\*/g, ''))}</p>
            ${traceHtml}
            ${detailHtml}
          </div>
        `;
      })
      .join('');

    messagesEl.querySelectorAll('.book-alt-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const data = await apiRequest('/api/bookings', {
            method: 'POST',
            body: JSON.stringify({
              roomId: btn.dataset.roomId,
              title: btn.dataset.title,
              attendeesCount: Number(btn.dataset.cap),
              startTime: btn.dataset.start,
              endTime: btn.dataset.end,
            }),
          });
          showToast(`Booked alternative slot in ${data.booking.roomName}!`, 'success');
          if (onBooked) onBooked();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function submitPrompt(promptText) {
    const clean = promptText.trim();
    if (!clean) return;
    const submitBtn = container.querySelector('#agentSubmitBtn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Processing...';

    try {
      const response = await apiRequest('/api/agent/chat', {
        method: 'POST',
        body: JSON.stringify({ prompt: clean }),
      });

      state.agentHistory.push({
        role: 'user',
        author: state.currentUser?.name || 'Employee',
        text: clean,
      });
      state.agentHistory.push({
        role: 'agent',
        response,
      });

      inputEl.value = '';
      renderHistory();
      if (response.status === 'BOOKED') {
        showToast('Room booked via Agent & calendar invite sent!', 'success');
        if (onBooked) onBooked();
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Ask Agent';
    }
  }

  container.querySelectorAll('.sample-prompt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      inputEl.value = btn.dataset.prompt;
      submitPrompt(btn.dataset.prompt);
    });
  });

  container.querySelector('#agentForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitPrompt(inputEl.value);
  });

  renderHistory();
}
