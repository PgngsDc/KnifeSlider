/**
 * External art assets: the rigged knife (FBX + PBR maps) and the rigged
 * soldier characters (GLB).
 *
 * Everything here loads in the background. The game is fully playable on its
 * procedural placeholder meshes from the first frame, and swaps to the real
 * models the moment they arrive — a slow connection costs fidelity, never a
 * match.
 */
import * as THREE from 'three';
import { PLAYER_HEIGHT } from '../../shared/constants.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const BASE = import.meta.env.BASE_URL || '/';
const url = (p: string) => `${BASE}models/${p}`.replace(/\/{2,}/g, '/');

export type SoldierRigBones = {
  root: THREE.Object3D;
  pelvis: THREE.Object3D | null;
  head: THREE.Object3D | null;
  armL: THREE.Object3D | null;
  armR: THREE.Object3D | null;
  legL: THREE.Object3D | null;
  legR: THREE.Object3D | null;
  shinL: THREE.Object3D | null;
  shinR: THREE.Object3D | null;
  lowerArmL: THREE.Object3D | null;
  lowerArmR: THREE.Object3D | null;
  chest: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  handR: THREE.Object3D | null;
};

let knifeTemplate: THREE.Group | null = null;
let soldierTemplates: THREE.Object3D[] = [];
const listeners = new Set<() => void>();
let started = false;

/** Called whenever a new asset finishes, so live objects can upgrade in place. */
export function onAssetsReady(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
const fire = () => { for (const cb of [...listeners]) cb(); };

function texture(file: string, srgb: boolean) {
  const t = new THREE.TextureLoader().load(url(`knife/${file}`));
  t.flipY = false;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

async function loadKnife() {
  const fbx = await new FBXLoader().loadAsync(url('knife/knife.fbx'));

  const blade = new THREE.MeshStandardMaterial({
    map: texture('blade_basecolor.png', true),
    normalMap: texture('blade_normal.png', false),
    roughnessMap: texture('blade_roughness.png', false),
    metalnessMap: texture('blade_metallic.png', false),
    metalness: 1, roughness: 1,
  });
  const handle = new THREE.MeshStandardMaterial({
    map: texture('handle_basecolor.png', true),
    normalMap: texture('handle_normal.png', false),
    roughnessMap: texture('handle_roughness.png', false),
    metalnessMap: texture('handle_metallic.png', false),
    metalness: 1, roughness: 1,
  });

  // The knife ships rigged. Nothing animates it, and a SkinnedMesh survives
  // neither a plain clone() nor being parented to a hand bone, so bake it down
  // to a static mesh in its bind pose.
  const skinned: THREE.SkinnedMesh[] = [];
  fbx.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh); });
  for (const sm of skinned) {
    const solid = new THREE.Mesh(sm.geometry, sm.material);
    solid.name = sm.name;
    solid.position.copy(sm.position);
    solid.quaternion.copy(sm.quaternion);
    solid.scale.copy(sm.scale);
    sm.parent?.add(solid);
    sm.removeFromParent();
  }
  // bones left behind would drag an empty skeleton around with every clone
  const bones: THREE.Object3D[] = [];
  fbx.traverse((o) => { if ((o as THREE.Bone).isBone) bones.push(o); });
  for (const b of bones) if (b.parent && !(b.parent as THREE.Bone).isBone) b.removeFromParent();

  fbx.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const names = (Array.isArray(m.material) ? m.material : [m.material]).map((x) => x?.name ?? '');
    m.material = Array.isArray(m.material)
      ? names.map((n) => (/sharp|blade|лезв/i.test(n) ? blade : handle))
      : (/sharp|blade|лезв/i.test(names[0]) ? blade : handle);
    m.castShadow = true;
  });

  // Normalise: blade up the +Y axis, guard at the origin, ~0.34m overall —
  // the same convention the procedural knife uses, so nothing else moves.
  const g = new THREE.Group();
  g.add(fbx);
  const box = new THREE.Box3().setFromObject(fbx);
  const size = new THREE.Vector3(); box.getSize(size);
  const s = 0.34 / Math.max(size.y, 0.001);
  fbx.scale.setScalar(s);
  fbx.position.set(0, -box.min.y * s - 0.12, 0);
  fbx.updateMatrixWorld(true);

  knifeTemplate = g;
  fire();
}

