/**
 * Reload + fire-cycle choreography as keyframed timelines (phase 0..1 of the
 * gameplay timer, so the animation always ends exactly when Weapon does).
 *
 * Channels:
 *  - `gun`: camera-space offset of the gun on top of its hip pose
 *    [px, py, pz, pitch, yaw, roll] (smoothstep between keys that set it),
 *  - `lh` / `rh`: named hand targets the hand ARRIVES at on that key (the
 *    controller resolves names to live gun-local or camera-space frames, so a
 *    hand follows a moving magazine, pump or bolt),
 *  - `part`: open amount of the gun's moving part (slide / bolt / pump),
 *  - `ev`: one-shot events fired when the phase crosses the key
 *    (magazine grab / drop / stow / new / seat, shell pick / load, jolt).
 *
 * The ammo transfer in Weapon happens at phase 0.72, so every `seat` / last
 * `load` lands just before it.
 */

export type HandTarget =
  | 'grip' | 'cup' | 'pump' | 'mag' | 'magOut' | 'pouch' | 'charge' | 'chargeBack'
  | 'port' | 'bolt' | 'boltBack';

export type ReloadEvent = 'grab' | 'drop' | 'stow' | 'new' | 'seat' | 'shell' | 'load' | 'jolt';

export interface TLKey {
  t: number;
  gun?: [number, number, number, number, number, number];
  lh?: HandTarget;
  rh?: HandTarget;
  part?: number;
  ev?: ReloadEvent;
  /** Left-hand finger preset from this key on. */
  fl?: string;
  fr?: string;
}

const TILT: TLKey['gun'] = [-0.06, 0.075, 0.03, 0.2, 0.22, -0.42];
const TILT_LOW: TLKey['gun'] = [-0.07, 0.065, 0.035, 0.16, 0.26, -0.5];
const ZERO: TLKey['gun'] = [0, 0, 0, 0, 0, 0];

const SINGLE_SHELL_FEED: TLKey[] = [
  { t: 0, gun: ZERO, lh: 'pump', fl: 'foregrip' },
  { t: 0.12, gun: [-0.02, -0.01, 0.02, 0.05, 0.1, -0.55] },
  { t: 0.2, ev: 'shell' },
  { t: 0.24, lh: 'pouch', fl: 'pinch' },
  { t: 0.46, lh: 'port' },
  { t: 0.5, ev: 'load' },
  { t: 0.52, ev: 'jolt' },
];
const EMPTY_PUMP_FINISH: TLKey[] = [
  { t: 0.7, lh: 'pump', fl: 'foregrip', gun: ZERO, part: 0 },
  { t: 0.78, part: 1 },
  { t: 0.86, part: 0, ev: 'jolt' },
  { t: 1, gun: ZERO, lh: 'pump', part: 0 },
];

