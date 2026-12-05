// Live test of viewer mode (docs/PROTOCOL.md §2.2, roles) against a real backend.
//   node web/test/viewer_live.mjs [ws://host/ws] [--login]
// Opens two clients. A takes control, then B takes over: A must stay connected as a viewer, keep getting
// screen frames from B's stream, and have its requests refused. When B leaves, A must be promoted and work
// again. Then C joins as a viewer (?role=viewer) and takes control back with a `control` request.
// No keys are pressed; frames come from the desktop animation, so leave the Flipper on its desktop.
// --login asks for the Wi-Fi board's admin password (see bench_session.mjs).

import { Connection, RpcClient } from '../js/rpc.js';
import { httpBase, sessionToken } from './bench_session.mjs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('ws')) || 'ws://127.0.0.1:8080/ws';
const token = await sessionToken(httpBase(url), args);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = (target, type, test = () => true, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { target.removeEventListener(type, on); reject(new Error(`no ${type} event`)); }, ms);
  function on(e) {
    if (!test(e.detail)) return;
    clearTimeout(t);
    target.removeEventListener(type, on);
    resolve(e.detail);
  }
  target.addEventListener(type, on);
});

function client(name, view = false) {
  const conn = new Connection(url, { reconnect: false, token });
  conn.view = view;
  const rpc = new RpcClient(conn);
  const c = { name, conn, rpc, frames: 0, controls: [] };
  rpc.addEventListener('frame', () => c.frames++);
  conn.addEventListener('control', (e) => c.controls.push(e.detail));
  conn.addEventListener('authfail', (e) => { console.log(`login needed: ${e.detail} (run with --login)`); process.exit(1); });
  return c;
}
async function framesWithin(c, ms = 4000) {
  const before = c.frames;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (c.frames > before) return c.frames - before;
  throw new Error(`${c.name}: no screen frame within ${ms} ms`);
}

let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const A = client('A');
const B = client('B');
const C = client('C', true);

await step('A connects and controls', async () => {
  const s = waitFor(A.rpc, 'session');
  A.conn.connect();
  await s;
  if (A.conn.role !== 'controller') throw new Error(`role ${A.conn.role}`);
  await A.rpc.startScreenStream();
  await A.rpc.ping();
});

await step('B takes over, A becomes a viewer and stays connected', async () => {
  const demoted = waitFor(A.conn, 'role', (r) => r === 'viewer');
  const s = waitFor(B.rpc, 'session');
  B.conn.connect();
  await demoted;
  await s;
  if (B.conn.role !== 'controller') throw new Error(`B role ${B.conn.role}`);
  await B.rpc.startScreenStream();
  await sleep(300);
  if (!A.conn.open) throw new Error('A was closed');
});

await step('A (viewer) receives frames from B\'s stream', async () => `${await framesWithin(A)} frame(s)`);

await step('A (viewer) cannot send', async () => {
  await A.rpc.ping().then(() => { throw new Error('ping went through'); }, () => {});
  const r = await A.conn.request({ type: 'txfree' }, 3000);
  if (r.type !== 'error' || r.error !== 'viewer') throw new Error(`answer ${JSON.stringify(r)}`);
  // Raw bytes from a viewer are dropped by the backend: B must not see an answer to them.
  const { frameMain } = await import('../js/proto.js');
  A.conn.sendBinary(frameMain({ commandId: 4242, systemPingRequest: { data: new Uint8Array(0) } }));
  await B.rpc.ping();
  return 'request refused (viewer), raw bytes dropped';
});

await step('B leaves, A is promoted and works', async () => {
  const promoted = waitFor(A.conn, 'role', (r) => r === 'controller');
  const s = waitFor(A.rpc, 'session');
  B.conn.close();
  await promoted;
  await s;
  await A.rpc.startScreenStream();
  await A.rpc.ping();
  return `${await framesWithin(A)} frame(s)`;
});

await step('C joins as a viewer without taking control', async () => {
  const s = waitFor(C.conn, 'role');
  C.conn.connect();
  const role = await s;
  if (role !== 'viewer') throw new Error(`C role ${role}`);
  if (A.conn.role !== 'controller') throw new Error('A lost control');
  return `${await framesWithin(C)} frame(s)`;
});

await step('C takes control, A becomes a viewer', async () => {
  const demoted = waitFor(A.conn, 'role', (r) => r === 'viewer');
  const s = waitFor(C.rpc, 'session');
  await C.conn.takeControl();
  await demoted;
  await s;
  await C.rpc.startScreenStream();
  await C.rpc.ping();
  return `A got ${await framesWithin(A)} frame(s) from C's stream`;
});

C.conn.close();
await sleep(300);
A.conn.close();
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
