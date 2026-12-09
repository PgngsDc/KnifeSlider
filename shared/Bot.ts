/**
 * Bot opponents. A bot is not a fake player record — it is driven through the
 * same input pipeline, movement tick and combat validation as a human, so it
 * slides, double jumps, misses, and can be killed exactly like one. The only
 * difference is that its MoveInput comes from here instead of a keyboard.
 *
 * Bots are always labelled as bots in the scoreboard and over their heads.
 *
 * The brain is deliberately *limited*: it only knows what it can see, it
 * remembers a target for a while after losing sight, and its aim drifts rather
 * than snapping. An omniscient bot is both unfair and unfun.
 */
import * as C from './constants.js';
import type { CollisionWorld } from './collision.js';
import type { MoveInput } from './movement.js';

export type BotTarget = {
  id: string;
  x: number; y: number; z: number;
  vx: number; vz: number;
  yaw: number;
  hp: number;
  height: number;
  alive: boolean;
  /** how many other bots are already hunting this player */
  claims: number;
};

export type BotSelf = {
  x: number; y: number; z: number;
  height: number;
  onGround: boolean;
  speed: number;
  knives: number;
  hp: number;
};

export type BotAction = {
  input: Omit<MoveInput, 'seq'>;
  melee: boolean;
  throw: boolean;
  recall: boolean;
  /** who the bot is hunting right now, so the room can spread bots out */
  targetId: string | null;
};

export const BOT_NAMES = [
  'Vesper', 'Kodiak', 'Rook', 'Mirage', 'Talon', 'Harbor', 'Juno', 'Nomad',
  'Cinder', 'Vault', 'Pike', 'Ember',
];

/** Named difficulty tiers; `skill` is 0..1 and scales every reflex below. */
export const BOT_SKILLS = {
  easy: 0.2,
  normal: 0.45,
  hard: 0.75,
  elite: 1,
} as const;
export type BotSkillName = keyof typeof BOT_SKILLS;

const TAU = Math.PI * 2;
const wrap = (a: number) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Perception and reflexes, by skill. A weak bot does not just aim worse: it
 * notices you later, from closer, loses track of you sooner, turns slower and
 * hesitates before it commits to a swing.
 */
const VIEW_HALF = 1.3;           // ~75°, narrower than the player's own FOV
const MEMORY_TIME = 2.2;         // seconds a bot keeps chasing a target it lost

export class BotBrain {
  private yaw = Math.random() * TAU;
  private pitch = 0;
  private targetId: string | null = null;
  private retarget = 0;
  private strafe = Math.random() < 0.5 ? 1 : -1;
  private strafeFor = 0;
  private jumpFor = 0;
  private slideFor = 0;
  private slideCd = 0;
  private stuck = 0;
  private lastX = 0;
  private lastZ = 0;
  private throwCd = 0;
  private wander: { x: number; z: number } | null = null;
  private reaction = 0;

  // aim drift: two slow oscillators, so error wanders like a hand instead of
  // flickering a new random value every tick
  private driftT = Math.random() * 10;
  private driftPhase = [Math.random() * TAU, Math.random() * TAU, Math.random() * TAU, Math.random() * TAU];

  // last known position of the current target, and how stale it is
  private memX = 0;
  private memZ = 0;
  private memAge = Infinity;

  // combat temperament, rolled once per bot so they do not all play alike
  private aggression = 0.55 + Math.random() * 0.45;
  private patience = 0.5 + Math.random() * 0.8;

  private swingCd = 0;
  private commit = 0;
  private noticeRange = 30;

  /** skill 0..1 — aim accuracy, reaction time, movement tricks */
  constructor(public skill: number, private wanderPoints: { x: number; z: number }[]) {
    // easy bots only notice you at about 25m; elite ones across the map
    this.noticeRange = 22 + this.skill * 48;
  }

  /** The room calls this when something hurts the bot, so it can turn and fight. */
  onDamaged(fromX: number, fromZ: number, attackerId: string | null, selfX: number, selfZ: number) {
    if (attackerId && this.targetId !== attackerId) {
      // being hit from off-screen is exactly when a human spins around
      this.targetId = attackerId;
      this.retarget = 0.8;
      this.reaction = 0.45 * (1 - this.skill) + 0.08;
    }
    this.memX = fromX; this.memZ = fromZ; this.memAge = 0;
    const want = Math.atan2(-(fromX - selfX), -(fromZ - selfZ));
    // snap part of the way around immediately; the turn rate does the rest
    this.yaw = wrap(this.yaw + wrap(want - this.yaw) * (0.35 + this.skill * 0.35));
  }

  /** Slow, continuous aim error in radians. Larger and slower for weak bots. */
  private aimDrift(scale: number) {
    const amp = (18 * (1 - this.skill) + 1.6) * (Math.PI / 180) * scale;
    const t = this.driftT;
    const rate = 1.1 + this.skill * 1.6;
    return (Math.sin(t * rate + this.driftPhase[0]) * 0.6 +
            Math.sin(t * rate * 2.7 + this.driftPhase[1]) * 0.4) * amp;
  }