export const TIMELINES: Record<string, TLKey[]> = {
  // Rifle / SMG tactical: strip the mag into the hand, stow it, fetch a new
  // one, seat it with a slap (round still chambered: no charge).
  mag: [
    { t: 0, gun: ZERO, lh: 'grip', fl: 'foregrip' },
    { t: 0.1, gun: TILT },
    { t: 0.17, lh: 'mag', fl: 'pinch' },
    { t: 0.18, ev: 'grab' },
    { t: 0.3, lh: 'magOut', gun: TILT_LOW },
    { t: 0.43, lh: 'pouch' },
    { t: 0.44, ev: 'stow' },
    { t: 0.48, ev: 'new' },
    { t: 0.58, lh: 'magOut', gun: TILT },
    { t: 0.67, lh: 'mag' },
    { t: 0.675, ev: 'seat' },
    { t: 0.69, gun: [-0.06, 0.09, 0.02, 0.24, 0.22, -0.4] },
    { t: 0.73, gun: TILT, fl: 'foregrip' },
    { t: 0.88, lh: 'grip', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'grip' },
  ],
  // Rifle / SMG empty: the spent mag drops free, new mag from the pouch,
  // seat, then rack the charging handle.
  magEmpty: [
    { t: 0, gun: ZERO, lh: 'grip', fl: 'foregrip' },
    { t: 0.08, gun: TILT },
    { t: 0.12, ev: 'drop' },
    { t: 0.3, lh: 'pouch', fl: 'pinch', gun: TILT_LOW },
    { t: 0.32, ev: 'new' },
    { t: 0.47, lh: 'magOut', gun: TILT },
    { t: 0.56, lh: 'mag' },
    { t: 0.565, ev: 'seat' },
    { t: 0.6, gun: [-0.06, 0.09, 0.02, 0.24, 0.22, -0.4] },
    { t: 0.68, lh: 'charge', fl: 'pinch', gun: [-0.04, 0.01, 0.01, 0.06, 0.2, -0.3] },
    { t: 0.76, lh: 'chargeBack' },
    { t: 0.77, ev: 'jolt' },
    { t: 0.8, lh: 'charge', gun: [-0.03, 0.01, 0.02, 0.04, 0.16, -0.25] },
    { t: 0.93, lh: 'grip', fl: 'foregrip', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'grip' },
  ],
  // Pistol: thumb the release, the mag drops, the support hand brings a new
  // one up into the grip and slaps it home.
  pistol: [
    { t: 0, gun: ZERO, lh: 'cup', fl: 'wrap' },
    { t: 0.1, gun: [-0.03, 0.01, 0.02, 0.05, 0.25, 0.3] },
    { t: 0.14, ev: 'drop' },
    { t: 0.34, lh: 'pouch', fl: 'pinch' },
    { t: 0.36, ev: 'new' },
    { t: 0.52, lh: 'magOut' },
    { t: 0.62, lh: 'mag' },
    { t: 0.625, ev: 'seat' },
    { t: 0.65, gun: [-0.03, 0.02, 0.015, 0.09, 0.25, 0.3] },
    { t: 0.85, lh: 'cup', fl: 'wrap', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'cup' },
  ],
  // Pistol empty: as above, then the slide is released (slide was locked open).
  pistolEmpty: [
    { t: 0, gun: ZERO, lh: 'cup', fl: 'wrap', part: 1 },
    { t: 0.1, gun: [-0.03, 0.01, 0.02, 0.05, 0.25, 0.3] },
    { t: 0.13, ev: 'drop' },
    { t: 0.3, lh: 'pouch', fl: 'pinch' },
    { t: 0.32, ev: 'new' },
    { t: 0.46, lh: 'magOut' },
    { t: 0.55, lh: 'mag', part: 1 },
    { t: 0.555, ev: 'seat' },
    { t: 0.66, lh: 'charge', fl: 'pinch', gun: [-0.07, -0.05, 0.03, 0.22, 0.5, 0.35] },
    { t: 0.72, lh: 'chargeBack', part: 1.15, gun: [-0.06, -0.05, 0.035, 0.24, 0.5, 0.35] },
    { t: 0.74, part: 0, ev: 'jolt' },
    { t: 0.9, lh: 'cup', fl: 'wrap', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'cup', part: 0 },
  ],
  // Pump shotgun: roll the gun to expose the loading port, feed two shells.
  shells: [
    { t: 0, gun: ZERO, lh: 'pump', fl: 'foregrip' },
    { t: 0.1, gun: [-0.02, -0.01, 0.02, 0.05, 0.1, -0.55] },
    { t: 0.17, ev: 'shell' },
    { t: 0.2, lh: 'pouch', fl: 'pinch' },
    { t: 0.34, lh: 'port' },
    { t: 0.36, ev: 'load' },
    { t: 0.38, ev: 'jolt' },
    { t: 0.46, ev: 'shell' },
    { t: 0.49, lh: 'pouch' },
    { t: 0.62, lh: 'port' },
    { t: 0.64, ev: 'load' },
    { t: 0.66, ev: 'jolt' },
    { t: 0.8, lh: 'pump', fl: 'foregrip', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'pump' },
  ],
  // One shell short: a single feed, then back onto the pump.
  shells1: [
    ...SINGLE_SHELL_FEED,
    { t: 0.78, lh: 'pump', fl: 'foregrip', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'pump' },
  ],
  shells1Empty: [...SINGLE_SHELL_FEED, ...EMPTY_PUMP_FINISH],
  shellsEmpty: [
    { t: 0, gun: ZERO, lh: 'pump', fl: 'foregrip', part: 0 },
    { t: 0.08, gun: [-0.02, -0.01, 0.02, 0.05, 0.1, -0.55] },
    { t: 0.14, ev: 'shell' },
    { t: 0.17, lh: 'pouch', fl: 'pinch' },
    { t: 0.29, lh: 'port' },
    { t: 0.31, ev: 'load' },
    { t: 0.33, ev: 'jolt' },
    { t: 0.4, ev: 'shell' },
    { t: 0.43, lh: 'pouch' },
    { t: 0.55, lh: 'port' },
    { t: 0.57, ev: 'load' },
    { t: 0.59, ev: 'jolt' },
    ...EMPTY_PUMP_FINISH,
  ],
  // Bolt-action: lift + pull the bolt, thumb rounds in through the top,
  // close the bolt.
  bolt: [
    { t: 0, gun: ZERO, lh: 'grip', rh: 'grip', fl: 'foregrip', fr: 'trigger', part: 0 },
    { t: 0.08, gun: [-0.015, 0.0, 0.02, 0.02, 0.1, 0.25] },
    { t: 0.1, rh: 'bolt', fr: 'pinch' },
    { t: 0.2, rh: 'boltBack', part: 1 },
    { t: 0.24, ev: 'shell' },
    { t: 0.3, lh: 'pouch', fl: 'pinch', gun: [-0.05, -0.01, 0.04, 0.1, 0.2, -0.45] },
    { t: 0.46, lh: 'port' },
    { t: 0.5, ev: 'load' },
    { t: 0.52, ev: 'jolt' },
    { t: 0.66, lh: 'grip', fl: 'foregrip', gun: [-0.015, 0.0, 0.02, 0.02, 0.1, 0.25] },
    { t: 0.72, rh: 'bolt', part: 0 },
    { t: 0.74, ev: 'jolt' },
    { t: 0.86, rh: 'grip', fr: 'trigger', gun: ZERO },
    { t: 1, gun: ZERO, lh: 'grip', rh: 'grip', part: 0 },
  ],
};

