import type { KnifeId, Profile } from '../../shared/protocol.js';
import { KNIVES } from '../../shared/protocol.js';

const KEY = 'edge_profile';

const clean = (n: string) =>
  (n || '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 16) || `Agent${Math.floor(Math.random() * 9000 + 1000)}`;

/**
 * In peer-to-peer play there is no server to own your profile, so it lives in
 * this browser. Stats are counted locally by whichever peer is hosting and
 * applied to your own copy.
 */
export function loadProfile(name?: string): Profile {
  let p: Profile | null = null;
  try { p = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { p = null; }
  if (!p) {
    p = {
      id: crypto.randomUUID().slice(0, 12),
      name: clean(name ?? ''),
      kills: 0, deaths: 0, wins: 0, matches: 0, bestStreak: 0, timePlayed: 0,
      knife: 'standard', unlocked: ['standard', 'tanto'],
      sens: 1, fov: 95,
    };
  }
  if (name && clean(name) !== p.name) p.name = clean(name);
  p.unlocked = (p.unlocked ?? ['standard']).filter((id) => KNIVES.some((k) => k.id === id));
  saveProfile(p);
  return p;
}

export function saveProfile(p: Profile) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

export function applyStats(p: Profile, d: { kills?: number; deaths?: number; win?: boolean; streak?: number; time?: number; match?: boolean }): Profile {
  const n: Profile = { ...p };
  n.kills += d.kills ?? 0;
  n.deaths += d.deaths ?? 0;
  if (d.win) n.wins += 1;
  if (d.match) n.matches += 1;
  if (d.streak && d.streak > n.bestStreak) n.bestStreak = d.streak;
  n.timePlayed += d.time ?? 0;
  const unlocks: [number, KnifeId][] = [[10, 'cleaver'], [25, 'karambit'], [60, 'shard']];
  for (const [need, id] of unlocks) if (n.kills >= need && !n.unlocked.includes(id)) n.unlocked.push(id);
  saveProfile(n);
  return n;
}
