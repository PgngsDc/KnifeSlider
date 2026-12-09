import * as THREE from 'three';
import * as C from '../../shared/constants.js';
import { getMap } from '../../shared/maps.js';
import { collisionFor, type CollisionWorld } from '../../shared/collision.js';
import { createMoveState, stepMovement, type MoveInput, type MoveState } from '../../shared/movement.js';
import type { KillEvent, KnifeId, RoomState, Snapshot } from '../../shared/protocol.js';
import { preloadAssets } from './Assets.js';
import { Post } from './Post.js';
import { buildWorld, type BuiltWorld } from './WorldBuilder.js';
import { Effects } from './Effects.js';
import { ProjectileView, RemotePlayers } from './RemotePlayers.js';
import { ViewModel } from './ViewModel.js';
import { Input } from './Input.js';
import type { GameLink } from '../net/Link.js';
import { audio } from './Audio.js';

export type HudState = {
  hp: number; knives: number; alive: boolean; respawnIn: number;
  speed: number; fps: number; fpsCap: number; ping: number;
  sliding: boolean; sprinting: boolean; airborne: boolean;
  hitMarker: number; lethalMarker: boolean;
  damageDir: { x: number; z: number; t: number }[];
  locked: boolean;
};

export type GameOptions = {
  canvas: HTMLCanvasElement;
  net: GameLink;
  knife: KnifeId;
  sens: number;
  fov: number;
  quality: 'low' | 'medium' | 'high';
  fpsCap?: 'auto' | '30' | '60' | 'off';
  onHud: (s: HudState) => void;
  onKill: (k: KillEvent) => void;
  onRoom: (r: RoomState) => void;
  onDied: (by: string) => void;
  onLockChange: (locked: boolean) => void;
};

type Pending = { input: MoveInput; };

export class Game {
  renderer: THREE.WebGLRenderer;
  private post!: Post;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  world!: BuiltWorld;
  collision!: CollisionWorld;
  effects: Effects;
  remotes: RemotePlayers;
  projectiles: ProjectileView;
  vm: ViewModel;
  input: Input;
  net: GameLink;

  private move: MoveState;
  private pending: Pending[] = [];
  private seq = 1;
  private mapId = 'foundry';
  private selfId = '';
  private hp = C.MAX_HEALTH;
  private alive = true;
  private respawnAt = 0;
  private knives = 1;
  private running = false;
  private raf = 0;
  private last = performance.now();
  private accumulator = 0;
  private fpsSmooth = 60;
  private hudTimer = 0;
  private hitMarker = 0;
  private lethalMarker = false;
  private damageDir: { x: number; z: number; t: number }[] = [];
  private camRoll = 0;
  private camBobT = 0;
  private camKick = new THREE.Vector2();
  private baseFov: number;
  private fovCurrent: number;
  private landShake = 0;
  private slideSfxCd = 0;
  private opts: GameOptions;
  private unsub: (() => void)[] = [];
  private quality: GameOptions['quality'];
  menuOpen = false;