/**
 * The exported rig has every DEF- bone as a flat sibling under the root: there
 * is no chain, so rotating a shoulder leaves the forearm hanging in mid-air
 * and the mesh tears. Rebuild the hierarchy before anything animates it.
 *
 * `attach` preserves each bone's world transform, so the bind pose — and the
 * skeleton's bind inverses, which are world-space — come through untouched.
 */
function buildBoneHierarchy(root: THREE.Object3D) {
  const bones = new Map<string, THREE.Object3D>();
  root.traverse((o) => { if ((o as THREE.Bone).isBone) bones.set(o.name, o); });
  const find = (re: RegExp) => [...bones.values()].find((b) => re.test(b.name)) ?? null;
  const all = (re: RegExp) => [...bones.values()].filter((b) => re.test(b.name));

  const pelvis = find(/^DEF-pelvis/i);
  if (!pelvis) return;

  // parent -> children, ordered from the hips outwards so each `attach` sees a
  // parent that is already in its final place
  const links: [THREE.Object3D | null, THREE.Object3D[]][] = [];
  const spine = find(/^DEF-spine/i);
  const chest = find(/^DEF-Chest/i);
  const neck = find(/^DEF-neck/i);
  const head = find(/^DEF-head/i);
  links.push([pelvis, spine ? [spine] : []]);
  links.push([spine ?? pelvis, chest ? [chest] : []]);
  links.push([chest ?? pelvis, neck ? [neck] : []]);
  links.push([neck ?? chest, head ? [head] : []]);

  for (const side of ['L', 'R'] as const) {
    const shoulder = find(new RegExp(`^DEF-shoulder${side}`, 'i'));
    const arm = find(new RegExp(`^DEF-arm${side}`, 'i'));
    const lower = find(new RegExp(`^DEF-lowerarm${side}`, 'i'));
    const hand = find(new RegExp(`^DEF-hand${side}`, 'i'));
    const fingers = all(new RegExp(`^DEF-finger\\d+${side}`, 'i'));
    const leg = find(new RegExp(`^DEF-leg${side}`, 'i'));
    const shin = find(new RegExp(`^DEF-shin-?${side}`, 'i'));
    const foot = find(new RegExp(`^DEF-foot${side}`, 'i'));
    const toes = find(new RegExp(`^DEF-toes${side}`, 'i'));
    links.push([chest ?? pelvis, shoulder ? [shoulder] : []]);
    links.push([shoulder ?? chest, arm ? [arm] : []]);
    links.push([arm, lower ? [lower] : []]);
    links.push([lower ?? arm, hand ? [hand] : []]);
    links.push([hand, fingers]);
    links.push([pelvis, leg ? [leg] : []]);
    links.push([leg, shin ? [shin] : []]);
    links.push([shin ?? leg, foot ? [foot] : []]);
    links.push([foot ?? shin, toes ? [toes] : []]);
  }

  root.updateMatrixWorld(true);
  for (const [parent, children] of links) {
    if (!parent) continue;
    for (const c of children) {
      if (!c || c === parent || parent === c.parent) continue;
      parent.attach(c);           // keeps the world transform, rewrites the local
    }
  }
  root.updateMatrixWorld(true);
}

