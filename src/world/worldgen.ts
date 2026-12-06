import { generationVersion, generationKey } from './generation.ts';
import { fbm2, hash2 } from './noise';
import { wetness } from './hydro';

/**
 * World model (WORLD.md): one large, diverse island that was broken into
 * pieces and spread apart.
 *
 * `generateWorld(seed)` is PURE and DOM-free, so the multiplayer lane can
 * run it on a server. It decides the island layout, the monuments on them
 * and the spawn point ONCE; every other world function (terrain height,
 * chunk contents, vegetation) is a pure function of (x, z, seed) plus this
 * WorldDef, so client and server derive identical worlds.
 *
 * The parent island is generated first. 2-4 "bites" are then taken out of
 * it near the coast and translated outward: the main island keeps the
 * matching bay, and each fragment carries the same coastline and terrain
 * as the piece it broke from. All distances are metres.
 */

/** Half-size of the world (playable + ocean), metres. */
export const WORLD_EXTENT = 9500;
/** Nominal land radius of the parent island (~4.6 km across). */
export const MAIN_ISLAND_RADIUS = 2300;
/** Width of the coastline blend from land to ocean floor. */
function coastBand(): number { return generationVersion === 1 ? 160 : 380; }
/** Deep ocean floor height. */
export const OCEAN_FLOOR = -8;

/** Coastline perturbation as a fraction of the nominal radius (±15%). */
export const COAST_VARIATION = 0.15;

export type MonumentKind = 'airdrop_pad' | 'oil_rig' | 'space_center';

/** Biome theme of a piece. `temperate` leaves the natural biome mix. */
export type IslandTheme = 'temperate' | 'desert' | 'snow' | 'forest';

export interface IslandDef {
  kind: 'main' | 'satellite';
  /** World translation of this piece (main = 0). */
  x: number;
  z: number;
  /** Main: parent radius. Satellite: fragment land radius. */
  radius: number;
  /** Per-piece noise salt for the bite edge. */
  salt: number;
  /** Satellite only: the parent-space bite centre it broke from. */
  bx?: number;
  bz?: number;
  /** Socket radius removed from the main island. */
  br?: number;
  /** Fragment land radius (larger than the socket). */
  fr?: number;
  /** Biome theme of this piece (fragments are themed, main is temperate). */
  theme?: IslandTheme;
}

