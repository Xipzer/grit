import * as THREE from 'three';

/**
 * Viewmodel-only material polish. Held meshes own cloned materials, so this
 * never touches world instances. Wear is object-space noise plus a view-edge
 * term: it adds history to handles and edge highlights to metal without
 * changing geometry, UVs, collision or any gameplay value.
 */
type Style = 'wood' | 'metal';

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

export function upgradeHeldMaterial<T extends THREE.Material>(m: T): T {
  const std = m as unknown as THREE.MeshStandardMaterial;
  if (!std.color || std.map) return m;
  const name = m.name || '';
  const { r, g, b } = std.color;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const warm = r > g * 1.12 && g > b * 1.02;
  const style: Style | null = WOOD.test(name) || warm ? 'wood'
    : METAL.test(name) || (max - min < 0.05 && max < 0.4) ? 'metal' : null;
  if (!style) return m;
  let out: THREE.MeshStandardMaterial = std;
  if (style === 'wood') {
    std.roughness = Math.min(std.roughness, 0.76);
    std.envMap = viewmodelEnv(); std.envMapIntensity = 0.25;
  } else {
    // Metal without an environment map goes black. Keep most of the diffuse
    // response and put the premium highlight in a clearcoat instead.
    const phys = new THREE.MeshPhysicalMaterial({
      name: std.name, color: std.color.clone(), roughness: 0.36, metalness: 0.22,
      clearcoat: 0.55, clearcoatRoughness: 0.18,
      transparent: std.transparent, opacity: std.opacity, side: std.side,
      depthWrite: std.depthWrite, vertexColors: std.vertexColors,
      envMap: viewmodelEnv(), envMapIntensity: 1.0,
    });
    out = phys;
  }
  out.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGritPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGritPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vGritPos;
float gritHash(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float gritNoise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gritHash(i), gritHash(i + vec3(1,0,0)), f.x), mix(gritHash(i + vec3(0,1,0)), gritHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(gritHash(i + vec3(0,0,1)), gritHash(i + vec3(1,0,1)), f.x), mix(gritHash(i + vec3(0,1,1)), gritHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
${style === 'metal'
  ? `float gritEdge = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.0);
float gritPit = smoothstep(0.52, 0.85, gritNoise(vGritPos * 130.0));
diffuseColor.rgb *= 1.0 - gritPit * 0.42;
diffuseColor.rgb += vec3(0.05, 0.047, 0.04) * gritEdge * 0.8;`
  : `float gritGrain = sin((vGritPos.x + vGritPos.y * 0.37) * 190.0 + gritNoise(vGritPos * 26.0) * 9.0) * 0.5 + 0.5;
float gritPolish = smoothstep(0.32, 0.02, length(vGritPos));
diffuseColor.rgb *= 0.82 + gritGrain * 0.28;
diffuseColor.rgb *= 1.0 - gritPolish * 0.3;`}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
${style === 'metal'
  ? 'roughnessFactor = mix(roughnessFactor, 0.55, gritPit * 0.7); roughnessFactor = mix(roughnessFactor, 0.2, gritEdge * 0.6);'
  : 'roughnessFactor = mix(roughnessFactor, 0.38, gritPolish * 0.7);'}`);
  };
  out.customProgramCacheKey = () => 'grit-viewmodel-' + style;
  out.needsUpdate = true;
  return out as unknown as T;
}
