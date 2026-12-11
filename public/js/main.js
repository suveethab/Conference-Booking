import { apiRequest } from './api.js';
import { state, setAuthSession, clearAuthSession, escapeHtml, showToast } from './state.js';
import { renderLoginPage } from './auth/loginPage.js';
import { renderRegisterPage } from './auth/registerPage.js';
import { renderEmployeeDashboard } from './dashboards/employee/employeeDashboard.js';
import { renderAdminDashboard } from './dashboards/admin/adminDashboard.js';

async function loadMetadata() {
  const [configRes, bldgRes, floorRes, eqRes] = await Promise.all([
    apiRequest('/api/config'),
    apiRequest('/api/buildings'),
    apiRequest('/api/floors'),
    apiRequest('/api/equipment'),
  ]);

  state.config = configRes;
  state.buildings = bldgRes.buildings || [];
  state.floors = floorRes.floors || [];
  state.equipment = eqRes.equipment || [];
}

function renderTopbar() {
  const controlsEl = document.getElementById('topbarControls');

  if (!state.currentUser) {
    controlsEl.innerHTML = `
      <div style="display:flex;gap:0.5rem;">
        <button id="topLoginBtn" class="btn btn-sm ${
          state.authView === 'login' ? 'btn-primary' : 'btn-secondary'
        }">Sign In</button>
        <button id="topRegisterBtn" class="btn btn-sm ${
          state.authView === 'register' ? 'btn-primary' : 'btn-secondary'
        }">Register</button>
      </div>
    `;
    controlsEl.querySelector('#topLoginBtn').addEventListener('click', () => {
      state.authView = 'login';
      window.history.replaceState(null, '', '/login');
      renderApp();
    });
    controlsEl.querySelector('#topRegisterBtn').addEventListener('click', () => {
      state.authView = 'register';
      window.history.replaceState(null, '', '/register');
      renderApp();
    });
    return;
  }

  const isAdmin = state.currentUser.role === 'FACILITY_ADMIN';
  const hotDeskOn = Boolean(state.config?.featureFlags?.HotDeskBooking?.value);
  const autoReleaseOn = Boolean(state.config?.featureFlags?.AutoReleaseNoShow?.value);

  controlsEl.innerHTML = `
    <div class="flag-pills">
      <span class="pill ${hotDeskOn ? 'on' : 'off'}">Hot-Desk: ${hotDeskOn ? 'ON' : 'OFF'}</span>
      <span class="pill ${autoReleaseOn ? 'on' : 'off'}">Auto-Release: ${
    autoReleaseOn ? 'ON' : 'OFF'
  }</span>
    </div>
    <div class="user-switcher">
      <div style="text-align:right;">
        <div style="font-size:0.875rem;font-weight:600;">${escapeHtml(state.currentUser.name)}</div>
        <div class="muted" style="font-size:0.74rem;">${escapeHtml(state.currentUser.email)}</div>
      </div>
      <span class="role-badge ${isAdmin ? 'admin' : ''}">
        ${isAdmin ? 'FACILITY ADMIN' : 'EMPLOYEE'}
      </span>
      <button id="logoutBtn" class="btn btn-secondary btn-sm">Logout</button>
    </div>
  `;

  controlsEl.querySelector('#logoutBtn').addEventListener('click', () => {
    clearAuthSession();
    state.authView = 'login';
    window.history.replaceState(null, '', '/login');
    showToast('Signed out.', 'info');
    renderApp();
  });
}

async function handleAuthenticated(user, token) {
  setAuthSession(user, token);
  await loadMetadata();
  const targetPath =
    user.role === 'FACILITY_ADMIN' ? '/admin/dashboard' : '/employee/dashboard';
  window.history.replaceState(null, '', targetPath);
  await renderApp();
}

async function renderApp() {
  renderTopbar();
  const main = document.getElementById('mainContent');

  if (!state.currentUser) {
    if (state.authView === 'register') {
      renderRegisterPage(main, {
        onRegisterSuccess: handleAuthenticated,
        onGoLogin: () => {
          state.authView = 'login';
          window.history.replaceState(null, '', '/login');
          renderApp();
        },
      });
    } else {
      renderLoginPage(main, {
        onLoginSuccess: handleAuthenticated,
        onGoRegister: () => {
          state.authView = 'register';
          window.history.replaceState(null, '', '/register');
          renderApp();
        },
      });
    }
    return;
  }

  // Strictly route by user role to separate dashboards
  if (state.currentUser.role === 'FACILITY_ADMIN') {
    await renderAdminDashboard(main, {
      onConfigChanged: async () => {
        await loadMetadata();
        renderTopbar();
      },
    });
  } else {
    await renderEmployeeDashboard(main, {
      onConfigChanged: async () => {
        await loadMetadata();
        renderTopbar();
      },
    });
  }
}

async function init() {
  const path = window.location.pathname;
  if (path === '/register') {
    state.authView = 'register';
  }

  if (state.authToken) {
    try {
      const meRes = await apiRequest('/api/auth/me');
      setAuthSession(meRes.user, state.authToken);
      await loadMetadata();
    } catch (_) {
      clearAuthSession();
    }
  }

  await renderApp();
}

init();
