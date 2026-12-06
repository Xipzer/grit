/**
 * Client-side prediction + server reconciliation.
 *
 * The client applies its own input immediately (instant feel), keeps the
 * unacknowledged inputs, and when the server snapshot arrives it rewinds to
 * the authoritative state and replays everything the server has not yet
 * acknowledged. Because server and client run the same movement step, the
 * replay lands on the same trajectory.
 */
import { BUTTON } from './protocol.ts';
import type { InputCmd } from './protocol.ts';
import { stepMovement } from '../game/movement.ts';
import type { MoveState, MoveWorld } from '../game/movement.ts';

export interface PendingInput {
  seq: number;
  cmd: InputCmd;
}

export class Predictor {
  state: MoveState;
  stamina: number;
  pending: PendingInput[] = [];
  /** Distance of the last reconciliation correction (m), for smoothing. */
  lastCorrection = 0;
  private world: MoveWorld;

  constructor(spawn: { x: number; y: number; z: number }, world: MoveWorld, stamina = 100) {
    this.state = {
      x: spawn.x, y: spawn.y, z: spawn.z,
      vx: 0, vy: 0, vz: 0,
      onGround: false, flying: false, inWater: false, sprinting: false,
    };
    this.world = world;
    this.stamina = stamina;
  }

  /** Apply local input now and remember it until the server acks it. */
  predict(cmd: InputCmd): MoveState {
    this.step(cmd);
    this.pending.push({ seq: cmd.seq, cmd });
    if (this.pending.length > 240) this.pending.shift();
    return this.state;
  }

  /**
   * Snap to the server's authoritative state and replay unacked inputs.
   * Returns the corrected state.
   */
  reconcile(authoritative: MoveState, ackedSeq: number): MoveState {
    while (this.pending.length > 0 && this.pending[0].seq <= ackedSeq) {
      this.pending.shift();
    }
    this.lastCorrection = Math.hypot(
      authoritative.x - this.state.x,
      authoritative.y - this.state.y,
      authoritative.z - this.state.z,
    );
    this.state = { ...authoritative };
    for (const p of this.pending) this.step(p.cmd);
    return this.state;
  }

  private step(cmd: InputCmd): void {
    const dt = Math.max(0.001, Math.min(0.1, cmd.dtMs / 1000));
    const sprint = (cmd.buttons & BUTTON.SPRINT) !== 0;
    const moving = cmd.forward !== 0 || cmd.strafe !== 0;
    stepMovement(
      this.state,
      {
        yaw: cmd.yaw,
        forward: cmd.forward,
        strafe: cmd.strafe,
        jump: (cmd.buttons & BUTTON.JUMP) !== 0,
        sprint,
      },
      this.world,
      dt,
      this.stamina,
    );
    if (sprint && moving && !this.state.flying) this.stamina = Math.max(0, this.stamina - 12 * dt);
    else this.stamina = Math.min(100, this.stamina + dt * (moving ? 6 : 12));
  }
}