export interface BridgeDef {
  /** Sandbar from the main island (a) to a fragment (b). */
  ax: number; az: number; bx: number; bz: number; width: number;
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
  /** Walkable sandbars connecting each fragment back to the main island. */
  bridges: BridgeDef[];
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

/** The parent island the pieces came from. */
const PARENT: IslandDef = {
  kind: 'main', x: 0, z: 0, radius: MAIN_ISLAND_RADIUS, salt: 0,
};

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

/** Land mask of the parent island in [0, 1]. */
export function parentMaskAt(x: number, z: number, seed: number): number {
  const d = Math.hypot(x, z);
  const rMax = MAIN_ISLAND_RADIUS * (1 + COAST_VARIATION);
  if (d > rMax + coastBand() * 0.5) return 0;
  if (d < MAIN_ISLAND_RADIUS * (1 - COAST_VARIATION) - coastBand() * 0.5) return 1;
  const r = islandRadiusAt(PARENT, Math.atan2(z, x), seed);
  return 1 - smoothstep(r - coastBand() * 0.5, r + coastBand() * 0.5, d);
}

/** Noisy radius of a bite (the fracture line), ±12%. */
function biteRadiusAt(isl: IslandDef, qx: number, qz: number, seed: number): number {
  const a = Math.atan2(qz - (isl.bz ?? 0), qx - (isl.bx ?? 0));
  const n = fbm2(
    Math.cos(a) * 1.7 + isl.salt * 5.1,
    Math.sin(a) * 1.7 - isl.salt * 2.3,
    (seed ^ 0xb17e) | 0,
    3,
  );
  return (isl.br ?? 0) * (1 + (n - 0.5) * 1.1); // ±55%: a ragged socket
}

/** Noisy fragment boundary radius (±25%): a natural, lobed island edge. */
function fragmentRadiusAt(isl: IslandDef, qx: number, qz: number, seed: number): number {
  const a = Math.atan2(qz - (isl.bz ?? 0), qx - (isl.bx ?? 0));
  const n = fbm2(
    Math.cos(a) * 2.1 + isl.salt * 3.7,
    Math.sin(a) * 2.1 - isl.salt * 6.1,
    (seed ^ 0xf00d) | 0,
    4,
  );
  return (isl.fr ?? isl.radius) * (1 + (n - 0.5) * 0.9); // ±45%
}

/** Mask of a bite in parent space: 1 inside the fracture, 0 outside. */
export function biteMaskAt(x: number, z: number, isl: IslandDef, seed: number): number {
  if (isl.kind !== 'satellite') return 0;
  const d = Math.hypot(x - (isl.bx ?? 0), z - (isl.bz ?? 0));
  if (d > (isl.br ?? 0) * 1.3 + 80) return 0;
  const r = biteRadiusAt(isl, x, z, seed);
  return 1 - smoothstep(r - 60, r + 60, d);
}

/**
 * Land mask of one piece in WORLD space. The main island keeps the parent
 * land minus every bite; a satellite is its bite region translated away.
 */
export function islandMaskAt(x: number, z: number, isl: IslandDef, def: WorldDef): number {
  const seed = def.seed;
  if (isl.kind === 'main') {
    let m = parentMaskAt(x, z, seed);
    if (m <= 0) return 0;
    for (const s of def.islands) {
      if (s.kind !== 'satellite') continue;
      m *= 1 - biteMaskAt(x, z, s, seed);
      if (m <= 0) return 0;
    }
    return m;
  }
  const qx = x - isl.x;
  const qz = z - isl.z;
  const fr = isl.fr ?? isl.radius;
  const d = Math.hypot(qx - (isl.bx ?? 0), qz - (isl.bz ?? 0));
  if (d > fr * 1.5 + coastBand()) return 0;
  const r = fragmentRadiusAt(isl, qx, qz, seed);
  const disc = 1 - smoothstep(r - 80, r + 80, d);
  if (disc <= 0) return 0;
  return parentMaskAt(qx, qz, seed) * disc;
}

/** Combined land mask: the highest of every piece's mask. */
export function landMaskAt(x: number, z: number, def: WorldDef): number {
  let m = 0;
  for (const isl of def.islands) {
    const v = islandMaskAt(x, z, isl, def);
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

/** Index of the nearest Voronoi-ish piece is not needed: pieces are
 *  explicit. This helper is the main island's dry-land predicate. */
function dryLand(x: number, z: number, def: WorldDef): boolean {
  return landMaskAt(x, z, def) >= 0.97 && wetness(x, z, def.seed) < 0.05;
}

/**
 * Deterministic spawn scan: a flat lowland spot on the main island near
 * the centre, away from rivers/lakes and the mountain mask.
 */
function pickSpawn(def: WorldDef): { x: number; z: number } {
  let best = { x: MAIN_ISLAND_RADIUS * 0.2, z: 0 };
  let bestScore = -Infinity;
  const seed = def.seed;
  for (let r = 120; r <= MAIN_ISLAND_RADIUS * 0.6; r += 32) {
    const steps = Math.max(16, Math.round((Math.PI * 2 * r) / 48));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (!dryLand(x, z, def)) continue;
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

/** Pick a dry, on-land point inside a fragment's bite (parent space). */
function pickFragmentSite(isl: IslandDef, seed: number): { x: number; z: number } {
  const bx = isl.bx ?? 0;
  const bz = isl.bz ?? 0;
  const br = isl.br ?? 0;
  const fr = isl.fr ?? br;
  let best = { x: bx, z: bz };
  let bestScore = -Infinity;
  const legacy = generationVersion === 1;
  for (let rr = 0; rr <= fr * (legacy ? 0.5 : 0.8); rr += legacy ? 24 : 20) {
    const steps = rr === 0 ? 1 : Math.max(legacy ? 8 : 10, Math.round((Math.PI * 2 * rr) / (legacy ? 40 : 36)));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const qx = bx + Math.cos(a) * rr;
      const qz = bz + Math.sin(a) * rr;
      const pm = parentMaskAt(qx, qz, seed);
      if (pm < (legacy ? 0.95 : 0.85)) continue;
      const wx = qx + isl.x;
      const wz = qz + isl.z;
      // Prefer dry, solid land: rivers/lakes are penalised, not banned, so
      // a fragment always yields a site even if it is very wet.
      const wet = Math.max(wetness(qx, qz, seed), wetness(wx, wz, seed));
      if (legacy && (wet > 0.05 || Math.hypot(qx - bx, qz - bz) > fr * 0.55)) continue;
      const score = legacy ? pm - rr * 0.0005 : pm - wet * 8 - rr * 0.0004;
      if (score > bestScore) {
        bestScore = score;
        best = { x: qx, z: qz };
      }
    }
  }
  return { x: best.x + isl.x, z: best.z + isl.z };
}

/** Generate the whole world definition for a seed. Pure and deterministic. */
export function generateWorld(seed: number): WorldDef {
  const s = seed | 0;
  const islands: IslandDef[] = [
    { kind: 'main', x: 0, z: 0, radius: MAIN_ISLAND_RADIUS, salt: 0, theme: 'temperate' },
  ];
  const bridges: BridgeDef[] = [];

  // 2-4 fragments bitten out of the parent and pushed outward.
  const count = 2 + Math.floor(hash2(7, 11, s) * 3);
  const baseAngle = hash2(3, 5, s) * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const a = baseAngle + (i / count) * Math.PI * 2 + (hash2(i, 17, s) - 0.5) * 0.6;
    const br = 350 + hash2(i, 29, s) * 300; // socket radius
    // Fragment radius: 1000-2250 (variable, order preserved by the hash).
    const fr = (800 + hash2(i, 37, s) * 1000) * 1.25;
    const bc = 1900 + hash2(i, 31, s) * 200; // socket breaches the coast (a bay)
    const bx = Math.cos(a) * bc;
    const bz = Math.sin(a) * bc;
    // Push the fragment just offshore: its inner edge clears the socket by
    // a small gap, so it reads as the piece that broke out of the bay.
    const gap = 300 + hash2(i, 23, s) * 400;
    const d = br + fr + gap;
    // A sandbar across the gap: from the bay's outer edge to the fragment.
    const r0 = bc + br - 30;
    const r1 = bc + br + gap + 30;
    if (generationVersion === 2) bridges.push({
      ax: Math.cos(a) * r0, az: Math.sin(a) * r0,
      bx: Math.cos(a) * r1, bz: Math.sin(a) * r1,
      width: 22 + hash2(i, 53, s) * 12,
    });
    islands.push({
      kind: 'satellite',
      x: Math.cos(a) * d,
      z: Math.sin(a) * d,
      radius: fr,
      salt: i + 1,
      bx, bz, br, fr,
      // Guarantee a desert and a snow island when there are two fragments.
      theme: i === 1 ? 'desert' : i === 2 ? 'snow' : i % 2 === 1 ? 'forest' : 'desert',
    });
  }

  // One monument per fragment, plus a starter pad on the main island.
  const kinds: MonumentKind[] = ['oil_rig', 'space_center', 'airdrop_pad'];
  const monuments: MonumentDef[] = [];
  for (let i = 1; i < islands.length; i++) {
    const isl = islands[i];
    const kind = kinds[(i - 1) % kinds.length];
    const site = pickFragmentSite(isl, s);
    monuments.push({ kind, x: site.x, z: site.z, radius: monumentRadius(kind), island: i });
  }

  const def: WorldDef = {
    seed: s,
    extent: WORLD_EXTENT,
    islands,
    monuments,
    bridges,
    spawn: { x: 0, z: 0 },
    oceanFloor: OCEAN_FLOOR,
  };
  // Main-island starter pad: a dry point at ~half radius, outside bites.
  const mainA = hash2(2, 2, s) * Math.PI * 2;
  let pad = { x: Math.cos(mainA) * MAIN_ISLAND_RADIUS * 0.5, z: Math.sin(mainA) * MAIN_ISLAND_RADIUS * 0.5 };
  for (let r = MAIN_ISLAND_RADIUS * 0.35; r <= MAIN_ISLAND_RADIUS * 0.6; r += 40) {
    let found = false;
    for (let k = 0; k < 24; k++) {
      const a = mainA + (k / 24) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (!dryLand(x, z, def)) continue;
      pad = { x, z };
      found = true;
      break;
    }
    if (found) break;
  }
  monuments.push({
    kind: 'airdrop_pad',
    x: pad.x,
    z: pad.z,
    radius: monumentRadius('airdrop_pad'),
    island: 0,
  });

  def.spawn = pickSpawn(def);
  return def;
}

const cache = new Map<number, WorldDef>();

/** Cached WorldDef for a seed (generateWorld is pure, so caching is safe). */
export function worldFor(seed: number): WorldDef {
  const s = seed | 0;
  const key = generationKey(s);
  let d = cache.get(key);
  if (!d) {
    d = generateWorld(s);
    if (cache.size > 16) cache.clear();
    cache.set(key, d);
  }
  return d;
}
