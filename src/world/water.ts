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
// Depth absorption / shore foam prototype (all default off).
uniform sampler2D uFloorTex;
uniform vec2 uFloorOrigin;
uniform float uFloorSize;
uniform float uWaterY;
uniform float uAbsorb;
uniform float uFoam;
uniform float uReflect;
uniform sampler2D tReflection;
uniform mat4 uReflMatrix;
// Fine near-field ring around the camera, for the shoreline foam band.
uniform sampler2D uNearTex;
uniform vec2 uNearOrigin;
uniform float uNearSize;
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
  vec3 col = mix(uDeep, uShallow, 0.5);
  // Directional sky reflection: the reflected ray tips toward the zenith
  // colour instead of a flat horizon tint.
  vec3 Rv = reflect(-V, N);
  vec3 skyRefl = mix(uSky, uSky * 1.3 + vec3(0.02, 0.04, 0.06), smoothstep(0.0, 0.7, Rv.y));
  vec3 refl = skyRefl;
  float dist = length(vWorld.xz - uCamPos.xz);
  // The planar mirror is a quarter-res render: crisp close up, a flat white
  // sheet at range. Decay its distortion and its weight with distance so
  // the analytic sky takes over instead of smearing blotches to the horizon.
  float near = 1.0 - smoothstep(40.0, 210.0, dist);
  if (uReflect > 0.5 && near > 0.001) {
    vec4 rc = uReflMatrix * vec4(vWorld, 1.0);
    vec2 ruv = rc.xy / rc.w * 0.5 + 0.5 + N.xz * 0.055 * near;
    vec2 suv = clamp(ruv, vec2(0.002), vec2(0.998));
    float edge = smoothstep(0.0, 0.08, ruv.x) * smoothstep(1.0, 0.92, ruv.x)
               * smoothstep(0.0, 0.08, ruv.y) * smoothstep(1.0, 0.92, ruv.y);
    refl = mix(skyRefl, texture2D(tReflection, suv).rgb, edge * near);
  }
  // Schlick Fresnel: almost nothing face-on, strong at grazing angles.
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  col = mix(col, refl, clamp(fres, 0.0, 0.92));

  // Depth absorption: sea-floor height from the coarse field, path length
  // along the view ray through the water column (Beer-Lambert).
  float floorH = texture2D(uFloorTex, (vWorld.xz - uFloorOrigin) / uFloorSize).r * 64.0;
  // Near field: a small high-resolution ring refines the shoreline so foam
  // can hug the actual coast; outside it the coarse field stays in charge.
  vec2 nearUv = (vWorld.xz - uNearOrigin) / uNearSize;
  float inNear = step(0.0, nearUv.x) * step(nearUv.x, 1.0) * step(0.0, nearUv.y) * step(nearUv.y, 1.0);
  float nearH = texture2D(uNearTex, nearUv).r * 64.0;
  floorH = mix(floorH, nearH, inNear);
  float depth = max(0.0, uWaterY - floorH);
  float path = depth / max(abs(V.y), 0.08);
  float trans = exp(-path * 0.05);
  vec3 body = mix(uShallow * 0.55, uDeep, 1.0 - trans);
  col = mix(col, body, uAbsorb * 0.85);

  // Shore foam: a thin breaking band where the refined column is shallow,
  // broken by swell, plus a sparse outer wash.
  float shore = 1.0 - smoothstep(0.0, 0.55, depth);
  float wash = (1.0 - smoothstep(0.2, 1.4, depth)) * 0.35;
  float n = sin(vWorld.x * 0.9 + uTime * 0.8) * sin(vWorld.z * 1.1 - uTime * 0.6)
          + sin((vWorld.x + vWorld.z) * 0.37 - uTime * 1.1) * 0.6;
  float breakMask = smoothstep(0.15, 0.8, n * 0.5 + 0.5);
  col = mix(col, vec3(0.92, 0.96, 0.98), (shore * breakMask + wash * 0.4) * uFoam * 0.75);

  // Sun glint.
  vec3 R = reflect(-uSunDir, N);
  float spec = pow(max(dot(R, V), 0.0), 420.0);
  col += vec3(1.0, 0.9, 0.7) * spec * uDay * 1.1;

  // Sparse foam sparkle from the swell crests.
  float crest = sin(vWorld.x * 0.9 + uTime * 1.3) * sin(vWorld.z * 0.8 - uTime);
  float foam = smoothstep(0.82, 0.99, crest) * 0.05;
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
  uFloorTex: { value: THREE.Texture };
  uFloorOrigin: { value: THREE.Vector2 };
  uFloorSize: { value: number };
  uWaterY: { value: number };
  uAbsorb: { value: number };
  uFoam: { value: number };
  uReflect: { value: number };
  tReflection: { value: THREE.Texture | null };
  uReflMatrix: { value: THREE.Matrix4 };
  uNearTex: { value: THREE.Texture };
  uNearOrigin: { value: THREE.Vector2 };
  uNearSize: { value: number };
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
    uFloorTex: { value: new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat) },
    uFloorOrigin: { value: new THREE.Vector2() },
    uFloorSize: { value: 1 },
    uWaterY: { value: 0 },
    uAbsorb: { value: 1 },
    uFoam: { value: 1 },
    uReflect: { value: 0 },
    tReflection: { value: null },
    uReflMatrix: { value: new THREE.Matrix4() },
    uNearTex: { value: new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat) },
    uNearOrigin: { value: new THREE.Vector2() },
    uNearSize: { value: 1 },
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
