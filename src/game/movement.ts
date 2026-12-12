/**
 * Isomorphic player movement.
 *
 * The same step runs in the browser (Player) and on the multiplayer server
 * (SimPlayer), so client prediction and server authority agree exactly.
 * No three.js, no DOM: plain numbers and a small world interface.
 */
import { WATER_LEVEL } from '../world/terrain.ts';
import { overlapsPanel, radTown } from '../world/radTown.ts';

export const PLAYER_HEIGHT = 1.8;
export const HALF_WIDTH = 0.3;
export const GRAVITY = 24;
export const JUMP_SPEED = 8.4;
export const WALK_SPEED = 5.2;
export const SPRINT_SPEED = 8.4;
export const FLY_SPEED = 10;
export const FLY_SPRINT = 18;
export const STEP_UP = 0.55; // max step height before a slope counts as a wall
export const SLOPE_WALL = 1.3; // |gradient| above this blocks climbing (~53 deg)

/** Anything the movement step can collide with. */
export interface MoveObj {
  id: string;
  type: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  scale: number;
  hp: number;
}

export interface MovePlaced {
  /** Server placed ids are numbers; browser placed ids are strings. */
  id?: number | string;
  x: number;
  y: number;
  z: number;
  type: string;
}

export interface MoveWorld {
  readonly seed?: number;
  heightAt(x: number, z: number): number;
  objectsNear(x: number, z: number, r: number): MoveObj[];
  placedList(): MovePlaced[];
  /** Collision height. `id` lets a world exempt an opened door. */
  placedHeight(type: string, id?: number | string): number;
  /** Optional finite-world bounds (metres). Movement is clamped inside. */
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
}

/** Feet position + velocity + collision flags. */
export interface MoveState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  onGround: boolean;
  flying: boolean;
  inWater: boolean;
  /** True while actually sprinting this frame (ground movement only). */
  sprinting: boolean;
}

/** One tick of intent. `forward`/`strafe` are -1..1 (already normalised
 *  against the key set); `yaw` is the look direction. */
export interface MoveInput {
  yaw: number;
  forward: number;
  strafe: number;
  jump: boolean;
  sprint: boolean;
  /** Aiming/firing with a gun or bow cancels the sprint this frame. */
  noSprint?: boolean;
  /** Speed multiplier (mounted riding). The browser sets it; the
   *  multiplayer server never does, so authoritative movement is
   *  unchanged. Defaults to 1. */
  speedMul?: number;
  /** Steepest climbable gradient (mounted goats climb more). Defaults to
   *  SLOPE_WALL; the server never sets it. */
  slopeWall?: number;
}

export function createMoveState(x: number, y: number, z: number): MoveState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, onGround: false, flying: false, inWater: false, sprinting: false };
}

/**
 * Advance one step. Mirrors the original Player.update exactly:
 * gravity/jump/sprint/swim/fly, slope walls, terrain snap, landing on
 * placed structures, then push-out of props and buildings.
 */
