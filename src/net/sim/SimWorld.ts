/**
 * Headless authoritative world for the multiplayer server.
 *
 * Reuses the browser's pure world generation (src/world/gen.ts) and
 * terrain, without three.js or the DOM. It owns the mutable state that
 * cannot be regenerated: placed structures, harvested resources and the
 * seed of the current wipe.
 */
import { terrainHeight, terrainSlope, biomeAt, CHUNK } from '../../world/terrain.ts';
import { generationVersion, type GenerationVersion } from '../../world/generation.ts';
import { generateChunkObjects, findSpawn } from '../../world/gen.ts';
import type { RawObject } from '../../world/gen.ts';
import type { MoveObj, MovePlaced, MoveWorld } from '../../game/movement.ts';

/** Max HP of destructible placed structures (mirrors World.ts PLACED_HP). */
export const PLACED_HP: Record<string, number> = {
  foundation: 15, wall: 15, roof: 15, door: 10,
};

/** Types that block movement (height >= 0.5). */
export const PLACED_HEIGHT: Record<string, number> = {
  foundation: 0.15, wall: 1.8, roof: 0.12, door: 1.8,
  campfire: 0.5, workbench1: 1, workbench2: 1, workbench3: 1,
  furnace: 1, sapling: 0.7,
};

export { PLACED_TYPE_LIST, placedTypeIndex, placedTypeAt } from '../placedTypes.ts';

export interface SimPlaced {
  id: number;
  type: string;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  ownerId: number;
  /** Authoritative station state. Absent on ordinary/unpowered placements. */
  powered?: boolean;
}

/**
 * Structural subset of the world lane's WorldDef (src/world/worldgen.ts).
 * Declared locally so this lane compiles before/after that module merges;
 * a real WorldDef is assignable to it. `extent` is the world half-size.
 */
export interface SimWorldDef {
  extent: number;
  spawn: { x: number; z: number };
  oceanFloor?: number;
}

const MAX_CHUNK_CACHE = 8192;

export interface SimWorldSave {
  version: 1;
  generationVersion?: GenerationVersion;
  seed: number;
  nextPlacedId: number;
  placed: SimPlaced[];
  depleted: string[];
}

export class SimWorld implements MoveWorld {
  generationVersion = generationVersion;
  seed: number;
  /** Authoritative finite-world definition, or null for an endless test world. */
  worldDef: SimWorldDef | null = null;
  private chunks = new Map<string, RawObject[]>();
  private depleted = new Set<string>();
  private placed = new Map<number, SimPlaced>();
  private nextPlacedId = 1000;
  private placedArray: SimPlaced[] = [];
  private placedDirty = true;

  constructor(seed: number, worldDef: SimWorldDef | null = null) {
    this.seed = seed;
    this.setWorldDef(worldDef);
  }

  /** Install the authoritative WorldDef (server init / wipe). */
  setWorldDef(def: SimWorldDef | null): void {
    this.worldDef = def;
  }

  /** Finite-world bounds from WorldDef.extent, or undefined when endless. */
  get bounds(): { minX: number; maxX: number; minZ: number; maxZ: number } | undefined {
    if (!this.worldDef) return undefined;
    const e = this.worldDef.extent;
    return { minX: -e, maxX: e, minZ: -e, maxZ: e };
  }

  contains(x: number, z: number): boolean {
    if (!this.worldDef) return true;
    return Math.abs(x) <= this.worldDef.extent && Math.abs(z) <= this.worldDef.extent;
  }

  // ---------------------------------------------------------------- terrain

  heightAt(x: number, z: number): number {
    return terrainHeight(x, z, this.seed);
  }

  spawn(): { x: number; y: number; z: number } {
    if (this.worldDef) {
      const { x, z } = this.worldDef.spawn;
      return { x, y: this.heightAt(x, z) + 0.01, z };
    }
    return findSpawn(this.seed);
  }

  biomeAt(x: number, z: number): string {
    return biomeAt(x, z, this.seed);
  }

  slopeAt(x: number, z: number): number {
    return terrainSlope(x, z, this.seed);
  }

  // -------------------------------------------------------------- resources

  private chunkKey(cx: number, cz: number): string {
    return `${cx}:${cz}`;
  }

  chunkObjects(cx: number, cz: number): RawObject[] {
    const k = this.chunkKey(cx, cz);
    let list = this.chunks.get(k);
    if (list) return list;
    list = generateChunkObjects(this.seed, cx, cz);
    if (this.chunks.size >= MAX_CHUNK_CACHE) {
      const oldest = this.chunks.keys().next().value;
      if (oldest !== undefined) this.chunks.delete(oldest);
    }
    this.chunks.set(k, list);
    return list;
  }

  hasChunk(cx: number, cz: number): boolean {
    return this.chunks.has(this.chunkKey(cx, cz));
  }

