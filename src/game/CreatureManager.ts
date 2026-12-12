import * as THREE from 'three';
import { radTown } from '../world/radTown';
import { siteGuard } from '../world/diveSite';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { World } from '../world/World';
import { CHUNK } from '../world/terrain';
import { SPECIES, SPECIES_BY_ID, Species, Spawn, spawnForChunk, headKind } from './creatures';
import { Creature, CreatureEnv, CreatureProto } from './Creature';
import {
  AlertLevel, BrainEvent, FIRE_SAFE_R, MODE_LIST, Mode, NOISE_R, Noise,
  alertLevel, callIn, isHostile,
} from './creatureBrain';
import {
  HORSE_FED_DRAIN, HORSE_FED_MAX, HORSE_FEED, HORSE_FEED_HP, HORSE_TAME_FEEDS,
  GALLOP_RESUME, MOUNT_STAMINA_MAX, HorseBreed, breedAt, breedOf, mountSpec,
} from './horses';
import { placedFootprint, type MovePlaced } from './movement';

interface Solid { minX: number; maxX: number; minZ: number; maxZ: number; y0: number; y1: number }

/**
 * Fauna layer manager (roadmap 1.6).
 *
 * Loads every species' creature GLB proto asynchronously (creatures appear as
 * their proto finishes), streams chunk-scoped spawns around the player
 * (same radius as terrain streaming, minus one), and keeps a live set of
 * at most MAX_ACTIVE creatures. Spawns are a pure function of
 * (chunk, seed) — a future server can run the same table.
 *
 * The manager writes `world.creatures` refs every frame so the world
 * raycast can hit them; damage flows back through `damage()`.
 */

const STREAM_R = 3; // chunks around the player (RENDER_DIST - 1)
const MAX_ACTIVE = 48;
const SPAWN_PER_FRAME = 2;
/** Pack mates within this range answer a call (m). */
const PACK_R = 40;
/** Detection indicator range: further creatures never reach the HUD (m). */
const DETECT_R = 60;
/** A creature voices at most this often (s). */
const VOICE_GAP = 0.7;
/** At most this many pack mates answer one call (no endless packs). */
const PACK_ANSWER = 2;

/** A creature's voice cue, for positional audio. */
export type VoiceCue = 'alert' | 'growl' | 'hostile' | 'howl' | 'windup' | 'hurt' | 'deterred' | 'death';

/** One creature the HUD detection indicator shows. */
export interface Detection {
  id: string;
  name: string;
  level: AlertLevel;
  /** 0..1 meter fill. */
  awareness: number;
  /** Relative bearing from the view direction (rad, + = right). */
  bearing: number;
  dist: number;
}

/** A creature's attitude to the player changed (HUD, captions, tests). */
export interface AlertStateEvent {
  id: string;
  species: string;
  name: string;
  level: AlertLevel;
  prev: AlertLevel;
  x: number;
  z: number;
}

const LEVEL_RANK: Record<AlertLevel, number> = { calm: 0, noticing: 1, alert: 2, hostile: 3 };

/**
 * Presentation pass for high-traffic species: a lit, readable silhouette
 * without touching AI or drop tables. Roughness lifts flat detail, a faint
 * emissive keeps the body from going black against dark foliage, and flat
 * shading matches GRIT's faceted low-poly look.
 */
const PRESENTATION: Record<string, { emissive: number; emissiveI: number; roughness: number }> = {
  wolf: { emissive: 0x0a0a14, emissiveI: 0.4, roughness: 0.95 },
  skeleton: { emissive: 0x1a1608, emissiveI: 0.35, roughness: 0.65 },
  cow: { emissive: 0x100804, emissiveI: 0.25, roughness: 0.9 },
};

interface Live {
  c: Creature;
  chunk: string;
}

interface Pending {
  s: Spawn;
  chunk: string;
}

interface Tamed {
  c: Creature;
  /** Species id ('horse', 'goat'). */
  species: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  maxHp: number;
  breed: string;
  /** A saddle was fitted: the horse needs one to ride. */
  saddle: boolean;
  /** Upkeep meter 0..HORSE_FED_MAX: at zero it refuses to be ridden. */
  fed: number;
  /** Gallop meter 0..MOUNT_STAMINA_MAX. */
  stamina: number;
  /** Blown: the meter emptied and must recover to GALLOP_RESUME first. */
  blown: boolean;
}

/** One tamed mount in a save payload (newer fields absent in older saves). */
export interface TamedSave {
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  species?: string;
  maxHp?: number;
  breed?: string;
  saddle?: boolean;
  fed?: number;
  stamina?: number;
}

/** A tamed mount as menus and tests see it. */
export interface TamedView {
  id: string;
  species: string;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  breed: string;
  breedName: string;
  saddle: boolean;
  fed: number;
  stamina: number;
}

export class CreatureManager {
  private scene: THREE.Scene;
  private world: World;
  private seed: number;
  private loader = new GLTFLoader();

  private protos = new Map<string, CreatureProto>();
  private live = new Map<string, Live>();
  private chunkSpawns = new Map<string, Spawn[]>();
  private pending: Pending[] = [];
  private nextId = 1;

  /** Tamed horses: kept across chunk streaming, driven by the mount code. */
  private tamed = new Map<string, Tamed>();
  /** Saved horses waiting for the horse proto to finish loading. */
  private tamedPending: TamedSave[] = [];
  /** Wheat fed per wild horse, toward TAME_FEEDS. */
  private tameProgress = new Map<string, number>();
  /** The tamed horse being ridden (presented under the rider, never a
   *  raycast target). Game sets it while mounted. */
  riding: string | null = null;

