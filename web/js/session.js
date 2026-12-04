// Login session shared by the remote, login and setup pages: the token from POST /api/login is kept in
// localStorage and sent as "Authorization: Bearer" (HTTP) or in the WebSocket `auth` message.

const KEY = 'fwr-token';

export function getToken() {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch { /* private mode: the token lives only as long as the page */ }
}

/** fetch() with the token. `form` (an object) is sent as application/x-www-form-urlencoded. */
export async function api(path, { method = 'GET', form } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const r = await fetch(path, { method, headers, body, cache: 'no-store' });
  let data = {};
  try { data = await r.json(); } catch { /* not JSON */ }
  data.httpStatus = r.status;
  return data;
}

export async function logout() {
  try { await api('api/logout', { method: 'POST' }); } catch { /* board unreachable */ }
  setToken('');
}

export function errorText(data) {
  if (data.retry) return `${data.error} (wait ${data.retry} s)`;
  return data.error || `HTTP ${data.httpStatus}`;
}
