import { fbm2, ridged2 } from './noise';

export const CHUNK = 64; // meters per chunk
export const SEG = 32; // segments per chunk (2 m quads)
export const WATER_LEVEL = 12;
export const MAX_HEIGHT = 56;

export type Biome = 'grass' | 'forest' | 'desert' | 'snow' | 'rock';

/**
 * Continuous terrain height at (x, z). Pure function of (x, z, seed):
 * rolling hills from fBm, a low-frequency mountain mask, ridged detail.
 */
export function terrainHeight(x: number, z: number, seed: number): number {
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

/** Biome at (x, z): elevation + slope + low-frequency masks. */
export function biomeAt(x: number, z: number, seed: number): Biome {
  const h = terrainHeight(x, z, seed);
  if (h > 38) return 'snow';
  // Coarse slope: fine ripples must not flip a hillside to rock.
  const slope = terrainSlopeCoarse(x, z, seed);
  if (slope > 0.95 || h > 44) return 'rock';
  const desert = fbm2(x * 0.002 + 511.3, z * 0.002 + 271.9, (seed ^ 0x51ed) | 0, 2);
  if (desert > 0.62 && h < 28) return 'desert';
  if (forestNoise(x, z, seed) > 0.56) return 'forest';
  return 'grass';
}

/** True when (x, z) is on a "road" band (loot is placed along roads). */
export function onRoad(x: number, z: number, seed: number): boolean {
  const n = fbm2(x * 0.0015 + 33.7, z * 0.0015 + 71.3, (seed ^ 0xbeef) | 0, 2);
  return Math.abs(n - 0.5) < 0.02;
}
