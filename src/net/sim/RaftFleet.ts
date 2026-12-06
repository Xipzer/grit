import { createVehicleState, raftExit, raftSites, RAFT_SEAT, stepVehicle, withinBoardReach } from '../../game/vehicles.ts';
import type { VehicleState } from '../../game/vehicles.ts';
import { chunkOf } from '../Interest.ts';
import { INTEREST_CHUNKS, TICK_RATE } from '../protocol.ts';
import type { InputCmd, RaftPose } from '../protocol.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

interface Hull {
  id: number;
  state: VehicleState;
  intent: { throttle: number; steer: number };
  inputTick: number;
}

/** The sole writer of seat assignments. No socket, renderer or local save state. */
export class RaftFleet {
  private readonly hulls = new Map<number, Hull>();

  constructor(seed: number) {
    for (const [i, site] of raftSites(seed).entries()) {
      const id = i + 1; // zero means on foot
      this.hulls.set(id, { id, state: createVehicleState('raft', site.x, site.z, site.heading),
        intent: { throttle: 0, steer: 0 }, inputTick: -Infinity });
    }
  }

  board(p: SimPlayer, id: unknown): string | undefined {
    const hull = typeof id === 'number' && this.hulls.get(id);
    if (!hull || p.dead || p.raftId) return 'Cannot board';
    if (!withinBoardReach(hull.state, p.ms)) return 'Raft out of reach';
    if (hull.state.occupants.length) return 'Seat occupied';
    hull.state.occupants.push(String(p.id));
    p.raftId = hull.id;
    this.seat(p, hull.state);
  }

  exit(p: SimPlayer, id: unknown, world: SimWorld): string | undefined {
    const hull = this.hulls.get(p.raftId);
    if (!hull || id !== hull.id) return 'Not aboard this raft';
    const point = raftExit(hull.state);
    const b = world.bounds;
    if (b) {
      point.x = Math.max(b.minX, Math.min(b.maxX, point.x));
      point.z = Math.max(b.minZ, Math.min(b.maxZ, point.z));
    }
    const bed = world.heightAt(point.x, point.z);
    Object.assign(p.ms, point, { y: Math.max(bed, point.y), vx: 0, vy: 0, vz: 0,
      onGround: bed >= point.y, inWater: bed < hull.state.y, flying: false, sprinting: false });
    this.release(p);
  }

  release(p: SimPlayer): void {
    const hull = this.hulls.get(p.raftId);
    if (hull && hull.state.occupants[0] === String(p.id)) {
      hull.state.occupants.length = 0;
      hull.inputTick = -Infinity;
    }
    p.raftId = 0;
  }

  paddle(p: SimPlayer, cmd: InputCmd, tick: number): void {
    const hull = this.hulls.get(p.raftId);
    if (!hull || cmd.raftId !== p.raftId || hull.state.occupants[0] !== String(p.id)) return;
    hull.intent.throttle = cmd.forward;
    hull.intent.steer = cmd.strafe;
    hull.inputTick = tick;
  }

  step(world: SimWorld, players: Map<number, SimPlayer>, tick: number): void {
    for (const hull of this.hulls.values()) {
      if (tick - hull.inputTick > 3) hull.intent.throttle = hull.intent.steer = 0;
      stepVehicle(hull.state, hull.intent, world, 1 / TICK_RATE);
      const driver = players.get(Number(hull.state.occupants[0]));
      if (driver) this.seat(driver, hull.state);
    }
  }

  private seat(p: SimPlayer, s: VehicleState): void {
    Object.assign(p.ms, { x: s.x, y: s.y + RAFT_SEAT, z: s.z, vx: s.vx, vy: s.vy, vz: s.vz,
      onGround: false, inWater: false, flying: false, sprinting: false });
  }

  /** At most four hulls. Use the same circular chunk radius as the entity grid. */
  visible(x: number, z: number): RaftPose[] {
    const poses: RaftPose[] = [];
    for (const { id, state: s } of this.hulls.values()) {
      const dx = chunkOf(s.x) - chunkOf(x), dz = chunkOf(s.z) - chunkOf(z);
      if (dx * dx + dz * dz > INTEREST_CHUNKS ** 2) continue;
      poses.push({ id, x: s.x, y: s.y, z: s.z, heading: s.heading, grounded: s.grounded,
        driver: Number(s.occupants[0] ?? 0) });
    }
    return poses;
  }
}
