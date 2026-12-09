export type Box = {
  /** center */ p: [number, number, number];
  /** half extents */ s: [number, number, number];
  mat?: 'concrete' | 'metal' | 'wood' | 'sand' | 'glass' | 'accent';
  rotY?: number; // visual only (collision uses AABB of the unrotated box)
};

export type SpawnPoint = { p: [number, number, number]; yaw: number; team?: 0 | 1 };

export type GameMap = {
  id: string;
  name: string;
  blurb: string;
  sky: { top: number; bottom: number; fog: number; fogNear: number; fogFar: number };
  sun: { dir: [number, number, number]; color: number; intensity: number };
  ambient: { sky: number; ground: number; intensity: number };
  bounds: { min: [number, number, number]; max: [number, number, number] };
  boxes: Box[];
  spawns: SpawnPoint[];
  props?: { kind: 'light' | 'banner' | 'pillarLamp'; p: [number, number, number]; color?: number }[];
};

const b = (
  x: number, y: number, z: number,
  sx: number, sy: number, sz: number,
  mat: Box['mat'] = 'concrete',
): Box => ({ p: [x, y, z], s: [sx / 2, sy / 2, sz / 2], mat });

/* ------------------------------------------------------------------ */
/* FOUNDRY — indoor industrial arena built around slide lanes          */
/* ------------------------------------------------------------------ */
const foundryBoxes: Box[] = [
  // floor + perimeter walls
  b(0, -0.5, 0, 72, 1, 72, 'concrete'),
  b(0, 5, -36, 72, 12, 1.5, 'concrete'),
  b(0, 5, 36, 72, 12, 1.5, 'concrete'),
  b(-36, 5, 0, 1.5, 12, 72, 'concrete'),
  b(36, 5, 0, 1.5, 12, 72, 'concrete'),

  // central raised platform with ramps (mid control)
  b(0, 1.5, 0, 16, 3, 16, 'metal'),
  b(0, 0.75, 11, 7, 1.5, 6, 'metal'),
  b(0, 0.75, -11, 7, 1.5, 6, 'metal'),
  b(11, 0.75, 0, 6, 1.5, 7, 'metal'),
  b(-11, 0.75, 0, 6, 1.5, 7, 'metal'),
  b(0, 4.5, 0, 3, 3, 3, 'accent'),

  // slide lanes: low covers you slide under
  b(-20, 3.2, 8, 12, 0.6, 3, 'metal'),
  b(20, 3.2, -8, 12, 0.6, 3, 'metal'),
  b(8, 3.2, 20, 3, 0.6, 12, 'metal'),
  b(-8, 3.2, -20, 3, 0.6, 12, 'metal'),

  // crate clusters
  b(-14, 1, -14, 4, 2, 4, 'wood'), b(-17.5, 0.75, -11, 3, 1.5, 3, 'wood'),
  b(14, 1, 14, 4, 2, 4, 'wood'), b(17.5, 0.75, 11, 3, 1.5, 3, 'wood'),
  b(14, 1.4, -16, 5, 2.8, 4, 'wood'), b(-14, 1.4, 16, 5, 2.8, 4, 'wood'),

  // catwalks around the outside (jump/slide route)
  b(-28, 4, 0, 8, 0.6, 50, 'metal'),
  b(28, 4, 0, 8, 0.6, 50, 'metal'),
  b(0, 4, -28, 48, 0.6, 8, 'metal'),
  b(0, 4, 28, 48, 0.6, 8, 'metal'),
  // catwalk access ramps
  b(-24, 2, 22, 6, 0.6, 10, 'metal'),
  b(24, 2, -22, 6, 0.6, 10, 'metal'),

  // pillars
  b(-20, 6, -20, 2, 12, 2, 'concrete'), b(20, 6, -20, 2, 12, 2, 'concrete'),
  b(-20, 6, 20, 2, 12, 2, 'concrete'), b(20, 6, 20, 2, 12, 2, 'concrete'),
];

