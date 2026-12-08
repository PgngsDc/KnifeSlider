import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GameMap } from '../../shared/maps.js';
import { material } from './Textures.js';

export type BuiltWorld = {
  root: THREE.Group;
  dispose(): void;
};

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
    },
    vertexShader: `
      varying vec3 vWorld;
      void main(){
        vWorld = normalize((modelMatrix * vec4(position,1.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`,
    fragmentShader: `
      uniform vec3 top; uniform vec3 bottom; uniform vec3 sunDir; uniform vec3 sunColor;
      varying vec3 vWorld;
      void main(){
        float h = clamp(vWorld.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(bottom, top, pow(h, 0.65));
        float d = max(dot(normalize(vWorld), normalize(sunDir)), 0.0);
        col += sunColor * pow(d, 240.0) * 2.5;      // sun disc
        col += sunColor * pow(d, 6.0) * 0.14;       // bloom around it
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
    scene.environmentIntensity = map.id === 'dune' ? 0.9 : 0.62;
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
  const span = Math.max(map.bounds.max[0] - map.bounds.min[0], 40) * 0.62;
  sun.shadow.camera.left = -span; sun.shadow.camera.right = span;
  sun.shadow.camera.top = span; sun.shadow.camera.bottom = -span;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 220;
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.035;
  root.add(sun);
  root.add(sun.target);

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
      const l = new THREE.PointLight(p.color ?? 0xffffff, 42, 48, 2);
      l.position.set(...p.p);
      root.add(l);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({ color: p.color ?? 0xffffff }),
      );
      bulb.position.set(...p.p);
      root.add(bulb);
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

  return {
    root,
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