  update(dt: number, self: BotSelf, targets: BotTarget[], world: CollisionWorld): BotAction {
    this.driftT += dt;
    this.retarget -= dt;
    this.throwCd -= dt;
    this.strafeFor -= dt;
    this.swingCd -= dt;
    this.jumpFor -= dt;
    this.slideFor -= dt;
    this.slideCd -= dt;
    this.reaction -= dt;
    this.memAge += dt;

    const eyeY = self.y + self.height - C.EYE_OFFSET;
    const living = targets.filter((t) => t.alive);

    // ---- pick a target from what it can actually perceive ----
    const perceives = (t: BotTarget) => {
      const d = Math.hypot(t.x - self.x, t.z - self.z);
      if (d > this.noticeRange) return false;
      if (d > 3) {
        // behind the bot? it has not seen you yet
        const ang = Math.abs(wrap(Math.atan2(-(t.x - self.x), -(t.z - self.z)) - this.yaw));
        if (ang > VIEW_HALF) return false;
      }
      return this.canSee(world, self.x, eyeY, self.z, t);
    };

    const current = living.find((t) => t.id === this.targetId) ?? null;
    const currentVisible = current ? perceives(current) : false;
    if (currentVisible) { this.memX = current!.x; this.memZ = current!.z; this.memAge = 0; }

    const keepCurrent = current && (currentVisible || this.memAge < MEMORY_TIME * this.patience);
    if (this.retarget <= 0 || !keepCurrent) {
      this.retarget = 0.5;
      let best: BotTarget | null = null;
      let bestScore = -Infinity;
      for (const t of living) {
        if (!perceives(t)) continue;
        const d = Math.hypot(t.x - self.x, t.z - self.z);
        // prefer close, wounded, and un-hunted players
        const score = 60 - d - t.claims * 14 + (100 - t.hp) * 0.25;
        if (score > bestScore) { bestScore = score; best = t; }
      }
      if (best) {
        if (this.targetId !== best.id) this.reaction = 0.55 * (1 - this.skill) + 0.08;
        this.targetId = best.id;
        this.memX = best.x; this.memZ = best.z; this.memAge = 0;
      } else if (!keepCurrent) {
        this.targetId = null;
      }
    }

    const target = living.find((t) => t.id === this.targetId) ?? null;
    const visible = target ? (target === current ? currentVisible : perceives(target)) : false;

    let wishYaw = this.yaw;
    let mz = 0, mx = 0, sprint = false, crouch = false, jump = false;
    let melee = false, doThrow = false, recall = false;

    if (target) {
      this.wander = null;
      // aim at the target when it can see it, at the remembered spot when it cannot
      const aimX = visible ? target.x : this.memX;
      const aimZ = visible ? target.z : this.memZ;
      const dx = aimX - self.x;
      const dz = aimZ - self.z;
      const dist = Math.hypot(dx, dz);
      const aimY = visible ? target.y + target.height * 0.55 : eyeY;

      wishYaw = Math.atan2(-dx, -dz) + this.aimDrift(1);
      const wantPitch = Math.atan2(aimY - eyeY, Math.max(dist, 0.2)) + this.aimDrift(0.45);
      this.pitch += wrap(wantPitch - this.pitch) * Math.min(1, dt * (5 + this.skill * 9));

      const engaged = this.reaction <= 0;
      // is the target looking at us? facing away means a backstab is on
      const behind = visible && Math.abs(wrap(target.yaw - Math.atan2(-(self.x - target.x), -(self.z - target.z)))) < 1.1;
      const hurt = self.hp < 36 && visible;

      if (engaged) {
        if (hurt && dist < 7 && self.knives > 0) {
          // break off, keep the knife up, throw from range instead of trading
          mz = -1;
          mx = this.strafe;
          sprint = true;
        } else if (dist > 2.2) {
          mz = 1;
          sprint = dist > 5.5;
          // weaker bots lose the thread now and then and drift off the chase
          if (this.skill < 0.7 && Math.random() < dt * (0.5 - this.skill * 0.5)) {
            this.strafe *= -1;
            this.strafeFor = 0.5;
            mx = this.strafe * 0.8;
          }
          // slide to close long gaps, like a human would
          if (dist > 9 && self.onGround && self.speed > C.WALK_SPEED * 0.9 && this.slideCd <= 0 &&
              Math.random() < 0.6 * dt * (2 + this.skill * 6)) {
            this.slideFor = 0.75;
            this.slideCd = 2.4 - this.skill;
          }
          // slide-jump out of the slide to keep the momentum, the way players do
          if (this.slideFor > 0 && this.slideFor < 0.12 && this.skill > 0.45) jump = true;
        } else {
          // circle-strafe in knife range; swing wider when going for the back
          mz = dist < 1.3 ? -0.4 : 0.25;
          if (this.strafeFor <= 0) {
            this.strafe = behind ? this.strafe : (Math.random() < 0.5 ? 1 : -1);
            this.strafeFor = 0.4 + Math.random() * this.patience;
          }
          mx = this.strafe * (behind ? 0.5 : 1);
        }
        if (this.slideFor > 0) crouch = true;

        const facing = Math.abs(wrap(Math.atan2(-dx, -dz) - this.yaw));

        // Melee: a bot lines the swing up, waits out a wind-up and then its
        // own cooldown, so a player who keeps moving can beat it to the punch.
        const inReach = visible && dist < C.MELEE_RANGE * 0.82 && facing < 0.4;
        if (!inReach) {
          this.commit = 0;                                   // lost the line
        } else if (this.commit === 0 && this.swingCd <= 0) {
          this.commit = 0.42 * (1 - this.skill) + 0.08;      // start winding up
        } else if (this.commit > 0) {
          this.commit -= dt;
          if (this.commit <= 0) {
            melee = true;
            this.commit = 0;
            this.swingCd = 0.9 - this.skill * 0.35;
          }
        }

        // throw at mid range with a clear line, leading a moving target
        const throwOk = self.knives > 0 && visible && this.throwCd <= 0 && this.skill > 0.3 &&
                        dist > (hurt ? 3 : 6) && dist < 22 && facing < 0.22;
        if (throwOk && Math.random() < (0.1 + this.skill * 0.4) * this.aggression) {
          doThrow = true;
          this.throwCd = 4.5 - this.skill * 2.2;
        }

        // dodge jumps while duelling
        if (dist < 9 && this.jumpFor <= -1.4 && Math.random() < dt * (0.6 + this.skill * 2.2)) this.jumpFor = 0.08;
      }

      // a thrown knife is useless on the floor — call it back
      if (self.knives === 0 && (dist > 4 || !visible)) recall = true;
    } else {
      // ---- nothing in sight: sweep toward the last contact, else patrol ----
      this.pitch += (0 - this.pitch) * Math.min(1, dt * 3);
      const chasing = this.memAge < MEMORY_TIME * this.patience &&
                      Math.hypot(this.memX - self.x, this.memZ - self.z) > 2.5;
      if (chasing) {
        wishYaw = Math.atan2(-(this.memX - self.x), -(this.memZ - self.z));
      } else {
        if (!this.wander || Math.hypot(this.wander.x - self.x, this.wander.z - self.z) < 3) {
          this.wander = this.wanderPoints.length
            ? this.wanderPoints[Math.floor(Math.random() * this.wanderPoints.length)]
            : { x: (Math.random() - 0.5) * 40, z: (Math.random() - 0.5) * 40 };
        }
        wishYaw = Math.atan2(-(this.wander.x - self.x), -(this.wander.z - self.z));
      }
      mz = 1;
      sprint = true;
      if (self.knives === 0) recall = true;
    }

    // ---- turn toward the wish angle at a human-ish rate ----
    // a weak bot cannot whip around to track a player circling it
    const turnRate = 2.4 + this.skill * 6.5;
    this.yaw += wrap(wishYaw - this.yaw) * Math.min(1, dt * turnRate);
    this.yaw = wrap(this.yaw);

    // ---- do not walk off a ledge we cannot survive ----
    if (mz > 0 && self.onGround && !this.safeAhead(world, self, this.yaw, mx)) {
      mz = 0;
      mx = this.strafe;
      this.strafeFor = Math.max(this.strafeFor, 0.3);
      crouch = false;
    }

    // ---- unstick: jump and sidestep if we stop making progress ----
    const moved = Math.hypot(self.x - this.lastX, self.z - this.lastZ);
    this.lastX = self.x; this.lastZ = self.z;
    if (mz !== 0 && moved < 0.02 && self.onGround) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt * 2);
    if (this.stuck > 0.25) {
      jump = true;
      mx = this.strafe;
      if (this.stuck > 1.2) { this.strafe *= -1; this.stuck = 0; this.wander = null; }
    }
    if (this.jumpFor > 0) jump = true;

    return {
      input: {
        dt,
        mx: clamp(mx, -1, 1),
        mz: clamp(mz, -1, 1),
        yaw: this.yaw,
        pitch: clamp(this.pitch, -1.4, 1.4),
        jump, sprint, crouch,
      },
      melee,
      throw: doThrow,
      recall,
      targetId: this.targetId,
    };
  }

  /** Is there floor a step ahead? Keeps bots from sprinting into pits. */
  private safeAhead(world: CollisionWorld, self: BotSelf, yaw: number, mx: number) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const ahead = 1.4;
    const px = self.x + fx * ahead + rx * mx * 0.5;
    const pz = self.z + fz * ahead + rz * mx * 0.5;
    // a drop of more than ~4m is a pit, not a jump-down
    return world.raycast(px, self.y + 0.4, pz, 0, -1, 0, 4.4) !== null;
  }

  private canSee(world: CollisionWorld, ox: number, oy: number, oz: number, t: BotTarget) {
    const dx = t.x - ox, dy = (t.y + t.height * 0.55) - oy, dz = t.z - oz;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.5) return true;
    return world.raycast(ox, oy, oz, dx / d, dy / d, dz / d, d - 0.3) === null;
  }
}