export function stepMovement(
  s: MoveState,
  input: MoveInput,
  world: MoveWorld,
  dt: number,
  stamina: number,
): void {
  const yaw = input.yaw;
  const f = input.forward;
  const st = input.strafe;
  const sprint = input.sprint;
  const slopeWall = input.slopeWall ?? SLOPE_WALL;
  const moving = f !== 0 || st !== 0;

  // Forward = (-sin yaw, 0, -cos yaw); right = (cos yaw, 0, -sin yaw).
  let mx = -Math.sin(yaw) * f + Math.cos(yaw) * st;
  let mz = -Math.cos(yaw) * f - Math.sin(yaw) * st;
  const len = Math.hypot(mx, mz);
  if (len > 0) {
    mx /= len;
    mz /= len;
  }

  s.inWater = !s.flying && s.y < WATER_LEVEL + 0.4;

  if (s.flying) {
    s.sprinting = false;
    const speed = sprint ? FLY_SPRINT : FLY_SPEED;
    s.vx = mx * speed;
    s.vz = mz * speed;
    const up = (input.jump ? 1 : 0) - (sprint ? 1 : 0);
    s.vy = up * speed * 0.8;
  } else if (s.inWater) {
    s.sprinting = false;
    const speed = (sprint && stamina > 0 ? SPRINT_SPEED : WALK_SPEED) * 0.55;
    s.vx = mx * speed;
    s.vz = mz * speed;
    s.vy -= GRAVITY * 0.25 * dt;
    if (s.vy < -3) s.vy = -3;
    if (input.jump) s.vy = 3.2;
  } else {
    // ADS / firing cancels the sprint (Game sets noSprint from the weapon).
    const canSprint = sprint && stamina > 0 && moving && !input.noSprint;
    s.sprinting = canSprint;
    const speed = (canSprint ? SPRINT_SPEED : WALK_SPEED) * (input.speedMul ?? 1);
    s.vx = mx * speed;
    s.vz = mz * speed;
    s.vy -= GRAVITY * dt;
    if (s.vy < -40) s.vy = -40;
    if (input.jump && s.onGround) {
      s.vy = JUMP_SPEED;
      s.onGround = false;
    }
  }

  s.onGround = false;
  tryMoveX(s, world, s.vx * dt, slopeWall);
  tryMoveZ(s, world, s.vz * dt, slopeWall);
  const prevFeet = s.y;
  s.y += s.vy * dt;
  const annex = world.seed === undefined ? null : radTown(world.seed);
  if (!s.flying && annex && Math.abs(s.x - annex.x) < 35 && Math.abs(s.z - annex.z) < 35) {
    for (const p of annex.panels) {
      if (Math.abs(s.x - p.x) >= p.w / 2 + HALF_WIDTH || Math.abs(s.z - p.z) >= p.d / 2 + HALF_WIDTH) continue;
      if (s.vy <= 0 && prevFeet >= p.y + p.h && s.y <= p.y + p.h) {
        s.y = p.y + p.h; s.vy = 0; s.onGround = true;
      } else if (s.vy > 0 && prevFeet + PLAYER_HEIGHT <= p.y && s.y + PLAYER_HEIGHT >= p.y) {
        s.y = p.y - PLAYER_HEIGHT; s.vy = 0;
      }
    }
  }

  // Finite world: never walk off the edge (WorldDef.extent).
  const b = world.bounds;
  if (b) {
    if (s.x < b.minX) s.x = b.minX;
    else if (s.x > b.maxX) s.x = b.maxX;
    if (s.z < b.minZ) s.z = b.minZ;
    else if (s.z > b.maxZ) s.z = b.maxZ;
  }

  // Terrain snap.
  const h = world.heightAt(s.x, s.z);
  if (s.y <= h) {
    s.y = h;
    if (s.vy <= 0) s.vy = 0;
    s.onGround = true;
  }

  // Placed-object support: land on wall/roof tops instead of falling
  // through, and step onto low slabs (foundations, roofs).
  if (s.vy <= 0) {
    const prevY = s.y - s.vy * dt;
    for (const p of world.placedList()) {
      const ph = world.placedHeight(p.type, p.id);
      if (ph < 0.1) continue;
      const top = p.y + ph;
      if (s.x < p.x - HALF_WIDTH || s.x > p.x + 1 + HALF_WIDTH) continue;
      if (s.z < p.z - HALF_WIDTH || s.z > p.z + 1 + HALF_WIDTH) continue;
      if (top < s.y) continue;
      const crossed = top <= prevY + 0.05; // fell through the top this step
      const stepOnto = top - s.y <= 0.25; // low slab: walk up onto it
      if (crossed || stepOnto) {
        s.y = top;
        s.vy = 0;
        s.onGround = true;
        break;
      }
    }
  }

  pushOutOfObjects(s, world);
  pushOutOfPlaced(s, world);
}

