import * as THREE from 'three';
import { buildItemMesh } from './Tools';
import type { Weapon } from './Weapon';

/**
 * First-person character: tactical arms + held item, positioned CoD/Battlefield
 * style — weapon close to the camera in the lower-right, hands wrapped on the
 * grips, forearms entering from the bottom of the screen (shoulders and
 * elbows sit below the frame).
 *
 * Layout (camera space, metres, eye at origin, looking down -z):
 *   - arm groups pivot at the shoulder (off-screen, below the frame) so the
 *     harvest swing arcs correctly; only the forearms are visible.
 *   - guns: held small + close (viewmodel scale 0.34-0.89), muzzle ~0.3-0.8 m
 *     ahead just right+below the crosshair, pitched so the stock butt exits the
 *     bottom of the frame — modern FPS framing where the rear face of the stock
 *     is never on screen. The gun + both hands are children of the character
 *     group (static two-handed pose); the arms are built to reach the wrists.
 *     Hands are counter-scaled back to ~real size.
 *   - tools: held in the right hand, a child of the right arm so the harvest
 *     swing carries them.
 *
 * `gender` scales the arms (female = thinner).
 */

const SLEEVE = new THREE.MeshStandardMaterial({ color: 0x33372e, roughness: 0.9 });
const GLOVE = new THREE.MeshStandardMaterial({ color: 0x20232a, roughness: 0.85 });

/** Hermite smoothstep (clamped) — the scope ramp and eyebox easing. */
function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Melee swing keyframe: [swingT, rightArm.rotation.x, rightArm.rotation.z,
 *  ext?]. `ext` is the forward arm extension in metres (positive = toward the
 *  target, i.e. camera -z): the thrust/stab channel (review blocker 2). */
type MeleeKey = [number, number, number, number?];
/** Per-weapon melee swing arc: keyframes plus the index of the contact
 *  keyframe (the deepest strike). The segment leading INTO the contact uses a
 *  punchy ease-in (the arm accelerates into the strike); every other segment
 *  uses smoothstep, so the return is a slower recovery (ref §3.7-3.9). */
interface MeleeArc {
  keys: MeleeKey[];
  contact: number;
}
/** Interpolate a melee swing arc at swingT t (0..1) into the right-arm
 *  rotation (x, z) and forward extension (ext). */
function meleeArcRot(arc: MeleeArc, t: number): { x: number; z: number; ext: number } {
  const k = arc.keys;
  if (t <= k[0][0]) return { x: k[0][1], z: k[0][2], ext: k[0][3] ?? 0 };
  const last = k[k.length - 1];
  if (t >= last[0]) return { x: last[1], z: last[2], ext: last[3] ?? 0 };
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const span = b[0] - a[0];
      const u = span > 0 ? (t - a[0]) / span : 0;
      // Punchy strike into the contact; smoothstep everywhere else.
      const s = i + 1 === arc.contact ? u * u : u * u * (3 - 2 * u);
      return {
        x: a[1] + (b[1] - a[1]) * s,
        z: a[2] + (b[2] - a[2]) * s,
        ext: (a[3] ?? 0) + ((b[3] ?? 0) - (a[3] ?? 0)) * s,
      };
    }
  }
  return { x: last[1], z: last[2], ext: last[3] ?? 0 };
}

/** Return a copy of `arc` whose contact keyframe lands exactly at
 *  `contactTime` (clamped between its neighbours so the keyframes stay
 *  ordered). This keeps the on-screen strike and the creature-hit beat on the
 *  same frame, with the weapon's contactTime (items.ts) as the single source
 *  of truth. Returns the original arc unchanged when already aligned. */
function arcAtContact(arc: MeleeArc, contactTime: number): MeleeArc {
  const k = arc.keys;
  const ci = arc.contact;
  const lo = ci > 0 ? k[ci - 1][0] : 0;
  const hi = ci < k.length - 1 ? k[ci + 1][0] : 1;
  // The contact beat must stay between its neighbours or the arc's time
  // ordering breaks (meleeArcRot walks the keys in order).
  const t = Math.max(lo, Math.min(hi, contactTime));
  if (Math.abs(t - k[ci][0]) < 1e-6) return arc;
  const keys = k.slice();
  keys[ci] = [t, k[ci][1], k[ci][2], k[ci][3]];
  // Assert the clamp held: the rewritten contact time is in range and the arc
  // is still time-sorted (a bad MELEE_ARC contact index would break here).
  if (t < lo || t > hi) throw new Error('arcAtContact: contact not clamped');
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] < keys[i - 1][0]) throw new Error('arcAtContact: arc keys out of order');
  }
  return { keys, contact: ci };
}

const GUNS = new Set(['pistol', 'rifle', 'sniper', 'shotgun', 'ak47', 'suomi', 'luger', 'uzi', 'm16']);

/** Tier guns borrow the arms template's clips for their weapon class. */
const CLIP_ALIAS: Record<string, string> = {
  ak47: 'rifle',
  suomi: 'smg',
  luger: 'pistol',
  uzi: 'smg',
  m16: 'rifle',
};

/** Camera-space pose per gun: origin (grip rear-bottom) position + Euler
 *  rotation, and the local offsets of the right/left hand grips.
 *  Gun local frame: origin at grip rear-bottom, barrel along -z.
 *  handL may be null → the left arm stays relaxed (one-handed hold). */
interface GunPose {
  pos: [number, number, number];
  rot: [number, number, number];
  /** viewmodel scale: long guns are held small + close (CoD/BF6 style) so the
   *  stock butt exits the frame while the hands stay in it. Hands are
   *  counter-scaled back to ~real size. */
  scale: number;
  /** right hand, gun-local UNSCALED (wraps the trigger grip) */
  handR: [number, number, number];
  /** left hand, gun-local UNSCALED (foregrip / support), or null for one-handed */
  handL: [number, number, number] | null;
  /** left hand grips a horizontal rail (foregrip) vs a vertical grip */
  leftHorizontal: boolean;
}

// Poses solved against the real GLB geometry (origin at grip rear-bottom,
// barrel along -z): the muzzle is pinned just right+below the crosshair and the
// gun is pitched so the stock butt drops out of the bottom of the frame (or
// clips the near plane) while both hands stay in view. `pos` is the camera-space
// origin; `rot` = (pitch, yaw, 0) XYZ; `scale` shrinks the viewmodel.
const GUN_POSE: Record<string, GunPose> = {
  // Makarov: 17 cm. Short gun — the whole pistol stays in frame (butt visible
  // low-right is correct). One-handed. Muzzle pinned just right+below the
  // crosshair; barrel reads forward (not pitched at the sky).
  pistol: {
    pos: [0.0841, -0.1549, -0.3114],
    rot: [0.25, 0.4, 0],
    scale: 1.02,
    handR: [0.0, 0.03, -0.06],
    handL: null,
    leftHorizontal: false,
  },
  // M4A1: 86 cm. Muzzle near the crosshair, stock clipped at the bottom-right.
  // Moderate pitch so the barrel reads forward.
  rifle: {
    pos: [0.1443, -0.1963, -0.3708],
    rot: [0.4, 0.28, 0],
    scale: 0.5,
    handR: [0.0, 0.1, -0.09],
    handL: [0.0, 0.15, -0.5],
    leftHorizontal: true,
  },
  // Sniper: 112 cm. Muzzle near the crosshair; long body runs to the
  // bottom-right. Left hand cradles the fore-end.
  sniper: {
    pos: [0.1566, -0.1984, -0.4633],
    rot: [0.5, 0.26, 0],
    scale: 0.5,
    handR: [0.0, 0.07, -0.13],
    handL: [0.0, 0.13, -0.66],
    leftHorizontal: true,
  },
  // Shotgun: 122 cm (longest). Muzzle near the crosshair, long barrel to the
  // bottom-right.
  shotgun: {
    pos: [0.1667, -0.2331, -0.3307],
    rot: [0.5, 0.28, 0],
    scale: 0.42,
    handR: [0.0, 0.1, -0.06],
    handL: [0.0, 0.12, -0.55],
    leftHorizontal: true,
  },
  // Blueprint rework additions (roadmap 1.1): procedural guns. The animated
  // arms path (ARM_GUN_LOCAL) is the one used in-game; these cover the
  // no-arms fallback. Compact uzi holds like a pistol; the m16 like a rifle.
  uzi: {
    pos: [0.09, -0.15, -0.32],
    rot: [0.25, 0.4, 0],
    scale: 1.0,
    handR: [0.0, 0.02, -0.05],
    handL: null,
    leftHorizontal: false,
  },
  m16: {
    pos: [0.1443, -0.1963, -0.3708],
    rot: [0.4, 0.28, 0],
    scale: 0.5,
    handR: [0.0, 0.1, -0.09],
    handL: [0.0, 0.15, -0.5],
    leftHorizontal: true,
  },
};

/** Tool grip offsets (item-local, origin at handle butt, handle along -z).
 *  The bow's origin is already on the grip, so its offset is 0. */
const TOOL_GRIP: Record<string, number> = {
  stone_hatchet: 0.1,
  metal_hatchet: 0.1,
  stone_pickaxe: 0.12,
  metal_pickaxe: 0.12,
  machete: 0.11,
  spear: 0.3,
  bow: 0,
  rock: 0.05,
  knife: 0.06,
  fireaxe: 0.1,
  katana: 0.12,
  sledge: 0.12,
  battleaxe: 0.12,
};

/** Per-item tool-space +y offset (m) that seats the procedural fist on the
 *  handle. The fist renders offset from the hand origin (its quaternion swings
 *  the palm/fingers mass off the grip axis), so a small offset recentres it.
 *  Tuned per item against the held-shots audit; the bow needs none. */
const TOOL_HAND_OFFSET: Record<string, number> = {
  stone_hatchet: 0.12,
  metal_hatchet: 0.12,
  stone_pickaxe: 0.12,
  metal_pickaxe: 0.12,
  machete: 0.12,
  spear: 0.12,
  rock: 0.12,
  knife: 0.12,
  fireaxe: 0.12,
  katana: 0.12,
  sledge: 0.12,
  battleaxe: 0.12,
};

