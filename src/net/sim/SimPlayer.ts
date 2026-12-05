/** Server-side player state: movement, stamina, inventory, life cycle. */
import { BUTTON, ENTITY_FLAG } from '../protocol.ts';
import type { InputCmd } from '../protocol.ts';
import { createMoveState, stepMovement } from '../../game/movement.ts';
import type { MoveState } from '../../game/movement.ts';
import { SimWorld } from './SimWorld.ts';

export interface SimPlayer {
  id: number;
  name: string;
  clan: string | null;
  admin: boolean;
  ms: MoveState;
  yaw: number;
  pitch: number;
  health: number;
  stamina: number;
  inventory: Record<string, number>;
  dead: boolean;
  /** Server tick at which a dead player respawns. */
  respawnTick: number;
  inputQueue: InputCmd[];
  ackedSeq: number;
  ackedAction: number;
  lastInputTick: number;
  fireCooldown: number;
  kills: number;
  deaths: number;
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
    name,
    clan: null,
    admin,
    ms: createMoveState(spawn.x, spawn.y, spawn.z),
    yaw: 0,
    pitch: 0,
    health: 100,
    stamina: 100,
    inventory: { pistol: 1, ammo_9: 40, wood: 100, stone: 100 },
    dead: false,
    respawnTick: 0,
    inputQueue: [],
    ackedSeq: 0,
    ackedAction: 0,
    lastInputTick: 0,
    fireCooldown: 0,
    kills: 0,
    deaths: 0,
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
  p.inventory[id] = (p.inventory[id] ?? 0) + n;
  if (p.inventory[id] <= 0) delete p.inventory[id];
}

export function removeItem(p: SimPlayer, id: string, n: number): boolean {
  if ((p.inventory[id] ?? 0) < n) return false;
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