/** Block horizontal moves into steep or too-high terrain. */
function blocked(s: MoveState, world: MoveWorld, x: number, z: number, slopeWall = SLOPE_WALL): boolean {
  if (s.flying) return false;
  const annex = world.seed === undefined ? null : radTown(world.seed);
  if (annex && Math.abs(x - annex.x) < 35 && Math.abs(z - annex.z) < 35 &&
      annex.panels.some(p => overlapsPanel(p, x, s.y, z, HALF_WIDTH, PLAYER_HEIGHT))) return true;
  const h = world.heightAt(x, z);
  const rise = h - s.y;
  if (rise > STEP_UP) return true; // step too high: wall
  if (rise > 0) {
    // Gradient over the actual step, so the wall threshold is frame-rate independent.
    const dist = Math.hypot(x - s.x, z - s.z);
    if (dist > 1e-6 && rise / dist > slopeWall) return true; // steep climb
  }
  return false;
}

function tryMoveX(s: MoveState, world: MoveWorld, amount: number, slopeWall = SLOPE_WALL): void {
  if (amount === 0) return;
  const nx = s.x + amount;
  if (blocked(s, world, nx, s.z, slopeWall)) {
    s.vx = 0;
    return;
  }
  s.x = nx;
}

function tryMoveZ(s: MoveState, world: MoveWorld, amount: number, slopeWall = SLOPE_WALL): void {
  if (amount === 0) return;
  const nz = s.z + amount;
  if (blocked(s, world, s.x, nz, slopeWall)) {
    s.vz = 0;
    return;
  }
  s.z = nz;
}

/** Push out of solid objects: tree trunks and props (barrels, rocks...). */
function pushOutOfObjects(s: MoveState, world: MoveWorld): void {
  for (const o of world.objectsNear(s.x, s.z, 3)) {
    if (o.hp <= 0) continue; // depleted
    let r: number;
    let yTop: number;
    let yBot: number;
    if (o.type === 'tree_oak' || o.type === 'tree_pine') {
      // Trunk-only footprint. It grows with the tree but far slower than the
      // canopy, so a giant is not a 4 m-wide wall.
      r = 0.3 + 0.08 * o.scale;
      yTop = o.y + 2.9 * o.scale;
      yBot = o.y - 0.6;
    } else {
      r = o.radius * o.scale;
      yTop = o.y + 1.6 * o.scale;
      yBot = o.y - 0.3;
    }
    if (s.y > yTop || s.y < yBot) continue;
    r += HALF_WIDTH;
    const dx = s.x - o.x;
    const dz = s.z - o.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r || d2 < 1e-8) continue;
    const d = Math.sqrt(d2);
    s.x = o.x + (dx / d) * r;
    s.z = o.z + (dz / d) * r;
  }
}

/** Push out of placed buildings that block movement. */
function pushOutOfPlaced(s: MoveState, world: MoveWorld): void {
  for (const p of world.placedList()) {
    const h = world.placedHeight(p.type, p.id);
    if (h < 0.5) continue; // foundations/roofs: step over
    if (Math.abs(p.x + 0.5 - s.x) > 2 || Math.abs(p.z + 0.5 - s.z) > 2) continue;
    if (s.y + PLAYER_HEIGHT <= p.y || s.y >= p.y + h - 0.05) continue;
    const cx = Math.max(p.x, Math.min(s.x, p.x + 1));
    const cz = Math.max(p.z, Math.min(s.z, p.z + 1));
    const dx = s.x - cx;
    const dz = s.z - cz;
    const d2 = dx * dx + dz * dz;
    const r = HALF_WIDTH;
    if (d2 >= r * r) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      s.x = cx + (dx / d) * r;
      s.z = cz + (dz / d) * r;
    } else {
      // Centered inside the cell: push out along the shallower axis.
      const px = Math.min(s.x - p.x, p.x + 1 - s.x);
      const pz = Math.min(s.z - p.z, p.z + 1 - s.z);
      if (px < pz) s.x = s.x < p.x + 0.5 ? p.x - r : p.x + 1 + r;
      else s.z = s.z < p.z + 0.5 ? p.z - r : p.z + 1 + r;
    }
  }
}
