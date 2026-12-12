import { generationVersion, type GenerationVersion } from './generation.ts';
import type { TerrainArrays } from './terrainArrays';
import type { Scatter } from './scatter';
import type { RawObject } from './gen';

/** Everything the worker builds for one chunk. */
export interface ChunkPrefetch {
  arrays: TerrainArrays;
  grass: Scatter;
  decor: Scatter;
  /** Chunk objects as generated with no saved damage. */
  objects: RawObject[];
}

/**
 * Builds terrain arrays and grass/decoration scatter for chunks that are
 * about to stream in, on worker threads. The main thread used to spend ~8 ms of every ~13 ms chunk build
 * on the heightfield and splat weights; with a prefetched result the build
 * only wraps the buffers.
 *
 * A miss is never an error: World falls back to building the same arrays
 * synchronously with the same code, so the geometry is identical either way
 * and nothing waits on a worker.
 */
export class TerrainPrefetch {
  private workers: Worker[] = [];
  private next = 0;
  private jobId = 0;
  /** Keys in flight and the results that arrived. */
  private pending = new Set<string>();
  private ready = new Map<string, ChunkPrefetch>();
  /** Counters for tests and profiling. */
  readonly stats = { requested: 0, hits: 0, misses: 0, dropped: 0 };

  constructor(private readonly seed: number, size = 2) {
    if (typeof Worker === 'undefined') return;
    try {
      for (let i = 0; i < size; i++) {
        const w = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e) => this.receive(e.data);
        w.onerror = () => this.disable();
        this.workers.push(w);
      }
    } catch {
      this.disable();
    }
  }

  get enabled(): boolean {
    return this.workers.length > 0;
  }

  /** Chunks waiting on a worker right now. */
  get inFlight(): number {
    return this.pending.size;
  }

  private key(cx: number, cz: number, gen: GenerationVersion = generationVersion): string {
    return `${gen}:${cx},${cz}`;
  }

  /** Ask for a chunk's arrays ahead of time (no-op when queued or ready). */
  request(cx: number, cz: number): void {
    if (!this.enabled) return;
    const k = this.key(cx, cz);
    if (this.pending.has(k) || this.ready.has(k)) return;
    this.pending.add(k);
    this.stats.requested++;
    const w = this.workers[this.next++ % this.workers.length];
    w.postMessage({ id: ++this.jobId, cx, cz, seed: this.seed, gen: generationVersion });
  }

  /** The prefetched data for a chunk, once, or undefined (build in place). */
  take(cx: number, cz: number): ChunkPrefetch | undefined {
    if (!this.enabled) return undefined;
    const k = this.key(cx, cz);
    const a = this.ready.get(k);
    if (a) {
      this.ready.delete(k);
      this.stats.hits++;
    } else {
      this.stats.misses++;
    }
    return a;
  }

  /** Forget results for chunks the player has moved away from. */
  retain(keep: (cx: number, cz: number) => boolean): void {
    for (const k of this.ready.keys()) {
      const [, xz] = k.split(':');
      const [cx, cz] = xz.split(',').map(Number);
      if (!keep(cx, cz)) {
        this.ready.delete(k);
        this.stats.dropped++;
      }
    }
  }

  private receive(d: { cx: number; cz: number; seed: number; gen: GenerationVersion } & ChunkPrefetch): void {
    const k = this.key(d.cx, d.cz, d.gen);
    this.pending.delete(k);
    // A result for another world (seed or generation changed) is stale.
    if (d.seed !== this.seed || d.gen !== generationVersion) return;
    this.ready.set(k, { arrays: d.arrays, grass: d.grass, decor: d.decor, objects: d.objects });
  }

  private disable(): void {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.pending.clear();
    this.ready.clear();
  }

  dispose(): void {
    this.disable();
  }
}
