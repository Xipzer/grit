import { generationVersion } from './generation.ts';
import {
  CHUNK, SEG as ISLAND_SEG, WATER_LEVEL, terrainHeight, terrainNormal, terrainSlopeCoarse,
  biomeAt, forestNoise, shoreSandAt, BIOME_ORDER,
} from './terrain';
import { fbm2 } from './noise';
import { TERRAIN_LAYERS, type TerrainLayer } from './terrainLayers';

/**
 * Pure terrain mesh data for one chunk: no three.js and no DOM, so the same
 * code runs on the main thread and in the terrain worker and yields the same
 * bytes in both. meshing.ts wraps the arrays into a BufferGeometry.
 */
export interface TerrainArrays {
  positions: Float32Array;
  normals: Float32Array;
  w0: Float32Array;
  w1: Float32Array;
  biomes: Float32Array;
  indices: Uint32Array;
}

const L: Record<TerrainLayer, number> = Object.fromEntries(
  TERRAIN_LAYERS.map((l, i) => [l, i]),
) as Record<TerrainLayer, number>;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Splat weights at (x, z), normalised to sum 1. Pure. */
export function splatWeights(
  x: number, z: number, h: number, seed: number, out: Float32Array,
  slope = terrainSlopeCoarse(x, z, seed), biomeIndex?: { value: number },
): void {
  out.fill(0);
  const biome = biomeAt(x, z, seed, h, slope);
  if (biomeIndex) biomeIndex.value = BIOME_ORDER.indexOf(biome);

  // Low-frequency patch noise for natural variation inside a biome.
  const patch = fbm2(x * 0.02 + 31.7, z * 0.02 - 11.3, (seed ^ 0x5a11) | 0, 3);
  const patch2 = fbm2(x * 0.045 - 7.1, z * 0.045 + 3.9, (seed ^ 0x5a12) | 0, 2);

  switch (biome) {
    case 'grass': {
      const f = smoothstep(0.5, 0.62, forestNoise(x, z, seed));
      out[L.grass] = 1 - f;
      out[L.forest] = f;
      // Dry and muddy patches break up the meadow.
      out[L.dry] += smoothstep(0.58, 0.72, patch) * 0.7;
      out[L.dirt] += smoothstep(0.66, 0.78, patch2) * 0.5;
      break;
    }
    case 'forest': {
      const f = smoothstep(0.5, 0.62, forestNoise(x, z, seed));
      out[L.forest] = Math.max(0.35, f);
      out[L.grass] = 1 - out[L.forest];
      out[L.dirt] += smoothstep(0.55, 0.7, patch) * 0.6;
      break;
    }
    case 'jungle': {
      // Wetter and ranker than the temperate wood: leaf mould, mud pockets
      // and only a little open grass.
      const f = smoothstep(0.42, 0.58, forestNoise(x, z, seed));
      out[L.forest] = Math.max(0.5, f);
      out[L.grass] = 1 - out[L.forest];
      out[L.dirt] += 0.25 + smoothstep(0.5, 0.7, patch) * 0.5;
      out[L.gravel] += smoothstep(0.7, 0.85, patch2) * 0.25;
      break;
    }
    case 'desert':
      out[L.sand] = 1;
      out[L.dry] += smoothstep(0.55, 0.7, patch) * 0.45;
      out[L.gravel] += smoothstep(0.68, 0.8, patch2) * 0.5;
      break;
    case 'snow':
      out[L.snow] = 1;
      out[L.gravel] += smoothstep(0.66, 0.8, patch) * 0.35;
      break;
    case 'rock':
      out[L.gravel] = 1;
      out[L.rock] = 0.5;
      break;
  }

  // Slope: cliffs and steep banks are bare rock, regardless of biome.
  const rockW = smoothstep(0.55, 0.95, slope);
  // Beaches and river banks: sand at the waterline and on the shore shelf.
  const sandW = Math.max(
    smoothstep(WATER_LEVEL + 1.4, WATER_LEVEL + 0.2, h),
    shoreSandAt(x, z, seed),
  );
  // Altitude snow caps.
  const snowW = smoothstep(34, 40, h + (patch - 0.5) * 4);

  const blendIn = (layer: number, w: number): void => {
    if (w <= 0) return;
    let sum = 0;
    for (let i = 0; i < out.length; i++) sum += out[i];
    if (sum <= 0) sum = 1;
    for (let i = 0; i < out.length; i++) out[i] = (out[i] / sum) * (1 - w);
    out[layer] += w;
  };
  blendIn(L.sand, sandW);
  blendIn(L.rock, rockW);
  blendIn(L.snow, snowW);

  let sum = 0;
  for (let i = 0; i < out.length; i++) sum += out[i];
  if (sum <= 0) { out[L.grass] = 1; return; }
  for (let i = 0; i < out.length; i++) out[i] /= sum;
}

