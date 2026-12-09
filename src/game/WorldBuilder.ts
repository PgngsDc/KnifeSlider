import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GameMap } from '../../shared/maps.js';
import { material } from './Textures.js';

export type BuiltWorld = {
  root: THREE.Group;
  /** per-frame upkeep: shadow frustum follows the camera, dust drifts */
  tick(dt: number, camPos: THREE.Vector3): void;
  dispose(): void;
};

let glowTex: THREE.CanvasTexture | null = null;
/** Radial falloff sprite, generated once and shared by every lamp. */
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function skyDome(map: GameMap) {
  const geo = new THREE.SphereGeometry(380, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color(map.sky.top) },
      bottom: { value: new THREE.Color(map.sky.bottom) },
      sunDir: { value: new THREE.Vector3(...map.sun.dir).normalize() },
      sunColor: { value: new THREE.Color(map.sun.color) },
      fogColor: { value: new THREE.Color(map.sky.fog) },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main(){
        vWorld = normalize((modelMatrix * vec4(position,1.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`,
    fragmentShader: `
      uniform vec3 top; uniform vec3 bottom; uniform vec3 sunDir; uniform vec3 sunColor;
      uniform vec3 fogColor;
      varying vec3 vWorld;
      void main(){
        vec3 w = normalize(vWorld);
        float h = clamp(w.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(bottom, top, pow(h, 0.65));
        float d = max(dot(w, normalize(sunDir)), 0.0);
        col += sunColor * pow(d, 240.0) * 2.5;      // sun disc
        col += sunColor * pow(d, 6.0) * 0.14;       // bloom around it
        // Warm haze gathering along the horizon on the sun's side, strongest
        // where the light grazes: this is what sells a low sun.
        float horizon = 1.0 - smoothstep(0.0, 0.32, abs(w.y));
        col += sunColor * pow(d, 2.0) * horizon * 0.55;
        // The dome has to meet the scene's fog, or the skyline reads as a seam.
        col = mix(col, fogColor, smoothstep(0.14, -0.04, w.y));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  return new THREE.Mesh(geo, mat);
}

export function buildWorld(scene: THREE.Scene, map: GameMap, renderer?: THREE.WebGLRenderer): BuiltWorld {
  const root = new THREE.Group();
  root.name = 'world';

  // Image-based lighting. Without an environment, metalness > 0 renders black.
  let envRT: THREE.WebGLRenderTarget | null = null;
  if (renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = map.id === 'dune' ? 1.0 : 0.7;
    pmrem.dispose();
  }

  scene.fog = new THREE.Fog(map.sky.fog, map.sky.fogNear, map.sky.fogFar);
  const sky = skyDome(map);
  sky.name = 'sky';
  sky.frustumCulled = false;
  root.add(sky);

  /* ---------- lighting ---------- */
  const hemi = new THREE.HemisphereLight(map.ambient.sky, map.ambient.ground, map.ambient.intensity);
  root.add(hemi);

  const sun = new THREE.DirectionalLight(map.sun.color, map.sun.intensity);
  const d = new THREE.Vector3(...map.sun.dir).normalize().multiplyScalar(70);
  sun.position.copy(d);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  // A tight frustum that travels with the player: the same 2048 map covers a
  // 36m box instead of the whole level, so shadows gain roughly 4x detail.
  const span = 36;
  sun.shadow.camera.left = -span; sun.shadow.camera.right = span;
  sun.shadow.camera.top = span; sun.shadow.camera.bottom = -span;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 260;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  root.add(sun);
  root.add(sun.target);

  // Cool fill from the opposite side. No shadows, no cost to speak of: it just
  // keeps unlit faces from going flat black and gives edges some shape.
  const fill = new THREE.DirectionalLight(map.ambient.sky, map.sun.intensity * 0.18);
  fill.position.set(-d.x, Math.abs(d.y) * 0.5, -d.z);
  root.add(fill);

  /* ---------- geometry, merged per material ---------- */
  const byMat = new Map<string, THREE.BufferGeometry[]>();
  for (const b of map.boxes) {
    const key = b.mat ?? 'concrete';
    const geo = new THREE.BoxGeometry(b.s[0] * 2, b.s[1] * 2, b.s[2] * 2);
    // world-scale UVs so textures tile consistently across differently sized boxes
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    const SCALE = 0.45;
    for (let i = 0; i < uv.count; i++) {
      const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      let u: number, v: number;
      if (nx > 0.5) { u = z; v = y; } else if (ny > 0.5) { u = x; v = z; } else { u = x; v = y; }
      uv.setXY(i, u * SCALE, v * SCALE);
    }
    uv.needsUpdate = true;
    geo.translate(b.p[0], b.p[1], b.p[2]);
    let arr = byMat.get(key);
    if (!arr) byMat.set(key, (arr = []));
    arr.push(geo);
  }

  const meshes: THREE.Mesh[] = [];
  for (const [key, geos] of byMat) {
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, material(key as never));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `geo-${key}`;
    root.add(mesh);
    meshes.push(mesh);
  }

  /* ---------- props: point lights, instanced detail ---------- */
  for (const p of map.props ?? []) {
    if (p.kind === 'light') {
      // Lamps are the character of the indoor maps, and at the old intensity
      // they barely reached the floor. Inverse-square falloff needs real power.
      const l = new THREE.PointLight(p.color ?? 0xffffff, 150, 42, 2);
      l.position.set(...p.p);
      root.add(l);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({ color: p.color ?? 0xffffff }),
      );
      bulb.position.set(...p.p);
      root.add(bulb);
      // soft glow card so the lamp reads as a light source, and blooms
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture(),
        color: p.color ?? 0xffffff,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }));
      glow.scale.setScalar(2.6);
      glow.position.set(...p.p);
      root.add(glow);
      const housing = new THREE.Mesh(
        new THREE.ConeGeometry(0.7, 0.6, 10, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x20242c, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide }),
      );
      housing.position.set(p.p[0], p.p[1] + 0.35, p.p[2]);
      root.add(housing);
    }
  }

  // instanced scatter detail (bolts / stones) — cheap visual density
  const detailCount = 220;
  const detailGeo = map.id === 'dune'
    ? new THREE.DodecahedronGeometry(0.18, 0)
    : new THREE.BoxGeometry(0.22, 0.08, 0.22);
  const detail = new THREE.InstancedMesh(
    detailGeo,
    new THREE.MeshStandardMaterial({ color: map.id === 'dune' ? 0xa98b63 : 0x444a55, roughness: 0.9, metalness: 0.1 }),
    detailCount,
  );
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s3 = new THREE.Vector3();
  const [bx0, , bz0] = map.bounds.min, [bx1, , bz1] = map.bounds.max;
  for (let i = 0; i < detailCount; i++) {
    const x = bx0 + Math.random() * (bx1 - bx0);
    const z = bz0 + Math.random() * (bz1 - bz0);
    q.setFromEuler(new THREE.Euler(Math.random() * 0.4, Math.random() * Math.PI * 2, Math.random() * 0.4));
    const sc = 0.6 + Math.random() * 0.9;
    s3.set(sc, sc, sc);
    m4.compose(new THREE.Vector3(x, 0.03, z), q, s3);
    detail.setMatrixAt(i, m4);
  }
  detail.instanceMatrix.needsUpdate = true;
  detail.receiveShadow = true;
  root.add(detail);

  // atmospheric dust motes
  const dustCount = 700;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = bx0 + Math.random() * (bx1 - bx0);
    dustPos[i * 3 + 1] = Math.random() * 6 + 0.3;
    dustPos[i * 3 + 2] = bz0 + Math.random() * (bz1 - bz0);
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: map.id === 'dune' ? 0xffe6c0 : 0x9fc0ff,
    size: 0.05, transparent: true, opacity: 0.3, depthWrite: false, sizeAttenuation: true,
  }));
  dust.name = 'dust';
  root.add(dust);

  scene.add(root);

  const sunOffset = new THREE.Vector3(...map.sun.dir).normalize().multiplyScalar(90);
  let dustT = 0;
  let dustSkip = 0;

  return {
    root,
    tick(dt, camPos) {
      // shadow frustum rides along with the view
      sun.position.copy(camPos).add(sunOffset);
      sun.target.position.copy(camPos);
      sun.target.updateMatrixWorld();

      // Dust drifts and slowly recycles. Stepped every third frame with the
      // accumulated time: nobody can see a mote move at 60Hz, and this is a
      // CPU buffer rewrite plus an upload every time it runs.
      dustT += dt;
      dustSkip = (dustSkip + 1) % 3;
      if (dustSkip !== 0) return;
      const step = dt * 3;
      const a = dustGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < dustCount; i++) {
        const y = a.getY(i) + Math.sin(dustT * 0.6 + i) * step * 0.12 + step * 0.05;
        a.setY(i, y > 7 ? 0.2 : y);
        a.setX(i, a.getX(i) + Math.sin(dustT * 0.3 + i * 0.7) * step * 0.08);
      }
      a.needsUpdate = true;
    },
    dispose() {
      scene.remove(root);
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh || (o as THREE.Points).isPoints) {
          m.geometry?.dispose();
          const mat = m.material as THREE.Material | THREE.Material[] | undefined;
          // shared materials from Textures.ts are cached and reused; only dispose locals
          if (Array.isArray(mat)) mat.forEach((x) => { if (!(x as any).__shared) x.dispose(); });
        }
      });
      (sky.material as THREE.Material).dispose();
      sky.geometry.dispose();
      if (envRT) { scene.environment = null; envRT.dispose(); }
    },
  };
}