/** Per-item held pose (applied on top of the wrist placement). One entry per
 *  item so the audit fixes are data, not scattered code: position offset in
 *  camera space (m), Euler rotation (rad) replacing the old flat tilt, and an
 *  optional viewmodel scale. Items without an entry use the defaults below. */
interface HeldPose {
  pos?: [number, number, number];
  rot: [number, number, number];
  scale?: number;
}
const DEFAULT_TOOL_POSE: HeldPose = { rot: [-0.15, 0, 0] };
const TOOL_POSE: Record<string, HeldPose> = {
  // Tools: handle along the forearm (up-forward), head high and forward, so
  // the working plane is the sagittal plane (body-parallel), not across the
  // chest. Values in radians.
  // Hatchet + pickaxe share a roll of -1.57 (head/spike rolled so the
  // striking face points forward at the target, not across the body). The
  // hatchet's cutting edge and the pickaxe's spike both lead the swing; the
  // pickaxe keeps a slightly lower pitch so the spike reads as a line.
  stone_hatchet: { rot: [1.0, 0.18, -1.57], pos: [0.02, 0.01, -0.14], scale: 0.85 },
  metal_hatchet: { rot: [1.0, 0.18, -1.57], pos: [0.02, 0.01, -0.14], scale: 0.85 },
  stone_pickaxe: { rot: [0.95, 0.12, -1.57], pos: [0.02, 0.01, -0.16], scale: 0.85 },
  metal_pickaxe: { rot: [0.95, 0.12, -1.57], pos: [0.02, 0.01, -0.16], scale: 0.85 },
  machete: { rot: [0.75, 0.25, 0.15], pos: [0.01, 0, -0.1], scale: 0.9 },
  spear: { rot: [0.12, 0.08, 0], pos: [0, 0.02, 0] },
  bow: { rot: [0.04, -0.45, -0.15], pos: [0.06, 0.1, -0.02] },
  // Melee GLBs: blade forward and up, handle along the forearm.
  knife: { rot: [0.55, 0.25, -0.3], pos: [-0.01, 0.02, -0.04], scale: 1.1 },
  fireaxe: { rot: [0.9, 0.2, -0.1], pos: [0.02, 0.01, -0.14], scale: 0.85 },
  katana: { rot: [0.55, 0.2, -0.15], pos: [0.02, 0.02, -0.1], scale: 0.9 },
  sledge: { rot: [0.9, 0.15, -0.2], pos: [0.02, 0.01, -0.18], scale: 0.85 },
  battleaxe: { rot: [0.95, 0.18, -0.1], pos: [0.02, 0.01, -0.16], scale: 0.85 },
};

/** Per-weapon melee swing arcs (ref §3.7-3.9). Each weapon gets a distinct
 *  silhouette instead of the old shared pendulum:
 *   - CHOPS (hatchets/fireaxe/battleaxe): overhead, the head winds up high,
 *     strikes down with the handle near-vertical at an EARLY contact, then
 *     recoils up/right and clears the centre.
 *   - PICKS: the axe rig with reduced pitch; the spike strikes in the
 *     sagittal (front-back) plane — LESS lateral than the hatchet chop.
 *   - SLASHES: the blade crosses the crosshair, no overhead arc, quick
 *     recovery. Katana cuts HORIZONTAL (arm pitches down to level the blade);
 *     the machete keeps a downward diagonal.
 *   - STAB (knife): a short forward jab along the view axis (ext channel).
 *   - THRUST (spear): a forward lunge along the view axis — near-level arm,
 *     the ext channel drives the whole arm + spear into the target.
 *   - SMASHES (rock/sledge): a heavy overhead with a big windup and a slow
 *     return.
 * Keyframes are [swingT, arm.x, arm.z, ext?]; arm.x + = head up/right, arm.z + =
 *  head swept left toward centre (probed on-screen), ext + = forward arm
 *  extension along the view axis (m). `contact` marks the strike keyframe so
 *  the arm accelerates into it (fast travel, slow return). */
const MELEE_ARC: Record<string, MeleeArc> = {
  // Chops: overhead. Head winds up high/right, strikes down with the handle
  // near-vertical at an early contact, then recoils up/right and clears centre.
  stone_hatchet: { contact: 2, keys: [[0, 0, 0], [0.25, 0.3, -0.08], [0.45, -0.4, 0.25], [0.7, 0.1, -0.2], [1, 0, 0]] },
  metal_hatchet: { contact: 2, keys: [[0, 0, 0], [0.25, 0.3, -0.08], [0.45, -0.4, 0.25], [0.7, 0.1, -0.2], [1, 0, 0]] },
  fireaxe: { contact: 2, keys: [[0, 0, 0], [0.24, 0.35, -0.1], [0.46, -0.45, 0.3], [0.72, 0.12, -0.25], [1, 0, 0]] },
  battleaxe: { contact: 2, keys: [[0, 0, 0], [0.26, 0.4, -0.12], [0.5, -0.5, 0.32], [0.75, 0.14, -0.28], [1, 0, 0]] },
  // Picks: the axe rig with reduced pitch; the spike strikes in the sagittal
  // (front-back) plane, so it is LESS lateral than the hatchet chop (z 0.15
  // vs 0.25) — a forward punch, not a lateral sweep (review high 8).
  stone_pickaxe: { contact: 2, keys: [[0, 0, 0], [0.25, 0.22, -0.15], [0.48, -0.3, 0.15], [0.72, 0.08, -0.22], [1, 0, 0]] },
  metal_pickaxe: { contact: 2, keys: [[0, 0, 0], [0.25, 0.22, -0.15], [0.48, -0.3, 0.15], [0.72, 0.08, -0.22], [1, 0, 0]] },
  // Slashes: the blade crosses the crosshair, no overhead arc, quick recovery.
  // Katana: a HORIZONTAL cut — the arm pitches DOWN at contact (x -0.4) to
  // cancel the TOOL_POSE up-tilt, so the blade crosses the crosshair level
  // (probed 4 deg, was 21 deg diagonal); wide z sweep, distinct from the
  // machete's downward diagonal (review high 8).
  katana: { contact: 2, keys: [[0, 0, 0], [0.22, 0.18, -0.18], [0.48, -0.4, 0.45], [0.7, 0.1, -0.22], [1, 0, 0]] },
  machete: { contact: 2, keys: [[0, 0, 0], [0.2, 0.22, -0.09], [0.46, -0.32, 0.33], [0.68, 0.07, -0.16], [1, 0, 0]] },
  // Stab: a short forward jab — the blade leads along the view axis (ext
  // channel), only a slight diagonal, quick retract (review blocker 2).
  knife: { contact: 2, keys: [[0, 0, 0, 0], [0.2, 0.16, -0.06, 0.02], [0.42, -0.08, 0.06, 0.2], [0.6, 0.03, -0.04, 0.06], [1, 0, 0, 0]] },
  // Thrust: a forward lunge along the view axis — the arm stays near level
  // (no chop pitch) and the ext channel drives the whole arm + spear ~0.3 m
  // into the target at the contact beat (review blocker 2).
  spear: { contact: 2, keys: [[0, 0, 0, 0], [0.18, 0.1, -0.02, 0.03], [0.42, -0.05, 0.03, 0.3], [0.6, 0.0, 0, 0.1], [1, 0, 0, 0]] },
  // Smashes: a heavy overhead with a big windup and a slow return.
  rock: { contact: 2, keys: [[0, 0, 0], [0.3, 0.42, -0.12], [0.55, -0.52, 0.35], [0.78, 0.16, -0.3], [1, 0, 0]] },
  // Sledge: heavy overhead, but the contact beat is pulled EARLIER (0.52,
  // was 0.58) toward the ~40% guidance — the long windup is kept, the strike
  // just lands sooner (review high 8).
  sledge: { contact: 2, keys: [[0, 0, 0], [0.3, 0.05, -0.05], [0.52, -0.5, 0.35], [0.78, 0.1, -0.1], [1, 0, 0]] },
};
/** Fallback arc for a melee weapon without an entry: the old shared swing,
 *  expressed as keyframes (peak at t=0.5). */
const DEFAULT_MELEE_ARC: MeleeArc = { contact: 1, keys: [[0, 0, 0], [0.5, -1.15, 0.35], [1, 0, 0]] };

/** Hand-authored reload pose keyframe: a camera-space offset on the
 *  viewmodel root. Optional fields default to 0. */
interface ReloadKey {
  t: number;
  px?: number; py?: number; pz?: number; // position (m, camera space)
  rx?: number; ry?: number; rz?: number; // rotation (rad, camera frame)
}
type ReloadPose = { px: number; py: number; pz: number; rx: number; ry: number; rz: number };
const RELOAD_REST: ReloadPose = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };

/** Per-class reload poses (ref §3.2-3.5). The baked template clips are
 *  near-static for pistol/rifle/smg, so without these the reload reads as
 *  nothing. Each keyframe drives a camera-space offset on the viewmodel root:
 *  drop toward centre + muzzle-down tilt + roll, with a mag-swap beat (mag
 *  out → mag in) that lands on the gameplay ammo transfer (phase 0.72).
 *  Distinct silhouettes per class:
 *   - RIFLE: the baseline — a deep drop + big roll to expose the mag.
 *   - PISTOL: quick and subtle (fast mag swap, small amplitude).
 *   - SMG: the rifle pose, lighter and less rolled (shorter, lighter object).
 *   - SHOTGUN: a lower, stiffer drop for the pump; less roll.
 *   - SNIPER: a slow, deliberate drop + bolt-sweep roll (longest reload). */