export const FOUNDRY: GameMap = {
  id: 'foundry',
  name: 'Foundry',
  blurb: 'Open-roof industrial arena. Catwalk rotations and low slide lanes.',
  // Dusk: a deep teal sky against warm sodium lamps. The sun sits low so the
  // long shadows read, and the fog is tinted to the sky instead of grey.
  sky: { top: 0x1d3a5c, bottom: 0x3c4f63, fog: 0x2a3a4d, fogNear: 55, fogFar: 230 },
  sun: { dir: [0.55, 0.42, 0.3], color: 0xffc98a, intensity: 3.4 },
  ambient: { sky: 0x6f93c8, ground: 0x5a4a38, intensity: 1.0 },
  bounds: { min: [-36, -8, -36], max: [36, 30, 36] },
  boxes: foundryBoxes,
  spawns: [
    { p: [-28, 0.2, -28], yaw: Math.PI * 0.25, team: 0 },
    { p: [-28, 0.2, 28], yaw: -Math.PI * 0.25, team: 0 },
    { p: [28, 0.2, 28], yaw: Math.PI * 1.25, team: 1 },
    { p: [28, 0.2, -28], yaw: Math.PI * 0.75, team: 1 },
    { p: [0, 0.2, 30], yaw: Math.PI },
    { p: [0, 0.2, -30], yaw: 0 },
    { p: [30, 0.2, 0], yaw: -Math.PI / 2 },
    { p: [-30, 0.2, 0], yaw: Math.PI / 2 },
    { p: [-16, 4.8, 0], yaw: 0 },
    { p: [16, 4.8, 0], yaw: Math.PI },
  ],
  props: [
    { kind: 'light', p: [0, 9.5, 0], color: 0xffc27a },
    { kind: 'light', p: [-20, 8.5, -20], color: 0x8fc0ff },
    { kind: 'light', p: [20, 8.5, 20], color: 0x8fc0ff },
    { kind: 'light', p: [20, 8.5, -20], color: 0xffa17c },
    { kind: 'light', p: [-20, 8.5, 20], color: 0xffa17c },
    { kind: 'light', p: [0, 8.5, -26], color: 0xffd9ae },
    { kind: 'light', p: [0, 8.5, 26], color: 0xffd9ae },
    { kind: 'light', p: [-26, 8.5, 0], color: 0xffd9ae },
    { kind: 'light', p: [26, 8.5, 0], color: 0xffd9ae },
  ],
};

/* ------------------------------------------------------------------ */
/* DUNE COURT — open outdoor rooftop court, long sightlines + verticality */
/* ------------------------------------------------------------------ */
const duneBoxes: Box[] = [
  b(0, -0.5, 0, 80, 1, 80, 'sand'),
  // outer low walls (open sky)
  b(0, 1, -40, 80, 3, 1.2, 'sand'), b(0, 1, 40, 80, 3, 1.2, 'sand'),
  b(-40, 1, 0, 1.2, 3, 80, 'sand'), b(40, 1, 0, 1.2, 3, 80, 'sand'),

  // central tower, three tiers
  b(0, 2, 0, 14, 4, 14, 'sand'),
  b(0, 5, 0, 9, 2, 9, 'sand'),
  b(0, 7.5, 0, 5, 3, 5, 'accent'),
  // ramps up
  b(0, 1, 10, 6, 2, 8, 'sand'),
  b(0, 1, -10, 6, 2, 8, 'sand'),

  // courtyard buildings
  b(-22, 3, -18, 14, 6, 10, 'sand'),
  b(22, 3, 18, 14, 6, 10, 'sand'),
  b(-24, 2, 20, 10, 4, 12, 'sand'),
  b(24, 2, -20, 10, 4, 12, 'sand'),
  // awnings to slide under / jump onto
  b(-22, 6.6, -11, 14, 0.5, 4, 'wood'),
  b(22, 6.6, 11, 14, 0.5, 4, 'wood'),
  b(-24, 4.6, 13, 10, 0.5, 4, 'wood'),
  b(24, 4.6, -13, 10, 0.5, 4, 'wood'),

  // scattered cover
  b(-10, 1, 24, 4, 2, 4, 'sand'), b(10, 1, -24, 4, 2, 4, 'sand'),
  b(12, 0.75, 26, 6, 1.5, 3, 'sand'), b(-12, 0.75, -26, 6, 1.5, 3, 'sand'),
  b(30, 1.25, 0, 5, 2.5, 14, 'sand'), b(-30, 1.25, 0, 5, 2.5, 14, 'sand'),
  b(-6, 1, -32, 10, 2, 3, 'sand'), b(6, 1, 32, 10, 2, 3, 'sand'),
];