/** One chunk's terrain mesh data (see the module comment in meshing.ts). */
export function buildTerrainArrays(cx: number, cz: number, seed: number): TerrainArrays {
  const SEG = generationVersion === 1 ? 40 : ISLAND_SEG;
  const n = SEG + 1;
  const x0 = cx * CHUNK;
  const z0 = cz * CHUNK;
  const step = CHUNK / SEG;

  // The current mesh is a 1 m lattice. Its normals (±1 m) and coarse
  // slopes (±5 m) can read the exact same samples as adjacent vertices.
  // Include the border from the *world* field, never clamp at a chunk seam.
  // Keep doubles until writing vertex attributes: rounding earlier changes
  // normals and can flip biome thresholds. Legacy 1.6 m spacing samples
  // off-grid and keeps its original path.
  const pad = 5, stride = n + pad * 2;
  const heights = step === 1 ? new Float64Array(stride * stride) : null;
  if (heights) {
    for (let z = 0; z < stride; z++) for (let x = 0; x < stride; x++) {
      heights[z * stride + x] = terrainHeight(x0 + x - pad, z0 + z - pad, seed);
    }
  }

  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const w0 = new Float32Array(n * n * 4);
  const w1 = new Float32Array(n * n * 4);
  const w = new Float32Array(8);
  const biomes = new Float32Array(n * n);
  const biomeIndex = { value: 0 };

  const nrm = { x: 0, y: 1, z: 0 };
  let vi = 0;

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const wx = x0 + ix * step;
      const wz = z0 + iz * step;
      const i = (iz + pad) * stride + ix + pad;
      const h = heights ? heights[i] : terrainHeight(wx, wz, seed);
      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = h;
      positions[vi * 3 + 2] = wz;

      let slope: number | undefined;
      if (heights) {
        const dx = heights[i+1] - heights[i-1];
        const dz = heights[i+stride] - heights[i-stride];
        const inv = 1 / Math.hypot(dx, 2, dz);
        nrm.x = -dx * inv; nrm.y = 2 * inv; nrm.z = -dz * inv;
        slope = Math.hypot(heights[i+pad] - heights[i-pad],
          heights[i+pad*stride] - heights[i-pad*stride]) / (2 * pad);
      } else {
        terrainNormal(wx, wz, seed, nrm);
      }
      normals[vi * 3] = nrm.x;
      normals[vi * 3 + 1] = nrm.y;
      normals[vi * 3 + 2] = nrm.z;

      splatWeights(wx, wz, h, seed, w, slope, biomeIndex);
      w0.set(w.subarray(0, 4), vi * 4);
      w1.set(w.subarray(4, 8), vi * 4);
      biomes[vi] = biomeIndex.value;
      vi++;
    }
  }

  const indices = new Uint32Array(SEG * SEG * 6);
  let ii = 0;
  for (let iz = 0; iz < SEG; iz++) {
    for (let ix = 0; ix < SEG; ix++) {
      const a = iz * n + ix;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      // Winding for upward normals (x right, z down in grid space).
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = d;
    }
  }

  return { positions, normals, w0, w1, biomes, indices };
}
