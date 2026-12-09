/**
 * Peer-to-peer transport. One player hosts: their browser runs the exact same
 * RoomCore simulation the dedicated server runs, and every other player
 * connects to them over a WebRTC data channel. The only thing the backend does
 * is introduce peers to each other, which is a handful of short HTTP requests.
 *
 * Authority lives with the host, not with a neutral server, so a modified host
 * client can cheat. That is the price of needing no always-on process.
 */
import { RoomCore } from '../../shared/RoomCore.js';
import type { PeerHandle, StatDelta, StatsSink } from '../../shared/transport.js';
import {
  MODE_INFO,
  type GameMode, type KnifeId, type LobbyInfo, type Profile, type RoomState,
} from '../../shared/protocol.js';
import { MAP_LIST } from '../../shared/maps.js';
import { makeCode, type SignalMsg } from '../../shared/signal.js';
import { Emitter, type AimMsg, type GameLink, type InputMsg, type LinkEvents } from './Link.js';
import { PeerConn, REALTIME_EVENTS } from './Peers.js';
import { Signaling } from './Signaling.js';
import { applyStats, loadProfile, saveProfile } from './LocalProfile.js';

type Mode = 'idle' | 'hosting' | 'guest';

const HANDSHAKE_TIMEOUT = 15_000;

export class P2PNet implements GameLink {
  readonly kind = 'p2p' as const;
  ping = 0;
  profile: Profile | null = null;

  private bus = new Emitter();
  private sig: Signaling;
  private peerId = crypto.randomUUID();
  private mode: Mode = 'idle';
  private code = '';

  // host state
  private room: RoomCore | null = null;
  private conns = new Map<string, PeerConn>();

  // guest state
  private hostConn: PeerConn | null = null;
  private pingTimer?: number;

  constructor() {
    this.sig = new Signaling(this.peerId);
    this.sig.onMessage = (m) => void this.onSignal(m);
  }

  on<K extends keyof LinkEvents>(ev: K, fn: LinkEvents[K]) { return this.bus.on(ev, fn); }

  /* ------------------------------------------------------------------ */
  /* profile                                                             */
  /* ------------------------------------------------------------------ */

  async auth(name: string): Promise<Profile> {
    this.profile = loadProfile(name);
    // after the caller has had a chance to subscribe
    queueMicrotask(() => this.bus.emit('status', { connected: true, ping: this.ping }));
    return this.profile;
  }

  setSettings(p: { sens?: number; fov?: number }) {
    if (!this.profile) return;
    this.profile = { ...this.profile, ...p };
    saveProfile(this.profile);
  }

  setKnife(knife: KnifeId) {
    if (this.profile) { this.profile = { ...this.profile, knife }; saveProfile(this.profile); }
    if (this.mode === 'hosting' && this.room) {
      const me = this.room.players.get('local');
      if (me) { me.knife = knife; this.broadcastState(); }
    } else if (this.mode === 'guest') {
      this.hostConn?.send('setKnife', { knife });
    }
  }

  private applyLocalStats(d: StatDelta) {
    if (!this.profile) return;
    this.profile = applyStats(this.profile, d);
    this.bus.emit('profile', this.profile);
  }

  /* ------------------------------------------------------------------ */
  /* lobbies                                                             */
  /* ------------------------------------------------------------------ */

  async listLobbies(): Promise<LobbyInfo[]> {
    try {
      const r = await this.sig.list();
      return (r.rooms ?? []).map((x) => ({ code: x.code, mode: x.mode, mapId: x.mapId, players: x.players, max: x.max }));
    } catch { return []; }
  }

  async quickplay(mode: GameMode) {
    try {
      const r = await this.sig.find(mode);
      if (r.room) {
        const joined = await this.joinRoom(r.room.code);
        if (joined.ok) return { ok: true, code: r.room.code };
        // the host vanished between the lookup and the handshake — host instead
      }
    } catch { /* fall through to hosting */ }
    return this.createRoom(mode, false);
  }