  /** Noises made since the last update: every creature hears each once. */
  private noiseQ: Noise[] = [];
  private noiseNow: Noise[] = [];
  private player = { pos: new THREE.Vector3(), sprinting: false, inWater: false, motion: 1, absent: false };
  /** The player holds a lit torch (a flame that moves with them). */
  private torch = false;
  /** Lit campfires near the player this frame. */
  private fires: { x: number; z: number }[] = [];
  /** Solid placed structures, rebuilt lazily once per frame. */
  private pieces: Solid[] | null = null;
  private env: CreatureEnv;
  private levels = new Map<string, AlertLevel>();
  private voiceT = new Map<string, number>();
  private clock = 0;
  private remoteMode0 = new Map<string, Mode>();
  /** Seconds to the next night howl from a calm pack out in the dark. */
  private nightHowlT = 12 + Math.random() * 20;
  private refV = new THREE.Vector3();
  private fwdV = { x: 0, z: 0 };

  /** Master switch (test hook / future setting): off = no spawns, no
   *  simulation, no raycast refs, and any live creatures are despawned. */
  enabled = true;
  /** Dedicated session: creatures come from the server, never local AI. */
  private remoteMode = false;
  /** Remote creature pose as the renderer consumes it. */
  private remoteSeen = new Map<string, { species: string; x: number; y: number; z: number; yaw: number; hp: number; mode?: number }>();

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    if (!on) {
      for (const id of [...this.live.keys()]) this.despawn(id);
      this.pending.length = 0;
      this.world.creatures.clear();
    }
  }

  /**
   * Remote mode: the dedicated server owns spawns, AI, damage and drops.
   * This manager then only renders the snapshot stream.
   */
  setRemote(on: boolean): void {
    if (this.remoteMode === on) return;
    this.remoteMode = on;
    if (on) {
      for (const id of [...this.live.keys()]) this.despawn(id);
      this.pending.length = 0;
      this.chunkSpawns.clear();
      this.world.creatures.clear();
    } else {
      this.remoteSeen.clear();
    }
  }

  get remote(): boolean {
    return this.remoteMode;
  }

  /** Render one interpolated server creature (called every frame). */
  syncRemote(
    list: Iterable<{ id: number; species: string; x: number; y: number; z: number; yaw: number; hp: number; mode?: number }>,
    dt: number,
  ): void {
    if (!this.remoteMode) return;
    this.clock += dt;
    this.remoteSeen.clear();
    for (const e of list) {
      this.remoteSeen.set(String(e.id), e);
      const sp = SPECIES_BY_ID[e.species];
      const proto = this.protos.get(e.species);
      if (!sp || !proto) continue; // proto still loading
      const id = String(e.id);
      let l = this.live.get(id);
      if (!l) {
        const horse = sp.id === 'horse' ? this.horseOpts(e.x, e.z) : null;
        const c = new Creature(id, sp, proto, e.x, e.z, this.seed, () => {}, undefined, horse?.opts);
        if (horse) c.variant = horse.breed.id;
        this.scene.add(c.group);
        l = { c, chunk: 'remote' };
        this.live.set(id, l);
      }
      const mode = e.mode === undefined ? undefined : MODE_LIST[e.mode];
      l.c.presentRemote(dt, e.x, e.y, e.z, e.yaw, e.hp, mode);
      // Server mode edges voice the creature like solo events do.
      const was = this.remoteMode0.get(id);
      if (mode && was !== undefined && mode !== was && !sp.passive) {
        if (mode === 'alert' && (was === 'idle' || was === 'return')) this.voice(l.c, 'alert');
        else if (isHostile(mode) && !isHostile(was)) this.voice(l.c, mode === 'stalk' && sp.pack ? 'howl' : 'hostile');
        else if (mode === 'attack') this.voice(l.c, 'windup');
      }
      if (mode) this.remoteMode0.set(id, mode);
    }
    for (const [id, l] of this.live) {
      if (l.chunk === 'remote' && !this.remoteSeen.has(id)) { this.despawn(id); this.remoteMode0.delete(id); }
    }
    this.emitLevels();
  }

  /** Drops on kill: [[itemId, count], ...] at the kill point. */
  onDrops: (items: [string, number][], x: number, y: number, z: number) => void = () => {};
  /** A creature's attack landed on the player. */
  onPlayerHit: (dmg: number, x: number, y: number, z: number) => void = () => {};
  /** A projectile hit a creature (for the blood burst). */
  onCreatureHit: (x: number, y: number, z: number) => void = () => {};
  /** A hostile creature noticed the player (caption cue). */
  onAlert: (name: string, x: number, z: number) => void = () => {};
  /** A creature's attitude to the player changed: calm, noticing, alert,
   *  hostile. Fires on every edge, solo and remote. */
  onAlertState: (e: AlertStateEvent) => void = () => {};
  /** A creature made a sound (positional audio). */
  onVoice: (cue: VoiceCue, species: string, id: string, x: number, y: number, z: number) => void = () => {};

  constructor(scene: THREE.Scene, world: World, seed: number) {
    this.scene = scene;
    this.world = world;
    this.seed = seed;
    this.env = {
      night: false,
      noises: this.noiseNow,
      los: (ax, ay, az, bx, by, bz) => this.lineOfSight(ax, ay, az, bx, by, bz),
      fire: (x, z) => this.nearestFire(x, z),
      targetFire: false,
      solid: (x, z, y, h) => this.solidAt(x, z, y, h),
    };
    this.loadProtos();
  }

  /** Nearest flame to (x, z): a lit campfire, or the player's torch. */
  private nearestFire(x: number, z: number): { x: number; z: number; d: number } | null {
    let best: { x: number; z: number; d: number } | null = null;
    for (const f of this.fires) {
      const d = Math.hypot(f.x - x, f.z - z);
      if (!best || d < best.d) best = { x: f.x, z: f.z, d };
    }
    if (this.torch && !this.player.absent) {
      const p = this.player.pos;
      const d = Math.hypot(p.x - x, p.z - z);
      if (!best || d < best.d) best = { x: p.x, z: p.z, d };
    }
    return best;
  }

  /** Walls, closed doors and stations as boxes (the footprint movement and
   *  the aim raycast use), rebuilt lazily once per frame. Slabs
   *  (foundations, roofs) do not block. */
  private solids(): Solid[] {
    if (!this.pieces) {
      this.pieces = [];
      for (const p of this.world.placedList() as MovePlaced[]) {
        const h = this.world.placedHeight(p.type, p.id);
        if (h < 0.5) continue;
        this.pieces.push({ ...placedFootprint(p), y0: p.y, y1: p.y + h });
      }
    }
    return this.pieces;
  }

  /** Does a structure fill (x, z) for a body with feet at y, h tall? */
  private solidAt(x: number, z: number, y: number, h: number): boolean {
    const R = 0.3;
    for (const b of this.solids()) {
      if (y + h <= b.y0 || y >= b.y1 - 0.05) continue;
      if (x + R > b.minX && x - R < b.maxX && z + R > b.minZ && z - R < b.maxZ) return true;
    }
    return false;
  }

  /** Does a wall or closed door stand between two points at height y? An
   *  exact segment test: the sight line's slack near the target must not
   *  let a wall beside the player through. */
  private screened(ax: number, az: number, bx: number, bz: number, y: number): boolean {
    const dx = bx - ax, dz = bz - az;
    for (const b of this.solids()) {
      if (y < b.y0 || y > b.y1) continue;
      let t0 = 0, t1 = 1, hit = true;
      for (const [o, d, mn, mx] of [[ax, dx, b.minX, b.maxX], [az, dz, b.minZ, b.maxZ]]) {
        if (Math.abs(d) < 1e-9) {
          if (o < mn || o > mx) { hit = false; break; }
          continue;
        }
        let u = (mn - o) / d, v = (mx - o) / d;
        if (u > v) [u, v] = [v, u];
        t0 = Math.max(t0, u); t1 = Math.min(t1, v);
        if (t0 > t1) { hit = false; break; }
      }
      if (hit) return true;
    }
    return false;
  }

  /** Clear sight line: terrain, trees, rocks, structures and rad-town panels
   *  block it; creatures do not. */
  private lineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.5) return true;
    // Bodies never block: a pack mate does not hide the player.
    if (this.screened(ax, az, bx, bz, (ay + by) / 2)) return false;
    const h = this.world.raycast(ax, ay, az, dx / d, dy / d, dz / d, d, { ignoreCreatures: true });
    return !h || h.dist >= d - 0.6;
  }

  // ------------------------------------------------------------ protos

  /**
   * Load every species proto. GLB sizes are wildly inconsistent (wolf
   * 14.5 m, pug 0.58 m), so each proto is normalized to the species'
   * target size: ground by height, flyers by wingspan, water by length.
   */
  private loadProtos(): void {
    for (const s of SPECIES) {
      void this.loader
        .loadAsync(`assets/models/creatures/${s.model ?? s.id}.glb`)
        .then((gltf) => {
          const g = gltf.scene;
          // Some creature GLBs ship with baseColorFactor alpha 0 (alphaMode
          // MASK) which the loader turns into an invisible material (the bat).
          // Creatures are opaque: force any near-zero-alpha material visible.
          g.traverse((o) => {
            if (o instanceof THREE.Mesh) {
              const mats = Array.isArray(o.material) ? o.material : [o.material];
              for (const m of mats) {
                if (m && (m.opacity as number) < 0.5) {
                  m.transparent = false;
                  m.opacity = 1;
                  if ('alphaTest' in m) (m as THREE.Material).alphaTest = 0;
                  m.needsUpdate = true;
                }
              }
            }
          });
          // A reused GLB reads as its own species through a material tint
          // (one shared material per proto, so this never multiplies).
          if (s.tint !== undefined) {
            const tint = new THREE.Color(s.tint);
            const seenTint = new Set<THREE.Material>();
            g.traverse((o) => {
              if (!(o instanceof THREE.Mesh)) return;
              for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
                if (!(m instanceof THREE.MeshStandardMaterial) || seenTint.has(m)) continue;
                seenTint.add(m);
                m.color.lerp(tint, 0.6);
                m.needsUpdate = true;
              }
            });
          }
          // High-traffic presentation pass (materials only: one shared
          // material per proto, so this never multiplies per instance).
          const style = PRESENTATION[s.id];
          if (style) {
            const seen = new Set<THREE.Material>();
            g.traverse((o) => {
              if (!(o instanceof THREE.Mesh)) return;
              for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
                if (!(m instanceof THREE.MeshStandardMaterial) || seen.has(m)) continue;
                seen.add(m);
                m.roughness = style.roughness;
                m.metalness = Math.min(m.metalness, 0.05);
                m.emissive = new THREE.Color(style.emissive);
                m.emissiveIntensity = style.emissiveI;
                m.flatShading = true;
                m.needsUpdate = true;
              }
            });
          }
          g.updateMatrixWorld(true);
          const bb = new THREE.Box3().setFromObject(g);
          const sz = bb.getSize(new THREE.Vector3());
          const dim = s.fly || s.water ? Math.max(sz.x, sz.z) : sz.y;
          const scale = s.size / dim;
          const clips: Record<string, THREE.AnimationClip> = {};
          for (const c of gltf.animations) {
            clips[c.name] = c;
            // glTF exporters prefix clips with the armature path
            // ("Armature|Armature|Idle"); species tables use the short name.
            // Alias the suffix so every declared clip resolves.
            const short = c.name.split('|').pop();
            if (short && !clips[short]) clips[short] = c;
          }
          this.protos.set(s.id, {
            group: g,
            clips,
            scale,
            feetOff: -bb.min.y * scale,
            centerOff: (bb.min.y + sz.y / 2) * scale,
          });
        })
        .catch((e) => console.warn(`creature proto failed: ${s.id}`, e));
    }
  }

  /** Protos loaded so far (test hook). */
  protoCount(): number {
    return this.protos.size;
  }

  /** A noise the player made: creatures within r (scaled by their hearing)
   *  hear it once, on the next update. */
  noise(x: number, _y: number, z: number, r: number = NOISE_R.shot, kind: Noise['kind'] = 'shot'): void {
    if (this.noiseQ.length < 32) this.noiseQ.push({ x, z, r, kind });
  }

  // ------------------------------------------------------------ streaming

  private streamChunks(px: number, pz: number): void {
    const pcx = Math.floor(px / CHUNK);
    const pcz = Math.floor(pz / CHUNK);
    const needed = new Set<string>();
    for (let dx = -STREAM_R; dx <= STREAM_R; dx++) {
      for (let dz = -STREAM_R; dz <= STREAM_R; dz++) {
        const key = `${pcx + dx},${pcz + dz}`;
        needed.add(key);
        if (!this.chunkSpawns.has(key)) {
          const spawns = spawnForChunk(pcx + dx, pcz + dz, this.seed);
          if (spawns.length) {
            this.chunkSpawns.set(key, spawns);
            for (const s of spawns) this.pending.push({ s, chunk: key });
          }
        }
      }
    }
    for (const [id, l] of this.live) {
      if (!needed.has(l.chunk)) this.despawn(id);
    }
    for (const key of this.chunkSpawns.keys()) {
      if (!needed.has(key)) this.chunkSpawns.delete(key);
    }
  }

  private spawnPending(): void {
    if (this.live.size >= MAX_ACTIVE) return;
    let n = SPAWN_PER_FRAME;
    const annex = radTown(this.seed);
    const p = this.player.pos;
    const reserve = annex && Math.abs(p.x - annex.x) < (STREAM_R + 1) * CHUNK &&
      Math.abs(p.z - annex.z) < (STREAM_R + 1) * CHUNK ? 2 : 0;
    const diver = siteGuard(this.seed);
    const diveReserve = diver && Math.abs(p.x - diver.x) < (STREAM_R + 1) * CHUNK &&
      Math.abs(p.z - diver.z) < (STREAM_R + 1) * CHUNK ? 1 : 0;
    const rest: Pending[] = [];
    while (this.pending.length > 0) {
      const e = this.pending.shift()!;
      if (!this.chunkSpawns.has(e.chunk)) continue; // chunk scrolled out
      const proto = this.protos.get(e.s.species);
      // Leave two slots for the authored encounter even when wildlife fills
      // the streaming budget first. Guards still wait for a safe spawn distance.
      if (!proto || n <= 0 || this.live.size >= MAX_ACTIVE - (e.s.guard ? 0 : reserve + diveReserve)) {
        rest.push(e);
        continue;
      }
      n--;
      // Don't pop a creature in on top of the player. Guards are anchored to
      // their site (the diver is already beside it), so they need less room.
      const ddx = e.s.x - p.x, ddz = e.s.z - p.z;
      if (ddx * ddx + ddz * ddz < (e.s.guard ? 9 : 100)) {
        if (e.s.guard) rest.push(e);
        continue;
      }
      const sp = SPECIES_BY_ID[e.s.species];
      const id = `c${this.nextId++}`;
      const horse = sp.id === 'horse' ? this.horseOpts(e.s.x, e.s.z) : null;
      const c = new Creature(
        id, sp, proto, e.s.x, e.s.z, this.seed,
        (dmg, x, y, z) => this.onPlayerHit(dmg, x, y, z),
        diver && e.s.guard && e.s.x === diver.x && e.s.z === diver.z ? diver.y : undefined,
        horse?.opts,
      );
      if (horse) c.variant = horse.breed.id;
      this.scene.add(c.group);
      this.live.set(id, { c, chunk: e.chunk });
    }
    this.pending.push(...rest);
  }

  private despawn(id: string): void {
    const l = this.live.get(id);
    if (!l) return;
    this.scene.remove(l.c.group);
    this.live.delete(id);
    this.voiceT.delete(id);
    // Geometry is shared with the proto — no dispose.
  }

  // ------------------------------------------------------------ update

  update(
    dt: number,
    px: number, py: number, pz: number,
    night: boolean,
    sprinting: boolean,
    inWater: boolean,
    moving = true,
    absent = false,
    torch = false,
  ): void {
    this.torch = torch;
    this.player.pos.set(px, py, pz);
    this.player.sprinting = sprinting;
    this.player.inWater = inWater;
    this.player.motion = sprinting ? 2 : moving ? 1 : 0;
    this.player.absent = absent;

    // Remote mode: Multiplayer.update drives rendering from snapshots.
    if (this.remoteMode) return;
    // Tamed horses live outside chunk streaming: materialize saved ones
    // once the proto is ready, then present every one that is not ridden.
    this.flushTamed();
    for (const [id, t] of this.tamed) {
      // Upkeep: a mount left alone gets hungry. At zero it refuses to be
      // ridden until fed (feeding also happens through the E path).
      t.fed = Math.max(0, t.fed - dt * HORSE_FED_DRAIN);
      if (id !== this.riding) {
        // Resting mounts recover their gallop meter.
        t.stamina = Math.min(MOUNT_STAMINA_MAX, t.stamina + dt * (mountSpec(t.species)?.staminaRegen ?? 14));
        if (t.blown && t.stamina >= GALLOP_RESUME) t.blown = false;
        t.c.presentMount(dt, t.x, t.y, t.z, t.heading, false);
      }
    }
    if (!this.enabled) {
      this.noiseQ.length = 0;
      return;
    }
    this.clock += dt;

    // This frame's noises, heard once by every creature.
    this.noiseNow.length = 0;
    for (const n of this.noiseQ) this.noiseNow.push(n);
    this.noiseQ.length = 0;
    this.env.night = night;
    // Flames this frame: lit campfires around the player, plus the torch.
    this.pieces = null;
    this.fires.length = 0;
    for (const p of this.world.placedList()) {
      if (p.type !== 'campfire' || !((p.extra?.lit ?? 0) > 0)) continue;
      if (Math.hypot(p.x + 0.5 - px, p.z + 0.5 - pz) > 80) continue;
      this.fires.push({ x: p.x + 0.5, z: p.z + 0.5 });
    }
    this.env.targetFire = !absent && (torch || this.fires.some((f) => Math.hypot(f.x - px, f.z - pz) < FIRE_SAFE_R));

    this.streamChunks(px, pz);
    this.spawnPending();

    for (const l of this.live.values()) {
      const c = l.c;
      c.update(dt, this.player, this.env);
      if (c.alerted) {
        c.alerted = false;
        const p = c.group.position;
        this.onAlert(c.species.name, p.x, p.z);
      }
      if (c.brain.events.length) this.handleEvents(c, c.brain.events);
      c.brain.events.length = 0;
      if (c.deadDone) this.despawn(c.id);
    }
    this.separate();
    if (night) this.nightHowl(dt);
    this.emitLevels();

    // Raycast refs for the world.
    this.world.creatures.clear();
    for (const l of this.live.values()) {
      if (l.c.state === 'dead') continue;
      l.c.bodyCenter(this.refV);
      const fwd = l.c.heading(this.fwdV);
      this.world.creatures.set(l.c.id, {
        id: l.c.id,
        species: l.c.species.id,
        name: l.c.species.name,
        x: this.refV.x,
        y: this.refV.y,
        z: this.refV.z,
        radius: l.c.hitRadius(),
        height: l.c.species.size,
        hp: l.c.hp,
        maxHp: l.c.hp0,
        fwdX: fwd.x,
        fwdZ: fwd.z,
        head: headKind(l.c.species.id),
      });
    }
    for (const [id, t] of this.tamed) {
      if (id === this.riding) continue;
      t.c.bodyCenter(this.refV);
      const fwd = t.c.heading(this.fwdV);
      this.world.creatures.set(id, {
        id,
        species: t.c.species.id,
        name: t.c.species.name,
        x: this.refV.x,
        y: this.refV.y,
        z: this.refV.z,
        radius: t.c.hitRadius(),
        height: t.c.species.size,
        hp: t.hp,
        maxHp: t.c.hp0,
        fwdX: fwd.x,
        fwdZ: fwd.z,
        head: headKind(t.c.species.id),
      });
    }
  }

  // ------------------------------------------------------------ combat

  /**
   * Damage a creature. Returns 'hit' if it was alive and took the hit, 'kill'
   * on the killing blow (the drop table rolls and `onDrops` fires), null when
   * there was nothing to hit.
   */
  damage(id: string, dmg: number, x: number, y: number, z: number): 'hit' | 'kill' | null {
    const t = this.tamed.get(id);
    if (t) {
      t.hp -= dmg;
      t.c.hp = t.hp;
      t.c.react(x, z);
      if (t.hp > 0) return 'hit';
      this.scene.remove(t.c.group);
      this.tamed.delete(id);
      if (this.riding === id) this.riding = null;
      const items = this.rollDrops(t.c.species);
      if (t.saddle) items.push(['saddle', 1]);
      if (items.length) this.onDrops(items, x, y, z);
      return 'kill';
    }
    const l = this.live.get(id);
    if (!l || l.c.state === 'dead') return null;
    l.c.react(x, z);
    l.c.hp -= dmg;
    if (l.c.hp > 0) {
      // The player is the only attacker in solo: the creature turns on (or
      // runs from) where the player stands, not the wound.
      if (!this.remoteMode) {
        l.c.hurt(this.player.pos.x, this.player.pos.z);
        this.handleEvents(l.c, l.c.brain.events);
        l.c.brain.events.length = 0;
      }
      return 'hit';
    }
    this.voice(l.c, 'death');
    l.c.kill();
    const items = this.rollDrops(l.c.species);
    if (items.length) this.onDrops(items, x, y, z);
    return 'kill';
  }

  /** Roll a species' drop table (shared by kills and snare catches). */
  rollDrops(sp: Species): [string, number][] {
    const items: [string, number][] = [];
    for (const d of sp.drops) {
      const n = d.min + Math.floor(Math.random() * (d.max - d.min + 1));
      if (n > 0) items.push([d.id, n]);
    }
    if (Math.random() < sp.dnaChance) items.push(['dna', 1]);
    return items;
  }

  /**
   * Spring a snare at (x, z): the nearest small ground animal (tier 0-1,
   * height 1.5 m or less) within r is removed and its drops are rolled.
   * Returns the catch, or null when nothing is in reach.
   */
  snare(x: number, z: number, r: number): { species: string; drops: [string, number][] } | null {
    let best: { id: string; d: number; c: Creature } | null = null;
    for (const [id, l] of this.live) {
      const c = l.c;
      if (c.state === 'dead' || c.species.water || c.species.fly) continue;
      if (c.species.tier > 1 || c.species.size > 1.5) continue;
      const d = Math.hypot(c.group.position.x - x, c.group.position.z - z);
      if (d > r) continue;
      if (!best || d < best.d) best = { id, d, c };
    }
    if (!best) return null;
    const sp = best.c.species;
    this.scene.remove(best.c.group);
    this.live.delete(best.id);
    return { species: sp.id, drops: this.rollDrops(sp) };
  }

  /** Place one creature of a species at (x, z), bypassing streaming
   *  (test and capture hook). Returns its id, or null when the proto is
   *  not loaded. */
  spawnAt(speciesId: string, x: number, z: number): string | null {
    const sp = SPECIES_BY_ID[speciesId];
    const proto = this.protos.get(speciesId);
    if (!sp || !proto) return null;
    const id = `c${this.nextId++}`;
    const horse = sp.id === 'horse' ? this.horseOpts(x, z) : null;
    const c = new Creature(id, sp, proto, x, z, this.seed,
      (dmg, hx, hy, hz) => this.onPlayerHit(dmg, hx, hy, hz), undefined, horse?.opts);
    if (horse) c.variant = horse.breed.id;
    this.scene.add(c.group);
    // Owned by its chunk like a streamed spawn, so it leaves with that chunk.
    this.live.set(id, { c, chunk: `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}` });
    return id;
  }

  /** Keep ground bodies from stacking: a pack closing on the player spreads
   *  around it instead of merging into one wolf. */
  private separate(): void {
    const list: Creature[] = [];
    for (const l of this.live.values()) {
      const c = l.c;
      if (c.state !== 'dead' && !c.species.fly && !c.species.water) list.push(c);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i].group.position;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j].group.position;
        const dx = b.x - a.x, dz = b.z - a.z;
        const min = (list[i].hitRadius() + list[j].hitRadius()) * 1.3;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1e-3;
        const push = (min - d) * 0.5;
        const ux = d2 > 1e-6 ? dx / d : 1, uz = d2 > 1e-6 ? dz / d : 0;
        a.x -= ux * push; a.z -= uz * push;
        b.x += ux * push; b.z += uz * push;
      }
    }
  }

  // ------------------------------------------------------------ senses, voice

  /** Route one creature's brain events: voices and pack calls. */
  private handleEvents(c: Creature, events: readonly BrainEvent[]): void {
    const sp = c.species;
    let howled = false;
    if (sp.pack && !sp.passive && events.includes('call')) {
      const p = c.group.position;
      let called = 0;
      for (const l of this.live.values()) {
        const o = l.c;
        if (o === c || o.species.id !== sp.id || o.state === 'dead') continue;
        if (Math.hypot(o.group.position.x - p.x, o.group.position.z - p.z) > PACK_R) continue;
        if (callIn(o.brain, c.brain.lastX, c.brain.lastZ, 0.25 + Math.random() * 0.4) && ++called >= PACK_ANSWER) break;
      }
      // The pack is howled in from range; up close the caller just snarls.
      if (called > 0 && Math.hypot(this.player.pos.x - p.x, this.player.pos.z - p.z) > 10) {
        this.voice(c, 'howl', true);
        howled = true;
      }
    }
    for (const e of events) {
      if (e === 'call') continue;
      if (sp.passive) {
        if (e === 'hurt') this.voice(c, 'hurt');
      } else if (e === 'alert') this.voice(c, 'alert');
      else if (e === 'growl') this.voice(c, 'growl');
      else if (e === 'deterred') this.voice(c, 'deterred', true);
      else if (e === 'hostile') { if (!howled) this.voice(c, 'hostile'); }
      else if (e === 'windup') this.voice(c, 'windup', true); // the telegraph always sounds
      else if (e === 'hurt') this.voice(c, 'hurt', true);
    }
  }

  private voice(c: Creature, cue: VoiceCue, force = false): void {
    const last = this.voiceT.get(c.id) ?? -99;
    if (!force && this.clock - last < VOICE_GAP) return;
    this.voiceT.set(c.id, this.clock);
    const p = c.group.position;
    this.onVoice(cue, c.species.id, c.id, p.x, p.y + c.species.size * 0.7, p.z);
  }

  /**
   * At night a calm pack somewhere out in the dark howls now and then (25-90
   * m from the player): the woods sound inhabited and the player learns
   * where the wolves are before they are seen.
   */
  private nightHowl(dt: number): void {
    this.nightHowlT -= dt;
    if (this.nightHowlT > 0) return;
    this.nightHowlT = 35 + Math.random() * 35;
    const p = this.player.pos;
    let best: Creature | null = null, bd = Infinity;
    for (const l of this.live.values()) {
      const c = l.c;
      if (!c.species.pack || c.species.passive) continue;
      if (c.state !== 'idle' && c.state !== 'wander') continue;
      const d = Math.hypot(c.group.position.x - p.x, c.group.position.z - p.z);
      if (d >= 25 && d <= 90 && d < bd) { bd = d; best = c; }
    }
    if (best) this.voice(best, 'howl', true);
    else this.nightHowlT = 5; // nobody in range yet: try again soon
  }

  /** Mouth position of a live creature (a voice follows its body). */
  voicePos(id: string): { x: number; y: number; z: number } | null {
    const l = this.live.get(id);
    if (!l) return null;
    const p = l.c.group.position;
    return { x: p.x, y: p.y + l.c.species.size * 0.7, z: p.z };
  }

  /** Level of one live creature toward the local player. */
  private levelOf(c: Creature): AlertLevel {
    if (this.remoteMode) {
      const m = c.state;
      if (c.species.passive || m === 'dead') return 'calm';
      if (isHostile(m)) return 'hostile';
      return m === 'alert' || m === 'search' ? 'alert' : 'calm';
    }
    return alertLevel(c.brain, c.species);
  }

  /** Fire onAlertState for every level edge since the last frame. */
  private emitLevels(): void {
    const p = this.player.pos;
    for (const l of this.live.values()) {
      const c = l.c;
      const gp = c.group.position;
      const far = Math.hypot(gp.x - p.x, gp.z - p.z) > DETECT_R;
      const level = far ? 'calm' : this.levelOf(c);
      const prev = this.levels.get(c.id) ?? 'calm';
      if (level === prev) continue;
      if (level === 'calm') this.levels.delete(c.id);
      else this.levels.set(c.id, level);
      this.onAlertState({ id: c.id, species: c.species.id, name: c.species.name, level, prev, x: gp.x, z: gp.z });
    }
    for (const [id, prev] of this.levels) {
      const l = this.live.get(id);
      if (l) continue;
      this.levels.delete(id);
      this.onAlertState({ id, species: '', name: '', level: 'calm', prev, x: p.x, z: p.z });
    }
  }

  /**
   * Creatures aware of the player, for the HUD detection indicator: the
   * most serious first, at most `max`. Bearing is relative to the view yaw
   * (yaw 0 looks toward -z; + bearing is to the right).
   */
  detection(px: number, pz: number, yaw: number, max = 4): Detection[] {
    const out: Detection[] = [];
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (const l of this.live.values()) {
      const c = l.c;
      const gp = c.group.position;
      const dx = gp.x - px, dz = gp.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > DETECT_R) continue;
      const level = this.levelOf(c);
      if (level === 'calm') continue;
      const awareness = this.remoteMode ? 1 : Math.min(1, c.brain.awareness);
      out.push({
        id: c.id, name: c.species.name, level,
        awareness: level === 'hostile' ? 1 : awareness,
        bearing: Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz),
        dist,
      });
    }
    out.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || a.dist - b.dist);
    if (out.length > max) out.length = max;
    return out;
  }

  /** Strongest windup of a creature about to strike the player within
   *  `range` metres (0..1), and which side it is on (-1 left, +1 right of
   *  the given view yaw). Presentation only. */
  threat(px: number, pz: number, yaw: number, range = 4): { k: number; side: number; bearing: number; ahead: number; heavy: number } {
    let k = 0, side = 1, bearing = 0, ahead = 0, heavy = 0;
    for (const l of this.live.values()) {
      const w = l.c.windup;
      if (w <= k) continue;
      const p = l.c.group.position;
      const dx = p.x - px, dz = p.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > range * range) continue;
      const d = Math.max(1e-3, Math.sqrt(d2));
      k = w;
      // Right and forward components of the view (yaw 0 looks down -z).
      bearing = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / d;
      ahead = (-dx * Math.sin(yaw) - dz * Math.cos(yaw)) / d;
      side = bearing >= 0 ? 1 : -1;
      heavy = Math.min(1, l.c.species.damage / 10);
    }
    return { k, side, bearing, ahead, heavy };

  }

  // ------------------------------------------------------------ taming










  // ------------------------------------------------------------ taming

  /** Coat of a horse spawn: the breed rides on the instance. */
  private horseOpts(x: number, z: number): { breed: HorseBreed; opts: { tint?: number } } {
    const breed = breedAt(x, z);
    return { breed, opts: breed.tint !== null ? { tint: breed.tint } : {} };
  }

  /** True when this id is a tamed horse. */
  isTamed(id: string): boolean {
    return this.tamed.has(id);
  }

  /**
   * Feed wheat to a wild horse. Three feeds tame it: it leaves the wild set
   * (no AI, no chunk despawn) and becomes a persistent mount. Returns the
   * feed count and whether this feed tamed it, or null for a non-creature.
   */
  feedWild(id: string): { fed: number; tamed: boolean } | null {
    if (this.tamed.has(id)) return null;
    const l = this.live.get(id);
    if (!l || l.c.state === 'dead') return null;
    const fed = (this.tameProgress.get(id) ?? 0) + 1;
    if (fed < HORSE_TAME_FEEDS) {
      this.tameProgress.set(id, fed);
      return { fed, tamed: false };
    }
    this.tameProgress.delete(id);
    const g = l.c.group;
    const horse = l.c.species.id === 'horse';
    const breed = horse ? breedOf(l.c.variant) : breedOf(null);
    this.tamed.set(id, {
      c: l.c,
      species: l.c.species.id,
      x: g.position.x,
      y: l.c.feetY(),
      z: g.position.z,
      heading: g.rotation.y,
      hp: l.c.hp,
      maxHp: Math.round(l.c.hp0 * (horse ? breed.hpMul : 1)),
      breed: horse ? breed.id : '',
      saddle: false,
      fed: HORSE_FED_MAX,
      stamina: MOUNT_STAMINA_MAX,
      blown: false,
    });
    this.live.delete(id);
    return { fed, tamed: true };
  }

  /** Feed a tamed horse wheat: restores upkeep and a little health. */
  feedTamed(id: string): { fed: number; healed: number } | null {
    const t = this.tamed.get(id);
    if (!t) return null;
    t.fed = Math.min(HORSE_FED_MAX, t.fed + HORSE_FEED);
    const before = t.hp;
    t.hp = Math.min(t.maxHp, t.hp + HORSE_FEED_HP);
    t.c.hp = t.hp;
    return { fed: Math.round(t.fed), healed: Math.round(t.hp - before) };
  }

  /** Fit a saddle to a tamed horse (the item is consumed by the caller). */
  setSaddle(id: string): boolean {
    const t = this.tamed.get(id);
    if (!t || t.saddle) return false;
    t.saddle = true;
    return true;
  }

  /** Species, breed, saddle and upkeep state for hints, menus and tests. */
  mountState(id: string): { species: string; breed: string; saddle: boolean; fed: number; stamina: number } | null {
    const t = this.tamed.get(id);
    if (!t) return null;
    return {
      species: t.species, breed: t.breed, saddle: t.saddle,
      fed: Math.round(t.fed), stamina: Math.round(t.stamina),
    };
  }

  /** Breed id of a tamed horse (for the ridden speed), or null. */
  breedOf(id: string): string | null {
    return this.tamed.get(id)?.breed ?? null;
  }

  /** Test hook: force a tamed horse's upkeep meter. */
  setFed(id: string, fed: number): void {
    const t = this.tamed.get(id);
    if (t) t.fed = Math.max(0, Math.min(HORSE_FED_MAX, fed));
  }

  /** Tamed horses in the world, for menus and tests. */
  tamedList(): TamedView[] {
    return [...this.tamed].map(([id, t]) => ({
      id, species: t.species, x: t.x, y: t.y, z: t.z,
      hp: Math.round(t.hp), maxHp: t.maxHp,
      breed: t.breed, breedName: t.breed ? breedOf(t.breed).name : '',
      saddle: t.saddle, fed: Math.round(t.fed), stamina: Math.round(t.stamina),
    }));
  }

  /** Drive the ridden mount: follow the rider, walk while moving, and
   *  spend or recover its gallop meter. */
  presentTamed(id: string, dt: number, x: number, y: number, z: number, heading: number, moving: boolean, gallop = false): void {
    const t = this.tamed.get(id);
    if (!t) return;
    t.x = x; t.y = y; t.z = z; t.heading = heading;
    const spec = mountSpec(t.species);
    if (gallop && !t.blown && t.stamina > 0) {
      t.stamina = Math.max(0, t.stamina - dt * (spec?.gallopDrain ?? 20));
      if (t.stamina <= 0) t.blown = true;
    } else if (!gallop) {
      // Releasing the gallop lets a blown mount catch its breath.
      t.stamina = Math.min(MOUNT_STAMINA_MAX, t.stamina + dt * (spec?.staminaRegen ?? 14));
      if (t.blown && t.stamina >= GALLOP_RESUME) t.blown = false;
    }
    t.c.presentMount(dt, x, y, z, heading, moving);
  }

  /** Gallop meter of a tamed mount (0 when the id is not one). */
  mountStamina(id: string): number {
    return this.tamed.get(id)?.stamina ?? 0;
  }

  /** True while the mount has gallop left (a blown one must recover). */
  canGallop(id: string): boolean {
    const t = this.tamed.get(id);
    return !!t && t.stamina > 0 && !t.blown;
  }

  /** Feed a tamed horse: restores health up to its maximum. */
  healTamed(id: string, n: number): number {
    const t = this.tamed.get(id);
    if (!t) return 0;
    const before = t.hp;
    t.hp = Math.min(t.maxHp, t.hp + n);
    t.c.hp = t.hp;
    return Math.round(t.hp - before);
  }

  /** HP of a tamed horse, or 0 when the id is not one. */
  tamedHp(id: string): number {
    return Math.round(this.tamed.get(id)?.hp ?? 0);
  }

  /** Save payload for every tamed horse. Mounts restored from a save wait in
   *  tamedPending until their model loads; an autosave or tab close in that
   *  window must keep them, so they are written back as they were read. */
  serializeTamed(): TamedSave[] {
    return [...this.tamed.values()].map((t): TamedSave => ({
      x: t.x, y: t.y, z: t.z, heading: t.heading, hp: t.hp,
      species: t.species, maxHp: t.maxHp, breed: t.breed,
      saddle: t.saddle, fed: Math.round(t.fed), stamina: Math.round(t.stamina),
    })).concat(this.tamedPending.map((s) => ({ ...s })));
  }

  /** Queue saved horses; they appear as soon as the horse proto loads. */
  restoreTamed(list: TamedSave[] | undefined): void {
    for (const s of list ?? []) {
      if (![s.x, s.y, s.z, s.heading, s.hp].every(Number.isFinite) || s.hp <= 0) continue;
      const species = s.species && SPECIES_BY_ID[s.species] ? s.species : 'horse';
      const horse = species === 'horse';
      const breed = horse ? breedOf(s.breed) : breedOf(null);
      const maxHp = s.maxHp ?? Math.round(SPECIES_BY_ID[species].hp * (horse ? breed.hpMul : 1));
      this.tamedPending.push({
        x: s.x, y: s.y, z: s.z, heading: s.heading,
        hp: Math.min(s.hp, maxHp),
        species, maxHp,
        breed: horse ? breed.id : '',
        saddle: s.saddle === true,
        fed: Number.isFinite(s.fed) ? Math.max(0, Math.min(HORSE_FED_MAX, s.fed!)) : HORSE_FED_MAX,
        stamina: Number.isFinite(s.stamina) ? Math.max(0, Math.min(MOUNT_STAMINA_MAX, s.stamina!)) : MOUNT_STAMINA_MAX,
      });
    }
    this.flushTamed();
  }

  private flushTamed(): void {
    if (!this.tamedPending.length) return;
    const ready: TamedSave[] = [];
    for (const s of this.tamedPending) {
      const sp = SPECIES_BY_ID[s.species ?? 'horse'];
      if (!sp || !this.protos.get(sp.id)) continue;
      ready.push(s);
    }
    for (const s of ready) {
      const species = s.species ?? 'horse';
      const sp = SPECIES_BY_ID[species];
      const proto = this.protos.get(species)!;
      const id = `c${this.nextId++}`;
      const horse = species === 'horse';
      const breed = horse ? breedOf(s.breed) : breedOf(null);
      const c = new Creature(id, sp, proto, s.x, s.z, this.seed,
        (dmg, hx, hy, hz) => this.onPlayerHit(dmg, hx, hy, hz), s.y,
        horse && breed.tint !== null ? { tint: breed.tint } : undefined);
      if (horse) c.variant = breed.id;
      c.hp = s.hp;
      // The species spawns on terrain; a saved mount may stand on a
      // structure top, so put the body back at its saved feet height.
      c.group.position.y = s.y - proto.feetOff;
      this.scene.add(c.group);
      this.tamed.set(id, {
        c, species, x: s.x, y: s.y, z: s.z, heading: s.heading, hp: s.hp,
        maxHp: s.maxHp ?? c.hp0, breed: horse ? breed.id : '',
        saddle: s.saddle ?? false, fed: s.fed ?? HORSE_FED_MAX,
        stamina: s.stamina ?? MOUNT_STAMINA_MAX,
        blown: (s.stamina ?? MOUNT_STAMINA_MAX) < GALLOP_RESUME,
      });
      this.tamedPending.splice(this.tamedPending.indexOf(s), 1);
    }
  }

  /** Live creature summary (test hook). */
  list(): { id: string; species: string; state: string; hp: number; maxHp: number; awareness: number }[] {
    const out: { id: string; species: string; state: string; hp: number; maxHp: number; awareness: number }[] = [];
    for (const l of this.live.values()) {
      out.push({
        id: l.c.id,
        species: l.c.species.id,
        state: l.c.state,
        hp: Math.round(l.c.hp),
        maxHp: l.c.hp0,
        awareness: +l.c.brain.awareness.toFixed(2),
      });
    }
    return out;
  }
}
