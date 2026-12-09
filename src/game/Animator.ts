/**
 * Character animation.
 *
 * The models ship with no animation clips, so every pose is authored here and
 * solved per frame: idle, walk, run, sprint, air, slide, a melee swing arc and
 * a throw. States blend rather than snap, and every angle is applied relative
 * to the model's bind pose, so the same solve drives the placeholder capsules
 * and the rigged soldier identically.
 */
import * as THREE from 'three';
import type { SoldierRigBones } from './Assets.js';
import * as C from '../../shared/constants.js';

export type AnimInput = {
  dt: number;
  speed: number;
  grounded: boolean;
  sliding: boolean;
  crouched: boolean;
  /** collision height over standing height — crouch and slide shrink it */
  heightFrac: number;
  /** 0 none, 1 melee, 2 throw */
  action: 0 | 1 | 2;
  dead: boolean;
  pitch: number;
  /** sideways velocity relative to facing, for lean */
  strafe: number;
  vy: number;
};

/** The solved skeleton, in radians. Hips/shoulders swing on X, lean on Z. */
export type Pose = {
  hipL: number; hipR: number;
  kneeL: number; kneeR: number;
  armL: number; armR: number;
  elbowL: number; elbowR: number;
  armRz: number;
  /** arms held out from the body — keeps elbows from clipping the chest */
  armSpread: number;
  chest: number; chestTwist: number;
  lean: number;
  head: number;
  bob: number;
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const damp = (a: number, b: number, rate: number, dt: number) => lerp(a, b, 1 - Math.exp(-rate * dt));

export class Animator {
  private phase = 0;
  private swing = 0;         // 0..1 melee/throw progress
  private action: 0 | 1 | 2 = 0;
  private airT = 0;
  private landT = 0;
  private idleT = Math.random() * 10;
  private wasGrounded = true;

  pose: Pose = {
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0,
    armL: 0, armR: 0, elbowL: 0, elbowR: 0, armRz: 0, armSpread: 0,
    chest: 0, chestTwist: 0, lean: 0, head: 0, bob: 0,
  };

  /** 0 while alive, ramps to 1 through the death collapse */
  death = 0;

  update(i: AnimInput): Pose {
    const dt = Math.min(i.dt, 0.05);
    this.idleT += dt;
    this.death = i.dead ? Math.min(1, this.death + dt * 1.8) : 0;

    // land squash when the feet come back down
    if (i.grounded && !this.wasGrounded) this.landT = 1;
    this.wasGrounded = i.grounded;
    this.landT = Math.max(0, this.landT - dt * 4);
    this.airT = i.grounded ? Math.max(0, this.airT - dt * 6) : Math.min(1, this.airT + dt * 7);

    // action timeline: a swing is a one-shot arc, not a held pose
    if (i.action !== 0 && this.action === 0) { this.action = i.action; this.swing = 0; }
    if (this.action !== 0) {
      this.swing += dt / (this.action === 1 ? 0.32 : 0.46);
      if (this.swing >= 1) { this.swing = 0; this.action = 0; }
    }

    // stride frequency follows ground speed, the way a real gait does
    const run = Math.min(i.speed / C.SPRINT_SPEED, 1.3);
    const moving = i.grounded && i.speed > 0.6 && !i.sliding;
    const freq = moving ? 3.2 + run * 5.2 : 0;
    this.phase += dt * freq;

    const t = this.pose;
    const target = this.solve(i, run, moving);

    // blend: fast enough to feel responsive, slow enough to hide server jitter
    const k = 16;
    t.hipL = damp(t.hipL, target.hipL, k, dt);
    t.hipR = damp(t.hipR, target.hipR, k, dt);
    t.kneeL = damp(t.kneeL, target.kneeL, k, dt);
    t.kneeR = damp(t.kneeR, target.kneeR, k, dt);
    t.armL = damp(t.armL, target.armL, k, dt);
    t.armR = damp(t.armR, target.armR, k * 1.6, dt);
    t.elbowL = damp(t.elbowL, target.elbowL, k, dt);
    t.elbowR = damp(t.elbowR, target.elbowR, k * 1.6, dt);
    t.armRz = damp(t.armRz, target.armRz, k * 1.6, dt);
    t.armSpread = damp(t.armSpread, target.armSpread, k, dt);
    t.chest = damp(t.chest, target.chest, 10, dt);
    t.chestTwist = damp(t.chestTwist, target.chestTwist, 12, dt);
    t.lean = damp(t.lean, target.lean, 8, dt);
    t.head = damp(t.head, target.head, 12, dt);
    t.bob = damp(t.bob, target.bob, 14, dt);
    return t;
  }

  private solve(i: AnimInput, run: number, moving: boolean): Pose {
    const p = { ...this.pose };
    const s = Math.sin(this.phase);
    const c = Math.cos(this.phase);

    if (i.sliding) {
      // trailing leg tucked under, lead leg out, body laid back over the hips
      p.lean = -0.5;                      // torso laid back over the hips
      p.hipL = -1.0; p.kneeL = -0.25;     // lead leg thrown forward
      p.hipR = 0.15; p.kneeR = -1.7;      // trailing leg folded under
      p.armL = -1.3; p.elbowL = -1.0;
      p.armR = -0.3; p.elbowR = -0.9;
      p.armSpread = 0.35;
      p.chest = 0.25; p.chestTwist = 0.2;
      p.bob = -0.18;
    } else if (!i.grounded) {
      // jump: legs tuck on the way up, reach for the ground on the way down
      const falling = Math.max(-1, Math.min(1, -i.vy / 9));
      p.lean = 0.08 * this.airT;
      p.hipL = lerp(-0.75, -0.25, (falling + 1) / 2);
      p.kneeL = lerp(-1.3, -0.45, (falling + 1) / 2);
      p.hipR = lerp(-0.2, 0.3, (falling + 1) / 2);
      p.kneeR = -0.5;
      p.armL = -1.15; p.elbowL = -0.8;
      p.armR = -0.75; p.elbowR = -1.0;
      p.armSpread = 0.25;
      p.chest = 0.05;
      p.bob = 0;
    } else if (moving) {
      // run cycle: hips swing, knees bend on the back half of each stride
      const amp = 0.35 + run * 0.62;
      p.hipL = s * amp;
      p.hipR = -s * amp;
      // a knee only bends one way, so clamp the back-swing into flexion
      p.kneeL = -Math.max(0, -c * 0.5 + 0.35) * (0.7 + run);
      p.kneeR = -Math.max(0, c * 0.5 + 0.35) * (0.7 + run);
      p.armL = -s * (0.45 + run * 0.55);
      p.armR = s * (0.3 + run * 0.3);
      p.elbowL = -0.7 - run * 0.5;
      p.elbowR = -1.0;
      p.armSpread = 0.12;
      p.chest = 0.06 + run * 0.22;             // lean into the run
      p.chestTwist = -s * 0.16;
      p.lean = 0;
      p.head = -(0.06 + run * 0.2);            // keep the eyes on the horizon
      p.bob = Math.abs(s) * -0.035 * (0.5 + run);
    } else {
      // idle: a knife-fighter's guard, breathing, with a little hand drift
      const b = Math.sin(this.idleT * 1.6);
      p.hipL = 0.02 * b; p.hipR = -0.02 * b;
      p.kneeL = -0.12; p.kneeR = -0.16;
      p.armL = -0.3 + b * 0.03;
      p.armR = -0.45 + Math.sin(this.idleT * 1.1 + 1) * 0.05;
      p.elbowL = -0.7; p.elbowR = -1.15;
      p.armSpread = 0.18;
      p.chest = 0.06 + b * 0.02;
      p.chestTwist = -0.12;
      p.lean = 0;
      p.head = 0;
      p.bob = b * 0.012;
    }

    if (i.crouched && !i.sliding) {
      p.hipL -= 0.75; p.hipR -= 0.75;
      p.kneeL -= 0.95; p.kneeR -= 0.95;
      p.chest += 0.3;
    }

    // Drop the hips to match the collision height instead of scaling the whole
    // model down, which squashed the character like a cartoon.
    p.bob -= (1 - Math.max(0.4, Math.min(1, i.heightFrac))) * 1.15;

    // landing squash, on top of whatever the body is doing
    if (this.landT > 0) {
      const l = this.landT * this.landT;
      p.kneeL -= l * 0.7; p.kneeR -= l * 0.7;
      p.chest += l * 0.25;
      p.bob -= l * 0.12;
    }

    // strafe lean
    p.lean += Math.max(-1, Math.min(1, i.strafe)) * 0.12;
    p.head += i.pitch * 0.45;

    // death: the body gives out at the knees and folds forward
    if (this.death > 0) {
      const d = Math.min(1, this.death * 1.4);
      const e = d * d * (3 - 2 * d);           // smoothstep, so it starts soft
      p.lean = lerp(p.lean, -1.45, e);
      p.hipL = lerp(p.hipL, -0.9, e); p.hipR = lerp(p.hipR, -0.7, e);
      p.kneeL = lerp(p.kneeL, -1.6, e); p.kneeR = lerp(p.kneeR, -1.4, e);
      p.armL = lerp(p.armL, 0.9, e); p.armR = lerp(p.armR, 0.7, e);
      p.elbowL = lerp(p.elbowL, -0.2, e); p.elbowR = lerp(p.elbowR, -0.3, e);
      p.chest = lerp(p.chest, 0.5, e);
      p.head = lerp(p.head, 0.5, e);
      p.bob = lerp(p.bob, -0.55, e);
      return p;
    }

    // ---- one-shot actions drive the knife arm over the top ----
    if (this.action === 1) {
      // melee: wind up behind the shoulder, then whip across the body
      const w = this.swing;
      // a diagonal slash: back and out, then down across the body
      const arc = w < 0.28 ? -(w / 0.28) * 1.5 : -1.5 + ((w - 0.28) / 0.72) * 3.9;
      p.armR = arc;
      p.elbowR = -1.3 + Math.min(1, w * 2.2) * 1.15;
      p.armRz = Math.sin(w * Math.PI) * 1.1;
      p.armSpread = Math.sin(w * Math.PI) * 0.5;
      p.chestTwist += Math.sin(Math.min(1, w * 1.4) * Math.PI) * 0.7;
      p.chest += Math.sin(w * Math.PI) * 0.15;
    } else if (this.action === 2) {
      // throw: overhand — load behind the head, release forward
      const w = this.swing;
      const arc = w < 0.45 ? -(w / 0.45) * 2.3 : -2.3 + ((w - 0.45) / 0.55) * 4.9;
      p.armR = arc;
      p.elbowR = -1.7 + Math.min(1, w * 1.8) * 1.7;
      p.armRz = Math.sin(w * Math.PI) * 0.5;
      p.chestTwist += Math.sin(w * Math.PI) * 0.6;
      p.chest += Math.sin(w * Math.PI) * 0.18;
    }

    return p;
  }
}

/**
 * Applies a solved pose to a character rig.
 *
 * Rigify bones do not share a convention: the legs swing around local -X, the
 * left arm around local +Z, the right arm around a mix of both. Assuming a
 * single axis produced limbs that splayed sideways instead of swinging. So the
 * bind pose is measured once per bone and the character-space right/up axes
 * are converted into that bone's own space; every angle is then applied about
 * the axis that actually swings the limb.
 */
type BoundBone = {
  bone: THREE.Object3D;
  rest: THREE.Quaternion;
  swing: THREE.Vector3;   // local axis for forward/back rotation
  side: THREE.Vector3;    // local axis for sideways rotation
  twist: THREE.Vector3;   // local axis for twist around the body's up
};

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _inv = new THREE.Quaternion();

export class RigPoser {
  private bones = new Map<string, BoundBone>();
  private pelvisRestY = 0;

  constructor(private rig: SoldierRigBones) {
    // measure with the root unrotated, so the axes are in character space
    rig.root.updateMatrixWorld(true);
    const names: (keyof SoldierRigBones)[] = [
      'pelvis', 'head', 'armL', 'armR', 'legL', 'legR',
      'shinL', 'shinR', 'lowerArmL', 'lowerArmR', 'chest', 'spine',
    ];
    for (const n of names) {
      const bone = rig[n] as THREE.Object3D | null;
      if (!bone) continue;
      bone.getWorldQuaternion(_q);
      _inv.copy(_q).invert();
      this.bones.set(n, {
        bone,
        rest: bone.quaternion.clone(),
        swing: new THREE.Vector3(1, 0, 0).applyQuaternion(_inv).normalize(),
        side: new THREE.Vector3(0, 0, 1).applyQuaternion(_inv).normalize(),
        twist: new THREE.Vector3(0, 1, 0).applyQuaternion(_inv).normalize(),
      });
    }
    if (rig.pelvis) this.pelvisRestY = rig.pelvis.position.y;
  }

  private set(name: string, swing: number, side = 0, twist = 0) {
    const b = this.bones.get(name);
    if (!b) return;
    b.bone.quaternion.copy(b.rest).multiply(_q.setFromAxisAngle(b.swing, swing));
    if (side) b.bone.quaternion.multiply(_q2.setFromAxisAngle(b.side, side));
    if (twist) b.bone.quaternion.multiply(_q2.setFromAxisAngle(b.twist, twist));
  }

  apply(p: Pose) {
    // Lean belongs on the spine, not the root or the pelvis: the root carries
    // the player's yaw (which would mirror the lean by facing), and the pelvis
    // carries the legs, so leaning there swings the feet off the floor.
    this.set('spine', p.lean);
    this.set('legL', p.hipL);
    this.set('legR', p.hipR);
    this.set('shinL', p.kneeL);
    this.set('shinR', p.kneeR);
    this.set('armL', p.armL, p.armSpread);
    this.set('armR', p.armR, -p.armSpread + p.armRz);
    this.set('lowerArmL', p.elbowL);
    this.set('lowerArmR', p.elbowR);
    this.set('chest', p.chest, 0, p.chestTwist);
    this.set('head', p.head);
    if (this.rig.pelvis) this.rig.pelvis.position.y = this.pelvisRestY + p.bob;
  }
}
