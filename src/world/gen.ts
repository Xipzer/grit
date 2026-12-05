/**
 * Pure, render-free world generation.
 *
 * Everything here is a deterministic function of (seed, chunk coords): the
 * same code runs in the browser (World wraps it in meshes) and on the
 * multiplayer server (SimWorld wraps it in plain data). No three.js, no DOM.
 */
import {
  CHUNK, WATER_LEVEL, terrainHeight, terrainSlope, biomeAt, onRoad,
  MONUMENT_CELL, MONUMENT_BLEND, monumentInCell,
} from './terrain.ts';
import { hash2 } from './noise.ts';
import { monumentLayout } from './monuments.ts';
import type { MonumentProp } from './monuments.ts';

export type ObjType =
  | 'tree_oak' | 'tree_pine' | 'stump'
  | 'stone' | 'metal' | 'sulfur' | 'boulder'
  | 'hemp' | 'bush'
  | 'barrel' | 'crate' | 'milcrate' | 'ammo'
  | 'airdrop';

export const OBJ_HP: Record<ObjType, number> = {
  tree_oak: 3, tree_pine: 3, stump: 2,
  stone: 3, metal: 4, sulfur: 3, boulder: 5,
  hemp: 2, bush: 1,
  barrel: 1, crate: 1, milcrate: 1, ammo: 1, airdrop: 1,
};

export const OBJ_RADIUS: Record<ObjType, number> = {
  tree_oak: 1.3, tree_pine: 1.3, stump: 0.65,
  stone: 0.75, metal: 0.75, sulfur: 0.65, boulder: 1.15,
  hemp: 0.5, bush: 0.75,
  barrel: 0.55, crate: 0.65, milcrate: 0.65, ammo: 0.5, airdrop: 0.9,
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

/** Every monument prop (structure + loot) inside a chunk's bounds. */
export function monumentPropsInChunk(seed: number, cx: number, cz: number): MonumentProp[] {
  const x0 = cx * CHUNK, z0 = cz * CHUNK;
  const margin = 34 + MONUMENT_BLEND + 4; // max pad radius + blend
  const out: MonumentProp[] = [];
  for (let mx = Math.floor((x0 - margin) / MONUMENT_CELL); mx <= Math.floor((x0 + CHUNK + margin) / MONUMENT_CELL); mx++) {
    for (let mz = Math.floor((z0 - margin) / MONUMENT_CELL); mz <= Math.floor((z0 + CHUNK + margin) / MONUMENT_CELL); mz++) {
      const site = monumentInCell(mx, mz, seed);
      if (!site) continue;
      for (const p of monumentLayout(site, seed)) {
        if (p.x < x0 || p.x >= x0 + CHUNK || p.z < z0 || p.z >= z0 + CHUNK) continue;
        out.push(p);
      }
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
      // Monument plazas stay clear of vegetation and roadside loot.
      const site = monumentSiteClear(wx, wz, seed);
      if (site) continue;
      const h = terrainHeight(wx, wz, seed);
      if (h < WATER_LEVEL + 0.5) continue;
      const biome = biomeAt(wx, wz, seed);
      const slope = terrainSlope(wx, wz, seed);

      // Trees.
      let treeP = 0.05;
      if (biome === 'forest') treeP = 0.14;
      else if (biome === 'snow') treeP = 0.07;
      else if (biome === 'rock') treeP = 0.01;
      else if (biome === 'desert') treeP = 0.012;
      const r = hash2(wx, wz, seed);
      if (r < treeP && slope < 0.8) {
        const pineP = biome === 'snow' ? 0.85 : 0.35;
        const type: ObjType = hash2(wx, wz, seed ^ 0x77) < pineP ? 'tree_pine' : 'tree_oak';
        const vr = hash2(wx, wz, seed ^ 0x44);
        let variant: string;
        if (type === 'tree_pine') variant = `pinetree_${1 + Math.floor(vr * 5)}`;
        else if ((biome === 'grass' || biome === 'forest') && vr > 0.8) variant = `birchtree_${1 + Math.floor(hash2(wx, wz, seed ^ 0x45) * 5)}`;
        else variant = `commontree_${1 + Math.floor(vr * 5)}`;
        // Size variation: 8% saplings (0.5–0.75×), 7% giants (1.9–3.2×),
        // the rest 0.7–1.7×.
        const sr = hash2(wx, wz, seed ^ 0x31);
        const size = sr < 0.08
          ? 0.5 + 0.25 * hash2(wx, wz, seed ^ 0x9d)
          : sr < 0.15
            ? 1.9 + 1.3 * hash2(wx, wz, seed ^ 0x9f)
            : 0.7 + 1.0 * hash2(wx, wz, seed ^ 0x9c);
        push(type, wx, h, wz, size, hash2(wx, wz, seed ^ 0x5d) * Math.PI * 2, variant);
        continue;
      }

      // Stone / metal / sulfur nodes.
      const stoneP = biome === 'rock' ? 0.05 : biome === 'desert' ? 0.012 : 0.02;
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

      // Hemp + bushes (green biomes).
      if (biome === 'grass' || biome === 'forest') {
        if (hash2(wx, wz, seed ^ 0x1e) < 0.012) {
          push('hemp', wx, h, wz, 0.9 + 0.3 * hash2(wx, wz, seed ^ 0x1f), hash2(wx, wz, seed ^ 0x1a) * Math.PI * 2);
          continue;
        }
        if (hash2(wx, wz, seed ^ 0x2b) < 0.015) {
          push('bush', wx, h, wz, 0.9 + 0.4 * hash2(wx, wz, seed ^ 0x2c), hash2(wx, wz, seed ^ 0x2d) * Math.PI * 2);
          continue;
        }
      }

      // Loot along roads.
      if (onRoad(wx, wz, seed) && hash2(wx, wz, seed ^ 0xbeef) < 0.09) {
        const lr = hash2(wx, wz, seed ^ 0xcafe);
        const type: ObjType = lr < 0.4 ? 'barrel' : lr < 0.7 ? 'crate' : lr < 0.9 ? 'milcrate' : 'ammo';
        push(type, wx, h, wz, 0.9 + 0.2 * hash2(wx, wz, seed ^ 0xc0), hash2(wx, wz, seed ^ 0xc1) * Math.PI * 2);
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

/** True when (x, z) sits on a monument plaza (vegetation stays clear). */
function monumentSiteClear(x: number, z: number, seed: number): boolean {
  const site = monumentInCell(Math.floor(x / MONUMENT_CELL), Math.floor(z / MONUMENT_CELL), seed);
  if (!site) return false;
  return Math.hypot(x - site.x, z - site.z) <= site.radius + 2;
}

/** Find a spawn point near the origin: dry land, gentle slope, not a desert. */
export function findSpawn(seed: number): { x: number; y: number; z: number } {
  let fallback: { x: number; y: number; z: number } | null = null;
  for (let r = 0; r < 64; r += 4) {
    for (let dx = -r; dx <= r; dx += 4) {
      for (let dz = -r; dz <= r; dz += 4) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const x = 8 + dx;
        const z = 8 + dz;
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
  return fallback ?? { x: 8.5, y: 20, z: 8.5 };
}
