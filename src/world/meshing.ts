import * as THREE from 'three';
import { CHUNK, SEG, WATER_LEVEL, terrainHeight, terrainNormal, terrainSlopeCoarse, biomeAt, forestNoise, shoreSandAt, Biome } from './terrain';
import { hash2 } from './noise';
import { Assets, TerrainTex } from './assets';

/**
 * Builds one chunk's terrain mesh: a (SEG+1)^2 vertex heightfield grid
 * with per-vertex texture blending. Each vertex carries two atlas UVs
 * (primary biome texture + secondary override) and a blend weight; the
 * material mixes the two samples in the fragment shader.
 */

const BIOME_TEX: Record<Biome, TerrainTex> = {
  grass: 'grass',
  forest: 'forest_floor',
  desert: 'sand',
  snow: 'snow',
  rock: 'rock_terrain',
};

const TILE = 24; // meters per texture repeat (wider = less visible tiling)
const INSET = 0.004; // UV inset into the atlas cell (bleed guard; keep tiny
// or the per-tile shrinkage reads as grid lines)

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function buildTerrainGeometry(
  cx: number, cz: number, seed: number, assets: Assets,
): THREE.BufferGeometry {
  const n = SEG + 1;
  const x0 = cx * CHUNK;
  const z0 = cz * CHUNK;
  const step = CHUNK / SEG;

  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const uvB = new Float32Array(n * n * 2);
  const blend = new Float32Array(n * n);

  const nrm = { x: 0, y: 1, z: 0 };
  let vi = 0;

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const wx = x0 + ix * step;
      const wz = z0 + iz * step;
      const h = terrainHeight(wx, wz, seed);
      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = h;
      positions[vi * 3 + 2] = wz;

      terrainNormal(wx, wz, seed, nrm);
      normals[vi * 3] = nrm.x;
      normals[vi * 3 + 1] = nrm.y;
      normals[vi * 3 + 2] = nrm.z;

      // ---- texture selection ----
      const biome = biomeAt(wx, wz, seed);
      const base: TerrainTex = BIOME_TEX[biome];

      // Rock override from the COARSE slope: fine ripples must not
      // mottle the hillside with grey. The mesh normal (nrm) still uses
      // the fine slope for correct lighting.
      const coarseSlope = terrainSlopeCoarse(wx, wz, seed);
      const rockBlend = smoothstep(0.8, 1.05, coarseSlope);
      const sandBlend = Math.max(
        smoothstep(WATER_LEVEL + 1.5, WATER_LEVEL - 0.5, h),
        shoreSandAt(wx, wz, seed),
      );
      const snowBlend = smoothstep(34, 38, h);
      const dirtNoise = hash2(Math.floor(wx), Math.floor(wz), seed ^ 0xd177);
      const dirtBlend = dirtNoise > 0.72 ? 0.5 : 0;

      // Soft grass<->forest blend so the biome boundary is a gradient,
      // not a hard line (the hard line read as a "bowl" around trees).
      let forestSec: TerrainTex | null = null;
      let forestW = 0;
      if (biome === 'grass' || biome === 'forest') {
        const fw = smoothstep(0.5, 0.62, forestNoise(wx, wz, seed));
        if (biome === 'grass') { forestSec = 'forest_floor'; forestW = fw; }
        else { forestSec = 'grass'; forestW = 1 - fw; }
      }

      // Pick the strongest override as the secondary texture.
      let sec: TerrainTex | null = null;
      let w = 0;
      if (forestSec && forestW >= w) { w = forestW; sec = forestSec; }
      if (rockBlend >= w) { w = rockBlend; sec = 'rock'; }
      if (sandBlend >= w) { w = sandBlend; sec = 'sand'; }
      if (snowBlend >= w) { w = snowBlend; sec = 'snow'; }
      if (dirtBlend >= w && w < 0.5) { w = dirtBlend; sec = 'dirt'; }

      const c1 = assets.cell(base);
      const c2 = assets.cell(sec ?? base);
      const fx = ((wx / TILE) % 1 + 1) % 1;
      const fz = ((wz / TILE) % 1 + 1) % 1;
      uv[vi * 2] = c1.u + INSET + fx * (c1.w - 2 * INSET);
      uv[vi * 2 + 1] = c1.v + INSET + fz * (c1.h - 2 * INSET);
      uvB[vi * 2] = c2.u + INSET + fx * (c2.w - 2 * INSET);
      uvB[vi * 2 + 1] = c2.v + INSET + fz * (c2.h - 2 * INSET);
      blend[vi] = w;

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
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('uvB', new THREE.BufferAttribute(uvB, 2));
  geo.setAttribute('blendA', new THREE.BufferAttribute(blend, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Terrain material: MeshStandardMaterial with a two-sample atlas mix
 * injected via onBeforeCompile.
 */
export function makeTerrainMaterial(assets: Assets): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: assets.atlas,
    normalMap: assets.normalAtlas,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 0.95,
    metalness: 0,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec2 uvB;\nattribute float blendA;\nvarying vec2 vUvB;\nvarying float vBlendA;\nvarying vec3 vGritWorld;',
      )
      .replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\n  vUvB = uvB;\n  vBlendA = blendA;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vGritWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec2 vUvB;\nvarying float vBlendA;\nvarying vec3 vGritWorld;',
      )
      .replace(
        '#include <map_fragment>',
        // Mix the second atlas sample into the first.
        // (three r18x samples the map via vMapUv, not vUv.)
        'vec4 gritTexel = texture2D(map, vMapUv);\n' +
        'gritTexel.rgb = mix(gritTexel.rgb, texture2D(map, vUvB).rgb, vBlendA);\n' +
        'diffuseColor *= gritTexel;\n' +
        'float gritMacro = sin(vGritWorld.x * 0.013) * sin(vGritWorld.z * 0.011);\n' +
        'float gritGrain = fract(sin(dot(floor(vGritWorld.xz * 0.9), vec2(12.9898, 78.233))) * 43758.5453);\n' +
        'diffuseColor.rgb *= 0.9 + 0.1 * gritMacro + 0.08 * (gritGrain - 0.5);',
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n  roughnessFactor *= 0.9 + 0.2 * gritGrain;',
      );
  };
  return mat;
}
