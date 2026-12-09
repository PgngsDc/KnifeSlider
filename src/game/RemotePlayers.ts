import * as THREE from 'three';
import type { PlayerSnapshot, ProjectileSnapshot, KnifeId } from '../../shared/protocol.js';
import * as C from '../../shared/constants.js';
import { cloneSoldier, onAssetsReady, soldierModelsReady, type SoldierRigBones } from './Assets.js';
import { buildKnife, disposeGroup } from './KnifeModel.js';

const INTERP_DELAY = 110; // ms behind the server, hides jitter

type Sample = { t: number; s: PlayerSnapshot };

function nameplate(name: string, team: number) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.font = '600 30px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,.95)'; ctx.shadowBlur = 10;
  ctx.fillStyle = team === 1 ? '#ff7d6b' : '#8fd2ff';
  ctx.fillText(name, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  spr.scale.set(1.5, 0.375, 1);
  spr.renderOrder = 10;
  return spr;
}

class Avatar {
  group = new THREE.Group();
  /** billboards live outside the avatar group so crouch scaling never squashes them */
  tag = new THREE.Group();
  body: THREE.Mesh;
  head: THREE.Mesh;
  armL: THREE.Group; armR: THREE.Group;
  legL: THREE.Group; legR: THREE.Group;
  knife: THREE.Group;
  plate: THREE.Sprite;
  hpBar: THREE.Mesh;
  barBg!: THREE.Mesh;
  hpHolder = new THREE.Group();
  team: 0 | 1 = 0;
  name = '';
  /** real character model, once it has loaded; null while on placeholders */
  rig: SoldierRigBones | null = null;
  private rest = new Map<THREE.Object3D, THREE.Quaternion>();
  private placeholder: THREE.Object3D[] = [];
  private unsubscribe: (() => void) | null = null;
  buffer: Sample[] = [];
  phase = 0;
  swing = 0;
  lastHp = C.MAX_HEALTH;

  setName(name: string, team: 0 | 1) {
    if (name === this.name && team === this.team) return;
    this.name = name; this.team = team;
    const old = this.plate;
    this.plate = nameplate(name, team);
    this.plate.position.copy(old.position);
    this.tag.add(this.plate);
    this.tag.remove(old);
    old.material.map?.dispose();
    old.material.dispose();
  }

