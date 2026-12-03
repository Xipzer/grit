import { fbm2, ridged2 } from './noise';

export const CHUNK = 16;
export const WORLD_HEIGHT = 64;
export const WATER_LEVEL = 12;

/**
 * Terrain height (topmost solid block) at world column (x, z).
 * Rolling hills from fBm, sparse mountain masks, subtle ridged detail.
 */
export function terrainHeight(x: number, z: number, seed: number): number {
  let h = 16 + (fbm2(x * 0.008, z * 0.008, seed, 4) - 0.5) * 30;

  // Mountains: only where a low-frequency mask is high.
  const mask = fbm2(x * 0.003 + 137.7, z * 0.003 + 91.3, (seed ^ 0x9e3779b9) | 0, 3);
  if (mask > 0.55) h += (mask - 0.55) * 90;

  // Small ridged detail so slopes are not perfectly smooth.
  h += ridged2(x * 0.011, z * 0.011, (seed ^ 0x51ab) | 0, 3) * 4;

  return Math.max(2, Math.min(WORLD_HEIGHT - 8, Math.floor(h)));
}
