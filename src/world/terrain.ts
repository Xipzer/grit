import { fbm2, ridged2, hash2 } from './noise';

export const CHUNK = 64; // meters per chunk
export const SEG = 32; // segments per chunk (2 m quads)
export const WATER_LEVEL = 12;
export const MAX_HEIGHT = 56;

export type Biome = 'grass' | 'forest' | 'desert' | 'snow' | 'rock' | 'jungle';

/** Raw heightfield: rolling hills from fBm, a low-frequency mountain mask,
 *  ridged detail. `terrainHeight` adds the monument pads on top. */
function baseHeight(x: number, z: number, seed: number): number {
  let h = 16 + (fbm2(x * 0.008, z * 0.008, seed, 4) - 0.5) * 30;

  // Mountains: only where a low-frequency mask is high.
  const mask = fbm2(x * 0.003 + 137.7, z * 0.003 + 91.3, (seed ^ 0x9e3779b9) | 0, 3);
  if (mask > 0.55) h += (mask - 0.55) * 90;

  // Small ridged detail so slopes are not perfectly smooth.
  h += ridged2(x * 0.011, z * 0.011, (seed ^ 0x51ab) | 0, 3) * 4;

  // Fine rolling detail (breaks up the "smooth plastic" look).
  h += (fbm2(x * 0.04, z * 0.04, (seed ^ 0x77aa) | 0, 2) - 0.5) * 1.3;
  h += (fbm2(x * 0.11, z * 0.11, (seed ^ 0x77bb) | 0, 2) - 0.5) * 0.4;

  return Math.max(2, Math.min(MAX_HEIGHT, h));
}

// ------------------------------------------------------------ monuments
// (roadmap 1.5) One monument per occupied cell of a coarse grid, placed by
// hashes of (cell, seed) so chunks stream consistently. Each monument
// flattens a pad into the heightfield; layouts and loot live in
// monuments.ts.

export const MONUMENT_CELL = 512; // world units between monument slots
export type MonumentType = 'airdrop_pad' | 'oil_rig' | 'space_center';

export interface MonumentSite {
  mx: number;
  mz: number;
  type: MonumentType;
  /** Pad centre (world). */
  x: number;
  z: number;
  /** Flat pad radius; the pad blends back to terrain over the next 10 m. */
  radius: number;
}

export const MONUMENT_BLEND = 10;

/** The monument of a cell, ignoring where (x, z) is: 55% of cells have one. */
export function monumentInCell(mx: number, mz: number, seed: number): MonumentSite | null {
  if (hash2(mx, mz, seed ^ 0x3d1) >= 0.55) return null;
  // Centre sits in the middle half of the cell so pads never straddle cells.
  const x = (mx + 0.25 + 0.5 * hash2(mx, mz, seed ^ 0x3d2)) * MONUMENT_CELL;
  const z = (mz + 0.25 + 0.5 * hash2(mx, mz, seed ^ 0x3d3)) * MONUMENT_CELL;
  const tr = hash2(mx, mz, seed ^ 0x3d4);
  const type: MonumentType = tr < 0.5 ? 'airdrop_pad' : tr < 0.82 ? 'oil_rig' : 'space_center';
  const radius = type === 'space_center' ? 34 : type === 'oil_rig' ? 26 : 30;
  return { mx, mz, type, x, z, radius };
}

/** The monument whose pad (or blend ring) contains (x, z), or null. */
export function monumentSiteAt(x: number, z: number, seed: number): MonumentSite | null {
  const site = monumentInCell(Math.floor(x / MONUMENT_CELL), Math.floor(z / MONUMENT_CELL), seed);
  if (!site) return null;
  const dx = x - site.x, dz = z - site.z;
  const r = site.radius + MONUMENT_BLEND;
  return dx * dx + dz * dz <= r * r ? site : null;
}

/** Loot tier of a monument: 1..3, rising with distance from the origin
 *  (spawn is near the origin). Farther monuments pay better. */
export function monumentTier(site: MonumentSite): number {
  const d = Math.hypot(site.x, site.z);
  return Math.max(1, Math.min(3, 1 + Math.floor(d / 400)));
}

/** Pad heights are a pure function of the site: cached per site. */
const padHeights = new Map<string, number>();

/** Terrain height at a monument's centre (the flat pad height), or null
 *  when the site would sit in the water. */
export function monumentPadHeight(site: MonumentSite, seed: number): number | null {
  const key = `${seed}:${site.mx}:${site.mz}`;
  let h = padHeights.get(key);
  if (h === undefined) {
    h = baseHeight(site.x, site.z, seed);
    if (padHeights.size > 4096) padHeights.clear();
    padHeights.set(key, h);
  }
  return h < WATER_LEVEL + 1.5 ? null : h;
}

