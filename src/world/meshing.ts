import { generationVersion } from './generation.ts';
import * as THREE from 'three';
import {
  CHUNK, SEG as ISLAND_SEG, WATER_LEVEL, terrainHeight, terrainNormal, terrainSlopeCoarse,
  biomeAt, forestNoise, shoreSandAt,
} from './terrain';
import { fbm2 } from './noise';
import { Assets, TERRAIN_LAYERS, TerrainLayer } from './assets';

/**
 * Builds one chunk's terrain mesh: a (SEG+1)^2 vertex heightfield grid
 * carrying eight splat weights per vertex (two vec4 attributes), one per
 * terrain layer in TERRAIN_LAYERS order. The material samples every layer
 * with a non-zero weight from 2D array textures (realistic Poly Haven
 * ground: grass, forest floor, mud, rock, gravel, sand, snow, dry grass),
 * in world space, so texture tiling never depends on vertex UVs.
 */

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
  slope = terrainSlopeCoarse(x, z, seed),
): void {
  out.fill(0);
  const biome = biomeAt(x, z, seed, h, slope);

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
    case 'jungle':
    case 'forest': {
      const f = smoothstep(0.5, 0.62, forestNoise(x, z, seed));
      out[L.forest] = Math.max(0.35, f);
      out[L.grass] = 1 - out[L.forest];
      out[L.dirt] += smoothstep(0.55, 0.7, patch) * 0.6;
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

export function buildTerrainGeometry(
  cx: number, cz: number, seed: number, _assets: Assets,
): THREE.BufferGeometry {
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

      splatWeights(wx, wz, h, seed, w, slope);
      w0.set(w.subarray(0, 4), vi * 4);
      w1.set(w.subarray(4, 8), vi * 4);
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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('splatA', new THREE.BufferAttribute(w0, 4));
  geo.setAttribute('splatB', new THREE.BufferAttribute(w1, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/** Metres per texture repeat for each layer (TERRAIN_LAYERS order). */
const LAYER_TILE = [5.5, 6.0, 5.0, 9.0, 6.5, 9.0, 8.0, 5.5];

/** Per-layer albedo grade so the photo sources sit together under the
 *  game's lighting: lifts the dark meadow, warms the grey beach sand. */
const LAYER_TINT = [
  new THREE.Vector3(1.45, 1.5, 1.2),   // grass
  new THREE.Vector3(1.3, 1.3, 1.15),   // forest
  new THREE.Vector3(1.15, 1.08, 1.0),  // dirt
  new THREE.Vector3(1.05, 1.05, 1.05), // rock
  new THREE.Vector3(1.1, 1.08, 1.04),  // gravel
  new THREE.Vector3(1.22, 1.08, 0.84), // sand
  new THREE.Vector3(1.05, 1.07, 1.12), // snow
  new THREE.Vector3(1.25, 1.15, 0.95), // dry
];

const FRAG_COMMON = `
uniform sampler2DArray tGritDiff;
uniform sampler2DArray tGritNor;
uniform float uGritTile[8];
uniform vec3 uGritTint[8];
varying vec4 vSplatA;
varying vec4 vSplatB;
varying vec3 vGritPos;
varying vec3 vGritNrm;

// Two-scale, rotated sampling hides texture repetition; far away the
// coarse scale dominates so distant hills do not show a tiling grid.
void gritSample(int layer, float w, float farMix, inout vec3 albedo, inout vec3 tn) {
  if (w < 0.003) return;
  float tile = uGritTile[layer];
  vec2 uvA = vGritPos.xz / tile;
  vec2 uvB = mat2(0.8, -0.6, 0.6, 0.8) * vGritPos.xz / (tile * 3.7) + 0.37;
  vec3 dA = texture(tGritDiff, vec3(uvA, float(layer))).rgb;
  vec3 dB = texture(tGritDiff, vec3(uvB, float(layer))).rgb;
  vec3 nA = texture(tGritNor, vec3(uvA, float(layer))).rgb * 2.0 - 1.0;
  float m = mix(0.35, 0.85, farMix);
  albedo += mix(dA, dB, m) * uGritTint[layer] * w;
  nA.y = -nA.y; // array layers are stored top-down
  tn += nA * w * (1.0 - farMix * 0.6);
}

// Rock is projected on all three axes so cliffs do not stretch.
void gritRock(int layer, float w, inout vec3 albedo, inout vec3 tn, vec3 N) {
  if (w < 0.003) return;
  float tile = uGritTile[layer];
  vec3 bw = pow(abs(N), vec3(4.0));
  bw /= (bw.x + bw.y + bw.z);
  vec3 cx = texture(tGritDiff, vec3(vGritPos.zy / tile, float(layer))).rgb;
  vec3 cy = texture(tGritDiff, vec3(vGritPos.xz / tile, float(layer))).rgb;
  vec3 cz = texture(tGritDiff, vec3(vGritPos.xy / tile, float(layer))).rgb;
  albedo += (cx * bw.x + cy * bw.y + cz * bw.z) * uGritTint[layer] * w;
  vec3 ny = texture(tGritNor, vec3(vGritPos.xz / tile, float(layer))).rgb * 2.0 - 1.0;
  ny.y = -ny.y;
  tn += ny * w * bw.y;
}
`;

const FRAG_MAP = `
  vec3 gritAlbedo = vec3(0.0);
  vec3 gritTN = vec3(0.0);
  vec3 gritN = normalize(vGritNrm);
  float gritDist = length(vGritPos - cameraPosition);
  float gritFar = smoothstep(25.0, 140.0, gritDist);
  gritSample(0, vSplatA.x, gritFar, gritAlbedo, gritTN);
  gritSample(1, vSplatA.y, gritFar, gritAlbedo, gritTN);
  gritSample(2, vSplatA.z, gritFar, gritAlbedo, gritTN);
  gritRock(3, vSplatA.w, gritAlbedo, gritTN, gritN);
  gritSample(4, vSplatB.x, gritFar, gritAlbedo, gritTN);
  gritSample(5, vSplatB.y, gritFar, gritAlbedo, gritTN);
  gritSample(6, vSplatB.z, gritFar, gritAlbedo, gritTN);
  gritSample(7, vSplatB.w, gritFar, gritAlbedo, gritTN);
  // Large-scale tonal variation so a meadow is not one flat colour.
  float gritMacro = sin(vGritPos.x * 0.011 + sin(vGritPos.z * 0.007) * 2.0)
                  * sin(vGritPos.z * 0.013 + sin(vGritPos.x * 0.005) * 2.0);
  gritAlbedo *= 0.92 + 0.08 * gritMacro;
  // Broad sun-dried and cool green patches carry beyond the card ring.
  float meadow = vSplatA.x + vSplatA.y;
  gritAlbedo *= mix(vec3(1.0), mix(vec3(0.88,1.18,1.12), vec3(1.17,1.05,0.88),
    smoothstep(-0.65,0.65,gritMacro)), meadow);
  diffuseColor.rgb *= gritAlbedo;
`;

const FRAG_NORMAL = `
  {
    vec3 T = normalize(vec3(1.0, 0.0, 0.0) - gritN * gritN.x);
    vec3 B = cross(T, gritN);
    vec3 tnn = gritTN;
    tnn.z = max(tnn.z, 0.0);
    vec3 nw = normalize(T * tnn.x * 0.9 + B * tnn.y * 0.9 + gritN * max(tnn.z, 0.35));
    normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
  }
`;

/**
 * Terrain material: MeshStandardMaterial (lighting, shadows, fog) with the
 * splat sampling injected via onBeforeCompile.
 */
export function makeTerrainMaterial(assets: Assets): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.93,
    metalness: 0,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tGritDiff = { value: assets.terrain.diffuse };
    shader.uniforms.tGritNor = { value: assets.terrain.normal };
    shader.uniforms.uGritTile = { value: LAYER_TILE };
    shader.uniforms.uGritTint = { value: LAYER_TINT };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 splatA;\nattribute vec4 splatB;\n' +
        'varying vec4 vSplatA;\nvarying vec4 vSplatB;\nvarying vec3 vGritPos;\nvarying vec3 vGritNrm;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vSplatA = splatA;\n  vSplatB = splatB;\n' +
        '  vGritPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n' +
        '  vGritNrm = normalize(mat3(modelMatrix) * objectNormal);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_COMMON)
      .replace('#include <map_fragment>', FRAG_MAP)
      .replace('#include <normal_fragment_maps>', FRAG_NORMAL);
  };
  return mat;
}
