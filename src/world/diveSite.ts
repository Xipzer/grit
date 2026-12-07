import { hash2 } from './noise';
import { generationVersion } from './generation';
import { MAIN_ISLAND_RADIUS, worldFor, landMaskAt } from './worldgen';
import { CHUNK, terrainHeight, WATER_LEVEL } from './terrain';

export interface DiveSite { id: string; x: number; y: number; z: number; cx: number; cz: number }

/** Seabed predator at the survey cache (generation 2 only). */
export function siteGuard(seed: number): { x: number; y: number; z: number; species: string } | null {
  const s = diveSite(seed);
  return s && { x: s.x + 4, y: s.y + 1, z: s.z, species: 'piranha' };
}

/** One mooring just offshore. Start on dry coast, then look beyond the
 * skiff's shallows for a short open-water approach and a reachable bed. */
export function diveSite(seed: number): DiveSite | null {
  if (generationVersion === 1) return null;
  const world = worldFor(seed);
  const phase = hash2(17, 31, seed) * Math.PI * 2;
  for (let i = 0; i < 32; i++) {
    const angle = phase + i * (Math.PI * 2 / 32);
    const dx = Math.cos(angle), dz = Math.sin(angle);
    let lastDry = -Infinity, clear = 0;
    for (let r = MAIN_ISLAND_RADIUS * 0.65; r < MAIN_ISLAND_RADIUS * 1.4; r += 6) {
      const x = Math.round(dx * r), z = Math.round(dz * r);
      const y = terrainHeight(x, z, seed);
      if (y >= WATER_LEVEL) lastDry = r;
      clear = y < WATER_LEVEL - 2 ? clear + 6 : 0;
      if (r - lastDry > 180 || clear < 48 || landMaskAt(x,z,world) > 0.25 ||
          y > WATER_LEVEL - 12 || y < -10) continue;
      const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
      return { id: `${cx}:${cz}:dive-cache:${x}:${z}`, x, y, z, cx, cz };
    }
  }
  return null;
}
