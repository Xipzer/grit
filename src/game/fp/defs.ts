/**
 * First-person viewmodel data: one entry per held item. Everything the
 * controller (Character) needs to frame, animate and choreograph a weapon
 * lives here, so tuning is data, not code.
 *
 * Spaces: camera space is metres, +x right, +y up, -z forward (eye at 0).
 * Gun/tool local space comes from the GLB (tools/build-fp-guns.py): origin on
 * the right-hand grip, business end along -z, +y up (tools: +y = the edge /
 * spike / striking face).
 */

export type V3 = [number, number, number];
export type GunClass = 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper';

export interface GunDef {
  /** GLB under assets/models/fp/ */
  model: string;
  cls: GunClass;
  /** Hip pose of the grip origin: camera-space position + Euler XYZ (pitch, yaw, roll). */
  hip: { pos: V3; rot: V3 };
  /** ADS: distance from the eye to the rear sight / optic (m). The AK's
   *  rear sight sits ~19 cm ahead of the grip, so its relief is longer to
   *  keep the grip (and the right hand) ~22 cm from the eye like the AR. */
  relief: number;
  /** Support hand: on the `grip_l` socket, on the pump part, or cupping the firing hand. */
  lh: 'grip_l' | 'pump' | 'cup';
  /** Reload choreography family. */
  reload: 'mag' | 'pistol' | 'shells' | 'bolt';
  /** Per-shot mechanical cycle. */
  cycle: 'slide' | 'bolt-open' | 'pump' | 'bolt' | 'none';
  /** Charging handle / bolt / slide grab point for the empty reload (gun-local). */
  charge: V3;
  /** Procedural magazine for guns whose mag is not a separate part (gun-local centre + size). */
  procMag?: { pos: V3; size: V3 };
  /** Viewmodel kick impulses per shot: back (m/s), up (rad/s), roll (rad/s, random sign), side (m/s, random). */
  kick: { back: number; up: number; roll: number; side: number };
  /** Kick spring stiffness / damping (lower = heavier, slower settle). */
  spring: { k: number; c: number };
  /** Aim punch impulse (rad/s, pitch up): a spring Game folds into the real
   *  aim, so it kicks the crosshair and bullets together and settles back. */
  punch: number;
  /** Seconds to bring the gun up out of a sprint (sprint-to-fire). */
  sprintOut: number;
  /** Muzzle flash size (m). */
  flash: number;
  /** Aim recoil pattern: vertical climb per shot (rad), horizontal wander
   *  amplitude (rad), pattern phase seed, fraction of the climb that
   *  recovers after the trigger is released. `recover` < 1 is INTENTIONAL
   *  (Rust-style): a spray leaves part of its climb in the aim, so the player
   *  has to pull down; heavier, slower guns recover more (sniper 0.85,
   *  shotgun 0.8, pistols 0.75) than spray weapons (rifles 0.45-0.5). */
  pattern: { v: number; h: number; seed: number; recover: number };
}

