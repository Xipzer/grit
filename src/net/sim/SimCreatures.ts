/**
 * Server-authoritative fauna.
 *
 * Spawns are the browser's own deterministic chunk table (`spawnForChunk`),
 * so the server and solo agree on what lives where. The server owns each
 * creature's position, hp, attacks and drops; clients only render the
 * interpolated snapshots filtered by the same interest grid players use.
 */
import { SPECIES_BY_ID, spawnForChunk } from '../../game/creatures.ts';
import type { Species } from '../../game/creatures.ts';
import { CHUNK, WATER_LEVEL, terrainHeight } from '../../world/terrain.ts';
import { SpatialGrid } from '../Interest.ts';

/** Entity id range: above placed structures (1000+), below loot bags (40000+). */
export const CREATURE_ID_BASE = 20000;
const CREATURE_ID_SPAN = 20000;
/** Interest ring around each player, in chunks (matches terrain streaming). */
export const CREATURE_RING = 2;
/** Hard cap so 128 spread-out bots cannot spawn the whole map. */
export const MAX_CREATURES = 256;
/** A dead creature stays in snapshots this long so clients play the death. */
const DEAD_TICKS = 30;
const TICK_DT = 1 / 20;

export interface CreaturePlayer {
  id: number;
  ms: { x: number; y: number; z: number };
  dead: boolean;
}

export interface SimCreature {
  id: number;
  species: string;
  x: number;
  y: number;
  z: number;
  homeX: number;
  homeZ: number;
  heading: number;
  hp: number;
  maxHp: number;
  attackCd: number;
  /** AI state this tick: true while pursuing a player (test/observability). */
  chasing: boolean;
  /** Who it is chasing (0: nobody). Per-recipient HUD awareness reads it. */
  chaseTarget: number;
  wanderX: number;
  wanderZ: number;
  wanderT: number;
  dead: boolean;
  deadUntil: number;
}

export interface CreatureHost {
  /** Server-owned day/night phase: nocturnal species hunt after dusk. */
  night: boolean;
  players(): Iterable<CreaturePlayer>;
  /** A creature's attack landed on a player. */
  attackPlayer(targetId: number, dmg: number, speciesName: string, fromX?: number, fromZ?: number): void;
}

/** Roll a dead species' drops (same table and odds as the solo manager). */
export function rollCreatureDrops(sp: Species, random = Math.random): Record<string, number> {
  const items: Record<string, number> = {};
  for (const d of sp.drops) {
    const n = d.min + Math.floor(random() * (d.max - d.min + 1));
    if (n > 0) items[d.id] = (items[d.id] ?? 0) + n;
  }
  if (random() < sp.dnaChance) items.dna = (items.dna ?? 0) + 1;
  return items;
}

export class SimCreatures {
  readonly byId = new Map<number, SimCreature>();
  readonly grid = new SpatialGrid();
  private chunkIds = new Map<string, number[]>();
  private nextId = CREATURE_ID_BASE;
  private tick = 0;

  constructor(readonly seed: number) {}

  get count(): number {
    return this.byId.size;
  }

  /** The salvage/dive guard and monument guards ride the same spawn table. */
  private spawnY(sp: Species, x: number, z: number): number {
    const ground = terrainHeight(x, z, this.seed);
    if (sp.water) {
      const [lo, hi] = sp.altitude ?? [0.4, 0.8];
      const depth = WATER_LEVEL - lo - (((x * 13 + z * 7) % 100) / 100) * (hi - lo);
      return Math.min(WATER_LEVEL - 0.2, Math.max(depth, ground + 0.5));
    }
    if (sp.fly) return ground + (sp.altitude?.[0] ?? 15);
    return ground;
  }

  /** Spawn one creature (test fixture, or a chunk entering interest). */
  spawnAt(speciesId: string, x: number, z: number): SimCreature | null {
    const sp = SPECIES_BY_ID[speciesId];
    if (!sp || this.byId.size >= MAX_CREATURES) return null;
    let id = 0;
    for (let i = 0; i < CREATURE_ID_SPAN; i++) {
      const cand = CREATURE_ID_BASE + ((this.nextId - CREATURE_ID_BASE + i) % CREATURE_ID_SPAN);
      if (!this.byId.has(cand)) { id = cand; this.nextId = CREATURE_ID_BASE + ((cand - CREATURE_ID_BASE + 1) % CREATURE_ID_SPAN); break; }
    }
    if (!id) return null;
    const c: SimCreature = {
      id, species: sp.id, x, z, y: this.spawnY(sp, x, z),
      homeX: x, homeZ: z, heading: 0,
      hp: sp.hp, maxHp: sp.hp, attackCd: 0, chasing: false, chaseTarget: 0,
      wanderX: x, wanderZ: z, wanderT: 0, dead: false, deadUntil: 0,
    };
    this.byId.set(id, c);
    this.grid.set(id, x, z);
    return c;
  }

  /** Spawn/despawn chunk populations so every player has fauna in its ring. */
  syncChunks(players: Iterable<CreaturePlayer>): void {
    const needed = new Set<string>();
    for (const p of players) {
      const pcx = Math.floor(p.ms.x / CHUNK);
      const pcz = Math.floor(p.ms.z / CHUNK);
      for (let dx = -CREATURE_RING; dx <= CREATURE_RING; dx++) {
        for (let dz = -CREATURE_RING; dz <= CREATURE_RING; dz++) needed.add(`${pcx + dx},${pcz + dz}`);
      }
    }
    for (const [key, ids] of this.chunkIds) {
      if (needed.has(key)) continue;
      for (const id of ids) this.remove(id);
      this.chunkIds.delete(key);
    }
    for (const key of needed) {
      if (this.chunkIds.has(key) || this.byId.size >= MAX_CREATURES) continue;
      const [cx, cz] = key.split(',').map(Number);
      const ids: number[] = [];
      for (const s of spawnForChunk(cx, cz, this.seed)) {
        const c = this.spawnAt(s.species, s.x, s.z);
        if (!c) break;
        ids.push(c.id);
      }
      this.chunkIds.set(key, ids);
    }
  }

