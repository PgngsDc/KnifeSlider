import { io, Socket } from 'socket.io-client';
import type { GameMode, KnifeId, LobbyInfo, Profile } from '../../shared/protocol.js';
import { Emitter, type AimMsg, type GameLink, type InputMsg, type LinkEvents } from '../net/Link.js';

export const SERVER_URL: string = (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') || '';

export class Net implements GameLink {
  readonly kind = 'server' as const;
  socket: Socket;
  ping = 0;
  profile: Profile | null = null;
  private bus = new Emitter();
  private pingTimer?: number;

  constructor(url?: string) {
    this.socket = io(url ?? SERVER_URL ?? '/', {
      // Vercel's WebSocket beta does not upgrade long-polling, and polling is
      // the wrong transport for a 60 Hz input stream regardless.
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
      withCredentials: false,
    });
    const fwd = (ev: keyof LinkEvents) => this.socket.on(ev as string, (p: unknown) => this.bus.emitRaw(ev, p));
    (['joined', 'roomState', 'snapshot', 'kill', 'youDied', 'respawn', 'damaged', 'hitConfirm', 'ammo', 'matchEnd', 'profile', 'toast'] as const)
      .forEach(fwd);

    this.socket.on('connect', () => {
      this.bus.emit('status', { connected: true, ping: this.ping });
      // re-authenticate and resume after a drop
      const token = localStorage.getItem('edge_token');
      const name = localStorage.getItem('edge_name') ?? '';
      if (token) void this.auth(name, token).then(() => this.bus.emit('status', { connected: true, ping: this.ping }));
    });
    this.socket.on('disconnect', () => this.bus.emit('status', { connected: false, ping: this.ping }));

    this.pingTimer = window.setInterval(() => {
      const t = Date.now();
      this.socket.emit('ping', t, () => { this.ping = Date.now() - t; });
    }, 1500);
  }

  on<K extends keyof LinkEvents>(ev: K, fn: LinkEvents[K]) { return this.bus.on(ev, fn); }

  auth(name: string, token?: string | null): Promise<Profile> {
    return new Promise((resolve) => {
      this.socket.emit('auth', { token: token ?? localStorage.getItem('edge_token'), name }, (r: { profile: Profile; token: string }) => {
        localStorage.setItem('edge_token', r.token);
        localStorage.setItem('edge_name', r.profile.name);
        this.profile = r.profile;
        resolve(r.profile);
      });
    });
  }

  quickplay(mode: GameMode) {
    return new Promise<{ ok: boolean; code?: string; error?: string }>((res) =>
      this.socket.emit('quickplay', { mode }, res));
  }
  createRoom(mode: GameMode, isPrivate: boolean, mapId?: string, bots?: number, botSkill?: number) {
    return new Promise<{ ok: boolean; code?: string; error?: string }>((res) =>
      this.socket.emit('createRoom', { mode, mapId, isPrivate, bots, botSkill }, res));
  }
  setBots(count: number, skill?: number) { this.socket.emit('setBots', { count, skill }); }
  joinRoom(code: string) {
    return new Promise<{ ok: boolean; error?: string }>((res) => this.socket.emit('joinRoom', { code }, res));
  }
  listLobbies() {
    return new Promise<LobbyInfo[]>((res) => this.socket.emit('listLobbies', res));
  }
  leaveRoom() { this.socket.emit('leaveRoom'); }
  setKnife(knife: KnifeId) { this.socket.emit('setKnife', { knife }); }
  setSettings(p: { sens?: number; fov?: number }) { this.socket.emit('setSettings', p); }

  sendInput(i: InputMsg) {
    this.socket.emit('input', i);
  }
  melee(p: AimMsg) { this.socket.emit('melee', p); }
  throwKnife(p: AimMsg) { this.socket.emit('throwKnife', p); }
  recall() { this.socket.emit('recall'); }

  reconnect() { if (!this.socket.connected) this.socket.connect(); }

  dispose() { clearInterval(this.pingTimer); this.bus.clear(); this.socket.close(); }
}
