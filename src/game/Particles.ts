import * as THREE from 'three';

/**
 * Pooled impact/harvest particles: a single THREE.Points with a fixed
 * buffer and a small custom shader (per-particle size + alpha). Gravity and
 * lifetime are integrated on the CPU each frame; dead particles are parked
 * below the world so the draw call costs nothing when idle.
 *
 * `burst(x, y, z, kind)` spawns a short-lived spray of material-colored
 * sprites at a world position — the "something happened here" feedback that
 * Rust/ARK give on every harvest hit.
 */

export type ParticleKind =
  | 'wood' | 'leaf' | 'stone' | 'metal' | 'sulfur'
  | 'cloth' | 'berry' | 'spark' | 'dust' | 'blood' | 'splash';

const MAX = 512;
const PARK_Y = -9999;

interface KindDef {
  colors: number[];
  count: [number, number];
  /** Pixel size at 5 m distance. */
  size: [number, number];
  speed: number; // radial spray speed
  up: number;    // upward bias
  life: [number, number];
  gravity: number;
  fade: number;  // alpha falloff exponent
}

const KINDS: Record<ParticleKind, KindDef> = {
  wood:   { colors: [0x8a5a2b, 0xa06a35, 0x6e4520], count: [10, 14], size: [6, 12],  speed: 1.7, up: 1.9, life: [0.5, 0.9],  gravity: 9,   fade: 0.8 },
  leaf:   { colors: [0x4f9a2e, 0x6ab04a, 0x3d7a22], count: [6, 10],  size: [5, 10],  speed: 1.2, up: 1.1, life: [0.8, 1.4],  gravity: 3.2, fade: 0.6 },
  stone:  { colors: [0x9a9a94, 0x7d7d76, 0xb5b5ad], count: [8, 12],  size: [4, 9],   speed: 2.1, up: 1.6, life: [0.4, 0.7],  gravity: 14,  fade: 0.9 },
  metal:  { colors: [0xb8c4cc, 0x8fa0aa, 0xdde6ec], count: [6, 10],  size: [3, 6],   speed: 2.5, up: 1.8, life: [0.35, 0.6], gravity: 14,  fade: 1.0 },
  sulfur: { colors: [0xd8d44a, 0xc9c232, 0xe8e36a], count: [6, 10],  size: [4, 7],   speed: 1.9, up: 1.5, life: [0.4, 0.7],  gravity: 12,  fade: 0.9 },
  cloth:  { colors: [0xcfc4a8, 0xb8ad90, 0xe0d8c0], count: [5, 8],   size: [5, 10],  speed: 1.0, up: 0.9, life: [0.7, 1.1],  gravity: 3,   fade: 0.6 },
  berry:  { colors: [0xc23b4e, 0x9e2b3c, 0xe05568], count: [5, 8],   size: [4, 7],   speed: 1.4, up: 1.3, life: [0.5, 0.8],  gravity: 10,  fade: 0.8 },
  spark:  { colors: [0xffd98a, 0xffb347, 0xfff0c0], count: [10, 16], size: [2.5, 5], speed: 2.2, up: 2.6, life: [0.3, 0.55], gravity: 5,   fade: 1.2 },
  dust:   { colors: [0xb8b0a4, 0x9a9288, 0xd0c8bc], count: [8, 12],  size: [5, 9],   speed: 1.3, up: 0.8, life: [0.5, 0.9],  gravity: 2.5, fade: 0.7 },
  blood:  { colors: [0x9e1b2e, 0x7a1020, 0xc03048], count: [7, 12],  size: [4, 8],   speed: 2.0, up: 1.4, life: [0.4, 0.7],  gravity: 10,  fade: 0.9 },
  splash: { colors: [0xd8ecf6, 0xa9d2e8, 0xffffff], count: [14, 20], size: [4, 9],   speed: 2.2, up: 2.4, life: [0.45, 0.8], gravity: 12,  fade: 0.8 },
};

export class Particles {
  readonly points: THREE.Points;

  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private alpha: Float32Array;
  private vel: Float32Array;
  private age: Float32Array;
  private life: Float32Array;
  private baseAlpha: Float32Array;
  private gravity: Float32Array;
  private fade: Float32Array;
  private cursor = 0;
  private tmpColor = new THREE.Color();

  constructor() {
    this.pos = new Float32Array(MAX * 3);
    this.col = new Float32Array(MAX * 3);
    this.size = new Float32Array(MAX);
    this.alpha = new Float32Array(MAX);
    this.vel = new Float32Array(MAX * 3);
    this.age = new Float32Array(MAX);
    this.life = new Float32Array(MAX);
    this.baseAlpha = new Float32Array(MAX);
    this.gravity = new Float32Array(MAX);
    this.fade = new Float32Array(MAX);
    for (let i = 0; i < MAX; i++) {
      this.pos[i * 3 + 1] = PARK_Y;
      this.age[i] = 1;
      this.life[i] = 0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    // Never cull the draw: particles live anywhere the player is.
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e5);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(aSize * (5.0 / max(1.0, -mv.z)), 40.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.12, d) * vAlpha;
          if (a < 0.015) discard;
          gl_FragColor = vec4(vColor, a);
        }`,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  /** Spawn a spray of `kind` particles at a world position. */
  burst(x: number, y: number, z: number, kind: ParticleKind): void {
    const def = KINDS[kind];
    const n = def.count[0] + Math.floor(Math.random() * (def.count[1] - def.count[0] + 1));
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX;
      this.pos[i * 3] = x;
      this.pos[i * 3 + 1] = y;
      this.pos[i * 3 + 2] = z;
      // Random direction in an outward + upward cone.
      const a = Math.random() * Math.PI * 2;
      const r = (0.3 + 0.7 * Math.random()) * def.speed;
      const up = (0.4 + 0.9 * Math.random()) * def.up;
      this.vel[i * 3] = Math.cos(a) * r;
      this.vel[i * 3 + 1] = up;
      this.vel[i * 3 + 2] = Math.sin(a) * r;
      this.tmpColor.setHex(def.colors[Math.floor(Math.random() * def.colors.length)]);
      this.col[i * 3] = this.tmpColor.r;
      this.col[i * 3 + 1] = this.tmpColor.g;
      this.col[i * 3 + 2] = this.tmpColor.b;
      this.size[i] = def.size[0] + Math.random() * (def.size[1] - def.size[0]);
      this.life[i] = def.life[0] + Math.random() * (def.life[1] - def.life[0]);
      this.age[i] = 0;
      this.baseAlpha[i] = 0.9;
      this.gravity[i] = def.gravity;
      this.fade[i] = def.fade;
      this.alpha[i] = 0.9;
    }
    const g = this.points.geometry;
    (g.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Integrate live particles; call once per frame. */
  update(dt: number): void {
    let any = false;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      any = true;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.life[i] = 0;
        this.pos[i * 3 + 1] = PARK_Y;
        this.alpha[i] = 0;
        continue;
      }
      this.vel[i * 3 + 1] -= this.gravity[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = 1 - this.age[i] / this.life[i];
      this.alpha[i] = this.baseAlpha[i] * Math.pow(t, this.fade[i]);
    }
    if (!any) return;
    const g = this.points.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }
}
