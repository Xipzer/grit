import * as THREE from 'three';
import { World, Placed } from '../world/World';
import { Assets } from '../world/assets';
import { WATER_LEVEL, CHUNK } from '../world/terrain';
import { Player } from './Player';
import { Input } from './Input';
import { Character } from './Character';
import { Interact } from './Interact';
import { Inventory } from './Inventory';
import { Survival } from './Survival';
import { workbenchLevelAt, furnaceAt, Recipe } from './recipes';
import { item } from './items';
import { Hud } from '../ui/Hud';
import { Menus } from '../ui/Menus';

const RENDER_DIST = 4; // chunks (64 m each)
const DAY_LENGTH = 600; // seconds per full day/night cycle
const GEN_PER_FRAME = 2;
const SAVE_KEY = 'grit-save-v1';

const DAY_SKY = new THREE.Color(0.53, 0.78, 0.92);
const NIGHT_SKY = new THREE.Color(0.03, 0.05, 0.12);

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface SaveData {
  seed: number;
  inventory: { slots: (string | null)[]; counts: number[]; selected: number };
  stats: { health: number; hunger: number; thirst: number; temp: number; stamina: number };
  time: number;
  placed: Placed[];
  objHp: Record<string, number>;
  extra: { x: number; y: number; z: number; scale: number; rot: number }[];
}

/**
 * GRIT — survival game.
 * Owns the renderer/scene, streams chunks around the player, runs the
 * day/night cycle, survival stats, crafting and saving.
 */
