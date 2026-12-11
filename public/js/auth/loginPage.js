import { apiRequest } from '../api.js';
import { escapeHtml, showToast } from '../state.js';

export function renderLoginPage(container, { onLoginSuccess, onGoRegister }) {
  container.innerHTML = `
    <div class="auth-wrapper">
      <div class="auth-card">
        <div class="auth-header">
          <div class="brand-logo" style="width:48px;height:48px;font-size:1.15rem;">MR</div>
          <div>
            <h1 class="auth-title">Sign In to MeetingRooms</h1>
            <p class="muted" style="margin:0.15rem 0 0;">Access your Employee or Facility Admin dashboard</p>
          </div>
        </div>

        <div id="loginError"></div>

        <form id="loginForm" class="auth-form">
          <div class="field">
            <label for="loginEmail">Work Email</label>
            <input id="loginEmail" type="email" required placeholder="name@gmail.com" autocomplete="email" />
          </div>
          <div class="field">
            <label for="loginPassword">Password</label>
            <input id="loginPassword" type="password" required placeholder="Enter password" autocomplete="current-password" />
          </div>

          <button type="submit" id="loginSubmitBtn" class="btn btn-primary" style="width:100%;padding:0.68rem;">
            Sign In
          </button>
        </form>

        <div class="auth-footer">
          <span class="muted">New to MeetingRooms?</span>
          <button type="button" id="goRegisterBtn" class="link-btn">Create an account</button>
        </div>
      </div>
    </div>
  `;

  const emailEl = container.querySelector('#loginEmail');
  const passwordEl = container.querySelector('#loginPassword');
  const errEl = container.querySelector('#loginError');
  const submitBtn = container.querySelector('#loginSubmitBtn');

  container.querySelector('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.innerHTML = '';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';

    try {
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: emailEl.value,
          password: passwordEl.value,
        }),
      });
      showToast(`Welcome, ${res.user.name}!`, 'success');
      onLoginSuccess(res.user, res.token);
    } catch (err) {
      errEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });

  container.querySelector('#goRegisterBtn').addEventListener('click', onGoRegister);
}