export const GUN_DEFS: Record<string, GunDef> = {
  pistol: {
    model: 'pistol', cls: 'pistol',
    hip: { pos: [0.12, -0.09, -0.38], rot: [0.03, 0.06, 0.02] },
    relief: 0.34, lh: 'cup', reload: 'pistol', cycle: 'slide',
    charge: [0, 0.07, 0.01],
    procMag: { pos: [0.0, -0.01, 0.006], size: [0.02, 0.08, 0.028] },
    kick: { back: 0.55, up: 8.5, roll: 1.8, side: 0.05 }, spring: { k: 170, c: 15 },
    punch: 0.25, sprintOut: 0.12, flash: 0.13, pattern: { v: 0.012, h: 0.004, seed: 0.4, recover: 0.75 },
  },
  luger: {
    model: 'luger', cls: 'pistol',
    hip: { pos: [0.12, -0.095, -0.38], rot: [0.03, 0.06, 0.02] },
    relief: 0.34, lh: 'cup', reload: 'pistol', cycle: 'slide',
    charge: [0, 0.075, 0.012],
    procMag: { pos: [0.0, -0.015, 0.004], size: [0.02, 0.085, 0.03] },
    kick: { back: 0.5, up: 7.5, roll: 1.5, side: 0.05 }, spring: { k: 175, c: 15 },
    punch: 0.22, sprintOut: 0.12, flash: 0.13, pattern: { v: 0.01, h: 0.0035, seed: 1.1, recover: 0.75 },
  },
  uzi: {
    model: 'uzi', cls: 'smg',
    hip: { pos: [0.13, -0.105, -0.36], rot: [0.02, 0.06, 0.03] },
    relief: 0.3, lh: 'grip_l', reload: 'mag', cycle: 'none',
    charge: [-0.03, 0.07, -0.06],
    kick: { back: 0.35, up: 1.8, roll: 1.4, side: 0.08 }, spring: { k: 280, c: 22 },
    punch: 0.1, sprintOut: 0.15, flash: 0.15, pattern: { v: 0.0042, h: 0.0032, seed: 2.0, recover: 0.55 },
  },
  suomi: {
    model: 'suomi', cls: 'smg',
    hip: { pos: [0.14, -0.16, -0.4], rot: [0.02, 0.055, 0.035] },
    relief: 0.26, lh: 'grip_l', reload: 'mag', cycle: 'none',
    charge: [-0.03, 0.08, -0.06],
    kick: { back: 0.4, up: 1.9, roll: 1.2, side: 0.07 }, spring: { k: 270, c: 22 },
    punch: 0.1, sprintOut: 0.16, flash: 0.16, pattern: { v: 0.0036, h: 0.0028, seed: 2.7, recover: 0.55 },
  },
  rifle: {
    model: 'rifle', cls: 'rifle',
    hip: { pos: [0.13, -0.14, -0.33], rot: [0.02, 0.05, 0.04] },
    relief: 0.26, lh: 'grip_l', reload: 'mag', cycle: 'none',
    charge: [-0.028, 0.06, -0.12],
    kick: { back: 0.75, up: 3.2, roll: 1.4, side: 0.08 }, spring: { k: 210, c: 19 },
    punch: 0.15, sprintOut: 0.2, flash: 0.2, pattern: { v: 0.0062, h: 0.003, seed: 0.0, recover: 0.5 },
  },
  m16: {
    model: 'm16', cls: 'rifle',
    hip: { pos: [0.13, -0.153, -0.33], rot: [0.02, 0.05, 0.04] },
    relief: 0.26, lh: 'grip_l', reload: 'mag', cycle: 'none',
    charge: [-0.028, 0.07, -0.16],
    kick: { back: 0.6, up: 2.5, roll: 1.2, side: 0.07 }, spring: { k: 215, c: 19 },
    punch: 0.13, sprintOut: 0.2, flash: 0.2, pattern: { v: 0.0056, h: 0.0026, seed: 0.9, recover: 0.5 },
  },
  ak47: {
    model: 'ak47', cls: 'rifle',
    hip: { pos: [0.13, -0.137, -0.33], rot: [0.02, 0.05, 0.04] },
    relief: 0.42, lh: 'grip_l', reload: 'mag', cycle: 'none',
    charge: [0.035, 0.08, -0.13],
    kick: { back: 0.8, up: 3.4, roll: 1.8, side: 0.1 }, spring: { k: 195, c: 18 },
    punch: 0.18, sprintOut: 0.21, flash: 0.22, pattern: { v: 0.0078, h: 0.0045, seed: 1.7, recover: 0.45 },
  },
  shotgun: {
    model: 'shotgun', cls: 'shotgun',
    hip: { pos: [0.13, -0.122, -0.31], rot: [0.02, 0.05, 0.03] },
    relief: 0.24, lh: 'pump', reload: 'shells', cycle: 'pump',
    charge: [0, 0.03, -0.1],
    kick: { back: 0.8, up: 7, roll: 2.2, side: 0.1 }, spring: { k: 130, c: 13 },
    punch: 0.55, sprintOut: 0.22, flash: 0.28, pattern: { v: 0.03, h: 0.006, seed: 0.2, recover: 0.8 },
  },
  sniper: {
    model: 'sniper', cls: 'sniper',
    hip: { pos: [0.13, -0.11, -0.31], rot: [0.02, 0.05, 0.03] },
    relief: 0.16, lh: 'grip_l', reload: 'bolt', cycle: 'bolt',
    charge: [0, 0.06, -0.035],
    kick: { back: 0.85, up: 6.5, roll: 1.6, side: 0.06 }, spring: { k: 120, c: 12 },
    punch: 0.6, sprintOut: 0.3, flash: 0.26, pattern: { v: 0.036, h: 0.004, seed: 0.6, recover: 0.85 },
  },
};

