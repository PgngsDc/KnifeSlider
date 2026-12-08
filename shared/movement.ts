import * as C from './constants.js';
import type { CollisionWorld, Vec3 } from './collision.js';

export type MoveInput = {
  seq: number;
  dt: number;       // seconds, clamped by caller
  mx: number;       // -1..1 strafe (right positive)
  mz: number;       // -1..1 forward (forward positive)
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
};

export type MoveState = {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  airJumps: number;
  sliding: boolean;
  slideT: number;
  slideCd: number;
  crouching: boolean;
  height: number;
  coyote: number;
  buffer: number;
  prevJump: boolean;
  yaw: number;
  pitch: number;
  /** transient, set by the last step */
  events: MoveEvent[];
  landSpeed: number;
  stepDist: number;
};

export type MoveEvent = 'jump' | 'doublejump' | 'slidejump' | 'land' | 'slidestart' | 'slideend' | 'step';

export function createMoveState(pos: Vec3, yaw = 0): MoveState {
  return {
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    onGround: false, airJumps: C.MAX_AIR_JUMPS,
    sliding: false, slideT: 0, slideCd: 0, crouching: false,
    height: C.PLAYER_HEIGHT, coyote: 0, buffer: 0, prevJump: false,
    yaw, pitch: 0, events: [], landSpeed: 0, stepDist: 0,
  };
}

function accelerate(vel: Vec3, wx: number, wz: number, wishSpeed: number, accel: number, dt: number) {
  const current = vel.x * wx + vel.z * wz;
  const add = wishSpeed - current;
  if (add <= 0) return;
  const a = Math.min(accel * dt * wishSpeed, add);
  vel.x += wx * a;
  vel.z += wz * a;
}