const RELOAD_ARC: Record<string, ReloadKey[]> = {
  rifle: [
    { t: 0.0 },
    { t: 0.18, px: -0.03, py: -0.05, rx: -0.1, rz: 0.22 },
    { t: 0.42, px: -0.05, py: -0.1, rx: -0.18, rz: 0.42 }, // mag out (lowest)
    { t: 0.72, px: -0.04, py: -0.06, rx: -0.1, rz: 0.26 }, // mag in (lands on the 0.72 ammo transfer)
    { t: 0.9, px: -0.01, py: -0.01, rx: -0.02, rz: 0.04 },
    { t: 1.0 },
  ],
  pistol: [
    { t: 0.0 },
    { t: 0.2, px: -0.015, py: -0.035, rx: -0.06, rz: 0.14 },
    { t: 0.45, px: -0.025, py: -0.07, rx: -0.12, rz: 0.28 }, // mag out
    { t: 0.72, px: -0.015, py: -0.035, rx: -0.06, rz: 0.14 }, // mag in (ammo transfer)
    { t: 1.0 },
  ],
  smg: [
    { t: 0.0 },
    { t: 0.22, px: -0.02, py: -0.04, rx: -0.08, rz: 0.16 },
    { t: 0.48, px: -0.03, py: -0.07, rx: -0.14, rz: 0.3 }, // mag out
    { t: 0.72, px: -0.02, py: -0.035, rx: -0.07, rz: 0.14 }, // mag in (ammo transfer)
    { t: 1.0 },
  ],
  shotgun: [
    { t: 0.0 },
    { t: 0.25, px: -0.02, py: -0.045, rx: -0.08, rz: 0.18 },
    { t: 0.5, px: -0.035, py: -0.08, rx: -0.15, rz: 0.34 }, // pump back
    { t: 0.75, px: -0.015, py: -0.03, rx: -0.05, rz: 0.1 },
    { t: 1.0 },
  ],
  sniper: [
    { t: 0.0 },
    { t: 0.2, px: -0.05, py: -0.03, rx: -0.08, rz: 0.28 },
    { t: 0.45, px: -0.07, py: -0.05, rx: -0.14, rz: 0.38 }, // bolt back
    { t: 0.65, px: -0.05, py: -0.025, rx: -0.08, rz: 0.22 }, // bolt forward
    { t: 0.72, px: -0.065, py: -0.055, rx: -0.13, rz: 0.32 }, // mag in (0.72 ammo transfer)
    { t: 0.88, px: -0.01, py: -0.005, rx: -0.01, rz: 0.03 },
    { t: 1.0 },
  ],
};

/** Clip weights per class. The shotgun and sniper template clips carry a big,
 *  odd root swing (the gun jumps up / sweeps right), so the baked clip is
 *  damped for those two and the hand-authored pose (RELOAD_ARC) leads: the
 *  shotgun's pump is a whole-arm (root-bone) swing with near-static hands, so
 *  the clip adds little hand detail and RELOAD_ARC drives the pump. The
 *  sniper's charge, by contrast, lives in the hand/holder bones (a bolt
 *  sweep), so it gets a higher weight to stay visible (review high 9). */
const RELOAD_CLIP_WEIGHT: Record<string, number> = {
  pistol: 1, rifle: 1, smg: 1, shotgun: 0.35, sniper: 0.35,
};

/** How long a mid-fire clip eases back to the ready frame when a reload
 *  interrupts it (review high 9: blend, don't snap). */
const FIRE_SNAP_DUR = 0.08;

/** Interpolate a reload pose at phase t (0..1). Smoothstep between keys;
 *  clamped to the first/last key outside the range. */
function reloadPose(keys: ReloadKey[], t: number): ReloadPose {
  const F = ['px', 'py', 'pz', 'rx', 'ry', 'rz'] as const;
  const val = (k: ReloadKey, f: (typeof F)[number]) => k[f] ?? 0;
  const at = (k: ReloadKey): ReloadPose => {
    const p = {} as ReloadPose;
    for (const f of F) p[f] = val(k, f);
    return p;
  };
  const first = keys[0], last = keys[keys.length - 1];
  if (t <= first.t) return at(first);
  if (t >= last.t) return at(last);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const u = span > 0 ? (t - a.t) / span : 0;
      const s = u * u * (3 - 2 * u);
      const p = {} as ReloadPose;
      for (const f of F) p[f] = val(a, f) + (val(b, f) - val(a, f)) * s;
      return p;
    }
  }
  return at(last);
}

/** Muzzle offset in gun-local (unscaled) space, per gun. The GLB barrel runs
 *  along -z from the grip origin, so the muzzle is a fixed distance down -z. */
const MUZZLE_LOCAL: Record<string, [number, number, number]> = {  // Muzzle face in gun-local (unscaled) space, from the GLB geometry probe
  // (barrel front). Used for the projectile origin and the ADS centre shift.
  pistol: [0.0048, 0.1165, -0.2557],
  rifle: [-0.0009, 0.199, -0.8588],
  sniper: [-0.004, 0.379, -1.1201],
  shotgun: [-0.0012, 0.2302, -1.2192],
  // Tier guns: normalized-space barrel tip (grip at origin, barrel -z).
  ak47: [-0.0025, 0.2211, -0.8765],
  suomi: [-0.0043, 0.1749, -0.8749],
  luger: [0.0284, 0.1416, -0.2938],
  // Blueprint rework additions (roadmap 1.1): procedural, grip at origin,
  // barrel along -z (see buildItemMesh in Tools.ts).
  uzi: [0, 0.07, -0.28],
  m16: [0, 0.06, -0.88],
};

/** Rear-sight (or optic) centre in gun-local space: the point the eye looks
 *  through. ADS aligns THIS to the camera axis, never the muzzle (the muzzle
 *  sits 2.5-4 cm below the sight line, which is why pinning it misaligned the
 *  sights). Probed from each GLB's topmost rear vertex cluster. */
/** Hip framing per weapon class: where the MUZZLE should sit in camera space.
 *  Modern FPS references put it just right of centre and just below the
 *  crosshair (x 55-63% of screen width, y 50-55% of height), at the given
 *  distance. NDC is derived from those screen fractions (see muzzleTarget). */
const HIP_MUZZLE: Record<string, { z: number; ndcX: number; ndcY: number }> = {
  pistol: { z: -0.5, ndcX: 0.25, ndcY: -0.1 },
  smg: { z: -0.8, ndcX: 0.16, ndcY: -0.04 },
  rifle: { z: -0.85, ndcX: 0.16, ndcY: -0.04 },
  shotgun: { z: -1.0, ndcX: 0.12, ndcY: -0.04 },
  sniper: { z: -1.0, ndcX: 0.12, ndcY: -0.04 },
};
/** Viewmodel camera FOV (must match Game.vmCamera). */
const VM_FOV = 54;
/** Weapon id -> framing class. */
const WEAPON_CLASS: Record<string, string> = {
  pistol: 'pistol', luger: 'pistol',
  rifle: 'rifle', ak47: 'rifle', m16: 'rifle',
  sniper: 'sniper', shotgun: 'shotgun', suomi: 'smg', uzi: 'smg',
};

/** Distance from the camera to the sight plane at full ADS. */
const EYE_RELIEF: Record<string, number> = {
  pistol: 0.3, rifle: 0.24, sniper: 0.2, shotgun: 0.26,
  ak47: 0.24, suomi: 0.26, luger: 0.3,
  uzi: 0.26, m16: 0.24,
};

const SIGHT_LOCAL: Record<string, [number, number, number]> = {
  pistol: [0.0048, 0.1245, -0.0982],
  rifle: [-0.0006, 0.2547, -0.2533],
  sniper: [-0.0037, 0.3836, -1.0659],
  shotgun: [-0.0011, 0.231, -0.4352],
  ak47: [-0.0025, 0.2493, -0.4612],
  suomi: [-0.0043, 0.1966, -0.3992],
  luger: [0.0284, 0.149, -0.0611],
  // Blueprint rework additions (roadmap 1.1): rear-sight centre in the
  // procedural guns' local frame (grip at origin, barrel -z).
  uzi: [0, 0.09, -0.05],
  m16: [0, 0.09, -0.1],
};

// ---- Animated arms (Godot FPS template, MIT) --------------------------------
// The arms scene root carries the hip/ADS pose (the template applies it to the
// scene root, not the skeleton's root bone). The fire/reload clips animate the
// bones on top of that. Guns are parented into the right hand with a fixed
// local transform tuned at the ADS pose, so the muzzle sits on the crosshair
// when aiming and sweeps to the "slightly below-right" hip look automatically.
const HIP_QUAT = new THREE.Quaternion(-0.04358, -0.04358, 0.0019, 0.9981);
const ADS_QUAT = new THREE.Quaternion(); // identity
/** Gun local transform in the handR frame (tuned at the ADS pose). */
const ARM_GUN_LOCAL: Record<string, { pos: [number, number, number]; quat: [number, number, number, number] }> = {
  pistol: { pos: [-0.0002, 0.01, -0.045], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
  rifle: { pos: [0.0075, 0.065, -0.0936], quat: [0.7744, -0.0445, -0.0362, 0.6301] },
  sniper: { pos: [-0.0008, 0.05, -0.105], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
  shotgun: { pos: [0.0034, 0.0298, -0.095], quat: [0.7059, -0.0405, -0.0405, 0.7059] },
  // Tier guns: grip placed at the approved gun's on-screen hold point.
  ak47: { pos: [0.0075, 0.065, -0.0936], quat: [0.7744, -0.0445, -0.0362, 0.6301] },
  suomi: { pos: [0.0224, -0.0677, -0.0694], quat: [0.7368, 0.0056, 0.0052, 0.6761] },
  luger: { pos: [-0.0002, 0.01, -0.045], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
  // Blueprint rework additions (roadmap 1.1): procedural guns reuse the
  // approved hold point of their class (uzi = SMG grip, m16 = rifle grip).
  uzi: { pos: [0.0224, -0.0677, -0.0694], quat: [0.7368, 0.0056, 0.0052, 0.6761] },
  m16: { pos: [0.0075, 0.065, -0.0936], quat: [0.7744, -0.0445, -0.0362, 0.6301] },
};
const X_AXIS = new THREE.Vector3(1, 0, 0);

/** Shoulders sit below the bottom of the frame so only forearms show. */
const SHOULDER_R = new THREE.Vector3(0.3, -0.52, -0.05);
const SHOULDER_L = new THREE.Vector3(-0.3, -0.52, -0.05);
/** Wrist targets (camera space) for tools and the relaxed pose. */
const WRIST_TOOL = new THREE.Vector3(0.26, -0.32, -0.42);
/** Left-hand wrist target (bow arm), mirrored. */
const WRIST_TOOL_L = new THREE.Vector3(-0.26, -0.32, -0.42);
const RELAXED_R = new THREE.Vector3(0.24, -0.36, -0.36);
const RELAXED_L = new THREE.Vector3(-0.22, -0.38, -0.32);

function shadowed<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if (c instanceof THREE.Mesh) c.castShadow = true;
  });
  return o;
}

