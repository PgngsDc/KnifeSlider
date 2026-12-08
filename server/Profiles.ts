import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Profile, KnifeId } from '../shared/protocol.js';
import { KNIVES } from '../shared/protocol.js';

const DIR = process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data');
const FILE = path.join(DIR, 'profiles.json');

type Store = Record<string, Profile & { token: string }>;

let store: Store = {};
let dirty = false;

function load() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    if (fs.existsSync(FILE)) store = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) { console.error('[profiles] load failed', e); store = {}; }
}
load();

function flush() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(store), 'utf8');
  } catch (e) { console.error('[profiles] save failed', e); }
}
setInterval(flush, 5000).unref?.();
process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { flush(); process.exit(0); });
}

const clean = (n: string) =>
  (n || '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 16) || `Agent${Math.floor(Math.random() * 9000 + 1000)}`;

export function authenticate(token: string | null, name: string): Profile & { token: string } {
  if (token && store[token]) {
    const p = store[token];
    if (name && clean(name) !== p.name) { p.name = clean(name); dirty = true; }
    return p;
  }
  const newToken = crypto.randomBytes(16).toString('hex');
  const p: Profile & { token: string } = {
    token: newToken,
    id: crypto.randomBytes(6).toString('hex'),
    name: clean(name),
    kills: 0, deaths: 0, wins: 0, matches: 0, bestStreak: 0, timePlayed: 0,
    knife: 'standard', unlocked: ['standard', 'tanto'],
    sens: 1.0, fov: 95,
  };
  store[newToken] = p;
  dirty = true;
  return p;
}

export function update(token: string, patch: Partial<Profile>) {
  const p = store[token];
  if (!p) return;
  Object.assign(p, patch);
  dirty = true;
}

export function addStats(token: string, d: { kills?: number; deaths?: number; win?: boolean; streak?: number; time?: number; match?: boolean }) {
  const p = store[token];
  if (!p) return;
  p.kills += d.kills ?? 0;
  p.deaths += d.deaths ?? 0;
  if (d.win) p.wins += 1;
  if (d.match) p.matches += 1;
  if (d.streak && d.streak > p.bestStreak) p.bestStreak = d.streak;
  p.timePlayed += d.time ?? 0;
  // unlock knives by milestones
  const unlocks: [number, KnifeId][] = [[10, 'cleaver'], [25, 'karambit'], [60, 'shard']];
  for (const [need, id] of unlocks) {
    if (p.kills >= need && !p.unlocked.includes(id)) p.unlocked.push(id);
  }
  p.unlocked = p.unlocked.filter((id) => KNIVES.some((k) => k.id === id));
  dirty = true;
}

export function get(token: string) { return store[token]; }

export function leaderboard(limit = 20) {
  return Object.values(store)
    .filter((p) => p.matches > 0)
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
    .slice(0, limit)
    .map(({ name, kills, deaths, wins, matches, bestStreak }) => ({ name, kills, deaths, wins, matches, bestStreak }));
}
