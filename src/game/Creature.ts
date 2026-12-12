import * as THREE from 'three';
import { radTown, panelHit, overlapsPanel } from '../world/radTown';
import { WATER_LEVEL, terrainHeight } from '../world/terrain';
import { Species } from './creatures';
import {
  Brain, Mode, Noise, Senses, Steer, ThinkCtx,
  createBrain, hurt as brainHurt, perceive, sensesOf, setMode, steer, think, thinkCtx,
} from './creatureBrain';

/**
 * One live creature: cloned GLB proto + AnimationMixer, driven by the shared
 * decision layer in creatureBrain.ts (awareness meter -> idle/patrol, alert,
 * stalk, pursue, telegraphed attack, search, return; passives flee).
 *
 * Ground types walk the heightfield; flyers orbit at altitude and dive;
 * water types swim in a circle at depth. This class owns perception input
 * (facing, line of sight through the host), locomotion and presentation.
 */

/** Hit flinch length (s). */
const FLINCH = 0.22;

/** Per-proto: is the body's long axis local X (else local Z)? Measured once. */
const LONG_X = new WeakMap<object, boolean>();
function longAxisX(proto: { group: THREE.Object3D }): boolean {
  let v = LONG_X.get(proto);
  if (v === undefined) {
    const b = new THREE.Box3().setFromObject(proto.group);
    v = b.max.x - b.min.x > b.max.z - b.min.z;
    LONG_X.set(proto, v);
  }
  return v;
}

function smooth01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

export interface CreatureProto {
  /** Template scene (never added to the world; cloned per creature). */
  group: THREE.Group;
  clips: Record<string, THREE.AnimationClip>;
  /** World scale normalizing the GLB to the species' target size. */
  scale: number;
  /** Group-origin -> feet distance, in world meters. */
  feetOff: number;
  /** Group-origin -> bbox-center distance, in world meters. */
  centerOff: number;
}

export interface PlayerInfo {
  pos: THREE.Vector3;
  sprinting: boolean;
  inWater: boolean;
  /** 0 still, 1 walking, 2 sprinting. */
  motion: number;
  /** No one to hunt (dead, sandbox spectator). */
  absent?: boolean;
}

/** What the world offers a creature's senses this frame. */
export interface CreatureEnv {
  night: boolean;
  noises: readonly Noise[];
  /** Clear sight line between two points (terrain, trees, structures). */
  los: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean;
  /** Nearest flame (lit campfire, or the player's lit torch) to (x, z). */
  fire: (x: number, z: number) => { x: number; z: number; d: number } | null;
  /** The player stands by a fire or carries a lit torch. */
  targetFire: boolean;
  /** A placed structure occupies (x, z) at feet height y for a body this tall. */
  solid: (x: number, z: number, y: number, h: number) => boolean;
}

export type CreatureState = Mode;

