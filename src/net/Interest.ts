/**
 * Interest management: the server only sends a client the entities inside
 * its render radius (RENDER_DIST chunks). This is what bounds per-client
 * bandwidth and per-tick work at 128 players.
 *
 * A uniform chunk grid keyed on 64 m cells; ids are entity ids.
 */
import { CHUNK_SIZE, INTEREST_CHUNKS } from './protocol.ts';

/** Numeric cell key: chunk coords packed into one double (no string churn). */
function key(cx: number, cz: number): number {
  return (cx + 32768) * 65536 + (cz + 32768);
}

export function chunkOf(v: number): number {
  return Math.floor(v / CHUNK_SIZE);
}

export class SpatialGrid {
  private cells = new Map<number, Set<number>>();
  private at = new Map<number, number>();

  set(id: number, x: number, z: number): void {
    const k = key(chunkOf(x), chunkOf(z));
    const prev = this.at.get(id);
    if (prev === k) return;
    if (prev !== undefined) {
      const set = this.cells.get(prev);
      if (set) {
        set.delete(id);
        if (set.size === 0) this.cells.delete(prev);
      }
    }
    let set = this.cells.get(k);
    if (!set) {
      set = new Set();
      this.cells.set(k, set);
    }
    set.add(id);
    this.at.set(id, k);
  }

  delete(id: number): void {
    const k = this.at.get(id);
    if (k === undefined) return;
    const set = this.cells.get(k);
    if (set) {
      set.delete(id);
      if (set.size === 0) this.cells.delete(k);
    }
    this.at.delete(id);
  }

  clear(): void {
    this.cells.clear();
    this.at.clear();
  }

  /**
   * Collect ids in the chunks within `radius` chunks of (x, z). Writes into
   * `out` (cleared first) so the per-tick snapshot path allocates nothing.
   */
  queryInto(x: number, z: number, out: Set<number>, radius = INTEREST_CHUNKS): Set<number> {
    out.clear();
    const cx = chunkOf(x);
    const cz = chunkOf(z);
    const r2 = radius * radius;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (dx * dx + dz * dz > r2) continue;
        const set = this.cells.get(key(cx + dx, cz + dz));
        if (!set) continue;
        for (const id of set) out.add(id);
      }
    }
    return out;
  }

  size(): number {
    return this.at.size;
  }
}