  constructor(opts: GameOptions) {
    this.opts = opts;
    this.net = opts.net;
    this.quality = opts.quality;
    this.fpsCapMode = opts.fpsCap ?? 'auto';
    this.baseFov = opts.fov;
    this.fovCurrent = opts.fov;

    this.renderer = new THREE.WebGLRenderer({
      canvas: opts.canvas, antialias: opts.quality !== 'low', powerPreference: 'high-performance', stencil: false,
    });
    // 2x device pixels means four times the shading work; 1.5 is the point
    // where the extra sharpness stops being worth it on a 1440p-class screen
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.quality === 'high' ? 1.5 : opts.quality === 'medium' ? 1.15 : 1));
    this.renderer.shadowMap.enabled = opts.quality !== 'low';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The shadow map is re-rendered on demand, not every frame: the sun does
    // not move, and the frustum only slides with the player.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.autoClear = false;

    this.camera = new THREE.PerspectiveCamera(opts.fov, 1, 0.05, 900);
    this.effects = new Effects(this.scene);
    this.remotes = new RemotePlayers(this.scene);
    this.remotes.setQuality(opts.quality);
    this.projectiles = new ProjectileView(this.scene);
    preloadAssets();
    this.vm = new ViewModel(opts.knife, opts.fov);
    this.post = new Post(this.renderer, this.scene, this.camera, this.vm.scene, this.vm.camera, opts.quality);

    this.input = new Input(opts.canvas);
    this.input.sensitivity = opts.sens;
    this.input.onLockChange = (l) => opts.onLockChange(l);

    this.move = createMoveState({ x: 0, y: 2, z: 0 });
    this.loadMap('foundry');
    this.bindNet();
    window.addEventListener('resize', this.onResize);
    this.onResize();
  }

  /* ---------------------------- setup ---------------------------- */

  private bindNet() {
    const n = this.net;
    this.unsub.push(
      n.on('joined', (p) => this.applyJoin(p)),
      n.on('roomState', (r) => {
        this.opts.onRoom(r);
        for (const pl of r.players) this.remotes.setMeta(pl.id, pl.bot ? `${pl.name} [BOT]` : pl.name, pl.team, pl.knife);
      }),
      n.on('snapshot', (s) => this.onSnapshot(s)),
      n.on('kill', (k) => {
        this.opts.onKill(k);
        if (k.killer === this.selfId) audio.kill();
      }),
      n.on('youDied', (p) => {
        this.alive = false;
        this.respawnAt = performance.now() + p.respawnIn * 1000;
        this.hp = 0;
        audio.death();
        this.input.exitLock();
        this.opts.onDied(p.by);
      }),
      n.on('respawn', (p) => {
        this.alive = true; this.hp = C.MAX_HEALTH; this.knives = 1;
        this.teleport(p);
        this.vm.setEmpty(false);
        this.vm.play('equip', 0.4);
        if (!this.input.locked) this.input.requestLock();
      }),
      n.on('damaged', (p) => {
        this.hp = p.hp;
        this.damageDir.push({ x: p.dirX, z: p.dirZ, t: performance.now() });
        this.camKick.x += (Math.random() - 0.5) * 0.06;
        this.camKick.y += 0.05;
        audio.hurt();
      }),
      n.on('hitConfirm', (p) => {
        this.hitMarker = performance.now();
        this.lethalMarker = p.lethal;
        audio.hitmarker();
      }),
      n.on('ammo', (p) => {
        const had = this.knives;
        this.knives = p.knives;
        this.vm.setEmpty(p.knives <= 0);
        if (p.knives > had) audio.pickup();
      }),
    );
  }

  /**
   * Applied both from the live `joined` event and replayed by the UI when the
   * Game is constructed after that event has already arrived.
   */
  applyJoin(p: { room: RoomState; you: string; mapId: string; spawn: { x: number; y: number; z: number; yaw: number } }) {
    this.selfId = p.you;
    this.opts.onRoom(p.room);
    if (p.mapId !== this.mapId) this.loadMap(p.mapId);
    this.teleport(p.spawn);
    this.alive = true;
    this.hp = C.MAX_HEALTH;
    for (const pl of p.room.players) this.remotes.setMeta(pl.id, pl.bot ? `${pl.name} [BOT]` : pl.name, pl.team, pl.knife);
  }

  private teleport(p: { x: number; y: number; z: number; yaw: number }) {
    this.move = createMoveState({ x: p.x, y: p.y, z: p.z }, p.yaw);
    this.move.pitch = 0;
    this.pending = [];
  }

  loadMap(id: string) {
    const map = getMap(id);
    this.mapId = id;
    this.world?.dispose();
    this.world = buildWorld(this.scene, map, this.renderer);
    this.vm.setMapLight(map);
    this.sky = this.world.root.getObjectByName('sky') ?? null;
    this.renderer.shadowMap.needsUpdate = true;
    this.collision = collisionFor(map);
    this.vm.setEnvironment(this.scene.environment);
  }

  setKnife(id: KnifeId) { this.vm.setKnife(id); }
  setSens(s: number) { this.input.sensitivity = s; }
  setFov(f: number) { this.baseFov = f; this.vm.setFov(f); }
  setQuality(q: GameOptions['quality']) {
    this.quality = q;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q === 'high' ? 1.5 : q === 'medium' ? 1.15 : 1));
    this.renderer.shadowMap.enabled = q !== 'low';
    this.renderer.shadowMap.needsUpdate = true;
    this.post.setQuality(q);
    this.remotes.setQuality(q);
    this.post.setSize(window.innerWidth, window.innerHeight);
  }

  private onResize = () => {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vm.resize(w / h);
    this.post?.setSize(w, h);
    this.effects.resize(h);
  };

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  requestLock() { this.input.requestLock(); }

  /* ---------------------------- netcode ---------------------------- */

  private onSnapshot(s: Snapshot) {
    const now = performance.now();
    this.remotes.ingest(now, s.players, this.selfId);
    this.projectiles.ingest(s.projectiles);

    const me = s.players.find((p) => p.id === this.selfId);
    if (me) this.hp = me.hp;

    // --- reconciliation ---
    if (s.fix && s.ack !== undefined) {
      // drop inputs the server has already applied
      while (this.pending.length && this.pending[0].input.seq <= s.ack) this.pending.shift();

      const dx = this.move.pos.x - s.fix.x;
      const dy = this.move.pos.y - s.fix.y;
      const dz = this.move.pos.z - s.fix.z;
      const err = Math.hypot(dx, dy, dz);

      if (err > 0.04) {
        // Rewind to the server's authoritative state — the FULL state, so that
        // replayed inputs advance slide/jump timers exactly once.
        const f = s.fix;
        this.move.pos.x = f.x; this.move.pos.y = f.y; this.move.pos.z = f.z;
        this.move.vel.x = f.vx; this.move.vel.y = f.vy; this.move.vel.z = f.vz;
        this.move.onGround = f.g === 1;
        this.move.sliding = f.sl === 1;
        this.move.slideT = f.slT;
        this.move.slideCd = f.slC;
        this.move.airJumps = f.aj;
        this.move.height = f.h;
        this.move.coyote = f.cy;
        this.move.buffer = f.bf;
        // yaw/pitch stay client-owned: the camera must never be yanked
        for (const p of this.pending) stepMovement(this.move, p.input, this.collision);

        if (err > 2.5) {
          this.smoothOffset.set(0, 0, 0);     // teleport/respawn — snap
        } else {
          // keep the camera where it was and ease the correction out
          this.smoothOffset.set(dx, dy, dz).clampLength(0, 1.2);
        }
      }
    }
  }

  private smoothOffset = new THREE.Vector3();
  private sky: THREE.Object3D | null = null;
  private rightScratch = new THREE.Vector3();
  private shadowTick = 0;
  private frameAvg = 1 / 60;
  /** smoothed cost of one frame's work, in ms — pacing-independent */
  private workAvg = 8;
  private fpsCapMode: 'auto' | '30' | '60' | 'off' = 'auto';
  private cap = 60;
  private capHold = 0;
  private lastRender = 0;

  setFpsCap(mode: 'auto' | '30' | '60' | 'off') {
    this.fpsCapMode = mode;
    this.cap = mode === '30' ? 30 : mode === 'off' ? 0 : 60;
    this.capHold = 0;
  }

  /**
   * Picks 60 or 30 from what the machine can actually deliver. A steady 30 is
   * far better to play on than a 45 that stutters, so the switch is sticky:
   * it needs a couple of seconds of evidence either way.
   */
  private governFps(workMs: number, dt: number) {
    this.workAvg += (workMs - this.workAvg) * 0.07;
    if (this.fpsCapMode !== 'auto') return;
    // 16.7ms is the 60Hz budget; leave headroom for the browser's own work.
    // Counted in seconds, not frames, so the reaction time is the same whether
    // the machine is managing 55fps or 8.
    if (this.cap === 60 && this.workAvg > 13.5) {
      this.capHold += dt;
      if (this.capHold > 1.5) { this.cap = 30; this.capHold = 0; }
    } else if (this.cap === 30 && this.workAvg < 9) {
      this.capHold += dt;
      if (this.capHold > 6) { this.cap = 60; this.capHold = 0; }
    } else {
      this.capHold = Math.max(0, this.capHold - dt);
    }
  }
  private stressFor = 0;
  private easeFor = 0;

  /**
   * Adaptive quality. Heavy passes are dropped when frames go long and
   * restored once there is headroom again, so a weak GPU degrades to a
   * playable picture instead of a slideshow.
   */
  private governQuality(dt: number) {
    this.frameAvg += (dt - this.frameAvg) * 0.1;
    const level = this.post.effectLevel;
    // budget is the capped frame time; judge on work done, not wall clock,
    // or a deliberate 30fps cap would look like permanent stress
    const budget = this.cap > 0 ? 1000 / this.cap : 16.7;

    if (this.workAvg > budget * 0.92) {
      this.stressFor += dt; this.easeFor = 0;
    } else if (this.workAvg < budget * 0.55) {
      this.easeFor += dt; this.stressFor = 0;
    } else {
      this.stressFor = Math.max(0, this.stressFor - dt * 0.5);
      this.easeFor = Math.max(0, this.easeFor - dt * 0.5);
    }

    if (this.stressFor > 1.5 && level > 0) {
      this.post.setEffectLevel((level - 1) as 0 | 1 | 2);
      this.stressFor = 0;
    } else if (this.easeFor > 8 && level < 2 && this.quality === 'high') {
      this.post.setEffectLevel((level + 1) as 0 | 1 | 2);
      this.easeFor = 0;
    }
  }

  /* ---------------------------- loop ---------------------------- */

  private frame = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);

    // Frame pacing. Skipping whole frames keeps the interval even, which reads
    // as smoother than a free-running rate that wobbles between 40 and 70.
    if (this.cap > 0) {
      const interval = 1000 / this.cap - 1.5;   // slack for timer jitter
      if (now - this.lastRender < interval) return;
    }
    this.lastRender = now;
    const workStart = now;

    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.1) dt = 0.1;
    this.fpsSmooth += (1 / Math.max(dt, 1e-4) - this.fpsSmooth) * 0.08;

    this.handleLook();
    this.simulate(dt);
    this.handleActions();
    this.updateCamera(dt);

    this.remotes.update(dt, now, this.camera);
    this.projectiles.update(dt);
    this.effects.update(dt);

    const spd = Math.hypot(this.move.vel.x, this.move.vel.z);
    this.vm.update(dt, {
      speed: spd, grounded: this.move.onGround, sliding: this.move.sliding,
      sprinting: this.input.held('sprint'),
    });

    // keep the sky dome centred on the camera so it never clips
    if (this.sky) this.sky.position.copy(this.camera.position);
    this.world.tick(dt, this.camera.position);

    // shadows at half the frame rate — they are soft and lag imperceptibly
    this.shadowTick ^= 1;
    this.renderer.shadowMap.needsUpdate = this.quality !== 'low' && this.shadowTick === 0;

    this.governQuality(dt);
    this.render(dt);
    this.pushHud(dt);
    this.input.endFrame();
    this.governFps(performance.now() - workStart, dt);
  };

  private handleLook() {
    if (!this.input.locked) return;
    this.move.yaw -= this.input.mouseDX;
    this.move.pitch -= this.input.mouseDY;
    this.move.pitch = Math.max(-1.54, Math.min(1.54, this.move.pitch));
    this.vm.aimSway(this.input.mouseDX, this.input.mouseDY);
  }

  private simulate(dt: number) {
    const i = this.input;
    // movement works whenever you are alive; only aiming needs pointer lock
    const canMove = this.alive && !this.menuOpen;
    const input: MoveInput = {
      seq: this.seq++,
      dt,
      mx: canMove ? (i.held('right') ? 1 : 0) - (i.held('left') ? 1 : 0) : 0,
      mz: canMove ? (i.held('forward') ? 1 : 0) - (i.held('back') ? 1 : 0) : 0,
      yaw: this.move.yaw,
      pitch: this.move.pitch,
      jump: canMove && i.held('jump'),
      sprint: canMove && i.held('sprint'),
      crouch: canMove && i.held('crouch'),
    };

    stepMovement(this.move, input, this.collision);
    this.pending.push({ input });
    if (this.pending.length > 160) this.pending.shift();
    this.net.sendInput({
      ...input,
      x: this.move.pos.x, y: this.move.pos.y, z: this.move.pos.z,
      vx: this.move.vel.x, vy: this.move.vel.y, vz: this.move.vel.z,
    });

    // local feedback from movement events
    for (const ev of this.move.events) {
      switch (ev) {
        case 'jump': audio.jump(); this.vm.onJump(); break;
        case 'slidejump': audio.jump(); this.vm.onJump(); this.camKick.y += 0.05; break;
        case 'doublejump':
          audio.doubleJump(); this.vm.onJump();
          this.effects.burst(this.move.pos.x, this.move.pos.y + 0.1, this.move.pos.z, new THREE.Color(0.6, 0.8, 1), 14, 3, { grav: 0.3, size: 0.09, life: 0.4 });
          break;
        case 'land': {
          const f = this.move.landSpeed;
          audio.land(f);
          this.vm.onLand(f);
          this.landShake = Math.min(0.5, f * 0.022);
          this.effects.landPuff(this.move.pos.x, this.move.pos.y, this.move.pos.z, f);
          break;
        }
        case 'slidestart': audio.slide(); break;
        case 'step': audio.step(); break;
      }
    }
    if (this.move.sliding && this.move.onGround) {
      this.slideSfxCd -= dt;
      this.effects.slideDust(this.move.pos.x, this.move.pos.y, this.move.pos.z, this.move.vel.x, this.move.vel.z);
      if (this.slideSfxCd <= 0) { audio.slide(); this.slideSfxCd = 0.5; }
    }
  }

  private handleActions() {
    const i = this.input;
    if (!i.locked || !this.alive) return;

    if (i.firePressed) {
      this.vm.attack();
      audio.swing();
      this.net.melee({ seq: this.seq, yaw: this.move.yaw, pitch: this.move.pitch });
      this.camKick.y += 0.018;
      // local impact spark when the swing meets geometry
      const dir = this.forward();
      const hit = this.collision.raycast(
        this.camera.position.x, this.camera.position.y, this.camera.position.z,
        dir.x, dir.y, dir.z, C.MELEE_RANGE,
      );
      if (hit) {
        const px = this.camera.position.x + dir.x * hit.dist;
        const py = this.camera.position.y + dir.y * hit.dist;
        const pz = this.camera.position.z + dir.z * hit.dist;
        setTimeout(() => {
          this.effects.sparks(px, py, pz, hit.nx, hit.ny, hit.nz);
          audio.hitWall();
        }, 90);
      }
    }

    if ((i.altPressed || i.tapped('throw')) && this.knives > 0) {
      this.vm.throwAnim();
      audio.throwSfx();
      this.net.throwKnife({ seq: this.seq, yaw: this.move.yaw, pitch: this.move.pitch });
      this.camKick.y += 0.03;
      this.knives = 0;
      this.vm.setEmpty(true);
    }

    if (i.tapped('recall')) this.net.recall();
    if (i.tapped('inspect')) this.vm.inspect();
  }

  private forward() {
    const yaw = this.move.yaw, pitch = this.move.pitch;
    return new THREE.Vector3(
      -Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch),
    );
  }

  private updateCamera(dt: number) {
    const m = this.move;
    const spd = Math.hypot(m.vel.x, m.vel.z);

    // position + smoothed reconciliation offset
    this.smoothOffset.multiplyScalar(Math.pow(0.0008, dt));
    const eyeY = m.pos.y + m.height - C.EYE_OFFSET;

    // bob
    const moving = m.onGround && spd > 1.2 && !m.sliding;
    this.camBobT += dt * (moving ? Math.min(spd, 13) * 1.1 : 0);
    const amp = moving ? Math.min(spd / 11, 1.2) * 0.035 : 0;
    const bobY = -Math.abs(Math.sin(this.camBobT)) * amp;
    const bobX = Math.sin(this.camBobT * 0.5) * amp * 0.75;

    this.landShake = Math.max(0, this.landShake - dt * 2.2);
    const shake = this.landShake;

    const right = this.rightScratch.set(Math.cos(m.yaw), 0, -Math.sin(m.yaw));
    this.camera.position.set(
      m.pos.x + this.smoothOffset.x + right.x * bobX,
      eyeY + this.smoothOffset.y + bobY - shake * 0.35 + (Math.random() - 0.5) * shake * 0.1,
      m.pos.z + this.smoothOffset.z + right.z * bobX,
    );

    // tilt: strafe lean + slide roll
    const strafe = (this.input.held('right') ? 1 : 0) - (this.input.held('left') ? 1 : 0);
    const slideRoll = m.sliding ? Math.min(1, spd / C.SLIDE_BOOST) * 0.11 : 0;
    const sideVel = m.vel.x * right.x + m.vel.z * right.z;
    const targetRoll = -strafe * 0.022 - (sideVel / C.SPRINT_SPEED) * 0.012 - slideRoll * Math.sign(sideVel || 1);
    this.camRoll += (targetRoll - this.camRoll) * Math.min(1, dt * 9);

    this.camKick.multiplyScalar(Math.pow(0.002, dt));

    this.camera.rotation.set(0, 0, 0);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = m.yaw + this.camKick.x;
    this.camera.rotation.x = m.pitch + this.camKick.y + Math.sin(this.camBobT * 2) * amp * 0.12;
    this.camera.rotation.z = this.camRoll + (m.sliding ? 0.045 : 0);

    // dynamic fov
    const speedT = Math.min(1, Math.max(0, (spd - C.WALK_SPEED) / (C.SLIDE_BOOST - C.WALK_SPEED)));
    const targetFov = this.baseFov + speedT * 11 + (m.sliding ? 5 : 0);
    this.fovCurrent += (targetFov - this.fovCurrent) * Math.min(1, dt * 6);
    if (Math.abs(this.camera.fov - this.fovCurrent) > 0.01) {
      this.camera.fov = this.fovCurrent;
      this.camera.updateProjectionMatrix();
    }
  }

  private render(dt: number) {
    // the grade pass washes the screen red as health drops
    const hurt = this.alive ? Math.max(0, 1 - this.hp / 45) : 0;
    this.post.render(dt, hurt);
  }

  private pushHud(dt: number) {
    this.hudTimer += dt;
    if (this.hudTimer < 1 / 20) return;
    this.hudTimer = 0;
    const now = performance.now();
    this.damageDir = this.damageDir.filter((d) => now - d.t < 1200);
    this.opts.onHud({
      hp: this.hp,
      knives: this.knives,
      alive: this.alive,
      respawnIn: this.alive ? 0 : Math.max(0, (this.respawnAt - now) / 1000),
      speed: Math.hypot(this.move.vel.x, this.move.vel.z),
      fps: this.fpsSmooth,
      fpsCap: this.cap,
      ping: this.net.ping,
      sliding: this.move.sliding,
      sprinting: this.input.held('sprint'),
      airborne: !this.move.onGround,
      hitMarker: now - this.hitMarker < 180 ? 1 - (now - this.hitMarker) / 180 : 0,
      lethalMarker: this.lethalMarker,
      damageDir: this.damageDir.slice(),
      locked: this.input.locked,
    });
  }

  dispose() {
    this.stop();
    this.unsub.forEach((u) => u());
    window.removeEventListener('resize', this.onResize);
    this.input.dispose();
    this.effects.dispose();
    this.remotes.dispose();
    this.projectiles.dispose();
    this.vm.dispose();
    this.world?.dispose();
    this.post.dispose();
    this.renderer.dispose();
  }
}