const STEER: Steer = { x: 0, z: 0, speed: 0, face: false };
const CTX: ThinkCtx = thinkCtx();

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class Creature {
  readonly id: string;
  readonly species: Species;
  readonly group: THREE.Group;
  readonly hp0: number;
  hp: number;
  /** Horse breed (coat) this instance spawned with; null for other species. */
  variant: string | null = null;
  /** Decision state (awareness, mode, memory): see creatureBrain.ts. */
  readonly brain: Brain;
  readonly senses: Senses;
  /** Set when a hostile creature first notices the player; the manager
   *  consumes it (audio caption cue). */
  alerted = false;

  /** Current mode (tests and captures may force it directly). */
  get state(): CreatureState { return this.brain.mode; }
  set state(m: CreatureState) { this.brain.mode = m; }
  /** Seconds in the current mode. */
  get t(): number { return this.brain.t; }
  set t(v: number) { this.brain.t = v; }
  get attackT(): number { return this.brain.attackT; }
  set attackT(v: number) { this.brain.attackT = v; }
  get hitDealt(): boolean { return this.brain.hitDealt; }
  set hitDealt(v: boolean) { this.brain.hitDealt = v; }

  private mixer: THREE.AnimationMixer | null = null;
  private actions: Record<string, THREE.AnimationAction> = {};
  private current: string | null = null;
  private currentState: string | null = null;
  private proto: CreatureProto;
  private seed: number;
  private orbitA: number;
  private orbitR: number;
  private homeX: number; // flyers circle their spawn point, not the player
  private homeZ: number;
  private y: number; // feet y (ground) or body y (flyers/water)
  /** Ground speed this frame (drives the stride rate and the gallop bob). */
  private speedNow = 0;
  private gait = 0;
  /** Attack lunge applied to the body this frame (removed before the next
   *  move, so it never drifts the creature). */
  private lungeX = 0;
  private lungeZ = 0;
  private dtNow = 1 / 60;
  /** 0..1 windup toward the next strike on the player (0 when not attacking). */
  get windup(): number {
    if (this.state !== 'attack' || this.hitDealt) return 0;
    return Math.min(1, this.attackT / Math.max(0.2, this.species.attackInterval * 0.5));
  }
  private deadT = 0;
  /** Seconds since the last hit (visual flinch). */
  private hitT = 1;
  /** -1/+1: which side the last hit came from (body falls away from it). */
  private hitSide = 1;
  private deathBaseY = 0;
  private onHit: (dmg: number, x: number, y: number, z: number) => void;

  constructor(
    id: string,
    species: Species,
    proto: CreatureProto,
    x: number,
    z: number,
    seed: number,
    onHit: (dmg: number, x: number, y: number, z: number) => void,
    /** Explicit spawn height (dive-site guard); defaults to the depth band. */
    spawnY?: number,
    /** Presentation options: per-instance coat tint (horse breeds). */
    opts?: { tint?: number },
  ) {
    this.id = id;
    this.species = species;
    this.seed = seed;
    this.proto = proto;
    this.onHit = onHit;
    this.hp0 = species.hp;
    this.hp = species.hp;
    this.brain = createBrain(x, z, Math.abs(Math.sin(x * 12.9898 + z * 78.233)));
    this.senses = sensesOf(species);

    const g = proto.group.clone(true);
    g.scale.setScalar(proto.scale);
    // Rebind skinned meshes to the CLONED bones (clone keeps the original
    // skeleton's bone references otherwise — same fix as the FP arms).
    g.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) {
        const bones: THREE.Bone[] = [];
        g.traverse((c) => {
          if ((c as THREE.Bone).isBone) bones.push(c as THREE.Bone);
        });
        o.bind(new THREE.Skeleton(bones), new THREE.Matrix4());
        o.frustumCulled = false;
      }
    });
    // A per-instance coat: clone this instance's materials so the tint
    // never leaks into the shared proto (other horses keep their breed).
    if (opts?.tint !== undefined) {
      const tint = new THREE.Color(opts.tint);
      const swapped = new Map<THREE.Material, THREE.Material>();
      g.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const mats = (Array.isArray(o.material) ? o.material : [o.material]) as THREE.Material[];
        const out = mats.map((m: THREE.Material) => {
          let c = swapped.get(m);
          if (!c) {
            c = m.clone();
            if ((c as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              (c as THREE.MeshStandardMaterial).color.lerp(tint, 0.5);
            }
            swapped.set(m, c);
          }
          return c;
        });
        o.material = Array.isArray(o.material) ? out : out[0]!;
      });
    }
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
    this.group = g;

    this.orbitA = (x * 0.37 + z * 0.71) % (Math.PI * 2);
    this.orbitR = 6 + Math.abs((x * 13 + z * 7) % 10);
    this.homeX = x;
    this.homeZ = z;

    if (species.fly) {
      // Altitude is RELATIVE to the local terrain: an absolute band put
      // high-fliers underground wherever the ground rose above it.
      const [lo, hi] = species.altitude ?? [15, 25];
      const ground = terrainHeight(x, z, seed);
      this.y = ground + lo + ((x * 31 + z * 17) % 100) / 100 * (hi - lo);
      g.position.set(x, this.y - proto.centerOff, z);
    } else if (species.water) {
      const [lo, hi] = species.altitude ?? [0.4, 0.8];
      const bed = terrainHeight(x, z, seed);
      const depth = WATER_LEVEL - lo - ((x * 13 + z * 7) % 100) / 100 * (hi - lo);
      // Never sink through the bed in shallow water (a whale's 2-3 m depth
      // band is deeper than some rivers); stay under the surface.
      this.y = spawnY === undefined
        ? Math.min(WATER_LEVEL - 0.2, Math.max(depth, bed + 0.5))
        : Math.min(WATER_LEVEL - 0.2, Math.max(spawnY + species.size * 0.4, bed + 0.5));
      g.position.set(x, this.y - proto.centerOff, z);
    } else {
      this.y = terrainHeight(x, z, seed);
      g.position.set(x, this.y - proto.feetOff, z);
    }
    g.rotation.order = 'YXZ'; // y = heading; x/z are local pitch/roll
    g.rotation.y = this.orbitA;

    this.mixer = new THREE.AnimationMixer(g);
    for (const [name, clip] of Object.entries(proto.clips)) {
      this.actions[name] = this.mixer.clipAction(clip);
    }
    this.playStateClip('idle');
    this.mixer.addEventListener('finished', () => {
      // One-shot attack clips (bat/dragon) clamp on their last frame while
      // the pull-away plays out; the held idle pose is only for real idling.
      if ((this.state === 'idle' || this.state === 'alert') && this.species.attackOnce) this.playStateClip(this.state);
    });
  }

  /** Body center for the raycast ref. */
  bodyCenter(out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      this.group.position.x,
      this.group.position.y + this.proto.centerOff,
      this.group.position.z,
    );
  }

  /**
   * Drive this creature purely from an authoritative snapshot: the server
   * owns position, hp and death, so no local AI runs here.
   */
  presentRemote(dt: number, x: number, y: number, z: number, yaw: number, hp: number, mode?: Mode): void {
    this.hp = hp;
    if (hp <= 0 && this.state !== 'dead') this.kill();
    const g = this.group;
    this.dtNow = dt;
    if (dt > 0 && this.state !== 'dead') {
      const v = Math.hypot(x - g.position.x, z - g.position.z) / dt;
      this.speedNow += (Math.min(v, 20) - this.speedNow) * Math.min(1, dt * 8);
    }
    if (this.state !== 'dead') {
      // Server mode drives the clip; a missing mode (old server) falls back
      // to moving vs standing.
      let m: Mode = mode ?? (this.speedNow > 0.5 ? 'pursue' : 'idle');
      // Wander and return travel as idle: walking means patrolling.
      if (m === 'idle' && this.speedNow > 0.5) m = 'wander';
      if (m !== this.brain.mode) {
        setMode(this.brain, m);
        this.brain.events.length = 0;
        this.playStateClip(m);
      }
      this.brain.t += dt;
      if (this.brain.mode === 'attack') this.brain.attackT += dt;
    }
    if (this.species.fly || this.species.water) g.position.set(x, y - this.proto.centerOff, z);
    else g.position.set(x, y - this.proto.feetOff, z);
    g.rotation.y = yaw;
    this.paceClip();
    this.mixer?.update(dt);
    if (this.state === 'dead') this.deadT += dt;
    this.lungeX = this.lungeZ = 0; // the snapshot position is absolute
    this.present();
  }

  /**
   * Drive a tamed mount: stand at the feet position (x, y, z), face `yaw`
   * and walk when moving. No AI, no perception, no attacks.
   */
  presentMount(dt: number, x: number, y: number, z: number, yaw: number, moving: boolean): void {
    this.setState(moving ? 'wander' : 'idle');
    const g = this.group;
    g.position.set(x, y - this.proto.feetOff, z);
    g.rotation.y = yaw;
    this.mixer?.update(dt);
  }

  /** Unit facing (x, z) for the headshot front test: the creature turns to
   *  face the player, so the head is in this direction. */
  heading(out: { x: number; z: number }): { x: number; z: number } {
    out.x = Math.sin(this.group.rotation.y);
    out.z = Math.cos(this.group.rotation.y);
    return out;
  }

  /** Feet height of the rendered body (ground, not model origin). */
  feetY(): number {
    return this.group.position.y + this.proto.feetOff;
  }

  /** Hit radius for the raycast ref — scales with the species' world size
   *  (height for ground, wingspan for flyers), not the GLB normalization
   *  factor, so a 1.3 m sheep is ~0.45 m wide to hit. */
  hitRadius(): number {
    const s = this.species;
    if (s.fly) return s.size * 0.45;
    if (s.water) return s.size * 0.4;
    return Math.max(0.25, s.size * 0.35);
  }

  // ------------------------------------------------------------ animation

  private clipFor(state: string): string | null {
    const c = this.species.clips;
    switch (state) {
      case 'idle':
      case 'alert':
        return c.idle ?? c.move ?? c.swim ?? c.fly ?? null;
      case 'wander':
      case 'stalk':
      case 'search':
      case 'return':
      case 'pursue':
        if (this.species.fly) return c.fly ?? c.idle ?? null;
        if (this.species.water) return c.swim ?? c.idle ?? null;
        return c.move ?? c.idle ?? null;
      case 'attack':
        // Several GLBs list their walk cycle as the attack (wolf): legs
        // walking on the spot read as nothing. Stand them in the idle pose
        // and let the procedural coil and lunge carry the strike.
        if (!this.species.fly && !this.species.water && c.attack && c.attack === c.move) return c.idle ?? c.attack;
        return c.attack ?? (this.species.fly ? c.fly : c.move) ?? c.idle ?? null;
      case 'flee':
        if (this.species.fly) return c.fly ?? c.idle ?? null;
        if (this.species.water) return c.swim ?? c.idle ?? null;
        return c.move ?? c.idle ?? null;
      case 'dead':
        return c.death ?? c.idle ?? null;
      default: return c.idle ?? null;
    }
  }

  private timeScaleFor(state: string): number {
    const s = this.species;
    if (s.mod) {
      // Single-clip species: pace the one clip per state.
      switch (state) {
        case 'idle': case 'alert': return 0.25;
        case 'wander': case 'return': case 'search': return 0.5;
        case 'stalk': return 0.7;
        case 'pursue': case 'flee': return 1.0;
        case 'attack': return 1.3;
        case 'dead': return 0.8;
        default: return 0.3;
      }
    }
    switch (state) {
      case 'idle': return 1;
      case 'alert': return 0.6;
      case 'wander': case 'return': case 'search': return 0.7;
      case 'stalk': return 0.8;
      case 'pursue': case 'flee': return 1.15;
      case 'attack': return 1.2;
      case 'dead': return 1;
      default: return 1;
    }
  }

  /** Is this state's clip a ground locomotion cycle (stride follows speed)? */
  private strides(state: string): boolean {
    const s = this.species;
    if (s.fly || s.water || s.mod) return false;
    return state === 'wander' || state === 'stalk' || state === 'pursue' || state === 'flee' ||
      state === 'search' || state === 'return';
  }

  /** Match a walk cycle to the ground speed, so a chase reads as a run and
   *  a stalk as a slow prowl, not a walk clip sliding at sprint speed. */
  private paceClip(): void {
    const st = this.brain.mode;
    if (!this.current || !this.strides(st)) return;
    const a = this.actions[this.current];
    // One cycle covers about two body heights at time scale 1.
    const ts = Math.max(0.45, Math.min(2.8, this.speedNow / Math.max(0.6, this.species.size * 2)));
    a.setEffectiveTimeScale(ts);
  }

  private playStateClip(state: string): void {
    this.currentState = state;
    const name = this.clipFor(state);
    if (!name || !this.actions[name]) return;
    const a = this.actions[name];
    const prev = this.current ? this.actions[this.current] : null;

    // Attack-only species (bat/dragon) hold the first frame when idle.
    if (this.species.attackOnce && (state === 'idle' || state === 'alert')) {
      a.reset().play();
      a.paused = true;
      a.time = 0;
      a.setEffectiveWeight(1);
      if (prev) prev.stop();
      this.current = name;
      return;
    }

    if (name === this.current) {
      // Same clip for the new state (common for attackOnce species whose
      // attack/fly/idle share one animation): re-arm the loop mode instead of
      // staying clamped on the finished one-shot.
      const once = (this.species.attackOnce && state === 'attack') || state === 'dead';
      a.paused = false;
      a.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
      a.clampWhenFinished = once;
      if (once && a.time >= a.getClip().duration) a.reset();
      a.play();
      a.setEffectiveTimeScale(this.timeScaleFor(state));
      return;
    }
    a.reset();
    a.setEffectiveTimeScale(this.timeScaleFor(state));
    const once = (this.species.attackOnce && state === 'attack') || state === 'dead';
    if (once) {
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
    } else {
      a.setLoop(THREE.LoopRepeat, Infinity);
      a.clampWhenFinished = false;
    }
    a.play();
    if (prev) {
      // Deaths blend out of the current pose (and its flinch); attackOnce
      // strikes still cut so the windup reads.
      if (state === 'dead') prev.crossFadeTo(a, 0.12, false);
      else if (once) prev.stop();
      else prev.crossFadeTo(a, state === 'attack' ? 0.08 : 0.25, false);
    }
    this.current = name;
  }

  // ----------------------------------------------------------------- AI

  /** Force a mode (tests, captures, flyer checks): clip follows. */
  setState(state: CreatureState): void {
    if (state === this.state) return;
    setMode(this.brain, state);
    this.playStateClip(state);
  }

  /** A hit came from (x, z): hostile species turn on the attacker, prey and
   *  badly hurt predators run. */
  hurt(x: number, z: number): void {
    brainHurt(this.brain, this.species, this.senses, x, z, this.hp / this.hp0);
  }

  update(dt: number, player: PlayerInfo, env: CreatureEnv): void {
    this.hitT += dt;
    this.dtNow = dt;
    this.group.position.x -= this.lungeX;
    this.group.position.z -= this.lungeZ;
    this.lungeX = this.lungeZ = 0;
    if (this.state === 'dead') {
      this.deadT += dt;
      this.mixer?.update(dt);
      this.present();
      return;
    }
    const s = this.species;
    const b = this.brain;
    const gp = this.group.position;
    // A mode forced from outside (tests, captures) still gets its clip.
    if (b.mode !== this.currentState) this.playStateClip(b.mode);

    // ---- perception ------------------------------------------------------
    const dx = player.pos.x - gp.x;
    const dz = player.pos.z - gp.z;
    const dist = Math.hypot(dx, dz);
    const eyeY = this.eyeY();
    const yaw = this.group.rotation.y;
    perceive(b, s, this.senses, {
      dx, dy: player.pos.y + 1.2 - eyeY, dz,
      fx: Math.sin(yaw), fz: Math.cos(yaw),
      night: env.night,
      motion: player.motion,
      los: () => env.los(gp.x, eyeY, gp.z, player.pos.x, player.pos.y + 1.2, player.pos.z),
      noises: env.noises,
      x: gp.x, z: gp.z,
      none: !!player.absent,
    }, dt);

    CTX.x = gp.x; CTX.z = gp.z;
    CTX.dist = player.absent ? Infinity : dist;
    CTX.tx = player.pos.x; CTX.tz = player.pos.z;
    CTX.hpFrac = this.hp / this.hp0;
    CTX.fly = !!s.fly;
    const fire = env.fire(gp.x, gp.z);
    CTX.fireD = fire ? fire.d : Infinity;
    CTX.fireX = fire ? fire.x : 0;
    CTX.fireZ = fire ? fire.z : 0;
    CTX.targetFire = env.targetFire;
    const before = b.mode;
    think(b, s, this.senses, CTX, dt);
    if (b.mode !== before) this.playStateClip(b.mode);

    for (const e of b.events) {
      if (e === 'alert') this.alerted = true;
      else if (e === 'strike') this.strike(player, env, dx, dz, dist);
    }

    // ---- movement ---------------------------------------------------------
    this.move(dt, player, dist, env);
    this.paceClip();
    this.mixer?.update(dt);
    this.present(env);
  }

  /** Sight origin: roughly head height for the body plan. */
  private eyeY(): number {
    const gp = this.group.position;
    if (this.species.fly || this.species.water) return gp.y + this.proto.centerOff;
    return this.y + this.species.size * 0.8;
  }

  /** The attack's strike beat: lands if the player is still in reach, in
   *  sight (nothing bites through a wall) and no rad-town panel screens it. */
  private strike(player: PlayerInfo, env: CreatureEnv, dx: number, dz: number, dist: number): void {
    const s = this.species;
    const gp = this.group.position;
    if (player.absent) return;
    const eye = this.eyeY();
    if (!env.los(gp.x, eye, gp.z, player.pos.x, player.pos.y + 1, player.pos.z)) return;
    const annex = radTown(this.seed);
    const screened = dist < s.attackRange * 1.4 && annex && Math.abs(gp.x - annex.x) < 35 && Math.abs(gp.z - annex.z) < 35 &&
      annex.panels.some(p => panelHit(p, gp.x, this.y + 0.8, gp.z, dx, player.pos.y - this.y, dz, 1));
    if (dist < s.attackRange * 1.4 && !screened) {
      this.onHit(s.damage, gp.x, gp.y + 1, gp.z);
    }
  }

  /**
   * Visual-only body language: a breathing idle, an alerted creature
   * standing tall, a stalker crouched low, a bounding chase, an attack
   * windup squash and a strike stretch. Presentation only - positions, hit
   * timing and AI state are unchanged.
   */
  private present(env: CreatureEnv | null = null): void {
    const p = this.proto.scale;
    const ground = !this.species.fly && !this.species.water;
    let sy = 1;
    let sxz = 1;
    let pitch = 0;
    let bob = 0;
    let lunge = 0;
    const st = this.state;
    if (st === 'idle') {
      const b = Math.sin(this.t * 2.2);
      sy = 1 + 0.012 * b;
      sxz = 1 - 0.006 * b;
    } else if (st === 'alert') {
      // Head up, weight forward: the creature has seen something.
      const k = Math.min(1, this.t / 0.2);
      sy = 1 + 0.04 * k;
      pitch = -0.1 * k;
    } else if (st === 'stalk') {
      sy = 0.86;
      sxz = 1.05;
      pitch = 0.1;
    } else if (st === 'attack') {
      const half = Math.max(0.2, this.species.attackInterval * 0.5);
      if (!this.hitDealt) {
        // Coil: crouch, nose down, weight shifted back.
        const k = Math.min(1, this.attackT / half);
        sy = 1 - 0.12 * k;
        sxz = 1 + 0.08 * k;
        pitch = 0.12 * k;
        lunge = -0.15 * k;
      } else {
        // Strike: spring forward and up, then settle back over 0.3 s.
        const u = Math.min(1, (this.attackT - half) / 0.3);
        const out = Math.sin(Math.PI * u);
        sy = 1 + 0.1 * out;
        sxz = 1 - 0.05 * out;
        pitch = -0.22 * out;
        lunge = 0.5 * out - 0.15 * (1 - u);
      }
    }
    if (ground && this.speedNow > 3.5 && (st === 'pursue' || st === 'flee')) {
      // Bounding gait: a body pitch and lift per stride on top of the cycle.
      this.gait += this.speedNow / Math.max(0.6, this.species.size * 1.6) * this.dtNow * Math.PI * 2;
      const k = Math.min(1, (this.speedNow - 3.5) / 4);
      pitch += 0.09 * k * Math.sin(this.gait);
      bob = this.species.size * 0.06 * k * Math.abs(Math.sin(this.gait));
    }
    // Hit reaction: a short rear-back and squash, presentation only.
    const f = this.hitT < FLINCH ? Math.sin(Math.PI * this.hitT / FLINCH) : 0;
    const g = this.group;
    if (this.state === 'dead') {
      this.presentDeath(f);
      return;
    }
    g.rotation.x = -0.2 * f + (ground ? pitch : 0);
    g.rotation.z = 0;
    if (bob) g.position.y += bob;
    if (ground && lunge) {
      // Along the heading, scaled by body size; undone before the next move.
      // A lunge never pokes the body into a wall.
      const m = lunge * this.species.size;
      const lx = Math.sin(g.rotation.y) * m, lz = Math.cos(g.rotation.y) * m;
      if (!env?.solid(g.position.x + lx, g.position.z + lz, this.y, this.species.size)) {
        this.lungeX = lx;
        this.lungeZ = lz;
        g.position.x += lx;
        g.position.z += lz;
      }
    }
    sy *= 1 - 0.08 * f;
    sxz *= 1 + 0.05 * f;
    g.scale.set(p * sxz, p * sy, p * sxz);
  }

  /** How this body plan dies. Clip deaths keep their authored motion. */
  private deathStyle(): 'collapse' | 'slump' | 'clip' | 'tumble' | 'swim' | 'none' {
    const s = this.species;
    if (s.fly) return 'tumble';
    if (s.water) return 'swim';
    if (s.id === 'slime') return 'slump';
    return s.clips.death ? 'clip' : 'collapse';
  }

  /**
   * Death pose blended from the hit flinch: quadrupeds without a death clip
   * roll onto the side away from the hit while their legs stop, slimes slump
   * flat, clip deaths ease in from the flinch. Every body settles into the
   * ground over the last half second before the (unchanged) despawn.
   */
  private presentDeath(flinch: number): void {
    const p = this.proto.scale;
    const g = this.group;
    const t = this.deadT;
    const style = this.deathStyle();
    const size = this.species.size;
    let sy = 1, sxz = 1, rx = 0, rz = 0, lift = 0;
    // Flinch -> death: the killing blow's recoil keeps playing out (it fades
    // by itself after FLINCH), so the death starts from the hit pose.
    const carry = -0.2 * flinch;
    if (style === 'collapse') {
      // Knees give (0-0.25 s), then the body tips over (0.15-0.7 s) with a
      // small settle bounce. Legs freeze as the weight goes.
      const buckle = smooth01(t / 0.25);
      const fall = smooth01((t - 0.15) / 0.55);
      const bounce = t > 0.7 ? Math.sin(Math.min(1, (t - 0.7) / 0.25) * Math.PI) * 0.06 : 0;
      // Roll about the body's long axis onto the far side; pitch (buckle and
      // flinch) about the other horizontal axis.
      const roll = this.hitSide * (1.42 * fall - bounce);
      const pitch = carry + 0.12 * buckle * (1 - fall);
      if (longAxisX(this.proto)) { rx = roll; rz = pitch; } else { rz = roll; rx = pitch; }
      sy = 1 - 0.1 * buckle * (1 - fall);
      lift = size * 0.16 * fall;
      if (this.mixer) this.mixer.timeScale = Math.max(0, 1 - t / 0.45);
    } else if (style === 'slump') {
      const k = smooth01(t / 0.6);
      const wobble = Math.sin(t * 18) * 0.06 * (1 - k);
      sy = 1 - 0.62 * k + wobble;
      sxz = 1 + 0.38 * k - wobble * 0.5;
      rx = carry;
    } else if (style === 'tumble') {
      // Wings stop, the body drops with a tumble and lands on the ground.
      const fall = smooth01((t - 0.05) / 1.05);
      const target = terrainHeight(g.position.x, g.position.z, this.seed) - this.proto.feetOff;
      const sink = smooth01((t - 1.5) / 0.5);
      g.position.y = this.deathBaseY + (target - this.deathBaseY) * fall - size * 0.3 * sink;
      const spin = smooth01(t / 0.85);
      const bounce = t > 0.9 ? Math.sin(Math.min(1, (t - 0.9) / 0.3) * Math.PI) * 0.05 : 0;
      if (longAxisX(this.proto)) {
        rx = carry + 0.35 * spin;
        rz = this.hitSide * (2.4 * spin - bounce);
      } else {
        rx = carry + (0.8 * spin - bounce);
        rz = this.hitSide * 1.1 * spin;
      }
      sy = 1 - 0.06 * fall;
    } else if (style === 'swim') {
      // Belly-up at the surface in reachable water; deep bodies settle.
      const bed = terrainHeight(g.position.x, g.position.z, this.seed);
      const deep = WATER_LEVEL - bed > 4;
      const target = deep
        ? bed - this.proto.feetOff
        : WATER_LEVEL - 0.12 - this.proto.centerOff;
      const drift = smooth01(t / (deep ? 1.5 : 1.1));
      g.position.y = this.deathBaseY + (target - this.deathBaseY) * drift;
      const roll = Math.PI * smooth01(t / 0.8);
      rx = carry;
      if (longAxisX(this.proto)) rx += roll; else rz = roll;
      if (!deep && t > 1.1) g.position.y += Math.sin((t - 1.1) * 3) * 0.025 * (1 - smooth01((t - 1.5) / 0.5));
      sy = 1 - 0.04 * drift;
    } else if (style === 'clip') {
      rx = carry;
      sy = 1 - 0.05 * smooth01(t / 0.5);
    } else {
      const k = Math.min(1, t / 1.5);
      sy = 1 - 0.25 * k;
      sxz = 1 + 0.1 * k;
    }
    if (style === 'collapse' || style === 'slump' || style === 'clip') {
      // Settle into the ground instead of popping out at despawn.
      const sink = smooth01((t - 1.5) / 0.5);
      g.position.y = this.deathBaseY + lift - size * 0.45 * sink;
      sy *= 1 - 0.4 * sink;
    }
    g.rotation.x = rx;
    g.rotation.z = rz;
    g.scale.set(p * sxz, p * sy, p * sxz);
  }

  private move(dt: number, player: PlayerInfo, dist: number, env: CreatureEnv): void {
    const s = this.species;
    const gp = this.group.position;
    const st = this.state;
    if (st === 'dead') return;

    if (s.fly) {
      // Raptor stoop: patrol = lazy circle around the HOME point at
      // terrain-relative altitude (circling the player made them permanently
      // inside their own sight radius); pursue = dive at the player; attack =
      // lunge, then pull away on a personal arc so a pack doesn't stack on
      // the player; flee = climb.
      const [lo, hi] = s.altitude ?? [15, 25];
      const ground = terrainHeight(gp.x, gp.z, this.seed);
      if (st === 'pursue' || st === 'attack' || st === 'stalk') {
        // Dive at the player while it is in sight, else at where it was.
        const lost = this.brain.sinceSeen > 0.5;
        let tx = lost ? this.brain.lastX : player.pos.x;
        let ty = lost ? ground + lo : player.pos.y;
        let tz = lost ? this.brain.lastZ : player.pos.z;
        let sp = s.speed * 2;
        if (st === 'attack' && this.hitDealt) {
          // Pull away: away from the player, offset on a personal lateral
          // arc, climbing back toward hover altitude.
          sp = s.speed * 1.2;
          const d = dist || 1;
          const ax = (gp.x - player.pos.x) / d, az = (gp.z - player.pos.z) / d;
          tx = gp.x + ax * 12 + Math.cos(this.orbitA) * 6;
          tz = gp.z + az * 12 + Math.sin(this.orbitA) * 6;
          ty = Math.max(ground + hi, gp.y + 4);
        } else if (st === 'attack') {
          sp = s.speed * 1.6;
          if (dist < s.attackRange * 0.7) {
            // Hover at strike range: lunging through the player parked the
            // flyer on top of them (its hit sphere ate every shot).
            sp = 0;
            tx = gp.x;
            tz = gp.z;
            ty = Math.max(ground + lo + 1, gp.y);
          }
        }
        const tdx = tx - gp.x, tdy = ty - gp.y, tdz = tz - gp.z;
        const td = Math.hypot(tdx, tdy, tdz) || 1;
        gp.x += (tdx / td) * sp * dt;
        gp.y += (tdy / td) * sp * dt;
        gp.z += (tdz / td) * sp * dt;
        this.group.rotation.y = Math.atan2(tdx, tdz);
        this.speedNow = sp;
        return;
      }
      if (st === 'flee') {
        this.orbitA += dt * 1.2;
        gp.x = player.pos.x + Math.sin(this.orbitA) * (this.orbitR + 10);
        gp.z = player.pos.z + Math.cos(this.orbitA) * (this.orbitR + 10);
        gp.y = Math.min(ground + hi + 6, gp.y + s.speed * 0.5 * dt);
        this.group.rotation.y = Math.atan2(Math.cos(this.orbitA), -Math.sin(this.orbitA));
        return;
      }
      // Patrol, alert, search and return: lazy circle around the home point.
      const busy = st !== 'idle';
      this.orbitA += dt * (busy ? 0.5 : 0.25);
      const r = busy ? this.orbitR : this.orbitR * 0.5;
      gp.x = this.homeX + Math.sin(this.orbitA) * r;
      gp.z = this.homeZ + Math.cos(this.orbitA) * r;
      gp.y += (ground + lo + (hi - lo) * 0.5 - gp.y) * Math.min(1, dt * 0.4);
      this.group.rotation.y = Math.atan2(Math.cos(this.orbitA), -Math.sin(this.orbitA));
      return;
    }

    if (s.water) {
      // Swim a circle at fixed depth; pursue closes in on the player.
      if (st === 'pursue' || st === 'attack' || st === 'stalk') {
        const speed = st === 'attack' ? s.speed * 0.3 : s.speed;
        const d = dist || 1;
        gp.x += ((player.pos.x - gp.x) / d) * speed * dt;
        gp.z += ((player.pos.z - gp.z) / d) * speed * dt;
        this.group.rotation.y = Math.atan2(player.pos.x - gp.x, player.pos.z - gp.z);
      } else if (st !== 'idle' && st !== 'alert') {
        const speed = s.speed * (st === 'flee' ? 1.15 : 0.4);
        this.orbitA += dt * 0.4;
        gp.x += Math.cos(this.orbitA) * speed * dt;
        gp.z += -Math.sin(this.orbitA) * speed * dt;
        this.group.rotation.y = Math.atan2(Math.cos(this.orbitA), -Math.sin(this.orbitA));
      }
      // Stay above the lake bed.
      const bed = terrainHeight(gp.x, gp.z, this.seed) + 0.3;
      gp.y = Math.max(this.y, bed);
      return;
    }

    // Ground: the brain says where and how fast; this walks the heightfield.
    CTX.x = gp.x; CTX.z = gp.z;
    CTX.dist = player.absent ? Infinity : dist;
    CTX.tx = player.pos.x; CTX.tz = player.pos.z;
    const w = steer(this.brain, s, this.senses, CTX, STEER);
    const wx = w.x - gp.x, wz = w.z - gp.z;
    const wd = Math.hypot(wx, wz);
    let moved = 0;
    if (w.speed > 0 && wd > 0.05) {
      const step = Math.min(wd, w.speed * dt);
      const nx = gp.x + (wx / wd) * step, nz = gp.z + (wz / wd) * step;
      // Land animals stop at deep water (a swimmer escapes), at rad-town
      // panels and at placed walls: they slide along, never through.
      if (terrainHeight(nx, nz, this.seed) >= WATER_LEVEL - 0.5) {
        const ox = gp.x, oz = gp.z;
        const annex = radTown(this.seed);
        const near = annex && Math.abs(nx - annex.x) < 35 && Math.abs(nz - annex.z) < 35;
        // A body already inside a piece (built around it) may walk out.
        const stuck = env.solid(gp.x, gp.z, this.y, s.size);
        const free = (x: number, z: number): boolean =>
          (stuck || !env.solid(x, z, this.y, s.size)) &&
          !(near && annex!.panels.some(p => overlapsPanel(p, x, this.y, z, 0.3, s.size)));
        if (free(nx, gp.z)) gp.x = nx;
        if (free(gp.x, nz)) gp.z = nz;
        moved = Math.hypot(gp.x - ox, gp.z - oz);
      }
    }
    // Face the way it moves; a creature standing its ground faces its focus.
    // A hunter turns fast enough that a chase reads as a straight line.
    const look = moved > 0 || w.face || (st === 'idle' && this.brain.known && this.brain.awareness > 0.1);
    if (look) {
      const fx = moved > 0 ? wx : (st === 'idle' ? this.brain.lastX - gp.x : wx);
      const fz = moved > 0 ? wz : (st === 'idle' ? this.brain.lastZ - gp.z : wz);
      if (Math.abs(fx) + Math.abs(fz) > 1e-4) {
        const rate = st === 'pursue' || st === 'attack' || st === 'alert' ? 12 : st === 'idle' ? 2 : 6;
        const dRot = wrapAngle(Math.atan2(fx, fz) - this.group.rotation.y);
        this.group.rotation.y += dRot * Math.min(1, dt * rate);
      }
    }
    this.speedNow += (moved / Math.max(dt, 1e-4) - this.speedNow) * Math.min(1, dt * 10);
    const ty = terrainHeight(gp.x, gp.z, this.seed);
    this.y += (ty - this.y) * Math.min(1, dt * 10);
    gp.y = this.y - this.proto.feetOff;
  }

  /** True once the death animation has finished (manager despawns). */
  get deadDone(): boolean {
    return this.deadT > 2;
  }

  /** A hit landed at (x, z): play the flinch and remember the side. */
  react(x: number, z: number): void {
    this.hitT = 0;
    const gp = this.group.position;
    const yaw = this.group.rotation.y;
    // Local right is (cos yaw, -sin yaw); fall away from the impact side.
    const side = (x - gp.x) * Math.cos(yaw) - (z - gp.z) * Math.sin(yaw);
    this.hitSide = side > 0 ? 1 : -1;
  }

  kill(): void {
    if (this.state === 'dead') return;
    this.hp = 0;
    this.deathBaseY = this.group.position.y;
    this.setState('dead');
  }
}