  async createRoom(mode: GameMode, isPrivate: boolean, mapId?: string, bots = 0, botSkill?: number) {
    this.teardown();
    if (!this.profile) return { ok: false, error: 'not ready' };

    const map = mapId ?? (mode === '1v1' ? 'vault' : mode === '2v2' ? 'foundry'
      : MAP_LIST[Math.floor(Math.random() * MAP_LIST.length)].id);
    const code = makeCode();
    this.code = code;
    this.mode = 'hosting';

    const stats: StatsSink = {
      addStats: (token, d) => {
        if (token === this.profile?.id) { this.applyLocalStats(d); return; }
        // tell that player's own client to record it; only they can persist it
        for (const [key, p] of this.room?.players ?? []) {
          if (p.token === token && key !== 'local') this.conns.get(key)?.send('stats', d);
        }
      },
      get: (token) => (token === this.profile?.id ? (this.profile as never) : undefined),
    };

    this.room = new RoomCore(
      { broadcast: (ev, data) => this.hostBroadcast(ev, data) },
      stats,
      code, mode, map, isPrivate,
      () => { /* the host is always present, so the room never empties */ },
    );

    const me = this.room.add(this.localPeer(), this.profile.id, this.profile.id, this.profile.name, this.profile.knife);
    if (bots > 0) this.room.setBotCount(bots, botSkill);
    this.emitJoined(me.move.pos, me.move.yaw);

    try {
      await this.sig.host(code, mode, map, isPrivate, MODE_INFO[mode].players, 1);
    } catch {
      this.bus.emit('toast', { text: 'Lobby is local only — the matchmaking service did not answer', kind: 'warn' });
    }
    this.sig.startPolling(code);
    this.sig.startHeartbeat(code, () => this.room?.humanCount ?? 1);
    this.bus.emit('status', { connected: true, ping: 0 });
    return { ok: true, code };
  }

