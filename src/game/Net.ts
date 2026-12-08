import { io, Socket } from 'socket.io-client';
import type {
  GameMode, KillEvent, KnifeId, LobbyInfo, Profile, RoomState, Snapshot,
} from '../../shared/protocol.js';
import type { MoveInput } from '../../shared/movement.js';

type Handlers = {
  joined: (p: { room: RoomState; you: string; mapId: string; spawn: { x: number; y: number; z: number; yaw: number } }) => void;
  roomState: (p: RoomState) => void;
  snapshot: (p: Snapshot) => void;
  kill: (p: KillEvent) => void;
  youDied: (p: { by: string; respawnIn: number }) => void;
  respawn: (p: { x: number; y: number; z: number; yaw: number }) => void;
  damaged: (p: { amount: number; hp: number; from: string; dirX: number; dirZ: number }) => void;
  hitConfirm: (p: { lethal: boolean; headshot: boolean; damage: number }) => void;
  ammo: (p: { knives: number }) => void;
  matchEnd: (p: { room: RoomState; winner: string | null }) => void;
  profile: (p: Profile) => void;
  toast: (p: { text: string; kind?: 'info' | 'warn' }) => void;
  status: (p: { connected: boolean; ping: number }) => void;
};

/**
 * Where the game server lives. Same origin in local dev (Vite proxies it) and
 * for a single-process deploy; set VITE_SERVER_URL when the client is hosted
 * separately from the server, e.g. a static client on Vercel.
 */
export const SERVER_URL: string = (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') || '';

export class Net {
  socket: Socket;
  ping = 0;
  profile: Profile | null = null;
  private handlers: Partial<Record<keyof Handlers, Set<Function>>> = {};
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
    const fwd = (ev: keyof Handlers) => this.socket.on(ev as string, (p: any) => this.emit(ev, p));
    (['joined', 'roomState', 'snapshot', 'kill', 'youDied', 'respawn', 'damaged', 'hitConfirm', 'ammo', 'matchEnd', 'profile', 'toast'] as const)
      .forEach(fwd);

    this.socket.on('connect', () => {
      this.emit('status', { connected: true, ping: this.ping });
      // re-authenticate and resume after a drop
      const token = localStorage.getItem('edge_token');
      const name = localStorage.getItem('edge_name') ?? '';
      if (token) this.auth(name, token).then(() => this.emit('status', { connected: true, ping: this.ping }));
    });
    this.socket.on('disconnect', () => this.emit('status', { connected: false, ping: this.ping }));

    this.pingTimer = window.setInterval(() => {
      const t = Date.now();
      this.socket.emit('ping', t, () => { this.ping = Date.now() - t; });
    }, 1500);
  }

  on<K extends keyof Handlers>(ev: K, fn: Handlers[K]) {
    (this.handlers[ev] ??= new Set()).add(fn);
    return () => this.handlers[ev]?.delete(fn);
  }
  private emit<K extends keyof Handlers>(ev: K, p: Parameters<Handlers[K]>[0]) {
    this.handlers[ev]?.forEach((fn) => (fn as any)(p));
  }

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
  createRoom(mode: GameMode, isPrivate: boolean, mapId?: string) {
    return new Promise<{ ok: boolean; code?: string; error?: string }>((res) =>
      this.socket.emit('createRoom', { mode, mapId, isPrivate }, res));
  }
  joinRoom(code: string) {
    return new Promise<{ ok: boolean; error?: string }>((res) => this.socket.emit('joinRoom', { code }, res));
  }
  listLobbies() {
    return new Promise<LobbyInfo[]>((res) => this.socket.emit('listLobbies', res));
  }
  leaveRoom() { this.socket.emit('leaveRoom'); }
  setKnife(knife: KnifeId) { this.socket.emit('setKnife', { knife }); }
  setSettings(p: { sens?: number; fov?: number }) { this.socket.emit('setSettings', p); }

  sendInput(i: MoveInput & { x: number; y: number; z: number; vx: number; vy: number; vz: number }) {
    this.socket.emit('input', i);
  }
  melee(p: { seq: number; yaw: number; pitch: number }) { this.socket.emit('melee', p); }
  throwKnife(p: { seq: number; yaw: number; pitch: number }) { this.socket.emit('throwKnife', p); }
  recall() { this.socket.emit('recall'); }

  dispose() { clearInterval(this.pingTimer); this.socket.close(); }
}
