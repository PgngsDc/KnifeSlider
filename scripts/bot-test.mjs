/**
 * Integration test: bots in an offline-style practice room.
 *
 * Bots run through the same input/movement/combat validation as humans, so this
 * drives a real server and checks they move, fight and score.
 *
 * Usage: npm run dev:server, then: node scripts/bot-test.mjs
 */
import { io } from 'socket.io-client';

const URL = process.env.SERVER_URL ?? 'http://127.0.0.1:3000';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
  if (!ok) fails++;
};

const c = io(URL, { transports: ['websocket'] });
await new Promise((r) => c.on('connect', r));
await new Promise((r) => c.emit('auth', { name: 'BotTester', token: null }, r));

const created = await new Promise((r) =>
  c.emit('createRoom', { mode: 'practice', isPrivate: true, bots: 3, botSkill: 1 }, r));
check(created.ok, 'created a practice room with bots', `code=${created.code}`);

let room = null;
const snaps = [];
const kills = [];
c.on('roomState', (r) => (room = r));
c.on('snapshot', (s) => snaps.push(s));
c.on('kill', (k) => kills.push(k));

await wait(1500);
const bots = room.players.filter((p) => p.bot);
check(bots.length === 3, 'three bots joined the room', bots.map((b) => b.name).join(', '));
check(room.players.filter((p) => !p.bot).length === 1, 'exactly one human in the room');
check(room.phase === 'live', 'match goes live with one human plus bots', `phase=${room.phase}`);

const first = snaps.at(-1);
// bots hesitate before swinging and have a cooldown, so give them room to fight
await wait(26000);
const last = snaps.at(-1);

const movedBots = bots.filter((b) => {
  const a = first.players.find((p) => p.id === b.id);
  const z = last.players.find((p) => p.id === b.id);
  return a && z && Math.hypot(z.x - a.x, z.z - a.z) > 3;
});
check(movedBots.length === bots.length, 'every bot navigated the map', `${movedBots.length}/${bots.length} moved >3m`);
check(kills.length > 0, 'elite bots landed server-validated kills', `${kills.length} kills`);
check(room.players.some((p) => p.bot && p.kills > 0), 'bot kills are scored on the scoreboard',
  room.players.filter((p) => p.bot).map((p) => `${p.name} ${p.kills}/${p.deaths}`).join(', '));

const removed = await new Promise((r) => { c.emit('setBots', { count: 0 }); setTimeout(() => r(room), 600); });
check(removed.players.filter((p) => p.bot).length === 0, 'bots can be removed mid-match');

c.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
process.exit(fails ? 1 : 0);
