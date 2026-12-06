import { generationKey, generationVersion } from './generation.ts';
import { hash2 } from './noise.ts';
import { monumentSites, terrainHeight } from './terrain.ts';

export interface Panel {
  x: number; y: number; z: number; w: number; h: number; d: number; color: number;
}
type Socket = { x: number; z: number; type: 'milcrate' | 'ammo' | 'crate' | 'barrel'; manifest?: [string, number] };
interface Annex {
  x: number; z: number; panels: Panel[]; sockets: Socket[];
  guards: { x: number; z: number; species: string }[];
}

let cachedKey: number | undefined;
let cached: Annex | null = null;

/** Authored room footprints with seeded lots, entrances and container sockets.
 * The annex is additive: legacy plaza props/depletion IDs never move. */
export function radTown(seed: number): Annex | null {
  if (generationVersion === 1) return null;
  const key = generationKey(seed);
  if (cachedKey === key) return cached;
  cachedKey = key;
  const site = monumentSites(seed).find(s => s.type === 'space_center');
  if (!site) return cached = null;
  const plan: Annex = { x: site.x, z: site.z, panels: [], sockets: [], guards: [] };
  const turn = Math.floor(hash2(0, 0, seed ^ 0xaba) * 4);
  // Keep one side of the pad open. The other three get a receiving shed,
  // service depot and security archive, each facing the old plaza.
  for (let i = 0; i < 3; i++) {
    const q = (turn + i) % 4;
    const side = hash2(i, 1, seed) < 0.5 ? -1 : 1;
    const pos = (across: number, outward: number) => {
      const a = across * side, b = 25 + outward;
      return { x: site.x + [a, b, -a, -b][q], z: site.z + [b, -a, -b, a][q] };
    };
    const panel = (a: number, b: number, base: number, w: number, h: number, d: number, color: number) => {
      const p = pos(a, b);
      plan.panels.push({ ...p, y: terrainHeight(p.x, p.z, seed) + base, w: q % 2 ? d : w,
        h, d: q % 2 ? w : d, color });
    };
    const ink = [0x587468, 0xa97548, 0x566e88][i];
    panel(0, 3.5, 0, 9, 3.6, 0.45, ink); // rear and side walls
    for (const a of [-4.3, 4.3]) panel(a, 0, 0, 0.4, 3.6, 7, ink);
    panel(0, 0, 3.6, 9.5, 0.3, 7.8, 0x474c50);
    panel(2.2, -3.4, 0, 4.5, i === 2 ? 3.6 : 1.4, 0.5, ink);
    // A waist-high interior partition forces a turn to reach the best crate.
    if (i === 2) panel(-1.6, -0.6, 0, 4.4, 1.6, 0.55, 0xaf914b);
    const socket = (a: number, b: number, type: Socket['type'], manifest?: [string, number]) => plan.sockets.push({ ...pos(a, b), type, manifest });
    const manifest: [string, number] = i === 0 ? ['bandage', 1] : i === 1 ? ['scrap', 2] : ['fragment', 4 + Math.floor(hash2(i, 3, seed) * 5)];
    socket(2.5, 1.7, (['crate', 'barrel', 'milcrate'] as const)[i], manifest);
    socket(hash2(i, 2, seed) < 0.5 ? -2.6 : -1, 2, i === 2 ? 'ammo' : 'crate');
    if (i !== 0) plan.guards.push({ ...pos(-2.4, -5), species: i === 2 ? 'skeleton' : 'wolf' });
  }
  return cached = plan;
}

export function overlapsPanel(p: Panel, x: number, y: number, z: number, half: number, height: number): boolean {
  return y < p.y + p.h && y + height > p.y && Math.abs(x - p.x) < p.w / 2 + half && Math.abs(z - p.z) < p.d / 2 + half;
}

/** Slab intersection, shared by sight/use and projectile traces. */
export function panelHit(p: Panel, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number) {
  let enter = -Infinity, exit = max, face = 0;
  const offsets = [ox - p.x, oy - (p.y + p.h / 2), oz - p.z];
  const sizes = [p.w / 2, p.h / 2, p.d / 2];
  const dirs = [dx, dy, dz];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dirs[i]) < 1e-8) {
      if (Math.abs(offsets[i]) > sizes[i]) return null;
      continue;
    }
    const a = (-sizes[i] - offsets[i]) / dirs[i], b = (sizes[i] - offsets[i]) / dirs[i];
    if (Math.min(a, b) > enter) { enter = Math.min(a, b); face = i; }
    exit = Math.min(exit, Math.max(a, b));
  }
  const dist = Math.max(0, enter);
  if (exit < dist) return null;
  return { dist, nx: face === 0 ? -Math.sign(dx) : 0, ny: face === 1 ? -Math.sign(dy) : 0, nz: face === 2 ? -Math.sign(dz) : 0 };
}