  private remove(id: number): void {
    this.byId.delete(id);
    this.grid.delete(id);
  }

  /** Advance AI, attacks and dead-creature expiry one server tick. */
  step(host: CreatureHost): void {
    this.tick++;
    const dt = TICK_DT;
    const players = [...host.players()].filter((p) => !p.dead);
    for (const c of this.byId.values()) {
      if (c.dead) {
        if (this.tick >= c.deadUntil) this.remove(c.id);
        continue;
      }
      const sp = SPECIES_BY_ID[c.species];
      if (!sp) continue;
      let target: CreaturePlayer | null = null;
      let best = Infinity;
      for (const p of players) {
        const d = Math.hypot(p.ms.x - c.x, p.ms.z - c.z);
        if (d < best) { best = d; target = p; }
      }
      // Same sight rule as solo: night stretches nocturnal senses and
      // shortens diurnal ones; passive species with no aggro never chase.
      const aggro = sp.aggro * (host.night
        ? (sp.nocturnal ? 1.5 : 0.45)
        : (sp.nocturnal ? 0.4 : 1));
      const chasing = !!target && aggro > 0 && best <= aggro && !sp.passive;
      c.chasing = chasing;
      c.chaseTarget = chasing && target ? target.id : 0;
      if (chasing && target) {
        const dx = target.ms.x - c.x, dz = target.ms.z - c.z;
        const d = Math.hypot(dx, dz) || 1;
        c.heading = Math.atan2(dx, dz);
        if (best > sp.attackRange) {
          const nx = c.x + (dx / d) * sp.speed * dt;
          const nz = c.z + (dz / d) * sp.speed * dt;
          this.moveTo(c, nx, nz);
        } else if (!sp.passive) {
          c.attackCd -= dt;
          if (c.attackCd <= 0) {
            host.attackPlayer(target.id, sp.damage, sp.name, c.x, c.z);
            c.attackCd = sp.attackInterval;
          }
        }
      } else {
        // Wander near home at a walking pace.
        c.wanderT -= dt;
        if (c.wanderT <= 0) {
          const a = Math.random() * Math.PI * 2;
          const r = 2 + Math.random() * 6;
          c.wanderX = c.homeX + Math.cos(a) * r;
          c.wanderZ = c.homeZ + Math.sin(a) * r;
          c.wanderT = 3 + Math.random() * 4;
        }
        const dx = c.wanderX - c.x, dz = c.wanderZ - c.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.5) {
          c.heading = Math.atan2(dx, dz);
          this.moveTo(c, c.x + (dx / d) * sp.speed * 0.35 * dt, c.z + (dz / d) * sp.speed * 0.35 * dt);
        }
      }
      this.grid.set(c.id, c.x, c.z);
    }
  }

  private moveTo(c: SimCreature, x: number, z: number): void {
    const sp = SPECIES_BY_ID[c.species];
    // Never walk onto open water or below it.
    if (!sp.water && terrainHeight(x, z, this.seed) < WATER_LEVEL - 0.5) return;
    c.x = x;
    c.z = z;
    c.y = this.spawnY(sp, x, z);
  }

  /**
   * Apply one hit. Returns null for an unknown/dead creature, otherwise the
   * creature and its rolled drops on the killing blow. Drops are rolled here
   * exactly once because the creature turns dead in the same call.
   */
  damage(id: number, dmg: number): { creature: SimCreature; killed: boolean; drops: Record<string, number> } | null {
    const c = this.byId.get(id);
    if (!c || c.dead || dmg <= 0) return null;
    c.hp = Math.max(0, c.hp - dmg);
    if (c.hp > 0) return { creature: c, killed: false, drops: {} };
    c.dead = true;
    c.deadUntil = this.tick + DEAD_TICKS;
    const sp = SPECIES_BY_ID[c.species];
    return { creature: c, killed: true, drops: sp ? rollCreatureDrops(sp) : {} };
  }

  /** Nearest creature along a ray, shared by the shooter's hit test. */
  raycast(
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    maxT: number,
    raySphere: (o: typeof origin, d: typeof dir, c: { x: number; y: number; z: number }, r: number, max: number) => number,
    near: Set<number>,
    rangeChunks: number,
  ): { id: number; t: number } | null {
    this.grid.queryInto(origin.x, origin.z, near, rangeChunks);
    let best: { id: number; t: number } | null = null;
    for (const id of near) {
      const c = this.byId.get(id);
      if (!c || c.dead) continue;
      const sp = SPECIES_BY_ID[c.species];
      if (!sp) continue;
      const center = { x: c.x, y: c.y + sp.size * 0.5, z: c.z };
      const t = raySphere(origin, dir, center, Math.max(0.3, sp.size * 0.4), best ? best.t : maxT);
      if (t >= 0 && (!best || t < best.t)) best = { id, t };
    }
    return best;
  }

  /** Snapshot data for one creature (hp is packed onto the wire). */
  visible(p: { x: number; z: number }, out: Set<number>, radiusChunks: number): Set<number> {
    return this.grid.queryInto(p.x, p.z, out, radiusChunks);
  }

  clear(): void {
    this.byId.clear();
    this.grid.clear();
    this.chunkIds.clear();
  }
}
