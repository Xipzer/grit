import * as THREE from 'three';
import { World } from '../world/World';
import { Input } from './Input';
import {
  MoveState, stepMovement, PLAYER_HEIGHT, HALF_WIDTH, placedFootprint,
} from './movement';

/**
 * First-person player on a heightfield: gravity, jump, sprint, swimming,
 * and an optional fly mode.
 *
 * The movement math itself lives in movement.ts (isomorphic: the server
 * runs the exact same step). This class is the browser adapter: THREE
 * vectors in and out, plus pointer-lock input.
 */
export class Player {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  onGround = false;
  flying = false;
  inWater = false;
  eyeHeight = 1.62;
  /** Set by Game while the weapon is aiming / firing: sprint is suppressed. */
  noSprint = false;
  /** True while actually sprinting this frame (ground movement only). */
  sprinting = false;

  private ms: MoveState = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
    onGround: false, flying: false, inWater: false, sprinting: false,
  };

  constructor(private world: World) {}

  spawn(x: number, y: number, z: number): void {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = Math.PI * 0.25;
    this.pitch = -0.1;
    this.flying = false;
  }

  /** Write the eye (head) position into `out` to avoid per-frame allocation. */
  eyePosition(out: THREE.Vector3): THREE.Vector3 {
    out.copy(this.pos);
    out.y += this.eyeHeight;
    return out;
  }

  /** True when the player's AABB overlaps the piece's footprint at
   *  (x, y..y+h, z): the 1x1 cell, or the edge slab of a wall or door. */
  overlapsCell(x: number, y: number, z: number, h: number, type = '', edge = -1): boolean {
    const f = placedFootprint({ x, y, z, type, edge });
    return (
      f.maxX > this.pos.x - HALF_WIDTH &&
      f.minX < this.pos.x + HALF_WIDTH &&
      y + h > this.pos.y &&
      y < this.pos.y + PLAYER_HEIGHT &&
      f.maxZ > this.pos.z - HALF_WIDTH &&
      f.minZ < this.pos.z + HALF_WIDTH
    );
  }

  update(dt: number, input: Input, stamina: number, pushing = false, speedMul = 1, slopeWall?: number): void {
    this.yaw = input.yaw;
    this.pitch = input.pitch;

    const f = input.moveForward();
    const s = input.moveStrafe();
    const sprint = input.keys.has('ShiftLeft') || input.keys.has('ShiftRight');

    const ms = this.ms;
    ms.x = this.pos.x;
    ms.y = this.pos.y;
    ms.z = this.pos.z;
    ms.vx = this.vel.x;
    ms.vy = this.vel.y;
    ms.vz = this.vel.z;
    ms.onGround = this.onGround;
    ms.flying = this.flying;
    ms.inWater = this.inWater;

    stepMovement(
      ms,
      { yaw: this.yaw, forward: f, strafe: s, jump: !pushing && input.keys.has('Space'), sprint: !pushing && sprint, noSprint: this.noSprint, speedMul, slopeWall },
      this.world,
      dt,
      stamina,
    );

    this.pos.set(ms.x, ms.y, ms.z);
    this.vel.set(ms.vx, ms.vy, ms.vz);
    this.onGround = ms.onGround;
    this.flying = ms.flying;
    this.inWater = ms.inWater;
    this.sprinting = ms.sprinting;
  }
}
