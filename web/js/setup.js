// Setup page: Wi-Fi network, admin password, hostname and HTTP port (POST /api/setup).
// Opens from the setup access point (captive page) and, after login, from the remote's Settings button.

import { api, errorText, getToken, setToken } from './session.js';
import { firmwareText, guessTarget, upload, waitForConfirmed } from './ota.js';

const $ = (id) => document.getElementById(id);
const OTHER = '\u0000other';
let state = null;

function bars(rssi) {
  return rssi >= -55 ? '▂▄▆█' : rssi >= -67 ? '▂▄▆' : rssi >= -78 ? '▂▄' : '▂';
}

const wifiMode = () => document.querySelector('input[name=wifi-mode]:checked').value;
function showMode() {
  const ap = wifiMode() === 'ap';
  $('client-card').hidden = ap;
  $('ap-card').hidden = !ap;
}

function chosenSsid() {
  return $('network').value === OTHER ? $('ssid').value : $('network').value;
}

function updatePasswordHint() {
  const same = state && state.ssid && chosenSsid() === state.ssid;
  $('wifi-password').placeholder = same ? 'leave empty to keep the saved password' : 'empty for an open network';
}

async function scan(refresh) {
  const sel = $('network');
  const keep = chosenSsid() || (state && state.ssid) || '';
  sel.replaceChildren(new Option('Scanning…', ''));
  $('rescan').disabled = true;
  try {
    let r;
    for (let i = 0; i < 20; i++) {
      r = await api(`api/scan${refresh && i === 0 ? '?refresh=1' : ''}`);
      if (r.state !== 'scanning') break;
      await new Promise((res) => setTimeout(res, 1000));
    }
    const nets = (r.networks || []).sort((a, b) => b.rssi - a.rssi);
    sel.replaceChildren(new Option(nets.length ? 'Choose a network…' : 'No networks found', ''));
    for (const n of nets) sel.add(new Option(`${n.ssid}  ${bars(n.rssi)}${n.secure ? ' 🔒' : ''}`, n.ssid));
    sel.add(new Option('Other (hidden network)…', OTHER));
    if (keep && nets.some((n) => n.ssid === keep)) sel.value = keep;
    else if (keep) { sel.value = OTHER; $('ssid').value = keep; }
  } catch {
    sel.replaceChildren(new Option('Scan failed', ''), new Option('Other (hidden network)…', OTHER));
  } finally {
    $('rescan').disabled = false;
    $('ssid-field').hidden = sel.value !== OTHER;
    updatePasswordHint();
  }
}

async function start() {
  try {
    state = await api('api/state');
  } catch {
    $('sub').textContent = 'The board does not answer.';
    return;
  }
  const setup = state.mode === 'setup';
  if (!setup && state.has_admin && !state.logged_in) {
    // Settings from the normal network: log in first.
    location.replace('login.html');
    return;
  }
  $('sub').textContent = setup
    ? (state.configured ? 'The saved network could not be reached. Check or change the settings below.'
      : 'Choose how the board connects and set a password for the remote.')
    : 'Change the board\'s settings. It restarts after saving.';
  document.querySelector(`input[name=wifi-mode][value=${state.wifi_mode === 'ap' ? 'ap' : 'client'}]`).checked = true;
  $('ap-ssid').value = state.ap_ssid || `${state.hostname || 'flipper'}-remote`;
  if (state.has_ap_password) $('ap-password-label').textContent = 'Password (leave empty to keep the current one)';
  showMode();
  $('current-card').hidden = !state.has_admin || state.logged_in;
  $('current').required = !$('current-card').hidden;
  $('admin').required = $('admin2').required = !state.has_admin;
  if (state.has_admin) $('admin-label').textContent = 'New admin password (leave empty to keep the current one)';
  $('hostname').value = state.hostname || 'flipper';
  $('port').value = state.port || 80;
  $('more').hidden = !state.logged_in;
  if (state.logged_in) { showFirmware(); showRecon(); }
  $('form').hidden = false;
  scan(false);
}

