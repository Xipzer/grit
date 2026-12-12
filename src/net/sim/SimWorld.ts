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
import { generateChunkObjects, findSpawn, OBJ_RADIUS } from '../../world/gen.ts';
import { diveSite } from '../../world/diveSite.ts';
import type { DiveSite } from '../../world/diveSite.ts';
import type { RawObject } from '../../world/gen.ts';
import type { MoveObj, MovePlaced, MoveWorld } from '../../game/movement.ts';
import {
  DamageKind, StructureMaterial,
  materialOf, normalizeMaterial, resistedDamage, scaledHp,
} from '../../world/structureMaterials.ts';

/** Max HP of destructible placed structures (mirrors World.ts PLACED_HP). */
export const PLACED_HP: Record<string, number> = {
  foundation: 15, wall: 15, roof: 15, door: 10, trade_post: 60, storage_box: 20,
};

/** Types that block movement (height >= 0.5). */
export const PLACED_HEIGHT: Record<string, number> = {
  foundation: 0.15, wall: 1.8, roof: 0.12, door: 1.8,
  campfire: 0.5, workbench1: 1, workbench2: 1, workbench3: 1,
  furnace: 1, sapling: 0.7, trade_post: 1, storage_box: 0.6,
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
  /** Door lock: key code (server-only, never in a snapshot), open state,
   *  structure material, stored items, label, the failed-code throttle
   *  and a campfire's burn fraction (`lit`, 1 = fresh, 0 = out). */
  extra?: { code?: string; open?: boolean; material?: string; items?: Record<string, number>; fails?: number; retryTick?: number; label?: string; lit?: number };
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
  /** Loot stacks left in a container the player could not carry yet. */
  containerRemainders?: Record<string, [string, number][]>;
  /** Seconds until each looted container refills (absent in older saves). */
  containerRespawns?: Record<string, number>;
}

/**
 * Loot containers refill on the server: island scrap is finite (about 1670)
 * and one player's tiers 1-3 use about 274, so a shared 128-player world
 * would run dry without a refill. Solo worlds keep their one-time loot.
 */
export const CONTAINER_RESPAWN_SECONDS = 30 * 60;
/** Per-container spread so a looted street does not refill in one tick. */
export const CONTAINER_RESPAWN_JITTER = 10 * 60;
/** A container never refills in front of a player closer than this. */
export const CONTAINER_RESPAWN_CLEARANCE = 24;
const LOOT_TYPES = new Set(['barrel', 'crate', 'milcrate', 'ammo']);

/** Container type from its deterministic id (`cx:cz:type:x:z`), or ''. */
export function containerTypeOf(id: string): string {
  const type = id.split(':')[2] ?? '';
  return LOOT_TYPES.has(type) ? type : '';
}

/** Deterministic respawn delay for one container id (no RNG state to save). */
export function respawnDelay(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return CONTAINER_RESPAWN_SECONDS + ((h >>> 0) % (CONTAINER_RESPAWN_JITTER + 1));
}

export class SimWorld implements MoveWorld {
  generationVersion = generationVersion;
  seed: number;
  /** Authoritative finite-world definition, or null for an endless test world. */
  worldDef: SimWorldDef | null = null;
  private chunks = new Map<string, RawObject[]>();
  private depleted = new Set<string>();
  /** Container id -> stacks not yet carried; absent means a fresh roll. */
  containerRemainders: Record<string, [string, number][]> = {};
  /** Looted container id -> seconds until it refills. */
  containerRespawns = new Map<string, number>();
  private diveCache: { seed: number; generation: GenerationVersion; site: DiveSite | null } | null = null;
  private placed = new Map<number, SimPlaced>();
  /** Structures per owner, kept in step with the placed map. */
  private ownerCounts = new Map<number, number>();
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

