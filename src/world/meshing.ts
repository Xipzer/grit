import { generationVersion } from './generation.ts';
import * as THREE from 'three';
import {
  CHUNK, SEG as ISLAND_SEG, WATER_LEVEL, terrainHeight, terrainNormal, terrainSlopeCoarse,
  biomeAt, forestNoise, shoreSandAt, BIOME_ORDER,
} from './terrain';
import { fbm2 } from './noise';
import { Assets, TERRAIN_LAYERS, TerrainLayer } from './assets';
import { atmosphereUniforms } from './atmosphere';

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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('splatA', new THREE.BufferAttribute(w0, 4));
  geo.setAttribute('splatB', new THREE.BufferAttribute(w1, 4));
  geo.setAttribute('biome', new THREE.BufferAttribute(biomes, 1));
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
uniform float uCloudShadow;
uniform vec2 uCloudDrift;
uniform vec3 uHazeHorizon;
uniform vec3 uHazeZenith;
varying vec4 vSplatA;
varying vec4 vSplatB;
varying vec3 vGritPos;
varying vec3 vGritNrm;
varying float vBiome;

float gritHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gritNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gritHash(i), gritHash(i + vec2(1.0, 0.0)), f.x),
             mix(gritHash(i + vec2(0.0, 1.0)), gritHash(i + vec2(1.0, 1.0)), f.x), f.y);
}

// Shared per-fragment sampling warp, so the photo layers never repeat on
// one readable grid.
vec2 gritWarp;
// World-space rock normal detail, blended from three projections and folded
// into the tangent frame by the normal chunk.
vec3 gritRockN;
// Slope-aware detail plane: horizontal ground keeps xz, steep faces switch
// to the vertical plane that faces the viewer, so nothing stretches.
vec2 gritProj;

