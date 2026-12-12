import { CHUNK, WATER_LEVEL, terrainHeight, biomeAt, shoreSandAt, type Biome } from './terrain';
import { worldFor, landMaskAt } from './worldgen';
import { hash2, valueNoise2 } from './noise';
import { monumentPropsInChunk } from './gen';
import type { GlbName } from './assets';

/**
 * Pure grass and decoration scatter for one chunk: a deterministic function
 * of (seed, chunk), no three.js and no DOM, so the terrain worker computes it
 * ahead of time and World gets the identical lists either way.
 */
export type Scatter = [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][];

/** True when a chunk is entirely open ocean (no land touches it). Ocean
 *  chunks render the flat sea floor only: no objects, grass or decor. */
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

/** Shared cover density for the near blades and the shell rings. */
export function grassDensity(seed: number, x: number, z: number, biome: Biome): number {
  const patch = valueNoise2(x * 0.105, z * 0.105, seed ^ 0x765);
  let p = 0.6 + 0.38 * patch;
  if (biome === 'forest') p = 0.3;
  else if (biome === 'jungle') p = 0.62;
  else if (biome === 'desert') p = 0.06;
  else if (biome === 'snow') p = 0.12;
  else if (biome === 'rock') p = 0.05;
  return p;
}

export function generateGrass(seed: number, cx: number, cz: number): [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] {
  const out: [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] = [];
  if (chunkIsOcean(seed, cx, cz)) return out;
  const g1: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
  const g2: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
  const gs: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
  const fern: { x: number; y: number; z: number; scale: number; rot: number }[] = [];

  for (let i = 0; i < 32; i++) {
    for (let j = 0; j < 32; j++) {
      const gx = cx * CHUNK + i * 2 + 1, gz = cz * CHUNK + j * 2 + 1;
      const wx = gx + (hash2(gx,gz,seed ^ 0x48) - 0.5) * 1.6;
      const wz = gz + (hash2(gx,gz,seed ^ 0x49) - 0.5) * 1.6;
      const h = terrainHeight(wx, wz, seed);
      if (h < WATER_LEVEL + 0.3) continue;
      if (shoreSandAt(wx, wz, seed) > 0.5) continue;
      const biome = biomeAt(wx, wz, seed);
      // Coherent pockets of dense cover separated by walkable-looking gaps.
      const p = grassDensity(seed, wx, wz, biome);
      const r = hash2(wx, wz, seed ^ 0x6a5);
      if (r < p) {
        const kind = hash2(wx, wz, seed ^ 0x6d5);
        const g = {
          x: wx, y: h, z: wz,
          scale: kind < 0.5
            ? 1.1 + 0.55 * hash2(wx, wz, seed ^ 0x6b5)
            : 1.0 + 0.5 * hash2(wx, wz, seed ^ 0x6b5),
          rot: hash2(wx, wz, seed ^ 0x6c5) * Math.PI * 2,
        };
        if (kind < 0.55) {
          gs.push(g);
          // A second, smaller tuft layers the sward instead of leaving
          // one silhouette to carry the whole cell.
          if (hash2(wx, wz, seed ^ 0x6f6) < 0.5) {
            gs.push({ ...g,
              x: wx + (hash2(wx, wz, seed ^ 0x6f7) - 0.5) * 1.2,
              z: wz + (hash2(wx, wz, seed ^ 0x6f8) - 0.5) * 1.2,
              scale: g.scale * (0.55 + 0.25 * hash2(wx, wz, seed ^ 0x6f9)),
              rot: g.rot + 1.9 });
          }
        }
        else if (kind < 0.85) g1.push(g);
        else g2.push(g);
      }
      if (biome === 'forest' && hash2(wx, wz, seed ^ 0x6e5) < 0.05) {
        fern.push({
          x: wx, y: h, z: wz,
          scale: 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x6f5),
          rot: hash2(wx, wz, seed ^ 0x605) * Math.PI * 2,
        });
      }
      if (biome === 'jungle' && hash2(wx, wz, seed ^ 0x6e5) < 0.18) {
        fern.push({
          x: wx, y: h, z: wz,
          scale: 0.9 + 0.7 * hash2(wx, wz, seed ^ 0x6f5),
          rot: hash2(wx, wz, seed ^ 0x605) * Math.PI * 2,
        });
      }
    }
  }
  if (gs.length) out.push(['grass_short', gs]);
  if (g1.length) out.push(['grass', g1]);
  if (g2.length) out.push(['grass_2', g2]);
  if (fern.length) out.push(['plant_1', fern]);
  return out;
}

/**
 * Non-interactive biome decoration on the 2 m grid (same cadence as
 * grass, hash-driven): flowers and shrubs in grass/forest, scattered
 * rock in desert/snow/rock, willows at the water's edge.
 */
