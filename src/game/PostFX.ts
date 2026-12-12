import * as THREE from 'three';

/**
 * Forward-render post stack: HDR MSAA scene target, depth-based SSAO,
 * multi-scale bloom, ACES tone mapping and a subtle grade.
 *
 * Visual only: nothing here is saved or read by gameplay, so sandbox and
 * survival share it and a save round-trip is unchanged. Every effect is
 * individually switchable (`Game.post.set`), and when the context cannot
 * render to float targets the stack reports unavailable and the game keeps
 * its direct forward path.
 */
export type PostEffect = 'hdr' | 'msaa' | 'aces' | 'bloom' | 'grade' | 'ao' | 'shafts';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const QUAD = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return g;
})();

class Pass {
  readonly material: THREE.ShaderMaterial;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, opts: THREE.ShaderMaterialParameters = {}) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader, uniforms,
      depthTest: false, depthWrite: false, ...opts,
    });
    const mesh = new THREE.Mesh(QUAD, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }
}

const AO_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform vec2 uTexel;

vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  float d = texture2D(tDepth, vUv).x;
  if (d >= 0.99999) { gl_FragColor = vec4(1.0, 1e4, 0.0, 1.0); return; }
  vec3 P = viewPos(vUv);
  vec3 N = normalize(cross(dFdx(P), dFdy(P)));
  if (N.z < 0.0) N = -N;
  vec3 T = normalize(cross(N, abs(N.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
  vec3 B = cross(N, T);
  float R = 0.9;
  float a0 = ign(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float ang = a0 + fi * 2.3999632;
    float rad = sqrt((fi + 0.5) / 12.0);
    vec3 dir = normalize(T * cos(ang) + B * sin(ang) + N * (0.25 + 1.5 * rad));
    vec3 Q = P + dir * R * (0.25 + 0.75 * rad);
    vec4 cp = uProj * vec4(Q, 1.0);
    vec2 suv = cp.xy / cp.w * 0.5 + 0.5;
    if (any(lessThan(suv, vec2(0.0))) || any(greaterThan(suv, vec2(1.0)))) continue;
    vec3 S = viewPos(suv);
    float dz = S.z - Q.z;
    if (dz > 0.02) occ += smoothstep(0.0, R, dz) * (1.0 - smoothstep(R * 0.7, R, abs(S.z - P.z)));
  }
  float ao = clamp(1.0 - occ / 12.0 * 1.8, 0.0, 1.0);
  ao = max(ao, 0.4);
  gl_FragColor = vec4(ao, -P.z, 0.0, 1.0);
}
`;

const AO_BLUR = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tAO;
uniform vec2 uTexel;
void main() {
  vec4 c = texture2D(tAO, vUv);
  float sum = 0.0, w = 0.0;
  for (int y = -2; y <= 1; y++) for (int x = -2; x <= 1; x++) {
    vec4 s = texture2D(tAO, vUv + (vec2(float(x), float(y)) + 0.5) * uTexel);
    float k = exp(-abs(s.g - c.g) / (c.g * 0.02 + 0.2));
    sum += s.r * k; w += k;
  }
  // A thin leaf against open sky can have every tap blended with the sky's
  // 1e4 depth, so every weight underflows to 0. Without this guard 0/0 is
  // NaN, which the composite turns into black squares along canopy edges.
  gl_FragColor = vec4(w > 1e-6 ? sum / w : c.r, c.g, 0.0, 1.0);
}
`;

const BRIGHT = /* glsl */ `
varying vec2 vUv;
vec3 sane(vec3 c) {
  // NaN fails every comparison; clamp also caps half-float infinities.
  bool bad = !(c.r >= 0.0) || !(c.g >= 0.0) || !(c.b >= 0.0);
  return bad ? vec3(0.0) : clamp(c, 0.0, 32.0);
}

uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
void main() {
  vec3 c = (texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel).rgb
          + texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel).rgb
          + texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel).rgb
          + texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel).rgb) * 0.25;
  // The sky can exceed half-float range at the horizon; keep bloom finite.
  c = sane(c);
  float br = max(c.r, max(c.g, c.b));
  gl_FragColor = vec4(c * max(br - uThreshold, 0.0) / max(br, 1e-4), 1.0);
}
`;

const DOWN = /* glsl */ `
varying vec2 vUv;
vec3 sane(vec3 c) {
  // NaN fails every comparison; clamp also caps half-float infinities.
  bool bad = !(c.r >= 0.0) || !(c.g >= 0.0) || !(c.b >= 0.0);
  return bad ? vec3(0.0) : clamp(c, 0.0, 32.0);
}

uniform sampler2D tSrc;
uniform vec2 uTexel;
vec3 s(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
void main() {
  vec3 c = s(vec2(0.0)) * 4.0
         + (s(vec2(1.0, 0.0)) + s(vec2(-1.0, 0.0)) + s(vec2(0.0, 1.0)) + s(vec2(0.0, -1.0))) * 2.0
         + s(vec2(1.0, 1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, -1.0));
  gl_FragColor = vec4(sane(c / 16.0), 1.0);
}
`;

const SHAFT = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform vec2 uSunPos;
uniform vec3 uSunColor;
uniform float uShaft;
uniform float uAspect;

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  if (uShaft <= 0.001) { gl_FragColor = vec4(0.0); return; }
  // March from this pixel toward the sun accumulating open sky, with
  // transmittance falling through terrain: silhouettes cut dark gaps in the
  // beams, which is what makes it read as shafts rather than a haze.
  vec2 delta = (uSunPos - vUv) / 20.0;
  vec2 uv = vUv + delta * ign(gl_FragCoord.xy);
  float illum = 0.0, decay = 1.0;
  for (int i = 0; i < 20; i++) {
    uv += delta;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
    float sky = step(0.99999, texture2D(tDepth, uv).x);
    illum += sky * decay;
    decay *= mix(0.985, 0.68, 1.0 - sky);
  }
  illum /= 20.0;
  // Fade away from the sun so the whole screen does not glow.
  vec2 d = (vUv - uSunPos) * vec2(uAspect, 1.0);
  float fall = 1.0 - smoothstep(0.0, 0.95, length(d));
  gl_FragColor = vec4(uSunColor * illum * fall * uShaft * 0.55, 1.0);
}
`;

const COMPOSITE = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tColor;
uniform sampler2D tAO;
uniform sampler2D tBloom0;
uniform sampler2D tBloom1;
uniform sampler2D tBloom2;
uniform sampler2D tBloom3;
uniform sampler2D tShafts;
uniform bool uAO;
uniform bool uBloom;
uniform bool uAces;
uniform bool uGrade;
uniform bool uShafts;
uniform float uBloomStrength;
uniform float uExposure;
vec3 sane(vec3 c) {
  // NaN fails every comparison; clamp also caps half-float infinities.
  bool bad = !(c.r >= 0.0) || !(c.g >= 0.0) || !(c.b >= 0.0);
  return bad ? vec3(0.0) : clamp(c, 0.0, 32.0);
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

void main() {
  vec3 c = texture2D(tColor, vUv).rgb;
  if (uAO) c *= mix(1.0, texture2D(tAO, vUv).r, 0.35);
  if (uBloom) {
    vec3 b = texture2D(tBloom0, vUv).rgb * 1.0
           + texture2D(tBloom1, vUv).rgb * 0.7
           + texture2D(tBloom2, vUv).rgb * 0.45
           + texture2D(tBloom3, vUv).rgb * 0.3;
    c += b * uBloomStrength;
  }
  // In-scattered sun light from the dawn/dusk shaft pass, added in HDR
  // before exposure so it tone maps with the rest of the frame.
  if (uShafts) c += texture2D(tShafts, vUv).rgb;
  c = sane(c);
  c *= uExposure;
  c = uAces ? aces(c) : clamp(c, 0.0, 1.0);
  c = toSRGB(c);
  if (uGrade) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.04);
    c *= mix(vec3(0.97, 0.99, 1.04), vec3(1.03, 1.01, 0.97), smoothstep(0.22, 0.8, l));
    c = clamp((c - 0.5) * 1.03 + 0.5, 0.0, 1.0);
  }
  gl_FragColor = vec4(c, 1.0);
}
`;

export class PostFX {
  available: boolean;
  /** Master switch for direct-path comparison; effects keep their state. */
  enabled = true;
  readonly effects: Record<PostEffect, boolean> = {
    hdr: true, msaa: true, aces: true, bloom: true, grade: true, ao: true, shafts: true,
  };

  /** World-space sun direction, colour and 0..1 strength for the shaft
   *  pass. Game refreshes them from the sky/weather state every frame. */
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  readonly sunColor = new THREE.Color(1, 1, 1);
  shaftStrength = 0;

  private renderer: THREE.WebGLRenderer;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private target: THREE.WebGLRenderTarget | null = null;
  private ao: THREE.WebGLRenderTarget | null = null;
  private aoBlur: THREE.WebGLRenderTarget | null = null;
  private shafts: THREE.WebGLRenderTarget | null = null;
  private bloom: THREE.WebGLRenderTarget[] = [];
  private readonly aoPass: Pass;
  private readonly aoBlurPass: Pass;
  private readonly shaftPass: Pass;
  private readonly brightPass: Pass;
  private readonly downPass: Pass;
  private readonly composite: Pass;
  private sunUv = new THREE.Vector2(0.5, 0.5);
  private sunScratch = new THREE.Vector3();
  private sunView = new THREE.Vector3();

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    const gl = renderer.getContext();
    const floatTargets = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.available = floatTargets && renderer.capabilities.isWebGL2;
    this.aoPass = new Pass(AO_FRAG, {
      tDepth: { value: null }, uProj: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() }, uTexel: { value: new THREE.Vector2() },
    });
    this.aoBlurPass = new Pass(AO_BLUR, { tAO: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.shaftPass = new Pass(SHAFT, {
      tDepth: { value: null },
      uSunPos: { value: new THREE.Vector2(0.5, 0.5) }, uSunColor: { value: new THREE.Color(1, 1, 1) },
      uShaft: { value: 0 }, uAspect: { value: 1 },
    });
    this.brightPass = new Pass(BRIGHT, {
      tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1.1 },
    });
    this.downPass = new Pass(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.composite = new Pass(COMPOSITE, {
      tColor: { value: null }, tAO: { value: null },
      tBloom0: { value: null }, tBloom1: { value: null }, tBloom2: { value: null }, tBloom3: { value: null },
      tShafts: { value: null },
      uAO: { value: true }, uBloom: { value: true }, uAces: { value: true }, uGrade: { value: true },
      uShafts: { value: true },
      uBloomStrength: { value: 0.35 }, uExposure: { value: 1.08 },
    });
  }

  setEnabled(on: boolean): this { this.enabled = on; return this; }

  /** The scene target the world renders into (null when the stack is off),
   *  so a shader warm-up can compile for the same output colour space. */
  get sceneTarget(): THREE.WebGLRenderTarget | null {
    return this.available && this.enabled ? this.target : null;
  }

  set(effect: PostEffect, on: boolean): this {
    this.effects[effect] = on;
    if (effect === 'hdr' || effect === 'msaa') this.allocate();
    return this;
  }

  setAll(on: boolean): this {
    for (const k of Object.keys(this.effects) as PostEffect[]) this.effects[k] = on;
    this.allocate();
    return this;
  }

  setSize(width: number, height: number, pixelRatio = 1): void {
    this.width = Math.max(1, Math.floor(width * pixelRatio));
    this.height = Math.max(1, Math.floor(height * pixelRatio));
    this.pixelRatio = pixelRatio;
    this.allocate();
  }

  private allocate(): void {
    for (const t of [this.target, this.ao, this.aoBlur, this.shafts, ...this.bloom]) t?.dispose();
    this.bloom = [];
    const w = this.width, h = this.height;
    const depth = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    depth.minFilter = depth.magFilter = THREE.NearestFilter;
    const samples = this.effects.msaa ? Math.min(4, this.renderer.capabilities.maxSamples || 0) : 0;
    this.target = new THREE.WebGLRenderTarget(w, h, {
      type: this.effects.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples, depthTexture: depth, depthBuffer: true,
    });
    this.target.texture.minFilter = THREE.LinearFilter;
    // AO and shafts shade low-frequency terms that the blur and the 0.35
    // composite weight already soften. Their buffers stay at the DPR 1 size,
    // so a 2x display pays the same fill cost as a 1x one: at 1440x810 DPR 2
    // that is 1440x810 instead of 2880x1620 for each of the three targets.
    const aux = 1 / Math.max(1, this.pixelRatio);
    const aw = Math.max(1, Math.floor(w / 2 * aux)), ah = Math.max(1, Math.floor(h / 2 * aux));
    this.ao = new THREE.WebGLRenderTarget(aw, ah, { type: THREE.HalfFloatType, depthBuffer: false });
    this.aoBlur = new THREE.WebGLRenderTarget(aw, ah, { type: THREE.HalfFloatType, depthBuffer: false });
    this.shafts = new THREE.WebGLRenderTarget(aw, ah, { type: THREE.HalfFloatType, depthBuffer: false });
    for (let i = 0, bw = w, bh = h; i < 4; i++) {
      bw = Math.max(1, Math.floor(bw / 2)); bh = Math.max(1, Math.floor(bh / 2));
      this.bloom.push(new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, depthBuffer: false }));
    }
  }

  /** Draw the world through the stack. False means the caller must render
   *  directly (unsupported context or the player turned the stack off). */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): boolean {
    if (!this.available || !this.target || !this.enabled) return false;
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, camera);

    // Sun shafts: project the sun once (camera matrices are current after
    // the scene render), then scatter bright sky pixels toward it. Fades as
    // the sun leaves the frame and drops entirely behind the camera.
    if (this.effects.shafts && this.shafts) {
      const sunWorld = this.sunScratch.copy(camera.position).addScaledVector(this.sunDir, 800).project(camera);
      this.sunUv.set(sunWorld.x * 0.5 + 0.5, sunWorld.y * 0.5 + 0.5);
      const off = Math.max(0, Math.abs(this.sunUv.x - 0.5) - 0.5) + Math.max(0, Math.abs(this.sunUv.y - 0.5) - 0.5);
      // NDC z is not a facing test: the sun point can sit beyond the far
      // plane while still in front. Compare with the camera's forward axis.
      const inFront = camera.getWorldDirection(this.sunView).dot(this.sunDir) > 0;
      const facing = inFront ? Math.max(0, 1 - off * 1.5) : 0;
      const u = this.shaftPass.material.uniforms;
      u.tDepth.value = this.target.depthTexture;
      (u.uSunPos.value as THREE.Vector2).set(
        THREE.MathUtils.clamp(this.sunUv.x, 0.02, 0.98),
        THREE.MathUtils.clamp(this.sunUv.y, 0.02, 0.98),
      );
      (u.uSunColor.value as THREE.Color).copy(this.sunColor);
      u.uShaft.value = this.shaftStrength * facing;
      u.uAspect.value = this.width / this.height;
      this.shaftPass.render(r, this.shafts);
    }

    if (this.effects.ao) {
      const u = this.aoPass.material.uniforms;
      u.tDepth.value = this.target.depthTexture;
      u.uProj.value.copy(camera.projectionMatrix);
      u.uInvProj.value.copy(camera.projectionMatrixInverse);
      u.uTexel.value.set(1 / this.width, 1 / this.height);
      this.aoPass.render(r, this.ao);
      const b = this.aoBlurPass.material.uniforms;
      b.tAO.value = this.ao!.texture;
      b.uTexel.value.set(1 / this.ao!.width, 1 / this.ao!.height);
      this.aoBlurPass.render(r, this.aoBlur);
    }

    if (this.effects.bloom) {
      let src = this.target.texture, sw = this.width, sh = this.height;
      for (let i = 0; i < this.bloom.length; i++) {
        const pass = i === 0 ? this.brightPass : this.downPass;
        const u = pass.material.uniforms;
        u.tSrc.value = src;
        u.uTexel.value.set(1 / sw, 1 / sh);
        pass.render(r, this.bloom[i]);
        src = this.bloom[i].texture; sw = this.bloom[i].width; sh = this.bloom[i].height;
      }
    }

    const c = this.composite.material.uniforms;
    c.tColor.value = this.target.texture;
    c.tAO.value = this.aoBlur!.texture;
    c.tBloom0.value = this.bloom[0].texture;
    c.tBloom1.value = this.bloom[1].texture;
    c.tBloom2.value = this.bloom[2].texture;
    c.tBloom3.value = this.bloom[3].texture;
    c.tShafts.value = this.shafts!.texture;
    c.uAO.value = this.effects.ao;
    c.uBloom.value = this.effects.bloom;
    c.uAces.value = this.effects.aces;
    c.uGrade.value = this.effects.grade;
    c.uShafts.value = this.effects.shafts;
    this.composite.render(r, null);
    r.setRenderTarget(null);
    return true;
  }
}
