/**
 * Integration test: two real socket.io clients against one server, no browser.
 * Verifies movement authority, melee validation, kills, scoring, throws and
 * that a lying client cannot move itself.
 *
 *   node scripts/combat-test.mjs          (server must be running on :3000)
 */
import { io } from 'socket.io-client';

const URL = process.env.URL ?? 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient(name) {
  const s = io(URL, { transports: ['websocket'] });
  const c = { s, name, id: null, pos: { x: 0, y: 0, z: 0 }, hp: 100, seq: 1, kills: [], room: null, knives: 1, others: [], projectiles: [] };
  s.on('snapshot', (snap) => {
    const me = snap.players.find((p) => p.id === c.id);
    if (me) { c.pos = { x: me.x, y: me.y, z: me.z }; c.hp = me.hp; }
    c.others = snap.players.filter((p) => p.id !== c.id);
    c.projectiles = snap.projectiles;
  });
  s.on('kill', (k) => c.kills.push(k));
  s.on('roomState', (r) => { c.room = r; });
  s.on('joined', (p) => { c.id = p.you; c.room = p.room; c.pos = p.spawn; });
  s.on('ammo', (p) => { c.knives = p.knives; });
  return c;
}

const auth = (c) => new Promise((res) => c.s.emit('auth', { token: c.token ?? null, name: c.name }, (r) => {
  c.token = r.token;   // the server-issued profile token; reused to reconnect
  res(r);
}));
/** `joined` can arrive before we could attach a one-shot listener, so poll state. */
const waitFor = async (fn, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50); }
  return false;
};

function sendInput(c, { mx = 0, mz = 0, yaw = 0, sprint = false, crouch = false, jump = false } = {}) {
  c.s.emit('input', {
    seq: c.seq++, dt: 0.033, mx, mz, yaw, pitch: 0, jump, sprint, crouch,
    x: c.pos.x, y: c.pos.y, z: c.pos.z, vx: 0, vy: 0, vz: 0,
  });
}

const yawTo = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));

let failures = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

const A = makeClient('TesterA');
const B = makeClient('TesterB');

await Promise.all([auth(A), auth(B)]);
await new Promise((res) => A.s.emit('createRoom', { mode: '1v1', mapId: 'vault', isPrivate: true }, res));
check('A entered a room', await waitFor(() => A.id && A.room));
await new Promise((res) => B.s.emit('joinRoom', { code: A.room.code }, res));
check('B entered a room', await waitFor(() => B.id && B.room));
await sleep(700);

check('both clients joined one room', A.room?.players.length === 2 && B.room?.players.length === 2,
  (A.room?.players ?? []).map((p) => p.name).join(', '));
check('match went live with 2 players', A.room?.phase === 'live', `phase=${A.room?.phase}`);
check('teams assigned for 1v1', A.room?.players[0].team !== A.room?.players[1].team);

const startDist = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z);
check('players spawn apart', startDist > 10, `${startDist.toFixed(1)}m`);

// --- the server moves A purely from its inputs ---
const aStart = { ...A.pos };
for (let i = 0; i < 60; i++) {
  sendInput(A, { mz: 1, sprint: true, yaw: yawTo(A.pos, B.pos) });
  sendInput(B, { yaw: yawTo(B.pos, A.pos) });
  await sleep(33);
}
const travelled = Math.hypot(A.pos.x - aStart.x, A.pos.z - aStart.z);
check('server moved A from its inputs', travelled > 8, `${travelled.toFixed(1)}m travelled`);

// --- a swing from too far away must do nothing ---
const farDist = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z);
if (farDist > 6) {
  A.s.emit('melee', { seq: A.seq, yaw: yawTo(A.pos, B.pos), pitch: 0 });
  await sleep(350);
  check('melee out of range does no damage', B.hp === 100, `B hp=${B.hp} at ${farDist.toFixed(1)}m`);
} else {
  check('melee out of range does no damage', true, 'skipped, already in range');
}

