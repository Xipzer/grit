import { generationVersion } from './generation.ts';
import { fbm2 } from './noise';

/**
 * Inland water (rivers and lakes), pure and shared by the terrain and the
 * world generator so spawn/monument placement can avoid it.
 *
 * Both use low-frequency fBm:
 *  - rivers follow the zero contour of a noise field (a branching network)
 *  - lakes are broad basins where another field is high
 *
 * `wetness` is 0 (dry) .. 1 (deep water). `terrain.ts` carves the ground
 * below WATER_LEVEL by it, so the single ocean plane also fills them.
 */

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** River strength in [0, 1]: 1 on the channel, 0 away from it. */
export function riverStrength(x: number, z: number, seed: number): number {
  const n = fbm2(x * 0.0011 + 13.1, z * 0.0011 + 7.9, (seed ^ 0x51a7e) | 0, 4);
  const d = Math.abs(n - 0.5);
  if (generationVersion === 1) return 1 - smoothstep(0.003, 0.016, d);
  return 1 - smoothstep(0.006, 0.032, d);
}

/** Lake basin mask in [0, 1]. */
export function lakeMask(x: number, z: number, seed: number): number {
  const n = fbm2(x * 0.0007 + 5.3, z * 0.0007 + 9.1, (seed ^ 0x1a4e) | 0, 3);
  if (generationVersion === 1) return smoothstep(0.66, 0.73, n);
  return smoothstep(0.63, 0.76, n);
}

/** Combined inland wetness in [0, 1]. */
export function wetness(x: number, z: number, seed: number): number {
  return Math.max(riverStrength(x, z, seed), lakeMask(x, z, seed));
}
