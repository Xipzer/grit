/**
 * Entity interpolation for remote players/objects.
 *
 * Snapshots arrive at 20 Hz; rendering runs at 60+. We render slightly in
 * the past (interpolation delay) and blend between the two snapshots that
 * bracket the render time, extrapolating briefly when the buffer runs dry.
 */

export interface Pose {
  tick: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

const TAU = Math.PI * 2;

function lerpAngle(a: number, b: number, t: number): number {
  let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  return a + d * t;
}

export class Interpolator {
  private buffer: Pose[] = [];
  private maxBuffer: number;

  constructor(maxBuffer = 32) {
    this.maxBuffer = maxBuffer;
  }

  push(p: Pose): void {
    // Ignore out-of-order or duplicate snapshots.
    const last = this.buffer[this.buffer.length - 1];
    if (last && p.tick <= last.tick) return;
    this.buffer.push(p);
    if (this.buffer.length > this.maxBuffer) this.buffer.shift();
  }

  /** Latest known pose, for spawning a new entity. */
  latest(): Pose | null {
    return this.buffer[this.buffer.length - 1] ?? null;
  }

  /**
   * Pose at `renderTick` (usually serverTick - delay). Returns null when
   * nothing has arrived yet.
   */
  sample(renderTick: number): Pose | null {
    const b = this.buffer;
    if (b.length === 0) return null;
    if (b.length === 1) return b[0];
    if (renderTick <= b[0].tick) return b[0];
    for (let i = 0; i < b.length - 1; i++) {
      const a = b[i];
      const c = b[i + 1];
      if (renderTick <= c.tick) {
        const t = (renderTick - a.tick) / Math.max(1, c.tick - a.tick);
        return {
          tick: renderTick,
          x: a.x + (c.x - a.x) * t,
          y: a.y + (c.y - a.y) * t,
          z: a.z + (c.z - a.z) * t,
          yaw: lerpAngle(a.yaw, c.yaw, t),
        };
      }
    }
    // Extrapolate briefly from the last two poses (max 100 ms of ticks).
    const last = b[b.length - 1];
    const prev = b[b.length - 2];
    const dt = last.tick - prev.tick;
    if (dt <= 0) return last;
    const ahead = Math.min(renderTick - last.tick, dt * 2);
    const t = ahead / dt;
    return {
      tick: renderTick,
      x: last.x + (last.x - prev.x) * t,
      y: last.y + (last.y - prev.y) * t,
      z: last.z + (last.z - prev.z) * t,
      yaw: lerpAngle(prev.yaw, last.yaw, 1 + t),
    };
  }
}