// Two-scale, rotated sampling hides texture repetition; far away the
// coarse scale dominates so distant hills do not show a tiling grid.
void gritSample(int layer, float w, float farMix, inout vec3 albedo, inout vec3 tn) {
  if (w < 0.003) return;
  float tile = uGritTile[layer];
  vec2 uvA = (gritProj + gritWarp) / tile;
  vec2 uvB = mat2(0.8, -0.6, 0.6, 0.8) * (vGritPos.xz - gritWarp * 0.6) / (tile * 3.7) + 0.37;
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
  vec2 rp = vGritPos.xz + gritWarp;
  vec3 bw = pow(abs(N), vec3(4.0));
  bw /= (bw.x + bw.y + bw.z);
  vec3 cx = texture(tGritDiff, vec3(rp.y, vGritPos.y, float(layer))).rgb;
  vec3 cy = texture(tGritDiff, vec3(rp.x, rp.y, float(layer))).rgb;
  vec3 cz = texture(tGritDiff, vec3(rp.x, vGritPos.y, float(layer))).rgb;
  albedo += (cx * bw.x + cy * bw.y + cz * bw.z) * uGritTint[layer] * w;
  // The normal map is blended in the same three projections: on a vertical
  // cliff the horizontal projection has no weight, so a single sample there
  // was a flat smear. Each projection maps (u, v, out) to world axes.
  vec3 nx = texture(tGritNor, vec3(rp.y, vGritPos.y, float(layer))).rgb * 2.0 - 1.0;
  vec3 ny = texture(tGritNor, vec3(rp / tile, float(layer))).rgb * 2.0 - 1.0;
  vec3 nz = texture(tGritNor, vec3(rp.x, vGritPos.y, float(layer))).rgb * 2.0 - 1.0;
  nx.y = -nx.y; ny.y = -ny.y; nz.y = -nz.y;
  gritRockN += (nx.zyx * bw.x + ny.xzy * bw.y + nz.xyz * bw.z) * w;
}
`;

const FRAG_MAP = `
  // Broad field tone, shared by the sampling warp and the tint below.
  float gritField = gritNoise(vGritPos.xz * 0.0035) * 0.52
                  + gritNoise(vGritPos.xz * 0.011 + 3.0) * 0.31
                  + gritNoise(vGritPos.xz * 0.035 + 9.0) * 0.17;
  // Break the tile grid before sampling: a broad noise drift plus a cheap
  // sine ripple warp the world position, so no repeat period lines up
  // across a beach or a flat pad at walking distance.
  gritWarp = vec2(gritNoise(vGritPos.xz * 0.016),
                  gritNoise(vGritPos.xz * 0.019 + 5.1)) * 9.0
           + vec2(sin(vGritPos.x * 0.29 + vGritPos.z * 0.13),
                  cos(vGritPos.z * 0.27 - vGritPos.x * 0.11)) * 0.6;
  vec3 gritAlbedo = vec3(0.0);
  vec3 gritTN = vec3(0.0);
  gritRockN = vec3(0.0);
  vec3 gritN = normalize(vGritNrm);
  float gritDist = length(vGritPos - cameraPosition);
  // Steep faces sample on the plane that faces the viewer; the blend keeps
  // the transition continuous across the shoulder of a slope.
  float gritSteepN = 1.0 - smoothstep(0.25, 0.75, gritN.y);
  gritProj = mix(vGritPos.xz, abs(gritN.x) > abs(gritN.z) ? vGritPos.zy : vGritPos.xy, gritSteepN);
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
  // Extra macro variation: a slow colour drift keeps repeats from reading
  // as the same patch even where the pattern itself is identical.
  gritAlbedo *= mix(vec3(0.94, 0.97, 0.93), vec3(1.05, 1.02, 1.01), gritField);
  // Broad sun-dried and cool green patches carry beyond the card ring.
  float meadow = vSplatA.x + vSplatA.y;
  gritAlbedo *= mix(vec3(1.0), mix(vec3(0.88,1.18,1.12), vec3(1.17,1.05,0.88),
    smoothstep(-0.65,0.65,gritMacro)), meadow);
  // Near ground: grain, buried stones and leaf litter resolve only close up.
  float gritNear = 1.0 - smoothstep(3.0, 26.0, gritDist);
  float gritGrain = gritNoise(vGritPos.xz * 5.3) * 0.62 + gritNoise(vGritPos.xz * 13.1 + 7.0) * 0.38;
  float gritStone = smoothstep(0.66, 0.80, gritGrain) * (vSplatA.z + vSplatB.x + vSplatA.w * 0.6);
  float gritLitter = smoothstep(0.58, 0.76, gritNoise(vGritPos.xz * 2.4 + 11.0)) * (vSplatA.y + vSplatA.x * 0.35);
  gritAlbedo = mix(gritAlbedo, gritAlbedo * 1.5 + vec3(0.05, 0.045, 0.035), gritStone * gritNear);
  gritAlbedo = mix(gritAlbedo, vec3(0.20, 0.145, 0.07), gritLitter * gritNear * 0.6);
  // Damp sand and rock darken toward the waterline.
  float gritWet = 1.0 - smoothstep(0.1, 1.25, vGritPos.y - 12.0);
  gritAlbedo *= 1.0 - 0.24 * gritWet;
  // Cliffs: warped horizontal strata, a crack network and a per-biome tint,
  // all faded in with steepness so flatter ground keeps its own family.
  float gritSteep = smoothstep(0.3, 0.75, 1.0 - gritN.y);
  if (gritSteep > 0.01) {
    float warp = gritNoise(vGritPos.xz * 0.05) * 5.0 + gritNoise(vGritPos.xz * 0.17 + 4.0) * 1.6;
    float course = vGritPos.y * 1.35 + warp;
    float band = fract(course);
    // Each bed is a solid slab with a soft seam at its top and bottom.
    float bedding = smoothstep(0.0, 0.1, band) * smoothstep(1.0, 0.88, band);
    float grain = 0.5 + 0.5 * sin(course * 6.0 + gritNoise(vGritPos.xz * 0.3) * 4.0);
    float crack = abs(gritNoise(vGritPos.xz * 0.6 + vGritPos.y * 0.4) - 0.5) * 2.0;
    float crevice = 1.0 - smoothstep(0.04, 0.2, crack);
    vec3 strataTint = mix(vec3(0.78, 0.74, 0.68), vec3(1.12, 1.07, 0.99), grain);
    int bi = int(vBiome + 0.5);
    vec3 rockTint = vec3(1.0);
    if (bi == 2) rockTint = vec3(1.14, 1.02, 0.84);      // desert: warm sandstone
    else if (bi == 3) rockTint = vec3(0.90, 0.98, 1.14); // snow: cold granite
    else if (bi == 5) rockTint = vec3(0.88, 1.05, 0.84); // jungle: mossy
    else if (bi == 1) rockTint = vec3(0.92, 0.99, 0.90); // forest
    else if (bi == 0) rockTint = vec3(1.03, 1.00, 0.93); // meadow
    gritAlbedo *= mix(vec3(1.0), strataTint * rockTint, gritSteep);
    gritAlbedo *= mix(1.0, 0.66 + 0.34 * bedding, gritSteep * 0.7);
    gritAlbedo *= 1.0 - crevice * gritSteep * 0.45;
  }
  // Broad field tone breaks the flat olive before fog takes over, with a
  // warm dry / cool green shift rather than one flat hue.
  gritAlbedo *= 0.82 + 0.36 * gritField;
  gritAlbedo *= mix(vec3(1.0), mix(vec3(0.85, 1.10, 0.95), vec3(1.12, 0.95, 0.80),
    smoothstep(0.35, 0.70, gritField)), meadow * 0.5);
  // Moss settles in shaded forest pockets.
  float gritMoss = smoothstep(0.55, 0.80, gritNoise(vGritPos.xz * 0.21 + 5.0)) * vSplatA.y;
  gritAlbedo = mix(gritAlbedo, gritAlbedo * vec3(0.72, 1.05, 0.66), gritMoss * 0.45);
  // Roots of dense cover sit in shade.
  gritAlbedo *= 1.0 - 0.10 * vSplatA.x * (1.0 - smoothstep(4.0, 20.0, gritDist));
  // Per-biome ground family: each biome gets its own tint, mottling and
  // normal character on top of the shared photographic layers.
  int gritBiome = int(vBiome + 0.5);
  float bioA = gritNoise(vGritPos.xz * 0.55 + float(gritBiome) * 7.3);
  float bioB = gritNoise(vGritPos.xz * 2.1 - float(gritBiome) * 3.1);
  float bioC = gritNoise(vGritPos.xz * 7.7 + 11.0);
  if (gritBiome == 0) {
    // Meadow: sunlit, with dry tips and a fine soft blade texture.
    gritAlbedo *= mix(vec3(1.03, 1.02, 0.90), vec3(1.10, 1.06, 0.95), bioA);
    gritTN.xy += (vec2(bioB, bioC) - 0.5) * 0.18;
  } else if (gritBiome == 1) {
    // Forest: leaf-litter shade and moss pockets, chunky relief.
    gritAlbedo *= mix(vec3(0.78, 0.88, 0.72), vec3(0.95, 1.00, 0.82), bioA);
    gritAlbedo = mix(gritAlbedo, gritAlbedo * vec3(0.72, 0.86, 0.55), smoothstep(0.55, 0.80, bioB) * 0.4);
    gritTN.xy += (vec2(bioC, bioB) - 0.5) * 0.42;
  } else if (gritBiome == 2) {
    // Desert: warm sand with wind ripples along the prevailing diagonal.
    float warp = gritNoise(vGritPos.xz * 0.18) * 5.0;
    float ripple = sin((vGritPos.x + vGritPos.z * 0.35) * 1.4 + warp);
    gritAlbedo *= mix(vec3(1.08, 0.98, 0.82), vec3(1.20, 1.08, 0.88), bioA);
    gritTN.xy += vec2(ripple * 0.18, ripple * 0.07);
  } else if (gritBiome == 3) {
    // Snow: cool, bright, with a fine crystalline sparkle.
    gritAlbedo *= mix(vec3(0.90, 0.96, 1.10), vec3(1.02, 1.04, 1.10), bioA);
    gritTN.xy += (vec2(bioC, bioB) - 0.5) * 0.1;
  } else if (gritBiome == 4) {
    // Rock: horizontal courses over the crack network.
    float bed = sin(vGritPos.y * 1.6 + gritNoise(vGritPos.xz * 0.4) * 4.0);
    gritAlbedo *= 0.90 + 0.16 * bioA + 0.06 * bed;
    gritTN.xy += vec2(bed * 0.12, bioC * 0.22);
  } else {
    // Jungle: wet, saturated broadleaf mould with dappled shade.
    gritAlbedo *= mix(vec3(0.72, 0.92, 0.64), vec3(0.86, 1.02, 0.72), bioA);
    gritAlbedo = mix(gritAlbedo, gritAlbedo * vec3(0.62, 0.84, 0.48), smoothstep(0.5, 0.8, bioB) * 0.45);
    gritTN.xy += (vec2(bioB, bioC) - 0.5) * 0.5;
  }
  // Soft cloud shadows drift across the ground: two octaves of the same
  // value noise, scrolled by the wind. Strength comes from the sky's cloud
  // cover times daylight, so a clear noon is unshaded and night is quiet.
  float cloudA = gritNoise(vGritPos.xz * 0.010 + uCloudDrift);
  float cloudB = gritNoise(vGritPos.xz * 0.030 - uCloudDrift * 1.6 + 7.0);
  float cloudShade = smoothstep(0.35, 0.72, cloudA * 0.65 + cloudB * 0.35);
  gritAlbedo *= 1.0 - cloudShade * uCloudShadow;
  diffuseColor.rgb *= gritAlbedo;
