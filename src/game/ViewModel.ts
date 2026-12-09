import * as THREE from 'three';
import { knifeModelReady, onAssetsReady } from './Assets.js';
import { buildKnife, disposeGroup } from './KnifeModel.js';
import type { KnifeId } from '../../shared/protocol.js';
import type { GameMap } from '../../shared/maps.js';

type Anim = 'idle' | 'attack' | 'throw' | 'inspect' | 'equip' | 'empty';

const BASE_POS = new THREE.Vector3(0.21, -0.24, -0.46);
const BASE_ROT = new THREE.Euler(0.18, -0.34, 0.12);

/**
 * First-person weapon, rendered in its own scene with its own camera so it
 * never clips through level geometry.
 */
export class ViewModel {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  private rig = new THREE.Group();     // sway/bob container
  private hand = new THREE.Group();    // animation container
  private knife: THREE.Group;
  private stopWatching: (() => void) | null = null;
  private arm: THREE.Mesh;
  private anim: Anim = 'equip';
  private t = 0;
  private dur = 0.45;
  private bobT = 0;
  private swayTarget = new THREE.Vector2();
  private sway = new THREE.Vector2();
  private landKick = 0;
  private jumpKick = 0;
  private recoil = 0;
  knifeId: KnifeId;
  private key = new THREE.DirectionalLight(0xffffff, 1.9);
  private rim = new THREE.DirectionalLight(0x88aaff, 1.25);
  private amb = new THREE.AmbientLight(0xffffff, 0.4);
  private envIntensity = 0.85;

  setEnvironment(tex: THREE.Texture | null) {
    this.scene.environment = tex;
    this.scene.environmentIntensity = this.envIntensity;
  }

  /**
   * The view model gets its own little studio, which on a night map left a
   * polished blade glowing white against a scene lit a third as brightly.
   * Match the hands to the world they are holding the knife in.
   */
  setMapLight(map: GameMap) {
    this.key.color.set(map.sun.color);
    this.key.intensity = 0.55 + map.sun.intensity * 0.3;
    this.rim.color.set(map.ambient.sky);
    this.rim.intensity = 0.35 + map.ambient.intensity * 0.35;
    this.amb.color.set(map.ambient.sky);
    this.amb.intensity = 0.12 + map.ambient.intensity * 0.14;
    this.envIntensity = map.id === 'dune' ? 0.8 : 0.42;
    this.scene.environmentIntensity = this.envIntensity;
  }

