import * as C from './constants.js';
import { getMap, MAP_LIST } from './maps.js';
import { collisionFor, type CollisionWorld } from './collision.js';
import { createMoveState, stepMovement, type MoveInput, type MoveState } from './movement.js';
import {
  knifeById, MODE_INFO,
  type GameMode, type KillEvent, type KnifeId, type PlayerSnapshot,
  type ProjectileSnapshot, type RoomState, type Snapshot,
} from './protocol.js';
import type { PeerHandle, RoomHub, StatsSink } from './transport.js';
import { BOT_NAMES, BOT_SKILLS, BotBrain, type BotTarget } from './Bot.js';

type Vec = { x: number; y: number; z: number };

export class RoomPlayer {
  move: MoveState;
  alive = true;
  hp = C.MAX_HEALTH;
  respawnAt = 0;
  lastSeq = 0;
  lastInputAt = Date.now();
  /** real milliseconds of simulation a client has banked but not yet spent */
  timeBudget = 0;
  meleeCd = 0;
  throwCd = 0;
  knives = 1;                 // throwable knives in hand
  thrownIds: number[] = [];
  anim = 0;
  animUntil = 0;
  kills = 0; deaths = 0; streak = 0; bestStreak = 0;
  ping = 0;
  connected = true;
  joinedAt = Date.now();
  team: 0 | 1 = 0;
  lastDamageFrom: string | null = null;
  /** true for AI players; always surfaced to clients so they are never mistaken for humans */
  isBot = false;
  brain: BotBrain | null = null;

  constructor(
    public id: string,
    public token: string,
    public name: string,
    public peer: PeerHandle,
    public knife: KnifeId,
    spawn: Vec,
    yaw: number,
  ) {
    this.move = createMoveState(spawn, yaw);
  }

  get eye(): Vec {
    return { x: this.move.pos.x, y: this.move.pos.y + this.move.height - C.EYE_OFFSET, z: this.move.pos.z };
  }
}

type Projectile = {
  id: number; owner: string; knife: KnifeId;
  pos: Vec; vel: Vec; stuck: boolean; spin: number; born: number; stuckAt: number;
};

let projSeq = 1;

export class RoomCore {
  players = new Map<string, RoomPlayer>();
  projectiles: Projectile[] = [];
  phase: RoomState['phase'] = 'warmup';
  timeLeft = C.MATCH_DURATION;
  teamScore: [number, number] = [0, 0];
  world: CollisionWorld;
  private endedAt = 0;
  private last = Date.now();
  private timer: ReturnType<typeof setInterval>;
  private spawnCursor = 0;

  constructor(
    private hub: RoomHub,
    private stats: StatsSink,
    public code: string,
    public mode: GameMode,
    public mapId: string,
    public isPrivate: boolean,
    private onEmpty: (code: string) => void,
  ) {
    this.world = collisionFor(getMap(mapId));
    this.timer = setInterval(() => this.tick(), C.TICK_MS);
  }

  get max() { return MODE_INFO[this.mode].players; }
  get teams() { return MODE_INFO[this.mode].teams; }
  get scoreLimit() { return this.teams ? C.SCORE_LIMIT_TEAM : C.SCORE_LIMIT_FFA; }
  get count() { return [...this.players.values()].filter((p) => p.connected).length; }
  /** real people only — what matchmaking and the lobby list care about */
  get humanCount() { return [...this.players.values()].filter((p) => p.connected && !p.isBot).length; }
  get botCount() { return [...this.players.values()].filter((p) => p.isBot).length; }
  get isFull() { return this.count >= this.max; }

  /* ----------------------------- lifecycle ----------------------------- */