export const DUNE: GameMap = {
  id: 'dune',
  name: 'Dune Court',
  blurb: 'Open sunlit rooftops. Long jumps, rooftop rotations, big air.',
  sky: { top: 0x2f6fc0, bottom: 0xf0c796, fog: 0xe8c49a, fogNear: 80, fogFar: 300 },
  sun: { dir: [-0.5, 0.72, 0.3], color: 0xfff1d6, intensity: 3.2 },
  ambient: { sky: 0x8fbdf0, ground: 0xc79a62, intensity: 1.25 },
  bounds: { min: [-40, -8, -40], max: [40, 40, 40] },
  boxes: duneBoxes,
  spawns: [
    { p: [-32, 0.2, -32], yaw: Math.PI * 0.25, team: 0 },
    { p: [-34, 0.2, 10], yaw: Math.PI * 0.5, team: 0 },
    { p: [32, 0.2, 32], yaw: Math.PI * 1.25, team: 1 },
    { p: [34, 0.2, -10], yaw: -Math.PI * 0.5, team: 1 },
    { p: [0, 0.2, 34], yaw: Math.PI },
    { p: [0, 0.2, -34], yaw: 0 },
    { p: [-18, 6.5, -18], yaw: Math.PI * 0.25 },
    { p: [18, 6.5, 18], yaw: Math.PI * 1.25 },
    { p: [0, 9.5, 0], yaw: 0 },
  ],
  props: [],
};

/* ------------------------------------------------------------------ */
/* VAULT — tight 1v1 / duel arena                                      */
/* ------------------------------------------------------------------ */
const vaultBoxes: Box[] = [
  b(0, -0.5, 0, 40, 1, 40, 'concrete'),
  b(0, 4, -20, 40, 10, 1.2, 'concrete'),
  b(0, 4, 20, 40, 10, 1.2, 'concrete'),
  b(-20, 4, 0, 1.2, 10, 40, 'concrete'),
  b(20, 4, 0, 1.2, 10, 40, 'concrete'),
  b(0, 1, 0, 10, 2, 10, 'metal'),
  b(0, 0.5, 7, 4, 1, 4, 'metal'), b(0, 0.5, -7, 4, 1, 4, 'metal'),
  b(-12, 1.25, -12, 5, 2.5, 5, 'wood'), b(12, 1.25, 12, 5, 2.5, 5, 'wood'),
  b(12, 1.25, -12, 5, 2.5, 5, 'wood'), b(-12, 1.25, 12, 5, 2.5, 5, 'wood'),
  b(-16, 3, 0, 6, 0.5, 14, 'metal'), b(16, 3, 0, 6, 0.5, 14, 'metal'),
  b(0, 2.6, 16, 14, 0.5, 6, 'metal'), b(0, 2.6, -16, 14, 0.5, 6, 'metal'),
];

export const VAULT: GameMap = {
  id: 'vault',
  name: 'Vault',
  blurb: 'Compact duel arena. No corners to hide in.',
  // Indoors: a cold skylight wash from above, everything else from the lamps.
  sky: { top: 0x27324a, bottom: 0x161b26, fog: 0x1a2130, fogNear: 34, fogFar: 130 },
  sun: { dir: [0.2, 1, -0.4], color: 0xbcd4ff, intensity: 1.5 },
  ambient: { sky: 0x6d85ad, ground: 0x45474f, intensity: 1.1 },
  bounds: { min: [-20, -8, -20], max: [20, 24, 20] },
  boxes: vaultBoxes,
  spawns: [
    { p: [-16, 0.2, -16], yaw: Math.PI * 0.25, team: 0 },
    { p: [16, 0.2, 16], yaw: Math.PI * 1.25, team: 1 },
    { p: [-16, 0.2, 16], yaw: Math.PI * 0.75, team: 0 },
    { p: [16, 0.2, -16], yaw: -Math.PI * 0.25, team: 1 },
  ],
  props: [
    { kind: 'light', p: [0, 7, 0], color: 0x9fc4ff },
    { kind: 'light', p: [0, 6, 14], color: 0xff8a5c },
    { kind: 'light', p: [0, 6, -14], color: 0xff8a5c },
  ],
};

export const MAPS: Record<string, GameMap> = {
  foundry: FOUNDRY,
  dune: DUNE,
  vault: VAULT,
};
export const MAP_LIST = [FOUNDRY, DUNE, VAULT];
export const getMap = (id: string): GameMap => MAPS[id] ?? FOUNDRY;
