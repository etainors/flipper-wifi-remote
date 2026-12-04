// TV view: the Flipper screen alone, as large and sharp as the window allows, for casting the tab to a TV
// (Chrome: ⋮ → Cast… → Sources → Cast tab). Frames come from the remote page (index.html) open in another
// tab or window of the same origin, over a BroadcastChannel; this page opens no backend connection.
// Arrow keys, Enter/Space and Backspace/Esc are passed back to the remote page.
// When the remote page's Cast button presents this page on a Cast device (Presentation API), Chrome loads it
// in a hidden tab of its own; then the same messages arrive over the presentation connection instead
// (binary = frame, text = JSON).

import { Screen, WIDTH, HEIGHT } from './screen.js';

const canvas = document.getElementById('screen');
const note = document.getElementById('note');
const screen = new Screen(canvas);
const tv = new BroadcastChannel('fwr-tv');
let noteTimer = null;

function say(text, hideAfterMs = 0) {
  note.textContent = text;
  note.classList.remove('gone');
  clearTimeout(noteTimer);
  if (hideAfterMs) noteTimer = setTimeout(() => note.classList.add('gone'), hideAfterMs);
}

// Largest whole-number scale (in device pixels) that fits, so every Flipper pixel is the same size.
function fit() {
  const dpr = devicePixelRatio || 1;
  const k = Math.max(1, Math.floor(Math.min((innerWidth * dpr * 0.94) / WIDTH, (innerHeight * dpr * 0.94) / HEIGHT)));
  canvas.style.width = `${(WIDTH * k) / dpr}px`;
  canvas.style.height = `${(HEIGHT * k) / dpr}px`;
}
addEventListener('resize', fit);
fit();

const receiver = !!(navigator.presentation && navigator.presentation.receiver);
let seen = false;
function onMessage(m) {
  if (m.type === 'frame') {
    screen.draw(m.data);
    if (!seen) {
      seen = true;
      if (receiver) say('', 1);  // already on the TV
      else say('Cast this tab: right-click → Cast…, or Chrome menu → Cast…', 6000);
    }
  } else if (m.type === 'state') {
    canvas.classList.toggle('stale', !m.live);
    canvas.classList.toggle('dim', !!m.dim && m.live);
    if (m.name) document.title = `${m.name} TV view`;
    if (!m.live && seen) say('Flipper not connected');
    else if (m.live && seen && note.textContent === 'Flipper not connected') say('', 1);
  }
}
tv.addEventListener('message', (e) => onMessage(e.data || {}));
tv.postMessage({ type: 'hello' });
// The remote page may be opened (or reloaded) after this one.
setInterval(() => { if (!seen) tv.postMessage({ type: 'hello' }); }, 2000);

const KEYMAP = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', ' ': 'ok', Backspace: 'back', Escape: 'back',
};
for (const [type, down] of [['keydown', true], ['keyup', false]]) {
  addEventListener(type, (e) => {
    const key = KEYMAP[e.key];
    if (!key || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    if (!e.repeat) tv.postMessage({ type: 'key', key, down });
  });
}
addEventListener('dblclick', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}));

// Presentation receiver (Cast button on the remote page).
if (navigator.presentation && navigator.presentation.receiver) {
  navigator.presentation.receiver.connectionList.then((list) => {
    const use = (c) => {
      c.binaryType = 'arraybuffer';
      c.onmessage = (e) => {
        if (typeof e.data === 'string') { try { onMessage(JSON.parse(e.data)); } catch { /* ignore */ } }
        else onMessage({ type: 'frame', data: new Uint8Array(e.data) });
      };
      c.send(JSON.stringify({ type: 'hello' }));
    };
    list.connections.forEach(use);
    list.onconnectionavailable = (e) => use(e.connection);
  });
}
