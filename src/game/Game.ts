import * as THREE from 'three';
import { Block, PLACEABLE } from './blocks';
import { Input } from './Input';
import { Player } from './Player';
import { Hud } from '../ui/Hud';
import { World } from '../world/World';
import { WATER_LEVEL, WORLD_HEIGHT } from '../world/terrain';
import { buildChunkGeometry } from '../world/meshing';

const RENDER_DIST = 5; // chunks
const DAY_LENGTH = 300; // seconds per full day/night cycle
const GEN_PER_FRAME = 3;
const MESH_PER_FRAME = 2;
const REACH = 6;

const DAY_SKY = new THREE.Color(0.53, 0.78, 0.92);
const NIGHT_SKY = new THREE.Color(0.03, 0.05, 0.12);

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * GRIT — voxel survival sandbox.
 * Owns the renderer/scene, streams chunks around the player, runs the
 * day/night cycle and handles block breaking/placing.
 */
export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private sun: THREE.DirectionalLight;
  private ambient: THREE.AmbientLight;
  private water: THREE.Mesh;
  private terrainMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });

  readonly world: World;
  readonly player: Player;
  readonly input: Input;
  readonly hud: Hud;

  private time: number;
  private timeOfDay: number;
  private eye = new THREE.Vector3();
  private dir = { x: 0, y: 0, z: 0 };
  private skyColor = new THREE.Color();

  constructor(canvas: HTMLCanvasElement, seed: number, startT = 0.2) {
    this.time = DAY_LENGTH * startT;
    this.timeOfDay = startT;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);
    this.camera.rotation.order = 'YXZ';

    this.scene.background = this.skyColor;
    // Fog fully closes at the render boundary so chunk edges never show.
    this.scene.fog = new THREE.Fog(0x87c7eb, 45, RENDER_DIST * 16);

    this.ambient = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(this.ambient);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.5);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    const waterGeo = new THREE.PlaneGeometry(512, 512);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshLambertMaterial({
      color: 0x2a6db5,
      transparent: true,
      opacity: 0.55,
    });
    this.water = new THREE.Mesh(waterGeo, waterMat);
    this.water.position.y = WATER_LEVEL + 0.35;
    this.scene.add(this.water);

    this.world = new World(seed);
    this.player = new Player(this.world);
    const spawn = this.findSpawn();
    this.player.spawn(spawn.x, spawn.y, spawn.z);

    this.input = new Input(canvas, document.getElementById('overlay')!);
    this.hud = new Hud();

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('keydown', (e) => {
      if (!this.input.locked) return;
      if (e.code === 'KeyF') this.player.flying = !this.player.flying;
      const m = /^Digit([1-7])$/.exec(e.code);
      if (m) this.hud.setSelected(parseInt(m[1], 10) - 1);
    });

    this.start();
  }

  private start(): void {
    const clock = new THREE.Clock();
    const frame = (): void => {
      requestAnimationFrame(frame);
      const dt = Math.min(clock.getDelta(), 0.05);
      this.update(dt);
      this.renderer.render(this.scene, this.camera);
    };
    frame();
  }

  private update(dt: number): void {
    this.time += dt;
    this.updateDayNight();

    if (this.input.locked) {
      this.player.update(dt, this.input);
      this.handleInteractions();
    }

    // Void safety.
    if (this.player.pos.y < -12) {
      const s = this.findSpawn();
      this.player.spawn(s.x, s.y, s.z);
    }

    // Camera follows the eye.
    this.player.eyePosition(this.eye);
    this.camera.position.copy(this.eye);
    this.camera.rotation.set(this.player.pitch, this.player.yaw, 0);

    // Water plane follows the player so its edges are never visible.
    this.water.position.x = Math.round(this.player.pos.x);
    this.water.position.z = Math.round(this.player.pos.z);

    this.updateChunks();
    this.hud.update(dt, this.player.pos, this.timeOfDay, this.world.seed);
  }

  private updateDayNight(): void {
    const t = (this.time / DAY_LENGTH) % 1;
    this.timeOfDay = t;
    const angle = t * Math.PI * 2;
    const sunY = Math.sin(angle);
    const dir = new THREE.Vector3(Math.cos(angle), sunY, 0.35).normalize();

    this.sun.position.copy(this.player.pos).addScaledVector(dir, 150);
    this.sun.target.position.copy(this.player.pos);

    const day = smoothstep(-0.12, 0.2, sunY);
    this.sun.intensity = 1.6 * day;
    const warmth = 1 - Math.max(0, Math.min(1, sunY * 3));
    this.sun.color.setRGB(1, 1 - 0.45 * warmth, 1 - 0.75 * warmth);
    this.ambient.intensity = 0.16 + 0.5 * day;

    this.skyColor.copy(NIGHT_SKY).lerp(DAY_SKY, day);
    (this.scene.fog as THREE.Fog).color.copy(this.skyColor);
  }

  /**
   * Stream chunks: generate the nearest missing ones, remesh dirty ones,
   * unload far ones. Queues are rebuilt each frame (cheap: ~121 entries).
   */
  private updateChunks(): void {
    const pcx = Math.floor(this.player.pos.x / 16);
    const pcz = Math.floor(this.player.pos.z / 16);
    const R = RENDER_DIST;

    interface Q { cx: number; cz: number; d: number }
    const genQueue: Q[] = [];
    const meshQueue: Q[] = [];

    for (let dx = -R; dx <= R; dx++) {
      for (let dz = -R; dz <= R; dz++) {
        const d = dx * dx + dz * dz;
        if (d > R * R) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        const c = this.world.getChunk(cx, cz);
        if (!c) genQueue.push({ cx, cz, d });
        else if (c.dirty) meshQueue.push({ cx, cz, d });
      }
    }
    genQueue.sort((a, b) => a.d - b.d);
    meshQueue.sort((a, b) => a.d - b.d);

    for (let i = 0; i < Math.min(GEN_PER_FRAME, genQueue.length); i++) {
      const q = genQueue[i];
      this.world.ensureChunk(q.cx, q.cz);
    }
    for (let i = 0; i < Math.min(MESH_PER_FRAME, meshQueue.length); i++) {
      const q = meshQueue[i];
      this.remesh(q.cx, q.cz);
    }

    // Unload beyond the margin.
    const maxD = (R + 1) * (R + 1);
    for (const c of this.world.entries()) {
      const dx = c.cx - pcx;
      const dz = c.cz - pcz;
      if (dx * dx + dz * dz > maxD) {
        this.disposeMesh(c.mesh);
        this.world.removeChunk(c.cx, c.cz);
      }
    }
  }

  private remesh(cx: number, cz: number): void {
    const c = this.world.getChunk(cx, cz);
    if (!c) return;
    const geo = buildChunkGeometry(this.world, c);
    this.disposeMesh(c.mesh);
    if (geo) {
      c.mesh = new THREE.Mesh(geo, this.terrainMaterial);
      this.scene.add(c.mesh);
    }
    c.dirty = false;
  }

  private disposeMesh(mesh: THREE.Mesh | null): void {
    if (!mesh) return;
    this.scene.remove(mesh);
    mesh.geometry.dispose();
  }

  private handleInteractions(): void {
    if (!this.input.locked) return;
    this.input.viewDirection(this.dir);
    const hit = this.world.raycast(
      this.eye.x, this.eye.y, this.eye.z,
      this.dir.x, this.dir.y, this.dir.z,
      REACH,
    );
    if (!hit) return;

    if (this.input.consumeBreak()) {
      if (hit.y > 0) this.world.setVoxel(hit.x, hit.y, hit.z, Block.Air);
    }
    if (this.input.consumePlace()) {
      const px = hit.x + hit.nx;
      const py = hit.y + hit.ny;
      const pz = hit.z + hit.nz;
      if (py < 0 || py >= WORLD_HEIGHT) return;
      if (this.world.isSolid(px, py, pz)) return;
      if (this.player.overlapsVoxel(px, py, pz)) return;
      this.world.setVoxel(px, py, pz, PLACEABLE[this.hud.getSelected()].id);
    }
  }

  /** Find a spawn point near the world origin, preferring grass. */
  private findSpawn(): { x: number; y: number; z: number } {
    let fallback: { x: number; y: number; z: number } | null = null;
    for (let r = 0; r < 48; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = 8 + dx;
          const z = 8 + dz;
          this.world.ensureChunk(x >> 4, z >> 4);
          const h = this.world.surfaceHeight(x, z);
          if (h <= WATER_LEVEL + 1) continue;
          // Need head space: no tree trunk or overhang above the surface.
          if (this.world.isSolid(x, h + 1, z) || this.world.isSolid(x, h + 2, z)) continue;
          const spot = { x: x + 0.5, y: h + 1.01, z: z + 0.5 };
          if (this.world.getVoxel(x, h, z) === Block.Grass) return spot;
          if (!fallback) fallback = spot;
        }
      }
    }
    return fallback ?? { x: 8.5, y: 40, z: 8.5 };
  }
}