async function loadSoldiers() {
  const gltf = await new GLTFLoader().loadAsync(url('soldiers.glb'));
  // The file holds two characters side by side under one parent. Each has its
  // own skeleton, so group the skinned meshes by skeleton and take the node
  // they hang from — otherwise every clone drags both soldiers along.
  const bySkeleton = new Map<THREE.Skeleton, THREE.Object3D>();
  gltf.scene.traverse((o) => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh || !sm.skeleton || !sm.parent) return;
    if (!bySkeleton.has(sm.skeleton)) bySkeleton.set(sm.skeleton, sm.parent);
  });
  const chars = bySkeleton.size ? [...bySkeleton.values()] : [gltf.scene];

  // The characters ship holding rifles. This is a knife game, so drop them:
  // a weapon mesh is skinned only to its own prop bones (barett-*, scar-*),
  // never to the character's DEF- skeleton.
  for (const c of chars) {
    const guns: THREE.Object3D[] = [];
    c.traverse((o) => {
      const sm = o as THREE.SkinnedMesh;
      if (!sm.isSkinnedMesh) return;
      const idx = sm.geometry.attributes.skinIndex;
      const w = sm.geometry.attributes.skinWeight;
      let character = false;
      for (let i = 0; i < idx.count && !character; i += 7) {
        for (let k = 0; k < 4; k++) {
          if (w.getComponent(i, k) <= 0.2) continue;
          if (/^DEF-/i.test(sm.skeleton.bones[idx.getComponent(i, k)]?.name ?? '')) { character = true; break; }
        }
      }
      if (!character) guns.push(sm);
    });
    for (const g of guns) {
      (g as THREE.Mesh).geometry?.dispose();
      g.removeFromParent();
    }
  }

  // The file is Z-up and holds both characters side by side. Bake each one's
  // world transform, then normalise it: feet on y=0, centred on the origin,
  // scaled to the player's collision height so the model matches the hitbox.
  gltf.scene.updateMatrixWorld(true);
  soldierTemplates = chars.map((c) => {
    c.updateMatrixWorld(true);
    const world = c.matrixWorld.clone();
    c.removeFromParent();
    world.decompose(c.position, c.quaternion, c.scale);
    c.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(c);
    const size = new THREE.Vector3(); box.getSize(size);
    const k = PLAYER_HEIGHT / Math.max(size.y, 0.001);
    const mid = new THREE.Vector3(); box.getCenter(mid);

    buildBoneHierarchy(c);

    const wrap = new THREE.Group();
    c.scale.multiplyScalar(k);
    c.position.multiplyScalar(k);
    c.position.x -= mid.x * k;
    c.position.z -= mid.z * k;
    c.position.y -= box.min.y * k;
    wrap.add(c);
    wrap.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.castShadow = true; m.receiveShadow = false; }
    });
    return wrap;
  });
  fire();
}

/** Kick both loads off once; failures are logged and the game keeps its placeholders. */
export function preloadAssets() {
  if (started) return;
  started = true;
  loadKnife().catch((e) => console.warn('knife model failed to load', e));
  loadSoldiers().catch((e) => console.warn('soldier models failed to load', e));
}

export const knifeModelReady = () => knifeTemplate !== null;
export const soldierModelsReady = () => soldierTemplates.length > 0;

/** A fresh copy of the real knife, or null if it has not loaded yet. */
export function cloneKnifeModel(): THREE.Group | null {
  if (!knifeTemplate) return null;
  const c = knifeTemplate.clone(true);
  // clone() shares materials, which is what we want — one set of maps for all
  c.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = true; });
  return c;
}

/** A skinned copy of one of the soldiers, with the bones the animator drives. */
export function cloneSoldier(variant: number): SoldierRigBones | null {
  if (!soldierTemplates.length) return null;
  const src = soldierTemplates[variant % soldierTemplates.length];
  const root = cloneSkinned(src) as THREE.Object3D;
  root.position.set(0, 0, 0);
  root.rotation.set(0, 0, 0);

  const find = (re: RegExp) => {
    let hit: THREE.Object3D | null = null;
    root.traverse((o) => { if (!hit && (o as THREE.Bone).isBone && re.test(o.name)) hit = o; });
    return hit;
  };

  return {
    root,
    pelvis: find(/^DEF-pelvis/i),
    head: find(/^DEF-head/i),
    armL: find(/^DEF-armL/i),
    armR: find(/^DEF-armR/i),
    legL: find(/^DEF-legL/i),
    legR: find(/^DEF-legR/i),
    shinL: find(/^DEF-shin-?L/i),
    shinR: find(/^DEF-shin-?R/i),
    lowerArmL: find(/^DEF-lowerarmL/i),
    lowerArmR: find(/^DEF-lowerarmR/i),
    chest: find(/^DEF-Chest/i),
    spine: find(/^DEF-spine/i),
    handR: find(/^DEF-handR/i),
  };
}