  /**
   * Generate missing chunks around the given points, nearest first, until
   * the time budget runs out. Keeps chunk generation (tens of ms per chunk
   * on the island terrain) off the movement path: a player's own and
   * neighbouring chunks are ready before they need them for collision.
   * Returns the number of chunks generated.
   */
  pregenerate(points: Iterable<{ x: number; z: number }>, ring: number, budgetMs: number): number {
    const want: { cx: number; cz: number; d: number }[] = [];
    const seen = new Set<string>();
    for (const pt of points) {
      const pcx = Math.floor(pt.x / CHUNK);
      const pcz = Math.floor(pt.z / CHUNK);
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dz = -ring; dz <= ring; dz++) {
          const cx = pcx + dx;
          const cz = pcz + dz;
          const k = this.chunkKey(cx, cz);
          if (seen.has(k) || this.chunks.has(k)) continue;
          if (!this.contains(cx * CHUNK + CHUNK / 2, cz * CHUNK + CHUNK / 2)) continue;
          seen.add(k);
          want.push({ cx, cz, d: Math.max(Math.abs(dx), Math.abs(dz)) });
        }
      }
    }
    if (want.length === 0) return 0;
    want.sort((a, b) => a.d - b.d);
    const t0 = performance.now();
    let n = 0;
    for (const c of want) {
      this.chunkObjects(c.cx, c.cz);
      n++;
      if (performance.now() - t0 >= budgetMs) break;
    }
    return n;
  }

  objectsNear(x: number, z: number, r: number): MoveObj[] {
    const out: MoveObj[] = [];
    // Only the chunks the query circle actually overlaps (objects never
    // straddle chunks: each belongs to the chunk holding its centre).
    const x0 = Math.floor((x - r) / CHUNK);
    const x1 = Math.floor((x + r) / CHUNK);
    const z0 = Math.floor((z - r) / CHUNK);
    const z1 = Math.floor((z + r) / CHUNK);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        for (const o of this.chunkObjects(cx, cz)) {
          if (this.depleted.has(o.id)) continue;
          const ox = o.x - x;
          const oz = o.z - z;
          if (ox * ox + oz * oz <= r * r) out.push(o);
        }
      }
    }
    return out;
  }

  /** Mark a resource depleted (harvested to zero). */
  depleteResource(id: string): void {
    this.depleted.add(id);
  }

  isDepleted(id: string): boolean {
    return this.depleted.has(id);
  }

  // ---------------------------------------------------------------- placed

  placedList(): MovePlaced[] {
    if (this.placedDirty) {
      this.placedArray = [...this.placed.values()];
      this.placedDirty = false;
    }
    return this.placedArray;
  }

  placedHeight(type: string): number {
    return PLACED_HEIGHT[type] ?? 1;
  }

  placedById(id: number): SimPlaced | undefined {
    return this.placed.get(id);
  }

  allPlaced(): IterableIterator<SimPlaced> {
    return this.placed.values();
  }

  placedCount(): number {
    return this.placed.size;
  }

  addPlaced(type: string, x: number, z: number, ownerId: number, y?: number): SimPlaced {
    const id = this.nextPlacedId++;
    const maxHp = PLACED_HP[type] ?? 100;
    const p: SimPlaced = {
      id, type, x, z,
      y: y ?? this.heightAt(x + 0.5, z + 0.5),
      hp: maxHp, maxHp, ownerId,
    };
    this.placed.set(id, p);
    this.placedDirty = true;
    return p;
  }

  /** Apply damage; returns true when the structure was destroyed. */
  damagePlaced(id: number, dmg: number): boolean {
    const p = this.placed.get(id);
    if (!p) return false;
    p.hp -= dmg;
    if (p.hp <= 0) {
      this.placed.delete(id);
      this.placedDirty = true;
      return true;
    }
    return false;
  }

  /** Durable state for a server restart (world gen itself is never saved). */
  serialize(): SimWorldSave {
    return {
      version: 1,
      generationVersion: this.generationVersion,
      seed: this.seed,
      nextPlacedId: this.nextPlacedId,
      placed: [...this.placed.values()].map((p) => ({ ...p })),
      depleted: [...this.depleted],
    };
  }

  /** Restore a save; returns false (and changes nothing) on a seed mismatch. */
  load(save: SimWorldSave): boolean {
    if (!save || save.version !== 1 || save.seed !== this.seed) return false;
    if ((save.generationVersion === undefined ? 1 : save.generationVersion) !== this.generationVersion) return false;
    this.placed.clear();
    for (const p of save.placed ?? []) {
      if (typeof p.id !== 'number' || typeof p.type !== 'string') continue;
      this.placed.set(p.id, { ...p });
    }
    this.depleted = new Set(save.depleted ?? []);
    let next = Math.max(1000, save.nextPlacedId ?? 1000);
    for (const k of this.placed.keys()) if (k + 1 > next) next = k + 1;
    this.nextPlacedId = next;
    this.placedDirty = true;
    return true;
  }

  /** Wipe: new seed, no placed structures, no harvested resources. */
  wipe(seed: number, def: SimWorldDef | null = null): void {
    this.seed = seed;
    this.generationVersion = generationVersion;
    this.setWorldDef(def);
    this.chunks.clear();
    this.depleted.clear();
    this.placed.clear();
    this.placedArray = [];
    this.placedDirty = true;
    this.nextPlacedId = 1000;
  }
}