  constructor(knifeId: KnifeId, fov: number) {
    this.knifeId = knifeId;
    this.camera = new THREE.PerspectiveCamera(Math.min(fov, 75), 1, 0.01, 10);

    this.key.position.set(-1, 1.5, 1);
    this.rim.position.set(1.4, -0.4, -1);
    this.scene.add(this.key, this.rim, this.amb);

    this.arm = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.05, 0.3, 5, 10),
      new THREE.MeshStandardMaterial({ color: 0x2c3340, roughness: 0.75, metalness: 0.15 }),
    );
    this.arm.position.set(0.05, -0.17, 0.13);
    this.arm.rotation.set(0.9, 0, 0.25);

    this.knife = buildKnife(knifeId);
    this.knife.scale.setScalar(knifeModelReady() ? 0.95 : 0.62);
    this.hand.add(this.knife, this.arm);
    // rebuild once the real model arrives
    this.stopWatching = onAssetsReady(() => {
      const id = this.knifeId;
      this.knifeId = '' as KnifeId;
      this.setKnife(id);
    });
    this.rig.add(this.hand);
    this.scene.add(this.rig);

    this.hand.position.copy(BASE_POS);
    this.hand.rotation.copy(BASE_ROT);
  }

  setKnife(id: KnifeId) {
    if (id === this.knifeId) return;
    this.knifeId = id;
    this.hand.remove(this.knife);
    disposeGroup(this.knife);
    this.knife = buildKnife(id);
    this.knife.scale.setScalar(knifeModelReady() ? 0.95 : 0.62);
    this.hand.add(this.knife);
    this.play('equip', 0.45);
  }

  setFov(fov: number) { this.camera.fov = Math.min(fov, 75); this.camera.updateProjectionMatrix(); }
  resize(aspect: number) { this.camera.aspect = aspect; this.camera.updateProjectionMatrix(); }

  play(a: Anim, dur: number) { this.anim = a; this.t = 0; this.dur = dur; }
  attack() { this.play('attack', 0.3); this.recoil = 1; }
  throwAnim() { this.play('throw', 0.34); }
  inspect() { if (this.anim === 'idle') this.play('inspect', 1.9); }
  setEmpty(empty: boolean) {
    this.knife.visible = !empty;
    if (!empty && this.anim === 'empty') this.play('equip', 0.3);
    if (empty) this.anim = 'empty';
  }
  onLand(force: number) { this.landKick = Math.min(1, force / 16); }
  onJump() { this.jumpKick = 1; }
  aimSway(dx: number, dy: number) {
    this.swayTarget.x = THREE.MathUtils.clamp(this.swayTarget.x - dx * 0.5, -1, 1);
    this.swayTarget.y = THREE.MathUtils.clamp(this.swayTarget.y - dy * 0.5, -1, 1);
  }

  update(dt: number, opts: { speed: number; grounded: boolean; sliding: boolean; sprinting: boolean }) {
    this.t += dt;
    const { speed, grounded, sliding, sprinting } = opts;

    // --- sway follows mouse, springs back ---
    this.swayTarget.multiplyScalar(Math.pow(0.0015, dt));
    this.sway.lerp(this.swayTarget, Math.min(1, dt * 11));

    // --- bob ---
    const moving = grounded && speed > 1.2 && !sliding;
    this.bobT += dt * (moving ? Math.min(speed, 13) * 1.05 : 0);
    const bobAmt = moving ? Math.min(speed / 11, 1.25) * 0.022 : 0;
    const bobX = Math.sin(this.bobT) * bobAmt;
    const bobY = -Math.abs(Math.cos(this.bobT)) * bobAmt * 0.9;

    this.landKick = Math.max(0, this.landKick - dt * 3.4);
    this.jumpKick = Math.max(0, this.jumpKick - dt * 4.5);
    this.recoil = Math.max(0, this.recoil - dt * 5);

    // --- animation offsets ---
    let px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0;
    const k = Math.min(1, this.t / this.dur);
    const ease = (v: number) => 1 - Math.pow(1 - v, 3);

    switch (this.anim) {
      case 'attack': {
        // windup then fast diagonal slash
        const w = k < 0.3 ? k / 0.3 : 1;
        const s = k < 0.3 ? 0 : (k - 0.3) / 0.7;
        px = -0.18 * w + 0.4 * ease(s);
        py = 0.1 * w - 0.22 * ease(s);
        pz = 0.14 * w - 0.2 * ease(s);
        rz = -0.9 * w + 2.3 * ease(s);
        rx = 0.5 * w - 1.1 * ease(s);
        ry = 0.4 * w - 0.6 * ease(s);
        if (k >= 1) this.play('idle', 1);
        break;
      }
      case 'throw': {
        const w = k < 0.35 ? k / 0.35 : 1;
        const s = k < 0.35 ? 0 : (k - 0.35) / 0.65;
        px = -0.1 * w;
        py = 0.18 * w - 0.1 * ease(s);
        pz = 0.26 * w - 0.5 * ease(s);
        rx = -0.9 * w + 1.6 * ease(s);
        rz = 0.2 * w;
        if (k >= 1) this.play('idle', 1);
        break;
      }
      case 'inspect': {
        const a = k * Math.PI * 2;
        px = Math.sin(a) * 0.08 - 0.06;
        py = Math.sin(k * Math.PI) * 0.12;
        pz = Math.sin(k * Math.PI) * 0.18;
        ry = Math.sin(a) * 0.9;
        rz = k * Math.PI * 2 * 0.9;
        rx = Math.sin(a * 0.5) * 0.4;
        if (k >= 1) this.play('idle', 1);
        break;
      }
      case 'equip': {
        const e = ease(k);
        py = -0.5 * (1 - e);
        rx = -1.0 * (1 - e);
        rz = 0.5 * (1 - e);
        if (k >= 1) this.play('idle', 1);
        break;
      }
      case 'empty': {
        py = -0.55; rx = -1.1;
        break;
      }
      default: {
        // idle breathing
        px = Math.sin(this.t * 1.3) * 0.004;
        py = Math.sin(this.t * 1.7) * 0.005;
        rz = Math.sin(this.t * 1.1) * 0.012;
      }
    }

    // sprint pose: knife held low and angled
    const sprintAmt = sprinting && grounded && speed > 8 && this.anim === 'idle' ? 1 : 0;
    const slideAmt = sliding ? 1 : 0;
    const poseX = sprintAmt * 0.06 + slideAmt * 0.05;
    const poseY = -sprintAmt * 0.06 - slideAmt * 0.1;
    const poseRZ = sprintAmt * 0.5 + slideAmt * 0.3;
    const poseRX = sprintAmt * 0.35 + slideAmt * 0.5;

    const target = new THREE.Vector3(
      BASE_POS.x + px + bobX + this.sway.x * 0.05 + poseX,
      BASE_POS.y + py + bobY + this.sway.y * 0.04 + poseY - this.landKick * 0.1 + this.jumpKick * 0.05,
      BASE_POS.z + pz - this.recoil * 0.05,
    );
    this.hand.position.lerp(target, Math.min(1, dt * 26));
    this.hand.rotation.set(
      BASE_ROT.x + rx + this.sway.y * 0.12 + poseRX + this.landKick * 0.22,
      BASE_ROT.y + ry + this.sway.x * 0.16,
      BASE_ROT.z + rz + this.sway.x * 0.1 + poseRZ,
    );
  }

  dispose() { this.stopWatching?.(); disposeGroup(this.rig); }
}
