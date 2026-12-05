import { fbm2, hash2 } from './noise';

/**
 * World model (WORLD.md): a finite Rust-style island world.
 *
 * `generateWorld(seed)` is PURE and DOM-free, so the multiplayer lane can
 * run it on a server. It decides the island layout, the monuments on them
 * and the spawn point ONCE; every other world function (terrain height,
 * chunk contents, vegetation) is a pure function of (x, z, seed) plus this
 * WorldDef, so client and server derive identical worlds.
 *
 * All distances are metres. The world is centred on the origin and spans
 * ±extent; outside the island masks it is deep ocean.
 */

/** Half-size of the world (playable + ocean), metres. */
export const WORLD_EXTENT = 3500;
/** Nominal land radius of the main island (~3.8 km across). */
export const MAIN_ISLAND_RADIUS = 1900;
/** Width of the coastline blend from land to ocean floor. */
export const COAST_BAND = 160;
/** Deep ocean floor height. */
export const OCEAN_FLOOR = -8;

/** Coastline perturbation as a fraction of the nominal radius (±15%). */
export const COAST_VARIATION = 0.15;

export type MonumentKind = 'airdrop_pad' | 'oil_rig' | 'space_center';

export interface IslandDef {
  kind: 'main' | 'satellite';
  /** Centre. */
  x: number;
  z: number;
  /** Nominal land radius (the coastline averages this). */
  radius: number;
  /** Per-island noise salt so islands do not share a coastline shape. */
  salt: number;
}

export interface MonumentDef {
  kind: MonumentKind;
  x: number;
  z: number;
  /** Flat pad radius. */
  radius: number;
  /** Index into `islands`. */
  island: number;
}

export interface WorldDef {
  seed: number;
  /** Half-size of the world. */
  extent: number;
  islands: IslandDef[];
  monuments: MonumentDef[];
  /** Preferred spawn (x, z); the height is resolved from the terrain. */
  spawn: { x: number; z: number };
  oceanFloor: number;
}

/** Pad radius per monument type (metres). */
export function monumentRadius(kind: MonumentKind): number {
  return kind === 'space_center' ? 34 : kind === 'oil_rig' ? 26 : 30;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Coastline radius of an island in a direction: the nominal radius with a
 * low-frequency fBm perturbation (±15%). Sampling on the unit circle keeps
 * the coastline continuous all the way round.
 */
export function islandRadiusAt(isl: IslandDef, angle: number, seed: number): number {
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  const n = fbm2(
    cs * 2.4 + isl.salt * 7.3,
    sn * 2.4 - isl.salt * 3.1,
    (seed ^ 0x1a2b3c) | 0,
    4,
  );
  return isl.radius * (1 + (n - 0.5) * 2 * COAST_VARIATION);
}

/**
 * Land mask of one island in [0, 1]: 1 well inland, 0 in open ocean, a
 * smooth 160 m ramp across the coastline. Cheap far from the coast: the
 * coastline noise is only evaluated inside the ring.
 */
export function islandMaskAt(x: number, z: number, isl: IslandDef, seed: number): number {
  const dx = x - isl.x;
  const dz = z - isl.z;
  const d = Math.hypot(dx, dz);
  const rMax = isl.radius * (1 + COAST_VARIATION);
  if (d > rMax + COAST_BAND * 0.5) return 0;
  if (d < isl.radius * (1 - COAST_VARIATION) - COAST_BAND * 0.5) return 1;
  const r = islandRadiusAt(isl, Math.atan2(dz, dx), seed);
  return 1 - smoothstep(r - COAST_BAND * 0.5, r + COAST_BAND * 0.5, d);
}

/** Combined land mask: the highest of every island's mask. */
export function landMaskAt(x: number, z: number, def: WorldDef): number {
  let m = 0;
  for (const isl of def.islands) {
    const v = islandMaskAt(x, z, isl, def.seed);
    if (v > m) {
      m = v;
      if (m >= 1) return 1;
    }
  }
  return m;
}

/** True when (x, z) is land (mask >= 0.5). */
export function isLand(x: number, z: number, def: WorldDef): boolean {
  return landMaskAt(x, z, def) >= 0.5;
}

/**
 * Deterministic spawn scan: a flat lowland spot on the main island near
 * the centre. Prefers low ground (low base fBm), away from the mountain
 * mask, close in, with a gentle land-mask gradient.
 */
function pickSpawn(def: WorldDef): { x: number; z: number } {
  const main = def.islands[0];
  let best = { x: main.x + main.radius * 0.22, z: main.z };
  let bestScore = -Infinity;
  const seed = def.seed;
  for (let r = 120; r <= main.radius * 0.65; r += 32) {
    const steps = Math.max(16, Math.round((Math.PI * 2 * r) / 48));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const x = main.x + Math.cos(a) * r;
      const z = main.z + Math.sin(a) * r;
      const m = landMaskAt(x, z, def);
      if (m < 0.97) continue;
      const e = 8;
      const gx = landMaskAt(x + e, z, def) - landMaskAt(x - e, z, def);
      const gz = landMaskAt(x, z + e, def) - landMaskAt(x, z - e, def);
      const grad = Math.hypot(gx, gz);
      const mountain = fbm2(x * 0.003 + 137.7, z * 0.003 + 91.3, (seed ^ 0x9e3779b9) | 0, 3);
      const low = fbm2(x * 0.008, z * 0.008, seed, 4);
      const score = -r * 0.0015 - Math.max(0, mountain - 0.42) * 6 - low * 2 - grad * 12;
      if (score > bestScore) {
        bestScore = score;
        best = { x, z };
      }
    }
  }
  return best;
}

