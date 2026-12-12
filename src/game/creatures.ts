import { radTown } from '../world/radTown';
import { siteGuard } from '../world/diveSite';
import {
  Biome, CHUNK, WATER_LEVEL,
  biomeAt, terrainHeight, terrainSlopeCoarse,
} from '../world/terrain';
import { hash2 } from '../world/noise';

/**
 * Fauna layer (roadmap 1.6): NMS/Star-Citizen-inspired living world.
 * Every biome gets its own species; creatures are loot (meat, hide,
 * bone, gel, DNA). Spawns are a pure function of (chunk, seed) — the
 * same chunk always yields the same animals, which is what a future
 * server-authoritative sim needs.
 *
 * GLB sizes are wildly inconsistent (wolf 14.5 m, pug 0.58 m), so the
 * manager normalizes each proto to `size` meters of world height
 * (wingspan for flyers) at load time.
 */

export interface CreatureDrop {
  id: string;
  min: number;
  max: number;
}

/** Clip names per AI state. Missing = reuse another state's clip. */
export interface SpeciesClips {
  idle?: string;
  move?: string;
  attack?: string;
  death?: string;
  fly?: string;
  swim?: string;
}

export interface Species {
  /** GLB file name under assets/models/creatures/. */
  id: string;
  name: string;
  /** Reuse another species' GLB (id used for the file when omitted). */
  model?: string;
  /** Optional material tint blended into the GLB colour so a reused model
   *  gets its own read without a new asset. */
  tint?: number;
  /** Biomes where this species spawns (water species list all). */
  biome: Biome[];
  /** Lives in water (spawn only below WATER_LEVEL). */
  water?: boolean;
  /** 0 passive-weak, 1 mild, 2 aggressive, 3 apex. */
  tier: 0 | 1 | 2 | 3;
  /** Spawn weight (default: the tier weight). Lower it for swarms or rarities. */
  weight?: number;
  /** Steepest coarse terrain slope this species spawns on (default 0.9).
   *  Sure-footed climbers raise it so rugged biomes are not empty. */
  maxSlope?: number;
  hp: number;
  damage: number;
  /** m/s at full speed. */
  speed: number;
  /** Sight radius (m). */
  aggro: number;
  attackRange: number;
  /** Seconds between attacks. */
  attackInterval: number;
  passive?: boolean;
  nocturnal?: boolean;
  fly?: 'low' | 'high';
  /** Pack size (wolves). */
  pack?: number;
  drops: CreatureDrop[];
  dnaChance: number;
  /** Target world height in meters (wingspan for flyers). */
  size: number;
  /** Hover altitude band (flyers) / swim depth (water). */
  altitude?: [number, number];
  clips: SpeciesClips;
  /** Single-clip species: modulate timeScale instead of swapping clips. */
  mod?: boolean;
  /** Attack clip plays once (bat/dragon); idle = clip held at t=0. */
  attackOnce?: boolean;
}

const TIER_WEIGHT = [40, 30, 20, 8];

/** Where a species' head reads for the headshot region.
 *  'top'   head is the top of the silhouette (humanoids, upright birds) —
 *          a pure height test is correct.
 *  'front' head is at the front of the body (quadrupeds, fish, whales) — the
 *          top of the box is the BACK, so the test must also require the hit
 *          to be forward of centre.
 *  'none'  no head (slime) — never a headshot.
 *  Keep in sync with SPECIES; default 'front' covers the quadruped majority. */
const HEAD_KIND: Record<string, 'top' | 'front' | 'none'> = {
  chick: 'top', bird: 'top', eagle: 'top', skeleton: 'top',
  slime: 'none', dartfrog: 'none',
};
export function headKind(id: string): 'top' | 'front' | 'none' {
  return HEAD_KIND[id] ?? 'front';
}

