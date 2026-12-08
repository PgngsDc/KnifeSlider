/**
 * Bot opponents. A bot is not a fake player record — it is driven through the
 * same input pipeline, movement tick and combat validation as a human, so it
 * slides, double jumps, misses, and can be killed exactly like one. The only
 * difference is that its MoveInput comes from here instead of a keyboard.
 *
 * Bots are always labelled as bots in the scoreboard and over their heads.
 */
import * as C from './constants.js';
import type { CollisionWorld } from './collision.js';
import type { MoveInput } from './movement.js';

export type BotTarget = {
  id: string;
  x: number; y: number; z: number;
  height: number;
  alive: boolean;
};

export type BotSelf = {
  x: number; y: number; z: number;
  height: number;
  onGround: boolean;
  speed: number;
  knives: number;
};

export type BotAction = {
  input: Omit<MoveInput, 'seq'>;
  melee: boolean;
  throw: boolean;
};

export const BOT_NAMES = [
  'Vesper', 'Kodiak', 'Rook', 'Mirage', 'Talon', 'Harbor', 'Juno', 'Nomad',
  'Cinder', 'Vault', 'Pike', 'Ember',
];

const TAU = Math.PI * 2;
const wrap = (a: number) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

export class BotBrain {
  private yaw = Math.random() * TAU;
  private pitch = 0;
  private targetId: string | null = null;
  private retarget = 0;
  private strafe = Math.random() < 0.5 ? 1 : -1;
  private strafeFor = 0;
  private jumpFor = 0;
  private slideFor = 0;
  private stuck = 0;
  private lastX = 0;
  private lastZ = 0;
  private throwCd = 0;
  private wander: { x: number; z: number } | null = null;
  private reaction = 0;

  /** skill 0..1 — aim accuracy, reaction time, movement tricks */
  constructor(public skill: number, private wanderPoints: { x: number; z: number }[]) {}

  private aimError() {
    // degrees of error, shrinking with skill
    const deg = 14 * (1 - this.skill) + 1.5;
    return (Math.random() - 0.5) * deg * (Math.PI / 180);
  }

  update(dt: number, self: BotSelf, targets: BotTarget[], world: CollisionWorld): BotAction {
    this.retarget -= dt;
    this.throwCd -= dt;
    this.strafeFor -= dt;
    this.jumpFor -= dt;
    this.slideFor -= dt;
    this.reaction -= dt;

    const eyeY = self.y + self.height - C.EYE_OFFSET;

    // ---- pick a target ----
    const living = targets.filter((t) => t.alive);
    if (this.retarget <= 0 || !living.some((t) => t.id === this.targetId)) {
      this.retarget = 0.6;
      let best: BotTarget | null = null;
      let bestScore = -Infinity;
      for (const t of living) {
        const d = Math.hypot(t.x - self.x, t.z - self.z);
        const visible = this.canSee(world, self.x, eyeY, self.z, t);
        const score = (visible ? 40 : 0) - d;
        if (score > bestScore) { bestScore = score; best = t; }
      }
      if (best && this.targetId !== best.id) this.reaction = 0.28 * (1 - this.skill) + 0.06;
      this.targetId = best?.id ?? null;
    }

    const target = living.find((t) => t.id === this.targetId) ?? null;

    let wishYaw = this.yaw;
    let mz = 0, mx = 0, sprint = false, crouch = false, jump = false;
    let melee = false, doThrow = false;

    if (target) {
      this.wander = null;
      const dx = target.x - self.x;
      const dz = target.z - self.z;
      const dist = Math.hypot(dx, dz);
      const aimY = target.y + target.height * 0.55;
      const visible = this.canSee(world, self.x, eyeY, self.z, target);

      wishYaw = Math.atan2(-dx, -dz) + this.aimError();
      const wantPitch = Math.atan2(aimY - eyeY, Math.max(dist, 0.2)) + this.aimError() * 0.5;
      this.pitch += wrap(wantPitch - this.pitch) * Math.min(1, dt * (5 + this.skill * 9));

      const engaged = this.reaction <= 0;

      if (engaged) {
        if (dist > 2.2) {
          mz = 1;
          sprint = dist > 6;
          // slide to close long gaps, like a human would
          if (dist > 9 && self.onGround && self.speed > C.WALK_SPEED * 0.9 && this.slideFor <= -2.5 && Math.random() < this.skill * 0.05) {
            this.slideFor = 0.7;
          }
        } else {
          // circle-strafe in knife range
          mz = dist < 1.4 ? -0.4 : 0.2;
          if (this.strafeFor <= 0) { this.strafe = Math.random() < 0.5 ? 1 : -1; this.strafeFor = 0.5 + Math.random(); }
          mx = this.strafe;
        }
        if (this.slideFor > 0) crouch = true;

        // melee when close and roughly on target
        const facing = Math.abs(wrap(Math.atan2(-dx, -dz) - this.yaw));
        if (dist < C.MELEE_RANGE * 0.85 && facing < 0.5 && visible) melee = true;

        // throw at mid range with a clear line
        if (self.knives > 0 && visible && dist > 5 && dist < 26 && this.throwCd <= 0 && facing < 0.25) {
          if (Math.random() < 0.3 + this.skill * 0.5) {
            doThrow = true;
            this.throwCd = 2.4 - this.skill * 1.2;
          }
        }

        // dodge jumps
        if (dist < 9 && this.jumpFor <= -1.5 && Math.random() < this.skill * 0.03) this.jumpFor = 0.08;
      }
    } else {
      // ---- no target: patrol ----
      this.pitch += (0 - this.pitch) * Math.min(1, dt * 3);
      if (!this.wander || Math.hypot(this.wander.x - self.x, this.wander.z - self.z) < 3) {
        this.wander = this.wanderPoints.length
          ? this.wanderPoints[Math.floor(Math.random() * this.wanderPoints.length)]
          : { x: (Math.random() - 0.5) * 40, z: (Math.random() - 0.5) * 40 };
      }
      wishYaw = Math.atan2(-(this.wander.x - self.x), -(this.wander.z - self.z));
      mz = 1;
      sprint = true;
    }

    // ---- turn toward the wish angle at a human-ish rate ----
    const turnRate = 4 + this.skill * 7;
    this.yaw += wrap(wishYaw - this.yaw) * Math.min(1, dt * turnRate);
    this.yaw = wrap(this.yaw);

    // ---- unstick: jump and sidestep if we stop making progress ----
    const moved = Math.hypot(self.x - this.lastX, self.z - this.lastZ);
    this.lastX = self.x; this.lastZ = self.z;
    if (mz !== 0 && moved < 0.02 && self.onGround) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt * 2);
    if (this.stuck > 0.25) {
      jump = true;
      mx = this.strafe;
      if (this.stuck > 1.2) { this.strafe *= -1; this.stuck = 0; }
    }
    if (this.jumpFor > 0) jump = true;

    return {
      input: {
        dt,
        mx: Math.max(-1, Math.min(1, mx)),
        mz: Math.max(-1, Math.min(1, mz)),
        yaw: this.yaw,
        pitch: Math.max(-1.4, Math.min(1.4, this.pitch)),
        jump, sprint, crouch,
      },
      melee,
      throw: doThrow,
    };
  }

  private canSee(world: CollisionWorld, ox: number, oy: number, oz: number, t: BotTarget) {
    const dx = t.x - ox, dy = (t.y + t.height * 0.55) - oy, dz = t.z - oz;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.5) return true;
    return world.raycast(ox, oy, oz, dx / d, dy / d, dz / d, d - 0.3) === null;
  }
}
