/**
 * Pure, render-free world generation.
 *
 * Everything here is a deterministic function of (seed, chunk coords): the
 * same code runs in the browser (World wraps it in meshes) and on the
 * multiplayer server (SimWorld wraps it in plain data). No three.js, no DOM.
 *
 * The island world (worldgen) is authoritative: spawn, monument sites and the
 * land mask all come from the WorldDef, so the client and the server generate
 * the identical world from the seed.
 */
import {
  CHUNK, WATER_LEVEL, terrainHeight, terrainSlope, biomeAt, onRoad,
  monumentSites, monumentSiteAt, shoreSandAt,
} from './terrain.ts';
import { worldFor, landMaskAt } from './worldgen.ts';
import { hash2 } from './noise.ts';
import { monumentLayout } from './monuments.ts';
import type { MonumentProp } from './monuments.ts';

export type ObjType =
  | 'tree_oak' | 'tree_pine' | 'stump'
  | 'stone' | 'metal' | 'sulfur' | 'boulder'
  | 'hemp' | 'bush'
  | 'barrel' | 'crate' | 'milcrate' | 'ammo'
  | 'airdrop'
  | 'raft' | 'skiff' | 'motorboat' | 'buggy' | 'motorcycle' | 'minicopter';

export const OBJ_HP: Record<ObjType, number> = {
  tree_oak: 3, tree_pine: 3, stump: 2,
  stone: 3, metal: 4, sulfur: 3, boulder: 5,
  hemp: 2, bush: 1,
  barrel: 1, crate: 1, milcrate: 1, ammo: 1, airdrop: 1,
  raft: 40, skiff: 40, motorboat: 40, buggy: 40, motorcycle: 40, minicopter: 40,
};

export const OBJ_RADIUS: Record<ObjType, number> = {
  tree_oak: 1.3, tree_pine: 1.3, stump: 0.65,
  stone: 0.75, metal: 0.75, sulfur: 0.65, boulder: 1.15,
  hemp: 0.5, bush: 0.75,
  barrel: 0.55, crate: 0.65, milcrate: 0.65, ammo: 0.5, airdrop: 0.9,
  raft: 1.6, skiff: 1.6, motorboat: 1.4, buggy: 1.1, motorcycle: 0.55, minicopter: 1.3,
};

/** A generated object before it is bound to render state. */
export interface RawObject {
  id: string;
  type: ObjType;
  x: number;
  y: number;
  z: number;
  radius: number;
  hp: number;
  maxHp: number;
  scale: number;
  rot: number;
  variant?: string;
}

/** True when every sample of the chunk is below the land mask (open ocean). */
export function chunkIsOcean(seed: number, cx: number, cz: number): boolean {
  const def = worldFor(seed);
  const x0 = cx * CHUNK, z0 = cz * CHUNK;
  for (let i = 0; i <= 2; i++) {
    for (let j = 0; j <= 2; j++) {
      if (landMaskAt(x0 + (i * CHUNK) / 2, z0 + (j * CHUNK) / 2, def) > 0.02) return false;
    }
  }
  return true;
}

/** Every monument prop (structure + loot) inside a chunk's bounds. */
export function monumentPropsInChunk(seed: number, cx: number, cz: number): MonumentProp[] {
  const x0 = cx * CHUNK, z0 = cz * CHUNK;
  const out: MonumentProp[] = [];
  for (const site of monumentSites(seed)) {
    for (const p of monumentLayout(site, seed)) {
      if (p.x < x0 || p.x >= x0 + CHUNK || p.z < z0 || p.z >= z0 + CHUNK) continue;
      out.push(p);
    }
  }
  return out;
}

/**
 * Harvestable/loot objects of one chunk. `objHp` carries saved damage
 * overrides; depleted entries are skipped exactly as before.
 */
