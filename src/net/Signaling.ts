import type { GameMode } from '../../shared/protocol.js';
import type { LobbyRecord, SignalMsg } from '../../shared/signal.js';

const ENDPOINT = `${(import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') ?? ''}/api/signal`;

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`signal ${res.status}`);
  return (await res.json()) as T;
}

/** Thin client for /api/signal, plus a mailbox poll loop. */
export class Signaling {
  private pollTimer?: number;
  private beatTimer?: number;
  private stopped = false;
  onMessage?: (m: SignalMsg) => void;

  constructor(public peerId: string) {}

  host(code: string, mode: GameMode, mapId: string, isPrivate: boolean, max: number, players: number) {
    return post<{ ok: boolean; code?: string }>({ op: 'host', code, mode, mapId, isPrivate, peerId: this.peerId, max, players });
  }
  heartbeat(code: string, players: number) {
    return post<{ ok: boolean }>({ op: 'heartbeat', code, peerId: this.peerId, players }).catch(() => ({ ok: false }));
  }
  close(code: string) {
    return post<{ ok: boolean }>({ op: 'close', code, peerId: this.peerId }).catch(() => ({ ok: false }));
  }
  list() { return post<{ ok: boolean; rooms: LobbyRecord[] }>({ op: 'list' }); }
  find(mode: GameMode) { return post<{ ok: boolean; room: LobbyRecord | null }>({ op: 'find', mode }); }
  lookup(code: string) { return post<{ ok: boolean; room?: LobbyRecord; error?: string }>({ op: 'lookup', code: code.toUpperCase() }); }
  send(code: string, to: string, msg: SignalMsg) {
    return post<{ ok: boolean }>({ op: 'send', code: code.toUpperCase(), to, msg }).catch(() => ({ ok: false }));
  }

  /** Drains this peer's mailbox on an interval; fast while handshaking. */
  startPolling(code: string, intervalMs = 800) {
    this.stopPolling();
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      try {
        const r = await post<{ ok: boolean; msgs: SignalMsg[] }>({ op: 'poll', code: code.toUpperCase(), peerId: this.peerId });
        for (const m of r.msgs ?? []) this.onMessage?.(m);
      } catch { /* transient; next tick retries */ }
      if (!this.stopped) this.pollTimer = window.setTimeout(tick, intervalMs);
    };
    this.pollTimer = window.setTimeout(tick, 60);
  }

  startHeartbeat(code: string, players: () => number) {
    this.stopHeartbeat();
    this.beatTimer = window.setInterval(() => void this.heartbeat(code, players()), 10_000);
  }

  stopPolling() { this.stopped = true; if (this.pollTimer) clearTimeout(this.pollTimer); this.pollTimer = undefined; }
  stopHeartbeat() { if (this.beatTimer) clearInterval(this.beatTimer); this.beatTimer = undefined; }
  dispose() { this.stopPolling(); this.stopHeartbeat(); }
}