export const SPECIES: Species[] = [
  // ---- tier 0: passive, weak, everywhere -------------------------------
  {
    id: 'chick', name: 'Chick', biome: ['grass'], tier: 0,
    hp: 8, damage: 2, speed: 2, aggro: 6, attackRange: 1.2, attackInterval: 1.0,
    passive: true,
    drops: [{ id: 'meat', min: 1, max: 2 }, { id: 'feather', min: 1, max: 2 }, { id: 'egg', min: 0, max: 1 }],
    dnaChance: 0.02, size: 0.3,
    clips: { idle: 'ArmatureAction.002' }, mod: true,
  },
  {
    id: 'pug', name: 'Pug', biome: ['grass'], tier: 0,
    hp: 10, damage: 3, speed: 3, aggro: 6, attackRange: 1.3, attackInterval: 1.0,
    passive: true,
    drops: [{ id: 'meat', min: 1, max: 1 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.02, size: 0.35,
    clips: { idle: 'Idle', move: 'Jump' },
  },
  {
    id: 'bird', name: 'Bird', biome: ['grass', 'forest', 'jungle'], tier: 0,
    hp: 8, damage: 2, speed: 2.5, aggro: 5, attackRange: 1.2, attackInterval: 1.0,
    passive: true,
    drops: [{ id: 'meat', min: 1, max: 1 }, { id: 'feather', min: 1, max: 2 }],
    dnaChance: 0.02, size: 0.35,
    clips: { idle: 'ArmatureAction' }, mod: true,
  },
  {
    id: 'fish', name: 'Fish', biome: ['grass', 'forest', 'desert', 'snow', 'rock'], tier: 0,
    water: true,
    hp: 12, damage: 0, speed: 2, aggro: 0, attackRange: 1.5, attackInterval: 1.0,
    passive: true,
    drops: [{ id: 'meat', min: 1, max: 2 }],
    dnaChance: 0.02, size: 0.6, altitude: [0.4, 0.8],
    clips: { idle: 'ArmatureAction', swim: 'ArmatureAction' }, mod: true,
  },

  // ---- tier 1: mild ------------------------------------------------------
  {
    id: 'pig', name: 'Pig', biome: ['grass'], tier: 1,
    hp: 30, damage: 4, speed: 3.5, aggro: 8, attackRange: 1.8, attackInterval: 1.2,
    passive: true,
    drops: [{ id: 'meat', min: 2, max: 3 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.1,
    clips: { idle: 'Idle', move: 'Jump' },
  },
  {
    id: 'sheep', name: 'Sheep', biome: ['grass', 'snow'], tier: 1,
    hp: 35, damage: 4, speed: 3.5, aggro: 8, attackRange: 1.8, attackInterval: 1.2,
    passive: true,
    drops: [{ id: 'meat', min: 2, max: 3 }, { id: 'hide', min: 1, max: 2 }],
    dnaChance: 0.05, size: 1.3,
    clips: { idle: 'Idle', move: 'Jump' },
  },
  {
    id: 'cow', name: 'Cow', biome: ['grass'], tier: 1,
    hp: 60, damage: 8, speed: 3, aggro: 10, attackRange: 2.2, attackInterval: 1.4,
    passive: true,
    drops: [{ id: 'meat', min: 3, max: 4 }, { id: 'hide', min: 1, max: 2 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.6,
    clips: { idle: 'Idle', move: 'Walk', attack: 'Run', death: 'Death' },
  },
  {
    // Herds of two on gentle ground: a wild horse is a find, not a cliff
    // fixture, and a pair reads as a herd you can tame from.
    id: 'horse', name: 'Horse', biome: ['grass', 'snow'], tier: 1,
    pack: 1, maxSlope: 0.5,
    hp: 60, damage: 8, speed: 5, aggro: 10, attackRange: 2.2, attackInterval: 1.4,
    passive: true,
    drops: [{ id: 'meat', min: 3, max: 4 }, { id: 'hide', min: 1, max: 1 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.8,
    clips: { idle: 'Idle', move: 'Walk', attack: 'Run', death: 'Death' },
  },
  {
    // Sure-footed mountain goat: the second tameable mount. Slower than a
    // horse on the flat but it climbs what a horse cannot (see horses.ts).
    id: 'goat', name: 'Mountain Goat', model: 'sheep', tint: 0xd6cdbd, biome: ['rock', 'snow', 'grass'], tier: 1,
    maxSlope: 1.5, pack: 1,
    hp: 30, damage: 3, speed: 3.2, aggro: 7, attackRange: 1.6, attackInterval: 1.2,
    passive: true,
    drops: [{ id: 'meat', min: 1, max: 2 }, { id: 'hide', min: 1, max: 2 }],
    dnaChance: 0.05, size: 1.0,
    clips: { idle: 'Idle', move: 'Jump' },
  },
  {
    id: 'dog', name: 'Dog', biome: ['grass'], tier: 1,
    hp: 40, damage: 6, speed: 4.5, aggro: 12, attackRange: 1.6, attackInterval: 0.9,
    drops: [{ id: 'meat', min: 2, max: 2 }, { id: 'hide', min: 1, max: 1 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 0.6,
    clips: { idle: 'Idle', move: 'Walking', attack: 'Idle' },
  },
  {
    id: 'cat', name: 'Cat', biome: ['grass', 'forest', 'snow', 'jungle'], tier: 1,
    hp: 25, damage: 5, speed: 5, aggro: 10, attackInterval: 0.8, attackRange: 1.4,
    nocturnal: true,
    drops: [{ id: 'meat', min: 1, max: 2 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.05, size: 0.55,
    clips: { idle: 'Idle', move: 'Walking', attack: 'Idle' },
  },
  {
    id: 'redfox', name: 'Red Fox', biome: ['forest', 'desert', 'jungle'], tier: 1,
    hp: 30, damage: 5, speed: 5.5, aggro: 12, attackRange: 1.5, attackInterval: 0.9,
    drops: [{ id: 'meat', min: 1, max: 2 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.05, size: 0.55,
    clips: { idle: 'ArmatureAction' }, mod: true,
  },
  {
    id: 'bat', name: 'Cave Bat', biome: ['forest', 'jungle'], tier: 1,
    hp: 20, damage: 6, speed: 6, aggro: 14, attackRange: 2.0, attackInterval: 1.2,
    nocturnal: true, fly: 'low',
    drops: [{ id: 'meat', min: 1, max: 1 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.5, altitude: [4, 8],
    clips: { idle: 'Bat_Attack', attack: 'Bat_Attack', fly: 'Bat_Attack' },
    attackOnce: true,
  },
  {
    id: 'slime', name: 'Slime', biome: ['desert', 'snow', 'rock'], tier: 1,
    hp: 45, damage: 7, speed: 2.5, aggro: 10, attackRange: 1.8, attackInterval: 1.1,
    drops: [{ id: 'slime_gel', min: 2, max: 3 }],
    dnaChance: 0.05, size: 0.8,
    clips: { idle: 'Slime_Idle', move: 'Slime_Walk', attack: 'Slime_Attack', death: 'Slime_Death' },
  },
  {
    id: 'piranha', name: 'Piranha', biome: ['grass', 'forest', 'jungle'], tier: 1,
    water: true,
    hp: 25, damage: 8, speed: 3, aggro: 6, attackRange: 1.8, attackInterval: 0.8,
    drops: [{ id: 'meat', min: 1, max: 2 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 0.35, altitude: [0.4, 0.8],
    clips: { idle: 'Swimming', swim: 'Swimming', attack: 'Bite' },
  },
  {
    id: 'zebra', name: 'Zebra', biome: ['desert'], tier: 1,
    hp: 55, damage: 8, speed: 5.5, aggro: 10, attackRange: 2.2, attackInterval: 1.4,
    passive: true,
    drops: [{ id: 'meat', min: 3, max: 4 }, { id: 'hide', min: 1, max: 2 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.6,
    clips: { idle: 'Idle', move: 'Walk', attack: 'Run', death: 'Death' },
  },
  {
    id: 'llama', name: 'Llama', biome: ['desert', 'snow'], tier: 1,
    hp: 50, damage: 6, speed: 4, aggro: 10, attackRange: 2.0, attackInterval: 1.3,
    passive: true,
    drops: [{ id: 'meat', min: 2, max: 3 }, { id: 'hide', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.5,
    clips: { idle: 'Idle', move: 'Jump' },
  },
  {
    // Rocky highlands had no grazer: a skittish herd animal that reads as a
    // pale slate bighorn against the dark crags. Reuses the llama GLB with a
    // stone tint and its own size, herd and drops.
    id: 'ibex', name: 'Crag Ibex', model: 'llama', tint: 0xb9c6d6, biome: ['rock'], tier: 1,
    maxSlope: 1.5,
    hp: 45, damage: 6, speed: 4.5, aggro: 9, attackRange: 1.8, attackInterval: 1.3,
    passive: true, pack: 3,
    drops: [{ id: 'meat', min: 2, max: 3 }, { id: 'hide', min: 1, max: 2 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.05, size: 1.35,
    clips: { idle: 'Idle', move: 'Jump' },
  },

  {
    // Jungle understory identity: a bright azure swarm on the slime blob at
    // a fraction of its size. Poison sacs and blowpipe darts are the drop.
    id: 'dartfrog', name: 'Dart Frog', model: 'slime', tint: 0x2ea8d8, biome: ['jungle'], tier: 1,
    weight: 6, pack: 4,
    hp: 8, damage: 4, speed: 4, aggro: 7, attackRange: 1.0, attackInterval: 1.1,
    drops: [{ id: 'slime_gel', min: 1, max: 2 }, { id: 'dart', min: 1, max: 2 }],
    dnaChance: 0.05, size: 0.32,
    clips: { idle: 'Slime_Idle', move: 'Slime_Walk', attack: 'Slime_Attack', death: 'Slime_Death' },
  },

  // ---- tier 2: aggressive ------------------------------------------------
  {
    id: 'wolf', name: 'Wolf', biome: ['forest', 'snow', 'jungle'], tier: 2,
    hp: 80, damage: 12, speed: 7, aggro: 22, attackRange: 2.0, attackInterval: 1.0,
    pack: 3,
    drops: [{ id: 'meat', min: 2, max: 3 }, { id: 'hide', min: 1, max: 2 }, { id: 'bone', min: 1, max: 1 }, { id: 'fragment', min: 1, max: 2 }],
    dnaChance: 0.15, size: 0.9,
    clips: { idle: 'Idle', move: 'Walking', attack: 'Walking' },
  },
  {
    id: 'eagle', name: 'Eagle', biome: ['rock', 'desert'], tier: 2,
    hp: 70, damage: 14, speed: 9, aggro: 25, attackRange: 2.5, attackInterval: 1.6,
    fly: 'high',
    drops: [{ id: 'meat', min: 2, max: 2 }, { id: 'feather', min: 2, max: 3 }, { id: 'bone', min: 1, max: 1 }],
    dnaChance: 0.15, size: 3.0, altitude: [15, 25],
    clips: { idle: 'Idle', fly: 'Flying', attack: 'Flying' },
  },
  {
    id: 'skeleton', name: 'Skeleton', biome: ['rock'], tier: 2,
    hp: 90, damage: 14, speed: 4.5, aggro: 20, attackRange: 1.8, attackInterval: 1.0,
    drops: [{ id: 'bone', min: 2, max: 3 }, { id: 'scrap', min: 1, max: 1 }, { id: 'fragment', min: 1, max: 2 }],
    dnaChance: 0.15, size: 1.8,
    clips: { idle: 'Skeleton_Idle', move: 'Skeleton_Running', attack: 'Skeleton_Attack', death: 'Skeleton_Death' },
  },
  {
    id: 'whale', name: 'Whale', biome: ['grass', 'forest', 'desert', 'snow', 'rock'], tier: 2,
    water: true,
    hp: 300, damage: 25, speed: 4, aggro: 18, attackRange: 6, attackInterval: 2.0,
    passive: true,
    drops: [{ id: 'meat', min: 6, max: 10 }, { id: 'hide', min: 2, max: 3 }, { id: 'bone', min: 2, max: 3 }],
    dnaChance: 0.15, size: 16, altitude: [2, 3],
    clips: { idle: 'ArmatureAction', swim: 'ArmatureAction' }, mod: true,
    weight: 1, // rare: a whale should not be a common shore sighting
  },

  // ---- tier 3: apex -------------------------------------------------------
  {
    id: 'dragon', name: 'Dragon', biome: ['rock'], tier: 3,
    hp: 400, damage: 30, speed: 8, aggro: 40, attackRange: 4, attackInterval: 1.8,
    fly: 'high',
    drops: [{ id: 'meat', min: 4, max: 6 }, { id: 'hide', min: 2, max: 3 }, { id: 'bone', min: 2, max: 2 }, { id: 'fragment', min: 2, max: 4 }],
    dnaChance: 1.0, size: 4.0, altitude: [15, 25],
    clips: { idle: 'Dragon_Attack', attack: 'Dragon_Attack', fly: 'Dragon_Attack' },
    attackOnce: true,
  },
];

export const SPECIES_BY_ID: Record<string, Species> = Object.fromEntries(
  SPECIES.map((s) => [s.id, s]),
);

/** Stable wire index for a species (the snapshot's `aux` byte). */
export const SPECIES_INDEX: Record<string, number> = Object.fromEntries(
  SPECIES.map((s, i) => [s.id, i]),
);

export function speciesAt(index: number): Species | undefined {
  return SPECIES[index];
}

// ---------------------------------------------------------------- spawning

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Spawn {
  species: string;
  guard?: boolean;
  x: number;
  z: number;
}

/**
 * Deterministic spawns for one chunk: 1-2 points on an 8 m subgrid,
 * each filtered by water/slope/biome, tier-weighted species pick.
 * Wolves spawn in packs of 2-3.
 */
export function spawnForChunk(cx: number, cz: number, seed: number): Spawn[] {
  const rng = mulberry32(Math.floor(hash2(cx, cz, seed) * 0xffffffff));
  const out: Spawn[] = [];
  const n = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const x = cx * CHUNK + Math.floor(rng() * 8) * 8 + 4 + rng() * 4;
    const z = cz * CHUNK + Math.floor(rng() * 8) * 8 + 4 + rng() * 4;
    const h = terrainHeight(x, z, seed);
    const inWater = h < WATER_LEVEL - 0.5;
    const slope = inWater ? 0 : terrainSlopeCoarse(x, z, seed);
    const biome = biomeAt(x, z, seed);
    const pool = SPECIES.filter(
      (s) => (s.water ? inWater : !inWater) && s.biome.includes(biome) &&
        (inWater || slope <= (s.maxSlope ?? 0.9)),
    );
    if (pool.length === 0) continue;

    let total = 0;
    for (const s of pool) total += s.weight ?? TIER_WEIGHT[s.tier];
    let r = rng() * total;
    let pick = pool[0];
    for (const s of pool) {
      r -= s.weight ?? TIER_WEIGHT[s.tier];
      if (r <= 0) { pick = s; break; }
    }
    out.push({ species: pick.id, x, z });
    if (pick.pack) {
      const mates = 1 + Math.floor(rng() * pick.pack); // 2-3 total
      for (let m = 0; m < mates; m++) {
        out.push({
          species: pick.id,
          x: x + (rng() - 0.5) * 8,
          z: z + (rng() - 0.5) * 8,
        });
      }
    }
  }
  for (const guard of radTown(seed)?.guards ?? []) {
    if (Math.floor(guard.x / CHUNK) === cx && Math.floor(guard.z / CHUNK) === cz) out.unshift({ ...guard, guard: true });
  }
  const diver = siteGuard(seed);
  if (diver && Math.floor(diver.x / CHUNK) === cx && Math.floor(diver.z / CHUNK) === cz) {
    out.unshift({ species: diver.species, x: diver.x, z: diver.z, guard: true });
  }
  return out;
}
