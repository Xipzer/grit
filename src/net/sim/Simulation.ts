/**
 * Server-authoritative simulation.
 *
 * Owns players, combat, building/raiding, clans and the wipe cycle, and
 * produces per-client interest-filtered snapshots. Runs headless in Node
 * at a fixed TICK_RATE; the browser never decides any of this.
 */
import {
  TICK_RATE, BUTTON, ENTITY_KIND, ENTITY_FLAG, qpos, qangle8,
} from '../protocol.ts';
import type { SnapshotEncoder } from '../protocol.ts';
import type { InputCmd, ActionCmd, Snapshot, EntityState } from '../protocol.ts';
import { SimWorld, PLACED_TYPE_LIST, placedTypeIndex } from './SimWorld.ts';
import type { SimWorldDef } from './SimWorld.ts';
import {
  createSimPlayer, applyInputStep, playerFlags,
  addItem, removeItem,
} from './SimPlayer.ts';
import type { SimPlayer } from './SimPlayer.ts';
import { SpatialGrid } from '../Interest.ts';
import { raySphere, rayAABB, viewDir } from './raycast.ts';
import type { Vec3 } from './raycast.ts';
import { ITEMS } from '../../game/items.ts';

export interface SimEvent {
  type: string;
  payload: Record<string, unknown>;
  to: number | 'all' | 'others';
  except?: number;
}

export interface SimulationOptions {
  spawnSpread?: number;
  dropInventoryOnDeath?: boolean;
  /** Authoritative finite-world definition (from the world lane's WorldDef). */
  worldDef?: SimWorldDef | null;
  /** Regenerate the WorldDef on wipe (e.g. generateWorld(seed)). */
  worldDefFor?: (seed: number) => SimWorldDef | null;
}

