/**
 * Headless authoritative world for the multiplayer server.
 *
 * Reuses the browser's pure world generation (src/world/gen.ts) and
 * terrain, without three.js or the DOM. It owns the mutable state that
 * cannot be regenerated: placed structures, harvested resources and the
 * seed of the current wipe.
 */
import { terrainHeight, terrainSlope, biomeAt, CHUNK } from '../../world/terrain.ts';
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

export class SimWorld implements MoveWorld {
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

  objectsNear(x: number, z: number, r: number): MoveObj[] {
    const out: MoveObj[] = [];
    const ccx = Math.floor(x / CHUNK);
    const ccz = Math.floor(z / CHUNK);
    const span = Math.max(1, Math.ceil(r / CHUNK));
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        for (const o of this.chunkObjects(ccx + dx, ccz + dz)) {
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

  /** Wipe: new seed, no placed structures, no harvested resources. */
  wipe(seed: number, def: SimWorldDef | null = null): void {
    this.seed = seed;
    this.setWorldDef(def);
    this.chunks.clear();
    this.depleted.clear();
    this.placed.clear();
    this.placedArray = [];
    this.placedDirty = true;
    this.nextPlacedId = 1000;
  }
}
