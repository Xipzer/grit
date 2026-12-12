import * as THREE from 'three';
import { radTown } from '../world/radTown';
import { siteGuard } from '../world/diveSite';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { World } from '../world/World';
import { CHUNK } from '../world/terrain';
import { SPECIES, SPECIES_BY_ID, Species, Spawn, spawnForChunk, headKind } from './creatures';
import { Creature, CreatureProto, NoiseEvent } from './Creature';
import { AwarenessTracker, levelFromState, type AwarenessEvent, type AwareCreature } from './awareness';
import {
  HORSE_FED_DRAIN, HORSE_FED_MAX, HORSE_FEED, HORSE_FEED_HP, HORSE_TAME_FEEDS,
  GALLOP_RESUME, MOUNT_STAMINA_MAX, HorseBreed, breedAt, breedOf, mountSpec,
} from './horses';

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
const MAX_ACTIVE = 48;const SPAWN_PER_FRAME = 2;
const NOISE_TTL = 0.6; // s a gunshot stays audible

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

  private noiseEv: NoiseEvent | null = null;
  private noiseT = 0;
  private player = { pos: new THREE.Vector3(), sprinting: false, inWater: false };
  private refV = new THREE.Vector3();
  private fwdV = { x: 0, z: 0 };

  /** Master switch (test hook / future setting): off = no spawns, no
   *  simulation, no raycast refs, and any live creatures are despawned. */
  enabled = true;
  /** Dedicated session: creatures come from the server, never local AI. */
  private remoteMode = false;
  /** Remote creature pose as the renderer consumes it. */
  private remoteSeen = new Map<string, { species: string; x: number; y: number; z: number; yaw: number; hp: number }>();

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
    list: Iterable<{ id: number; species: string; x: number; y: number; z: number; yaw: number; hp: number; aware?: boolean }>,
    dt: number,
  ): void {
    if (!this.remoteMode) return;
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
      l.c.presentRemote(dt, e.x, e.y, e.z, e.yaw, e.hp);
      // Online the server decides: its hunting bit is the only input.
      this.awareness.observe(id, sp.name, e.aware && e.hp > 0 ? 'hunting' : 'calm', e.x, e.y, e.z, dt);
    }
    for (const [id, l] of this.live) {
      if (l.chunk === 'remote' && !this.remoteSeen.has(id)) this.despawn(id);
    }
  }

  /** Drops on kill: [[itemId, count], ...] at the kill point. */
  onDrops: (items: [string, number][], x: number, y: number, z: number) => void = () => {};
  /** A creature's attack landed on the player. */
  onPlayerHit: (dmg: number, x: number, y: number, z: number) => void = () => {};
  /** A projectile hit a creature (for the blood burst). */
  onCreatureHit: (x: number, y: number, z: number) => void = () => {};
  /** A hostile creature noticed the player (caption cue). */
  onAlert: (name: string, x: number, z: number) => void = () => {};
  /** A creature's awareness of the player changed level (HUD marker).
   *  Fired on edges only, `calm` included; see src/game/awareness.ts. */
  onAwareness: (e: AwarenessEvent) => void = () => {};
  private awareness = new AwarenessTracker((e) => this.onAwareness(e));

  /** Creatures aware of the player now, with live positions. */
  aware(): AwareCreature[] {
    return this.awareness.aware();
  }

  constructor(scene: THREE.Scene, world: World, seed: number) {
    this.scene = scene;
    this.world = world;
    this.seed = seed;
    this.loadProtos();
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

  /** A noise event (gunshot): creatures within r hear it. */
  noise(x: number, y: number, z: number, r: number): void {
    this.noiseEv = { x, y, z, r };
    this.noiseT = NOISE_TTL;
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
    this.awareness.forget(id);
    // Geometry is shared with the proto — no dispose.
  }

  // ------------------------------------------------------------ update

  update(
    dt: number,
    px: number, py: number, pz: number,
    night: boolean,
    sprinting: boolean,
    inWater: boolean,
  ): void {
    this.player.pos.set(px, py, pz);
    this.player.sprinting = sprinting;
    this.player.inWater = inWater;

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
    if (!this.enabled) return;

    if (this.noiseEv) {
      this.noiseT -= dt;
      if (this.noiseT <= 0) this.noiseEv = null;
    }

    this.streamChunks(px, pz);
    this.spawnPending();

    for (const l of this.live.values()) {
      l.c.update(dt, this.player, night, this.noiseEv);
      if (l.c.alerted) {
        l.c.alerted = false;
        const p = l.c.group.position;
        this.onAlert(l.c.species.name, p.x, p.z);
      }
      {
        const p = l.c.group.position;
        this.awareness.observe(l.c.id, l.c.species.name, levelFromState(l.c.state, !!l.c.species.passive), p.x, p.y, p.z, dt);
      }
      if (l.c.deadDone) this.despawn(l.c.id);
    }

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
    if (l.c.hp > 0) return 'hit';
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

  /** True when this id is a tamed horse. */
  isTamed(id: string): boolean {
    return this.tamed.has(id);
  }

  /**
   * Feed wheat to a wild horse. Three feeds tame it: it leaves the wild set
   * (no AI, no chunk despawn) and becomes a persistent mount. Returns the
   * feed count and whether this feed tamed it, or null for a non-creature.
   */
  feedHorse(id: string): { fed: number; tamed: boolean } | null {
    if (this.tamed.has(id)) return null;
    const l = this.live.get(id);
    if (!l || l.c.state === 'dead') return null;
    const fed = (this.tameProgress.get(id) ?? 0) + 1;
    if (fed < CreatureManager.TAME_FEEDS) {
      this.tameProgress.set(id, fed);
      return { fed, tamed: false };
    }
    this.tameProgress.delete(id);
    const g = l.c.group;
    this.tamed.set(id, {
      c: l.c,
      x: g.position.x,
      y: l.c.feetY(),
      z: g.position.z,
      heading: g.rotation.y,
      hp: l.c.hp,
    });
    this.live.delete(id);
    return { fed, tamed: true };
  }

  /** Tamed horses in the world (id + pose + hp), for menus and tests. */
  tamedList(): { id: string; x: number; y: number; z: number; hp: number }[] {
    return [...this.tamed].map(([id, t]) => ({ id, x: t.x, y: t.y, z: t.z, hp: Math.round(t.hp) }));
  }

  /** Drive the ridden horse: follow the rider and walk while moving. */
  presentTamed(id: string, dt: number, x: number, y: number, z: number, heading: number, moving: boolean): void {
    const t = this.tamed.get(id);
    if (!t) return;
    t.x = x; t.y = y; t.z = z; t.heading = heading;
    t.c.presentMount(dt, x, y, z, heading, moving);
  }

  /** Feed a tamed horse: restores health up to its maximum. */
  healTamed(id: string, n: number): number {
    const t = this.tamed.get(id);
    if (!t) return 0;
    const before = t.hp;
    t.hp = Math.min(t.c.hp0, t.hp + n);
    t.c.hp = t.hp;
    return Math.round(t.hp - before);
  }

  /** HP of a tamed horse, or 0 when the id is not one. */
  tamedHp(id: string): number {
    return Math.round(this.tamed.get(id)?.hp ?? 0);
  }

  /** Save payload for every tamed horse. */
  serializeTamed(): TamedSave[] {
    return [...this.tamed.values()].map((t) => ({
      x: t.x, y: t.y, z: t.z, heading: t.heading, hp: t.hp,
    }));
  }

  /** Queue saved horses; they appear as soon as the horse proto loads. */
  restoreTamed(list: TamedSave[] | undefined): void {
    for (const s of list ?? []) {
      if (![s.x, s.y, s.z, s.heading, s.hp].every(Number.isFinite) || s.hp <= 0) continue;
      this.tamedPending.push({ ...s });
    }
    this.flushTamed();
  }

  private flushTamed(): void {
    if (!this.tamedPending.length) return;
    const sp = SPECIES_BY_ID.horse;
    const proto = this.protos.get('horse');
    if (!sp || !proto) return;
    for (const s of this.tamedPending) {
      const id = `c${this.nextId++}`;
      const c = new Creature(id, sp, proto, s.x, s.z, this.seed,
        (dmg, hx, hy, hz) => this.onPlayerHit(dmg, hx, hy, hz), s.y);
      c.hp = s.hp;
      // The species spawns on terrain; a saved horse may stand on a
      // structure top, so put the body back at its saved feet height.
      c.group.position.y = s.y - proto.feetOff;
      this.scene.add(c.group);
      this.tamed.set(id, { c, x: s.x, y: s.y, z: s.z, heading: s.heading, hp: s.hp });
    }
    this.tamedPending.length = 0;
  }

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

  /** Save payload for every tamed horse. */
  serializeTamed(): TamedSave[] {
    return [...this.tamed.values()].map((t) => ({
      x: t.x, y: t.y, z: t.z, heading: t.heading, hp: t.hp,
      species: t.species, maxHp: t.maxHp, breed: t.breed,
      saddle: t.saddle, fed: Math.round(t.fed), stamina: Math.round(t.stamina),
    }));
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
  list(): { id: string; species: string; state: string; hp: number; maxHp: number }[] {
    const out: { id: string; species: string; state: string; hp: number; maxHp: number }[] = [];
    for (const l of this.live.values()) {
      out.push({
        id: l.c.id,
        species: l.c.species.id,
        state: l.c.state,
        hp: Math.round(l.c.hp),
        maxHp: l.c.hp0,
      });
    }
    return out;
  }
}