export function generateDecoration(seed: number, cx: number, cz: number): [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] {
  const lists = new Map<GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]>();
  if (chunkIsOcean(seed, cx, cz)) return [];
  const push = (model: GlbName, x: number, y: number, z: number, scale: number, rot: number): void => {
    let l = lists.get(model);
    if (!l) { l = []; lists.set(model, l); }
    l.push({ x, y, z, scale, rot });
  };

  for (let i = 0; i < 32; i++) {
    for (let j = 0; j < 32; j++) {
      const wx = cx * CHUNK + i * 2 + 1;
      const wz = cz * CHUNK + j * 2 + 1;
      const h = terrainHeight(wx, wz, seed);
      if (h < WATER_LEVEL + 0.3) continue;
      const biome = biomeAt(wx, wz, seed);
      const nearWater = Math.abs(h - WATER_LEVEL) < 2.5;
      const beach = shoreSandAt(wx, wz, seed) > 0.5;
      const s = 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x7b5);
      const rot = hash2(wx, wz, seed ^ 0x7c5) * Math.PI * 2;
      const r = hash2(wx, wz, seed ^ 0x7a5);
      // 8 m patch mask: flowers and ferns cluster instead of dotting evenly.
      const patch = hash2(Math.floor(wx / 8), Math.floor(wz / 8), seed ^ 0x91a);
      /** Hash-pick a model variant: `rock_1`..`rock_7`, etc. */
      const pick = (prefix: string, n: number, salt: number): GlbName =>
        `${prefix}${1 + Math.floor(hash2(wx, wz, seed ^ salt) * n)}` as GlbName;

      if (beach) {
        // Bare sand gets its own quiet band: pebbles, wrack and dune grass.
        if (r < 0.014) push('ph_stone_01', wx, h - 0.02, wz, 0.12 + 0.12 * s, rot);
        else if (r < 0.024) push('ph_dead_tree_trunk', wx, h, wz, 0.45 + 0.25 * s, rot);
        else if (r < 0.032) push('ph_dry_branches_medium_01', wx, h, wz, 0.4 + 0.2 * s, rot);
        else if (r < 0.095) push('grass_short', wx, h, wz, 0.5 + 0.4 * s, rot);
      } else if (biome === 'grass') {
        if (r < 0.035) push('ph_dandelion_01', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.05) push('flowers', wx, h, wz, s, rot);
        else if (r < 0.07) push('bushberries_2', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (r < 0.09) push('ph_shrub_sorrel_01', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.105) push('plant_3', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.115) push('ph_shrub_03', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.119) push('ph_tree_stump_02', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.122) push('ph_dead_tree_trunk', wx, h, wz, 0.8 + 0.3 * s, rot);
        else if (r < 0.125) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.5 * s, rot);
        else if (r < 0.15) push('ph_stone_01', wx, h-0.025, wz, 0.19 + s*0.12, rot);
        else if (r < 0.167) push('ph_dry_branches_medium_01', wx, h, wz, 0.48 + s*0.2, rot);
        else if (r < 0.18) push('bush_1', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (r < 0.189) push('woodlog', wx, h, wz, 0.5 + 0.3 * s, rot);
        else if (r < 0.197) push('ph_shrub_02', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (r < 0.205 && patch > 0.45) push('flowers', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.21) push(pick('rock_moss_', 4, 0x7b6), wx, h, wz, 0.55 + 0.4 * s, rot);
      } else if (biome === 'forest') {
        if (r < 0.035) push('ph_fern_02', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.08) push('ph_shrub_04', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.095) push('ph_shrub_02', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.105) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.6 * s, rot);
        else if (r < 0.113) push('ph_tree_stump_02', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.121) push('ph_dead_tree_trunk', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.131) push('ph_dry_branches_medium_01', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.134) push(pick('commontree_dead_', 3, 0x7f1), wx, h, wz, 2.1 + 1.2 * s, rot);
        else if (r < 0.148) push('woodlog_moss', wx, h, wz, 0.55 + 0.3 * s, rot);
        else if (r < 0.16) push('bush_2', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (r < 0.17) push('ph_shrub_03', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.176 && patch > 0.55) push('flowers', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.181) push(pick('rock_moss_', 4, 0x7f2), wx, h, wz, 0.55 + 0.4 * s, rot);
      } else if (biome === 'jungle') {
        // Dense undergrowth: big leaves, berries, ferns and rotting logs.
        if (r < 0.1) push('plant_1', wx, h, wz, 1 + 0.6 * s, rot);
        else if (r < 0.18) push('plant_2', wx, h, wz, 1 + 0.5 * s, rot);
        else if (r < 0.24) push('plant_3', wx, h, wz, 0.9 + 0.5 * s, rot);
        else if (r < 0.28) push('bushberries_2', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.3) push('flowers', wx, h, wz, s, rot);
        else if (r < 0.31) push('treestump_moss', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.345) push('ph_fern_02', wx, h, wz, 1 + 0.6 * s, rot);
        else if (r < 0.365) push('bush_1', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.38) push('woodlog_moss', wx, h, wz, 0.6 + 0.35 * s, rot);
        else if (r < 0.394) push('ph_shrub_04', wx, h, wz, 0.8 + 0.5 * s, rot);
        else if (r < 0.402) push(pick('rock_moss_', 4, 0x7f3), wx, h, wz, 0.55 + 0.45 * s, rot);
        else if (r < 0.407 && patch > 0.5) push('ph_crystalline_iceplant', wx, h, wz, 0.7 + 0.4 * s, rot);
      } else if (biome === 'desert') {
        // Succulent dune garden: quiver trees, dry brush, bright glasswort.
        if (r < 0.015) push('ph_namaqualand_boulder_02', wx, h, wz, 0.5 + 0.8 * s, rot);
        else if (r < 0.03) push('ph_wild_rooibos_bush', wx, h, wz, 0.6 + 0.5 * s, rot);
        else if (r < 0.042) push('ph_crystalline_iceplant', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.052) push('ph_dead_quiver_branch_01', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.06) push('ph_dry_branches_medium_01', wx, h, wz, 0.6 + 0.3 * s, rot);
        else if (r < 0.066) push('ph_quiver_tree_02', wx, h, wz, 0.7 + 0.5 * s, rot);
        else if (r < 0.071) push('ph_dead_quiver_trunk', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (r < 0.074) push('ph_stone_01', wx, h - 0.02, wz, 0.16 + 0.12 * s, rot);
      } else if (biome === 'snow') {
        // Boreal tundra: clustered small pines, frost succulents, grey stone.
        if (r < 0.02) push('sm_pine_tree', wx, h, wz, 1.8 + 0.8 * s, rot);
        else if (r < 0.03) push('dead_pine_tree', wx, h, wz, 2.1 + 1.0 * s, rot);
        else if (r < 0.038) push('ph_namaqualand_boulder_05', wx, h, wz, 0.6 + 0.8 * s, rot);
        else if (r < 0.045) push('ph_stone_01', wx, h - 0.02, wz, 0.18 + 0.12 * s, rot);
        else if (r < 0.05) push('ph_crystalline_iceplant', wx, h, wz, 0.6 + 0.4 * s, rot);
        else if (r < 0.054) push('ph_tree_stump_02', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (r < 0.06 && patch > 0.55) push('grass_short', wx, h, wz, 0.4 + 0.3 * s, rot);
      } else if (biome === 'rock') {
        // Lichen-crusted crags: moss mats, boulders, a few wind-bent pines.
        if (r < 0.03) push('ph_namaqualand_boulder_02', wx, h, wz, 0.5 + 0.7 * s, rot);
        else if (r < 0.06) push('ph_namaqualand_boulder_05', wx, h, wz, 0.6 + 0.8 * s, rot);
        else if (r < 0.085) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.6 * s, rot);
        else if (r < 0.1) push(pick('rock_moss_', 4, 0x7b6), wx, h, wz, 0.55 + 0.4 * s, rot);
        else if (r < 0.108) push('dead_pine_tree', wx, h, wz, 2.1 + 1.0 * s, rot);
        else if (r < 0.112) push('sm_pine_tree', wx, h, wz, 1.8 + 0.8 * s, rot);
        else if (r < 0.116) push('ph_stone_01', wx, h - 0.02, wz, 0.2 + 0.14 * s, rot);
      }

      // Willows line the water's edge in grass and forest.
      if (!beach && h > WATER_LEVEL + 1 && (biome === 'grass' || biome === 'forest' || biome === 'jungle') && nearWater && hash2(wx, wz, seed ^ 0x7d5) < 0.06) {
        push(pick('willow_', 5, 0x7e5), wx, h, wz, 0.8 + 0.5 * s, rot);
      } else if (nearWater && hash2(wx, wz, seed ^ 0x7d6) < 0.028) {
        // Driftwood, wrack and pebbles line every shore.
        const dr = hash2(wx, wz, seed ^ 0x7d7);
        if (dr < 0.3) push('ph_dead_tree_trunk', wx, h, wz, 0.7 + 0.4 * s, rot);
        else if (dr < 0.5) push('ph_dry_branches_medium_01', wx, h, wz, 0.8 + 0.4 * s, rot);
        else if (dr < 0.66) push('woodlog_moss', wx, h, wz, 0.5 + 0.3 * s, rot);
        else if (dr < 0.82) push('ph_stone_01', wx, h - 0.02, wz, 0.15 + 0.15 * s, rot);
        else push(pick('willow_dead_', 2, 0x7d8), wx, h, wz, 2.1 + 1.2 * s, rot);
      }
    }
  }
  // Monument structures (tents, fences, fires, benches).
  for (const p of monumentPropsInChunk(seed, cx, cz)) {
    if (p.kind !== 'struct' || !p.model) continue;
    push(p.model, p.x, p.y, p.z, p.scale, p.rot);
  }

  const out: [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] = [];
  for (const [model, list] of lists) if (list.length) out.push([model, list]);
  return out;
}