/** Max simulated input time the server accepts per player per tick (ms). */
const INPUT_BUDGET_MS = 100;
const MAX_INPUT_QUEUE = 32;
const RESPAWN_SECONDS = 3;
/** Chunk pregeneration: ring (chunks) around each player, ms per tick. */
const PREGEN_RING = 2;
const PREGEN_BUDGET_MS = 8;

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export class Simulation {
  readonly world: SimWorld;
  readonly players = new Map<number, SimPlayer>();
  readonly clans = new Map<string, Set<number>>();
  readonly invites = new Map<number, string>();
  readonly opts: SimulationOptions;
  maxPlayers = 128;
  tick = 0;
  events: SimEvent[] = [];

  private playerGrid = new SpatialGrid();
  private placedGrid = new SpatialGrid();
  private nearPlayers = new Set<number>();
  private nearPlaced = new Set<number>();

  constructor(seed: number, opts: SimulationOptions = {}) {
    this.world = new SimWorld(seed, opts.worldDef ?? null);
    this.opts = opts;
  }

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
    if (p.clan) this.leaveClan(p);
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
    p.dead = false;
    p.inventory = { rock: 1 };
    this.playerGrid.set(p.id, spawn.x, spawn.z);
    this.events.push({ type: 'respawn', payload: { id: p.id }, to: 'all' });
  }

  // ----------------------------------------------------------------- input

  queueInput(id: number, cmd: InputCmd): void {
    const p = this.players.get(id);
    if (!p) return;
    p.inputQueue.push(cmd);
    if (p.inputQueue.length > MAX_INPUT_QUEUE) p.inputQueue.shift();
    p.lastInputTick = this.tick;
  }

  // ------------------------------------------------------------------ tick

  step(): void {
    this.tick++;
    this.events = [];
    for (const p of this.players.values()) {
      if (p.dead) {
        if (this.tick >= p.respawnTick) this.respawn(p);
        else continue;
      }
      let budget = INPUT_BUDGET_MS;
      while (p.inputQueue.length > 0 && budget > 0) {
        const cmd = p.inputQueue.shift()!;
        budget -= cmd.dtMs;
        applyInputStep(p, cmd, this.world);
        if (cmd.buttons & BUTTON.FIRE) this.tryShoot(p);
        if (cmd.buttons & BUTTON.PLACE) this.tryPlaceFromInput(p);
      }
      this.playerGrid.set(p.id, p.ms.x, p.ms.z);
      // Idle timeout is enforced by the server transport layer.
    }
    this.pregenCount = this.world.pregenerate(this.playerPoints(), PREGEN_RING, PREGEN_BUDGET_MS);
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
    if (!p) return;
    p.ackedAction = cmd.actionId;
    const ok = (reason?: string): void => {
      this.events.push({
        type: 'action',
        payload: { actionId: cmd.actionId, action: cmd.type, ok: !reason, reason: reason ?? null },
        to: id,
      });
    };
    switch (cmd.type) {
      case 'select': {
        const held = String(cmd.payload.weapon ?? '');
        if (ITEMS[held]) p.inventory[held] = p.inventory[held] ?? 0;
        ok();
        break;
      }
      case 'shoot':
        this.tryShoot(p);
        ok();
        break;
      case 'place': {
        const reason = this.place(p, String(cmd.payload.type ?? ''), Number(cmd.payload.x), Number(cmd.payload.z));
        ok(reason);
        break;
      }
      case 'harvest': {
        const reason = this.harvest(p);
        ok(reason);
        break;
      }
      case 'chat': {
        const text = String(cmd.payload.text ?? '').slice(0, 240);
        if (text) this.events.push({ type: 'chat', payload: { from: p.id, name: p.name, text }, to: 'all' });
        ok();
        break;
      }
      case 'clan':
        this.clanAction(p, String(cmd.payload.op ?? ''), cmd.payload);
        ok();
        break;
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

  private tryShoot(p: SimPlayer): void {
    if (p.dead || p.fireCooldown > 0) return;
    // Best owned firearm, else pistol, else melee.
    const weapon = this.heldWeapon(p);
    const def = ITEMS[weapon];
    if (!def || !def.damage) return;
    const ammo = def.ammo;
    if (ammo && !removeItem(p, ammo, 1)) return;
    p.fireCooldown = def.weapon?.fireInterval ?? 0.35;
    const origin: Vec3 = { x: p.ms.x, y: p.ms.y + 1.62, z: p.ms.z };
    const dir = viewDir(p.yaw, p.pitch);
    const range = def.weapon?.range ?? 100;

    // Players first (nearest hit wins against structures too).
    let bestT = range;
    let victim: SimPlayer | null = null;
    for (const other of this.players.values()) {
      if (other.id === p.id || other.dead) continue;
      const t = raySphere(origin, dir, { x: other.ms.x, y: other.ms.y + 0.9, z: other.ms.z }, 0.55, bestT);
      if (t >= 0 && t < bestT) { bestT = t; victim = other; }
    }

    // Placed structures (AABB over the grid cell).
    let placedId = 0;
    for (const s of this.world.allPlaced()) {
      const h = this.world.placedHeight(s.type);
      const t = rayAABB(origin, dir,
        { x: s.x, y: s.y, z: s.z },
        { x: s.x + 1, y: s.y + h, z: s.z + 1 },
        bestT);
      if (t >= 0 && t < bestT) { bestT = t; placedId = s.id; victim = null; }
    }

    if (victim) {
      this.damagePlayer(victim, def.damage, p);
    } else if (placedId) {
      const destroyed = this.world.damagePlaced(placedId, def.damage);
      const s = this.world.placedById(placedId);
      this.events.push({
        type: 'structureHit',
        payload: { id: placedId, by: p.id, destroyed, hp: s?.hp ?? 0 },
        to: 'others',
        except: p.id,
      });
      if (destroyed) this.placedGrid.delete(placedId);
    }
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
    this.events.push({
      type: 'hit',
      payload: { target: target.id, by: attacker.id, dmg, health: target.health },
      to: 'all',
    });
    if (target.health <= 0) this.kill(target, attacker);
  }

  private kill(victim: SimPlayer, killer: SimPlayer): void {
    victim.dead = true;
    victim.health = 0;
    victim.deaths++;
    killer.kills++;
    victim.respawnTick = this.tick + RESPAWN_SECONDS * TICK_RATE;
    const dropped = this.opts.dropInventoryOnDeath === false ? {} : victim.inventory;
    if (this.opts.dropInventoryOnDeath !== false) victim.inventory = {};
    this.events.push({
      type: 'death',
      payload: { id: victim.id, name: victim.name, by: killer.id, byName: killer.name, dropped },
      to: 'all',
    });
  }

  // ------------------------------------------------------------- building

  private place(p: SimPlayer, type: string, x: number, z: number): string | undefined {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 'bad position';
    if (!PLACED_TYPE_LIST.includes(type)) return 'unknown structure';
    if ((p.inventory[type] ?? 0) <= 0) return 'none in inventory';
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.world.contains(cx + 0.5, cz + 0.5)) return 'outside the world';
    if (Math.hypot(cx + 0.5 - p.ms.x, cz + 0.5 - p.ms.z) > 8) return 'too far';
    for (const s of this.world.allPlaced()) {
      if (s.x === cx && s.z === cz) return 'cell occupied';
    }
    removeItem(p, type, 1);
    const s = this.world.addPlaced(type, cx, cz, p.id);
    this.placedGrid.set(s.id, cx + 0.5, cz + 0.5);
    this.events.push({
      type: 'placed',
      payload: { id: s.id, owner: p.id, type, x: cx, y: s.y, z: cz, hp: s.hp },
      to: 'all',
    });
    return undefined;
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
    const objs = this.world.objectsNear(p.ms.x, p.ms.z, 3);
    let best: (typeof objs)[number] | null = null;
    let bestD = Infinity;
    for (const o of objs) {
      const d = Math.hypot(o.x - p.ms.x, o.z - p.ms.z);
      if (d < bestD) { bestD = d; best = o; }
    }
    if (!best) return 'nothing in reach';
    const tool = this.heldWeapon(p);
    const dmg = ITEMS[tool]?.damage ?? 3;
    best.hp -= dmg;
    if (best.hp <= 0) {
      this.world.depleteResource(best.id);
      const drop = best.type.startsWith('tree') ? 'wood'
        : best.type === 'stone' || best.type === 'boulder' ? 'stone'
          : best.type === 'metal' ? 'metal_ore'
            : best.type === 'sulfur' ? 'sulfur_ore'
              : best.type === 'hemp' ? 'cloth'
                : best.type === 'bush' ? 'food'
                  : 'scrap';
      addItem(p, drop, 10);
      this.events.push({
        type: 'harvested',
        payload: { id: best.id, type: best.type, drop, x: best.x, y: best.y, z: best.z },
        to: 'all',
      });
    }
    return undefined;
  }

  // ----------------------------------------------------------------- clans

  private clanAction(p: SimPlayer, op: string, payload: Record<string, unknown>): void {
    if (op === 'create') {
      const name = String(payload.name ?? '').slice(0, 24).trim();
      if (!name || this.clans.has(name) || p.clan) return;
      this.clans.set(name, new Set([p.id]));
      p.clan = name;
      this.events.push({ type: 'clan', payload: { op, clan: name, id: p.id }, to: 'all' });
    } else if (op === 'invite') {
      if (!p.clan) return;
      const target = this.players.get(Number(payload.target));
      if (!target || target.clan) return;
      this.invites.set(target.id, p.clan);
      this.events.push({ type: 'clanInvite', payload: { clan: p.clan, from: p.name }, to: target.id });
    } else if (op === 'accept') {
      const clan = this.invites.get(p.id);
      if (!clan || p.clan || !this.clans.has(clan)) return;
      this.invites.delete(p.id);
      this.clans.get(clan)!.add(p.id);
      p.clan = clan;
      this.events.push({ type: 'clan', payload: { op, clan, id: p.id }, to: 'all' });
    } else if (op === 'leave') {
      this.leaveClan(p);
      this.events.push({ type: 'clan', payload: { op, clan: null, id: p.id }, to: 'all' });
    }
  }

  private leaveClan(p: SimPlayer): void {
    if (!p.clan) return;
    const set = this.clans.get(p.clan);
    if (set) {
      set.delete(p.id);
      if (set.size === 0) this.clans.delete(p.clan);
    }
    p.clan = null;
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

  /** Wipe: new seed, no structures, no clans, everyone back to spawn. */
  wipe(seed: number): void {
    const def = this.opts.worldDefFor ? this.opts.worldDefFor(seed) : null;
    this.world.wipe(seed, def);
    this.clans.clear();
    this.invites.clear();
    this.placedGrid.clear();
    for (const p of this.players.values()) {
      p.dead = false;
      p.clan = null;
      p.kills = 0;
      p.deaths = 0;
      this.respawn(p);
    }
    this.events.push({ type: 'wipe', payload: { seed }, to: 'all' });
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
        flags: 0,
        x: s.x + 0.5, y: s.y, z: s.z + 0.5,
        yaw: 0, hp: s.hp, aux: placedTypeIndex(s.type),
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
      enc.entity(st.id, ENTITY_KIND.PLACED, 0,
        qpos(st.x + 0.5), qpos(st.y), qpos(st.z + 0.5), 0, st.hp, placedTypeIndex(st.type));
    }
    return enc.finish();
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
