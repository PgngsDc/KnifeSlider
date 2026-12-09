import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Matchmaker } from './Matchmaker.js';
import * as Profiles from './Profiles.js';
import { MODE_INFO, type GameMode, type KnifeId } from '../shared/protocol.js';
import { handleSignal, kvFromEnv, memoryKV, type SignalRequest } from '../shared/signal.js';
import type { Room } from './Room.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const app = express();
const server = http.createServer(app);
// Comma-separated list, e.g. CLIENT_ORIGIN=https://edge.vercel.app
// Unset means "reflect any origin", which is fine for local dev.
const allowed = (process.env.CLIENT_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const corsOrigin = allowed.length ? allowed : true;

const io = new Server(server, {
  cors: { origin: corsOrigin, credentials: false },
  pingInterval: 5000,
  pingTimeout: 12000,
});
const mm = new Matchmaker(io);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (corsOrigin === true || allowed.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Peer-to-peer rendezvous, so `npm run dev` exercises the same path the
// Vercel function serves in production.
const foundKV = kvFromEnv(process.env);
const signalKV = foundKV?.kv ?? memoryKV();
app.get('/api/signal', (_req, res) => res.json({
  ok: true,
  storage: foundKV?.source ?? 'process memory (single instance)',
  ready: true,
  note: 'Single-process server: lobbies are shared by definition.',
}));
app.post('/api/signal', express.json({ limit: '64kb' }), async (req, res) => {
  try {
    res.json(await handleSignal(signalKV, req.body as SignalRequest));
  } catch (e) {
    console.error('[signal]', e);
    res.status(500).json({ ok: false, error: 'signal failed' });
  }
});

app.get('/api/health', (_req, res) => res.json({ ok: true, ...mm.stats() }));
app.get('/api/lobbies', (_req, res) => res.json(mm.lobbies()));
app.get('/api/leaderboard', (_req, res) => res.json(Profiles.leaderboard()));

if (process.env.NODE_ENV === 'production') {
  const dist = path.resolve(__dirname, '../dist');
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

type Session = { token: string; id: string; name: string; knife: KnifeId; room: Room | null };
const sessions = new Map<string, Session>();

io.on('connection', (socket) => {
  let s: Session = { token: '', id: '', name: '', knife: 'standard', room: null };
  sessions.set(socket.id, s);

  socket.on('auth', ({ token, name }, cb) => {
    const p = Profiles.authenticate(token ?? null, name ?? '');
    s.token = p.token; s.id = p.id; s.name = p.name; s.knife = p.knife;
    const { token: _t, ...profile } = p;
    cb?.({ profile: { ...profile }, token: p.token });
  });

  const enter = (room: Room) => {
    if (s.room) { s.room.remove(socket.id, true); socket.leave(s.room.code); }
    s.room = room;
    socket.join(room.code);
    const p = room.addSocket(socket, s.id, s.token, s.name, s.knife);
    socket.emit('joined', {
      room: room.state(), you: p.id, mapId: room.mapId,
      spawn: { x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z, yaw: p.move.yaw },
    });
  };

  socket.on('quickplay', ({ mode }, cb) => {
    if (!s.token) return cb?.({ ok: false, error: 'not authenticated' });
    const m: GameMode = (MODE_INFO as Record<string, unknown>)[mode] ? (mode as GameMode) : 'ffa';
    const room = mm.findOrCreate(m);
    enter(room);
    cb?.({ ok: true, code: room.code });
  });

  socket.on('createRoom', ({ mode, mapId, isPrivate, bots, botSkill }, cb) => {
    if (!s.token) return cb?.({ ok: false, error: 'not authenticated' });
    const m: GameMode = (MODE_INFO as Record<string, unknown>)[mode] ? (mode as GameMode) : 'ffa';
    const room = mm.create(m, mapId, !!isPrivate);
    enter(room);
    if (bots) room.setBotCount(bots, botSkill);
    cb?.({ ok: true, code: room.code });
  });

  // Bots are for solo practice and private lobbies; a public match stays human.
  socket.on('setBots', ({ count, skill }) => {
    const room = s.room;
    if (!room || (!room.isPrivate && room.mode !== 'practice')) return;
    room.setBotCount(Number(count) || 0, skill);
  });

  socket.on('joinRoom', ({ code }, cb) => {
    const room = mm.get((code ?? '').trim().toUpperCase());
    if (!room) return cb?.({ ok: false, error: 'No match with that code' });
    if (room.isFull) return cb?.({ ok: false, error: 'That match is full' });
    enter(room);
    cb?.({ ok: true });
  });

  socket.on('leaveRoom', () => {
    if (!s.room) return;
    s.room.remove(socket.id, true);
    socket.leave(s.room.code);
    s.room = null;
  });

  socket.on('listLobbies', (cb) => cb?.(mm.lobbies()));

  socket.on('setKnife', ({ knife }) => {
    s.knife = knife;
    Profiles.update(s.token, { knife });
    const p = s.room?.players.get(socket.id);
    if (p) p.knife = knife;
  });

  socket.on('setSettings', (patch) => Profiles.update(s.token, patch));

  socket.on('input', (msg) => s.room?.handleInput(socket.id, msg));
  socket.on('melee', (msg) => s.room?.handleMelee(socket.id, msg));
  socket.on('throwKnife', (msg) => s.room?.handleThrow(socket.id, msg));
  socket.on('recall', () => s.room?.handleRecall(socket.id));

  socket.on('ping', (t, cb) => {
    cb?.(t);
    const p = s.room?.players.get(socket.id);
    if (p) p.ping = Math.max(0, Math.min(999, Date.now() - t));
  });

  socket.on('disconnect', () => {
    s.room?.remove(socket.id);
    sessions.delete(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[edge] game server listening on :${PORT}`);
  console.log(`[edge] allowed origins: ${allowed.length ? allowed.join(', ') : '(any)'}`);
});