  constructor(public id: string, name: string, team: 0 | 1, knifeId: KnifeId) {
    this.name = name; this.team = team;
    const skin = new THREE.MeshStandardMaterial({ color: team === 1 ? 0x8d3a2f : 0x2f5a8d, roughness: 0.7, metalness: 0.15 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c1f26, roughness: 0.85, metalness: 0.1 });
    const visor = new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.15, metalness: 0.9, emissive: team === 1 ? 0x661a10 : 0x0d3a66, emissiveIntensity: 0.8 });

    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.52, 6, 12), skin);
    this.body.position.y = 1.08;
    this.head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), dark);
    this.head.position.y = 1.62;
    const vis = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.06), visor);
    vis.position.set(0, 1.63, -0.19);

    const limb = (len: number, rad: number, mat: THREE.Material) => {
      const g = new THREE.Group();
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(rad, len, 4, 8), mat);
      m.position.y = -len / 2 - rad;
      g.add(m);
      return g;
    };
    this.armL = limb(0.42, 0.085, skin); this.armL.position.set(-0.36, 1.42, 0);
    this.armR = limb(0.42, 0.085, skin); this.armR.position.set(0.36, 1.42, 0);
    this.legL = limb(0.5, 0.11, dark); this.legL.position.set(-0.15, 0.82, 0);
    this.legR = limb(0.5, 0.11, dark); this.legR.position.set(0.15, 0.82, 0);

    this.knife = buildKnife(knifeId);
    this.knife.scale.setScalar(0.9);
    this.knife.rotation.set(Math.PI * 0.5, 0, 0);
    this.knife.position.set(0, -0.5, -0.12);
    this.armR.add(this.knife);

    this.plate = nameplate(name, team);
    this.plate.position.y = 0.14;

    this.hpBar = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.07),
      new THREE.MeshBasicMaterial({ color: 0x5bd97a, depthTest: false, transparent: true }),
    );
    this.hpBar.renderOrder = 10;
    this.barBg = new THREE.Mesh(
      new THREE.PlaneGeometry(0.92, 0.09),
      new THREE.MeshBasicMaterial({ color: 0x0a0c11, depthTest: false, transparent: true, opacity: 0.7 }),
    );
    this.barBg.renderOrder = 9;
    this.hpHolder.add(this.hpBar);
    this.tag.add(this.plate, this.barBg, this.hpHolder);

    this.group.add(this.body, this.head, vis, this.armL, this.armR, this.legL, this.legR);
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.placeholder = [this.body, this.head, vis, this.armL, this.armR, this.legL, this.legR];

    if (soldierModelsReady()) this.attachSoldier();
    else this.unsubscribe = onAssetsReady(() => this.attachSoldier());
  }

  /** Swap the placeholder capsules for the rigged soldier, keeping the knife. */
  private attachSoldier() {
    if (this.rig) return;
    // one of the two characters, picked from the id so a player looks the same
    // to everyone and to themselves between rounds
    let h = 0;
    for (let i = 0; i < this.id.length; i++) h = (h * 31 + this.id.charCodeAt(i)) | 0;
    const rig = cloneSoldier(Math.abs(h));
    if (!rig) return;
    this.rig = rig;
    this.unsubscribe?.();
    this.unsubscribe = null;

    for (const o of this.placeholder) o.visible = false;

    // team colour without losing the model's own texturing
    const tint = new THREE.Color(this.team === 1 ? 0xd98373 : 0x7fb3e8);
    rig.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const src = m.material as THREE.MeshStandardMaterial;
      const c = src.clone();
      c.color.multiply(tint);
      m.material = c;
      m.castShadow = true;
      m.receiveShadow = true;
    });

    // remember the bind pose: every animated angle is applied relative to it
    for (const b of [rig.pelvis, rig.head, rig.armL, rig.armR, rig.legL, rig.legR]) {
      if (b) this.rest.set(b, b.quaternion.clone());
    }

    // the model faces +Z; the game's forward is -Z
    rig.root.rotation.y = Math.PI;
    this.group.add(rig.root);

    if (rig.handR) {
      this.armR.remove(this.knife);
      this.knife.scale.setScalar(1);
      this.knife.rotation.set(0, 0, 0);
      this.knife.position.set(0, 0, 0);
      rig.handR.add(this.knife);
    }
  }

  /** Rotate a bone around an axis, relative to its bind pose. */
  pose(bone: THREE.Object3D | null | undefined, x: number, z = 0) {
    if (!bone) return;
    const rest = this.rest.get(bone);
    if (!rest) { bone.rotation.x = x; bone.rotation.z = z; return; }
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, 0, z));
    bone.quaternion.copy(rest).multiply(q);
  }

  dispose() { this.unsubscribe?.(); }

  setKnife(id: KnifeId) {
    this.knife.parent?.remove(this.knife);
    disposeGroup(this.knife);
    this.knife = buildKnife(id);
    const hand = this.rig?.handR;
    if (hand) {
      this.knife.scale.setScalar(1);
      hand.add(this.knife);
    } else {
      this.knife.scale.setScalar(0.9);
      this.knife.rotation.set(Math.PI * 0.5, 0, 0);
      this.knife.position.set(0, -0.5, -0.12);
      this.armR.add(this.knife);
    }
  }
}

export class RemotePlayers {
  avatars = new Map<string, Avatar>();
  private names = new Map<string, { name: string; team: 0 | 1; knife: KnifeId }>();
  onDamage?: (id: string, pos: THREE.Vector3) => void;

  constructor(private scene: THREE.Scene) {}

