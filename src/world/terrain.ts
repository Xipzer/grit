import { generationVersion, generationKey } from './generation.ts';
import { fbm2, ridged2 } from './noise';
import {
  worldFor, landMaskAt, MAIN_ISLAND_RADIUS, type MonumentDef, type IslandTheme,
} from './worldgen';
import { wetness } from './hydro';

export const CHUNK = 64; // meters per chunk
export const SEG = 64; // segments per chunk (1 m quads)
export const WATER_LEVEL = 12;
export const MAX_HEIGHT = 56;

export type Biome = 'grass' | 'forest' | 'desert' | 'snow' | 'rock' | 'jungle';
/** Attribute order used by the terrain shader's per-biome family. */
export const BIOME_ORDER: readonly Biome[] = ['grass', 'forest', 'desert', 'snow', 'rock', 'jungle'];

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Raw heightfield: rolling hills from fBm, a low-frequency mountain mask,
 * ridged detail, blended into the ocean floor outside the island mask.
 * `terrainHeight` adds the monument pads on top.
 *
 * Mountains are confined to the central third of the main island, so peaks
 * are always inland and the coast stays a lowland beach.
 */
function baseHeight(x: number, z: number, seed: number): number {
  const def = worldFor(seed);
  const land = landMaskAt(x, z, def);

  // Land height: the original fBm hills.
  let h = 16 + (fbm2(x * 0.008, z * 0.008, seed, 4) - 0.5) * 30;

  // Mountains: a low-frequency mask, faded out toward the coast so peaks
  // only rise in the central third of the main island.
  const dCentre = Math.hypot(x, z);
  const inland = smoothstep(MAIN_ISLAND_RADIUS * 0.62, MAIN_ISLAND_RADIUS * 0.34, dCentre);
  const mask = fbm2(x * 0.003 + 137.7, z * 0.003 + 91.3, (seed ^ 0x9e3779b9) | 0, 3);
  if (mask > 0.55) h += (mask - 0.55) * 90 * inland;

  // Small ridged detail so slopes are not perfectly smooth.
  h += ridged2(x * 0.011, z * 0.011, (seed ^ 0x51ab) | 0, 3) * 4;

  // Fine rolling detail (breaks up the "smooth plastic" look).
  h += (fbm2(x * 0.04, z * 0.04, (seed ^ 0x77aa) | 0, 2) - 0.5) * 1.3;
  h += (fbm2(x * 0.11, z * 0.11, (seed ^ 0x77bb) | 0, 2) - 0.5) * 0.4;

  // Inland ground stays just above the waterline; only the coastline
  // blend (below) takes it under. This keeps spawn and monuments dry.
  h = Math.max(WATER_LEVEL + 1.6, Math.min(MAX_HEIGHT, h));

  // Rivers and lakes: carve the land below the waterline so the ocean
  // plane fills them. `land` keeps the carve on the islands.
  const wet = wetness(x, z, seed) * Math.min(1, land * 1.4);
  if (wet > 0.001) {
    const bed = generationVersion === 1 ? WATER_LEVEL - 1.4 - wet * 2.2 : WATER_LEVEL - 0.6 - wet * 1.4;
    h = h * (1 - wet) + Math.min(h, bed) * wet;
  }

  // Deep ocean floor with gentle relief. Outside the mask this is the
  // whole heightfield; across the coast band it blends into the land.
  const ocean = def.oceanFloor + (fbm2(x * 0.004, z * 0.004, (seed ^ 0x0cea) | 0, 3) - 0.5) * 6;

  // Bias toward land inside the mask so the beach crosses WATER_LEVEL
  // close to the coastline rather than halfway out to sea.
  const t = land * land * (3 - 2 * land);
  let out = ocean + (h - ocean) * t;

  if (generationVersion === 1) return out;

  // Beach plateau: a broad, gentle sand shelf where the coast would
  // otherwise drop straight into the sea. It stops short of fully inland
  // so rivers and lakes are untouched.
  const shoreW = smoothstep(0.6, 0.78, land) * (1 - smoothstep(0.965, 0.995, land));
  if (shoreW > 0) {
    // Blend toward a flat beach shelf: this both fills the shallow water
    // edge and lowers the first rise inland, so the coast is a beach.
    out += (WATER_LEVEL + 0.8 - out) * shoreW;
  }

  // Sandbars: a walkable strip across the gap between every fragment and
  // the main island, so the pieces are always reachable on foot.
  for (const b of def.bridges) {
    const vx = b.bx - b.ax;
    const vz = b.bz - b.az;
    const len2 = vx * vx + vz * vz || 1;
    const wx = x - b.ax;
    const wz = z - b.az;
    const s = Math.max(0, Math.min(1, (wx * vx + wz * vz) / len2));
    const d = Math.hypot(x - (b.ax + vx * s), z - (b.az + vz * s));
    const w = 1 - smoothstep(b.width * 0.5, b.width * 0.5 + 28, d);
    if (w > 0) out += (Math.max(out, WATER_LEVEL + 0.9) - out) * w;
  }
  return out;
}

