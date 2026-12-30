const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const { randomBytes, createHash, timingSafeEqual } = require('crypto');

const app = express();
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

// rooms: Map<roomId, { hostWs, hostToken, viewers: Set<WebSocket>, state: object|null }>
const rooms = new Map();

const AUTH_TIMEOUT_MS = 5_000;
const AUTH_FAILED = 4003;

const sha256 = (value) => createHash('sha256').update(value).digest();

// Constant-time token check; anything that is not a string never matches.
const tokenMatches = (expected, given) =>
  typeof given === 'string' && timingSafeEqual(sha256(expected), sha256(given));

app.post('/api/rooms', (req, res) => {
  const roomId = randomBytes(4).toString('hex');
  const hostToken = randomBytes(32).toString('hex');
  rooms.set(roomId, { hostWs: null, hostToken, viewers: new Set(), state: null });
  setTimeout(() => rooms.delete(roomId), 24 * 60 * 60 * 1000);
  res.set('Cache-Control', 'no-store');
  res.json({ roomId, hostToken });
});

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/ws') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

// Heartbeat: detect dead connections every 30s
const HEARTBEAT_MS = 30_000;
const MAX_VIEWERS_PER_ROOM = 50;
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  const url = new URL(req.url, 'http://localhost');
  const roomId = url.searchParams.get('room');
  const role = url.searchParams.get('role');

  if (!roomId || !rooms.has(roomId)) {
    ws.send(JSON.stringify({ type: 'error', message: 'Room not found' }));
    ws.close(4004, 'Room not found');
    return;
  }

  const room = rooms.get(roomId);

  if (role === 'host') {
    // No rights until the first message authenticates with the host token.
    // Rejection is terminal: once rejected, every later frame is ignored, even
    // frames that were already queued behind the failed first message.
    let authState = 'pending'; // 'pending' | 'authed' | 'rejected'
    const reject = () => {
      authState = 'rejected';
      clearTimeout(authTimer);
      ws.close(AUTH_FAILED, 'Unauthorized');
    };
    const authTimer = setTimeout(() => {
      if (authState === 'pending') reject();
    }, AUTH_TIMEOUT_MS);

    ws.on('message', (data) => {
      if (authState === 'rejected' || ws.readyState !== 1) return;

      let msg = null;
      try {
        msg = JSON.parse(data.toString());
      } catch (_) {}

      if (authState === 'pending') {
        if (msg && msg.type === 'auth' && tokenMatches(room.hostToken, msg.token)) {
          authState = 'authed';
          clearTimeout(authTimer);
          if (room.hostWs && room.hostWs !== ws) room.hostWs.close();
          room.hostWs = ws;
          ws.send(JSON.stringify({ type: 'auth_ok' }));
        } else {
          reject();
        }
        return;
      }

      // A host that was replaced by a newer connection may not publish anymore.
      if (room.hostWs !== ws) return;

      if (msg && msg.type === 'state') {
        room.state = msg.payload;
        for (const viewer of room.viewers) {
          if (viewer.readyState === 1) {
            viewer.send(JSON.stringify({ type: 'state', payload: room.state }));
          }
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (room.hostWs === ws) {
        room.hostWs = null;
        for (const viewer of room.viewers) {
          if (viewer.readyState === 1) {
            viewer.send(JSON.stringify({ type: 'host_disconnected' }));
          }
        }
      }
    });
  } else {
    // Viewers are read-only: no message handler, everything they send is ignored.
    room.viewers.add(ws);

    if (room.state) {
      ws.send(JSON.stringify({ type: 'state', payload: room.state }));
    } else {
      ws.send(JSON.stringify({ type: 'waiting' }));
    }

    ws.on('close', () => room.viewers.delete(ws));
  }
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
