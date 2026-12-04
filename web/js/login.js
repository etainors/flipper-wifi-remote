// Login page: exchanges the admin password for a session token (POST /api/login).

import { api, errorText, setToken } from './session.js';

const $ = (id) => document.getElementById(id);

async function start() {
  if (new URLSearchParams(location.search).has('out')) $('sub').textContent = 'You are logged out.';
  try {
    const state = await api('api/state');
    if (state.mode === 'setup' || !state.has_admin) return location.replace('setup.html');
    if (state.logged_in) return location.replace('./');
  } catch {
    $('error').textContent = 'The board does not answer.';
  }
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('go').disabled = true;
  $('error').textContent = '';
  try {
    const r = await api('api/login', { method: 'POST', form: { password: $('password').value } });
    if (r.ok) {
      setToken(r.token);
      location.replace('./');
      return;
    }
    $('error').textContent = errorText(r);
    $('password').select();
  } catch {
    $('error').textContent = 'The board does not answer.';
  } finally {
    $('go').disabled = false;
  }
});

start();