`;

const FRAG_NORMAL = `
  {
    // Robust tangent frame: the x-projected tangent collapses on a cliff
    // that faces east or west, so fall back to z there.
    vec3 ref = abs(gritN.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 T = normalize(ref - gritN * dot(ref, gritN));
    vec3 B = cross(T, gritN);
    vec3 tnn = gritTN;
    tnn.xy += vec2(dot(gritRockN, T), dot(gritRockN, B));
    tnn.z = max(tnn.z, 0.0);
    // Detail follows the same slope-aware plane as the splat sampling.
    vec2 dp = gritProj;
    bool zy = abs(gritN.x) > abs(gritN.z);
    vec3 dU = mix(vec3(1.0, 0.0, 0.0), zy ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0), gritSteepN);
    vec3 dV = mix(vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0), gritSteepN);
    vec3 nw = normalize(T * tnn.x * 0.9 + B * tnn.y * 0.9 + gritN * max(tnn.z, 0.35));
    float gritMidN = 1.0 - smoothstep(10.0, 70.0, gritDist);
    if (gritMidN > 0.01) {
      float me = 0.35;
      float m0 = gritNoise(dp * 0.6);
      vec2 mg = vec2(gritNoise((dp + vec2(me, 0.0)) * 0.6),
                    gritNoise((dp + vec2(0.0, me)) * 0.6)) - m0;
      nw = normalize(nw + (dU * -mg.x + dV * -mg.y) * 1.2 * gritMidN);
    }
    float gritNearN = 1.0 - smoothstep(2.0, 18.0, gritDist);
    if (gritNearN > 0.01) {
      float e = 0.09;
      float n0 = gritNoise(dp * 8.0);
      vec2 grad = vec2(gritNoise((dp + vec2(e, 0.0)) * 8.0),
                      gritNoise((dp + vec2(0.0, e)) * 8.0)) - n0;
      nw = normalize(nw + (dU * -grad.x + dV * -grad.y) * 1.4 * gritNearN);
    }
    // Distance flattens the relief toward the vertical: a far island keeps
    // its outline but loses the hard card-like shading contrast.
    float gritFarN = smoothstep(110.0, 230.0, gritDist);
    if (gritFarN > 0.01) nw = normalize(mix(nw, vec3(0.0, 1.0, 0.0), gritFarN * 0.7));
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
    shader.uniforms.uCloudShadow = atmosphereUniforms.uCloudShadow;
    shader.uniforms.uCloudDrift = atmosphereUniforms.uCloudDrift;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 splatA;\nattribute vec4 splatB;\nattribute float biome;\n' +
        'varying vec4 vSplatA;\nvarying vec4 vSplatB;\nvarying vec3 vGritPos;\nvarying vec3 vGritNrm;\nvarying float vBiome;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vSplatA = splatA;\n  vSplatB = splatB;\n  vBiome = biome;\n' +
        '  vGritPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n' +
        '  vGritNrm = normalize(mat3(modelMatrix) * objectNormal);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_COMMON)
      .replace('#include <map_fragment>', FRAG_MAP)
      .replace('#include <normal_fragment_maps>', FRAG_NORMAL)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  float gritWetR = 1.0 - smoothstep(0.1, 1.25, vGritPos.y - ${WATER_LEVEL.toFixed(1)});
  roughnessFactor = mix(roughnessFactor, 0.42, gritWetR * 0.7);`)
      // Same fog curve as the stock chunk, but the colour it fades into is
      // the sky gradient at this fragment's direction, not one flat horizon
      // tint: that is what makes far islands read as atmosphere, not cards.
      .replace('#include <fog_fragment>', `
#ifdef USE_FOG
  float gritFogF = smoothstep(fogNear, fogFar, vFogDepth);
  vec3 gritViewDir = normalize(vGritPos - cameraPosition);
  vec3 gritSky = mix(uHazeHorizon, uHazeZenith, pow(clamp(gritViewDir.y, 0.0, 1.0), 0.36));
  // Far surfaces also lose their colour contrast (aerial perspective): the
  // silhouette stays, the card-like internal shading does not.
  float gritLum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(gritLum) * vec3(0.97, 1.0, 1.05),
                        smoothstep(80.0, 220.0, vFogDepth) * 0.45);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, gritSky, gritFogF);
#endif`);
  };
  return mat;
}
