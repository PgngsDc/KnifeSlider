import type { Box, GameMap } from './maps.js';

export type Vec3 = { x: number; y: number; z: number };
/** How high a ledge the player walks straight over. */
export const STEP_HEIGHT = 0.6;

export type AABB = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

export function boxToAABB(b: Box): AABB {
  return {
    minX: b.p[0] - b.s[0], maxX: b.p[0] + b.s[0],
    minY: b.p[1] - b.s[1], maxY: b.p[1] + b.s[1],
    minZ: b.p[2] - b.s[2], maxZ: b.p[2] + b.s[2],
  };
}

/** Uniform grid broadphase so collision cost does not scale with map size. */
export class CollisionWorld {
  readonly boxes: AABB[];
  readonly mats: (Box['mat'] | undefined)[];
  private cell = 8;
  private grid = new Map<string, number[]>();

  constructor(map: GameMap) {
    this.boxes = map.boxes.map(boxToAABB);
    this.mats = map.boxes.map((b) => b.mat);
    this.boxes.forEach((a, i) => {
      const x0 = Math.floor(a.minX / this.cell), x1 = Math.floor(a.maxX / this.cell);
      const z0 = Math.floor(a.minZ / this.cell), z1 = Math.floor(a.maxZ / this.cell);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = `${x},${z}`;
        let arr = this.grid.get(k);
        if (!arr) this.grid.set(k, (arr = []));
        arr.push(i);
      }
    });
  }

  query(minX: number, minZ: number, maxX: number, maxZ: number, out: number[]): number[] {
    out.length = 0;
    const x0 = Math.floor(minX / this.cell), x1 = Math.floor(maxX / this.cell);
    const z0 = Math.floor(minZ / this.cell), z1 = Math.floor(maxZ / this.cell);
    const seen = new Set<number>();
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const arr = this.grid.get(`${x},${z}`);
      if (!arr) continue;
      for (const i of arr) if (!seen.has(i)) { seen.add(i); out.push(i); }
    }
    return out;
  }

  overlapsCapsule(pos: Vec3, radius: number, height: number): boolean {
    const scratch: number[] = [];
    const list = this.query(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius, scratch);
    for (const i of list) {
      const b = this.boxes[i];
      if (pos.x + radius > b.minX && pos.x - radius < b.maxX &&
          pos.y + height > b.minY && pos.y < b.maxY &&
          pos.z + radius > b.minZ && pos.z - radius < b.maxZ) return true;
    }
    return false;
  }

  /** Resolves one axis of horizontal motion, sliding along whatever it hits. */
  private sweepAxis(pos: Vec3, vel: Vec3, axis: 'x' | 'z', amount: number, radius: number, height: number): boolean {
    pos[axis] += amount;
    const scratch: number[] = [];
    const list = this.query(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius, scratch);
    let hit = false;
    for (const i of list) {
      const b = this.boxes[i];
      if (pos.y + height <= b.minY || pos.y >= b.maxY) continue;
      if (axis === 'x') {
        if (pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) continue;
        if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX) continue;
        if (amount > 0) pos.x = b.minX - radius; else if (amount < 0) pos.x = b.maxX + radius;
      } else {
        if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX) continue;
        if (pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) continue;
        if (amount > 0) pos.z = b.minZ - radius; else if (amount < 0) pos.z = b.maxZ + radius;
      }
      vel[axis] = 0;
      hit = true;
    }
    return hit;
  }

  /** Vertical resolve. Returns which way it was stopped. */
  private sweepY(pos: Vec3, vel: Vec3, amount: number, radius: number, height: number) {
    pos.y += amount;
    const scratch: number[] = [];
    const list = this.query(pos.x - radius, pos.z - radius, pos.x + radius, pos.z + radius, scratch);
    let onGround = false, hitCeiling = false;
    for (const i of list) {
      const b = this.boxes[i];
      if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX) continue;
      if (pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) continue;
      if (pos.y + height <= b.minY || pos.y >= b.maxY) continue;
      if (amount <= 0) { pos.y = b.maxY; vel.y = 0; onGround = true; }
      else { pos.y = b.minY - height; vel.y = 0; hitCeiling = true; }
    }
    return { onGround, hitCeiling };
  }

  /**
   * Moves a box-shaped "capsule" (origin at the feet) through the world,
   * resolving one axis at a time so the player slides along walls. Includes a
   * step offset so curbs, stairs and crate edges do not stop a sprint dead.
   */
  moveAndSlide(pos: Vec3, vel: Vec3, dt: number, radius: number, height: number) {
    let onGround = false, hitCeiling = false, hitWall = false;
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const steps = Math.max(1, Math.min(8, Math.ceil((speed * dt) / (radius * 0.8))));
    const sdt = dt / steps;

    for (let s = 0; s < steps; s++) {
      const vy = this.sweepY(pos, vel, vel.y * sdt, radius, height);
      onGround = onGround || vy.onGround;
      hitCeiling = hitCeiling || vy.hitCeiling;

      const dx = vel.x * sdt, dz = vel.z * sdt;
      const before = { x: pos.x, y: pos.y, z: pos.z };
      const beforeVel = { x: vel.x, z: vel.z };

      let blocked = this.sweepAxis(pos, vel, 'x', dx, radius, height);
      blocked = this.sweepAxis(pos, vel, 'z', dz, radius, height) || blocked;

      if (blocked) {
        hitWall = true;
        const plainDist = Math.hypot(pos.x - before.x, pos.z - before.z);
        const wanted = Math.hypot(dx, dz);
        // Try the same move STEP_HEIGHT higher, then settle back down.
        if (onGround && plainDist < wanted * 0.92) {
          const probe = { x: before.x, y: before.y + STEP_HEIGHT, z: before.z };
          if (!this.overlapsCapsule(probe, radius, height)) {
            const sv = { x: beforeVel.x, y: 0, z: beforeVel.z };
            this.sweepAxis(probe, sv, 'x', dx, radius, height);
            this.sweepAxis(probe, sv, 'z', dz, radius, height);
            const stepDist = Math.hypot(probe.x - before.x, probe.z - before.z);
            if (stepDist > plainDist + 1e-4) {
              // drop back onto the surface we stepped up to
              const down = { x: 0, y: 0, z: 0 };
              const land = this.sweepY(probe, down, -(STEP_HEIGHT + 0.02), radius, height);
              if (land.onGround) {
                pos.x = probe.x; pos.y = probe.y; pos.z = probe.z;
                vel.x = sv.x; vel.z = sv.z;
              }
            }
          }
        }
      }
    }
    return { onGround, hitCeiling, hitWall };
  }

  /** Slab raycast against world geometry. Returns distance or null. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number) {
    const scratch: number[] = [];
    const ex = ox + dx * maxDist, ez = oz + dz * maxDist;
    const list = this.query(Math.min(ox, ex) - 1, Math.min(oz, ez) - 1, Math.max(ox, ex) + 1, Math.max(oz, ez) + 1, scratch);
    let best = maxDist, hitIdx = -1;
    let nx = 0, ny = 0, nz = 0;
    for (const i of list) {
      const b = this.boxes[i];
      let t0 = 0, t1 = best;
      let axis = -1, sign = 0, ok = true;
      const o = [ox, oy, oz], d = [dx, dy, dz];
      const mn = [b.minX, b.minY, b.minZ], mx = [b.maxX, b.maxY, b.maxZ];
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-8) { if (o[a] < mn[a] || o[a] > mx[a]) { ok = false; break; } continue; }
        const inv = 1 / d[a];
        let ta = (mn[a] - o[a]) * inv, tb = (mx[a] - o[a]) * inv;
        let s = -1;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
        if (ta > t0) { t0 = ta; axis = a; sign = s; }
        if (tb < t1) t1 = tb;
        if (t0 > t1) { ok = false; break; }
      }
      if (ok && t0 >= 0 && t0 < best) {
        best = t0; hitIdx = i;
        nx = axis === 0 ? sign : 0; ny = axis === 1 ? sign : 0; nz = axis === 2 ? sign : 0;
      }
    }
    return hitIdx === -1 ? null : { dist: best, index: hitIdx, nx, ny, nz, mat: this.mats[hitIdx] };
  }
}

const worlds = new Map<string, CollisionWorld>();
export function collisionFor(map: GameMap): CollisionWorld {
  let w = worlds.get(map.id);
  if (!w) worlds.set(map.id, (w = new CollisionWorld(map)));
  return w;
}
