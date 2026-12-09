import * as THREE from 'three';
import { knifeById, type KnifeId } from '../../shared/protocol.js';
import { cloneKnifeModel } from './Assets.js';

/** Per-skin material variants of the real knife, built once and shared. */
const skinMats = new Map<string, THREE.Material>();

function skinned(mat: THREE.Material, id: KnifeId, glowIntensity: number) {
  const key = `${id}:${mat.uuid}`;
  let m = skinMats.get(key);
  if (!m) {
    const def = knifeById(id);
    const c = (mat as THREE.MeshStandardMaterial).clone();
    const blade = c.metalness >= 0.9 || /blade|sharp/i.test(mat.name);
    c.color.setHex(blade ? def.blade : def.handle);
    if (def.glow) { c.emissive.setHex(def.glow); c.emissiveIntensity = glowIntensity; }
    skinMats.set(key, (m = c));
  }
  return m;
}

/** Builds a knife mesh procedurally from its definition — no external assets. */
export function buildKnife(id: KnifeId, opts: { glowIntensity?: number } = {}) {
  const def = knifeById(id);

  // The real model when it has loaded; the procedural one until then.
  const real = cloneKnifeModel();
  if (real) {
    real.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.material = Array.isArray(m.material)
        ? m.material.map((x) => skinned(x, id, opts.glowIntensity ?? 0.5))
        : skinned(m.material, id, opts.glowIntensity ?? 0.5);
    });
    return real;
  }

  const g = new THREE.Group();

  const bladeMat = new THREE.MeshStandardMaterial({
    color: def.blade, metalness: 0.95, roughness: 0.16,
    emissive: def.glow ?? 0x000000, emissiveIntensity: def.glow ? (opts.glowIntensity ?? 0.5) : 0,
  });
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.04 });
  const handleMat = new THREE.MeshStandardMaterial({ color: def.handle, metalness: 0.25, roughness: 0.72 });
  const guardMat = new THREE.MeshStandardMaterial({ color: 0x3b4150, metalness: 0.9, roughness: 0.3 });

  // --- blade: tapered profile built from a lathe-ish extrusion ---
  const shape = new THREE.Shape();
  const L = def.length, W = def.width;
  shape.moveTo(0, 0);
  shape.lineTo(W, L * 0.18);
  shape.lineTo(W * 0.92, L * 0.72);
  shape.quadraticCurveTo(W * 0.6, L * 0.98, 0, L);
  shape.lineTo(-W * 0.55, L * 0.8);
  shape.lineTo(-W * 0.62, L * 0.15);
  shape.closePath();

  const bladeGeo = new THREE.ExtrudeGeometry(shape, {
    depth: W * 0.42, bevelEnabled: true, bevelThickness: W * 0.2,
    bevelSize: W * 0.16, bevelSegments: 2, curveSegments: 6,
  });
  bladeGeo.translate(0, 0, -W * 0.21);
  const blade = new THREE.Mesh(bladeGeo, bladeMat);
  if (def.curve > 0) {
    // bend the blade for curved knives
    const pos = bladeGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = Math.max(0, y / L);
      pos.setX(i, pos.getX(i) + Math.sin(t * Math.PI * 0.5) * def.curve * L * 0.6);
      pos.setY(i, y - t * t * def.curve * L * 0.22);
    }
    pos.needsUpdate = true;
    bladeGeo.computeVertexNormals();
  }
  g.add(blade);

  // bright cutting edge
  const edge = new THREE.Mesh(new THREE.BoxGeometry(W * 0.1, L * 0.82, W * 0.1), edgeMat);
  edge.position.set(W * 0.92 + def.curve * L * 0.3, L * 0.45, 0);
  edge.rotation.z = -def.curve * 0.35;
  g.add(edge);

  // --- guard ---
  const guard = new THREE.Mesh(new THREE.BoxGeometry(W * 3.6, W * 0.9, W * 1.5), guardMat);
  guard.position.y = -W * 0.3;
  g.add(guard);

  // --- handle ---
  const hLen = L * 0.62;
  const handle = new THREE.Mesh(
    new THREE.CylinderGeometry(W * 0.95, W * 1.15, hLen, 10),
    handleMat,
  );
  handle.position.y = -hLen / 2 - W * 0.6;
  g.add(handle);

  // grip rings
  for (let i = 0; i < 4; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(W * 1.08, W * 0.14, 5, 10), guardMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -W * 1.4 - i * hLen * 0.22;
    g.add(ring);
  }

  // pommel / ring for karambit
  if (id === 'karambit') {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(W * 2.0, W * 0.4, 6, 14), handleMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -hLen - W * 1.4;
    g.add(ring);
  } else {
    const pommel = new THREE.Mesh(new THREE.SphereGeometry(W * 1.25, 10, 8), guardMat);
    pommel.position.y = -hLen - W * 0.8;
    g.add(pommel);
  }

  if (def.glow) {
    const light = new THREE.PointLight(def.glow, 0.8, 2.2, 2);
    light.position.y = L * 0.5;
    g.add(light);
  }

  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  g.userData.def = def;
  return g;
}

export function disposeGroup(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
    }
  });
}