  pickSpawn(team?: 0 | 1): { pos: Vec; yaw: number } {
    const map = getMap(this.mapId);
    const candidates = map.spawns.filter((s) => (team === undefined || s.team === undefined || s.team === team));
    const pool = candidates.length ? candidates : map.spawns;
    // choose the spawn furthest from the nearest living enemy
    let best = pool[0], bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const s = pool[(i + this.spawnCursor) % pool.length];
      let nearest = Infinity;
      for (const p of this.players.values()) {
        if (!p.alive || (this.teams && p.team === team)) continue;
        const d = Math.hypot(p.move.pos.x - s.p[0], p.move.pos.z - s.p[2]);
        nearest = Math.min(nearest, d);
      }
      const score = nearest === Infinity ? Math.random() * 10 : nearest + Math.random() * 3;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    this.spawnCursor = (this.spawnCursor + 1) % pool.length;
    // face the middle of the map: forward is (-sin yaw, -cos yaw)
    const yaw = Math.atan2(best.p[0], best.p[2]);
    return { pos: { x: best.p[0], y: best.p[1], z: best.p[2] }, yaw };
  }

  add(peer: PeerHandle, id: string, token: string, name: string, knife: KnifeId): RoomPlayer {
    // rejoin: same profile id reclaims its slot and stats
    const existing = [...this.players.values()].find((p) => p.id === id);
    const team: 0 | 1 = this.teams
      ? ([...this.players.values()].filter((p) => p.team === 0).length <=
         [...this.players.values()].filter((p) => p.team === 1).length ? 0 : 1)
      : 0;
    if (existing) {
      existing.peer = peer;
      existing.connected = true;
      existing.knife = knife;
      existing.name = name;
      const sp = this.pickSpawn(existing.team);
      existing.move = createMoveState(sp.pos, sp.yaw);
      existing.alive = true; existing.hp = C.MAX_HEALTH; existing.knives = 1;
      peer.send('toast', { text: 'Reconnected to your match', kind: 'info' });
      this.broadcastState();
      return existing;
    }
    const sp = this.pickSpawn(team);
    const p = new RoomPlayer(id, token, name, peer, knife, sp.pos, sp.yaw);
    p.team = existing ? (existing as RoomPlayer).team : team;
    this.players.set(peer.key, p);
    this.broadcastState();
    return p;
  }

  /** Adds an AI player. Difficulty 0..1 scales aim, reaction and movement. */
  private botSkill: number = BOT_SKILLS.normal;