// ------------------------------------------------------------ monuments
// (roadmap 1.5) One monument per occupied cell of a coarse grid, placed by
// hashes of (cell, seed) so chunks stream consistently. Each monument
// flattens a pad into the heightfield; layouts and loot live in
// monuments.ts.

export type MonumentType = 'airdrop_pad' | 'oil_rig' | 'space_center';

export interface MonumentSite {
  /** Monument index in the world definition. */
  mx: number;
  /** Island index (used only as a cache-key part). */
  mz: number;
  type: MonumentType;
  /** Pad centre (world). */
  x: number;
  z: number;
  /** Flat pad radius; the pad blends back to terrain over the next 10 m. */
  radius: number;
}

export const MONUMENT_BLEND = 10;

const monumentCache = new Map<number, MonumentSite[]>();

/** Every monument in the world, in world-definition order. */
export function monumentSites(seed: number): MonumentSite[] {
  const s = seed | 0;
  const hit = monumentCache.get(generationKey(s));
  if (hit) return hit;
  const def = worldFor(s);
  const sites = def.monuments.map((m: MonumentDef, i: number) => ({
    mx: i,
    mz: m.island,
    type: m.kind,
    x: m.x,
    z: m.z,
    radius: m.radius,
  }));
  monumentCache.set(generationKey(s), sites);
  return sites;
}

/** The monument whose pad (or blend ring) contains (x, z), or null. */
export function monumentSiteAt(x: number, z: number, seed: number): MonumentSite | null {
  for (const site of monumentSites(seed)) {
    const dx = x - site.x, dz = z - site.z;
    const r = site.radius + MONUMENT_BLEND;
    if (dx * dx + dz * dz <= r * r) return site;
  }
  return null;
}

/**
 * Radiation dose per second at a point: 0 outside every field. Each hot site
 * has its own rate, so the space-centre pad (2/s) and the oil rig's sour
 * scale (4/s) read differently. No generation rolls.
 */
export function radiationRateAt(x: number, y: number, z: number, seed: number): number {
  const site = monumentSiteAt(x, z, seed);
  if (!site) return 0;
  const dx = x - site.x, dz = z - site.z;
  if (dx * dx + dz * dz > site.radius * site.radius) return 0;
  if (Math.abs(y - terrainHeight(site.x, site.z, seed)) > 12) return 0;
  if (site.type === 'space_center') return 2;
  if (site.type === 'oil_rig') return 4;
  return 0;
}

