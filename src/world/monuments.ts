import type { ObjType } from './World';
import type { GlbName } from './assets';
import { radTown } from './radTown.ts';
import { terrainHeight } from './terrain.ts';
import type { MonumentSite } from './terrain.ts';

/**
 * Monument layouts (roadmap 1.5).
 *
 * Each monument is a deterministic arrangement of props around its pad
 * centre: decorative structures (tents, fences, campfires, workbenches)
 * and loot containers (barrels, crates, military crates, ammo boxes).
 * The layout is a pure function of (site, seed) so a chunk can stamp the
 * part of it that falls inside its bounds, and any chunk sees the same
 * monument.
 */

/** Decoration models monuments draw (must be loaded as prop geometries). */
export const MONUMENT_MODELS: GlbName[] = ['tent', 'fence', 'campfire-pit', 'workbench'];

export interface MonumentProp {
  kind: 'struct' | 'loot';
  /** struct: the decoration GLB. */
  model?: GlbName;
  /** loot: the container type. */
  type?: ObjType;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
}

/** Small deterministic PRNG (mulberry32) for per-monument scatter. */
function rng(a: number): () => number {
  let t = a >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Full prop layout of a monument in world space (every prop, every chunk). */
export function monumentLayout(site: MonumentSite, seed: number): MonumentProp[] {
  const out: MonumentProp[] = [];
  const rand = rng((site.mx * 73856093) ^ (site.mz * 19349663) ^ seed);
  const pushStruct = (model: GlbName, x: number, z: number, rot = rand() * Math.PI * 2, scale = 1): void => {
    out.push({ kind: 'struct', model, x, z, y: terrainHeight(x, z, seed), rot, scale });
  };
  const pushLoot = (type: ObjType, x: number, z: number): void => {
    out.push({
      kind: 'loot', type, x, z, y: terrainHeight(x, z, seed),
      rot: rand() * Math.PI * 2, scale: 0.9 + rand() * 0.25,
    });
  };
  /** Scatter a container type in the plaza, avoiding the very centre. */
  const scatter = (type: ObjType, n: number, minR: number, maxR: number): void => {
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const r = minR + Math.sqrt(rand()) * (maxR - minR);
      pushLoot(type, site.x + Math.cos(a) * r, site.z + Math.sin(a) * r);
    }
  };
  /** Fence ring: `n` segments, tangent to the circle. */
  const fenceRing = (radius: number, n: number): void => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pushStruct('fence',
        site.x + Math.cos(a) * radius,
        site.z + Math.sin(a) * radius,
        a + Math.PI / 2 + (rand() - 0.5) * 0.1,
        1);
    }
  };

  if (site.type === 'airdrop_pad') {
    // A landing plaza: fence perimeter, two tents, a fire, scattered supply.
    fenceRing(16, 10);
    pushStruct('tent', site.x + 8, site.z - 4);
    pushStruct('tent', site.x - 7, site.z + 7);
    pushStruct('campfire-pit', site.x + 1, site.z - 1);
    pushStruct('workbench', site.x - 3, site.z - 6);
    scatter('milcrate', 2, 4, 13);
    scatter('ammo', 1, 3, 8);
    scatter('crate', 3, 4, 14);
    scatter('barrel', 4, 4, 14);
  } else if (site.type === 'oil_rig') {
    // A tight industrial cluster: barrel ring, crates, a perimeter rail.
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + rand() * 0.2;
      const r = 7 + rand() * 3;
      pushLoot('barrel', site.x + Math.cos(a) * r, site.z + Math.sin(a) * r);
    }
    fenceRing(14, 8);
    pushStruct('workbench', site.x + 4, site.z + 4);
    pushStruct('campfire-pit', site.x - 5, site.z - 5);
    scatter('milcrate', 2, 3, 10);
    scatter('ammo', 1, 3, 7);
    scatter('crate', 2, 3, 11);
  } else {
    // Space center: a bigger compound with corner tents and heavy loot.
    fenceRing(18, 14);
    pushStruct('tent', site.x + 12, site.z - 10);
    pushStruct('tent', site.x - 11, site.z + 11);
    pushStruct('tent', site.x + 11, site.z + 12);
    pushStruct('tent', site.x - 12, site.z - 9);
    pushStruct('workbench', site.x + 3, site.z - 5);
    pushStruct('workbench', site.x - 3, site.z + 5);
    pushStruct('campfire-pit', site.x, site.z);
    scatter('milcrate', 3, 4, 16);
    scatter('ammo', 2, 3, 12);
    scatter('crate', 4, 4, 17);
    scatter('barrel', 4, 4, 17);
    for (const p of radTown(seed)?.sockets ?? []) pushLoot(p.type, p.x, p.z);
  }
  return out;
}
