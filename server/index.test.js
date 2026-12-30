const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const WebSocket = require('ws');

let child;
let port;

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port: p } = srv.address();
      srv.close(() => resolve(p));
    });
  });

before(async () => {
  port = await freePort();
  child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`server exited early (${code})`)));
    child.stdout.on('data', (d) => {
      if (String(d).includes('Server running')) resolve();
    });
  });
  child.removeAllListeners('exit');
});

after(() => {
  if (child) {
    child.stdout.destroy();
    child.kill();
  }
});

const createRoom = async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST' });
  return { res, body: await res.json() };
};

// Connects and records every message and the close code.
const connect = (roomId, role) =>
  new Promise((resolve, reject) => {
    const url = `ws://127.0.0.1:${port}/ws?room=${roomId}${role ? `&role=${role}` : ''}`;
    const ws = new WebSocket(url);
    const conn = { ws, messages: [], closeCode: null, closed: null };
    conn.closed = new Promise((res) => {
      ws.on('close', (code) => { conn.closeCode = code; res(code); });
    });
    ws.on('message', (d) => {
      const msg = JSON.parse(d.toString());
      conn.messages.push(msg);
      conn.waiters?.forEach((w) => w());
    });
    ws.on('error', reject);
    ws.on('open', () => resolve(conn));
  });

const waitFor = (conn, predicate, ms = 2000) =>
  new Promise((resolve, reject) => {
    const check = () => conn.messages.find(predicate);
    const found = check();
    if (found) return resolve(found);
    const timer = setTimeout(() => reject(new Error('timed out waiting for message')), ms);
    conn.waiters = [...(conn.waiters || []), () => {
      const m = check();
      if (m) { clearTimeout(timer); resolve(m); }
    }];
  });

const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const connectHost = async (roomId, token) => {
  const host = await connect(roomId, 'host');
  send(host, { type: 'auth', token });
  await waitFor(host, (m) => m.type === 'auth_ok');
  return host;
};

test('POST /api/rooms returns roomId and hostToken, not cacheable', async () => {
  const { res, body } = await createRoom();
  assert.equal(res.status, 200);
  assert.match(body.roomId, /^[0-9a-f]{8}$/);
  assert.equal(typeof body.hostToken, 'string');
  assert.ok(Buffer.from(body.hostToken, 'hex').length >= 32);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const second = await createRoom();
  assert.notEqual(second.body.hostToken, body.hostToken);
});

test('correct token can publish and the viewer receives it', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const viewer = await connect(roomId);
  await waitFor(viewer, (m) => m.type === 'waiting');
  const host = await connectHost(roomId, hostToken);
  send(host, { type: 'state', payload: { score: 7 } });
  const got = await waitFor(viewer, (m) => m.type === 'state');
  assert.deepEqual(got.payload, { score: 7 });
  host.ws.close();
  viewer.ws.close();
});

for (const [name, firstMessage] of [
  ['wrong token', () => ({ type: 'auth', token: 'nope' })],
  ['missing token', () => ({ type: 'auth' })],
  ['non-string token', () => ({ type: 'auth', token: 12345 })],
  ['state before auth', () => ({ type: 'state', payload: { score: 999 } })],
]) {
  test(`${name} is closed with 4003 and the real host is unaffected`, async () => {
    const { body: { roomId, hostToken } } = await createRoom();
    const viewer = await connect(roomId);
    const realHost = await connectHost(roomId, hostToken);
    send(realHost, { type: 'state', payload: { score: 1 } });
    await waitFor(viewer, (m) => m.type === 'state');
    const before = viewer.messages.length;

    const attacker = await connect(roomId, 'host');
    send(attacker, firstMessage());
    assert.equal(await attacker.closed, 4003);
    // Anything sent after being rejected must not matter either.
    assert.equal(attacker.messages.length, 0);

    await sleep(100);
    assert.equal(realHost.ws.readyState, WebSocket.OPEN);
    assert.equal(realHost.closeCode, null);
    assert.equal(viewer.messages.length, before, 'viewer received nothing from the attack');
    assert.ok(!viewer.messages.some((m) => m.type === 'host_disconnected'));

    send(realHost, { type: 'state', payload: { score: 2 } });
    await waitFor(viewer, (m) => m.type === 'state' && m.payload.score === 2);

    // A late joiner still sees the real state.
    const late = await connect(roomId);
    const lateState = await waitFor(late, (m) => m.type === 'state');
    assert.deepEqual(lateState.payload, { score: 2 });

    realHost.ws.close();
    viewer.ws.close();
    late.ws.close();
  });
}

test('a different first message (not auth) closes with 4003', async () => {
  const { body: { roomId } } = await createRoom();
  const attacker = await connect(roomId, 'host');
  attacker.ws.send('not json');
  assert.equal(await attacker.closed, 4003);
});

test('host that never authenticates is closed with 4003 after 5 seconds', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const realHost = await connectHost(roomId, hostToken);
  const idle = await connect(roomId, 'host');
  const started = Date.now();
  assert.equal(await idle.closed, 4003);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 4500 && elapsed < 8000, `closed after ${elapsed}ms`);
  assert.equal(realHost.ws.readyState, WebSocket.OPEN);
  realHost.ws.close();
});

