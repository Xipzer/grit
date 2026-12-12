/** Server-side player state: movement, stamina, inventory, life cycle. */
import { BUTTON, ENTITY_FLAG } from '../protocol.ts';
import type { InputCmd } from '../protocol.ts';
import { createMoveState, stepMovement } from '../../game/movement.ts';
import type { MoveState } from '../../game/movement.ts';
import { freshStats } from '../../game/Survival.ts';
import type { Stats } from '../../game/Survival.ts';
import { SimWorld } from './SimWorld.ts';

export interface SimPlayer {
  id: number;
  raftId: number;
  name: string;
  clan: string | null;
  admin: boolean;
  ms: MoveState;
  yaw: number;
  pitch: number;
  health: number;
  stamina: number;
  /** Survival stats (hunger, thirst, temperature, wounds, radiation). */
  stats: Stats;
  inventory: Record<string, number>;
  inventoryRevision: number;
  lastSmelt: Record<string, unknown> | null;
  /** Last container receipt, replayed once on a short reconnect. */
  lastContainer: Record<string, unknown> | null;
  /** Last clan/storage receipt, replayed once on a short reconnect. */
  lastClan: Record<string, unknown> | null;
  /** Last trade-post receipt, replayed once on a short reconnect. */
  lastShop: Record<string, unknown> | null;
  /** Last door receipt, replayed once on a short reconnect. */
  lastDoor: Record<string, unknown> | null;
  /** Last craft/inventory receipt, replayed once on a short reconnect. */
  lastInventoryAction: Record<string, unknown> | null;
  /** Last bag-pickup receipt, replayed once on a short reconnect. */
  lastLoot: Record<string, unknown> | null;
  /** Worn armour (server-owned; toggled by the equip intent). */
  equippedArmour: string | null;
  dead: boolean;
  /** Server tick at which a dead player respawns. */
  respawnTick: number;
  inputQueue: InputCmd[];
  /** Simulated-time credit (ms): one tick per tick, spent by applied inputs. */
  inputCreditMs: number;
  /** Steps whose displacement had to be clamped (cheat/desync signal). */
  anomalies: number;
  /** Seconds until the next harvest swing lands (held tool's swing time). */
  harvestCooldown: number;
  /** Build-placement token bucket (burst + refill) against action floods. */
  placeTokens: number;
  placeRefillTick: number;
  ackedSeq: number;
  ackedAction: number;
  lastInputTick: number;
  fireCooldown: number;
  kills: number;
  deaths: number;
  /** Last render tick the client reported (lag compensation). */
  renderTick: number;
  /** Position history ring for lag compensation: [x, y, z] per slot. */
  hist: Float64Array;
  histTick: Int32Array;
}

/** History slots: 32 ticks = 1.6 s at 20 Hz. */
export const HISTORY = 32;

export function recordHistory(p: SimPlayer, tick: number): void {
  const i = tick % HISTORY;
  p.hist[i * 3] = p.ms.x;
  p.hist[i * 3 + 1] = p.ms.y;
  p.hist[i * 3 + 2] = p.ms.z;
  p.histTick[i] = tick;
}

/** Position of a player at a past tick, or null if not in the ring. */
export function positionAt(p: SimPlayer, tick: number, out: { x: number; y: number; z: number }): boolean {
  const i = ((tick % HISTORY) + HISTORY) % HISTORY;
  if (p.histTick[i] !== tick) return false;
  out.x = p.hist[i * 3];
  out.y = p.hist[i * 3 + 1];
  out.z = p.hist[i * 3 + 2];
  return true;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export function createSimPlayer(
  id: number,
  name: string,
  spawn: { x: number; y: number; z: number },
  admin = false,
): SimPlayer {
  return {
    id,
    raftId: 0,
    name,
    clan: null,
    admin,
    ms: createMoveState(spawn.x, spawn.y, spawn.z),
    yaw: 0,
    pitch: 0,
    health: 100,
    stamina: 100,
    stats: freshStats(),
    inventory: { rock: 1 },
    inventoryRevision: 0,
    lastSmelt: null,
    lastContainer: null,
    lastClan: null,
    lastShop: null,
    lastDoor: null,
    lastInventoryAction: null,
    lastLoot: null,
    equippedArmour: null,
    dead: false,
    respawnTick: 0,
    inputQueue: [],
    inputCreditMs: 0, // the first tick grants one tick of credit
    anomalies: 0,
    harvestCooldown: 0,
    placeTokens: 8,
    placeRefillTick: 0,
    ackedSeq: 0,
    ackedAction: 0,
    lastInputTick: 0,
    fireCooldown: 0,
    kills: 0,
    deaths: 0,
    renderTick: 0,
    hist: new Float64Array(HISTORY * 3),
    histTick: new Int32Array(HISTORY).fill(-1),
  };
}

/** Simulate one client input (fixed physics, variable dt from the client). */
export function applyInputStep(p: SimPlayer, cmd: InputCmd, world: SimWorld): void {
  const dt = clamp(cmd.dtMs / 1000, 0.001, 0.1);
  p.yaw = cmd.yaw;
  p.pitch = cmd.pitch;
  const jump = (cmd.buttons & BUTTON.JUMP) !== 0;
  const sprint = (cmd.buttons & BUTTON.SPRINT) !== 0;
  const moving = cmd.forward !== 0 || cmd.strafe !== 0;

  stepMovement(
    p.ms,
    { yaw: cmd.yaw, forward: cmd.forward, strafe: cmd.strafe, jump, sprint },
    world,
    dt,
    p.stamina,
  );

  if (sprint && moving && !p.ms.flying) p.stamina = clamp(p.stamina - 12 * dt, 0, 100);
  else p.stamina = clamp(p.stamina + dt * (moving ? 6 : 12), 0, 100);

  p.fireCooldown = Math.max(0, p.fireCooldown - dt);
  p.ackedSeq = cmd.seq;
  if (cmd.renderTick) p.renderTick = cmd.renderTick;
}

export function playerFlags(p: SimPlayer, sprinting = false): number {
  let f = 0;
  if (p.ms.onGround) f |= ENTITY_FLAG.ON_GROUND;
  if (p.ms.inWater) f |= ENTITY_FLAG.IN_WATER;
  if (p.ms.flying) f |= ENTITY_FLAG.FLYING;
  if (p.dead) f |= ENTITY_FLAG.DEAD;
  if (sprinting) f |= ENTITY_FLAG.SPRINTING;
  return f;
}

export function addItem(p: SimPlayer, id: string, n: number): void {
  p.inventoryRevision++;
  p.inventory[id] = (p.inventory[id] ?? 0) + n;
  if (p.inventory[id] <= 0) delete p.inventory[id];
}

export function removeItem(p: SimPlayer, id: string, n: number): boolean {
  if ((p.inventory[id] ?? 0) < n) return false;
  p.inventoryRevision++;
  p.inventory[id] -= n;
  if (p.inventory[id] <= 0) delete p.inventory[id];
  return true;
}

/** Total inventory value for the death-drop summary. */
export function inventoryCount(p: SimPlayer): number {
  let n = 0;
  for (const v of Object.values(p.inventory)) n += v;
  return n;
}
