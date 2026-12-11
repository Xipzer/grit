/// <reference lib="webworker" />
import { selectGeneration, type GenerationVersion } from './generation.ts';
import { buildTerrainArrays } from './terrainArrays';

/**
 * Terrain worker: builds one chunk's terrain arrays off the main thread with
 * the exact code the main thread would run (terrainArrays.ts), then hands the
 * buffers back without copying.
 */
interface Job { id: number; cx: number; cz: number; seed: number; gen: GenerationVersion }

self.onmessage = (e: MessageEvent<Job>): void => {
  const { id, cx, cz, seed, gen } = e.data;
  selectGeneration(gen);
  const a = buildTerrainArrays(cx, cz, seed);
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(
    { id, cx, cz, seed, gen, arrays: a },
    [a.positions.buffer, a.normals.buffer, a.w0.buffer, a.w1.buffer, a.biomes.buffer, a.indices.buffer],
  );
};
