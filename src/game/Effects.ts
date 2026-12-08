import * as THREE from 'three';

type P = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; max: number; size: number; r: number; g: number; b: number; grav: number; drag: number };

const MAX = 1400;

/** One pooled, additively-blended point cloud for every impact/dust effect. */
export class Effects {
  private pts: THREE.Points;
  private pos: Float32Array;
  private col: Float32Array;
  private siz: Float32Array;
  private pool: P[] = [];
  private live: P[] = [];
  private decals: { mesh: THREE.Mesh; until: number }[] = [];
  private decalGeo = new THREE.PlaneGeometry(0.34, 0.34);

  constructor(private scene: THREE.Scene) {
    this.pos = new Float32Array(MAX * 3);
    this.col = new Float32Array(MAX * 3);
    this.siz = new Float32Array(MAX);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.siz, 1));
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uScale: { value: window.innerHeight * 0.5 } },
      vertexShader: `
        attribute float aSize; varying vec3 vCol; uniform float uScale;
        void main(){
          vCol = color;
          vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_PointSize = aSize * uScale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vCol;
        void main(){
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.05, length(d));
          gl_FragColor = vec4(vCol, a);
        }`,
      vertexColors: true,
    });
    this.pts = new THREE.Points(geo, mat);
    this.pts.frustumCulled = false;
    this.pts.renderOrder = 5;
    scene.add(this.pts);
    for (let i = 0; i < MAX; i++) this.pool.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 1, r: 1, g: 1, b: 1, grav: 1, drag: 0.99 });
  }

  private spawn(p: Partial<P>) {
    const o = this.pool.pop();
    if (!o) return;
    Object.assign(o, { grav: 1, drag: 0.985, size: 0.05 }, p);
    o.max = o.life;
    this.live.push(o);
  }

  burst(x: number, y: number, z: number, color: THREE.Color, count: number, speed: number, opts: { grav?: number; size?: number; life?: number } = {}) {
    for (let i = 0; i < count; i++) {
      const th = Math.random() * Math.PI * 2, ph = Math.acos(Math.random() * 2 - 1);
      const s = speed * (0.35 + Math.random() * 0.9);
      this.spawn({
        x, y, z,
        vx: Math.sin(ph) * Math.cos(th) * s,
        vy: Math.cos(ph) * s + speed * 0.3,
        vz: Math.sin(ph) * Math.sin(th) * s,
        life: (opts.life ?? 0.55) * (0.6 + Math.random() * 0.8),
        size: (opts.size ?? 0.06) * (0.6 + Math.random()),
        r: color.r, g: color.g, b: color.b,
        grav: opts.grav ?? 1,
      });
    }
  }

  sparks(x: number, y: number, z: number, nx: number, ny: number, nz: number) {
    for (let i = 0; i < 16; i++) {
      const s = 3 + Math.random() * 7;
      this.spawn({
        x, y, z,
        vx: nx * s + (Math.random() - 0.5) * 4,
        vy: ny * s + (Math.random() - 0.5) * 4 + 1.5,
        vz: nz * s + (Math.random() - 0.5) * 4,
        life: 0.22 + Math.random() * 0.3, size: 0.035,
        r: 1, g: 0.72, b: 0.3, grav: 2.2, drag: 0.93,
      });
    }
    this.burst(x, y, z, new THREE.Color(0.45, 0.42, 0.4), 8, 2.2, { grav: 0.6, size: 0.09, life: 0.5 });
  }

  blood(x: number, y: number, z: number) {
    this.burst(x, y, z, new THREE.Color(0.75, 0.07, 0.1), 22, 4.5, { grav: 2.4, size: 0.07, life: 0.6 });
    this.burst(x, y, z, new THREE.Color(0.35, 0.02, 0.04), 10, 1.8, { grav: 1.2, size: 0.14, life: 0.4 });
  }

  slideDust(x: number, y: number, z: number, vx: number, vz: number) {
    this.spawn({
      x: x + (Math.random() - 0.5) * 0.5, y: y + 0.08, z: z + (Math.random() - 0.5) * 0.5,
      vx: -vx * 0.12 + (Math.random() - 0.5), vy: 0.7 + Math.random(), vz: -vz * 0.12 + (Math.random() - 0.5),
      life: 0.6, size: 0.17, r: 0.55, g: 0.55, b: 0.6, grav: -0.15, drag: 0.93,
    });
  }

  landPuff(x: number, y: number, z: number, force: number) {
    this.burst(x, y + 0.06, z, new THREE.Color(0.5, 0.5, 0.55), Math.min(26, 6 + force * 1.6), 1.6 + force * 0.14, { grav: 0.25, size: 0.14, life: 0.5 });
  }

  decal(x: number, y: number, z: number, nx: number, ny: number, nz: number, color: number) {
    const mesh = new THREE.Mesh(this.decalGeo, new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.75, depthWrite: false,
      blending: THREE.NormalBlending, side: THREE.DoubleSide,
    }));
    mesh.position.set(x + nx * 0.02, y + ny * 0.02, z + nz * 0.02);
    mesh.lookAt(x + nx, y + ny, z + nz);
    mesh.rotateZ(Math.random() * Math.PI);
    mesh.renderOrder = 2;
    this.scene.add(mesh);
    this.decals.push({ mesh, until: performance.now() + 9000 });
    if (this.decals.length > 64) {
      const old = this.decals.shift()!;
      this.scene.remove(old.mesh);
      (old.mesh.material as THREE.Material).dispose();
    }
  }

  update(dt: number) {
    const now = performance.now();
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i];
      const left = d.until - now;
      if (left < 0) {
        this.scene.remove(d.mesh);
        (d.mesh.material as THREE.Material).dispose();
        this.decals.splice(i, 1);
      } else if (left < 1500) {
        (d.mesh.material as THREE.MeshBasicMaterial).opacity = (left / 1500) * 0.75;
      }
    }

    let n = 0;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const p = this.live[i];
      p.life -= dt;
      if (p.life <= 0) { this.live.splice(i, 1); this.pool.push(p); continue; }
      p.vy -= 9.8 * p.grav * dt;
      const dr = Math.pow(p.drag, dt * 60);
      p.vx *= dr; p.vy *= dr; p.vz *= dr;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.y < 0.02) { p.y = 0.02; p.vy *= -0.3; p.vx *= 0.7; p.vz *= 0.7; }
    }
    for (const p of this.live) {
      if (n >= MAX) break;
      const a = p.life / p.max;
      this.pos[n * 3] = p.x; this.pos[n * 3 + 1] = p.y; this.pos[n * 3 + 2] = p.z;
      this.col[n * 3] = p.r * a; this.col[n * 3 + 1] = p.g * a; this.col[n * 3 + 2] = p.b * a;
      this.siz[n] = p.size * (0.4 + a * 0.6);
      n++;
    }
    const geo = this.pts.geometry;
    geo.setDrawRange(0, n);
    (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    (geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
  }

  resize(h: number) { (this.pts.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.5; }

  dispose() {
    this.scene.remove(this.pts);
    this.pts.geometry.dispose();
    (this.pts.material as THREE.Material).dispose();
    for (const d of this.decals) { this.scene.remove(d.mesh); (d.mesh.material as THREE.Material).dispose(); }
    this.decals = [];
    this.decalGeo.dispose();
  }
}