/** Tool / melee keyframe: [t, pos(3), handle dir(3), edge dir(3)] in camera space. */
export type ToolKey = [number, number, number, number, number, number, number, number, number, number];

export interface ToolDef {
  model: string;
  /** Right-hand rest pose (camera space): grip position, handle dir (toward the head), edge dir. */
  rest: ToolKey;
  /** Attack / harvest swing keys (t 0..1) and the index of the contact key. */
  swing: { keys: ToolKey[]; contact: number };
  /** Left hand on `grip_l` (two-handed) or out of frame. */
  twoHanded: boolean;
  /** Tint applied to the `head` part (stone tools reuse the metal model). */
  headTint?: number;
  /** Right-hand finger preset. */
  fingers?: string;
}

const K = (t: number, p: V3, d: V3, e: V3): ToolKey => [t, ...p, ...d, ...e];

// One-handed overhead chop: head winds back over the shoulder, cuts down-left
// through the crosshair with the edge leading, recovers low-left.
const CHOP = (s = 1): ToolDef['swing'] => ({
  contact: 2,
  keys: [
    K(0, [0.16, -0.14, -0.36], [-0.15, 0.85, -0.5], [-0.1, 0.35, -1]),
    K(0.3, [0.22, -0.08, -0.2], [0.2, 0.85, 0.45 * s], [0.1, 0.45, -1]),
    K(0.45, [0.1, -0.15, -0.44], [-0.75, 0.5, -0.42], [0.1, -0.15, -1]),
    K(0.7, [0.03, -0.27, -0.38], [-0.8, -0.1, -0.55], [0, -0.7, -0.7]),
    K(1, [0.16, -0.14, -0.36], [-0.15, 0.85, -0.5], [-0.1, 0.35, -1]),
  ],
});

// Pick: overhead in the sagittal plane, the spike leads straight down-forward.
const PICK: ToolDef['swing'] = {
  contact: 2,
  keys: [
    K(0, [0.16, -0.16, -0.36], [-0.12, 0.9, -0.4], [0, 0.4, -1]),
    K(0.3, [0.2, -0.1, -0.18], [0.05, 0.8, 0.6], [0, 0.6, -0.8]),
    K(0.48, [0.12, -0.28, -0.44], [-0.12, 0.62, -0.78], [0, -0.8, -0.6]),
    K(0.72, [0.12, -0.42, -0.34], [-0.15, 0.1, -1], [0, -1, 0]),
    K(1, [0.16, -0.16, -0.36], [-0.12, 0.9, -0.4], [0, 0.4, -1]),
  ],
};

// Two-handed heavy smash (sledge, battleaxe): big windup, slow return.
const SMASH: ToolDef['swing'] = {
  contact: 2,
  keys: [
    K(0, [0.15, -0.26, -0.34], [-0.12, 0.9, -0.42], [0, 0.4, -1]),
    K(0.32, [0.2, -0.12, -0.12], [0.25, 0.75, 0.6], [0, 0.7, -0.6]),
    K(0.52, [0.05, -0.24, -0.4], [-0.3, 0.45, -0.85], [0, -0.85, -0.45]),
    K(0.78, [0.02, -0.42, -0.32], [-0.35, -0.1, -0.95], [0, -1, 0.1]),
    K(1, [0.15, -0.26, -0.34], [-0.12, 0.9, -0.42], [0, 0.4, -1]),
  ],
};

// Horizontal slash right -> left across the crosshair (machete, katana).
const SLASH = (lift = 0): ToolDef['swing'] => ({
  contact: 2,
  keys: [
    K(0, [0.16, -0.14, -0.36], [-0.2, 0.75, -0.6], [-0.8, 0, -0.6]),
    K(0.22, [0.27, -0.08, -0.24], [0.65, 0.6, 0.2], [-0.6, 0.1, -0.8]),
    K(0.46, [0.05, -0.08, -0.42], [-0.85, 0.06 + lift, -0.45], [-0.3, 0, -1]),
    K(0.68, [-0.14, -0.24, -0.33], [-0.75, -0.25, 0.25], [0.3, -0.3, -0.9]),
    K(1, [0.16, -0.14, -0.36], [-0.2, 0.75, -0.6], [-0.8, 0, -0.6]),
  ],
});

