import * as THREE from 'three';

/**
 * Viewmodel-only material polish. Held meshes own cloned materials, so this
 * never touches world instances. Grain, cavity/contact AO, wear and edge
 * highlights are object-space noise plus a view-edge term: they add history
 * to handles and stone and edge highlights to metal without changing
 * geometry, UVs, collision or any gameplay value. A per-item seed shifts the
 * noise and jitters colour/roughness, so two hatchets do not share a grain.
 */
type Style = 'wood' | 'metal' | 'stone';

let cachedEnv: THREE.CubeTexture | null = null;

/** Tiny studio-sky cube for viewmodel reflections (no world effect). */
export function viewmodelEnv(): THREE.CubeTexture {
  if (cachedEnv) return cachedEnv;
  const face = (top: string, bottom: string, sun = 0) => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, top); grad.addColorStop(1, bottom);
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    if (sun) {
      const glow = g.createRadialGradient(sun, 14, 1, sun, 14, 30);
      glow.addColorStop(0, 'rgba(255,240,215,0.95)');
      glow.addColorStop(1, 'rgba(255,240,215,0)');
      g.fillStyle = glow; g.fillRect(0, 0, 64, 64);
    }
    return c;
  };
  const sky = '#d8e2e6', ground = '#3a4033';
  cachedEnv = new THREE.CubeTexture([
    face(sky, ground, 48), face(sky, ground, 16),
    face('#eef2f0', '#eef2f0'), face(ground, ground),
    face(sky, ground, 36), face(sky, ground, 28),
  ]);
  cachedEnv.colorSpace = THREE.SRGBColorSpace;
  cachedEnv.needsUpdate = true;
  return cachedEnv;
}

const WOOD = /wood|handle|grip|stock/i;
const METAL = /metal|steel|iron|grey|gray|silver|chrome|blade/i;

/** Stable 0..1 seed for an item id: every tool gets its own grain phase,
 *  colour jitter and wear pattern. */
export function heldSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 997) / 997;
}

function styleOf(std: THREE.MeshStandardMaterial): Style | null {
  const name = std.name || '';
  const { r, g, b } = std.color;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const warm = r > g * 1.12 && g > b * 1.02;
  if (WOOD.test(name) || warm) return 'wood';
  if (METAL.test(name) || (max - min < 0.05 && max >= 0.4)) return 'metal';
  // Neutral mid-dark greys (procedural stone, dark rock heads) read as stone
  // rather than black metal.
  if (max - min < 0.08 && max >= 0.1) return 'stone';
  return null;
}

export function upgradeHeldMaterial<T extends THREE.Material>(m: T, seed = 0.5): T {
  if (!(m instanceof THREE.MeshStandardMaterial)) return m;
  const std = m;
  const style = styleOf(std);
  if (!style) return m;

  // Per-tool variation: a small hue/value/roughness shift on top of the
  // seeded noise. Never touches the base geometry or gameplay values.
  const j = seed - 0.5;
  std.color.offsetHSL(j * 0.02, j * 0.06, j * 0.05);
  std.roughness = THREE.MathUtils.clamp(std.roughness + j * 0.12, 0.15, 1);

  let out: THREE.MeshStandardMaterial = std;
  if (style === 'metal') {
    // Metal without an environment map goes black. Keep most of the diffuse
    // response and put the premium highlight in a clearcoat instead.
    out = new THREE.MeshPhysicalMaterial({
      name: std.name, color: std.color, roughness: 0.34, metalness: 0.24,
      clearcoat: 0.5, clearcoatRoughness: 0.22,
      map: std.map, transparent: std.transparent, opacity: std.opacity,
      side: std.side, depthWrite: std.depthWrite, vertexColors: std.vertexColors,
      envMap: viewmodelEnv(), envMapIntensity: 1.0,
    });
  } else {
    std.envMap = viewmodelEnv();
    std.envMapIntensity = 0.35;
  }
  out.onBeforeCompile = (shader) => {
    shader.uniforms.uGritSeed = { value: seed };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGritPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGritPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uGritSeed;
varying vec3 vGritPos;
float gritHash(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float gritNoise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gritHash(i), gritHash(i + vec3(1,0,0)), f.x), mix(gritHash(i + vec3(0,1,0)), gritHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(gritHash(i + vec3(0,0,1)), gritHash(i + vec3(1,0,1)), f.x), mix(gritHash(i + vec3(0,1,1)), gritHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 gritP = vGritPos + vec3(uGritSeed * 37.0, uGritSeed * 11.0, uGritSeed * 23.0);
float gritEdge = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.0);
float gritFacing = clamp(vNormal.y * 0.5 + 0.5, 0.0, 1.0);
${style === 'metal'
  ? `float gritPit = smoothstep(0.52, 0.85, gritNoise(gritP * 130.0));
float gritAO = mix(0.7, 1.0, gritFacing) * (0.82 + 0.18 * gritNoise(gritP * 18.0));
diffuseColor.rgb *= (1.0 - gritPit * 0.42) * gritAO;
diffuseColor.rgb += vec3(0.05, 0.047, 0.04) * gritEdge * 0.9;`
  : style === 'wood'
    ? `float gritGrain = sin(gritP.x * 140.0 + gritP.y * 52.0 + gritNoise(gritP * 24.0) * 7.0) * 0.5 + 0.5;
float gritFine = gritNoise(gritP * vec3(260.0, 260.0, 34.0));
float gritAO = mix(0.66, 1.0, gritFacing) * (0.85 + 0.15 * gritFine);
diffuseColor.rgb *= (0.78 + 0.26 * gritGrain) * gritAO;
diffuseColor.rgb += vec3(0.05, 0.036, 0.02) * gritEdge * 0.7;`
    : `float gritSpeck = gritNoise(gritP * 95.0);
float gritPit = smoothstep(0.6, 0.92, gritNoise(gritP * 48.0 + 4.0));
float gritCavity = smoothstep(0.5, 0.0, gritNoise(gritP * 27.0 + 9.0));
float gritAO = mix(0.68, 1.0, gritFacing) * (1.0 - gritCavity * 0.2);
diffuseColor.rgb *= (0.8 + 0.32 * gritSpeck) * (1.0 - gritPit * 0.3) * gritAO;
diffuseColor.rgb += vec3(0.06, 0.058, 0.05) * gritEdge;`}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
${style === 'metal'
  ? 'roughnessFactor = mix(roughnessFactor, 0.55, gritPit * 0.7); roughnessFactor = mix(roughnessFactor, 0.18, gritEdge * 0.6);'
  : style === 'wood'
    ? 'roughnessFactor = mix(roughnessFactor, 0.5, gritEdge * 0.5);'
    : 'roughnessFactor = mix(roughnessFactor, 0.92, gritPit * 0.6); roughnessFactor = mix(roughnessFactor, 0.6, gritEdge * 0.5);'}`);
  };
  out.customProgramCacheKey = () => 'grit-viewmodel-v2-' + style;
  out.needsUpdate = true;
  return out as unknown as T;
}
