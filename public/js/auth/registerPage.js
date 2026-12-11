import { apiRequest } from '../api.js';
import { escapeHtml, showToast } from '../state.js';

export function renderRegisterPage(container, { onRegisterSuccess, onGoLogin }) {
  container.innerHTML = `
    <div class="auth-wrapper">
      <div class="auth-card">
        <div class="auth-header">
          <div class="brand-logo" style="width:48px;height:48px;font-size:1.15rem;">MR</div>
          <div>
            <h1 class="auth-title">Create Account</h1>
            <p class="muted" style="margin:0.15rem 0 0;">Register as an Employee or Facility Admin</p>
          </div>
        </div>

        <div id="registerError"></div>

        <form id="registerForm" class="auth-form">
          <div class="field">
            <label for="regName">Full Name</label>
            <input id="regName" type="text" required placeholder="e.g. Karthik Sharma" />
          </div>

          <div class="field">
            <label for="regEmail">Work Email</label>
            <input id="regEmail" type="email" required placeholder="name@gmail.com" autocomplete="email" />
          </div>

          <div class="grid-filters" style="grid-template-columns:1fr 1fr;">
            <div class="field">
              <label for="regDept">Department</label>
              <input id="regDept" type="text" required value="Engineering" />
            </div>
            <div class="field">
              <label for="regRole">Account Role</label>
              <select id="regRole">
                <option value="EMPLOYEE">Employee</option>
                <option value="FACILITY_ADMIN">Facility Admin</option>
              </select>
            </div>
          </div>

          <div id="roleHint" class="role-hint">
            <strong>Employee:</strong> Search &amp; book rooms/hot-desks, use AI Booking Agent, check in, and manage your calendar invites.
          </div>

          <div class="grid-filters" style="grid-template-columns:1fr 1fr;">
            <div class="field">
              <label for="regPassword">Password</label>
              <input id="regPassword" type="password" required minlength="6" placeholder="Min 6 characters" />
            </div>
            <div class="field">
              <label for="regConfirm">Confirm Password</label>
              <input id="regConfirm" type="password" required minlength="6" placeholder="Re-enter password" />
            </div>
          </div>

          <button type="submit" id="regSubmitBtn" class="btn btn-primary" style="width:100%;padding:0.68rem;">
            Create Account &amp; Open Dashboard
          </button>
        </form>

        <div class="auth-footer">
          <span class="muted">Already have an account?</span>
          <button type="button" id="goLoginBtn" class="link-btn">Sign in</button>
        </div>
      </div>
    </div>
  `;

  const roleSelect = container.querySelector('#regRole');
  const roleHint = container.querySelector('#roleHint');
  const errEl = container.querySelector('#registerError');
  const submitBtn = container.querySelector('#regSubmitBtn');

  roleSelect.addEventListener('change', () => {
    if (roleSelect.value === 'FACILITY_ADMIN') {
      roleHint.innerHTML =
        '<strong>Facility Admin:</strong> Full campus control — Utilisation Reports, Feature Flags &amp; App Configuration, No-Show Timer, and Building/Room inventory.';
    } else {
      roleHint.innerHTML =
        '<strong>Employee:</strong> Search &amp; book rooms/hot-desks, use AI Booking Agent, check in, and manage your calendar invites.';
    }
  });

  container.querySelector('#registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.innerHTML = '';

    const password = container.querySelector('#regPassword').value;
    const confirm = container.querySelector('#regConfirm').value;
    if (password !== confirm) {
      errEl.innerHTML = `<div class="alert alert-danger">Passwords do not match.</div>`;
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating account...';

    try {
      const res = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: container.querySelector('#regName').value,
          email: container.querySelector('#regEmail').value,
          department: container.querySelector('#regDept').value,
          role: roleSelect.value,
          password,
        }),
      });
      showToast(`Account created! Welcome, ${res.user.name}.`, 'success');
      onRegisterSuccess(res.user, res.token);
    } catch (err) {
      errEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create Account & Open Dashboard';
    }
  });

  container.querySelector('#goLoginBtn').addEventListener('click', onGoLogin);
}