/** A bounded hazard: true anywhere the dose rate is non-zero. */
export function inRadiationField(x: number, y: number, z: number, seed: number): boolean {
  return radiationRateAt(x, y, z, seed) > 0;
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
  const key = `${generationKey(seed)}:${site.mx}:${site.mz}`;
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

/** 1 on the coastal beach shelf, 0 inland or offshore: drives sand texture. */
export function shoreSandAt(x: number, z: number, seed: number): number {
  if (generationVersion === 1) return 0;
  const land = landMaskAt(x, z, worldFor(seed));
  return smoothstep(0.55, 0.72, land) * (1 - smoothstep(0.88, 0.98, land));
}

/** Forest density noise in [0, 1) — shared by biomeAt and terrain blending. */
export function forestNoise(x: number, z: number, seed: number): number {
  return fbm2(x * 0.004 + 17.1, z * 0.004 + 9.7, (seed ^ 0xf00d) | 0, 3);
}

const THEME_BIOME: Record<IslandTheme, Biome | null> = {
  temperate: null,
  desert: 'desert',
  snow: 'snow',
  forest: 'forest',
};

/**
 * Biome theme influence at (x, z) in [0, 1]: strong on a themed fragment
 * and around the matching socket on the main island, fading outward. This
 * is what makes the coast near a desert island turn arid too.
 */
export function themeWeightAt(x: number, z: number, seed: number): { biome: Biome; weight: number } | null {
  const def = worldFor(seed);
  let best: { biome: Biome; weight: number } | null = null;
  for (const isl of def.islands) {
    const biome = THEME_BIOME[isl.theme ?? 'temperate'];
    if (!biome) continue;
    const fr = isl.fr ?? isl.radius;
    const cx = isl.x + (isl.bx ?? 0);
    const cz = isl.z + (isl.bz ?? 0);
    const d = Math.hypot(x - cx, z - cz);
    // The fragment itself: themed almost to its coast.
    const wIsland = 1 - smoothstep(fr * 0.9, fr * 1.3, d);
    // The matching bay on the main island: blend the theme into its coast.
    let wSocket = 0;
    if (isl.kind === 'satellite') {
      const ds = Math.hypot(x - (isl.bx ?? 0), z - (isl.bz ?? 0));
      wSocket = 1 - smoothstep((isl.br ?? 0) * 0.5, (isl.br ?? 0) * 2.4, ds);
    }
    const w = Math.max(wIsland, wSocket);
    if (w > 0 && (!best || w > best.weight)) best = { biome, weight: w };
  }
  return best;
}

/** Humidity noise in [0, 1): dithers the jungle zone edge (roadmap 1.7). */
export function humidityAt(x: number, z: number, seed: number): number {
  return fbm2(x * 0.0035 + 611.7, z * 0.0035 + 421.3, (seed ^ 0x6a11) | 0, 3);
}

/** Jungle zone: angular half-width (rad) and radial band (fraction of R). */
export const JUNGLE_HALF_ANGLE = 0.75;
export const JUNGLE_R_IN = 0.42;
export const JUNGLE_R_OUT = 1.1;

const jungleAngles = new Map<number, number>();

/**
 * Bearing (rad) of the jungle zone on the main island: the direction
 * farthest from every fragment's bay, so the jungle never collides with
 * a themed (desert/snow/forest) coast. Pure function of the WorldDef.
 */
export function jungleZoneAngle(seed: number): number {
  let a = jungleAngles.get(generationKey(seed));
  if (a !== undefined) return a;
  const bays = worldFor(seed).islands
    .filter((i) => i.kind === 'satellite')
    .map((i) => Math.atan2(i.bz ?? 0, i.bx ?? 0));
  let best = 0;
  let bestGap = -1;
  for (let k = 0; k < 72; k++) {
    const t = (k / 72) * Math.PI * 2;
    let gap = Math.PI;
    for (const b of bays) {
      const d = Math.abs(Math.atan2(Math.sin(t - b), Math.cos(t - b)));
      gap = Math.min(gap, d);
    }
    if (gap > bestGap + 1e-9) { bestGap = gap; best = t; }
  }
  a = best;
  jungleAngles.set(generationKey(seed), a);
  return a;
}

/**
 * Jungle zone weight in [0, 1] (roadmap 1.7, Valheim-style biome zone):
 * a sector of the main island's humid lowland ring, from the mountain
 * foothills out to the coast, centred on `jungleZoneAngle`. Fragments
 * and open ocean are always 0.
 */
export function jungleZoneAt(x: number, z: number, seed: number): number {
  const R = MAIN_ISLAND_RADIUS;
  const d = Math.hypot(x, z);
  if (d > R * (JUNGLE_R_OUT + 0.1)) return 0;
  const t = jungleZoneAngle(seed);
  const a = Math.atan2(z, x);
  const da = Math.abs(Math.atan2(Math.sin(a - t), Math.cos(a - t)));
  const wa = 1 - smoothstep(JUNGLE_HALF_ANGLE * 0.7, JUNGLE_HALF_ANGLE * 1.15, da);
  const wr = smoothstep(R * (JUNGLE_R_IN - 0.06), R * (JUNGLE_R_IN + 0.06), d)
    * (1 - smoothstep(R * (JUNGLE_R_OUT - 0.08), R * JUNGLE_R_OUT, d));
  return wa * wr;
}

/** Biome at (x, z): island theme, then elevation + slope + low-frequency masks. */
export function biomeAt(x: number, z: number, seed: number, sampledHeight?: number, sampledSlope?: number): Biome {
  const def = worldFor(seed);
  if (landMaskAt(x, z, def) >= 0.5) {
    const theme = themeWeightAt(x, z, seed);
    if (theme) {
      // Dither the boundary so the transition is organic, not a clean arc.
      const dither = (fbm2(x * 0.012, z * 0.012, (seed ^ 0x7e) | 0, 2) - 0.5) * 0.3;
      if (theme.weight + dither > 0.55) return theme.biome;
    }
  }
  const h = sampledHeight ?? terrainHeight(x, z, seed);
  if (h > 38) return 'snow';
  // Coarse slope: fine ripples must not flip a hillside to rock.
  const slope = sampledSlope ?? terrainSlopeCoarse(x, z, seed);
  if (slope > 0.95 || h > 44) return 'rock';
  // Jungle zone (roadmap 1.7): one humid lowland sector of the main
  // island, edge dithered by humidity. Land only, off the steep rock.
  const jz = jungleZoneAt(x, z, seed);
  if (jz > 0 && h > WATER_LEVEL && h < 34 && slope < 0.7 && jz + (humidityAt(x, z, seed) - 0.5) * 0.5 > 0.5) {
    return 'jungle';
  }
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
