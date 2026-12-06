import * as THREE from 'three';

/**
 * Ocean surface: a subdivided plane with animated swell, fresnel sky
 * reflection, sun glint and a soft foam sparkle. The uniforms are driven
 * by the day/night + weather systems so the sea matches the sky.
 */

const VERT = `
uniform float uTime;
varying vec3 vWorld;
varying vec3 vNormal;

void main() {
  vec3 p = position;
  float w1 = sin(p.x * 0.11 + uTime * 1.1) * 0.22;
  float w2 = sin(p.z * 0.09 - uTime * 0.9) * 0.18;
  float w3 = sin((p.x + p.z) * 0.05 + uTime * 0.6) * 0.26;
  p.y += w1 + w2 + w3;

  float dx = cos(p.x * 0.11 + uTime * 1.1) * 0.11 * 0.22
           + cos((p.x + p.z) * 0.05 + uTime * 0.6) * 0.05 * 0.26;
  float dz = cos(p.z * 0.09 - uTime * 0.9) * 0.09 * 0.18
           + cos((p.x + p.z) * 0.05 + uTime * 0.6) * 0.05 * 0.26;
  vNormal = normalize(vec3(-dx, 1.0, -dz));

  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAG = `
uniform vec3 uSunDir;
uniform vec3 uSky;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uCamPos;
uniform bool uSubmerged;
uniform float uDay;
uniform float uTime;
varying vec3 vWorld;
varying vec3 vNormal;

void main() {
  vec3 V = normalize(uCamPos - vWorld);
  vec3 N = normalize(vNormal);
  if (uSubmerged) {
    // Looking up through a nearby wave admits light; grazing rays converge
    // to the same horizon colour as the fog and the clear background.
    float up = max(dot(-V, N), 0.0);
    gl_FragColor = vec4(uSky * (1.0 + 1.8 * up), 1.0);
    #include <colorspace_fragment>
    return;
  }
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  vec3 col = mix(uDeep, uShallow, 0.35);
  col = mix(col, uSky, clamp(fres * 0.85, 0.0, 0.9));

  // Sun glint.
  vec3 R = reflect(-uSunDir, N);
  float spec = pow(max(dot(R, V), 0.0), 140.0);
  col += vec3(1.0, 0.9, 0.7) * spec * uDay * 2.2;

  // Sparse foam sparkle from the swell crests.
  float crest = sin(vWorld.x * 0.9 + uTime * 1.3) * sin(vWorld.z * 0.8 - uTime);
  float foam = smoothstep(0.72, 0.98, crest) * 0.08;
  col += vec3(0.85, 0.92, 0.96) * foam;

  gl_FragColor = vec4(col, 0.88);
}
`;

/** The rendered sea plane sits this far above WATER_LEVEL (Game, MenuScene). */
export const WATER_SURFACE_OFFSET = 0.35;

/**
 * CPU mirror of the VERT swell: height offset and gradient at plane-local
 * (lx, lz) and shader time t. Floating things (rafts) ride the exact waves
 * the player sees. The plane follows the player, so callers pass
 * world - plane.position.
 */
export function seaSwell(
  lx: number,
  lz: number,
  t: number,
  out: { h: number; dx: number; dz: number },
): { h: number; dx: number; dz: number } {
  const a = lx * 0.11 + t * 1.1;
  const b = lz * 0.09 - t * 0.9;
  const c = (lx + lz) * 0.05 + t * 0.6;
  out.h = Math.sin(a) * 0.22 + Math.sin(b) * 0.18 + Math.sin(c) * 0.26;
  out.dx = Math.cos(a) * 0.11 * 0.22 + Math.cos(c) * 0.05 * 0.26;
  out.dz = Math.cos(b) * 0.09 * 0.18 + Math.cos(c) * 0.05 * 0.26;
  return out;
}

export interface WaterUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSky: { value: THREE.Color };
  uDeep: { value: THREE.Color };
  uShallow: { value: THREE.Color };
  uCamPos: { value: THREE.Vector3 };
  uDay: { value: number };
  uSubmerged: { value: boolean };
}

export interface WaterSurface {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
}

/** A wide animated ocean plane (geometry already lies in the XZ plane). */
export function makeWaterSurface(size = 900, segments = 160): WaterSurface {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);
  const uniforms: WaterUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() },
    uSky: { value: new THREE.Color(0x87c7eb) },
    uDeep: { value: new THREE.Color(0x0a2a44) },
    uShallow: { value: new THREE.Color(0x1d5f8a) },
    uCamPos: { value: new THREE.Vector3() },
    uDay: { value: 1 },
    uSubmerged: { value: false },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as { [uniform: string]: THREE.IUniform },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0;
  mesh.receiveShadow = false;
  mesh.renderOrder = 1;
  return { mesh, uniforms };
}