/** Flat-pad blend at (x, z): 1 on the pad, easing to 0 across the ring. */
function monumentPad(x: number, z: number, seed: number): { h: number; w: number } | null {
  const site = monumentSiteAt(x, z, seed);
  if (!site) return null;
  const h = monumentPadHeight(site, seed);
  if (h === null) return null;
  const d = Math.hypot(x - site.x, z - site.z);
  if (d <= site.radius) return { h, w: 1 };
  const t = (d - site.radius) / MONUMENT_BLEND;
  return { h, w: 1 - t * t * (3 - 2 * t) };
}

/**
 * Continuous terrain height at (x, z). Pure function of (x, z, seed):
 * the base heightfield with monument pads flattened in.
 */
export function terrainHeight(x: number, z: number, seed: number): number {
  const h = baseHeight(x, z, seed);
  const pad = monumentPad(x, z, seed);
  return pad ? h + (pad.h - h) * pad.w : h;
}

/** Approximate |dh/dx| magnitude (slope) at (x, z). */
export function terrainSlope(x: number, z: number, seed: number): number {
  const e = 1;
  const dx = terrainHeight(x + e, z, seed) - terrainHeight(x - e, z, seed);
  const dz = terrainHeight(x, z + e, seed) - terrainHeight(x, z - e, seed);
  return Math.hypot(dx, dz) / (2 * e);
}

/**
 * Coarse slope: samples the heightfield over ±5 m so high-frequency
 * detail (the fine rolling octaves) does not trip the rock threshold.
 * Used for texture blending and biome selection, where we care about
 * the macro shape of the hill, not the ripples on it.
 */
export function terrainSlopeCoarse(x: number, z: number, seed: number): number {
  const e = 5;
  const dx = terrainHeight(x + e, z, seed) - terrainHeight(x - e, z, seed);
  const dz = terrainHeight(x, z + e, seed) - terrainHeight(x, z - e, seed);
  return Math.hypot(dx, dz) / (2 * e);
}

/** Terrain normal (unit) at (x, z). */
export function terrainNormal(
  x: number, z: number, seed: number,
  out: { x: number; y: number; z: number },
): void {
  const e = 1;
  const dx = terrainHeight(x + e, z, seed) - terrainHeight(x - e, z, seed);
  const dz = terrainHeight(x, z + e, seed) - terrainHeight(x, z - e, seed);
  const inv = 1 / Math.hypot(dx, 2 * e, dz);
  out.x = -dx * inv;
  out.y = 2 * e * inv;
  out.z = -dz * inv;
}

/** Forest density noise in [0, 1) — shared by biomeAt and terrain blending. */
export function forestNoise(x: number, z: number, seed: number): number {
  return fbm2(x * 0.004 + 17.1, z * 0.004 + 9.7, (seed ^ 0xf00d) | 0, 3);
}

/** Humidity noise in [0, 1): the jungle mask (roadmap 1.7). */
export function humidityAt(x: number, z: number, seed: number): number {
  return fbm2(x * 0.0035 + 611.7, z * 0.0035 + 421.3, (seed ^ 0x6a11) | 0, 3);
}

/** Biome at (x, z): elevation + slope + low-frequency masks. */
export function biomeAt(x: number, z: number, seed: number): Biome {
  const h = terrainHeight(x, z, seed);
  if (h > 38) return 'snow';
  // Coarse slope: fine ripples must not flip a hillside to rock.
  const slope = terrainSlopeCoarse(x, z, seed);
  if (slope > 0.95 || h > 44) return 'rock';
  const desert = fbm2(x * 0.002 + 511.3, z * 0.002 + 271.9, (seed ^ 0x51ed) | 0, 2);
  if (desert > 0.62 && h < 28) return 'desert';
  // Jungle: warm, humid lowlands (roadmap 1.7). Keep it off steep rock.
  if (humidityAt(x, z, seed) > 0.58 && h < 34 && slope < 0.7) return 'jungle';
  if (forestNoise(x, z, seed) > 0.56) return 'forest';
  return 'grass';
}

/** True when (x, z) is on a "road" band (loot is placed along roads). */
export function onRoad(x: number, z: number, seed: number): boolean {
  const n = fbm2(x * 0.0015 + 33.7, z * 0.0015 + 71.3, (seed ^ 0xbeef) | 0, 2);
  return Math.abs(n - 0.5) < 0.02;
}