  setMeta(id: string, name: string, team: 0 | 1, knife: KnifeId) {
    const prev = this.names.get(id);
    this.names.set(id, { name, team, knife });
    const a = this.avatars.get(id);
    if (a) {
      a.setName(name, team);
      if (prev && prev.knife !== knife) a.setKnife(knife);
    }
  }

  ingest(now: number, players: PlayerSnapshot[], selfId: string) {
    const seen = new Set<string>();
    for (const s of players) {
      if (s.id === selfId) continue;
      seen.add(s.id);
      let a = this.avatars.get(s.id);
      if (!a) {
        const meta = this.names.get(s.id) ?? { name: s.id.slice(0, 6), team: 0 as const, knife: 'standard' as KnifeId };
        a = new Avatar(s.id, meta.name, meta.team, meta.knife);
        this.avatars.set(s.id, a);
        this.scene.add(a.group);
        this.scene.add(a.tag);
      }
      a.buffer.push({ t: now, s });
      if (a.buffer.length > 24) a.buffer.shift();
    }
    for (const [id, a] of this.avatars) {
      if (!seen.has(id)) {
        this.scene.remove(a.group); this.scene.remove(a.tag);
        a.dispose();
        disposeGroup(a.group); disposeGroup(a.tag);
        this.avatars.delete(id);
      }
    }
  }

  update(dt: number, renderTime: number, camera: THREE.Camera) {
    for (const a of this.avatars.values()) {
      const target = renderTime - INTERP_DELAY;
      const buf = a.buffer;
      if (buf.length === 0) continue;

      let from = buf[0], to = buf[buf.length - 1];
      for (let i = 0; i < buf.length - 1; i++) {
        if (buf[i].t <= target && buf[i + 1].t >= target) { from = buf[i]; to = buf[i + 1]; break; }
      }
      let alpha = to.t === from.t ? 1 : (target - from.t) / (to.t - from.t);
      alpha = Math.max(0, Math.min(1.6, alpha)); // mild extrapolation when starved

      const s = from.s, e = to.s;
      const x = s.x + (e.x - s.x) * alpha;
      const y = s.y + (e.y - s.y) * alpha;
      const z = s.z + (e.z - s.z) * alpha;
      let dYaw = e.yaw - s.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const yaw = s.yaw + dYaw * alpha;
      const h = s.h + (e.h - s.h) * alpha;

      const dead = (e.st & 16) !== 0;
      a.group.visible = !dead;
      a.tag.visible = !dead;
      if (dead) continue;

      a.group.position.set(x, y, z);
      a.group.rotation.y = yaw;

      const scaleY = h / C.PLAYER_HEIGHT;
      a.group.scale.y = scaleY;

      const sliding = (e.st & 2) !== 0;
      const ground = (e.st & 1) !== 0;
      const speed = Math.hypot(e.vx, e.vz);

      // run cycle
      a.phase += dt * Math.min(speed, 14) * (sliding ? 0 : 1.15);
      const swingAmt = Math.min(1, speed / C.WALK_SPEED);
      const sw = Math.sin(a.phase) * 0.8 * swingAmt;

      // One pose solve, applied either to the placeholder limbs or to the
      // character rig's bones — same numbers, so they animate identically.
      let legL: number, legR: number, armL: number, armR: number, lean: number;
      if (sliding) {
        lean = -0.9;
        legL = 0.9; legR = 0.3; armL = -1.4; armR = -0.5;
      } else if (!ground) {
        lean = 0;
        legL = -0.5; legR = 0.35; armL = -0.9; armR = -0.5;
      } else {
        lean = 0;
        legL = sw; legR = -sw; armL = -sw * 0.9; armR = sw * 0.6;
      }

      // attack / throw pose
      if (e.anim === 1 || e.anim === 2) a.swing = Math.min(1, a.swing + dt * 9);
      else a.swing = Math.max(0, a.swing - dt * 6);
      armR += -a.swing * 2.0;

      const pitch = s.pitch + (e.pitch - s.pitch) * alpha;

      if (a.rig) {
        a.group.rotation.x = 0;
        a.rig.root.rotation.x = lean;
        // the rig's limbs bend on the opposite axis sign to the capsules
        a.pose(a.rig.legL, -legL);
        a.pose(a.rig.legR, -legR);
        a.pose(a.rig.armL, -armL);
        a.pose(a.rig.armR, -armR, -a.swing * 0.8);
        a.pose(a.rig.head, pitch * 0.5);
      } else {
        a.group.rotation.x = lean;
        a.legL.rotation.x = legL; a.legR.rotation.x = legR;
        a.armL.rotation.x = armL; a.armR.rotation.x = armR;
        a.armR.rotation.z = a.swing * 0.8;
        a.head.rotation.x = -pitch * 0.6;
      }

      // nameplate + health bar, billboarded in world space above the head
      const frac = Math.max(0, e.hp / C.MAX_HEALTH);
      a.hpBar.scale.x = Math.max(0.001, frac);
      a.hpBar.position.x = -(1 - frac) * 0.45;
      (a.hpBar.material as THREE.MeshBasicMaterial).color.setHex(frac > 0.6 ? 0x5bd97a : frac > 0.3 ? 0xf5c451 : 0xef5a5a);
      a.tag.position.set(x, y + h + 0.3, z);
      a.tag.quaternion.copy(camera.quaternion);
      // fade distant tags so they do not clutter the screen
      const dist = a.tag.position.distanceTo(camera.position);
      const vis = dist < 60;
      a.tag.visible = vis;
      a.lastHp = e.hp;
    }
  }

