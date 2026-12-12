/**
 * Server-authoritative simulation.
 *
 * Owns players, combat, building/raiding, clans and the wipe cycle, and
 * produces per-client interest-filtered snapshots. Runs headless in Node
 * at a fixed TICK_RATE; the browser never decides any of this.
 */
import {
  TICK_RATE, TICK_MS, BUTTON, ENTITY_KIND, ENTITY_FLAG, INTEREST_CHUNKS, qpos, qangle8, placedFlags, creatureFlags,
} from '../protocol.ts';
import type { SnapshotEncoder } from '../protocol.ts';
import type { InputCmd, ActionCmd, Snapshot, EntityState } from '../protocol.ts';
import { SimWorld, PLACED_TYPE_LIST, placedTypeIndex } from './SimWorld.ts';
import type { SimWorldDef, SimWorldSave, SimPlaced } from './SimWorld.ts';
import {
  createSimPlayer, applyInputStep, playerFlags,
  addItem, removeItem, recordHistory, positionAt,
} from './SimPlayer.ts';
import type { SimPlayer } from './SimPlayer.ts';
import { SpatialGrid } from '../Interest.ts';
import { RaftFleet } from './RaftFleet.ts';
import type { FleetSave, HullHit } from './RaftFleet.ts';
import { SimCreatures } from './SimCreatures.ts';
import { NOISE_R } from '../../game/creatureBrain.ts';
import type { Noise } from '../../game/creatureBrain.ts';
import { smelt } from './smelt.ts';
import { openContainer } from './containers.ts';
import { packBag, unpackBag } from './bag.ts';
import { LOOT_ONLY } from '../../game/containers.ts';
import { runShop, shopSave, shopFromSave, SHOP_COST } from './shop.ts';
import type { Shop, ShopSave, ShopResult } from './shop.ts';
import { craft, inventoryIntent } from './craft.ts';
import { STORAGE_OPS, BOX_REACH, storageIntent, parseDrop } from './storage.ts';
import { sanitizeBoxLabel } from '../../game/storageBox.ts';
import { decayPlaced, repairPlaced } from './raid.ts';
import { guardMovement } from './anticheat.ts';
import { consume, resetStats, stepStats } from './consume.ts';
import { burnCampfires, campfireAction, isLit, litFires, nearLit, WARMTH_REACH } from './campfire.ts';
import { CURRENT_GENERATION, selectGeneration } from '../../world/generation.ts';
import { advanceTimeOfDay, isNight } from '../../world/dayCycle.ts';
import {
  StructureMaterial, materialCost, materialOf, normalizeMaterial, weaponDamageKind,
} from '../../world/structureMaterials.ts';
import { raySphere, rayAABB, viewDir } from './raycast.ts';
import type { Vec3 } from './raycast.ts';
import { ITEMS } from '../../game/items.ts';
import { SPECIES_INDEX } from '../../game/creatures.ts';
import { recipeById } from '../../game/recipes.ts';
import { radiationRateAt } from '../../world/terrain.ts';
import type { MoveObj } from '../../game/movement.ts';

/** Owned-hull map updates: every 2 s at 20 Hz. */
export const OWNED_HULLS_TICKS = 40;

export interface SimEvent {
  /** Prevent delivery of private transactions to a reused numeric player ID. */
  recipient?: SimPlayer;
  type: string;
  payload: Record<string, unknown>;
  to: number | 'all' | 'others';
  except?: number;
}

export interface SimulationSave {
  version: 1;
  world: SimWorldSave;
  savedAt: number;
  /** Trade-post listings, escrow and held scrap (absent in older saves). */
  shops?: ShopSave[];
  /** Every server-owned hull (absent in older saves: the seed rafts). */
  vehicles?: FleetSave;
}

export interface SimulationOptions {
  spawnSpread?: number;
  dropInventoryOnDeath?: boolean;
  /** Authoritative finite-world definition (from the world lane's WorldDef). */
  worldDef?: SimWorldDef | null;
  /** Regenerate the WorldDef on wipe (e.g. generateWorld(seed)). */
  worldDefFor?: (seed: number) => SimWorldDef | null;
}

/** Credit cap: a quiet player banks at most this much (ms), one long tick. */
const MAX_INPUT_CREDIT_MS = 100;
/**
 * Most input frames applied per player per tick. A 1 ms frame costs a full
 * movement step, so without this a flood of tiny frames amplifies CPU work.
 * Honest clients send one or two frames per tick; the rest wait in the queue.
 */
const MAX_STEPS_PER_TICK = 4;
const MAX_INPUT_QUEUE = 32;
/** Structures one player may own: bounds entity growth, save size and griefing. */
const MAX_PLACED_PER_PLAYER = 512;
/** Build-placement rate: burst, then per second. */
const PLACE_BURST = 8;
const PLACE_PER_SEC = 20;
const RESPAWN_SECONDS = 3;
/** Chunk pregeneration: ring (chunks) around each player, ms per tick. */
const PREGEN_RING = 2;
const PREGEN_BUDGET_MS = 8;
/** Lag compensation: never rewind further than this (ticks; 250 ms). */
const MAX_REWIND_TICKS = 5;
/** Loot bags dropped on death. */
const BAG_ID_BASE = 40000;
const BAG_ID_SPAN = 20000;
const BAG_LIFETIME_TICKS = TICK_RATE * 300; // 5 min
const LOOT_REACH = 2.5;

export interface LootBag {
  id: number;
  x: number;
  y: number;
  z: number;
  items: Record<string, number>;
  owner: number;
  expiresTick: number;
}

/** Outcome of one door action, mirrored in the private receipt. */
export interface DoorResult {
  op: string;
  reason: string | null;
  placedId: number | null;
  locked: boolean;
  open: boolean;
}

const DOOR_REACH = 6;
const CODE_RE = /^\d{4,12}$/;
/** Wrong codes before a short lockout: a 4-digit code is not brute-forceable. */
const DOOR_ATTEMPTS = 3;
const DOOR_LOCKOUT_TICKS = TICK_RATE * 5;