/** Tapered limb segment between two points (cylinder + joint spheres). */
function limb(
  from: THREE.Vector3,
  to: THREE.Vector3,
  r1: number,
  r2: number,
  mat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const dir = to.clone().sub(from);
  const len = Math.max(0.001, dir.length());
  const mid = from.clone().add(to).multiplyScalar(0.5);
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, 10), mat);
  cyl.position.copy(mid);
  cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  g.add(cyl);
  const j1 = new THREE.Mesh(new THREE.SphereGeometry(r1, 10, 8), mat);
  j1.position.copy(from);
  const j2 = new THREE.Mesh(new THREE.SphereGeometry(r2, 10, 8), mat);
  j2.position.copy(to);
  g.add(j1, j2);
  return shadowed(g);
}

/**
 * Procedural hand: palm + four wrapping fingers + thumb, all in a dark
 * tactical glove so it reads as a clean silhouette. The origin sits ON the
 * grip centre; the palm encloses the near side and the fingers curl around
 * the far side so they show past the grip's outline.
 *
 * `axis`: 'vertical' wraps an upright grip (palm on the +z / camera side,
 * fingers stacked along y curling to -z); 'horizontal' wraps a rail along z
 * (palm on top, fingers side-by-side curling under the front).
 */
function buildHand(side: 1 | -1, axis: 'vertical' | 'horizontal'): THREE.Group {
  const g = new THREE.Group();
  if (axis === 'vertical') {
    // Palm on the near (+z) side of the grip.
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.075, 0.024), GLOVE);
    palm.position.set(0, 0.004, 0.015);
    g.add(palm);
    // Four fingers stacked along y, each curling from the palm around the
    // far (-z) side of the grip.
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.032, 4, 8), GLOVE);
      f.position.set(0, 0.026 - i * 0.017, -0.008);
      f.rotation.x = 1.85;
      g.add(f);
    }
    // Thumb up the near-left side (right hand) / near-right (left hand).
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.038, 4, 8), GLOVE);
    thumb.position.set(-side * 0.03, 0.02, 0.012);
    thumb.rotation.z = -side * 0.18;
    g.add(thumb);
  } else {
    // Palm on top of the rail.
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.07), GLOVE);
    palm.position.set(0, 0.013, 0);
    g.add(palm);
    // Four fingers side-by-side along x, curling under the front of the rail.
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.03, 4, 8), GLOVE);
      f.position.set((i - 1.5) * 0.013, -0.012, -0.018);
      f.rotation.x = 1.5;
      g.add(f);
    }
    // Thumb along the side, pointing forward.
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.036, 4, 8), GLOVE);
    thumb.position.set(-side * 0.03, 0.006, -0.02);
    thumb.rotation.x = 1.57;
    g.add(thumb);
  }
  return shadowed(g);
}

