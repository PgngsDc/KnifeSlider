/** Tunables shared by client prediction and server validation. */
export const TICK_RATE = 30;              // server snapshot rate (Hz)
export const TICK_MS = 1000 / TICK_RATE;
export const INPUT_RATE = 60;             // client -> server input rate (Hz)

export const PLAYER_RADIUS = 0.42;
export const PLAYER_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.0;
export const EYE_OFFSET = 0.22;           // eye below top of capsule

export const GRAVITY = 26;
export const WALK_SPEED = 7.2;
export const SPRINT_SPEED = 11.0;
export const CROUCH_SPEED = 3.6;
export const SLIDE_BOOST = 15.5;
export const SLIDE_FRICTION = 2.6;
export const SLIDE_MIN_SPEED = 5.0;
export const SLIDE_MAX_TIME = 1.1;
export const SLIDE_COOLDOWN = 0.35;
export const GROUND_ACCEL = 85;
export const GROUND_FRICTION = 10.5;
export const AIR_ACCEL = 28;
export const AIR_CONTROL_MAX = 2.4;       // extra speed air strafing can add
export const JUMP_VELOCITY = 9.4;
export const DOUBLE_JUMP_VELOCITY = 8.6;
export const SLIDE_JUMP_VELOCITY = 10.2;
export const MAX_AIR_JUMPS = 1;
export const COYOTE_TIME = 0.12;
export const JUMP_BUFFER = 0.14;

/** Anti-cheat: hard ceiling on horizontal speed the server will accept. */
export const MAX_VALID_SPEED = SLIDE_BOOST * 1.55;
export const MAX_VALID_VSPEED = 40;

export const MAX_HEALTH = 100;
export const RESPAWN_TIME = 3.0;

export const MELEE_RANGE = 2.6;
export const MELEE_ARC = Math.cos((70 * Math.PI) / 180);
export const MELEE_DAMAGE = 55;
export const MELEE_BACKSTAB_MULT = 2.0;
export const MELEE_COOLDOWN = 0.42;

export const THROW_SPEED = 38;
export const THROW_DAMAGE = 70;
export const THROW_HEADSHOT_MULT = 1.6;
export const THROW_COOLDOWN = 0.55;
export const THROW_GRAVITY = 11;
export const KNIFE_PICKUP_RADIUS = 1.5;
export const RECALL_TIME = 1.2;           // seconds until a thrown knife auto-returns

export const MATCH_DURATION = 300;        // seconds
export const SCORE_LIMIT_FFA = 25;
export const SCORE_LIMIT_TEAM = 30;