// Rejection is terminal: frames pipelined behind a bad first message, including
// a valid auth, must neither replace the real host nor change the room state.
for (const [name, bad] of [
  ['state', () => ({ type: 'state', payload: { score: 999 } })],
  ['wrong token', () => ({ type: 'auth', token: 'nope' })],
  ['missing token', () => ({ type: 'auth' })],
]) {
  test(`invalid first message (${name}) followed by a valid auth cannot take over`, async () => {
    const { body: { roomId, hostToken } } = await createRoom();
    const viewer = await connect(roomId);
    const realHost = await connectHost(roomId, hostToken);
    send(realHost, { type: 'state', payload: { score: 1 } });
    await waitFor(viewer, (m) => m.type === 'state');
    const before = viewer.messages.length;

    const attacker = await connect(roomId, 'host');
    // All in the same tick so the frames reach the server back to back.
    send(attacker, bad());
    send(attacker, { type: 'auth', token: hostToken });
    send(attacker, { type: 'state', payload: { score: 666 } });
    assert.equal(await attacker.closed, 4003);
    assert.equal(attacker.messages.length, 0, 'attacker never got auth_ok');

    await sleep(150);
    assert.equal(realHost.ws.readyState, WebSocket.OPEN);
    assert.equal(realHost.closeCode, null);
    assert.equal(viewer.messages.length, before, 'viewer received nothing');

    send(realHost, { type: 'state', payload: { score: 2 } });
    await waitFor(viewer, (m) => m.type === 'state' && m.payload.score === 2);
    const late = await connect(roomId);
    assert.deepEqual((await waitFor(late, (m) => m.type === 'state')).payload, { score: 2 });
    [realHost, viewer, late].forEach((c) => c.ws.close());
  });
}

test('a late auth after the 5 second timeout cannot take over', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const viewer = await connect(roomId);
  const realHost = await connectHost(roomId, hostToken);
  send(realHost, { type: 'state', payload: { score: 1 } });
  await waitFor(viewer, (m) => m.type === 'state');
  const before = viewer.messages.length;

  const idle = await connect(roomId, 'host');
  // Stop reading so the client does not see the server's close frame yet and
  // can still send a valid auth after the server's timer has already fired.
  idle.ws._socket.pause();
  await sleep(5300);
  send(idle, { type: 'auth', token: hostToken });
  send(idle, { type: 'state', payload: { score: 666 } });
  idle.ws._socket.resume();
  assert.equal(await idle.closed, 4003);
  assert.equal(idle.messages.length, 0, 'timed-out socket never got auth_ok');
  await sleep(150);

  assert.equal(realHost.ws.readyState, WebSocket.OPEN);
  assert.equal(realHost.closeCode, null);
  assert.equal(viewer.messages.length, before, 'viewer received nothing');
  send(realHost, { type: 'state', payload: { score: 2 } });
  await waitFor(viewer, (m) => m.type === 'state' && m.payload.score === 2);
  [realHost, viewer].forEach((c) => c.ws.close());
});

test('messages from a viewer change nothing', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const viewer = await connect(roomId);
  const other = await connect(roomId);
  const host = await connectHost(roomId, hostToken);
  send(host, { type: 'state', payload: { score: 5 } });
  await waitFor(other, (m) => m.type === 'state');
  const before = other.messages.length;

  send(viewer, { type: 'state', payload: { score: 666 } });
  send(viewer, { type: 'auth', token: hostToken });
  send(viewer, { type: 'state', payload: { score: 667 } });
  await sleep(150);

  assert.equal(viewer.ws.readyState, WebSocket.OPEN);
  assert.equal(other.messages.length, before);
  const late = await connect(roomId);
  assert.deepEqual((await waitFor(late, (m) => m.type === 'state')).payload, { score: 5 });
  // A connection with an unknown role is a viewer too.
  const odd = await connect(roomId, 'admin');
  send(odd, { type: 'state', payload: { score: 13 } });
  await sleep(150);
  assert.equal(other.messages.length, before);
  [host, viewer, other, late, odd].forEach((c) => c.ws.close());
});

test('no message to a viewer contains the token', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const viewer = await connect(roomId);
  const host = await connectHost(roomId, hostToken);
  send(host, { type: 'state', payload: { score: 3 } });
  await waitFor(viewer, (m) => m.type === 'state');
  const attacker = await connect(roomId, 'host');
  send(attacker, { type: 'auth', token: 'wrong' });
  await attacker.closed;
  host.ws.close();
  await host.closed;
  await waitFor(viewer, (m) => m.type === 'host_disconnected');
  const late = await connect(roomId);
  await waitFor(late, (m) => m.type === 'state');

  for (const conn of [viewer, late, attacker]) {
    assert.ok(conn.messages.length > 0 || conn === attacker);
    assert.ok(!JSON.stringify(conn.messages).includes(hostToken));
  }
  viewer.ws.close();
  late.ws.close();
});

test('the real host can reconnect with its token', async () => {
  const { body: { roomId, hostToken } } = await createRoom();
  const viewer = await connect(roomId);
  const first = await connectHost(roomId, hostToken);
  send(first, { type: 'state', payload: { score: 1 } });
  await waitFor(viewer, (m) => m.type === 'state');

  first.ws.close();
  await first.closed;
  await waitFor(viewer, (m) => m.type === 'host_disconnected');

  const second = await connectHost(roomId, hostToken);
  send(second, { type: 'state', payload: { score: 2 } });
  await waitFor(viewer, (m) => m.type === 'state' && m.payload.score === 2);

  // Reconnecting while the old socket is still open replaces it.
  const third = await connectHost(roomId, hostToken);
  await second.closed;
  send(third, { type: 'state', payload: { score: 3 } });
  await waitFor(viewer, (m) => m.type === 'state' && m.payload.score === 3);
  third.ws.close();
  viewer.ws.close();
});

test('unknown room closes with 4004', async () => {
  const conn = await connect('deadbeef', 'host');
  assert.equal(await conn.closed, 4004);
});