export function generateChunkObjects(
  seed: number,
  cx: number,
  cz: number,
  objHp: Record<string, number> = {},
): RawObject[] {
  const objs: RawObject[] = [];
  if (chunkIsOcean(seed, cx, cz)) return objs;

  const push = (type: ObjType, x: number, y: number, z: number, scale: number, rot: number, variant?: string): void => {
    const id = `${cx}:${cz}:${type}:${Math.round(x)}:${Math.round(z)}`;
    const hp = objHp[id];
    if (hp !== undefined && hp <= 0) return; // depleted (saved)
    objs.push({
      id, type, x, y, z,
      radius: OBJ_RADIUS[type],
      hp: hp !== undefined ? hp : OBJ_HP[type],
      maxHp: OBJ_HP[type],
      scale, rot,
      variant,
    });
  };

  for (let i = 0; i < 16; i++) {
    for (let j = 0; j < 16; j++) {
      const wx = cx * CHUNK + i * 4 + 2;
      const wz = cz * CHUNK + j * 4 + 2;
      // Monument plazas stay clear of vegetation and roadside loot; the
      // monument stamps its own props at the end of this method.
      const site = monumentSiteAt(wx, wz, seed);
      if (site && Math.hypot(wx - site.x, wz - site.z) <= site.radius + 2) continue;
      const h = terrainHeight(wx, wz, seed);
      if (h < WATER_LEVEL + 0.5 || shoreSandAt(wx, wz, seed) > 0.5) continue;
      const biome = biomeAt(wx, wz, seed);
      const slope = terrainSlope(wx, wz, seed);

      // Trees.
      let treeP = 0.05;
      if (biome === 'forest') treeP = 0.14;
      else if (biome === 'jungle') treeP = 0.2;
      else if (biome === 'snow') treeP = 0.07;
      else if (biome === 'rock') treeP = 0.01;
      else if (biome === 'desert') treeP = 0; // dead wood, not living trees
      const r = hash2(wx, wz, seed);
      if (r < treeP && slope < 0.8) {
        const pineP = biome === 'snow' ? 0.85 : biome === 'jungle' ? 0.05 : 0.35;
        const type: ObjType = hash2(wx, wz, seed ^ 0x77) < pineP ? 'tree_pine' : 'tree_oak';
        const vr = hash2(wx, wz, seed ^ 0x44);
        let variant: string;
        if (type === 'tree_pine') variant = `pinetree_${1 + Math.floor(vr * 5)}`;
        else if (biome === 'jungle') {
          // Dense broadleaf canopy: willows and birches dominate.
          variant = vr < 0.55
            ? `willow_${1 + Math.floor(hash2(wx, wz, seed ^ 0x46) * 5)}`
            : vr < 0.8
              ? `birchtree_${1 + Math.floor(hash2(wx, wz, seed ^ 0x45) * 5)}`
              : `commontree_${1 + Math.floor(vr * 5)}`;
        }
        else if ((biome === 'grass' || biome === 'forest') && vr > 0.8) variant = `birchtree_${1 + Math.floor(hash2(wx, wz, seed ^ 0x45) * 5)}`;
        else variant = `commontree_${1 + Math.floor(vr * 5)}`;
        // Size variation: 8% saplings (1.5–2.25×), 7% giants (5.7–9.6×,
        // far above the player), the rest 2.1–5.1×. The authored tree models
        // are ~2.5–3.5 m tall, so this puts ordinary oaks at about a house
        // and giants well above the canopy.
        const sr = hash2(wx, wz, seed ^ 0x31);
        const size = sr < 0.08
          ? 1.5 + 0.75 * hash2(wx, wz, seed ^ 0x9d)
          : sr < 0.15
            ? 5.7 + 3.9 * hash2(wx, wz, seed ^ 0x9f)
            : 2.1 + 3.0 * hash2(wx, wz, seed ^ 0x9c);
        push(type, wx, h, wz, size, hash2(wx, wz, seed ^ 0x5d) * Math.PI * 2, variant);
        continue;
      }

      // Stone / metal / sulfur nodes.
      const stoneP = biome === 'rock' ? 0.05 : biome === 'desert' ? 0.012 : biome === 'jungle' ? 0.015 : 0.02;
      if (r >= treeP && r < treeP + stoneP) {
        push('stone', wx, h, wz, 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
        continue;
      }
      if (r >= treeP + stoneP && r < treeP + stoneP + 0.008) {
        push('metal', wx, h, wz, 0.9 + 0.4 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
        continue;
      }
      if (r >= treeP + stoneP + 0.008 && r < treeP + stoneP + 0.014) {
        push('sulfur', wx, h, wz, 0.8 + 0.4 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
        continue;
      }

      // Boulders.
      if (hash2(wx, wz, seed ^ 0xb0) < (biome === 'rock' ? 0.03 : 0.004)) {
        push('boulder', wx, h, wz, 0.9 + 0.6 * hash2(wx, wz, seed ^ 0xb1), hash2(wx, wz, seed ^ 0xb2) * Math.PI * 2);
        continue;
      }

      // Stumps.
      if (hash2(wx, wz, seed ^ 0x57) < 0.008) {
        push('stump', wx, h, wz, 0.9 + 0.3 * hash2(wx, wz, seed ^ 0x58), hash2(wx, wz, seed ^ 0x59) * Math.PI * 2);
        continue;
      }

      // Hemp + bushes (green biomes; the jungle is the lushest).
      if (biome === 'grass' || biome === 'forest' || biome === 'jungle') {
        const lush = biome === 'jungle' ? 1.8 : 1;
        if (hash2(wx, wz, seed ^ 0x1e) < 0.012 * lush) {
          push('hemp', wx, h, wz, 0.9 + 0.3 * hash2(wx, wz, seed ^ 0x1f), hash2(wx, wz, seed ^ 0x1a) * Math.PI * 2);
          continue;
        }
        if (hash2(wx, wz, seed ^ 0x2b) < 0.015 * lush) {
          push('bush', wx, h, wz, 0.9 + 0.4 * hash2(wx, wz, seed ^ 0x2c), hash2(wx, wz, seed ^ 0x2d) * Math.PI * 2);
          continue;
        }
      }

      // Loot along roads.
      if (onRoad(wx, wz, seed) && hash2(wx, wz, seed ^ 0xbeef) < 0.09) {
        const lr = hash2(wx, wz, seed ^ 0xcafe);
        const type: ObjType = lr < 0.4 ? 'barrel' : lr < 0.7 ? 'crate' : lr < 0.9 ? 'milcrate' : 'ammo';
        push(type, wx, h, wz, 0.8 + 0.45 * hash2(wx, wz, seed ^ 0xc0), hash2(wx, wz, seed ^ 0xc1) * Math.PI * 2);
      }
    }
  }

  // Monuments: stamp this chunk's share of every overlapping monument's
  // loot containers.
  for (const p of monumentPropsInChunk(seed, cx, cz)) {
    if (p.kind !== 'loot') continue;
    push(p.type!, p.x, p.y, p.z, p.scale, p.rot);
  }
  return objs;
}

/** Resolve the WorldDef spawn: dry land, gentle slope, not a desert. */
export function findSpawn(seed: number): { x: number; y: number; z: number } {
  const def = worldFor(seed);
  const sx = Math.round(def.spawn.x);
  const sz = Math.round(def.spawn.z);
  const sh = terrainHeight(sx + 0.5, sz + 0.5, seed);
  if (sh >= WATER_LEVEL + 1.5 && sh <= 30 && terrainSlope(sx + 0.5, sz + 0.5, seed) <= 0.5) {
    return { x: sx + 0.5, y: sh + 0.01, z: sz + 0.5 };
  }
  let fallback: { x: number; y: number; z: number } | null = null;
  for (let r = 0; r < 96; r += 4) {
    for (let dx = -r; dx <= r; dx += 4) {
      for (let dz = -r; dz <= r; dz += 4) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const x = sx + dx;
        const z = sz + dz;
        const h = terrainHeight(x, z, seed);
        if (h < WATER_LEVEL + 1.5 || h > 30) continue;
        if (terrainSlope(x, z, seed) > 0.5) continue;
        const biome = biomeAt(x, z, seed);
        const spot = { x: x + 0.5, y: h + 0.01, z: z + 0.5 };
        if (biome === 'grass' || biome === 'forest') return spot;
        if (!fallback) fallback = spot;
      }
    }
  }
  return fallback ?? { x: sx + 0.5, y: terrainHeight(sx + 0.5, sz + 0.5, seed), z: sz + 0.5 };
}
