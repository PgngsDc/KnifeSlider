import type { MoveInput } from '../../shared/movement.js';
import type {
  GameMode, KillEvent, KnifeId, LobbyInfo, Profile, RoomState, Snapshot,
} from '../../shared/protocol.js';

export type LinkEvents = {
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

export type InputMsg = MoveInput & { x: number; y: number; z: number; vx: number; vy: number; vz: number };
export type AimMsg = { seq: number; yaw: number; pitch: number };

/**
 * Everything the game and the UI need from a transport. Implemented twice:
 * socket.io against a dedicated server, and WebRTC against a hosting peer.
 */
export interface GameLink {
  readonly ping: number;
  readonly kind: 'server' | 'p2p';
  profile: Profile | null;

  on<K extends keyof LinkEvents>(ev: K, fn: LinkEvents[K]): () => void;

  auth(name: string, token?: string | null): Promise<Profile>;
  quickplay(mode: GameMode): Promise<{ ok: boolean; code?: string; error?: string }>;
  createRoom(mode: GameMode, isPrivate: boolean, mapId?: string, bots?: number, botSkill?: number): Promise<{ ok: boolean; code?: string; error?: string }>;
  /** add or remove AI opponents; only honoured in practice and private lobbies */
  setBots(count: number, skill?: number): void;
  joinRoom(code: string): Promise<{ ok: boolean; error?: string }>;
  leaveRoom(): void;
  listLobbies(): Promise<LobbyInfo[]>;
  setKnife(knife: KnifeId): void;
  setSettings(p: { sens?: number; fov?: number }): void;

  sendInput(i: InputMsg): void;
  melee(p: AimMsg): void;
  throwKnife(p: AimMsg): void;
  recall(): void;

  reconnect(): void;
  dispose(): void;
}

/** Minimal typed event bus shared by both implementations. */
export class Emitter {
  private map: Partial<Record<keyof LinkEvents, Set<Function>>> = {};
  on<K extends keyof LinkEvents>(ev: K, fn: LinkEvents[K]) {
    (this.map[ev] ??= new Set()).add(fn);
    return () => { this.map[ev]?.delete(fn); };
  }
  emit<K extends keyof LinkEvents>(ev: K, p: Parameters<LinkEvents[K]>[0]) {
    this.map[ev]?.forEach((fn) => { try { (fn as any)(p); } catch (e) { console.error(e); } });
  }
  /** used by the peer transports, which receive events by name at runtime */
  emitRaw(ev: string, p: unknown) { this.emit(ev as keyof LinkEvents, p as never); }
  clear() { this.map = {}; }
}