/** Radial muzzle-flash sprite: hot white core, orange petals, transparent edge. */
function flashTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,235,1)');
  g.addColorStop(0.22, 'rgba(255,225,140,0.95)');
  g.addColorStop(0.5, 'rgba(255,150,50,0.55)');
  g.addColorStop(1, 'rgba(255,90,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  // Four tapered petals so the flash reads as a star, not a blob.
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    ctx.save();
    ctx.translate(64, 64);
    ctx.rotate(a);
    const pg = ctx.createLinearGradient(0, 0, 62, 0);
    pg.addColorStop(0, 'rgba(255,240,200,0.9)');
    pg.addColorStop(1, 'rgba(255,120,20,0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(62, 0);
    ctx.lineTo(0, 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const FLASH_DUR = 0.055;

export class Character {
  readonly group = new THREE.Group();
  /** Viewmodel animation node: guns (with hands) are children of the rig so
   *  recoil / reload / ADS / sway move the weapon as a unit. Tools stay
   *  children of the right arm so the harvest swing carries them. */
  readonly rig = new THREE.Group();

  private rightArm: THREE.Group;
  private leftArm: THREE.Group;
  private limbsR = new THREE.Group();
  private limbsL = new THREE.Group();
  private held: THREE.Object3D | null = null;
  private heldId: string | null = null;
  private heldIsGun = false;
  /** Camera-space shift that centres the muzzle on the crosshair (ADS). */
  private adsShift = new THREE.Vector3();
  /** Per-weapon ADS offset that puts the rear sight on the camera axis. */
  private adsPos = new THREE.Vector3();
  /** Per-weapon hip offset that puts the hand web at the AAA hip framing. */
  private hipPos = new THREE.Vector3();
  private swing = 0; // 0..1 harvest swing phase
  private bobT = 0;
  private bobPhase = 0; // stride-locked bob phase (radians)
  private swayX = 0;
  private swayY = 0;
  private swayVX = 0;
  private swayVY = 0;
  /** Scoped-weapon fade (0..1): the PiP scope overlay fades in at full ADS. */
  private scopeFade = 0;
  /** Viewmodel (gun) fade for the scope transition. Runs on its OWN, earlier
   *  ramp than the lens (ads 0.25 -> 0.65 vs 0.45 -> 1.0): solveAdsPos is
   *  only exact at ads 1, so while the lens is still transparent the gun
   *  sits off-centre — a half-faded gun there reads as a ghost through the
   *  lens (review blocker 5). The gun therefore finishes fading well before
   *  the lens is mostly in. */
  private vmFade = 0;
  /** Viewmodel materials + their resting opacity/transparent flags, so the
   *  scope fade can dim the gun + arms and restore them on release. */
  private vmMats: { m: THREE.Material; op: number; tr: boolean }[] = [];
  /** Scope overlay state read by Game's render pass: `amount` is the 0..1
   *  fade (0 = hip, 1 = fully scoped) and `eye` is the eyebox offset in
   *  camera space (drives the directional scope shadow). */
  scopeAmount = 0;
  readonly scopeEye = new THREE.Vector3();
  private thin: number;
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private q1 = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();

  // ---- muzzle flash ------------------------------------------------------
  private flashSprite: THREE.Sprite;
  private flashLight: THREE.PointLight;
  private flashT = 0;

  // ---- animated arms (Godot FPS template, MIT) ---------------------------
  private armsRoot: THREE.Object3D | null = null;
  private armsMixer: THREE.AnimationMixer | null = null;
  private armsClips: Map<string, THREE.AnimationClip> = new Map();
  private fireAction: THREE.AnimationAction | null = null;
  private reloadAction: THREE.AnimationAction | null = null;
  // Mid-fire clip blending: when a reload starts while the fire clip is still
  // playing, ease its time back to the ready frame (0) over FIRE_SNAP_DUR
  // instead of snapping (review high 9). 0 = not blending.
  private fireSnapT = 0;
  private fireSnapFrom = 0;

  constructor(
    gender: 'm' | 'f',
    arms?: { scene: THREE.Object3D; clips: THREE.AnimationClip[] },
  ) {
    this.thin = gender === 'f' ? 0.82 : 1;
    this.rightArm = new THREE.Group();
    this.rightArm.position.copy(SHOULDER_R);
    this.leftArm = new THREE.Group();
    this.leftArm.position.copy(SHOULDER_L);
    this.rightArm.add(this.limbsR);
    this.leftArm.add(this.limbsL);
    this.group.add(this.rig, this.rightArm, this.leftArm);
    // Muzzle flash lives in the character group (camera space) and is
    // positioned from the real muzzle each frame it is alive. Kept in the
    // scene from the start so the light count never changes (no shader
    // recompiles when equipping or firing).
    this.flashSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: flashTexture(),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0,
      }),
    );
    this.flashSprite.visible = false;
    this.flashLight = new THREE.PointLight(0xffa050, 0, 8, 1.5);
    this.group.add(this.flashSprite, this.flashLight);
    if (arms) this.setupArms(arms);
    this.rebuildArms();
  }

  /**
   * Clone the arms scene into the character group, rebind the skeleton to the
   * cloned bones, hide the placeholder weapon + ammo meshes, and set up the
   * animation mixer. The scene root carries the hip/ADS pose; the clips
   * animate the bones on top of it.
   */
  private setupArms(arms: { scene: THREE.Object3D; clips: THREE.AnimationClip[] }): void {
    const root = arms.scene.clone(true);
    // Hide every mesh except the SkinnedMesh body: the placeholder weapon and
    // ammo meshes are siblings of the hand bones and would otherwise show.
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name !== 'fps_arms_extended') o.visible = false;
    });
    // scene.clone(true) keeps the ORIGINAL skeleton's bones; rebind to the
    // cloned bones or the skin renders at the rest pose (behind the camera).
    const sm = root.getObjectByName('fps_arms_extended') as THREE.SkinnedMesh | null;
    if (sm) {
      const bones = sm.skeleton.bones.map(
        (b) => root.getObjectByName(b.name) as THREE.Bone,
      );
      sm.bind(new THREE.Skeleton(bones), new THREE.Matrix4());
      sm.frustumCulled = false;
      // The GLB ships a single untextured gray material, which renders the
      // arms as a flat gray blob. Recolor to the sleeve tone used by the
      // procedural arms so they read as clothing, not a rock. Clone so the
      // cached source material (shared with the hidden placeholder meshes)
      // is left untouched.
      const m = (sm.material as THREE.MeshStandardMaterial).clone();
      m.color.set(0x33372e);
      m.roughness = 0.9;
      m.metalness = 0;
      sm.material = m;
    }
    root.scale.setScalar(this.thin);
    root.visible = false; // shown when a gun is held
    this.group.add(root);
    this.armsRoot = root;
    this.armsMixer = new THREE.AnimationMixer(root);
    for (const c of arms.clips) this.armsClips.set(c.name, c);
    this.armsMixer.addEventListener('finished', (e) => {
      // Reload clip finished: blend back to the ready (idle) frame.
      if (e.action === this.reloadAction) this.setArmsIdle();
    });
  }

  /** (Re)build the arm meshes reaching for the current held item.
   *  Arm meshes live in arm-local space (shoulder at origin). Only the
   *  limb groups are cleared — held tools/hands survive. */
  private rebuildArms(): void {
    this.limbsR.clear();
    this.limbsL.clear();

    const t = this.thin;
    // Wrist targets in camera space.
    let wristR = RELAXED_R.clone();
    let wristL = RELAXED_L.clone();
    if (this.heldIsGun && this.held) {
      const pose = GUN_POSE[this.heldId!];
      if (pose) {
        const q = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
        );
        const p = new THREE.Vector3(...pose.pos);
        // Hands are children of the (scaled) gun, so their camera-space position
        // is the scaled local offset rotated by the gun quaternion.
        wristR = p
          .clone()
          .add(new THREE.Vector3(...pose.handR).multiplyScalar(pose.scale).applyQuaternion(q));
        wristL = pose.handL
          ? p
              .clone()
              .add(new THREE.Vector3(...pose.handL).multiplyScalar(pose.scale).applyQuaternion(q))
          : RELAXED_L.clone();
      }
    } else if (this.held) {
      // The fist sits at the tool's grip point (offset from the tool origin by
      // the pose + hand offset), so the forearm must end there, not at the
      // fixed WRIST_TOOL point — otherwise the sleeve stops short of the fist.
      const id = this.heldId!;
      const gripZ = TOOL_GRIP[id] ?? 0.12;
      const pose = TOOL_POSE[id] ?? DEFAULT_TOOL_POSE;
      const left = id === 'bow';
      const base = (left ? WRIST_TOOL_L : WRIST_TOOL).clone();
      base.z += gripZ;
      if (pose.pos) base.add(new THREE.Vector3(...pose.pos));
      const q = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
      );
      const fistLocal = new THREE.Vector3(0, TOOL_HAND_OFFSET[id] ?? 0, -gripZ);
      const fistPos = base.add(fistLocal.applyQuaternion(q));
      if (left) wristL = fistPos;
      else wristR = fistPos;
    }

    // Elbows: midpoint pushed down/back (elbows point down, off-screen).
    const elbowR = wristR
      .clone()
      .add(SHOULDER_R)
      .multiplyScalar(0.5)
      .add(new THREE.Vector3(0.06 * t, -0.12 * t, 0.05));
    const elbowL = wristL
      .clone()
      .add(SHOULDER_L)
      .multiplyScalar(0.5)
      .add(new THREE.Vector3(-0.06 * t, -0.12 * t, 0.05));

    const r1 = 0.04 * t; // upper-arm radius (sleeve, mostly off-screen)
    const r2 = 0.026 * t; // elbow
    const r3 = 0.019 * t; // wrist
    this.limbsR.add(
      limb(new THREE.Vector3(0, 0, 0), elbowR.clone().sub(SHOULDER_R), r1, r2, SLEEVE),
      limb(elbowR.clone().sub(SHOULDER_R), wristR.clone().sub(SHOULDER_R), r2, r3, SLEEVE),
    );
    this.limbsL.add(
      limb(new THREE.Vector3(0, 0, 0), elbowL.clone().sub(SHOULDER_L), r1, r2, SLEEVE),
      limb(elbowL.clone().sub(SHOULDER_L), wristL.clone().sub(SHOULDER_L), r2, r3, SLEEVE),
    );
    // Wrist cuffs: short cylinders along the forearm, just before the wrist,
    // so they read as a sleeve opening rather than a ball on the hand.
    this.limbsR.add(this.cuff(elbowR, wristR, SHOULDER_R, r3));
    this.limbsL.add(this.cuff(elbowL, wristL, SHOULDER_L, r3));

    // Relaxed hands when nothing is held.
    if (!this.held) {
      const handR = buildHand(1, 'vertical');
      handR.position.copy(wristR.clone().sub(SHOULDER_R));
      handR.rotation.x = 0.5;
      const handL = buildHand(-1, 'vertical');
      handL.position.copy(wristL.clone().sub(SHOULDER_L));
      handL.rotation.x = 0.5;
      this.limbsR.add(handR);
      this.limbsL.add(handL);
    }
  }

  /** Sleeve cuff: a cylinder oriented along the forearm near the wrist. */
  private cuff(
    elbow: THREE.Vector3,
    wrist: THREE.Vector3,
    shoulder: THREE.Vector3,
    r3: number,
  ): THREE.Group {
    const g = new THREE.Group();
    const dir = wrist.clone().sub(elbow);
    // Place the cuff 85% of the way from elbow to wrist.
    const pos = elbow.clone().add(dir.multiplyScalar(0.85));
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r3 * 1.25, r3 * 1.35, 0.045, 10), SLEEVE);
    cyl.position.copy(pos.sub(shoulder));
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    g.add(cyl);
    return shadowed(g);
  }

  /**
   * Orient a tool's hand so it wraps the handle with the back of the hand
   * facing the camera (the first-person look), instead of an imaginary
   * vertical grip. The 'vertical' hand wraps a grip along its local +y, but a
   * tool's handle runs along the tool's -z, so with no rotation the hand
   * renders as a fist floating beside the handle. Computed in camera-local
   * space (the viewmodel is static relative to the camera at rest, and the
   * arm/group rotations are identity there), so no world matrices are needed.
   * `handleLocal` is the handle direction in the tool's local space.
   */
  private orientToolHand(
    hand: THREE.Group,
    pose: HeldPose,
    gripZ: number,
    wrist: THREE.Vector3,
    handleLocal: THREE.Vector3,
  ): void {
    const qTool = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
    );
    // Tool + hand positions in camera-local space.
    const pTool = wrist.clone();
    pTool.z += gripZ;
    if (pose.pos) pTool.add(new THREE.Vector3(...pose.pos));
    const pHand = pTool
      .clone()
      .add(new THREE.Vector3(0, 0, -gripZ).applyQuaternion(qTool));
    const handleDir = handleLocal.clone().applyQuaternion(qTool).normalize();
    const toHand = pHand.normalize(); // camera -> hand
    // Palm faces away from the camera, in the plane perpendicular to the
    // handle, so the back of the hand reads toward the viewer.
    const palmDir = toHand
      .clone()
      .addScaledVector(handleDir, -toHand.dot(handleDir))
      .normalize();
    const handX = new THREE.Vector3().crossVectors(handleDir, palmDir).normalize();
    const qHandCam = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(handX, handleDir, palmDir),
    );
    hand.quaternion.copy(qTool.clone().invert().multiply(qHandCam));
  }

  /** Show the held item (or hide it). */
  setHeld(id: string | null): void {
    if (id === this.heldId) return;
    // A swap drops the scope: restore the outgoing rig's materials before the
    // old held mesh is removed/disposed.
    this.applyVmFade(0);
    this.scopeFade = 0;
    this.vmFade = 0;
    this.scopeAmount = 0;
    this.heldId = id;
    if (this.held) {
      this.held.parent?.remove(this.held);
      this.held.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
      });
      this.held = null;
    }
    this.heldIsGun = false;
    this.adsShift.set(0, 0, 0);
    // Reset the rig so a swap never inherits recoil/reload offsets.
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    const isGun = !!id && GUNS.has(id);
    const useArms = isGun && this.armsRoot != null;
    // Animated arms for guns, procedural arms for everything else.
    if (this.armsRoot) this.armsRoot.visible = useArms;
    this.rightArm.visible = !useArms;
    this.leftArm.visible = !useArms;
    this.rig.visible = isGun && !useArms;
    let armedGun = false;
    if (id) {
      const m = buildItemMesh(id);
      if (m) {
        // The viewmodel is drawn by its own pass (layer 1).
        m.traverse((o) => o.layers.set(1));
        this.held = m;
        if (isGun) {
          this.heldIsGun = true;
          if (useArms) {
            // Parent the gun (real size) into the right hand with the
            // ADS-tuned local transform: muzzle on the crosshair when aiming,
            // "slightly below-right" hip look otherwise (the hand carries it).
            const local = ARM_GUN_LOCAL[id];
            const hand = this.armsRoot!.getObjectByName('handR');
            if (hand) {
              m.position.set(local.pos[0], local.pos[1], local.pos[2]);
              m.quaternion.set(local.quat[0], local.quat[1], local.quat[2], local.quat[3]);
              m.scale.setScalar(1.0);
              hand.add(m);
              armedGun = true;
            }
          } else {
            // Procedural fallback (no animated arms loaded).
            const pose = GUN_POSE[id];
            m.position.set(...pose.pos);
            m.rotation.set(...pose.rot);
            m.scale.setScalar(pose.scale);
            // Hands wrap the grips — children of the gun so they stay put.
            const handScale = 1 / pose.scale;
            const handR = buildHand(1, 'vertical');
            handR.position.set(...pose.handR);
            handR.scale.setScalar(handScale);
            m.add(handR);
            if (pose.handL) {
              const handL = buildHand(-1, pose.leftHorizontal ? 'horizontal' : 'vertical');
              handL.position.set(...pose.handL);
              handL.scale.setScalar(handScale);
              m.add(handL);
            }
            this.rig.add(m);
            // ADS target: the camera-space muzzle position, so the rig shift
            // (-x, -y) centres the muzzle on the crosshair when ads = 1.
            const q = new THREE.Quaternion().setFromEuler(
              new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
            );
            const ml = MUZZLE_LOCAL[id] ?? [0, 0, -0.5];
            this.v1.set(ml[0], ml[1], ml[2]).multiplyScalar(pose.scale).applyQuaternion(q);
            this.v2.set(pose.pos[0], pose.pos[1], pose.pos[2]).add(this.v1);
            this.adsShift.set(-this.v2.x, -this.v2.y, 0);
          }
        } else {
          // Tool/rock: held in the right hand, a child of the right arm so
          // the harvest swing carries it. The grip point (gripZ ahead of
          // the handle butt) lands on the wrist; TOOL_POSE then tunes the
          // hold per item (audit fixes live in that table).
          const gripZ = TOOL_GRIP[id] ?? 0.12;
          const pose = TOOL_POSE[id] ?? DEFAULT_TOOL_POSE;
          // The bow is held in the bow arm (left); everything else in the
          // right hand. A right-handed archer draws with the right.
          const left = id === 'bow';
          const wristLocal = (left ? WRIST_TOOL_L : WRIST_TOOL).clone().sub(
            left ? SHOULDER_L : SHOULDER_R,
          );
          m.position.copy(wristLocal);
          m.position.z += gripZ;
          if (pose.pos) m.position.add(new THREE.Vector3(...pose.pos));
          m.rotation.set(pose.rot[0], pose.rot[1], pose.rot[2]);
          if (pose.scale) m.scale.setScalar(pose.scale);
          // Hand is a child of the tool so it is removed with it; its local
          // offset (-gripZ) lands it back on the wrist. Orient it to wrap the
          // handle (back of hand toward the camera); the bow's grip already
          // runs along the hand's local y, so it needs no rotation.
          const hand = buildHand(left ? -1 : 1, 'vertical');
          hand.position.set(0, 0, -gripZ);
          // The fist geometry renders offset from the hand origin (the hand
          // quaternion swings the palm/fingers mass away from the grip axis),
          // so each tool gets a small tool-space offset that seats the fist on
          // the handle. Tuned per item against the held-shots audit.
          const ho = TOOL_HAND_OFFSET[id];
          if (ho) hand.position.y += ho;
          m.add(hand);
          if (id !== 'bow') {
            this.orientToolHand(
              hand, pose, gripZ,
              left ? WRIST_TOOL_L : WRIST_TOOL,
              new THREE.Vector3(0, 0, -1),
            );
          }
          (left ? this.leftArm : this.rightArm).add(m);
        }
      }
    }
    if (armedGun) this.setupArmsForGun(id!);
    this.rebuildArms();
  }

  /**
   * Prepare the animated arms for a gun: pose the arms at the clip's ready
   * frame and (re)create the fire/reload actions. The previous gun's actions
   * are hard-cut (weight 0) so the bones never snap back to the bind pose.
   */
  private setupArmsForGun(id: string): void {
    const mixer = this.armsMixer!;
    const oldFire = this.fireAction;
    const oldReload = this.reloadAction;
    this.fireAction = null;
    this.reloadAction = null;
    // Tier guns reuse the template's proven clips for their weapon class.
    const clipId = CLIP_ALIAS[id] ?? id;
    const fireClip = this.armsClips.get(`${clipId}_fire`);
    const reloadClip = this.armsClips.get(`${clipId}_reload`);
    if (fireClip) {
      const fa = mixer.clipAction(fireClip);
      fa.setLoop(THREE.LoopOnce, 1);
      fa.clampWhenFinished = true;
      fa.reset().play();
      fa.paused = true;
      fa.time = 0;
      fa.setEffectiveWeight(1);
      this.fireAction = fa;
    }
    if (reloadClip) {
      const ra = mixer.clipAction(reloadClip);
      ra.setLoop(THREE.LoopOnce, 1);
      ra.clampWhenFinished = true;
      ra.setEffectiveWeight(0);
      this.reloadAction = ra;
    }
    if (oldFire && oldFire !== this.fireAction) oldFire.setEffectiveWeight(0);
    if (oldReload && oldReload !== this.reloadAction) oldReload.setEffectiveWeight(0);
    // Pose the new clip at its ready frame, then solve the hip framing and
    // the ADS offset that puts this weapon's rear sight on the camera axis.
    mixer.update(0.0001);
    this.adsPos.copy(this.solveAdsPos(id));
    this.hipPos.copy(this.solveHipPos(id));
    this.collectVmMats();
  }

  /** Snapshot every viewmodel material (animated arms + held gun) with its
   *  resting opacity/transparent flags, so the scope fade can dim the whole
   *  rig and restore it exactly on release. Re-collected per gun. */
  private collectVmMats(): void {
    this.vmMats = [];
    const seen = new Set<THREE.Material>();
    const grab = (o: THREE.Object3D | null): void => {
      if (!o) return;
      o.traverse((c) => {
        if (c instanceof THREE.Mesh || c instanceof THREE.SkinnedMesh) {
          const mats = Array.isArray(c.material) ? c.material : [c.material];
          for (const m of mats) {
            if (seen.has(m)) continue;
            seen.add(m);
            this.vmMats.push({ m, op: m.opacity, tr: m.transparent });
          }
        }
      });
    };
    grab(this.armsRoot);
    grab(this.held);
  }

  /** Dim (or restore) the viewmodel by `f` (0 = fully visible, 1 = hidden).
   *  Shared materials are visited once; the muzzle flash is left alone so a
   *  scoped shot still flashes through the lens.
   *
   *  Material safety (review high 11, verified v0.42): the viewmodel mats are
   *  not shared with any world/inventory mesh (scene scan: 0 shared across all
   *  weapons; the inventory renders baked PNG icons, not 3D meshes), so mutating
   *  them here cannot bleed into the world. Toggling `transparent`/`opacity`
   *  needs no `needsUpdate`: three.js reads `material.transparent` fresh each
   *  frame for opaque/transparent sort order and syncs the `opacity` uniform
   *  per-frame, so the fade round-trips pixel-perfectly (verified: 0 max diff). */
  private applyVmFade(f: number): void {
    for (const e of this.vmMats) {
      if (f > 0.001) {
        e.m.transparent = true;
        e.m.opacity = e.op * (1 - f);
      } else if (e.m.transparent !== e.tr || Math.abs(e.m.opacity - e.op) > 1e-4) {
        e.m.transparent = e.tr;
        e.m.opacity = e.op;
      }
    }
  }

  /**
   * ADS offset for a weapon: the arms-root shift that moves the rear sight
   * onto the camera -Z axis. The sight is the eye's reference point; aligning
   * it (not the muzzle) is what makes iron sights and optics read true.
   */
  private solveAdsPos(id: string): THREE.Vector3 {
    const out = new THREE.Vector3();
    const hand = this.armsRoot?.getObjectByName('handR');
    const local = ARM_GUN_LOCAL[id];
    const sightLocal = SIGHT_LOCAL[id];
    if (!hand || !local || !sightLocal) return out;
    // Hand transform in arms-root space (walk the bone chain; independent of
    // where the arms root itself is posed).
    const hm = new THREE.Matrix4();
    let o: THREE.Object3D | null = hand;
    while (o && o !== this.armsRoot) {
      o.updateMatrix();
      hm.premultiply(o.matrix);
      o = o.parent;
    }
    const gm = new THREE.Matrix4().compose(
      new THREE.Vector3(...local.pos),
      new THREE.Quaternion(...local.quat),
      new THREE.Vector3(1, 1, 1),
    );
    const sight = new THREE.Vector3(...sightLocal).applyMatrix4(gm).applyMatrix4(hm);
    // Eye relief: keep the sight plane at a fixed distance so the gun does
    // not fill the screen (and the stock clips behind the near plane).
    const relief = EYE_RELIEF[id] ?? 0.24;
    // Long sight radii (sniper) would push the arms root behind the camera;
    // clamp so the hands stay in front of the near plane.
    const z = Math.max(-0.5, Math.min(0.05, -relief - sight.z));
    out.set(-sight.x, -sight.y, z);
    return out;
  }

  /** A gun-local point in arms-root space at the current ready pose. */
  private gunPoint(id: string, point: [number, number, number]): THREE.Vector3 | null {
    const hand = this.armsRoot?.getObjectByName('handR');
    const local = ARM_GUN_LOCAL[id];
    if (!hand || !local) return null;
    const hm = new THREE.Matrix4();
    let o: THREE.Object3D | null = hand;
    while (o && o !== this.armsRoot) {
      o.updateMatrix();
      hm.premultiply(o.matrix);
      o = o.parent;
    }
    const gm = new THREE.Matrix4().compose(
      new THREE.Vector3(...local.pos),
      new THREE.Quaternion(...local.quat),
      new THREE.Vector3(1, 1, 1),
    );
    return new THREE.Vector3(...point).applyMatrix4(gm).applyMatrix4(hm);
  }

  /** Hip offset: place the muzzle where the class's hip framing expects it. */
  private solveHipPos(id: string): THREE.Vector3 {
    const out = new THREE.Vector3();
    const cls = WEAPON_CLASS[id];
    const spec = cls ? HIP_MUZZLE[cls] : undefined;
    const muzzleLocal = MUZZLE_LOCAL[id];
    if (!spec || !muzzleLocal) return out;
    const muzzle = this.gunPoint(id, muzzleLocal);
    if (!muzzle) return out;
    // The hip pose applies HIP_QUAT to the arms root, so solve
    // P = target - Q*local (ADS is exact because its quat is identity).
    muzzle.applyQuaternion(HIP_QUAT);
    // Screen fraction -> camera-space target at the spec distance.
    const tan = Math.tan((VM_FOV * Math.PI) / 360);
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const tx = spec.ndcX * -spec.z * tan * aspect;
    const ty = spec.ndcY * -spec.z * tan;
    return out.set(tx - muzzle.x, ty - muzzle.y, spec.z - muzzle.z);
  }

  /** Play the fire clip (wired to Weapon.onShot). Auto weapons outpace the
   *  clip, so only restart it once it has finished. */
  playFire(): void {
    const fa = this.fireAction;
    if (!fa || !this.armsRoot?.visible) return;
    if (!fa.isRunning()) {
      fa.reset().play();
      fa.setEffectiveWeight(1);
    }
  }

  /** Play the reload clip, time-scaled to the gameplay reload duration so
   *  the animation finishes exactly when the authoritative timer does. */
  playReload(duration?: number): void {
    const ra = this.reloadAction;
    if (!ra || !this.armsRoot?.visible) return;
    ra.reset().play();
    // Damp the baked clip for classes whose template reload swings the gun
    // oddly (shotgun/sniper) so the hand-authored pose leads. Counterbalance
    // with the idle (fire frame 0) action so the blend stays idle<->reload and
    // never drifts toward the far bind pose.
    const cls = CLIP_ALIAS[this.heldId ?? ''] ?? this.heldId ?? '';
    const w = RELOAD_CLIP_WEIGHT[cls] ?? 1;
    ra.setEffectiveWeight(w);
    const clipDur = ra.getClip().duration;
    ra.timeScale = duration && clipDur > 0 ? clipDur / duration : 1;
    const fa = this.fireAction;
    if (fa) {
      // A shot fired just before the reload may have left the fire clip
      // mid-play; remember where so we can ease it back (review high 9).
      const midFire = fa.time;
      // Re-activate the idle carrier AFTER the reload action so the mixer
      // processes the reload clip first. On the frame the clip finishes, its
      // 'finished' event then swaps the weights before the idle carrier is
      // accumulated, keeping the total weight at 1.0 — otherwise the carrier
      // is processed with its stale reload weight for one frame and the saved
      // bind pose leaks in (a 1-frame gun flicker at reload end).
      fa.stop();
      fa.play();
      fa.paused = true;
      if (midFire > 0.01) {
        // Blend the mid-fire clip back to the ready frame instead of snapping
        // it to frame 0 (review high 9). The ease runs in the update loop.
        this.fireSnapFrom = midFire;
        this.fireSnapT = 1;
      } else {
        // Pin the idle carrier to frame 0 so it counterbalances the damped
        // reload clip (the blend stays idle<->reload, never the bind pose).
        fa.time = 0;
      }
      fa.setEffectiveWeight(1 - w);
    }
  }

  /** Fire the muzzle flash (wired to Weapon.onShot for guns). */
  playMuzzleFlash(): void {
    this.flashT = FLASH_DUR;
    const s = 0.12 + Math.abs(MUZZLE_LOCAL[this.heldId ?? '']?.[2] ?? 0.2) * 0.14;
    this.flashSprite.scale.setScalar(s * (0.85 + Math.random() * 0.3));
    this.flashSprite.material.rotation = Math.random() * Math.PI * 2;
    this.flashSprite.material.opacity = 1;
    this.flashSprite.visible = true;
    this.flashLight.intensity = 3;
  }

  /** Return the arms to the ready (idle) frame. */
  private setArmsIdle(): void {
    const fa = this.fireAction;
    if (!fa) return;
    fa.reset().play();
    fa.paused = true;
    fa.time = 0;
    fa.setEffectiveWeight(1);
    if (this.reloadAction) this.reloadAction.setEffectiveWeight(0);
  }

  /**
   * World-space muzzle position (guns) — the projectile origin.
   * The caller must have updated the camera's matrix world first.
   */
  muzzleWorld(out: THREE.Vector3): boolean {
    if (!this.heldIsGun || !this.held || !this.heldId) return false;
    const ml = MUZZLE_LOCAL[this.heldId];
    if (!ml) return false;
    this.held.updateWorldMatrix(true, false);
    out.set(ml[0], ml[1], ml[2]).applyMatrix4(this.held.matrixWorld);
    return true;
  }

  /**
   * World-space bow nock position (the arrow origin while drawing).
   * The nock rests on the string and is pulled back toward the face.
   */
  bowNockWorld(out: THREE.Vector3, draw: number): boolean {
    if (this.heldId !== 'bow' || !this.held) return false;
    const ud = this.held.userData;
    if (!ud.bow) return false;
    this.held.updateWorldMatrix(true, false);
    out.copy(ud.nockRest as THREE.Vector3).lerp(ud.nockDraw as THREE.Vector3, draw);
    out.applyMatrix4(this.held.matrixWorld);
    return true;
  }

  /**
   * Animate: walk bob, harvest swing, and weapon viewmodel motion
   * (recoil kick, reload dip, ADS blend, sway, bow draw, melee swing).
   * @param harvesting true while the player is actively chopping/mining.
   * @param weapon the held weapon's state machine (null for tools/food).
   */
  update(dt: number, moving: boolean, harvesting: boolean, weapon: Weapon | null, vm?: { speed: number; dYaw: number; dPitch: number }): void {
    const w = weapon && weapon.id === this.heldId ? weapon : null;

    // ---- muzzle flash: short additive burst at the real muzzle -----------
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - dt);
      const k = this.flashT / FLASH_DUR;
      this.flashSprite.material.opacity = k;
      this.flashLight.intensity = k * 3;
      if (this.muzzleWorld(this.v1)) {
        this.group.worldToLocal(this.v1);
        this.flashSprite.position.copy(this.v1);
        this.flashLight.position.copy(this.v1);
      }
      if (this.flashT === 0) {
        this.flashSprite.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    // ---- viewmodel: recoil + ADS + sway ----------------------------------
    // Spring sway (look deltas push a damped spring; ADS stiffens it and
    // scales the response down) and stride-locked bob (phase follows distance
    // travelled, vertical at twice the horizontal frequency) run for every
    // held item, so the viewmodel moves with the player whether a gun or a
    // tool is in hand. The branches below apply the offsets to the right
    // object.
    const ads = w?.ads ?? 0;
    const sw = 13 + 9 * ads;
    const sz = 0.74 + 0.14 * ads;
    const sg = 1 - 0.8 * ads;
    if (vm) {
      this.swayVX += -vm.dYaw * 6 * sg;
      this.swayVY += vm.dPitch * 5 * sg;
    }
    // Fixed substeps keep the spring stable and frame-rate independent.
    const sub = Math.min(8, Math.max(1, Math.ceil(dt / (1 / 240))));
    const h = dt / sub;
    for (let i = 0; i < sub; i++) {
      this.swayVX += (-sw * sw * this.swayX - 2 * sz * sw * this.swayVX) * h;
      this.swayVY += (-sw * sw * this.swayY - 2 * sz * sw * this.swayVY) * h;
      this.swayX = Math.max(-0.34, Math.min(0.34, this.swayX + this.swayVX * h));
      this.swayY = Math.max(-0.34, Math.min(0.34, this.swayY + this.swayVY * h));
    }
    const spd = vm?.speed ?? (moving ? 4 : 0);
    this.bobPhase += ((spd * dt) / 2.9) * Math.PI * 2;
    const bw = Math.min(1.45, spd / 4.4) * (1 - 0.8 * ads);
    const bobX = 0.012 * bw * Math.sin(this.bobPhase);
    const bobY = 0.008 * bw * Math.cos(this.bobPhase * 2);
    const bobRx = 0.004 * bw * Math.cos(this.bobPhase * 2);
    const bobRz = 0.01 * bw * Math.sin(this.bobPhase);

    if (this.heldIsGun && this.armsRoot && this.armsRoot.visible) {
      // Animated arms: the scene root carries the hip<->ADS blend (the
      // template applies it to the root, not the skeleton). Recoil kicks the
      // root back + up; the fire/reload clips animate the bones on top.
      const recoil = w?.recoil ?? 0;
      // Ease a mid-fire clip back to the ready frame (started by playReload).
      // The carrier stays paused; we drive its time directly so the mixer
      // evaluates the fire clip at the eased time each frame.
      if (this.fireSnapT > 0 && this.fireAction) {
        this.fireSnapT = Math.max(0, this.fireSnapT - dt / FIRE_SNAP_DUR);
        // u runs 1 -> 0; u^2 eases the clip back fast at first, settling
        // slowly onto the ready frame (ease-out). Ends exactly at 0.
        const u = this.fireSnapT;
        this.fireAction.time = this.fireSnapFrom * u * u;
      }
      this.armsMixer!.update(dt);
      this.v1.lerpVectors(this.hipPos, this.adsPos, ads);
      this.armsRoot.position.copy(this.v1);
      this.armsRoot.position.z += recoil * 0.055;
      this.armsRoot.position.x += bobX + this.swayX * 0.02;
      this.armsRoot.position.y += bobY + this.swayY * 0.02;
      this.q1.slerpQuaternions(HIP_QUAT, ADS_QUAT, ads);
      this.q2.setFromAxisAngle(X_AXIS, recoil * 0.1);
      this.q1.multiply(this.q2);
      this.q2.setFromEuler(new THREE.Euler(
        this.swayY * 0.25 + bobRx, this.swayX * 0.25, this.swayX * 0.3 + bobRz,
      ));
      this.armsRoot.quaternion.copy(this.q1).multiply(this.q2);
      if (w) {
        w.sway(this.v2);
        this.armsRoot.position.x += this.v2.x;
        this.armsRoot.position.y += this.v2.y;
      }
      // Hand-authored reload pose: a per-class camera-space offset on the
      // viewmodel root (drop toward centre + muzzle-down tilt + roll). The
      // baked clips are near-static for pistol/rifle/smg, so without this the
      // reload reads as nothing. Composes on top of the hip/ADS blend +
      // recoil + sway; the mag-swap beat lands on the ammo transfer (0.72).
      if (w && w.reloading) {
        const pose = reloadPose(RELOAD_ARC[CLIP_ALIAS[w.id] ?? w.id] ?? RELOAD_ARC.rifle, w.reloadPhase);
        this.armsRoot.position.x += pose.px;
        this.armsRoot.position.y += pose.py;
        this.armsRoot.position.z += pose.pz;
        if (pose.rx || pose.ry || pose.rz) {
          this.q2.setFromEuler(new THREE.Euler(pose.rx, pose.ry, pose.rz));
          this.armsRoot.quaternion.premultiply(this.q2);
        }
      }
      // Keep the (hidden) procedural rig at rest.
      this.rig.position.multiplyScalar(0.8);
      this.rig.rotation.x *= 0.8;
      this.rig.rotation.z *= 0.8;
    } else if (this.heldIsGun && w) {
      // Procedural gun (no animated arms): the per-class reload pose.
      const pose = w.reloading
        ? reloadPose(RELOAD_ARC[CLIP_ALIAS[w.id] ?? w.id] ?? RELOAD_ARC.rifle, w.reloadPhase)
        : RELOAD_REST;
      this.rig.position.set(
        w.ads * this.adsShift.x + pose.px,
        w.ads * this.adsShift.y + pose.py,
        w.recoil * 0.055 + pose.pz,
      );
      this.rig.rotation.set(
        w.recoil * 0.1 + pose.rx,
        pose.ry,
        pose.rz,
      );
      w.sway(this.v1);
      this.rig.position.x += this.v1.x;
      this.rig.position.y += this.v1.y;
    } else {
      // Non-gun (melee/bow/tools): sway + bob the rig so the held arm (and the
      // tool parented to it) moves with head turns and walking, like a gun.
      // The follow block below carries this to the arms; the rotation offsets
      // are added after the harvest/melee block so they layer on the swing.
      this.rig.position.set(this.swayX * 0.02, this.swayY * 0.02, 0);
      this.rig.position.x += bobX;
      this.rig.position.y += bobY;
      this.rig.rotation.x *= 0.8;
      this.rig.rotation.z *= 0.8;
    }

    // ---- PiP scope: at full ADS the viewmodel fades out and the scope
    // overlay (Game's third render pass) fades in. The eyebox offset follows
    // the look sway, so turning the head darkens the lens edge (scope shadow).
    // The gun and the lens fade on SEPARATE ramps: the gun finishes earlier
    // (ads 0.25 -> 0.65) than the lens (ads 0.45 -> 1.0), because the ADS
    // position solve is only exact at ads 1 — while the lens is still
    // transparent the gun sits off-centre, and a half-faded gun there reads
    // as a ghost through the lens (review blocker 5). By the time the lens is
    // half in (ads ~0.72) the gun's fade target is already 1.
    {
      const scoped = !!(w && w.scoped);
      const lensTarget = scoped ? smooth(0.45, 1.0, w.ads) : 0;
      const gunTarget = scoped ? smooth(0.25, 0.65, w.ads) : 0;
      this.scopeFade += (lensTarget - this.scopeFade) * Math.min(1, dt * 18);
      if (lensTarget === 0 && this.scopeFade < 0.001) this.scopeFade = 0;
      // The gun lerp runs a touch faster (dt*24) so it reaches its (earlier)
      // target without lagging the lens: by the time the lens is half in the
      // gun's fade is ~0.9+, not a half-ghost.
      this.vmFade += (gunTarget - this.vmFade) * Math.min(1, dt * 24);
      if (gunTarget === 0 && this.vmFade < 0.001) this.vmFade = 0;
      // v0.37 release asymmetry: the gun lerp (dt*24) and the lens lerp
      // (dt*18) run at different rates, so on disengage the gun can become
      // visible while the lens is still opaque and ghost through it. Cap the
      // gun's visibility at the lens's transparency (vmFade >= scopeFade): the
      // gun is never more visible than the lens is clear (review follow-up).
      if (this.vmFade < this.scopeFade) this.vmFade = this.scopeFade;
      this.scopeAmount = this.scopeFade;
      this.applyVmFade(this.vmFade);
      this.scopeEye.set(this.swayX, this.swayY, 0);
    }

    // Arms follow the rig with a lag so the hands stay near the grips.
    const follow = 0.7;
    // One-shot melee swing arc (also drives the thrust extension below).
    // Computed here because the arm position write is absolute every frame.
    let meleeArc: { x: number; z: number; ext: number } | null = null;
    if (!(harvesting && !this.heldIsGun) && w && w.swingT > 0 && w.kind === 'melee') {
      meleeArc = meleeArcRot(
        arcAtContact(MELEE_ARC[w.id] ?? DEFAULT_MELEE_ARC, w.contactTime),
        w.swingT,
      );
    }
    this.rightArm.position.set(
      SHOULDER_R.x + this.rig.position.x * follow,
      SHOULDER_R.y + this.rig.position.y * follow,
      // Thrust/stab: the ext channel moves the whole arm (and the tool
      // parented to it) forward along the view axis at the strike — the
      // spear lunges, the knife jabs (review blocker 2). The motion is along
      // the crosshair ray, so it never moves the tool off the hit line.
      SHOULDER_R.z + this.rig.position.z * follow - (meleeArc ? meleeArc.ext : 0),
    );
    this.leftArm.position.set(
      SHOULDER_L.x + this.rig.position.x * follow,
      SHOULDER_L.y + this.rig.position.y * follow,
      SHOULDER_L.z + this.rig.position.z * follow,
    );

    // ---- right arm: harvest swing / melee whiff / bow draw pull ----------
    if (harvesting && !this.heldIsGun) {
      // Continuous time-based harvest swing (pacing unchanged).
      this.swing += dt * 2.2;
      const s = Math.sin(this.swing * Math.PI);
      this.rightArm.rotation.x = -0.9 * s;
      this.rightArm.rotation.z = 0.25 * s;
    } else if (meleeArc) {
      // One-shot melee swing (whiff or creature hit): a per-weapon arc
      // (MELEE_ARC) so chops, slashes, thrusts and smashes read as distinct
      // silhouettes — fast travel into an early contact, slow recovery. The
      // contact keyframe is pinned to the weapon's contactTime so the strike
      // lands on the same beat the creature hit registers (Interact.tickMelee).
      this.rightArm.rotation.x = meleeArc.x;
      this.rightArm.rotation.z = meleeArc.z;
    } else if (w && w.id === 'bow' && w.drawT > 0) {
      // Draw: the arm pulls the string back slightly.
      this.rightArm.rotation.x = -0.12 * w.drawT;
      this.rightArm.rotation.z = 0;
    } else {
      this.rightArm.rotation.x *= 0.85;
      this.rightArm.rotation.z *= 0.85;
    }

    // ---- bow string + nocked arrow (local to the bow mesh) ---------------
    if (this.heldId === 'bow' && this.held) {
      const ud = this.held.userData;
      if (ud.bow) {
        const draw = w?.drawT ?? 0;
        const tips = ud.tips as THREE.Vector3[];
        const nock = this.v2
          .copy(ud.nockRest as THREE.Vector3)
          .lerp(ud.nockDraw as THREE.Vector3, draw);
        const pos = (ud.string as THREE.Line).geometry.getAttribute(
          'position',
        ) as THREE.BufferAttribute;
        pos.setXYZ(0, tips[0].x, tips[0].y, tips[0].z);
        pos.setXYZ(1, nock.x, nock.y, nock.z);
        pos.setXYZ(2, tips[1].x, tips[1].y, tips[1].z);
        pos.needsUpdate = true;
        const arrow = ud.arrow as THREE.Group;
        arrow.visible = draw > 0.02;
        arrow.position.copy(nock);
      }
    }

    // ---- idle breathing (walk bob is stride-locked on the viewmodel) -----
    if (moving) this.bobT += dt * 7;
    this.group.position.y = 0;
    // Subtle idle sway on the left arm (breathing).
    this.leftArm.rotation.x = Math.sin(this.bobT * 0.5) * 0.008;

    // Non-gun tools: layer the head-turn sway + stride bob rotation on the
    // held arm, on top of the swing arc (or rest). Guns get this on the
    // animated arms above; melee/bow/tools are parented to the procedural
    // arms. The bow is drawn in the left arm, so sway that one too.
    if (!this.heldIsGun) {
      // Damp the layered sway near the melee contact beat: the hit is
      // crosshair-raycast, so at the strike frame the tool must sit where
      // the arc says. At full look sway the rotation moves the hand ~10 cm,
      // which read as a whiff (review blocker 4). The weight ramps 0 -> 1
      // from 0.08 to 0.25 swingT around contactTime.
      let swayW = 1;
      if (w && w.kind === 'melee' && w.swingT > 0) {
        swayW = smooth(0.08, 0.25, Math.abs(w.swingT - w.contactTime));
      }
      // Sway coefficients are identical for tools and guns (0.25 rad/unit
      // rotation, 0.02 m/unit position) but the PIVOT differs: a tool is
      // rotated at the SHOULDER with the head far out on the lever, so its tip
      // swings much further than the grip; a gun is offset at the armsRoot and
      // was measured near its grip. The reported ~29x tip ratio (fireaxe vs
      // rifle) is that lever-arm difference, not a coefficient difference
      // (measured ~2x at the bbox centre: fireaxe 0.061 vs rifle 0.032).
      // Intentional: the tool needs a visible swing sway, the gun stays tight.
      // swayW damps it to 0 at the melee contact beat so the crosshair-raycast
      // strike stays on the arc.
      const rx = (this.swayY * 0.25 + bobRx) * swayW;
      const ry = this.swayX * 0.25 * swayW;
      const rz = (this.swayX * 0.3 + bobRz) * swayW;
      // x/z are set absolutely by the arc/harvest/breathing writes above, so
      // the sway layers on top and resets every frame. y has no other writer,
      // so it must be absolute too — `+=` accumulated the sway into a ~0.95
      // rad roll over one swing and moved the tool ~0.38 m at contact.
      this.rightArm.rotation.x += rx;
      this.rightArm.rotation.y = ry;
      this.rightArm.rotation.z += rz;
      if (this.heldId === 'bow') {
        // Same three channels as the right arm: the left (draw) hand and the
        // bow must move together or the string desyncs from the draw hand.
        this.leftArm.rotation.x += rx;
        this.leftArm.rotation.y = ry;
        this.leftArm.rotation.z += rz;
      }
    }
  }
}
