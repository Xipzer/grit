/// <reference lib="webworker" />
import { selectGeneration, type GenerationVersion } from './generation.ts';
import { buildTerrainArrays } from './terrainArrays';
import { generateGrass, generateDecoration } from './scatter';
import { generateChunkObjects } from './gen';

/**
 * Terrain worker: builds one chunk's terrain arrays and its grass and
 * decoration scatter off the main thread with the exact code the main thread
 * would run (terrainArrays.ts, scatter.ts). Terrain buffers are transferred.
 */
interface Job { id: number; cx: number; cz: number; seed: number; gen: GenerationVersion }

self.onmessage = (e: MessageEvent<Job>): void => {
  const { id, cx, cz, seed, gen } = e.data;
  selectGeneration(gen);
  const a = buildTerrainArrays(cx, cz, seed);
  // Grass and decoration scatter are pure too; structured clone keeps every
  // double exact, so World gets the same lists it would have built.
  const grass = generateGrass(seed, cx, cz);
  const decor = generateDecoration(seed, cx, cz);
  // Objects with no saved damage; World applies objHp on arrival.
  const objects = generateChunkObjects(seed, cx, cz);
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(
    { id, cx, cz, seed, gen, arrays: a, grass, decor, objects },
    [a.positions.buffer, a.normals.buffer, a.w0.buffer, a.w1.buffer, a.biomes.buffer, a.indices.buffer],
  );
};