  /** The deep-water salvage cache, derived exactly like the browser world. */
  get diveSite(): DiveSite | null {
    let c = this.diveCache;
    if (!c || c.seed !== this.seed || c.generation !== this.generationVersion) {
      c = { seed: this.seed, generation: this.generationVersion, site: diveSite(this.seed) };
      this.diveCache = c;
    }
    return c.site;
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
    // The salvage cache is one extra military crate, like World.ensureChunk.
    const dive = this.diveSite;
    if (dive && dive.cx === cx && dive.cz === cz) {
      list.push({ id: dive.id, type: 'milcrate', x: dive.x, y: dive.y, z: dive.z,
        radius: OBJ_RADIUS.milcrate, hp: 1, maxHp: 1, scale: 1.2, rot: 0 });
    }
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

  /** Mark a resource depleted (harvested to zero). Looted containers also
   *  start their refill timer; the salvage cache is a one-off. */
  depleteResource(id: string): void {
    this.depleted.add(id);
    if (containerTypeOf(id)) this.containerRespawns.set(id, respawnDelay(id));
  }

  /**
   * Advance refill timers by `dt` seconds. A due container refills unless a
   * player stands within the clearance (it waits another minute); returns the
   * ids that refilled.
   */
  tickContainerRespawns(dt: number, players: Iterable<{ x: number; z: number }>): string[] {
    if (!this.containerRespawns.size) return [];
    const refilled: string[] = [];
    let near: { x: number; z: number }[] | null = null;
    for (const [id, left] of this.containerRespawns) {
      const next = left - dt;
      if (next > 0) { this.containerRespawns.set(id, next); continue; }
      const [, , , xs, zs] = id.split(':');
      const x = Number(xs), z = Number(zs);
      near ??= [...players];
      if (near.some((p) => Math.hypot(p.x - x, p.z - z) < CONTAINER_RESPAWN_CLEARANCE)) {
        this.containerRespawns.set(id, 60);
        continue;
      }
      this.containerRespawns.delete(id);
      this.depleted.delete(id);
      delete this.containerRemainders[id];
      refilled.push(id);
    }
    return refilled;
  }

  isDepleted(id: string): boolean {
    return this.depleted.has(id);
  }

  /** Every depleted world object id, for a joining client's sync. */
  depletedIds(): string[] {
    return [...this.depleted];
  }

  /** Loot left in a container by an earlier opening, if any. */
  containerRemainder(id: string): [string, number][] | undefined {
    return this.containerRemainders[id];
  }

  /** Store what did not fit; an empty list forgets the remainder. */
  setContainerRemainder(id: string, stacks: [string, number][]): void {
    if (stacks.length) this.containerRemainders[id] = stacks.map(([it, n]) => [it, n]);
    else delete this.containerRemainders[id];
  }

  clearContainerRemainder(id: string): void {
    delete this.containerRemainders[id];
  }

  // ---------------------------------------------------------------- placed

  placedList(): MovePlaced[] {
    if (this.placedDirty) {
      this.placedArray = [...this.placed.values()];
      this.placedDirty = false;
    }
    return this.placedArray;
  }

  placedHeight(type: string, id?: number | string): number {
    // An opened door stops blocking movement and shots.
    if (type === 'door' && typeof id === 'number' && this.placed.get(id)?.extra?.open) return 0;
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

  addPlaced(type: string, x: number, z: number, ownerId: number, y?: number, material: StructureMaterial = 'wood'): SimPlaced {
    const id = this.nextPlacedId++;
    const mat = normalizeMaterial(material);
    const maxHp = scaledHp(PLACED_HP[type] ?? 100, mat);
    const p: SimPlaced = {
      id, type, x, z,
      y: y ?? this.heightAt(x + 0.5, z + 0.5),
      hp: maxHp, maxHp, ownerId,
      extra: mat === 'wood' ? undefined : { material: mat },
    };
    this.placed.set(id, p);
    this.countOwner(ownerId, 1);
    this.placedDirty = true;
    return p;
  }

  /** Structures owned by one player (bounds how much one client can build). */
  placedByOwner(ownerId: number): number {
    return this.ownerCounts.get(ownerId) ?? 0;
  }

  private countOwner(ownerId: number, delta: number): void {
    const n = (this.ownerCounts.get(ownerId) ?? 0) + delta;
    if (n > 0) this.ownerCounts.set(ownerId, n);
    else this.ownerCounts.delete(ownerId);
  }

  private rebuildOwnerCounts(): void {
    this.ownerCounts.clear();
    for (const p of this.placed.values()) this.countOwner(p.ownerId, 1);
  }

  /** Apply damage; returns true when the structure was destroyed. The
   *  material in `extra` resists each damage kind differently. */
  damagePlaced(id: number, dmg: number, kind: DamageKind = 'bullet'): boolean {
    const p = this.placed.get(id);
    if (!p) return false;
    p.hp -= resistedDamage(dmg, materialOf(p.extra), kind);
    if (p.hp <= 0) {
      this.placed.delete(id);
      this.countOwner(p.ownerId, -1);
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
      placed: [...this.placed.values()].map((p) => ({
        ...p, extra: p.extra ? { ...p.extra, items: p.extra.items ? { ...p.extra.items } : undefined } : undefined,
      })),
      depleted: [...this.depleted],
      containerRemainders: Object.fromEntries(
        Object.entries(this.containerRemainders).map(([k, v]) => [k, v.map(([it, n]) => [it, n] as [string, number])]),
      ),
      containerRespawns: Object.fromEntries(this.containerRespawns),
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
    this.rebuildOwnerCounts();
    this.depleted = new Set(save.depleted ?? []);
    this.containerRemainders = {};
    for (const [id, stacks] of Object.entries(save.containerRemainders ?? {})) {
      if (!Array.isArray(stacks)) continue;
      const kept: [string, number][] = [];
      for (const s of stacks) {
        if (Array.isArray(s) && typeof s[0] === 'string' && Number.isSafeInteger(s[1]) && s[1] > 0) kept.push([s[0], s[1]]);
      }
      if (kept.length) this.containerRemainders[id] = kept;
    }
    // Refill timers: saved seconds, else (an older save) a fresh timer for
    // every looted container so it does not stay empty for the whole wipe.
    this.containerRespawns = new Map();
    const timers = save.containerRespawns ?? {};
    for (const id of this.depleted) {
      if (!containerTypeOf(id)) continue;
      const left = timers[id];
      this.containerRespawns.set(id, typeof left === 'number' && Number.isFinite(left) && left > 0
        ? Math.min(left, respawnDelay(id)) : respawnDelay(id));
    }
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
    this.containerRemainders = {};
    this.containerRespawns.clear();
    this.diveCache = null;
    this.placed.clear();
    this.ownerCounts.clear();
    this.placedArray = [];
    this.placedDirty = true;
    this.nextPlacedId = 1000;
  }
}