  dispose() {
    for (const a of this.avatars.values()) {
      this.scene.remove(a.group); this.scene.remove(a.tag);
      a.dispose();
      disposeGroup(a.group); disposeGroup(a.tag);
    }
    this.avatars.clear();
  }
}

/* ------------------------------------------------------------------ */
export class ProjectileView {
  private meshes = new Map<number, { g: THREE.Group; prev: THREE.Vector3; target: THREE.Vector3; stuck: boolean }>();
  constructor(private scene: THREE.Scene) {}

  ingest(list: ProjectileSnapshot[]) {
    const seen = new Set<number>();
    for (const p of list) {
      seen.add(p.id);
      let m = this.meshes.get(p.id);
      if (!m) {
        const g = buildKnife(p.knife);
        g.scale.setScalar(1.1);
        this.scene.add(g);
        m = { g, prev: new THREE.Vector3(p.x, p.y, p.z), target: new THREE.Vector3(p.x, p.y, p.z), stuck: false };
        this.meshes.set(p.id, m);
      }
      m.prev.copy(m.g.position);
      m.target.set(p.x, p.y, p.z);
      m.stuck = p.stuck === 1;
      if (!m.stuck) {
        const dir = new THREE.Vector3(p.vx, p.vy, p.vz);
        if (dir.lengthSq() > 0.01) {
          m.g.userData.dir = dir.clone().normalize();
          m.g.userData.spin = p.spin;
        }
      }
    }
    for (const [id, m] of this.meshes) {
      if (!seen.has(id)) { this.scene.remove(m.g); disposeGroup(m.g); this.meshes.delete(id); }
    }
  }

  update(dt: number) {
    const up = new THREE.Vector3(0, 1, 0);
    for (const m of this.meshes.values()) {
      m.g.position.lerp(m.target, Math.min(1, dt * 22));
      const dir: THREE.Vector3 | undefined = m.g.userData.dir;
      if (m.stuck) {
        if (dir) {
          const q = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().negate());
          m.g.quaternion.slerp(q, Math.min(1, dt * 18));
        }
      } else if (dir) {
        m.g.userData.spin = (m.g.userData.spin ?? 0) + dt * 22;
        const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
        const spinQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), m.g.userData.spin);
        m.g.quaternion.copy(q).multiply(spinQ);
      }
    }
  }

  positions() { return [...this.meshes.values()].map((m) => m.g.position); }

  dispose() {
    for (const m of this.meshes.values()) { this.scene.remove(m.g); disposeGroup(m.g); }
    this.meshes.clear();
  }
}