  addBot(skill = this.botSkill): RoomPlayer {
    const map = getMap(this.mapId);
    const used = new Set([...this.players.values()].map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? `Bot${this.players.size}`;
    const team: 0 | 1 = this.teams
      ? ([...this.players.values()].filter((p) => p.team === 0).length <=
         [...this.players.values()].filter((p) => p.team === 1).length ? 0 : 1)
      : 0;
    const key = `bot:${name}`;
    const sp = this.pickSpawn(team);
    const peer: PeerHandle = { key, send: () => {}, kick: () => this.removeBot(key) };
    const p = new RoomPlayer(key, `bot:${key}`, name, peer, 'standard', sp.pos, sp.yaw);
    p.team = team;
    p.isBot = true;
    p.brain = new BotBrain(
      Math.max(0, Math.min(1, skill)),
      map.spawns.map((s2) => ({ x: s2.p[0], z: s2.p[2] })),
    );
    this.players.set(key, p);
    this.broadcastState();
    return p;
  }

  removeBot(key: string) {
    if (!this.players.get(key)?.isBot) return;
    this.players.delete(key);
    this.projectiles = this.projectiles.filter((pr) => pr.owner !== key);
    this.broadcastState();
  }

  setBotCount(n: number, skill?: number) {
    if (skill !== undefined) this.botSkill = Math.max(0, Math.min(1, skill));
    skill = this.botSkill;
    n = Math.max(0, Math.min(MODE_INFO[this.mode].players - 1, Math.floor(n)));
    while (this.botCount < n) this.addBot(skill);
    while (this.botCount > n) {
      const last = [...this.players.values()].reverse().find((p) => p.isBot);
      if (!last) break;
      this.removeBot(last.peer.key);
    }
  }

  private clearBots() {
    for (const [k, p] of [...this.players]) if (p.isBot) { this.players.delete(k); }
    this.projectiles = this.projectiles.filter((pr) => !pr.owner.startsWith('bot:'));
  }

  /** which player each bot hunted last tick, so bots can spread out */
  private botClaims = new Map<string, string>();

  private stepBots(dt: number) {
    if (this.phase === 'ended') return;
    const claimCount = new Map<string, number>();
    for (const id of this.botClaims.values()) claimCount.set(id, (claimCount.get(id) ?? 0) + 1);
    const nextClaims = new Map<string, string>();
    for (const p of this.players.values()) {
      if (!p.isBot || !p.brain || !p.alive) continue;
      const targets: BotTarget[] = [];
      for (const t of this.players.values()) {
        if (t === p || !t.alive) continue;
        if (!t.connected && !t.isBot) continue;
        if (this.teams && t.team === p.team) continue;
        targets.push({
          id: t.peer.key, x: t.move.pos.x, y: t.move.pos.y, z: t.move.pos.z,
          vx: t.move.vel.x, vz: t.move.vel.z, yaw: t.move.yaw, hp: t.hp,
          height: t.move.height, alive: t.alive,
          // do not count this bot's own claim against its current target
          claims: (claimCount.get(t.peer.key) ?? 0) - (this.botClaims.get(p.peer.key) === t.peer.key ? 1 : 0),
        });
      }
      const act = p.brain.update(dt, {
        x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z,
        height: p.move.height, onGround: p.move.onGround,
        speed: Math.hypot(p.move.vel.x, p.move.vel.z), knives: p.knives, hp: p.hp,
      }, targets, this.world);
      if (act.targetId) nextClaims.set(p.peer.key, act.targetId);

      // identical path a human input takes, validation included
      this.handleInput(p.peer.key, {
        ...act.input, seq: ++p.lastSeq,
        x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z,
        vx: p.move.vel.x, vy: p.move.vel.y, vz: p.move.vel.z,
      });
      if (act.melee) this.handleMelee(p.peer.key, { seq: p.lastSeq, yaw: act.input.yaw, pitch: act.input.pitch });
      if (act.throw) this.handleThrow(p.peer.key, { seq: p.lastSeq, yaw: act.input.yaw, pitch: act.input.pitch });
      if (act.recall) this.handleRecall(p.peer.key);
    }
    this.botClaims = nextClaims;
  }

  remove(peerKey: string, hard = false) {
    const p = this.players.get(peerKey);
    if (!p) return;
    p.connected = false;
    p.alive = false;
    this.projectiles = this.projectiles.filter((pr) => pr.owner !== p.id);
    if (hard || this.phase === 'ended') this.players.delete(peerKey);
    else setTimeout(() => {
      const cur = this.players.get(peerKey);
      if (cur && !cur.connected) { this.players.delete(peerKey); this.cleanup(); this.broadcastState(); }
    }, 45_000); // reconnection grace window
    this.cleanup();
    this.broadcastState();
  }

  private cleanup() {
    if (this.humanCount === 0 && this.botCount > 0) this.clearBots();
    if (this.players.size === 0) {
      clearInterval(this.timer);
      this.onEmpty(this.code);
    }
  }

  dispose() { clearInterval(this.timer); }

  state(): RoomState {
    return {
      code: this.code, mode: this.mode, mapId: this.mapId, isPrivate: this.isPrivate,
      phase: this.phase, timeLeft: Math.max(0, Math.round(this.timeLeft)), scoreLimit: this.scoreLimit,
      teamScore: this.teamScore,
      players: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, team: p.team, knife: p.knife,
        kills: p.kills, deaths: p.deaths, streak: p.streak, ping: p.ping,
        connected: p.connected, bot: p.isBot,
      })),
    };
  }

  broadcastState() { this.hub.broadcast('roomState', this.state()); }

  /* ----------------------------- input ----------------------------- */

  handleInput(peerKey: string, msg: MoveInput & { x: number; y: number; z: number; vx: number; vy: number; vz: number }) {
    const p = this.players.get(peerKey);
    if (!p || !p.alive) return;
    const nowMs = Date.now();
    // A client could claim a huge dt to simulate itself forward faster than
    // real time. Only ever grant as much simulation time as has actually
    // elapsed, with a small allowance for jitter and burst delivery.
    this.grantTime(p, nowMs);
    p.lastInputAt = nowMs;

    let dt = Math.max(0.001, Math.min(msg.dt ?? 0.016, 0.1));
    if (dt * 1000 > p.timeBudget) dt = Math.max(0.001, p.timeBudget / 1000);
    p.timeBudget -= dt * 1000;
    const input: MoveInput = {
      seq: msg.seq | 0, dt,
      mx: Math.max(-1, Math.min(1, msg.mx || 0)),
      mz: Math.max(-1, Math.min(1, msg.mz || 0)),
      yaw: Number.isFinite(msg.yaw) ? msg.yaw : p.move.yaw,
      pitch: Math.max(-1.55, Math.min(1.55, msg.pitch || 0)),
      jump: !!msg.jump, sprint: !!msg.sprint, crouch: !!msg.crouch,
    };

    // authoritative simulation from the client's input
    stepMovement(p.move, input, this.world);
    p.lastSeq = input.seq;

    // anti-cheat clamps
    const sp = Math.hypot(p.move.vel.x, p.move.vel.z);
    if (sp > C.MAX_VALID_SPEED) {
      const k = C.MAX_VALID_SPEED / sp;
      p.move.vel.x *= k; p.move.vel.z *= k;
    }
    p.move.vel.y = Math.max(-C.MAX_VALID_VSPEED, Math.min(C.MAX_VALID_VSPEED, p.move.vel.y));
    const bounds = getMap(this.mapId).bounds;
    p.move.pos.x = Math.max(bounds.min[0], Math.min(bounds.max[0], p.move.pos.x));
    p.move.pos.z = Math.max(bounds.min[2], Math.min(bounds.max[2], p.move.pos.z));
    if (p.move.pos.y < bounds.min[1]) {
      const sp2 = this.pickSpawn(p.team);
      p.move.pos = { ...sp2.pos }; p.move.vel = { x: 0, y: 0, z: 0 };
    }

    // knife pickup
    for (const pr of this.projectiles) {
      if (pr.owner !== p.id || !pr.stuck) continue;
      const d = Math.hypot(pr.pos.x - p.move.pos.x, pr.pos.y - (p.move.pos.y + 0.9), pr.pos.z - p.move.pos.z);
      if (d < C.KNIFE_PICKUP_RADIUS) this.returnKnife(p, pr.id);
    }
  }

  /** Tops a player's simulation budget up by the real time since their last input. */
  private grantTime(p: RoomPlayer, nowMs: number) {
    const elapsed = Math.max(0, nowMs - p.lastInputAt);
    p.timeBudget = Math.min(250, p.timeBudget + elapsed * 1.12 + 4);
  }

  private returnKnife(p: RoomPlayer, projId: number) {
    const idx = this.projectiles.findIndex((x) => x.id === projId);
    if (idx === -1) return;
    this.projectiles.splice(idx, 1);
    p.thrownIds = p.thrownIds.filter((i) => i !== projId);
    p.knives = Math.min(1, p.knives + 1);
    p.peer.send('ammo', { knives: p.knives });
  }

  handleRecall(peerKey: string) {
    const p = this.players.get(peerKey);
    if (!p) return;
    const now = Date.now() / 1000;
    for (const id of [...p.thrownIds]) {
      const pr = this.projectiles.find((x) => x.id === id);
      if (pr && now - pr.born >= C.RECALL_TIME) this.returnKnife(p, id);
    }
  }

  /* ----------------------------- combat ----------------------------- */

  private canSee(a: Vec, b: Vec): boolean {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.01) return true;
    const hit = this.world.raycast(a.x, a.y, a.z, dx / d, dy / d, dz / d, d - 0.1);
    return hit === null;
  }

  handleMelee(peerKey: string, msg: { seq: number; yaw: number; pitch: number }) {
    const p = this.players.get(peerKey);
    if (!p || !p.alive || this.phase === 'ended') return;
    const now = Date.now() / 1000;
    if (now < p.meleeCd) return;
    const def = knifeById(p.knife);
    p.meleeCd = now + C.MELEE_COOLDOWN / def.speedMult;
    p.anim = 1; p.animUntil = now + 0.28;

    const yaw = Number.isFinite(msg.yaw) ? msg.yaw : p.move.yaw;
    const pitch = Math.max(-1.55, Math.min(1.55, msg.pitch || 0));
    const fx = -Math.sin(yaw) * Math.cos(pitch);
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * Math.cos(pitch);
    const eye = p.eye;
    // generous lag compensation on range only, never on the hit decision itself
    const range = C.MELEE_RANGE + Math.min(0.6, (p.ping / 1000) * C.SPRINT_SPEED * 0.5);

    let best: RoomPlayer | null = null, bestD = Infinity;
    for (const t of this.players.values()) {
      if (t === p || !t.alive || !t.connected) continue;
      if (this.teams && t.team === p.team) continue;
      const center = { x: t.move.pos.x, y: t.move.pos.y + t.move.height * 0.5, z: t.move.pos.z };
      const dx = center.x - eye.x, dy = center.y - eye.y, dz = center.z - eye.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > range + C.PLAYER_RADIUS) continue;
      const dot = (dx * fx + dy * fy + dz * fz) / Math.max(d, 1e-5);
      if (dot < C.MELEE_ARC) continue;
      if (!this.canSee(eye, center)) continue;
      if (d < bestD) { bestD = d; best = t; }
    }
    if (!best) return;

    // backstab: attacker and victim facing roughly the same way
    const vfx = -Math.sin(best.move.yaw), vfz = -Math.cos(best.move.yaw);
    const facing = fx * vfx + fz * vfz;
    const backstab = facing > 0.5;
    const damage = Math.round(C.MELEE_DAMAGE * def.speedMult * (backstab ? C.MELEE_BACKSTAB_MULT : 1));
    this.applyDamage(best, p, damage, backstab ? 'backstab' : 'melee', false);
    p.peer.send('hitConfirm', { lethal: !best.alive, headshot: backstab, damage });
  }

  handleThrow(peerKey: string, msg: { seq: number; yaw: number; pitch: number }) {
    const p = this.players.get(peerKey);
    if (!p || !p.alive || this.phase === 'ended') return;
    const now = Date.now() / 1000;
    if (now < p.throwCd || p.knives <= 0) return;
    const def = knifeById(p.knife);
    p.throwCd = now + C.THROW_COOLDOWN;
    p.knives -= 1;
    p.anim = 2; p.animUntil = now + 0.3;
    p.peer.send('ammo', { knives: p.knives });

    const yaw = Number.isFinite(msg.yaw) ? msg.yaw : p.move.yaw;
    const pitch = Math.max(-1.55, Math.min(1.55, msg.pitch || 0));
    const fx = -Math.sin(yaw) * Math.cos(pitch);
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * Math.cos(pitch);
    const eye = p.eye;
    const speed = C.THROW_SPEED * def.throwMult;
    const id = projSeq++;
    this.projectiles.push({
      id, owner: p.id, knife: p.knife,
      pos: { x: eye.x + fx * 0.5, y: eye.y + fy * 0.5, z: eye.z + fz * 0.5 },
      vel: { x: fx * speed + p.move.vel.x * 0.35, y: fy * speed + p.move.vel.y * 0.2, z: fz * speed + p.move.vel.z * 0.35 },
      stuck: false, spin: 0, born: now, stuckAt: 0,
    });
    p.thrownIds.push(id);
  }

  private stepProjectiles(dt: number) {
    const now = Date.now() / 1000;
    const sub = 4, sdt = dt / sub;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      if (pr.stuck) {
        if (now - pr.stuckAt > 20) {
          const owner = [...this.players.values()].find((p) => p.id === pr.owner);
          if (owner) this.returnKnife(owner, pr.id); else this.projectiles.splice(i, 1);
        }
        continue;
      }
      let removed = false;
      for (let s = 0; s < sub && !removed; s++) {
        const from = { ...pr.pos };
        pr.vel.y -= C.THROW_GRAVITY * sdt;
        pr.pos.x += pr.vel.x * sdt; pr.pos.y += pr.vel.y * sdt; pr.pos.z += pr.vel.z * sdt;
        pr.spin += 22 * sdt;

        const dx = pr.pos.x - from.x, dy = pr.pos.y - from.y, dz = pr.pos.z - from.z;
        const segLen = Math.hypot(dx, dy, dz) || 1e-5;

        // player hit: capsule-ish sphere sweep
        let hitPlayer: RoomPlayer | null = null, hitT = 1, headshot = false;
        for (const t of this.players.values()) {
          if (!t.alive || !t.connected || t.id === pr.owner) continue;
          const owner = [...this.players.values()].find((p) => p.id === pr.owner);
          if (this.teams && owner && t.team === owner.team) continue;
          for (const [cy, r, head] of [
            [t.move.height * 0.45, C.PLAYER_RADIUS + 0.12, false],
            [t.move.height - 0.22, 0.26, true],
          ] as [number, number, boolean][]) {
            const cx = t.move.pos.x, cz = t.move.pos.z, cyy = t.move.pos.y + cy;
            const ox = from.x - cx, oy = from.y - cyy, oz = from.z - cz;
            const a = (dx * dx + dy * dy + dz * dz) / (segLen * segLen);
            const ux = dx / segLen, uy = dy / segLen, uz = dz / segLen;
            const bq = ox * ux + oy * uy + oz * uz;
            const cq = ox * ox + oy * oy + oz * oz - r * r;
            const disc = bq * bq - cq;
            if (disc < 0) continue;
            const tHit = -bq - Math.sqrt(disc);
            if (tHit < -r || tHit > segLen) continue;
            const frac = Math.max(0, tHit) / segLen;
            if (frac < hitT) { hitT = frac; hitPlayer = t; headshot = head; }
            void a;
          }
        }

        const wall = this.world.raycast(from.x, from.y, from.z, dx / segLen, dy / segLen, dz / segLen, segLen);
        if (wall && (!hitPlayer || wall.dist / segLen < hitT)) {
          pr.pos.x = from.x + (dx / segLen) * (wall.dist - 0.02);
          pr.pos.y = from.y + (dy / segLen) * (wall.dist - 0.02);
          pr.pos.z = from.z + (dz / segLen) * (wall.dist - 0.02);
          pr.vel = { x: 0, y: 0, z: 0 };
          pr.stuck = true; pr.stuckAt = now;
          break;
        }
        if (hitPlayer) {
          const owner = [...this.players.values()].find((p) => p.id === pr.owner);
          const def = knifeById(pr.knife);
          const dmg = Math.round(C.THROW_DAMAGE * def.throwMult * (headshot ? C.THROW_HEADSHOT_MULT : 1));
          if (owner) {
            this.applyDamage(hitPlayer, owner, dmg, 'throw', headshot);
            owner.peer.send('hitConfirm', { lethal: !hitPlayer.alive, headshot, damage: dmg });
            owner.knives = Math.min(1, owner.knives + 1);
            owner.peer.send('ammo', { knives: owner.knives });
            owner.thrownIds = owner.thrownIds.filter((x) => x !== pr.id);
          }
          this.projectiles.splice(i, 1);
          removed = true;
          break;
        }
        if (now - pr.born > 8 || pr.pos.y < -40) {
          const owner = [...this.players.values()].find((p) => p.id === pr.owner);
          if (owner) { owner.knives = 1; owner.peer.send('ammo', { knives: owner.knives }); owner.thrownIds = owner.thrownIds.filter((x) => x !== pr.id); }
          this.projectiles.splice(i, 1);
          removed = true;
        }
      }
    }
  }

  private applyDamage(victim: RoomPlayer, attacker: RoomPlayer, amount: number, method: KillEvent['method'], headshot: boolean) {
    if (!victim.alive || this.phase === 'ended') return;
    victim.hp -= amount;
    victim.lastDamageFrom = attacker.id;
    const dx = victim.move.pos.x - attacker.move.pos.x, dz = victim.move.pos.z - attacker.move.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    victim.peer.send('damaged', { amount, hp: Math.max(0, victim.hp), from: attacker.name, dirX: dx / d, dirZ: dz / d });
    // a bot that gets hit from off-screen turns and fights back, like a player
    victim.brain?.onDamaged(attacker.move.pos.x, attacker.move.pos.z, attacker.peer.key, victim.move.pos.x, victim.move.pos.z);
    if (victim.hp > 0) return;

    victim.alive = false;
    victim.hp = 0;
    victim.deaths += 1;
    victim.streak = 0;
    victim.respawnAt = Date.now() / 1000 + C.RESPAWN_TIME;
    attacker.kills += 1;
    attacker.streak += 1;
    attacker.bestStreak = Math.max(attacker.bestStreak, attacker.streak);
    if (this.teams) this.teamScore[attacker.team] += 1;
    if (!attacker.isBot) this.stats.addStats(attacker.token, { kills: 1, streak: attacker.streak });
    if (!victim.isBot) this.stats.addStats(victim.token, { deaths: 1 });

    const ev: KillEvent = {
      killer: attacker.id, killerName: attacker.name,
      victim: victim.id, victimName: victim.name,
      method, headshot, t: Date.now(),
    };
    this.hub.broadcast('kill', ev);
    victim.peer.send('youDied', { by: attacker.name, respawnIn: C.RESPAWN_TIME });
    // drop any knives the dead player had in flight
    for (const id of victim.thrownIds) {
      const idx = this.projectiles.findIndex((x) => x.id === id);
      if (idx >= 0) this.projectiles.splice(idx, 1);
    }
    victim.thrownIds = [];
    this.broadcastState();
    this.checkWin();
  }

  private checkWin() {
    if (this.phase !== 'live') return;
    if (this.teams) {
      if (this.teamScore[0] >= this.scoreLimit || this.teamScore[1] >= this.scoreLimit) this.endMatch();
    } else {
      for (const p of this.players.values()) if (p.kills >= this.scoreLimit) return this.endMatch();
    }
  }

  private endMatch() {
    this.phase = 'ended';
    this.endedAt = Date.now() / 1000;
    let winner: string | null = null;
    if (this.teams) {
      winner = this.teamScore[0] === this.teamScore[1] ? null : this.teamScore[0] > this.teamScore[1] ? 'Team A' : 'Team B';
    } else {
      let best: RoomPlayer | null = null;
      for (const p of this.players.values()) if (!best || p.kills > best.kills) best = p;
      winner = best?.name ?? null;
    }
    for (const p of this.players.values()) {
      if (p.isBot) continue;
      const won = this.teams
        ? (this.teamScore[p.team] > this.teamScore[1 - p.team])
        : p.name === winner;
      this.stats.addStats(p.token, { match: true, win: won, time: (Date.now() - p.joinedAt) / 1000 });
      const prof = this.stats.get(p.token);
      if (prof) p.peer.send('profile', prof);
    }
    this.hub.broadcast('matchEnd', { room: this.state(), winner });
  }

  private resetMatch() {
    this.phase = this.count >= (this.mode === 'practice' ? 1 : 2) ? 'live' : 'warmup';
    this.timeLeft = C.MATCH_DURATION;
    this.teamScore = [0, 0];
    this.projectiles = [];
    // rotate map
    const i = MAP_LIST.findIndex((m) => m.id === this.mapId);
    const next = this.mode === '1v1' ? MAP_LIST.find((m) => m.id === 'vault')! : MAP_LIST[(i + 1) % MAP_LIST.length];
    this.mapId = next.id;
    this.world = collisionFor(next);
    for (const p of this.players.values()) {
      p.kills = 0; p.deaths = 0; p.streak = 0; p.knives = 1; p.thrownIds = [];
      this.respawn(p);
      p.peer.send('joined', {
        room: this.state(), you: p.id, mapId: this.mapId,
        spawn: { x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z, yaw: p.move.yaw },
      });
    }
    this.broadcastState();
  }

  private respawn(p: RoomPlayer) {
    const sp = this.pickSpawn(p.team);
    p.move = createMoveState(sp.pos, sp.yaw);
    p.alive = true; p.hp = C.MAX_HEALTH; p.knives = 1;
    p.peer.send('respawn', { x: sp.pos.x, y: sp.pos.y, z: sp.pos.z, yaw: sp.yaw });
    p.peer.send('ammo', { knives: p.knives });
  }

  /* ----------------------------- tick ----------------------------- */

  private tick() {
    const now = Date.now();
    const dt = Math.min(0.2, (now - this.last) / 1000);
    this.last = now;
    const nowS = now / 1000;

    const living = this.count;
    if (this.phase === 'warmup' && living >= (this.mode === 'practice' || this.botCount > 0 ? 1 : 2)) {
      this.phase = 'live';
      this.timeLeft = this.mode === 'practice' ? 99999 : C.MATCH_DURATION;
      this.broadcastState();
    }
    if (this.phase === 'live') {
      if (this.mode !== 'practice') {
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) this.endMatch();
      }
    }
    if (this.phase === 'ended' && nowS - this.endedAt > 10) this.resetMatch();

    for (const p of this.players.values()) {
      if (!p.alive && p.connected && nowS >= p.respawnAt && this.phase !== 'ended') this.respawn(p);
      if (p.anim && nowS > p.animUntil) p.anim = 0;
      // idle timeout drop
      if (!p.isBot && p.connected && now - p.lastInputAt > 120_000) { p.peer.send('toast', { text: 'Idle timeout', kind: 'warn' }); p.peer.kick('idle'); }
    }

    this.stepBots(dt);
    this.stepProjectiles(dt);

    const players: PlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      const st =
        (p.move.onGround ? 1 : 0) | (p.move.sliding ? 2 : 0) | (p.move.crouching ? 4 : 0) |
        (Math.hypot(p.move.vel.x, p.move.vel.z) > C.WALK_SPEED * 1.1 ? 8 : 0) | (p.alive ? 0 : 16);
      players.push({
        id: p.id,
        x: +p.move.pos.x.toFixed(3), y: +p.move.pos.y.toFixed(3), z: +p.move.pos.z.toFixed(3),
        yaw: +p.move.yaw.toFixed(3), pitch: +p.move.pitch.toFixed(3),
        vx: +p.move.vel.x.toFixed(2), vy: +p.move.vel.y.toFixed(2), vz: +p.move.vel.z.toFixed(2),
        h: +p.move.height.toFixed(2), st, hp: Math.max(0, Math.round(p.hp)), anim: p.anim,
      });
    }
    const projectiles: ProjectileSnapshot[] = this.projectiles.map((pr) => ({
      id: pr.id, owner: pr.owner, knife: pr.knife,
      x: +pr.pos.x.toFixed(3), y: +pr.pos.y.toFixed(3), z: +pr.pos.z.toFixed(3),
      vx: +pr.vel.x.toFixed(2), vy: +pr.vel.y.toFixed(2), vz: +pr.vel.z.toFixed(2),
      stuck: pr.stuck ? 1 : 0, spin: +pr.spin.toFixed(2),
    }));

    // per-socket snapshot so each client gets its own ack + correction
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      const snap: Snapshot = { t: now, players, projectiles, ack: p.lastSeq };
      snap.fix = {
        x: p.move.pos.x, y: p.move.pos.y, z: p.move.pos.z,
        vx: p.move.vel.x, vy: p.move.vel.y, vz: p.move.vel.z,
        seq: p.lastSeq,
        g: p.move.onGround ? 1 : 0,
        sl: p.move.sliding ? 1 : 0,
        slT: +p.move.slideT.toFixed(3),
        slC: +p.move.slideCd.toFixed(3),
        aj: p.move.airJumps,
        h: +p.move.height.toFixed(3),
        cy: +p.move.coyote.toFixed(3),
        bf: +p.move.buffer.toFixed(3),
      };
      p.peer.send('snapshot', snap);
    }
  }
}
