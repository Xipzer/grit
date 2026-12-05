import * as THREE from 'three';
import { World } from '../world/World';
import { Input } from './Input';
import { WATER_LEVEL } from '../world/terrain';

const PLAYER_HEIGHT = 1.8;
const HALF_WIDTH = 0.3;
const GRAVITY = 24;
const JUMP_SPEED = 8.4;
const WALK_SPEED = 5.2;
const SPRINT_SPEED = 8.4;
const FLY_SPEED = 10;
const FLY_SPRINT = 18;
const STEP_UP = 0.55; // max step height before a slope counts as a wall
const SLOPE_WALL = 1.3; // |gradient| above this blocks climbing (~53 deg)

/**
 * First-person player on a heightfield: gravity, jump, sprint, swimming,
 * and an optional fly mode. Steep slopes act as walls; tree trunks and
 * placed buildings push the player out. `pos` is the feet position.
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

  /** True when the player's AABB overlaps the 1x1 cell at (x, y..y+h, z). */
  overlapsCell(x: number, y: number, z: number, h: number): boolean {
    return (
      x + 1 > this.pos.x - HALF_WIDTH &&
      x < this.pos.x + HALF_WIDTH &&
      y + h > this.pos.y &&
      y < this.pos.y + PLAYER_HEIGHT &&
      z + 1 > this.pos.z - HALF_WIDTH &&
      z < this.pos.z + HALF_WIDTH
    );
  }

  update(dt: number, input: Input, stamina: number): void {
    this.yaw = input.yaw;
    this.pitch = input.pitch;

    const f = (input.keys.has('KeyW') ? 1 : 0) - (input.keys.has('KeyS') ? 1 : 0);
    const s = (input.keys.has('KeyD') ? 1 : 0) - (input.keys.has('KeyA') ? 1 : 0);
    const sprint = input.keys.has('ShiftLeft') || input.keys.has('ShiftRight');
    const moving = f !== 0 || s !== 0;

    // Forward = (-sin yaw, 0, -cos yaw); right = (cos yaw, 0, -sin yaw).
    let mx = -Math.sin(this.yaw) * f + Math.cos(this.yaw) * s;
    let mz = -Math.cos(this.yaw) * f - Math.sin(this.yaw) * s;
    const len = Math.hypot(mx, mz);
    if (len > 0) {
      mx /= len;
      mz /= len;
    }

    this.inWater = !this.flying && this.pos.y < WATER_LEVEL + 0.4;
    this.sprinting = false;

    if (this.flying) {
      const speed = sprint ? FLY_SPRINT : FLY_SPEED;
      this.vel.x = mx * speed;
      this.vel.z = mz * speed;
      const up = (input.keys.has('Space') ? 1 : 0) - (sprint ? 1 : 0);
      this.vel.y = up * speed * 0.8;
    } else if (this.inWater) {
      const speed = (sprint && stamina > 0 ? SPRINT_SPEED : WALK_SPEED) * 0.55;
      this.vel.x = mx * speed;
      this.vel.z = mz * speed;
      this.vel.y -= GRAVITY * 0.25 * dt;
      if (this.vel.y < -3) this.vel.y = -3;
      if (input.keys.has('Space')) this.vel.y = 3.2;
    } else {
      // ADS / firing cancels the sprint (Game sets noSprint from the weapon).
      const canSprint = sprint && stamina > 0 && moving && !this.noSprint;
      this.sprinting = canSprint;
      const speed = canSprint ? SPRINT_SPEED : WALK_SPEED;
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
    this.tryMoveX(this.vel.x * dt);
    this.tryMoveZ(this.vel.z * dt);
    this.pos.y += this.vel.y * dt;

    // Terrain snap.
    const h = this.world.heightAt(this.pos.x, this.pos.z);
    if (this.pos.y <= h) {
      this.pos.y = h;
      if (this.vel.y <= 0) this.vel.y = 0;
      this.onGround = true;
    }

    // Placed-object support: land on wall/roof tops instead of falling
    // through, and step onto low slabs (foundations, roofs).
    if (this.vel.y <= 0) {
      const prevY = this.pos.y - this.vel.y * dt;
      for (const p of this.world.placedList()) {
        const ph = this.world.placedHeight(p.type);
        if (ph < 0.1) continue;
        const top = p.y + ph;
        if (this.pos.x < p.x - HALF_WIDTH || this.pos.x > p.x + 1 + HALF_WIDTH) continue;
        if (this.pos.z < p.z - HALF_WIDTH || this.pos.z > p.z + 1 + HALF_WIDTH) continue;
        if (top < this.pos.y) continue;
        const crossed = top <= prevY + 0.05; // fell through the top this frame
        const stepOnto = top - this.pos.y <= 0.25; // low slab: walk up onto it
        if (crossed || stepOnto) {
          this.pos.y = top;
          this.vel.y = 0;
          this.onGround = true;
          break;
        }
      }
    }

    this.pushOutOfObjects();
    this.pushOutOfPlaced();
  }

  /** Block horizontal moves into steep or too-high terrain. */
  private blocked(x: number, z: number): boolean {
    if (this.flying) return false;
    const h = this.world.heightAt(x, z);
    const rise = h - this.pos.y;
    if (rise > STEP_UP) return true; // step too high: wall
    if (rise > 0) {
      // Gradient over the actual step, so the wall threshold is frame-rate independent.
      const dist = Math.hypot(x - this.pos.x, z - this.pos.z);
      if (dist > 1e-6 && rise / dist > SLOPE_WALL) return true; // steep climb
    }
    return false;
  }

  private tryMoveX(amount: number): void {
    if (amount === 0) return;
    const nx = this.pos.x + amount;
    if (this.blocked(nx, this.pos.z)) {
      this.vel.x = 0;
      return;
    }
    this.pos.x = nx;
  }

  private tryMoveZ(amount: number): void {
    if (amount === 0) return;
    const nz = this.pos.z + amount;
    if (this.blocked(this.pos.x, nz)) {
      this.vel.z = 0;
      return;
    }
    this.pos.z = nz;
  }

  /** Push out of solid objects: tree trunks and props (barrels, rocks...). */
  private pushOutOfObjects(): void {
    for (const o of this.world.objectsNear(this.pos.x, this.pos.z, 3)) {
      if (o.hp <= 0) continue; // depleted
      let r: number;
      let yTop: number;
      let yBot: number;
      if (o.type === 'tree_oak' || o.type === 'tree_pine') {
        r = 0.45 * o.scale;
        yTop = o.y + 2.9 * o.scale;
        yBot = o.y - 0.6;
      } else {
        r = o.radius * o.scale;
        yTop = o.y + 1.6 * o.scale;
        yBot = o.y - 0.3;
      }
      if (this.pos.y > yTop || this.pos.y < yBot) continue;
      r += HALF_WIDTH;
      const dx = this.pos.x - o.x;
      const dz = this.pos.z - o.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r || d2 < 1e-8) continue;
      const d = Math.sqrt(d2);
      this.pos.x = o.x + (dx / d) * r;
      this.pos.z = o.z + (dz / d) * r;
    }
  }

  /** Push out of placed buildings that block movement. */
  private pushOutOfPlaced(): void {
    for (const p of this.world.placedList()) {
      const h = this.world.placedHeight(p.type);
      if (h < 0.5) continue; // foundations/roofs: step over
      if (Math.abs(p.x + 0.5 - this.pos.x) > 2 || Math.abs(p.z + 0.5 - this.pos.z) > 2) continue;
      if (this.pos.y + PLAYER_HEIGHT <= p.y || this.pos.y >= p.y + h - 0.05) continue;
      const cx = Math.max(p.x, Math.min(this.pos.x, p.x + 1));
      const cz = Math.max(p.z, Math.min(this.pos.z, p.z + 1));
      const dx = this.pos.x - cx;
      const dz = this.pos.z - cz;
      const d2 = dx * dx + dz * dz;
      const r = HALF_WIDTH;
      if (d2 >= r * r) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        this.pos.x = cx + (dx / d) * r;
        this.pos.z = cz + (dz / d) * r;
      } else {
        // Centered inside the cell: push out along the shallower axis.
        const px = Math.min(this.pos.x - p.x, p.x + 1 - this.pos.x);
        const pz = Math.min(this.pos.z - p.z, p.z + 1 - this.pos.z);
        if (px < pz) this.pos.x = this.pos.x < p.x + 0.5 ? p.x - r : p.x + 1 + r;
        else this.pos.z = this.pos.z < p.z + 0.5 ? p.z - r : p.z + 1 + r;
      }
    }
  }
}