$('network').addEventListener('change', () => {
  $('ssid-field').hidden = $('network').value !== OTHER;
  if (!$('ssid-field').hidden) $('ssid').focus();
  updatePasswordHint();
});
$('ssid').addEventListener('input', updatePasswordHint);
document.querySelectorAll('input[name=wifi-mode]').forEach((r) => r.addEventListener('change', showMode));
$('rescan').addEventListener('click', () => scan(true));
$('show').addEventListener('change', (e) => {
  for (const id of ['current', 'wifi-password', 'ap-password', 'admin', 'admin2']) $(id).type = e.target.checked ? 'text' : 'password';
});

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('error');
  err.textContent = '';
  const ap = wifiMode() === 'ap';
  const ssid = chosenSsid();
  if (!ap && !ssid) { err.textContent = 'Choose a network.'; return; }
  const apSsid = $('ap-ssid').value.trim(), apPassword = $('ap-password').value;
  if (ap && !apSsid) { err.textContent = 'Enter a name for the board\'s Wi-Fi.'; return; }
  if (ap && (apPassword || !state.has_ap_password) && apPassword.length < 8) {
    err.textContent = 'The Wi-Fi password needs at least 8 characters.'; return;
  }
  if ($('admin').value !== $('admin2').value) { err.textContent = 'The admin passwords do not match.'; return; }
  if ($('admin').value && $('admin').value.length < 8) { err.textContent = 'The admin password needs at least 8 characters.'; return; }
  $('save').disabled = true;
  try {
    const r = await api('api/setup', {
      method: 'POST',
      form: {
        wifi_mode: ap ? 'ap' : 'client', ssid, wifi_password: $('wifi-password').value,
        ap_ssid: apSsid, ap_password: apPassword, admin_password: $('admin').value,
        current_password: $('current').value, hostname: $('hostname').value.trim().toLowerCase(),
        port: $('port').value,
      },
    });
    if (!r.ok) { err.textContent = errorText(r); return; }
    if ($('admin').value) setToken('');  // the board logs everyone out when the password changes
    const url = `http://${r.hostname}.local${Number(r.port) === 80 ? '' : `:${r.port}`}/`;
    $('form').hidden = true;
    $('more').hidden = true;
    $('done').hidden = false;
    const b = (text) => Object.assign(document.createElement('b'), { textContent: text });
    const code = (text) => Object.assign(document.createElement('code'), { textContent: text });
    const br = () => document.createElement('br');
    if (ap) {
      const ipUrl = `http://192.168.4.1${Number(r.port) === 80 ? '' : `:${r.port}`}/`;
      $('done-text').replaceChildren(
        'Saved. The board restarts and opens its own Wi-Fi ', b(apSsid), '.', br(), br(),
        'Join it with this phone or computer, then open ', code(ipUrl), ' (or ', code(url), ').',
      );
    } else {
      $('done-text').replaceChildren(
        'Saved. The board restarts and joins ', b(ssid), '.', br(), br(),
        'Connect this phone or computer to the same network, then open ', code(url), br(), br(),
        'If the board cannot join the network, the setup access point comes back after about 20 seconds.',
      );
    }
  } catch {
    err.textContent = 'The board does not answer.';
  } finally {
    $('save').disabled = false;
  }
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Erase the network, admin password, hostname and port? The board restarts in setup mode.')) return;
  const r = await api('api/factory-reset', { method: 'POST' });
  if (!r.ok) { $('error').textContent = errorText(r); return; }
  setToken('');
  $('form').hidden = true;
  $('more').hidden = true;
  $('done').hidden = false;
  $('done-text').textContent = 'Settings erased. The board restarts and opens its setup access point; '
    + 'its name and password are shown on the Flipper\'s screen (press any Flipper key to close it, '
    + 'press the board\'s BOOT button briefly to show it again).';
});

// ---- updates over Wi-Fi (firmware OTA and web app image) ----
let otaInfo = null;

async function showFirmware() {
  const r = await api('api/ota').catch(() => ({}));
  if (!r.version) return;  // backend without updates
  otaInfo = r;
  $('updates').hidden = false;
  $('fw-info').textContent = firmwareText(r).join('\n');
}

function otaStatus(text, kind = '') {
  $('ota-status').textContent = text;
  $('ota-status').className = `note ${kind}`;
}

$('ota-file').addEventListener('change', () => {
  const f = $('ota-file').files[0];
  $('ota-go').disabled = !f;
  if (f) $('ota-target').value = guessTarget(f, otaInfo && otaInfo.assets_size);
  otaStatus('');
});

$('ota-go').addEventListener('click', async () => {
  const file = $('ota-file').files[0];
  const target = $('ota-target').value;
  if (!file) return;
  const what = target === 'assets' ? 'web app' : 'firmware';
  if (target === 'firmware' && !confirm(`Upload ${file.name} to slot ${otaInfo.other ? otaInfo.other.slot : '?'} and restart into it? `
      + 'If it does not start properly, the board goes back to the current firmware by itself.')) return;
  $('ota-go').disabled = true;
  const bar = $('ota-progress');
  bar.hidden = false;
  bar.value = 0;
  otaStatus(`Uploading the ${what}…`);
  try {
    const r = await upload(target, file, {
      token: getToken(),
      onProgress: (done, total) => {
        bar.value = done / total;
        otaStatus(done < total ? `Uploading the ${what}… ${Math.floor((100 * done) / total)} %` : 'Verifying…');
      },
    });
    if (!r.ok) { otaStatus(`Update failed: ${errorText(r)}`, 'bad'); return; }
    if (!r.reboot) {
      otaStatus('Web app replaced. Reload the remote page to use it.', 'good');
      return;
    }
    otaStatus(`Firmware ${r.version || ''} written to ${r.slot}. The board restarts…`);
    const info = await waitForConfirmed((text) => otaStatus(text));
    await showFirmware();
    if (info.running === r.slot) otaStatus(`Now running ${info.version} from ${info.running}.`, 'good');
    else otaStatus(`The board went back to ${info.version} in ${info.running}: the new firmware did not confirm itself.`, 'bad');
  } catch (err) {
    otaStatus(`Update failed: ${err.message}`, 'bad');
  } finally {
    $('ota-go').disabled = false;
    bar.hidden = true;
  }
});

start();

// ---- Wi-Fi tools switch (docs/PROTOCOL.md §2.5) ----

async function showRecon() {
  const r = await api('api/recon').catch(() => ({}));
  if (!r.ok) return;  // backend without Wi-Fi tools, or not logged in
  $('recon-card').hidden = false;
  $('recon-on').checked = !!r.enabled;
}

$('recon-on').addEventListener('change', async () => {
  const on = $('recon-on').checked;
  const r = await api('api/recon/enable', { method: 'POST', form: { enabled: on ? '1' : '0' } }).catch(() => ({}));
  $('recon-status').textContent = r.ok ? (r.enabled ? 'On. Reload the remote page to see the Wi-Fi tab.' : 'Off.') : errorText(r);
  if (!r.ok) $('recon-on').checked = !on;
});

