import type { MoveInput } from './movement.js';

export type GameMode = 'ffa' | '1v1' | '2v2' | 'practice';

export const MODE_INFO: Record<GameMode, { label: string; players: number; teams: boolean; desc: string }> = {
  ffa:      { label: 'Free For All', players: 8, teams: false, desc: 'Up to 8 players, first to 25 eliminations.' },
  '1v1':    { label: '1v1 Duel',     players: 2, teams: true,  desc: 'Pure aim and movement. Best knife wins.' },
  '2v2':    { label: '2v2',          players: 4, teams: true,  desc: 'Team eliminations. Trade and rotate.' },
  practice: { label: 'Practice',     players: 8, teams: false, desc: 'Free roam, no timer. Movement training.' },
};

export type KnifeId = 'standard' | 'karambit' | 'tanto' | 'cleaver' | 'shard';

export type KnifeDef = {
  id: KnifeId; name: string; rarity: 'common' | 'rare' | 'elite' | 'mythic';
  blade: number; handle: number; glow?: number;
  length: number; width: number; curve: number;
  speedMult: number; throwMult: number;
  desc: string;
};

export const KNIVES: KnifeDef[] = [
  { id: 'standard', name: 'Field Standard', rarity: 'common', blade: 0xd8dee9, handle: 0x2b2f38, length: 0.30, width: 0.034, curve: 0.0,  speedMult: 1.0,  throwMult: 1.0,  desc: 'Balanced issue blade.' },
  { id: 'karambit', name: 'Karambit',       rarity: 'elite',  blade: 0xc9d4e6, handle: 0x14181f, length: 0.24, width: 0.040, curve: 0.55, speedMult: 1.14, throwMult: 0.9,  desc: 'Fast curved slashes, weaker throw.' },
  { id: 'tanto',    name: 'Tanto',          rarity: 'rare',   blade: 0xe6e9f0, handle: 0x3a2a1c, length: 0.34, width: 0.030, curve: 0.0,  speedMult: 0.95, throwMult: 1.18, desc: 'Heavy point. Throws flatter and harder.' },
  { id: 'cleaver',  name: 'Cleaver',        rarity: 'rare',   blade: 0xcfd6e2, handle: 0x4a2f1d, length: 0.26, width: 0.085, curve: 0.0,  speedMult: 0.88, throwMult: 1.05, desc: 'Wide arc, slow recovery.' },
  { id: 'shard',    name: 'Void Shard',     rarity: 'mythic', blade: 0x9b7bff, handle: 0x120d22, glow: 0x7b5bff, length: 0.32, width: 0.028, curve: 0.18, speedMult: 1.06, throwMult: 1.1, desc: 'Unstable alloy. Glows on impact.' },
];
export const knifeById = (id: KnifeId): KnifeDef => KNIVES.find((k) => k.id === id) ?? KNIVES[0];

export type PlayerSnapshot = {
  id: string;
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  vx: number; vy: number; vz: number;
  h: number;          // capsule height (crouch/slide visual)
  st: number;         // state bitfield: 1 ground 2 slide 4 crouch 8 sprint 16 dead
  hp: number;
  anim: number;       // 0 idle, 1 attack, 2 throw, 3 inspect
};

export type ProjectileSnapshot = {
  id: number; owner: string; knife: KnifeId;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  stuck: 0 | 1; spin: number;
};

export type Snapshot = {
  t: number;
  players: PlayerSnapshot[];
  projectiles: ProjectileSnapshot[];
  /** acknowledgement of the receiving client's last processed input */
  ack?: number;
  /**
   * Authoritative correction for the receiving client. Carries the *whole*
   * movement state, not just position: replaying predicted inputs on top of a
   * partially restored state desyncs slide/jump timers.
   */
  fix?: {
    x: number; y: number; z: number;
    vx: number; vy: number; vz: number;
    seq: number;
    g: 0 | 1;        // onGround
    sl: 0 | 1;       // sliding
    slT: number;     // slide elapsed
    slC: number;     // slide cooldown
    aj: number;      // air jumps left
    h: number;       // capsule height
    cy: number;      // coyote time
    bf: number;      // jump buffer
  };
};

export type PlayerMeta = {
  id: string; name: string; team: 0 | 1; knife: KnifeId;
  kills: number; deaths: number; streak: number; ping: number;
  connected: boolean;
  /** AI player — always shown as such in the UI */
  bot?: boolean;
};

export type RoomState = {
  code: string; mode: GameMode; mapId: string; isPrivate: boolean;
  phase: 'warmup' | 'live' | 'ended';
  timeLeft: number; scoreLimit: number;
  players: PlayerMeta[];
  teamScore: [number, number];
};

export type KillEvent = {
  killer: string; killerName: string;
  victim: string; victimName: string;
  method: 'melee' | 'throw' | 'backstab' | 'fall';
  headshot: boolean; t: number;
};

export type Profile = {
  id: string; name: string;
  kills: number; deaths: number; wins: number; matches: number;
  bestStreak: number; timePlayed: number;
  knife: KnifeId; unlocked: KnifeId[];
  sens: number; fov: number;
};

export type LobbyInfo = { code: string; mode: GameMode; mapId: string; players: number; max: number };

/* ---------------- socket events ---------------- */
export interface ClientToServer {
  auth: (p: { token: string | null; name: string }, cb: (p: { profile: Profile; token: string }) => void) => void;
  quickplay: (p: { mode: GameMode }, cb: (r: { ok: boolean; code?: string; error?: string }) => void) => void;
  createRoom: (p: { mode: GameMode; mapId?: string; isPrivate: boolean; bots?: number; botSkill?: number }, cb: (r: { ok: boolean; code?: string; error?: string }) => void) => void;
  setBots: (p: { count: number; skill?: number }) => void;
  joinRoom: (p: { code: string }, cb: (r: { ok: boolean; error?: string }) => void) => void;
  leaveRoom: () => void;
  listLobbies: (cb: (r: LobbyInfo[]) => void) => void;
  setKnife: (p: { knife: KnifeId }) => void;
  setSettings: (p: { sens?: number; fov?: number }) => void;
  input: (p: MoveInput & { x: number; y: number; z: number; vx: number; vy: number; vz: number }) => void;
  melee: (p: { seq: number; yaw: number; pitch: number }) => void;
  throwKnife: (p: { seq: number; yaw: number; pitch: number }) => void;
  recall: () => void;
  ping: (t: number, cb: (t: number) => void) => void;
}

export interface ServerToClient {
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
}
