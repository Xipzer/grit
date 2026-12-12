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
import {
  callIn, createBrain, hurt, isHostile, perceive, sensesOf, steer, think, thinkCtx, wireMode,
} from '../../game/creatureBrain.ts';
import type { Brain, Noise, Steer, ThinkCtx } from '../../game/creatureBrain.ts';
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
/** Pack mates within this range answer a call (m). */
const PACK_R = 40;
const STEER: Steer = { x: 0, z: 0, speed: 0, face: false };
// Server fauna has no fire input yet: campfires there carry no lit state.
const CTX: ThinkCtx = thinkCtx();
/** At most this many pack mates answer one call. */
const PACK_ANSWER = 2;
const NO_NOISE: Noise[] = [];

export interface CreaturePlayer {
  id: number;
  ms: { x: number; y: number; z: number; vx?: number; vz?: number; sprinting?: boolean };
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
  /** AI state this tick: true while hunting a player (stalk, pursue,
   *  attack; test/observability). */
  chasing: boolean;
  /** Shared decision layer (awareness, mode, memory). */
  brain: Brain;
  /** Player this creature is watching or hunting (0 none). */
  target: number;
  dead: boolean;
  deadUntil: number;
}

export interface CreatureHost {
  /** Server-owned day/night phase: nocturnal species hunt after dusk. */
  night: boolean;
  players(): Iterable<CreaturePlayer>;
  /** Noises players made this tick (shots, harvesting, footfalls). */
  noises?: readonly Noise[];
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
      hp: sp.hp, maxHp: sp.hp, chasing: false,
      brain: createBrain(x, z), target: 0, dead: false, deadUntil: 0,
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

  /** Heightfield line of sight (the server has no foliage colliders). */
  private los(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(d / 1.5);
    for (let i = 1; i < n; i++) {
      const k = i / n;
      if (terrainHeight(ax + (bx - ax) * k, az + (bz - az) * k, this.seed) > ay + (by - ay) * k) return false;
    }
    return true;
  }

  /** Advance AI, attacks and dead-creature expiry one server tick. */
  step(host: CreatureHost): void {
    this.tick++;
    const dt = TICK_DT;
    const players = [...host.players()].filter((p) => !p.dead);
    const noises = host.noises ?? NO_NOISE;
    for (const c of this.byId.values()) {
      if (c.dead) {
        if (this.tick >= c.deadUntil) this.remove(c.id);
        continue;
      }
      const sp = SPECIES_BY_ID[c.species];
      if (!sp) continue;
      const s = sensesOf(sp);
      const b = c.brain;
      // Keep the player it is already dealing with; otherwise watch the
      // nearest one.
      let target = b.mode !== 'idle' && b.mode !== 'wander' ? players.find((p) => p.id === c.target) ?? null : null;
      if (!target) {
        let best = Infinity;
        for (const p of players) {
          const d = Math.hypot(p.ms.x - c.x, p.ms.z - c.z);
          if (d < best) { best = d; target = p; }
        }
      }
      c.target = target ? target.id : 0;
      const tx = target ? target.ms.x : c.x, tz = target ? target.ms.z : c.z;
      const dx = tx - c.x, dz = tz - c.z;
      const dist = target ? Math.hypot(dx, dz) : Infinity;
      const eye = c.y + sp.size * 0.8;
      const moving = target ? Math.hypot(target.ms.vx ?? 0, target.ms.vz ?? 0) > 1 : false;
      perceive(b, sp, s, {
        dx, dy: target ? target.ms.y + 1.2 - eye : 0, dz,
        fx: Math.sin(c.heading), fz: Math.cos(c.heading),
        night: host.night,
        motion: target?.ms.sprinting ? 2 : moving ? 1 : 0,
        los: () => !target || this.los(c.x, eye, c.z, tx, target.ms.y + 1.2, tz),
        noises,
        x: c.x, z: c.z,
        none: !target,
      }, dt);
      CTX.x = c.x; CTX.z = c.z; CTX.dist = dist; CTX.tx = tx; CTX.tz = tz;
      CTX.hpFrac = c.hp / c.maxHp; CTX.fly = !!sp.fly;
      think(b, sp, s, CTX, dt);
      for (const e of b.events) {
        // A bite needs reach and a clear line (no biting through a hill).
        if (e === 'strike' && target && dist < sp.attackRange * 1.4 &&
            this.los(c.x, eye, c.z, tx, target.ms.y + 1, tz)) {
          host.attackPlayer(target.id, sp.damage, sp.name, c.x, c.z);
        } else if (e === 'call' && sp.pack) {
          this.callPack(c, sp.id);
        }
      }
      b.events.length = 0;
      c.chasing = isHostile(b.mode);
      const w = steer(b, sp, s, CTX, STEER);
      const wx = w.x - c.x, wz = w.z - c.z;
      const wd = Math.hypot(wx, wz);
      if (w.speed > 0 && wd > 0.05) {
        const stepLen = Math.min(wd, w.speed * dt);
        this.moveTo(c, c.x + (wx / wd) * stepLen, c.z + (wz / wd) * stepLen);
        c.heading = Math.atan2(wx, wz);
      } else if (w.face && wd > 0.05) {
        c.heading = Math.atan2(wx, wz);
      }
      this.grid.set(c.id, c.x, c.z);
    }
  }

  /** Wire mode for the snapshot flags. */
  modeOf(c: SimCreature): number {
    return wireMode(c.brain.mode);
  }

  private callPack(c: SimCreature, species: string): void {
    let answered = 0;
    for (const o of this.byId.values()) {
      if (o === c || o.dead || o.species !== species) continue;
      if (Math.hypot(o.x - c.x, o.z - c.z) > PACK_R) continue;
      if (!callIn(o.brain, c.brain.lastX, c.brain.lastZ, 0.25 + Math.random() * 0.4)) continue;
      o.target = c.target;
      if (++answered >= PACK_ANSWER) break;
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
  damage(
    id: number, dmg: number, from?: { id: number; x: number; z: number },
  ): { creature: SimCreature; killed: boolean; drops: Record<string, number> } | null {
    const c = this.byId.get(id);
    if (!c || c.dead || dmg <= 0) return null;
    c.hp = Math.max(0, c.hp - dmg);
    if (c.hp > 0) {
      const sp = SPECIES_BY_ID[c.species];
      if (sp && from) {
        // The shooter becomes the target: hunters turn on them, prey runs.
        c.target = from.id;
        hurt(c.brain, sp, sensesOf(sp), from.x, from.z, c.hp / c.maxHp);
        if (c.brain.events.includes('call') && sp.pack) this.callPack(c, sp.id);
        c.brain.events.length = 0;
      }
      return { creature: c, killed: false, drops: {} };
    }
    c.brain.mode = 'dead';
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