/** Generate the whole world definition for a seed. Pure and deterministic. */
export function generateWorld(seed: number): WorldDef {
  const s = seed | 0;
  const islands: IslandDef[] = [
    { kind: 'main', x: 0, z: 0, radius: MAIN_ISLAND_RADIUS, salt: 0 },
  ];

  // 2-4 satellite islands, 2.5-3 km out, each hosting a monument.
  const count = 2 + Math.floor(hash2(7, 11, s) * 3);
  const baseAngle = hash2(3, 5, s) * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const a = baseAngle + (i / count) * Math.PI * 2 + (hash2(i, 17, s) - 0.5) * 0.7;
    const radius = 260 + hash2(i, 29, s) * 340; // 260-600 m (0.5-1.2 km across)
    const want = 2450 + hash2(i, 23, s) * 450; // 2.45-2.9 km from centre
    const dist = Math.min(want, WORLD_EXTENT - radius - 120);
    islands.push({
      kind: 'satellite',
      x: Math.cos(a) * dist,
      z: Math.sin(a) * dist,
      radius,
      salt: i + 1,
    });
  }

  // One monument per satellite (Rust-style island destinations), plus a
  // starter airdrop pad on the main island.
  const kinds: MonumentKind[] = ['oil_rig', 'space_center', 'airdrop_pad'];
  const monuments: MonumentDef[] = [];
  for (let i = 1; i < islands.length; i++) {
    const isl = islands[i];
    const kind = kinds[(i - 1) % kinds.length];
    const a = hash2(i, 41, s) * Math.PI * 2;
    const off = isl.radius * 0.18;
    monuments.push({
      kind,
      x: isl.x + Math.cos(a) * off,
      z: isl.z + Math.sin(a) * off,
      radius: monumentRadius(kind),
      island: i,
    });
  }
  const mainA = hash2(2, 2, s) * Math.PI * 2;
  monuments.push({
    kind: 'airdrop_pad',
    x: Math.cos(mainA) * MAIN_ISLAND_RADIUS * 0.5,
    z: Math.sin(mainA) * MAIN_ISLAND_RADIUS * 0.5,
    radius: monumentRadius('airdrop_pad'),
    island: 0,
  });

  const def: WorldDef = {
    seed: s,
    extent: WORLD_EXTENT,
    islands,
    monuments,
    spawn: { x: 0, z: 0 },
    oceanFloor: OCEAN_FLOOR,
  };
  def.spawn = pickSpawn(def);
  return def;
}

const cache = new Map<number, WorldDef>();

/** Cached WorldDef for a seed (generateWorld is pure, so caching is safe). */
export function worldFor(seed: number): WorldDef {
  const s = seed | 0;
  let d = cache.get(s);
  if (!d) {
    d = generateWorld(s);
    if (cache.size > 16) cache.clear();
    cache.set(s, d);
  }
  return d;
}