/** One deterministic movement tick. Shared by client prediction and server authority. */
export function stepMovement(s: MoveState, input: MoveInput, world: CollisionWorld) {
  const dt = Math.max(0.001, Math.min(input.dt, 0.1));
  s.events.length = 0;
  s.yaw = input.yaw;
  s.pitch = input.pitch;

  const sin = Math.sin(input.yaw), cos = Math.cos(input.yaw);
  // forward = (-sin, -cos) in three.js convention (-Z forward at yaw 0)
  let wx = input.mx * cos - input.mz * sin;
  let wz = -input.mx * sin - input.mz * cos;
  const wlen = Math.hypot(wx, wz);
  if (wlen > 1e-5) { wx /= wlen; wz /= wlen; } else { wx = 0; wz = 0; }

  const speed = Math.hypot(s.vel.x, s.vel.z);
  s.slideCd = Math.max(0, s.slideCd - dt);
  s.coyote = s.onGround ? C.COYOTE_TIME : Math.max(0, s.coyote - dt);
  const jumpPressed = input.jump && !s.prevJump;
  if (jumpPressed) s.buffer = C.JUMP_BUFFER; else s.buffer = Math.max(0, s.buffer - dt);
  s.prevJump = input.jump;

  /* ---------------- slide ---------------- */
  const wantSlide = input.crouch;
  if (!s.sliding && wantSlide && s.onGround && s.slideCd <= 0 && speed > C.WALK_SPEED * 0.72) {
    s.sliding = true; s.slideT = 0;
    const dirx = speed > 0.01 ? s.vel.x / speed : wx;
    const dirz = speed > 0.01 ? s.vel.z / speed : wz;
    const boosted = Math.max(speed, C.SLIDE_BOOST);
    s.vel.x = dirx * boosted; s.vel.z = dirz * boosted;
    s.events.push('slidestart');
  }
  if (s.sliding) {
    s.slideT += dt;
    const sp = Math.hypot(s.vel.x, s.vel.z);
    if (!wantSlide || s.slideT > C.SLIDE_MAX_TIME || (sp < C.SLIDE_MIN_SPEED && s.onGround)) {
      s.sliding = false; s.slideCd = C.SLIDE_COOLDOWN; s.events.push('slideend');
    }
  }
  s.crouching = (input.crouch && !s.sliding) || s.sliding;

  /* ---------------- height / crouch ---------------- */
  const targetH = s.crouching ? C.CROUCH_HEIGHT : C.PLAYER_HEIGHT;
  if (targetH > s.height) {
    const probe = { x: s.pos.x, y: s.pos.y, z: s.pos.z };
    if (!world.overlapsCapsule(probe, C.PLAYER_RADIUS, targetH)) {
      s.height = Math.min(targetH, s.height + 9 * dt);
    }
  } else {
    s.height = Math.max(targetH, s.height - 12 * dt);
  }

  /* ---------------- horizontal ---------------- */
  if (s.onGround) {
    if (s.sliding) {
      const sp = Math.hypot(s.vel.x, s.vel.z);
      if (sp > 0.01) {
        // gentle decay: a slide should carry you, not stop you
        const drop = C.SLIDE_FRICTION * dt * (0.55 + sp / C.SLIDE_BOOST);
        const ns = Math.max(0, sp - drop);
        s.vel.x *= ns / sp; s.vel.z *= ns / sp;
      }
      // small steering while sliding
      accelerate(s.vel, wx, wz, C.WALK_SPEED * 0.42, 9, dt);
    } else {
      const sp = Math.hypot(s.vel.x, s.vel.z);
      if (sp > 0.01) {
        const drop = Math.max(sp, 4) * C.GROUND_FRICTION * dt;
        const ns = Math.max(0, sp - drop);
        s.vel.x *= ns / sp; s.vel.z *= ns / sp;
      } else { s.vel.x = 0; s.vel.z = 0; }
      const wishSpeed = s.crouching ? C.CROUCH_SPEED
        : input.sprint && input.mz > 0.1 ? C.SPRINT_SPEED : C.WALK_SPEED;
      accelerate(s.vel, wx, wz, wishSpeed, C.GROUND_ACCEL / Math.max(wishSpeed, 1), dt);
    }
  } else {
    // air strafing: capped wish speed preserves momentum but rewards strafe aiming
    const sp = Math.hypot(s.vel.x, s.vel.z);
    const base = input.sprint ? C.SPRINT_SPEED : C.WALK_SPEED;
    const wishSpeed = Math.min(Math.max(base, sp + C.AIR_CONTROL_MAX), C.SLIDE_BOOST * 1.25);
    accelerate(s.vel, wx, wz, wishSpeed, C.AIR_ACCEL / Math.max(wishSpeed, 1), dt);
    s.vel.y -= C.GRAVITY * dt;
  }

  /* ---------------- jumps ---------------- */
  const canGround = s.onGround || s.coyote > 0;
  if (s.buffer > 0) {
    if (canGround) {
      if (s.sliding) {
        s.vel.y = C.SLIDE_JUMP_VELOCITY;
        const sp = Math.hypot(s.vel.x, s.vel.z);
        if (sp > 0.01) { const k = (sp + 1.6) / sp; s.vel.x *= k; s.vel.z *= k; }
        s.sliding = false; s.slideCd = C.SLIDE_COOLDOWN * 0.5;
        s.events.push('slidejump');
      } else {
        s.vel.y = C.JUMP_VELOCITY;
        s.events.push('jump');
      }
      s.onGround = false; s.coyote = 0; s.buffer = 0;
      s.airJumps = C.MAX_AIR_JUMPS;
    } else if (s.airJumps > 0) {
      s.airJumps--;
      s.vel.y = C.DOUBLE_JUMP_VELOCITY;
      // redirect some horizontal momentum toward the input for air-dash feel
      if (wx || wz) {
        const sp = Math.hypot(s.vel.x, s.vel.z);
        const target = Math.max(sp, C.WALK_SPEED);
        s.vel.x = s.vel.x * 0.45 + wx * target * 0.65;
        s.vel.z = s.vel.z * 0.45 + wz * target * 0.65;
      }
      s.buffer = 0;
      s.events.push('doublejump');
    }
  }

  /* ---------------- integrate ---------------- */
  const wasGround = s.onGround;
  const fallSpeed = s.vel.y;
  const before = { x: s.pos.x, z: s.pos.z };
  const r = world.moveAndSlide(s.pos, s.vel, dt, C.PLAYER_RADIUS, s.height);
  s.onGround = r.onGround;
  if (s.onGround) s.airJumps = C.MAX_AIR_JUMPS;
  if (!wasGround && s.onGround && fallSpeed < -4) {
    s.landSpeed = -fallSpeed;
    s.events.push('land');
  }
  if (s.onGround && !s.sliding) {
    s.stepDist += Math.hypot(s.pos.x - before.x, s.pos.z - before.z);
    if (s.stepDist > 2.4) { s.stepDist = 0; s.events.push('step'); }
  }
  // safety: never fall out of the world
  if (s.pos.y < -30) { s.pos.y = 20; s.vel.y = 0; }
  return s;
}
