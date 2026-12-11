/**
 * Sanity bounds on what a client can make the simulation do.
 *
 * The server already simulates every step itself, so these guards are the
 * cheap invariants around that simulation: a client can never spend more
 * simulated time than really passed, and one step can never move the feet
 * further than the speed cap plus a collision push-out. Nothing here reads
 * a client-authored position.
 */
import { FLY_SPRINT, SPRINT_SPEED } from '../../game/movement.ts';
import type { SimPlayer } from './SimPlayer.ts';

/**
 * Slack over one step for collision push-out (a cluster of props can push
 * the feet a few metres in one frame) and landing on a structure top. Far
 * below any teleport: the guard is a tripwire, not the movement itself.
 */
const POSITION_SLACK = 2.5;

export interface MovementGuard {
  /** Horizontal distance actually covered this step (m). */
  moved: number;
  /** Largest distance the speed cap and the slack allow (m). */
  allowed: number;
  /** True when the position was pulled back onto `allowed`. */
  clamped: boolean;
}

/**
 * Clamp one applied input step to the fastest speed for `dt` simulated
 * seconds. `dt` is what the server actually spent (already credited), so a
 * client that lies about frame time cannot buy extra distance.
 */
export function guardMovement(p: SimPlayer, fromX: number, fromZ: number, dt: number): MovementGuard {
  const dx = p.ms.x - fromX;
  const dz = p.ms.z - fromZ;
  const moved = Math.hypot(dx, dz);
  const speed = p.ms.flying ? FLY_SPRINT : SPRINT_SPEED;
  const allowed = speed * Math.max(0, dt) + POSITION_SLACK;
  if (moved <= allowed || moved === 0) return { moved, allowed, clamped: false };
  // Pull the feet back onto the allowed circle: a step can never teleport.
  p.ms.x = fromX + (dx / moved) * allowed;
  p.ms.z = fromZ + (dz / moved) * allowed;
  p.anomalies++;
  return { moved, allowed, clamped: true };
}