/** Outcome of one clan/storage action, mirrored in the private receipt. */
export interface ClanResult {
  op: string;
  reason: string | null;
  clan: string | null;
  members: { id: number; name: string }[];
  storage: Record<string, number>;
  moved: [string, number][];
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export class Simulation {
  readonly world: SimWorld;
  private rafts: RaftFleet;
  readonly players = new Map<number, SimPlayer>();
  readonly clans = new Map<string, Set<number>>();
  readonly invites = new Map<number, string>();
  /** One shared 24-slot storage container per clan (session state). */
  readonly clanStorage = new Map<string, Record<string, number>>();
  /** Trade posts by placed id: listings, escrow and held scrap. */
  readonly shops = new Map<number, Shop>();
  /** Clans kept only for a reconnect window, with the time they emptied. */
  private clanParkedAt = new Map<string, number>();
  readonly opts: SimulationOptions;
  maxPlayers = 128;
  tick = 0;
  wipeSerial = 0;
  /** Authoritative day/night phase (0..1); one clock for every player. */
  timeOfDay = 0.25;
  events: SimEvent[] = [];

  readonly bags = new Map<number, LootBag>();
  /** Server-owned fauna: spawns, movement, attacks and drops. */
  readonly creatures: SimCreatures;
  private nextBag = 0;
  private bagGrid = new SpatialGrid();
  private nearBags = new Set<number>();
  private nearCreatures = new Set<number>();
  /** Noises made since the last fauna tick. */
  private noises: Noise[] = [];
  private tmpPos = { x: 0, y: 0, z: 0 };
  private playerGrid = new SpatialGrid();
  private placedGrid = new SpatialGrid();
  private nearPlayers = new Set<number>();
  private nearPlaced = new Set<number>();

  constructor(seed: number, opts: SimulationOptions = {}) {
    this.world = new SimWorld(seed, opts.worldDef ?? null);
    this.rafts = new RaftFleet(seed, this.placedAround);
    this.creatures = new SimCreatures(seed);
    this.opts = opts;
  }

  private vehiclePlaced = new Set<number>();
  /** Placed structures within a chunk of (x, z), for vehicle collision. */
  private placedAround = (x: number, z: number): SimPlaced[] => {
    this.placedGrid.queryInto(x, z, this.vehiclePlaced, 1);
    const out: SimPlaced[] = [];
    for (const id of this.vehiclePlaced) {
      const s = this.world.placedById(id);
      if (s) out.push(s);
    }
    return out;
  };

  // ------------------------------------------------------------- lifecycle

  get seed(): number {
    return this.world.seed;
  }

  addPlayer(name: string, admin = false): SimPlayer | null {
    if (this.players.size >= this.maxPlayers) return null;
    let id = 0;
    for (let i = 1; i <= this.maxPlayers; i++) {
      if (!this.players.has(i)) { id = i; break; }
    }
    if (id === 0) return null;
    const spawn = this.spawnPointFor(id);
    const p = createSimPlayer(id, name, spawn, admin);
    p.lastInputTick = this.tick;
    this.players.set(id, p);
    this.playerGrid.set(id, spawn.x, spawn.z);
    this.events.push({ type: 'join', payload: { id, name }, to: 'others', except: id });
    return p;
  }

  removePlayer(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    if (p.clan) this.leaveClan(p, false);
    this.rafts.release(p);
    this.players.delete(id);
    this.playerGrid.delete(id);
    this.events.push({ type: 'leave', payload: { id, name: p.name }, to: 'all' });
  }

  private spawnPointFor(id: number): { x: number; y: number; z: number } {
    const base = this.world.spawn();
    const spread = this.opts.spawnSpread ?? 0;
    if (spread <= 0) return base;
    // Deterministic ring so a load test spreads 128 bots over the map.
    const angle = id * 2.399963;
    const maxRadius = this.world.worldDef ? this.world.worldDef.extent * 0.9 : spread;
    const radius = Math.min(spread, maxRadius) * Math.sqrt((id % 128) / 128);
    let x = base.x + Math.cos(angle) * radius;
    let z = base.z + Math.sin(angle) * radius;
    const b = this.world.bounds;
    if (b) {
      x = clamp(x, b.minX + 1, b.maxX - 1);
      z = clamp(z, b.minZ + 1, b.maxZ - 1);
    }
    return { x, y: this.world.heightAt(x, z) + 0.01, z };
  }

  private respawn(p: SimPlayer): void {
    const spawn = this.spawnPointFor(p.id);
    p.ms.x = spawn.x;
    p.ms.y = spawn.y;
    p.ms.z = spawn.z;
    p.ms.vx = 0;
    p.ms.vy = 0;
    p.ms.vz = 0;
    p.health = 100;
    p.stamina = 100;
    resetStats(p);
    p.dead = false;
    p.inventory = { rock: 1 };
    p.inventoryRevision++;
    this.playerGrid.set(p.id, spawn.x, spawn.z);
    this.events.push({ type: 'respawn', payload: { id: p.id }, to: 'all' });
  }

  // ----------------------------------------------------------------- input

  queueInput(id: number, cmd: InputCmd): void {
    const p = this.players.get(id);
    if (!p || cmd.seq <= (p.inputQueue.at(-1)?.seq ?? p.ackedSeq)) return;
    p.inputQueue.push(cmd);
    if (p.inputQueue.length > MAX_INPUT_QUEUE) p.inputQueue.shift();
    p.lastInputTick = this.tick;
  }

  // ------------------------------------------------------------------ tick

  step(): void {
    this.tick++;
    for (const p of this.players.values()) {
      if (p.dead) {
        if (this.tick >= p.respawnTick) this.respawn(p);
        else continue;
      }
      // Swing time elapses with server time, not with client input.
      p.harvestCooldown = Math.max(0, p.harvestCooldown - 1 / TICK_RATE);
      // Simulated-time credit: a client can only ever spend time that really
      // passed. An honest client sends one input per tick carrying one tick
      // of dt, so its credit never exceeds one tick and 100 ms frames still
      // apply whole; a liar sending 100 ms per tick cannot run 2x the world.
      p.inputCreditMs = Math.min(p.inputCreditMs + TICK_MS, MAX_INPUT_CREDIT_MS);
      if (p.raftId) {
        // Latest input wins. More frames cannot advance hull time.
        const cmd = p.inputQueue.at(-1);
        p.inputQueue.length = 0;
        if (cmd) {
          p.ackedSeq = cmd.seq;
          p.yaw = cmd.yaw;
          p.pitch = cmd.pitch;
          if (cmd.renderTick) p.renderTick = cmd.renderTick;
          this.rafts.paddle(p, cmd, this.tick);
        }
        // The passenger seat is the shooter seat: the held weapon fires
        // from it (drivers keep their hands on the controls).
        p.fireCooldown = Math.max(0, p.fireCooldown - 1 / TICK_RATE);
        if (cmd && cmd.buttons & BUTTON.FIRE) this.tryShoot(p);
        continue;
      }
      let steps = 0;
      while (p.inputQueue.length > 0 && p.inputCreditMs > 0 && steps < MAX_STEPS_PER_TICK) {
        const cmd = p.inputQueue[0];
        if (cmd.raftId) { p.inputQueue.shift(); p.ackedSeq = cmd.seq; continue; } // stale paddle after exit
        // A frame is applied whole or not at all: with the credit capped at
        // one long tick, any frame waits at most one tick for its time.
        if (cmd.dtMs > p.inputCreditMs) break;
        p.inputQueue.shift();
        p.inputCreditMs -= cmd.dtMs;
        steps++;
        const fromX = p.ms.x, fromZ = p.ms.z;
        applyInputStep(p, cmd, this.world);
        // The position guard: one step cannot outrun the speed cap.
        guardMovement(p, fromX, fromZ, cmd.dtMs / 1000);
        if (cmd.buttons & BUTTON.FIRE) this.tryShoot(p);
        if (cmd.buttons & BUTTON.PLACE) this.tryPlaceFromInput(p);
      }
      this.playerGrid.set(p.id, p.ms.x, p.ms.z);
      // Idle timeout is enforced by the server transport layer.
    }
    for (const hit of this.rafts.step(this.world, this.players, this.tick)) this.vehicleHit(hit, 0);
    if (this.tick % OWNED_HULLS_TICKS === 0) this.sendOwnedHulls();
    for (const p of this.players.values()) {
      if (p.raftId) this.playerGrid.set(p.id, p.ms.x, p.ms.z);
      recordHistory(p, this.tick);
    }
    // Fauna: chunk populations follow players, then one AI tick. Footfalls
    // are this tick's noises alongside shots and harvesting.
    for (const p of this.players.values()) {
      if (p.dead || p.raftId || !p.ms.onGround || Math.hypot(p.ms.vx, p.ms.vz) < 1) continue;
      this.noises.push({ x: p.ms.x, z: p.ms.z, r: p.ms.sprinting ? NOISE_R.sprint : NOISE_R.step, kind: p.ms.sprinting ? 'sprint' : 'step' });
    }
    this.creatures.syncChunks(this.players.values());
    this.creatures.step({
      night: isNight(this.timeOfDay),
      noises: this.noises,
      players: () => this.players.values(),
      attackPlayer: (targetId, dmg, name, fromX, fromZ) => {
        const target = this.players.get(targetId);
        if (target) this.damageFromCreature(target, dmg, name, fromX, fromZ);
      },
    });
    this.noises.length = 0;
    // Base decay: the same rate and material resistance as solo Upkeep,
    // applied at 4 Hz to keep the placed-list sweep cheap.
    if (this.tick % 5 === 0) {
      for (const gone of decayPlaced(this.world, 5 / TICK_RATE)) {
        this.placedGrid.delete(gone.id);
        this.events.push({
          type: 'structureHit',
          payload: { id: gone.id, by: 0, destroyed: true, hp: 0, decay: true },
          to: 'all',
        });
      }
    }
    // Survival: the shared model at 4 Hz over the server's own lit fires.
    if (this.tick % 5 === 0) {
      const dt = 5 / TICK_RATE;
      for (const id of burnCampfires(this.world, dt)) {
        this.events.push({ type: 'campfireOut', payload: { id }, to: 'all' });
      }
      for (const id of this.world.tickContainerRespawns(dt, this.playerPoints())) {
        this.events.push({ type: 'containerRespawn', payload: { id }, to: 'all' });
      }
      const fires = litFires(this.world);
      for (const p of this.players.values()) {
        if (p.dead) continue;
        const nearFire = nearLit(fires, p.ms.x, p.ms.z, WARMTH_REACH);
        const ctx = {
          inWater: p.ms.inWater,
          nearFire,
          sprinting: p.ms.sprinting,
          moving: Math.hypot(p.ms.vx, p.ms.vz) > 0.1,
          timeOfDay: this.timeOfDay,
          radiation: radiationRateAt(p.ms.x, p.ms.y, p.ms.z, this.seed),
          // Weather is browser presentation; the server model uses its
          // neutral temperature offset.
          tempMod: 0,
        };
        if (stepStats(p, dt, ctx)) this.kill(p, null, 'exposure');
      }
    }
    // Stats reach each client once a second (private, like a receipt).
    if (this.tick % TICK_RATE === 0) {
      for (const p of this.players.values()) {
        this.events.push({
          type: 'stats',
          payload: {
            health: Math.round(p.health * 10) / 10,
            hunger: Math.round(p.stats.hunger * 10) / 10,
            thirst: Math.round(p.stats.thirst * 10) / 10,
            temp: Math.round(p.stats.temp * 10) / 10,
            bleeding: p.stats.bleeding,
            radiation: Math.round(p.stats.radiation * 10) / 10,
            stamina: Math.round(Math.min(p.stamina, 100 - p.stats.radiation)),
          },
          to: p.id,
        });
      }
    }
    // The server clock: advance every tick, broadcast once a second so every
    // client renders the same phase without a per-frame event.
    this.timeOfDay = advanceTimeOfDay(this.timeOfDay, 1 / TICK_RATE);
    if (this.tick % TICK_RATE === 0) {
      this.events.push({ type: 'time', payload: { timeOfDay: Math.round(this.timeOfDay * 1e5) / 1e5 }, to: 'all' });
    }
    for (const b of this.bags.values()) {
      if (this.tick >= b.expiresTick) this.removeBag(b.id);
    }
    this.pregenCount = this.world.pregenerate(this.playerPoints(), PREGEN_RING, PREGEN_BUDGET_MS);
    if (this.clanParkedAt.size) this.pruneClans(Date.now());
  }

  // ------------------------------------------------------------- loot bags

  private dropBag(owner: SimPlayer, items: Record<string, number>): LootBag | null {
    return this.dropBagAt(owner.ms.x, owner.ms.y, owner.ms.z, items, owner.id);
  }

  private dropBagAt(x: number, y: number, z: number, items: Record<string, number>, ownerId: number): LootBag | null {
    if (Object.keys(items).length === 0) return null;
    let id = 0;
    for (let i = 0; i < BAG_ID_SPAN; i++) {
      const cand = BAG_ID_BASE + ((this.nextBag + i) % BAG_ID_SPAN);
      if (!this.bags.has(cand)) { id = cand; this.nextBag = (cand - BAG_ID_BASE + 1) % BAG_ID_SPAN; break; }
    }
    if (!id) return null;
    const b: LootBag = {
      id, x, y, z,
      items: { ...items }, owner: ownerId,
      expiresTick: this.tick + BAG_LIFETIME_TICKS,
    };
    this.bags.set(id, b);
    this.bagGrid.set(id, b.x, b.z);
    return b;
  }

  private removeBag(id: number): void {
    this.bags.delete(id);
    this.bagGrid.delete(id);
  }

  /**
   * Drop part of the bag on the ground in front of the player. Drops land
   * in the player's own fresh bag when one is close, so emptying a stack
   * slot by slot makes one bag, not a pile.
   */
  private dropAction(p: SimPlayer, payload: Record<string, unknown>): {
    op: string; reason: string | null; dropped: [string, number] | null; bag: number | null;
  } {
    const parsed = parseDrop(p, payload);
    if (typeof parsed === 'string') return { op: 'drop', reason: parsed, dropped: null, bag: null };
    const [item, count] = parsed;
    const dir = viewDir(p.yaw, 0);
    const x = p.ms.x + dir.x * 1.1;
    const z = p.ms.z + dir.z * 1.1;
    let bag: LootBag | null = null;
    this.bagGrid.queryInto(x, z, this.nearBags, 1);
    for (const id of this.nearBags) {
      const b = this.bags.get(id);
      if (b && b.owner === p.id && Math.hypot(b.x - x, b.z - z) < 1.5) { bag = b; break; }
    }
    removeItem(p, item, count);
    if (bag) {
      bag.items[item] = (bag.items[item] ?? 0) + count;
      bag.expiresTick = this.tick + BAG_LIFETIME_TICKS;
    } else {
      bag = this.dropBagAt(x, p.ms.y, z, { [item]: count }, p.id);
      if (!bag) {
        addItem(p, item, count); // no bag id free: undo, nothing lost
        return { op: 'drop', reason: 'Cannot drop here', dropped: null, bag: null };
      }
    }
    return { op: 'drop', reason: null, dropped: [item, count], bag: bag.id };
  }

  /** Box ops: find the box, check reach, then let storageIntent decide. */
  private storageAction(p: SimPlayer, op: string, payload: Record<string, unknown>): {
    op: string; reason: string | null; moved: [string, number][]; box: { id: number; items: Record<string, number>; label: string } | null;
  } {
    const boxId = Number(payload.box);
    const placed = Number.isSafeInteger(boxId) ? this.world.placedById(boxId) : undefined;
    if (!placed || placed.type !== 'storage_box') return { op, reason: 'No storage box', moved: [], box: null };
    if (Math.hypot(placed.x + 0.5 - p.ms.x, placed.z + 0.5 - p.ms.z) > BOX_REACH) {
      return { op, reason: 'Too far from the box', moved: [], box: null };
    }
    const view = () => ({ id: placed.id, items: { ...(placed.extra?.items ?? {}) }, label: placed.extra?.label ?? '' });
    if (op === 'boxLabel') {
      // A label is the owner's: anyone may use an unlocked box, but only
      // the player who placed it names it.
      if (placed.ownerId !== p.id) return { op, reason: 'Only the owner can rename this box', moved: [], box: view() };
      const label = sanitizeBoxLabel(payload.label);
      if (label === null) return { op, reason: 'Bad label', moved: [], box: view() };
      const extra: NonNullable<SimPlaced['extra']> = { ...placed.extra, label };
      if (!label) delete extra.label;
      placed.extra = extra;
      return { op, reason: null, moved: [], box: view() };
    }
    const items = { ...(placed.extra?.items ?? {}) };
    const result = storageIntent(p, items, op, payload);
    placed.extra = { ...placed.extra, items };
    return { op, ...result, box: view() };
  }


  /** Snapshot flags for a structure: material, plus door open/locked state. */
  private placedFlagsFor(s: SimPlaced): number {
    const door = s.type === 'door' ? { open: !!s.extra?.open, locked: !!s.extra?.code } : undefined;
    return placedFlags(materialOf(s.extra), door, isLit(s));
  }

  /**
   * Take everything from the nearest bag in reach. The caller builds the
   * private receipt; peers only hear which bag went and who took it.
   */
  /**
   * Take everything from the nearest bag in reach. The caller builds the
   * private receipt; peers only hear which bag went and who took it.
   */
  private lootNearestBag(p: SimPlayer): LootBag | null {
    let best: LootBag | null = null;
    let bestD = LOOT_REACH;
    this.bagGrid.queryInto(p.ms.x, p.ms.z, this.nearBags, 1);
    for (const id of this.nearBags) {
      const b = this.bags.get(id);
      if (!b) continue;
      const d = Math.hypot(b.x - p.ms.x, b.y - p.ms.y, b.z - p.ms.z);
      if (d <= bestD) { bestD = d; best = b; }
    }
    if (!best) return null;
    for (const [item, n] of Object.entries(best.items)) addItem(p, item, n);
    this.removeBag(best.id);
    // Contents stay private: the receipt carries them, the broadcast does not.
    this.events.push({ type: 'looted', payload: { bag: best.id, by: p.id }, to: 'all' });
    return best;
  }

  /** Private receipt for one bag pickup (E or the loot action). */
  private lootReceipt(p: SimPlayer, actionId: number, bag: LootBag | null, reason: string | null): void {
    p.lastLoot = {
      action: 'loot', actionId, ok: reason === null, reason,
      bag: bag?.id ?? null, items: bag?.items ?? {}, inventory: { ...p.inventory },
    };
    this.events.push({ type: 'action', to: p.id, recipient: p, payload: p.lastLoot });
  }

  /**
   * Hand over every event raised since the last drain: during the tick and
   * between ticks (actions, joins arrive whenever their frame does).
   */
  drainEvents(): SimEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /** Chunks generated ahead of players during the last tick. */
  pregenCount = 0;

  private *playerPoints(): Iterable<{ x: number; z: number }> {
    for (const p of this.players.values()) yield p.ms;
  }

  /** Warm the chunk cache around spawn before the first player joins. */
  warmSpawn(ring = 2): number {
    const s = this.world.spawn();
    return this.world.pregenerate([s], ring, Infinity);
  }

  // --------------------------------------------------------------- actions

  applyAction(id: number, cmd: ActionCmd): void {
    const p = this.players.get(id);
    if (!p || cmd.actionId <= p.ackedAction) return; // ordered WS; retries already acked
    p.ackedAction = cmd.actionId;
    const ok = (reason?: string): void => {
      this.events.push({
        type: 'action',
        payload: { actionId: cmd.actionId, action: cmd.type, ok: !reason, reason: reason ?? null },
        to: id,
      });
    };
    switch (cmd.type) {
      case 'smelt': {
        const { recipeId, batches } = cmd.payload ?? {};
        const result = smelt(p, this.world, recipeId, batches);
        p.lastSmelt = {
          action: 'smelt', actionId: cmd.actionId, recipeId: typeof recipeId === 'string' ? recipeId.slice(0, 32) : '',
          ok: !result.reason, ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastSmelt });
        break;
      }
      case 'openContainer': {
        const { id: containerId, openedWithE } = cmd.payload ?? {};
        const result = openContainer(p, this.world, containerId, openedWithE === true);
        p.lastContainer = {
          action: 'openContainer', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastContainer });
        if (result.depleted) this.announceDepleted(result.containerId);
        break;
      }
      case 'boardRaft': ok(this.rafts.board(p, cmd.payload?.raftId)); break;
      case 'exitRaft': ok(this.rafts.exit(p, cmd.payload?.raftId, this.world)); break;
      case 'vehicle': {
        // Kit deploy and boat refuel touch the bag: a private receipt that
        // carries the committed inventory, like craft.
        const op = cmd.payload?.op;
        const result = op === 'deploy' ? this.rafts.deploy(p, cmd.payload?.kit, cmd.payload?.yaw, this.world)
          : op === 'fuel' ? this.rafts.refuel(p)
          : op === 'repair' ? this.rafts.repair(p, cmd.payload?.hullId)
          : { reason: 'Unknown vehicle action', message: 'Unknown vehicle action', hullId: 0 };
        p.lastInventoryAction = {
          action: 'vehicle', actionId: cmd.actionId, op: op === 'fuel' || op === 'repair' ? op : 'deploy',
          ok: result.reason === null, ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastInventoryAction });
        break;
      }
      case 'select': {
        const held = String(cmd.payload.weapon ?? '');
        if (ITEMS[held]) p.inventory[held] = p.inventory[held] ?? 0;
        ok();
        break;
      }
      case 'shoot':
        this.tryShoot(p, cmd.actionId);
        ok();
        break;
      case 'place': {
        const reason = this.place(p, String(cmd.payload.type ?? ''), Number(cmd.payload.x), Number(cmd.payload.z), normalizeMaterial(cmd.payload.material));
        ok(reason);
        break;
      }
      case 'loot': {
        const bag = p.dead ? null : this.lootNearestBag(p);
        const reason = p.dead ? 'dead' : bag ? null : 'no bag in reach';
        this.lootReceipt(p, cmd.actionId, bag, reason);
        break;
      }
      case 'harvest': {
        // E on a loot bag loots it; otherwise harvest the nearest resource.
        if (p.dead) { ok('dead'); break; }
        const bag = this.lootNearestBag(p);
        if (bag) { this.lootReceipt(p, cmd.actionId, bag, null); break; }
        ok(this.harvest(p));
        break;
      }
      case 'chat': {
        const text = String(cmd.payload.text ?? '').slice(0, 240);
        // The channel rides along so receivers can split Global from Local;
        // any other value is treated as global.
        const channel = cmd.payload.channel === 'local' ? 'local' : 'global';
        if (text) this.events.push({ type: 'chat', payload: { from: p.id, name: p.name, text, channel }, to: 'all' });
        ok();
        break;
      }
      case 'clan': {
        const result = this.clanAction(p, String(cmd.payload.op ?? ''), cmd.payload);
        p.lastClan = {
          action: 'clan', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastClan });
        break;
      }
      case 'shop': {
        const op = String(cmd.payload.op ?? '');
        const result = op === 'place'
          ? this.placeTradePost(p, Number(cmd.payload.x), Number(cmd.payload.z))
          : runShop(p, this.world, this.shops, op, cmd.payload);
        p.lastShop = {
          action: 'shop', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastShop });
        break;
      }
      case 'door': {
        const result = this.doorAction(p, String(cmd.payload.op ?? ''), cmd.payload);
        p.lastDoor = {
          action: 'door', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastDoor });
        break;
      }
      case 'craft': {
        const result = craft(p, this.world, cmd.payload?.recipeId, cmd.payload?.count ?? 1);
        p.lastInventoryAction = {
          action: 'craft', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastInventoryAction });
        break;
      }
      case 'inventory': {
        const payload = (cmd.payload ?? {}) as Record<string, unknown>;
        const op = String(payload.op ?? '');
        const result = STORAGE_OPS.has(op) ? this.storageAction(p, op, payload)
          : op === 'drop' ? this.dropAction(p, payload)
          : inventoryIntent(p, payload);
        const receipt = {
          action: 'inventory', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        // A box look (the crosshair preview polls it) changes nothing, so it
        // must not displace the last real action reconnect recovery replays.
        if (op !== 'boxView') p.lastInventoryAction = receipt;
        this.events.push({ type: 'action', to: id, recipient: p, payload: receipt });
        break;
      }
      case 'repair': {
        const result = repairPlaced(p, this.world, cmd.payload?.placedId);
        p.lastInventoryAction = {
          action: 'repair', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastInventoryAction });
        break;
      }
      case 'campfire': {
        const result = campfireAction(p, this.world, cmd.payload ?? {});
        p.lastInventoryAction = {
          action: 'campfire', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastInventoryAction });
        break;
      }
      case 'consume': {
        const result = consume(p, cmd.payload?.item);
        p.lastInventoryAction = {
          action: 'consume', actionId: cmd.actionId, ok: result.reason === null,
          ...result, inventory: { ...p.inventory },
        };
        this.events.push({ type: 'action', to: id, recipient: p, payload: p.lastInventoryAction });
        break;
      }
      case 'respawn':
        if (p.dead) this.respawn(p);
        ok();
        break;
      case 'admin':
        ok(this.adminAction(p, cmd.payload));
        break;
      default:
        ok(`unknown action ${cmd.type}`);
    }
  }

  // ---------------------------------------------------------------- combat

  /** Owners' map markers: each player who deployed hulls gets a private
   *  list of them, wherever they are, every OWNED_HULLS_TICKS (and one
   *  empty list once the last is gone). */
  private sendOwnedHulls(): void {
    for (const p of this.players.values()) {
      const hulls = this.rafts.ownedBy(p.name);
      if (!hulls.length && !this.ownedSent.has(p)) continue;
      if (hulls.length) this.ownedSent.add(p); else this.ownedSent.delete(p);
      this.events.push({ type: 'ownedVehicles', to: p.id, recipient: p, payload: { hulls } });
    }
  }
  private readonly ownedSent = new WeakSet<SimPlayer>();

  private tryShoot(p: SimPlayer, actionId = 0): void {
    if (p.dead) return;
    // Clamp a forged render tick to a real past tick the shooter could know.
    if (p.renderTick < 0 || p.renderTick > this.tick) p.renderTick = this.tick;
    if (p.fireCooldown > 0) return;
    if (p.raftId && !this.rafts.isPassenger(p)) return; // a driver cannot fire
    // Best owned firearm, else pistol, else melee.
    const weapon = this.heldWeapon(p);
    const def = ITEMS[weapon];
    if (!def || !def.damage) return;
    const ammo = def.ammo;
    if (ammo && !removeItem(p, ammo, 1)) return;
    p.fireCooldown = def.weapon?.fireInterval ?? 0.35;
    // Fauna hear it too: a gun carries, a melee swing barely does.
    this.noises.push({ x: p.ms.x, z: p.ms.z, r: ammo ? NOISE_R.shot : NOISE_R.melee, kind: ammo ? 'shot' : 'melee' });
    // Everyone else hears the shot (presentation: captions, later audio).
    // Positions are coarse on purpose; the receiver filters by distance.
    this.events.push({
      type: 'shot',
      payload: { id: p.id, x: Math.round(p.ms.x), z: Math.round(p.ms.z), weapon },
      to: 'others',
      except: p.id,
    });
    const origin: Vec3 = { x: p.ms.x, y: p.ms.y + 1.62, z: p.ms.z };
    const dir = viewDir(p.yaw, p.pitch);
    const range = def.weapon?.range ?? 100;

    // Lag compensation: test other players where this shooter SAW them
    // (their render tick, interpolated ~100 ms in the past), clamped so a
    // client cannot claim an arbitrarily old world.
    const rewindTick = p.renderTick > 0
      ? Math.max(this.tick - MAX_REWIND_TICKS, Math.min(this.tick, p.renderTick))
      : this.tick;
    const pos = this.tmpPos;

    // Players first (nearest hit wins against structures too).
    let bestT = range;
    let victim: SimPlayer | null = null;
    const rangeChunks = Math.ceil(range / 64) + 1;
    this.playerGrid.queryInto(p.ms.x, p.ms.z, this.nearPlayers, rangeChunks);
    for (const id of this.nearPlayers) {
      const other = this.players.get(id);
      if (!other || other.id === p.id || other.dead) continue;
      if (p.raftId && other.raftId === p.raftId) continue; // never your own crew
      if (rewindTick >= this.tick || !positionAt(other, rewindTick, pos)) {
        pos.x = other.ms.x; pos.y = other.ms.y; pos.z = other.ms.z;
      }
      const t = raySphere(origin, dir, { x: pos.x, y: pos.y + 0.9, z: pos.z }, 0.55, bestT);
      if (t >= 0 && t < bestT) { bestT = t; victim = other; }
    }

    // Placed structures (AABB over the grid cell), via the interest grid.
    let placedId = 0;
    let creatureId = 0;
    this.placedGrid.queryInto(p.ms.x, p.ms.z, this.nearPlaced, rangeChunks);
    for (const sid of this.nearPlaced) {
      const s = this.world.placedById(sid);
      if (!s) continue;
      const h = this.world.placedHeight(s.type, s.id);
      const t = rayAABB(origin, dir,
        { x: s.x, y: s.y, z: s.z },
        { x: s.x + 1, y: s.y + h, z: s.z + 1 },
        bestT);
      if (t >= 0 && t < bestT) { bestT = t; placedId = s.id; victim = null; creatureId = 0; }
    }

    // Server-owned fauna, nearest-hit against the same ray.
    const beast = this.creatures.raycast(origin, dir, bestT, raySphere, this.nearCreatures, rangeChunks);
    if (beast && beast.t < bestT) { bestT = beast.t; creatureId = beast.id; victim = null; placedId = 0; }

    // Hulls (a sphere over each body); never the shooter's own seat.
    let hullId = 0;
    const hull = this.rafts.raycast(origin, dir, bestT, raySphere, p.raftId);
    if (hull && hull.t < bestT) { bestT = hull.t; hullId = hull.id; victim = null; placedId = 0; creatureId = 0; }

    // World objects (boxes and nodes): a nearer object wins the ray. The
    // query is capped so one shot cannot generate chunks across the view.
    let objHit: MoveObj | null = null;
    for (const o of this.world.objectsNear(origin.x, origin.z, Math.min(bestT, 32))) {
      // Trunks are thin; the prop radius of a tree is its canopy.
      const r = o.type.startsWith('tree') ? 0.35 : Math.max(0.3, o.radius * o.scale);
      const t = raySphere(origin, dir, { x: o.x, y: o.y + 1, z: o.z }, r, bestT);
      if (t >= 0 && t < bestT) { bestT = t; objHit = o; victim = null; placedId = 0; creatureId = 0; hullId = 0; }
    }

    if (hullId) {
      const hit = this.rafts.damage(hullId, def.damage, 'weapon', this.players, this.world);
      if (hit) this.vehicleHit(hit, p.id);
    } else if (victim) {
      this.damagePlayer(victim, def.damage, p);
    } else if (creatureId) {
      const result = this.creatures.damage(creatureId, def.damage, { id: p.id, x: p.ms.x, z: p.ms.z });
      if (result) {
        const c = result.creature;
        if (!result.killed) {
          this.events.push({
            type: 'creatureHit',
            payload: { id: c.id, species: c.species, by: p.id, dmg: def.damage, hp: c.hp, maxHp: c.maxHp },
            to: 'all',
          });
        } else {
          // The killing blow rolls the drops once and turns the creature
          // dead in the same call, so no later hit can roll them again.
          const bag = this.dropBagAt(c.x, c.y, c.z, result.drops, 0);
          this.events.push({
            type: 'creatureDied',
            payload: { id: c.id, species: c.species, by: p.id, x: c.x, y: c.y, z: c.z,
              drops: result.drops, bag: bag?.id ?? null },
            to: 'all',
          });
        }
      }
    } else if (placedId) {
      const post = this.world.placedById(placedId);
      const destroyed = this.world.damagePlaced(placedId, def.damage, weaponDamageKind(def));
      if (destroyed && post?.type === 'trade_post') this.destroyShop(post);
      // A destroyed box spills its contents as a loot bag, never into the void.
      if (destroyed && post?.type === 'storage_box' && post.extra?.items) {
        this.dropBagAt(post.x + 0.5, post.y, post.z + 0.5, post.extra.items, post.ownerId);
      }
      const s = this.world.placedById(placedId);
      this.events.push({
        type: 'structureHit',
        payload: { id: placedId, by: p.id, destroyed, hp: s?.hp ?? 0 },
        to: 'others',
        except: p.id,
      });
      if (destroyed) this.placedGrid.delete(placedId);
    } else if (objHit) {
      this.damageObject(p, objHit, def.damage, actionId);
    }
  }

  /** Broadcast a hull losing integrity (everyone sees the wreck). */
  private vehicleHit(hit: HullHit, by: number): void {
    this.events.push({ type: 'vehicleHit', payload: { ...hit, by }, to: 'all' });
  }

  private heldWeapon(p: SimPlayer): string {
    const order = ['sniper', 'rifle', 'ak47', 'shotgun', 'pistol', 'spear', 'rock'];
    for (const w of order) if ((p.inventory[w] ?? 0) > 0) return w;
    return 'rock';
  }

  private damagePlayer(target: SimPlayer, dmg: number, attacker: SimPlayer): void {
    if (target.dead) return;
    if (target.clan && attacker.clan && target.clan === attacker.clan) return; // friendly fire off
    target.health = clamp(target.health - dmg, 0, 100);
    target.stats.health = target.health;
    this.events.push({
      type: 'hit',
      // fx/fz: where the hit came from, for the victim's direction marker.
      payload: { target: target.id, by: attacker.id, dmg, health: target.health, fx: attacker.ms.x, fz: attacker.ms.z },
      to: 'all',
    });
    if (target.health <= 0) this.kill(target, attacker);
  }

  /** A server-owned creature wounded a player (no player gets kill credit). */
  private damageFromCreature(target: SimPlayer, dmg: number, speciesName: string, fromX?: number, fromZ?: number): void {
    if (target.dead) return;
    target.health = clamp(target.health - dmg, 0, 100);
    target.stats.health = target.health;
    this.events.push({
      type: 'hit',
      payload: {
        target: target.id, by: 0, dmg, health: target.health, from: speciesName,
        ...(Number.isFinite(fromX) && Number.isFinite(fromZ) ? { fx: fromX, fz: fromZ } : {}),
      },
      to: 'all',
    });
    if (target.health <= 0) this.kill(target, null, speciesName);
  }

  private kill(victim: SimPlayer, killer: SimPlayer | null, byName?: string): void {
    this.rafts.release(victim);
    victim.dead = true;
    victim.health = 0;
    victim.stats.health = 0;
    victim.deaths++;
    if (killer) killer.kills++;
    victim.respawnTick = this.tick + RESPAWN_SECONDS * TICK_RATE;
    const dropped = this.opts.dropInventoryOnDeath === false ? {} : victim.inventory;
    if (this.opts.dropInventoryOnDeath !== false) { victim.inventory = {}; victim.inventoryRevision++; }
    const bag = this.dropBag(victim, dropped);
    this.events.push({
      type: 'death',
      payload: {
        id: victim.id, name: victim.name, by: killer?.id ?? 0,
        byName: killer?.name ?? byName ?? 'the wild',
        dropped, bag: bag ? bag.id : null,
        // Where the bag lies and when the server wakes the victim (HUD).
        x: victim.ms.x, z: victim.ms.z, respawnIn: RESPAWN_SECONDS,
      },
      to: 'all',
    });
  }

  // ------------------------------------------------------------- building

  private place(p: SimPlayer, type: string, x: number, z: number, material: StructureMaterial = 'wood'): string | undefined {
    if (p.dead) return 'Cannot build while dead';
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 'bad position';
    if (!PLACED_TYPE_LIST.includes(type)) return 'unknown structure';
    // Bounds on build placement: a per-player cap and a token bucket.
    if (this.world.placedByOwner(p.id) >= MAX_PLACED_PER_PLAYER) return 'Too many structures';
    const mat = normalizeMaterial(material);
    // Use a crafted wood item if carried, else pay the piece's cost in the
    // chosen material on the spot (Rust's building plan): the server is the
    // only one who can pay.
    let cost: Record<string, number> | null = null;
    if (mat === 'wood' && (p.inventory[type] ?? 0) > 0) {
      // paid below by removing the item
    } else {
      const r = recipeById(type);
      if (!r || r.level > 0 || r.smelt) return 'none in inventory';
      cost = materialCost(r.cost, mat);
      for (const [item, n] of Object.entries(cost)) {
        if ((p.inventory[item] ?? 0) < n) return `needs ${n} ${item}`;
      }
    }
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.world.contains(cx + 0.5, cz + 0.5)) return 'outside the world';
    if (Math.hypot(cx + 0.5 - p.ms.x, cz + 0.5 - p.ms.z) > 8) return 'too far';
    this.placedGrid.queryInto(cx + 0.5, cz + 0.5, this.nearPlaced, 0);
    for (const id of this.nearPlaced) {
      const s = this.world.placedById(id);
      if (s && s.x === cx && s.z === cz) return 'cell occupied';
    }
    // The rate limit is charged only to a placement that can happen.
    if (!this.takePlaceToken(p)) return 'Too fast';
    if (cost) for (const [item, n] of Object.entries(cost)) removeItem(p, item, n);
    else removeItem(p, type, 1);
    const s = this.world.addPlaced(type, cx, cz, p.id, undefined, mat);
    // A new fire starts lit, as in solo.
    if (type === 'campfire') s.extra = { ...s.extra, lit: 1 };
    this.placedGrid.set(s.id, cx + 0.5, cz + 0.5);
    this.events.push({
      type: 'placed',
      payload: { id: s.id, owner: p.id, type, x: cx, y: s.y, z: cz, hp: s.hp },
      to: 'all',
    });
    return undefined;
  }

  /** Raise a trade post owned by `p`; the post is a normal placed structure. */
  private placeTradePost(p: SimPlayer, x: number, z: number): ShopResult {
    const fail = (reason: string): ShopResult => ({ op: 'place', reason, postId: null,
      listings: [], pendingScrap: 0, moved: [] });
    if (p.dead) return fail('Cannot trade while dead');
    if (this.world.placedByOwner(p.id) >= MAX_PLACED_PER_PLAYER) return fail('Too many structures');
    if (!Number.isFinite(x) || !Number.isFinite(z)) return fail('bad position');
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.world.contains(cx + 0.5, cz + 0.5)) return fail('outside the world');
    if (Math.hypot(cx + 0.5 - p.ms.x, cz + 0.5 - p.ms.z) > 8) return fail('too far');
    this.placedGrid.queryInto(cx + 0.5, cz + 0.5, this.nearPlaced, 0);
    for (const id of this.nearPlaced) {
      const s = this.world.placedById(id);
      if (s && s.x === cx && s.z === cz) return fail('cell occupied');
    }
    for (const [item, n] of Object.entries(SHOP_COST)) {
      if ((p.inventory[item] ?? 0) < n) return fail(`needs ${n} ${item}`);
    }
    for (const [item, n] of Object.entries(SHOP_COST)) removeItem(p, item, n);
    const s = this.world.addPlaced('trade_post', cx, cz, p.id);
    this.placedGrid.set(s.id, cx + 0.5, cz + 0.5);
    this.shops.set(s.id, { postId: s.id, ownerId: p.id, listings: new Map(), pendingScrap: 0, nextListing: 1 });
    this.events.push({
      type: 'placed',
      payload: { id: s.id, owner: p.id, type: 'trade_post', x: cx, y: s.y, z: cz, hp: s.hp },
      to: 'all',
    });
    return { op: 'place', reason: null, postId: s.id, listings: [], pendingScrap: 0, moved: [] };
  }

  /** A raided trade post drops its escrow and held scrap as one loot bag. */
  private destroyShop(post: SimPlaced): void {
    const shop = this.shops.get(post.id);
    if (!shop) return;
    this.shops.delete(post.id);
    const items: Record<string, number> = {};
    for (const l of shop.listings.values()) items[l.item] = (items[l.item] ?? 0) + l.count;
    if (shop.pendingScrap > 0) items.scrap = (items.scrap ?? 0) + shop.pendingScrap;
    this.dropBagAt(post.x + 0.5, post.y, post.z + 0.5, items, shop.ownerId);
  }

  /** Build-placement rate limit: a burst, then one per 50 ms of server time. */
  private takePlaceToken(p: SimPlayer): boolean {
    const refill = Math.max(0, this.tick - p.placeRefillTick) * (PLACE_PER_SEC / TICK_RATE);
    p.placeTokens = Math.min(PLACE_BURST, p.placeTokens + refill);
    p.placeRefillTick = this.tick;
    if (p.placeTokens < 1) return false;
    p.placeTokens -= 1;
    return true;
  }

  private tryPlaceFromInput(p: SimPlayer): void {
    const type = ['wall', 'foundation', 'door'].find((t) => (p.inventory[t] ?? 0) > 0);
    if (!type) return;
    // In front of the player, on the grid.
    const x = Math.floor(p.ms.x - Math.sin(p.yaw) * 2);
    const z = Math.floor(p.ms.z - Math.cos(p.yaw) * 2);
    this.place(p, type, x, z);
  }

  // ------------------------------------------------------------- harvesting

  private harvest(p: SimPlayer): string | undefined {
    if (p.dead) return 'dead';
    // One swing per swing time of the held tool, like the browser's timed
    // swing: a client cannot mine faster by spamming the intent.
    if (p.harvestCooldown > 0) return 'swing in progress';
    // A real swing carries: nearby fauna hear the work.
    this.noises.push({ x: p.ms.x, z: p.ms.z, r: NOISE_R.harvest, kind: 'harvest' });
    const objs = this.world.objectsNear(p.ms.x, p.ms.z, 3);
    let best: (typeof objs)[number] | null = null;
    let bestD = Infinity;
    for (const o of objs) {
      // Containers are opened by the dedicated container transaction, never
      // harvested as a generic resource (that paid a made-up scrap drop).
      if (LOOT_ONLY.has(o.type)) continue;
      const d = Math.hypot(o.x - p.ms.x, o.z - p.ms.z);
      if (d < bestD) { bestD = d; best = o; }
    }
    if (!best) return 'nothing in reach';
    const tool = this.heldWeapon(p);
    const def = ITEMS[tool];
    p.harvestCooldown = def?.weapon?.swingTime ?? 0.6;
    this.damageObject(p, best, def?.damage ?? 3);
    return undefined;
  }

  /**
   * Tell every client an emptied container is gone. Only the id: what was
   * inside stays in the looter's private receipt.
   */
  private announceDepleted(id: string): void {
    this.events.push({ type: 'depleted', payload: { id }, to: 'all' });
  }

  /** The item a depleted world object pays, same table for swings and shots. */
  private resourceDrop(type: string): string {
    return type.startsWith('tree') ? 'wood'
      : type === 'stone' || type === 'boulder' ? 'stone'
        : type === 'metal' ? 'metal_ore'
          : type === 'sulfur' ? 'sulfur_ore'
            : type === 'hemp' ? 'cloth'
              : type === 'bush' ? 'food'
                : 'scrap';
  }

  /**
   * Damage one world object (a melee swing or a projectile). Loot containers
   * go through the server container transaction instead of dropping a made-up
   * resource, exactly like solo's `damageObject`.
   */
  private damageObject(p: SimPlayer, o: MoveObj, dmg: number, actionId = 0): void {
    if (o.id === this.world.diveSite?.id) return; // salvage by diving, not from deck
    if (o.hp <= 0 || dmg <= 0) return;
    if (LOOT_ONLY.has(o.type)) {
      const result = openContainer(p, this.world, o.id, false);
      p.lastContainer = {
        action: 'openContainer', actionId, ok: result.reason === null,
        ...result, inventory: { ...p.inventory },
      };
      this.events.push({ type: 'action', to: p.id, recipient: p, payload: p.lastContainer });
      if (result.depleted) this.announceDepleted(o.id);
      return;
    }
    o.hp -= dmg;
    if (o.hp > 0) return;
    this.world.depleteResource(o.id);
    const drop = this.resourceDrop(o.type);
    addItem(p, drop, 10);
    this.events.push({
      type: 'harvested',
      payload: { id: o.id, type: o.type, drop, x: o.x, y: o.y, z: o.z },
      to: 'all',
    });
  }

  // ----------------------------------------------------------------- doors

  /**
   * Owner-locked doors. The code never leaves the server (receipts carry only
   * locked/open), an opened door stops blocking movement, and destroying it
   * still clears the way because the placed structure itself is gone.
   */
  private doorAction(p: SimPlayer, op: string, payload: Record<string, unknown>): DoorResult {
    const postId = Number(payload.placedId);
    const door = Number.isSafeInteger(postId) ? this.world.placedById(postId) : undefined;
    const view = (reason: string | null): DoorResult => ({
      op, reason, placedId: door?.id ?? null, locked: !!door?.extra?.code, open: !!door?.extra?.open,
    });
    if (p.dead) return view('Cannot use a door while dead');
    if (!door || door.type !== 'door' || door.hp <= 0) return view('No door here');
    if (Math.hypot(door.x + 0.5 - p.ms.x, door.z + 0.5 - p.ms.z) > DOOR_REACH) return view('Stand next to the door');
    const owner = door.ownerId === p.id;
    if (op === 'lock') {
      if (!owner) return view('Only the owner can lock this door');
      const code = String(payload.code ?? '');
      if (!CODE_RE.test(code)) return view('Code must be 4 to 12 digits');
      door.extra = { ...door.extra, code, open: false, fails: undefined, retryTick: undefined };
      return view(null);
    }
    if (op === 'clear') {
      if (!owner) return view('Only the owner can unlock this door');
      door.extra = { ...door.extra, code: undefined, fails: undefined, retryTick: undefined };
      return view(null);
    }
    if (op === 'open') {
      if (door.extra?.open) return view(null);
      // A locked door throttles wrong codes; the code itself stays private.
      const retryTick = Number(door.extra?.retryTick ?? 0);
      if (retryTick > this.tick) {
        return view(`Too many attempts, try again in ${Math.ceil((retryTick - this.tick) / TICK_RATE)} s`);
      }
      if (door.extra?.code && String(payload.code ?? '') !== door.extra.code) {
        const fails = Number(door.extra?.fails ?? 0) + 1;
        if (fails >= DOOR_ATTEMPTS) door.extra = { ...door.extra, fails: 0, retryTick: this.tick + DOOR_LOCKOUT_TICKS };
        else door.extra = { ...door.extra, fails };
        return view('Wrong code');
      }
      door.extra = { ...door.extra, open: true, fails: undefined, retryTick: undefined };
      return view(null);
    }
    if (op === 'close') {
      door.extra = { ...door.extra, open: false };
      return view(null);
    }
    return view(`Unknown door op ${op.slice(0, 24)}`);
  }

  // ----------------------------------------------------------------- clans

  /** Online members of a clan, for the roster and receipts. */
  members(clan: string | null): { id: number; name: string }[] {
    if (!clan) return [];
    const set = this.clans.get(clan);
    if (!set) return [];
    return [...set].map((id) => ({ id, name: this.players.get(id)?.name ?? `#${id}` }));
  }

  /** The clan's shared box contents (empty for a clan with no box). */
  storageOf(clan: string | null): Record<string, number> {
    return clan ? { ...(this.clanStorage.get(clan) ?? {}) } : {};
  }

  private notifyClan(clan: string, payload: Record<string, unknown>, except?: number): void {
    for (const id of this.clans.get(clan) ?? []) {
      if (id === except) continue;
      this.events.push({ type: 'clan', payload: { ...payload, clan, members: this.members(clan) }, to: id });
    }
  }

  /** Validate a stack map from an action payload. */
  private parseStacks(raw: unknown): Record<string, number> | string {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Choose items';
    const entries = Object.entries(raw as Record<string, unknown>);
    if (!entries.length || entries.length > 24) return 'Choose 1 to 24 stacks';
    const out: Record<string, number> = {};
    let total = 0;
    for (const [id, n] of entries) {
      if (!ITEMS[id]) return `Unknown item ${id.slice(0, 32)}`;
      if (!Number.isSafeInteger(n) || (n as number) < 1) return `Invalid count for ${id.slice(0, 32)}`;
      total += n as number;
      if (total > 10_000) return 'Too many items';
      out[id] = n as number;
    }
    return out;
  }

  private clanAction(p: SimPlayer, op: string, payload: Record<string, unknown>): ClanResult {
    const result = (reason: string | null, moved: [string, number][] = []): ClanResult => ({
      op, reason, clan: p.clan, members: this.members(p.clan), storage: this.storageOf(p.clan), moved,
    });
    if (op === 'create') {
      const name = String(payload.name ?? '').slice(0, 24).trim();
      if (!name) return result('Clan name required');
      if (p.clan) return result('Already in a clan');
      const existing = this.clans.get(name);
      if (existing && existing.size > 0) return result('Clan name taken');
      // An emptied clan is only parked for its reconnect window; a new
      // founder may take the name (and starts with an empty box).
      if (existing) { this.clans.delete(name); this.clanStorage.delete(name); this.clanParkedAt.delete(name); }
      this.clans.set(name, new Set([p.id]));
      this.clanParkedAt.delete(name);
      p.clan = name;
      this.notifyClan(name, { op, id: p.id }, p.id);
      return result(null);
    }
    if (op === 'invite') {
      if (!p.clan) return result('Not in a clan');
      const target = this.players.get(Number(payload.target));
      if (!target) return result('No such player');
      if (target.clan) return result('Player already in a clan');
      this.invites.set(target.id, p.clan);
      this.events.push({ type: 'clanInvite', payload: { clan: p.clan, from: p.name }, to: target.id });
      return result(null);
    }
    if (op === 'accept') {
      if (p.clan) return result('Already in a clan');
      const clan = this.invites.get(p.id);
      if (!clan || !this.clans.has(clan)) return result('No clan invite');
      this.invites.delete(p.id);
      this.clans.get(clan)!.add(p.id);
      this.clanParkedAt.delete(clan);
      p.clan = clan;
      this.notifyClan(clan, { op, id: p.id }, p.id);
      return result(null);
    }
    if (op === 'leave') {
      if (!p.clan) return result('Not in a clan');
      const clan = p.clan;
      this.leaveClan(p, true);
      this.notifyClan(clan, { op, id: p.id }, p.id);
      this.events.push({ type: 'clan',
        payload: { op, id: p.id, clan: null, members: [], storage: {} }, to: p.id });
      return result(null);
    }
    if (op === 'storage') {
      if (!p.clan) return result('Not in a clan');
      return result(null);
    }
    if (op === 'deposit' || op === 'withdraw') {
      if (!p.clan) return result('Not in a clan');
      const items = this.parseStacks(payload.items);
      if (typeof items === 'string') return result(items);
      const playerBag = packBag(p.inventory);
      if (!playerBag) return result('Inventory full');
      const boxBag = packBag(this.clanStorage.get(p.clan) ?? {});
      if (!boxBag) return result('Clan storage full');
      const moved: [string, number][] = [];
      if (op === 'deposit') {
        for (const [id, n] of Object.entries(items)) {
          if ((p.inventory[id] ?? 0) < n) return result(`Not enough ${ITEMS[id].name}`);
          if (boxBag.add(id, n) !== 0) return result('Clan storage full');
          playerBag.remove(id, n);
          moved.push([id, n]);
        }
      } else {
        const box = this.clanStorage.get(p.clan) ?? {};
        for (const [id, n] of Object.entries(items)) {
          if ((box[id] ?? 0) < n) return result(`Not enough ${ITEMS[id].name} stored`);
        }
        for (const [id, n] of Object.entries(items)) {
          if (playerBag.add(id, n) !== 0) return result('Inventory full');
          boxBag.remove(id, n);
          moved.push([id, n]);
        }
      }
      // All-or-nothing: the detached bags only commit after every stack.
      this.clanStorage.set(p.clan, unpackBag(boxBag.serialize()));
      p.inventory = unpackBag(playerBag.serialize());
      p.inventoryRevision++;
      this.notifyClan(p.clan, { op: 'storage', id: p.id, storage: this.storageOf(p.clan) }, p.id);
      return result(null, moved);
    }
    return result(`Unknown clan op ${op.slice(0, 24)}`);
  }

  /** Remove a member. `disband` deletes an emptied clan and its box; a
   *  disconnect keeps them parked for the reconnect window. */
  private leaveClan(p: SimPlayer, disband = true): string | null {
    if (!p.clan) return null;
    const clan = p.clan;
    const set = this.clans.get(clan);
    if (set) {
      set.delete(p.id);
      if (set.size === 0) {
        if (disband) {
          this.clans.delete(clan);
          this.clanStorage.delete(clan);
          this.clanParkedAt.delete(clan);
        } else this.clanParkedAt.set(clan, Date.now());
      }
    }
    p.clan = null;
    return clan;
  }

  /** Reattach a resumed player to their parked clan after a reconnect. */
  rejoinClan(p: SimPlayer): void {
    const clan = p.clan;
    if (!clan) return;
    const set = this.clans.get(clan);
    if (!set) { p.clan = null; return; }
    set.add(p.id);
    this.clanParkedAt.delete(clan);
    this.notifyClan(clan, { op: 'join', id: p.id }, p.id);
    this.events.push({ type: 'clan', payload: { op: 'reconnect', clan, id: p.id,
      members: this.members(clan), storage: this.storageOf(clan) }, to: p.id });
  }

  /** Drop clans whose reconnect window passed with no member back. */
  private pruneClans(now: number): void {
    for (const [clan, at] of this.clanParkedAt) {
      if (now - at < 300_000) continue;
      this.clanParkedAt.delete(clan);
      if ((this.clans.get(clan)?.size ?? 0) === 0) {
        this.clans.delete(clan);
        this.clanStorage.delete(clan);
      }
    }
  }

  // ----------------------------------------------------------------- admin

  private adminAction(p: SimPlayer, payload: Record<string, unknown>): string | undefined {
    if (!p.admin) return 'not an admin';
    if (String(payload.op) === 'wipe') {
      const seed = Number.isFinite(Number(payload.seed))
        ? Number(payload.seed)
        : (Math.random() * 0x7fffffff) | 0;
      this.wipe(seed);
      return undefined;
    }
    return 'unknown admin op';
  }

  /** Durable server state: structures, harvested nodes and the fleet. */
  save(): SimulationSave {
    return {
      version: 1,
      world: this.world.serialize(),
      savedAt: Date.now(),
      shops: [...this.shops.values()].map(shopSave),
      vehicles: this.rafts.save(),
    };
  }

  /**
   * Restore a save written by save(). Players and clans are session state
   * and are not persisted. Returns false on a seed mismatch (a wipe).
   */
  load(save: SimulationSave): boolean {
    if (!save || save.version !== 1 || !this.world.load(save.world)) return false;
    this.placedGrid.clear();
    for (const s of this.world.allPlaced()) this.placedGrid.set(s.id, s.x + 0.5, s.z + 0.5);
    // Listings hold escrowed items: restore them only for a surviving post.
    this.shops.clear();
    for (const s of save.shops ?? []) {
      if (this.world.placedById(s.postId)?.type === 'trade_post') this.shops.set(s.postId, shopFromSave(s));
    }
    // Older saves have no fleet: the seed rafts stay. Seats are session
    // state, so everyone aboard is on foot after a restore.
    for (const p of this.players.values()) this.rafts.release(p);
    this.rafts = new RaftFleet(this.seed, this.placedAround);
    this.rafts.load(save.vehicles);
    return true;
  }

  /** Wipe: new seed, no structures, no clans, everyone back to spawn. */
  wipe(seed: number): void {
    this.wipeSerial++;
    selectGeneration(CURRENT_GENERATION);
    const def = this.opts.worldDefFor ? this.opts.worldDefFor(seed) : null;
    this.world.wipe(seed, def);
    this.rafts = new RaftFleet(seed, this.placedAround);
    this.creatures.clear();
    this.clans.clear();
    this.clanStorage.clear();
    this.clanParkedAt.clear();
    this.invites.clear();
    this.shops.clear();
    this.placedGrid.clear();
    this.bags.clear();
    this.bagGrid.clear();
    for (const p of this.players.values()) {
      p.dead = false;
      p.raftId = 0;
      p.lastSmelt = null;
      p.lastContainer = null;
      p.lastClan = null;
      p.lastShop = null;
      p.lastDoor = null;
      p.lastInventoryAction = null;
      p.equippedArmour = null;
      p.inputQueue.length = 0;
      p.clan = null;
      p.kills = 0;
      p.deaths = 0;
      this.respawn(p);
    }
    this.events.push({ type: 'wipe', payload: { seed, generationVersion: this.world.generationVersion }, to: 'all' });
  }

  // ------------------------------------------------------------- snapshots

  buildSnapshot(p: SimPlayer): Snapshot {
    const entities: EntityState[] = [];

    this.playerGrid.queryInto(p.ms.x, p.ms.z, this.nearPlayers);
    for (const id of this.nearPlayers) {
      if (id === p.id) continue;
      const other = this.players.get(id);
      if (!other || other.dead) continue;
      entities.push({
        id: other.id,
        kind: ENTITY_KIND.PLAYER,
        flags: playerFlags(other, other.ms.sprinting),
        x: other.ms.x, y: other.ms.y, z: other.ms.z,
        yaw: other.yaw, hp: other.health, aux: 0,
      });
    }

    this.placedGrid.queryInto(p.ms.x, p.ms.z, this.nearPlaced);
    for (const id of this.nearPlaced) {
      const s = this.world.placedById(id);
      if (!s) continue;
      entities.push({
        id: s.id,
        kind: ENTITY_KIND.PLACED,
        // Material rides in the placed flags; aux stays the plain type index.
        flags: this.placedFlagsFor(s),
        x: s.x + 0.5, y: s.y, z: s.z + 0.5,
        yaw: 0, hp: s.hp, aux: placedTypeIndex(s.type),
      });
    }

    this.bagGrid.queryInto(p.ms.x, p.ms.z, this.nearBags);
    for (const id of this.nearBags) {
      const b = this.bags.get(id);
      if (!b) continue;
      entities.push({
        id: b.id, kind: ENTITY_KIND.RESOURCE, flags: 0,
        x: b.x, y: b.y, z: b.z, yaw: 0, hp: 0, aux: 0,
      });
    }

    // Fauna through the same interest grid as players.
    this.creatures.visible(p.ms, this.nearCreatures, INTEREST_CHUNKS);
    for (const id of this.nearCreatures) {
      const c = this.creatures.byId.get(id);
      if (!c) continue;
      entities.push({
        id: c.id, kind: ENTITY_KIND.CREATURE,
        flags: creatureFlags(c.hp, this.creatures.modeOf(c)),
        x: c.x, y: c.y, z: c.z, yaw: c.heading,
        hp: c.hp & 0xff, aux: SPECIES_INDEX[c.species] ?? 0,
      });
    }

    return {
      tick: this.tick,
      ackedSeq: p.ackedSeq,
      ackedAction: p.ackedAction,
      self: {
        x: p.ms.x, y: p.ms.y, z: p.ms.z,
        vy: p.ms.vy,
        yaw: p.yaw,
        flags: playerFlags(p, p.ms.sprinting) | (p.dead ? ENTITY_FLAG.DEAD : 0),
        health: p.health,
        stamina: p.stamina,
      },
      entities,
      rafts: this.rafts.visible(p.ms.x, p.ms.z),
    };
  }

  /**
   * Hot-path twin of buildSnapshot(): writes the same snapshot straight
   * into a reusable encoder with no per-entity allocation.
   */
  encodeSnapshotInto(p: SimPlayer, enc: SnapshotEncoder): Uint8Array {
    enc.begin(this.tick, p.ackedSeq, p.ackedAction, {
      x: p.ms.x, y: p.ms.y, z: p.ms.z,
      vy: p.ms.vy,
      yaw: p.yaw,
      flags: playerFlags(p, p.ms.sprinting) | (p.dead ? ENTITY_FLAG.DEAD : 0),
      health: p.health,
      stamina: p.stamina,
    });
    this.playerGrid.queryInto(p.ms.x, p.ms.z, this.nearPlayers);
    for (const id of this.nearPlayers) {
      if (id === p.id) continue;
      const o = this.players.get(id);
      if (!o || o.dead) continue;
      enc.entity(o.id, ENTITY_KIND.PLAYER, playerFlags(o, o.ms.sprinting),
        qpos(o.ms.x), qpos(o.ms.y), qpos(o.ms.z), qangle8(o.yaw), o.health, 0);
    }
    this.placedGrid.queryInto(p.ms.x, p.ms.z, this.nearPlaced);
    for (const id of this.nearPlaced) {
      const st = this.world.placedById(id);
      if (!st) continue;
      enc.entity(st.id, ENTITY_KIND.PLACED, this.placedFlagsFor(st),
        qpos(st.x + 0.5), qpos(st.y), qpos(st.z + 0.5), 0, st.hp, placedTypeIndex(st.type));
    }
    this.bagGrid.queryInto(p.ms.x, p.ms.z, this.nearBags);
    for (const id of this.nearBags) {
      const b = this.bags.get(id);
      if (!b) continue;
      enc.entity(b.id, ENTITY_KIND.RESOURCE, 0, qpos(b.x), qpos(b.y), qpos(b.z), 0, 0, 0);
    }
    this.creatures.visible(p.ms, this.nearCreatures, INTEREST_CHUNKS);
    for (const id of this.nearCreatures) {
      const c = this.creatures.byId.get(id);
      if (!c) continue;
      enc.entity(c.id, ENTITY_KIND.CREATURE, creatureFlags(c.hp, this.creatures.modeOf(c)),
        qpos(c.x), qpos(c.y), qpos(c.z), qangle8(c.heading), c.hp & 0xff, SPECIES_INDEX[c.species] ?? 0);
    }
    return enc.finish(this.rafts.visible(p.ms.x, p.ms.z));
  }

  /** Players whose input went silent (server kicks them after a timeout). */
  timedOut(timeoutTicks: number): SimPlayer[] {
    const out: SimPlayer[] = [];
    for (const p of this.players.values()) {
      if (this.tick - p.lastInputTick > timeoutTicks) out.push(p);
    }
    return out;
  }
}
