import * as THREE from 'three';
import { World } from '../world/World';
import { Input } from './Input';

const EYE_HEIGHT = 1.62;
const PLAYER_HEIGHT = 1.8;
const HALF_WIDTH = 0.3;
const GRAVITY = 24;
const JUMP_SPEED = 8.4;
const WALK_SPEED = 5.2;
const SPRINT_SPEED = 8.4;
const FLY_SPEED = 10;
const FLY_SPRINT = 18;
const EPS = 1e-4;

/**
 * First-person player: yaw/pitch from the mouse, AABB voxel collision,
 * gravity + jump, and an optional fly mode for building and exploring.
 * `pos` is the feet position.
 */
export class Player {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  onGround = false;
  flying = false;

  constructor(private world: World) {}

  spawn(x: number, y: number, z: number): void {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = Math.PI * 0.25;
    this.pitch = -0.1;
  }

  /** Write the eye (head) position into `out` to avoid per-frame allocation. */
  eyePosition(out: THREE.Vector3): THREE.Vector3 {
    out.copy(this.pos);
    out.y += EYE_HEIGHT;
    return out;
  }

  update(dt: number, input: Input): void {
    this.yaw = input.yaw;
    this.pitch = input.pitch;

    const f = (input.keys.has('KeyW') ? 1 : 0) - (input.keys.has('KeyS') ? 1 : 0);
    const s = (input.keys.has('KeyD') ? 1 : 0) - (input.keys.has('KeyA') ? 1 : 0);
    const sprint = input.keys.has('ShiftLeft') || input.keys.has('ShiftRight');

    // Forward = (-sin yaw, 0, -cos yaw); right = (cos yaw, 0, -sin yaw).
    let mx = -Math.sin(this.yaw) * f + Math.cos(this.yaw) * s;
    let mz = -Math.cos(this.yaw) * f - Math.sin(this.yaw) * s;
    const len = Math.hypot(mx, mz);
    if (len > 0) {
      mx /= len;
      mz /= len;
    }

    if (this.flying) {
      const speed = sprint ? FLY_SPRINT : FLY_SPEED;
      this.vel.x = mx * speed;
      this.vel.z = mz * speed;
      const up = (input.keys.has('Space') ? 1 : 0) - (sprint ? 1 : 0);
      this.vel.y = up * speed * 0.8;
    } else {
      const speed = sprint ? SPRINT_SPEED : WALK_SPEED;
      this.vel.x = mx * speed;
      this.vel.z = mz * speed;
      this.vel.y -= GRAVITY * dt;
      if (this.vel.y < -40) this.vel.y = -40;
      if (input.keys.has('Space') && this.onGround) {
        this.vel.y = JUMP_SPEED;
        this.onGround = false;
      }
    }

    this.onGround = false;
    this.moveAxis(0, this.vel.x * dt);
    this.moveAxis(2, this.vel.z * dt);
    this.moveAxis(1, this.vel.y * dt);

    // Void safety: fall below the world and respawn is the caller's job.
  }

  /** True when the player AABB overlaps the given voxel cell. */
  overlapsVoxel(x: number, y: number, z: number): boolean {
    return (
      x + 1 > this.pos.x - HALF_WIDTH &&
      x < this.pos.x + HALF_WIDTH &&
      y + 1 > this.pos.y &&
      y < this.pos.y + PLAYER_HEIGHT &&
      z + 1 > this.pos.z - HALF_WIDTH &&
      z < this.pos.z + HALF_WIDTH
    );
  }

  private moveAxis(axis: 0 | 1 | 2, amount: number): void {
    if (amount === 0) return;
    const p = this.pos;
    if (axis === 0) p.x += amount;
    else if (axis === 1) p.y += amount;
    else p.z += amount;

    const x0 = Math.floor(p.x - HALF_WIDTH);
    const x1 = Math.floor(p.x + HALF_WIDTH - EPS);
    const y0 = Math.floor(p.y);
    const y1 = Math.floor(p.y + PLAYER_HEIGHT - EPS);
    const z0 = Math.floor(p.z - HALF_WIDTH);
    const z1 = Math.floor(p.z + HALF_WIDTH - EPS);

    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          if (!this.world.isSolid(x, y, z)) continue;
          if (axis === 0) p.x = amount > 0 ? x - HALF_WIDTH - EPS : x + 1 + HALF_WIDTH + EPS;
          else if (axis === 1) {
            p.y = amount > 0 ? y - PLAYER_HEIGHT - EPS : y + 1 + EPS;
            if (amount < 0) this.onGround = true;
          } else p.z = amount > 0 ? z - HALF_WIDTH - EPS : z + 1 + HALF_WIDTH + EPS;
          if (axis === 0) this.vel.x = 0;
          else if (axis === 1) this.vel.y = 0;
          else this.vel.z = 0;
          return;
        }
      }
    }
  }
}