// Knife: short forward stab along the view axis, quick retract.
const STAB: ToolDef['swing'] = {
  contact: 2,
  keys: [
    K(0, [0.14, -0.17, -0.3], [-0.15, 0.35, -0.95], [0, -0.95, -0.3]),
    K(0.2, [0.17, -0.14, -0.22], [-0.1, 0.3, -0.95], [0, -0.95, -0.3]),
    K(0.42, [0.05, -0.08, -0.52], [-0.05, 0.08, -1], [0, -1, -0.08]),
    K(0.6, [0.1, -0.13, -0.4], [-0.1, 0.2, -1], [0, -1, -0.2]),
    K(1, [0.14, -0.17, -0.3], [-0.15, 0.35, -0.95], [0, -0.95, -0.3]),
  ],
};

// Spear: two-handed thrust along the view axis.
const THRUST: ToolDef['swing'] = {
  contact: 2,
  keys: [
    K(0, [0.1, -0.2, -0.12], [-0.12, 0.1, -1], [0, 1, 0.1]),
    K(0.18, [0.12, -0.18, -0.02], [-0.1, 0.08, -1], [0, 1, 0.1]),
    K(0.42, [0.06, -0.15, -0.4], [-0.04, 0.03, -1], [0, 1, 0.03]),
    K(0.6, [0.08, -0.17, -0.25], [-0.08, 0.06, -1], [0, 1, 0.06]),
    K(1, [0.1, -0.2, -0.12], [-0.12, 0.1, -1], [0, 1, 0.1]),
  ],
};

const restOf = (s: ToolDef['swing']): ToolKey => s.keys[0];

/** Contact-key grip position override: moves the strike so the HEAD (not
 *  the grip) lands on the crosshair ray at contact, per model length (review
 *  H4; melee damage is the centre raycast at contactTime). */
const at = (sw: ToolDef['swing'], hit: V3): ToolDef['swing'] => {
  const keys = sw.keys.map((k) => k.slice() as ToolKey);
  keys[sw.contact][1] = hit[0];
  keys[sw.contact][2] = hit[1];
  keys[sw.contact][3] = hit[2];
  return { keys, contact: sw.contact };
};

const tool = (model: string, swing: ToolDef['swing'], twoHanded = false, extra: Partial<ToolDef> = {}): ToolDef => ({
  model, rest: restOf(swing), swing, twoHanded, ...extra,
});

export const TOOL_DEFS: Record<string, ToolDef> = {
  stone_hatchet: tool('hatchet', at(CHOP(), [0.187, -0.131, -0.44]), false, { headTint: 0x8a8174 }),
  metal_hatchet: tool('hatchet', at(CHOP(), [0.187, -0.131, -0.44])),
  fireaxe: tool('fireaxe', at(CHOP(1.1), [0.378, -0.257, -0.44])),
  stone_pickaxe: tool('pickaxe', PICK, false, { headTint: 0x8a8174 }),
  metal_pickaxe: tool('pickaxe', PICK),
  machete: tool('machete', SLASH(0.22)),
  katana: tool('katana', SLASH(0), true),
  knife: tool('knife', STAB),
  sledge: tool('sledge', at(SMASH, [0.187, -0.3, -0.4]), true),
  battleaxe: tool('battleaxe', at(SMASH, [0.177, -0.145, -0.4]), true),
  spear: tool('spear', THRUST, true),
  torch: tool('torch', CHOP()),
};

/** Fallback swing for melee items with no entry (rock, food...). */
export const DEFAULT_SWING = CHOP();

/** Bow: left-hand rest / drawn poses of the grip (camera space), Euler XYZ.
 *  Roll (z) is negative: the top limb cants toward the right (draw) hand,
 *  per a right-handed archer (aaa-viewmodel-reference 3.6). */
export const BOW = {
  rest: { pos: [-0.1, -0.2, -0.5] as V3, rot: [0.12, 0.2, -0.5] as V3 },
  drawn: { pos: [-0.035, -0.03, -0.62] as V3, rot: [0.0, 0.06, -0.28] as V3 },
  /** Draw distance (m) the nock travels back toward the anchor. */
  draw: 0.36,
};