  async joinRoom(code: string): Promise<{ ok: boolean; error?: string }> {
    this.teardown();
    if (!this.profile) return { ok: false, error: 'not ready' };
    code = code.trim().toUpperCase();

    let hostId: string;
    try {
      const r = await this.sig.lookup(code);
      if (!r.ok || !r.room) return { ok: false, error: r.error ?? 'No match with that code' };
      hostId = r.room.host;
    } catch {
      return { ok: false, error: 'Matchmaking service unreachable' };
    }

    this.code = code;
    this.mode = 'guest';
    this.sig.startPolling(code, 500);

    const conn = new PeerConn(hostId, true);
    this.hostConn = conn;
    conn.onIce = (c) => void this.sig.send(code, hostId, { type: 'ice', from: this.peerId, candidate: c });
    conn.onMessage = (ev, data) => this.onHostMessage(ev, data);
    conn.onClose = () => this.onHostLost();

    const settled = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      const timer = window.setTimeout(() => {
        resolve({ ok: false, error: 'Could not reach the host (no direct route — their network may need a relay)' });
        this.teardown();
      }, HANDSHAKE_TIMEOUT);
      conn.onOpen = () => {
        clearTimeout(timer);
        conn.send('hello', { id: this.profile!.id, token: this.profile!.id, name: this.profile!.name, knife: this.profile!.knife });
        this.startPingLoop();
        this.bus.emit('status', { connected: true, ping: this.ping });
        resolve({ ok: true });
      };
    });

    const offer = await conn.makeOffer();
    await this.sig.send(code, hostId, { type: 'offer', from: this.peerId, sdp: offer });
    return settled;
  }

  leaveRoom() {
    if (this.mode === 'guest') this.hostConn?.send('leave');
    this.teardown();
  }

  /* ------------------------------------------------------------------ */
  /* signalling                                                          */
  /* ------------------------------------------------------------------ */

  private async onSignal(m: SignalMsg) {
    if (this.mode === 'hosting') {
      const from = m.from;
      if (m.type === 'offer') {
        let conn = this.conns.get(from);
        if (conn) { conn.close(); this.conns.delete(from); }
        conn = new PeerConn(from, false);
        this.conns.set(from, conn);
        conn.onIce = (c) => void this.sig.send(this.code, from, { type: 'ice', from: this.peerId, candidate: c });
        conn.onMessage = (ev, data) => this.onGuestMessage(from, ev, data);
        conn.onClose = () => this.dropGuest(from);
        const answer = await conn.acceptOffer(m.sdp as RTCSessionDescriptionInit);
        await this.sig.send(this.code, from, { type: 'answer', from: this.peerId, sdp: answer });
      } else if (m.type === 'ice') {
        await this.conns.get(from)?.addIce(m.candidate as RTCIceCandidateInit);
      }
    } else if (this.mode === 'guest' && this.hostConn) {
      if (m.type === 'answer') await this.hostConn.acceptAnswer(m.sdp as RTCSessionDescriptionInit);
      else if (m.type === 'ice') await this.hostConn.addIce(m.candidate as RTCIceCandidateInit);
    }
  }

  /* ------------------------------------------------------------------ */
  /* host side                                                           */
  /* ------------------------------------------------------------------ */

  private localPeer(): PeerHandle {
    return {
      key: 'local',
      send: (ev, data) => this.bus.emitRaw(ev, data),
      kick: () => { /* the host cannot kick itself */ },
    };
  }

  private guestPeer(key: string): PeerHandle {
    return {
      key,
      send: (ev, data) => this.conns.get(key)?.send(ev, data, REALTIME_EVENTS.has(ev)),
      kick: () => this.dropGuest(key),
    };
  }

  private hostBroadcast(ev: string, data?: unknown) {
    this.bus.emitRaw(ev, data);
    const rt = REALTIME_EVENTS.has(ev);
    for (const c of this.conns.values()) c.send(ev, data, rt);
  }

  private broadcastState() {
    if (this.room) this.hostBroadcast('roomState', this.room.state());
  }

  private onGuestMessage(key: string, ev: string, data: unknown) {
    const room = this.room;
    if (!room) return;
    switch (ev) {
      case 'hello': {
        const d = data as { id: string; token: string; name: string; knife: KnifeId };
        const p = room.add(this.guestPeer(key), d.id, d.token, String(d.name ?? '').slice(0, 16), d.knife);
        this.conns.get(key)?.send('joined', {
          room: room.state(), you: p.id, mapId: room.mapId,
          spawn: { x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z, yaw: p.move.yaw },
        });
        this.broadcastState();
        break;
      }
      case 'input': room.handleInput(key, data as InputMsg); break;
      case 'melee': room.handleMelee(key, data as AimMsg); break;
      case 'throwKnife': room.handleThrow(key, data as AimMsg); break;
      case 'recall': room.handleRecall(key); break;
      case 'setKnife': {
        const p = room.players.get(key);
        if (p) { p.knife = (data as { knife: KnifeId }).knife; this.broadcastState(); }
        break;
      }
      case 'ping': {
        const d = data as { t: number; rtt?: number };
        const p = room.players.get(key);
        if (p && typeof d.rtt === 'number') p.ping = Math.max(0, Math.min(999, Math.round(d.rtt)));
        this.conns.get(key)?.send('pong', { t: d.t });
        break;
      }
      case 'leave': this.dropGuest(key); break;
    }
  }

  private dropGuest(key: string) {
    const c = this.conns.get(key);
    if (c) { c.close(); this.conns.delete(key); }
    this.room?.remove(key, true);
    this.broadcastState();
  }

  /* ------------------------------------------------------------------ */
  /* guest side                                                          */
  /* ------------------------------------------------------------------ */

  private onHostMessage(ev: string, data: unknown) {
    if (ev === 'pong') {
      const t = (data as { t: number }).t;
      this.ping = Math.max(0, Date.now() - t);
      return;
    }
    if (ev === 'stats') { this.applyLocalStats(data as StatDelta); return; }
    this.bus.emitRaw(ev, data);
  }

  private startPingLoop() {
    this.stopPingLoop();
    this.pingTimer = window.setInterval(() => {
      this.hostConn?.send('ping', { t: Date.now(), rtt: this.ping });
    }, 1500);
  }
  private stopPingLoop() { if (this.pingTimer) clearInterval(this.pingTimer); this.pingTimer = undefined; }

  private onHostLost() {
    if (this.mode !== 'guest') return;
    this.bus.emit('toast', { text: 'The host left — the match has ended', kind: 'warn' });
    this.bus.emit('status', { connected: false, ping: 0 });
    this.teardown();
  }

  /* ------------------------------------------------------------------ */

  private emitJoined(pos: { x: number; y: number; z: number }, yaw: number) {
    if (!this.room || !this.profile) return;
    this.bus.emit('joined', {
      room: this.room.state(), you: this.profile.id, mapId: this.room.mapId,
      spawn: { x: pos.x, y: pos.y, z: pos.z, yaw },
    });
  }

  /* ---- GameLink game traffic ---- */

  sendInput(i: InputMsg) {
    if (this.mode === 'hosting') this.room?.handleInput('local', i);
    else this.hostConn?.send('input', i, true);
  }
  melee(p: AimMsg) {
    if (this.mode === 'hosting') this.room?.handleMelee('local', p);
    else this.hostConn?.send('melee', p);
  }
  throwKnife(p: AimMsg) {
    if (this.mode === 'hosting') this.room?.handleThrow('local', p);
    else this.hostConn?.send('throwKnife', p);
  }
  recall() {
    if (this.mode === 'hosting') this.room?.handleRecall('local');
    else this.hostConn?.send('recall');
  }

  setBots(count: number, skill?: number) {
    // only the host simulates, so only the host can change the bot roster
    if (this.mode === 'hosting') this.room?.setBotCount(count, skill);
  }

  reconnect() { this.bus.emit('status', { connected: true, ping: this.ping }); }

  private teardown() {
    this.stopPingLoop();
    this.sig.stopPolling();
    this.sig.stopHeartbeat();
    if (this.mode === 'hosting' && this.code) void this.sig.close(this.code);
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.hostConn?.close();
    this.hostConn = null;
    this.room?.dispose();
    this.room = null;
    this.mode = 'idle';
    this.code = '';
  }

  dispose() { this.teardown(); this.sig.dispose(); this.bus.clear(); }

  /** Used by the UI to show "you are hosting this match". */
  get isHost() { return this.mode === 'hosting'; }
  get roomState(): RoomState | null { return this.room?.state() ?? null; }
}