export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private sun: THREE.DirectionalLight;
  private ambient: THREE.AmbientLight;
  private water: THREE.Mesh;
  private torchLight: THREE.PointLight;

  readonly world: World;
  readonly player: Player;
  readonly input: Input;
  readonly inventory = new Inventory();
  readonly survival = new Survival();
  readonly character: Character;
  readonly interact: Interact;
  readonly hud: Hud;
  readonly menus: Menus;

  private seed: number;
  private spawnPoint: { x: number; y: number; z: number };
  private time: number;
  private timeOfDay: number;
  private saveTimer = 0;
  private eye = new THREE.Vector3();
  private overlay: HTMLElement;

  constructor(
    canvas: HTMLCanvasElement,
    seed: number,
    startT: number,
    gender: 'm' | 'f',
    assets: Assets,
  ) {
    this.seed = seed;
    this.time = DAY_LENGTH * startT;
    this.timeOfDay = startT;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    const skyColor = new THREE.Color();
    this.scene.background = skyColor;
    // Fog fully closes at the render boundary so chunk edges never show.
    this.scene.fog = new THREE.Fog(0x87c7eb, 100, RENDER_DIST * CHUNK - 8);

    this.ambient = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(this.ambient);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.5);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    const waterGeo = new THREE.PlaneGeometry(600, 600);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x2a6db5,
      transparent: true,
      opacity: 0.55,
      roughness: 0.3,
    });
    this.water = new THREE.Mesh(waterGeo, waterMat);
    this.water.position.y = WATER_LEVEL + 0.35;
    this.scene.add(this.water);

    this.world = new World(seed, assets, this.scene);
    this.player = new Player(this.world);
    this.player.eyeHeight = gender === 'f' ? 1.55 : 1.62;
    this.spawnPoint = this.world.findSpawn();
    this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);

    this.overlay = document.getElementById('overlay')!;
    this.input = new Input(canvas);
    this.hud = new Hud();
    this.menus = new Menus(this.inventory, {
      craftLevel: () => workbenchLevelAt(this.world.placedList(), this.player.pos.x, this.player.pos.z),
      nearFurnace: () => furnaceAt(this.world.placedList(), this.player.pos.x, this.player.pos.z),
      onCraft: (r) => this.craft(r),
    });

    this.character = new Character(gender);
    this.camera.add(this.character.group);
    this.torchLight = new THREE.PointLight(0xff9030, 0, 18, 1.6);
    this.torchLight.position.set(0.3, -0.1, -0.5);
    this.camera.add(this.torchLight);

    this.interact = new Interact(
      this.world, this.player, this.input,
      this.inventory, this.survival,
      (t) => this.hud.toast(t),
    );
    this.scene.add(this.interact.ghost);

    this.input.onLockChange = (locked) => {
      if (locked) this.overlay.classList.add('hidden');
      else if (!this.menus.open) this.overlay.classList.remove('hidden');
    };

    this.inventory.onChange = () => {
      this.hud.renderHotbar(this.inventory);
      this.character.setHeld(this.inventory.selectedId());
      this.updateTorch();
      if (this.menus.open) this.menus.refresh();
    };

    this.load();
    if (this.inventory.count('rock') === 0) this.inventory.add('rock', 1);
    this.hud.renderHotbar(this.inventory);
    this.character.setHeld(this.inventory.selectedId());

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyQ') {
        this.menus.toggle('craft');
        this.syncPointer();
        return;
      }
      if (e.code === 'Tab') {
        this.menus.toggle('inv');
        this.syncPointer();
        return;
      }
      if (this.menus.open) {
        if (e.code === 'Escape') {
          this.menus.close();
          this.overlay.classList.remove('hidden');
        }
        return;
      }
      if (!this.input.locked) return;
      if (e.code === 'KeyF') this.player.flying = !this.player.flying;
      if (e.code === 'KeyE') this.interact.eat();
      if (e.code === 'KeyR') this.interact.drink();
      const m = /^Digit([1-8])$/.exec(e.code);
      if (m) {
        this.inventory.setSelected(parseInt(m[1], 10) - 1);
        this.hud.renderHotbar(this.inventory);
        this.character.setHeld(this.inventory.selectedId());
        this.updateTorch();
      }
    });

    // Menu backdrops close the menu.
    for (const el of [document.getElementById('menu-craft'), document.getElementById('menu-inv')]) {
      el?.addEventListener('click', (e) => {
        if (e.target === el) {
          this.menus.close();
          this.overlay.classList.remove('hidden');
        }
      });
    }

    window.addEventListener('beforeunload', () => this.save());

    this.start();
  }

  private syncPointer(): void {
    if (this.menus.open && document.pointerLockElement) document.exitPointerLock();
  }

  private updateTorch(): void {
    const on = this.inventory.selectedId() === 'torch';
    this.torchLight.intensity = on ? 8 : 0;
  }

  private craft(r: Recipe): void {
    const placed = this.world.placedList();
    const x = this.player.pos.x;
    const z = this.player.pos.z;
    if (workbenchLevelAt(placed, x, z) < r.level) {
      this.hud.toast(`Needs Workbench ${r.level}`);
      return;
    }
    if (r.smelt && !furnaceAt(placed, x, z)) {
      this.hud.toast('Stand next to a furnace');
      return;
    }
    if (!this.inventory.pay(r.cost)) {
      this.hud.toast('Not enough materials');
      return;
    }
    this.inventory.add(r.id, 1);
    this.hud.toast(`Crafted ${item(r.id).name}`);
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

    const playing = this.input.locked && !this.menus.open;
    if (playing) {
      const sprinting =
        (this.input.keys.has('ShiftLeft') || this.input.keys.has('ShiftRight')) &&
        !this.player.inWater && !this.player.flying;
      this.player.update(dt, this.input, this.survival.stats.stamina);
      this.interact.update(dt);
      if (this.input.consumePlace()) this.interact.place();
      const moving = Math.hypot(this.player.vel.x, this.player.vel.z) > 1;
      this.character.update(dt, moving, this.interact.harvesting);

      this.survival.update(dt, {
        inWater: this.player.inWater,
        nearFire: this.world.nearLitFire(this.player.pos.x, this.player.pos.z),
        sprinting,
        moving,
        timeOfDay: this.timeOfDay,
      });

      if (this.survival.dead) {
        this.survival.respawn();
        this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
        this.hud.toast('You died. Respawning at spawn.');
      }
    }

    this.world.updatePlaced(dt);

    // Void safety.
    if (this.player.pos.y < -12) {
      this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
    }

    // Camera follows the eye.
    this.player.eyePosition(this.eye);
    this.camera.position.copy(this.eye);
    this.camera.rotation.set(this.player.pitch, this.player.yaw, 0);

    // Water plane follows the player so its edges are never visible.
    this.water.position.x = Math.round(this.player.pos.x);
    this.water.position.z = Math.round(this.player.pos.z);

    this.updateChunks();
    this.hud.update(
      dt,
      this.player.pos,
      this.timeOfDay,
      this.seed,
      this.survival.stats,
      this.interact.target,
      this.interact.harvestProgress,
    );

    this.saveTimer += dt;
    if (this.saveTimer > 5) {
      this.saveTimer = 0;
      this.save();
    }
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

    (this.scene.background as THREE.Color).copy(NIGHT_SKY).lerp(DAY_SKY, day);
    (this.scene.fog as THREE.Fog).color.copy(this.scene.background as THREE.Color);
  }

  /** Stream chunks around the player; unload far ones. */
  private updateChunks(): void {
    const pcx = Math.floor(this.player.pos.x / CHUNK);
    const pcz = Math.floor(this.player.pos.z / CHUNK);
    const R = RENDER_DIST;

    const genQueue: { cx: number; cz: number; d: number }[] = [];
    for (let dx = -R; dx <= R; dx++) {
      for (let dz = -R; dz <= R; dz++) {
        const d = dx * dx + dz * dz;
        if (d > R * R) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (!this.world.getChunk(cx, cz)) genQueue.push({ cx, cz, d });
      }
    }
    genQueue.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(GEN_PER_FRAME, genQueue.length); i++) {
      this.world.ensureChunk(genQueue[i].cx, genQueue[i].cz, this.scene);
    }

    const maxD = (R + 1) * (R + 1);
    for (const c of [...this.world.entries()]) {
      const dx = c.cx - pcx;
      const dz = c.cz - pcz;
      if (dx * dx + dz * dz > maxD) this.world.removeChunk(c.cx, c.cz, this.scene);
    }
  }

  // ------------------------------------------------------------ save

  private save(): void {
    const data: SaveData = {
      seed: this.seed,
      inventory: this.inventory.serialize(),
      stats: this.survival.serialize(),
      time: this.time,
      placed: this.world.savePlaced(),
      objHp: this.world.objHp,
      extra: this.world.saveExtra(),
    };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch {
      // storage full/unavailable: play on without saving
    }
  }

  private load(): void {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(SAVE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const data = JSON.parse(raw) as SaveData;
      if (data.seed !== this.seed) return; // different world
      this.world.objHp = data.objHp ?? {};
      this.world.loadPlaced(data.placed ?? []);
      this.world.loadExtra(data.extra ?? []);
      this.inventory.load(data.inventory);
      this.survival.load(data.stats);
      if (typeof data.time === 'number') this.time = data.time;
    } catch {
      // corrupted save: start fresh
    }
  }
}