// --- close in, then hold position and swing on cooldown ---
let swings = 0;
let lastD = Infinity, stalled = 0;
for (let i = 0; i < 700 && A.kills.length === 0; i++) {
  const yaw = yawTo(A.pos, B.pos);
  const d = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z);
  if (d > 1.8) {
    // approach, with crude avoidance of the arena's raised centre block
    if (d > lastD - 0.02) stalled++; else stalled = 0;
    lastD = d;
    const dodging = stalled > 6;
    sendInput(A, { mz: 1, mx: dodging ? 1 : 0, sprint: true, yaw, jump: dodging && i % 4 === 0 });
  } else {
    // in range: stand still and swing as fast as the cooldown allows
    sendInput(A, { yaw });
    if (i % 15 === 0) { A.s.emit('melee', { seq: A.seq, yaw, pitch: 0 }); swings++; }
  }
  sendInput(B, { yaw: yawTo(B.pos, A.pos) });
  await sleep(33);
}
check('melee damaged and eliminated B', A.kills.length > 0, `${swings} swings`);
if (A.kills.length) {
  const k = A.kills[0];
  check('kill event names both players', k.killerName === 'TesterA' && k.victimName === 'TesterB',
    `${k.killerName} -> ${k.victimName} (${k.method})`);
  check('kill feed reached the victim too', B.kills.length > 0);
}
await sleep(500);
const aMeta = A.room.players.find((p) => p.name === 'TesterA');
const bMeta = A.room.players.find((p) => p.name === 'TesterB');
check('scoreboard recorded the kill', aMeta?.kills === 1 && bMeta?.deaths === 1, `A ${aMeta?.kills}k  B ${bMeta?.deaths}d`);
check('team score incremented', A.room.teamScore[aMeta.team] === 1, JSON.stringify(A.room.teamScore));

// --- respawn ---
await sleep(3400);
check('victim respawned with full health', B.hp === 100, `B hp=${B.hp}`);

// --- thrown knife is simulated by the server ---
A.s.emit('throwKnife', { seq: A.seq, yaw: yawTo(A.pos, B.pos), pitch: 0.1 });
await sleep(120);
check('server spawned a projectile', (A.projectiles?.length ?? 0) > 0, `${A.projectiles?.length ?? 0} in flight`);
check('throwing consumed the knife', A.knives === 0, `knives=${A.knives}`);
await sleep(1500);
A.s.emit('recall');
await sleep(500);
check('recall returned the knife', A.knives === 1, `knives=${A.knives}`);

// --- a thrown knife damages a player, validated server-side ---
{
  const hpBefore = B.hp;
  let hit = false;
  for (let i = 0; i < 90 && !hit; i++) {
    const yaw = yawTo(A.pos, B.pos);
    const d = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z);
    sendInput(A, { mz: d > 6 ? 1 : 0, sprint: true, yaw });
    sendInput(B, { yaw: yawTo(B.pos, A.pos) });
    if (d < 8 && A.knives > 0) A.s.emit('throwKnife', { seq: A.seq, yaw, pitch: 0.06 });
    if (B.hp < hpBefore) hit = true;
    await sleep(33);
  }
  check('thrown knife damaged the target', hit, `B hp=${B.hp}`);
}

// --- reconnecting keeps the player in the same match ---
{
  const codeBefore = B.room.code;
  const killsBefore = B.room.players.find((p) => p.name === 'TesterB')?.deaths ?? 0;
  B.s.disconnect();
  await sleep(900);
  B.s.connect();
  await waitFor(() => B.s.connected, 5000);
  await auth(B);       // same token, so the server recognises the returning player
  await new Promise((res) => B.s.emit('joinRoom', { code: codeBefore }, res));
  const back = await waitFor(() => B.room?.code === codeBefore && B.room.players.length === 2, 6000);
  check('player can rejoin the same match', back, `code=${B.room?.code} players=${B.room?.players.length}`);
  void killsBefore;
}

// --- a lying client cannot move itself ---
const before = { ...A.pos };
for (let i = 0; i < 20; i++) {
  A.s.emit('input', {
    seq: A.seq++, dt: 0.5, mx: 0, mz: 1, yaw: 0, pitch: 0, jump: false, sprint: true, crouch: false,
    x: before.x + 500, y: before.y, z: before.z + 500, vx: 999, vy: 0, vz: 999,
  });
  await sleep(33);
}
const leap = Math.hypot(A.pos.x - before.x, A.pos.z - before.z);
check('client-claimed teleport is ignored', leap < 30, `moved ${leap.toFixed(1)}m`);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
A.s.close();
B.s.close();
process.exit(failures === 0 ? 0 : 1);
