const TOKEN_KEY = 'meetingrooms_auth_token';

export const state = {
  authToken: localStorage.getItem(TOKEN_KEY) || null,
  authView: 'login', // 'login' | 'register'
  currentUserId: null,
  currentUser: null,
  activeTab: 'overview',
  config: null,
  buildings: [],
  floors: [],
  equipment: [],
  selectedEquipment: new Set(),
  agentHistory: [],
};

export function setAuthSession(user, token) {
  state.currentUser = user;
  state.currentUserId = user?.id || null;
  state.authToken = token || null;
  state.activeTab = 'overview';
  state.agentHistory = [];
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function clearAuthSession() {
  state.currentUser = null;
  state.currentUserId = null;
  state.authToken = null;
  state.activeTab = 'overview';
  state.agentHistory = [];
  localStorage.removeItem(TOKEN_KEY);
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function toLocalDateInput(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
