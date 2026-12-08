/**
 * Rendezvous for peer-to-peer matches: a lobby directory plus a per-peer
 * mailbox for WebRTC offers, answers and ICE candidates. Pure logic over a
 * tiny key-value interface so it can run on a Vercel function backed by
 * Upstash/Vercel KV, or in memory on the dev server.
 *
 * Nothing about gameplay passes through here — only the handshake.
 */
import type { GameMode } from './protocol.js';

export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  /** keys matching a prefix; the lobby list is the only scan we need */
  scan(prefix: string): Promise<string[]>;
}

export type SignalMsg = { type: string; from: string; [k: string]: unknown };

export type LobbyRecord = {
  code: string; mode: GameMode; mapId: string; isPrivate: boolean;
  host: string; players: number; max: number; updated: number;
};

const ROOM_TTL = 45;      // a host heartbeats every ~10s
const MAILBOX_TTL = 60;
const MAX_MAILBOX = 64;

const roomKey = (code: string) => `edge:room:${code.toUpperCase()}`;
const boxKey = (code: string, peer: string) => `edge:mb:${code.toUpperCase()}:${peer}`;

const ALPHABET = 'ACDEFGHJKLMNPQRSTUVWXYZ23456789';
export const makeCode = () =>
  Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');

export type SignalRequest =
  | { op: 'host'; code: string; mode: GameMode; mapId: string; isPrivate: boolean; peerId: string; max: number; players: number }
  | { op: 'heartbeat'; code: string; peerId: string; players: number }
  | { op: 'close'; code: string; peerId: string }
  | { op: 'list' }
  | { op: 'find'; mode: GameMode }
  | { op: 'lookup'; code: string }
  | { op: 'send'; code: string; to: string; msg: SignalMsg }
  | { op: 'poll'; code: string; peerId: string };

export async function handleSignal(kv: KV, body: SignalRequest): Promise<unknown> {
  switch (body.op) {
    case 'host': {
      const rec: LobbyRecord = {
        code: body.code.toUpperCase(), mode: body.mode, mapId: body.mapId,
        isPrivate: body.isPrivate, host: body.peerId,
        players: body.players, max: body.max, updated: Date.now(),
      };
      await kv.set(roomKey(rec.code), JSON.stringify(rec), ROOM_TTL);
      return { ok: true, code: rec.code };
    }

    case 'heartbeat': {
      const raw = await kv.get(roomKey(body.code));
      if (!raw) return { ok: false, error: 'gone' };
      const rec = JSON.parse(raw) as LobbyRecord;
      if (rec.host !== body.peerId) return { ok: false, error: 'not host' };
      rec.players = body.players;
      rec.updated = Date.now();
      await kv.set(roomKey(rec.code), JSON.stringify(rec), ROOM_TTL);
      return { ok: true };
    }

    case 'close': {
      const raw = await kv.get(roomKey(body.code));
      if (raw) {
        const rec = JSON.parse(raw) as LobbyRecord;
        if (rec.host === body.peerId) await kv.del(roomKey(rec.code));
      }
      return { ok: true };
    }

    case 'list':
    case 'find': {
      const keys = await kv.scan('edge:room:');
      const out: LobbyRecord[] = [];
      for (const k of keys) {
        const raw = await kv.get(k);
        if (!raw) continue;
        const rec = JSON.parse(raw) as LobbyRecord;
        if (rec.isPrivate) continue;
        if (Date.now() - rec.updated > ROOM_TTL * 1000) continue;
        out.push(rec);
      }
      if (body.op === 'find') {
        const open = out
          .filter((r) => r.mode === body.mode && r.players < r.max)
          .sort((a, b) => b.players - a.players);
        return { ok: true, room: open[0] ?? null };
      }
      return { ok: true, rooms: out.sort((a, b) => b.players - a.players) };
    }

    case 'lookup': {
      const raw = await kv.get(roomKey(body.code));
      if (!raw) return { ok: false, error: 'No match with that code' };
      const rec = JSON.parse(raw) as LobbyRecord;
      if (rec.players >= rec.max) return { ok: false, error: 'That match is full' };
      return { ok: true, room: rec };
    }

    case 'send': {
      const key = boxKey(body.code, body.to);
      const raw = await kv.get(key);
      const list: SignalMsg[] = raw ? JSON.parse(raw) : [];
      list.push(body.msg);
      while (list.length > MAX_MAILBOX) list.shift();
      await kv.set(key, JSON.stringify(list), MAILBOX_TTL);
      return { ok: true };
    }

    case 'poll': {
      const key = boxKey(body.code, body.peerId);
      const raw = await kv.get(key);
      if (!raw) return { ok: true, msgs: [] };
      await kv.del(key);
      return { ok: true, msgs: JSON.parse(raw) as SignalMsg[] };
    }

    default:
      return { ok: false, error: 'unknown op' };
  }
}

/** In-memory KV with TTL — the dev server, and a single-instance fallback. */
export function memoryKV(): KV {
  const store = new Map<string, { v: string; exp: number }>();
  const alive = (e: { exp: number } | undefined) => !!e && e.exp > Date.now();
  return {
    async get(k) { const e = store.get(k); if (!alive(e)) { store.delete(k); return null; } return e!.v; },
    async set(k, v, ttl) { store.set(k, { v, exp: Date.now() + ttl * 1000 }); },
    async del(k) { store.delete(k); },
    async scan(prefix) {
      const out: string[] = [];
      for (const [k, e] of store) { if (k.startsWith(prefix) && alive(e)) out.push(k); }
      return out;
    },
  };
}

/**
 * Picks up whichever REST credentials the connected store exposes. Vercel KV
 * uses KV_REST_API_*, the Upstash marketplace integration uses
 * UPSTASH_REDIS_REST_*, and Redis Cloud's uses REDIS_*. All three speak the
 * same REST protocol, so accept any of them rather than make anyone rename
 * variables by hand.
 */
export function kvFromEnv(env: Record<string, string | undefined>): { kv: KV; source: string } | null {
  const pairs: [string, string, string][] = [
    ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'Vercel KV'],
    ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'Upstash'],
    ['REDIS_REST_API_URL', 'REDIS_REST_API_TOKEN', 'Redis REST'],
  ];
  for (const [u, t, source] of pairs) {
    const url = env[u], token = env[t];
    if (url && token) return { kv: upstashKV(url, token), source };
  }
  return null;
}

/**
 * Upstash-compatible Redis over its REST API.
 */
export function upstashKV(url: string, token: string): KV {
  const call = async (cmd: unknown[]) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
    });
    if (!res.ok) throw new Error(`kv ${res.status}`);
    return (await res.json()) as { result: unknown };
  };
  return {
    async get(k) { const r = await call(['GET', k]); return (r.result as string | null) ?? null; },
    async set(k, v, ttl) { await call(['SET', k, v, 'EX', ttl]); },
    async del(k) { await call(['DEL', k]); },
    async scan(prefix) {
      let cursor = '0';
      const keys: string[] = [];
      do {
        const r = await call(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 200]);
        const [next, batch] = r.result as [string, string[]];
        cursor = next;
        keys.push(...batch);
      } while (cursor !== '0' && keys.length < 400);
      return keys;
    },
  };
}