/** Per-shot mechanical cycles: duration (s) + timeline over that duration. */
export const CYCLES: Record<string, { dur: number; keys: TLKey[] }> = {
  slide: { dur: 0.09, keys: [{ t: 0, part: 0 }, { t: 0.35, part: 1 }, { t: 1, part: 0 }] },
  pump: {
    dur: 0.62,
    keys: [
      { t: 0, part: 0, lh: 'pump', gun: [0, 0, 0, 0, 0, 0] },
      { t: 0.22, part: 0 },
      { t: 0.45, part: 1, gun: [0, -0.01, 0.01, -0.03, 0, -0.05] },
      { t: 0.46, ev: 'jolt' },
      { t: 0.72, part: 0, gun: [0, 0, 0, 0, 0, 0] },
      { t: 1, part: 0 },
    ],
  },
  bolt: {
    dur: 0.95,
    keys: [
      { t: 0, rh: 'grip', part: 0, fr: 'trigger', gun: [0, 0, 0, 0, 0, 0] },
      { t: 0.18, rh: 'bolt', fr: 'pinch', gun: [-0.01, 0, 0.01, 0.01, 0.06, 0.12] },
      { t: 0.38, rh: 'boltBack', part: 1 },
      { t: 0.39, ev: 'jolt' },
      { t: 0.58, rh: 'bolt', part: 0 },
      { t: 0.85, rh: 'grip', fr: 'trigger', gun: [0, 0, 0, 0, 0, 0] },
      { t: 1, rh: 'grip' },
    ],
  },
};

const smooth = (u: number): number => u * u * (3 - 2 * u);

/** Sample the `gun` and `part` channels at phase t. */
export function sampleChannel(keys: TLKey[], t: number, ch: 'gun' | 'part'): number[] | null {
  let prev: TLKey | null = null;
  let next: TLKey | null = null;
  for (const k of keys) {
    if (k[ch] === undefined) continue;
    if (k.t <= t) prev = k;
    else {
      next = k;
      break;
    }
  }
  const val = (k: TLKey): number[] => (ch === 'gun' ? (k.gun as number[]) : [k.part as number]);
  if (!prev && !next) return null;
  if (!prev) return val(next!);
  if (!next) return val(prev);
  const u = smooth((t - prev.t) / (next.t - prev.t));
  const a = val(prev), b = val(next);
  return a.map((x, i) => x + (b[i] - x) * u);
}

/** The hand-target segment at phase t: from-target, to-target and blend. */
export function sampleHand(keys: TLKey[], t: number, ch: 'lh' | 'rh'): { a: HandTarget; b: HandTarget; u: number } | null {
  let prev: TLKey | null = null;
  let next: TLKey | null = null;
  for (const k of keys) {
    if (k[ch] === undefined) continue;
    if (k.t <= t) prev = k;
    else {
      next = k;
      break;
    }
  }
  if (!prev && !next) return null;
  if (!prev) return { a: next![ch]!, b: next![ch]!, u: 1 };
  if (!next) return { a: prev[ch]!, b: prev[ch]!, u: 1 };
  return { a: prev[ch]!, b: next[ch]!, u: smooth((t - prev.t) / (next.t - prev.t)) };
}

/** Latest finger preset set at or before t. */
export function sampleFingers(keys: TLKey[], t: number, ch: 'fl' | 'fr'): string | null {
  let out: string | null = null;
  for (const k of keys) if (k[ch] !== undefined && k.t <= t) out = k[ch]!;
  return out;
}
