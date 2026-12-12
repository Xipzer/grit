import * as THREE from 'three';
import { radTown, panelHit, overlapsPanel } from '../world/radTown';
import { WATER_LEVEL, terrainHeight } from '../world/terrain';
import { Species } from './creatures';

/**
 * One live creature: cloned GLB proto + AnimationMixer + a small
 * state machine (idle/wander -> alert -> pursue/attack or flee -> dead).
 *
 * Ground types walk the heightfield; flyers orbit at altitude and dive;
 * water types swim in a circle at depth. Sight is a cone (distance +
 * facing dot), hearing is a radius (gunshots, ...).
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
}

export interface NoiseEvent {
  x: number;
  y: number;
  z: number;
  r: number;
}

export type CreatureState =
  | 'idle' | 'wander' | 'alert' | 'pursue' | 'attack' | 'flee' | 'dead';

const V = new THREE.Vector3();

export class Creature {
  readonly id: string;
  readonly species: Species;
  readonly group: THREE.Group;
  readonly hp0: number;
  hp: number;
  state: CreatureState = 'idle';
  /** Horse breed (coat) this instance spawned with; null for other species. */
  variant: string | null = null;
  /** Set when a hostile creature first notices the player; the manager
   *  consumes it (audio caption cue). */
  alerted = false;

  private mixer: THREE.AnimationMixer | null = null;
  private actions: Record<string, THREE.AnimationAction> = {};
  private current: string | null = null;
  private proto: CreatureProto;
  private seed: number;
  private t = 0; // time in current state
  private moveDir = new THREE.Vector3(0, 0, 1);
  private orbitA: number;
  private orbitR: number;
  private homeX: number; // flyers circle their spawn point, not the player
  private homeZ: number;
  private y: number; // feet y (ground) or body y (flyers/water)
  private attackT = 0;
  private hitDealt = false;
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
      if (this.state === 'idle' && this.species.attackOnce) this.playStateClip('idle');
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
  presentRemote(dt: number, x: number, y: number, z: number, yaw: number, hp: number): void {
    this.hp = hp;
    if (hp <= 0 && this.state !== 'dead') this.kill();
    const g = this.group;
    if (this.species.fly || this.species.water) g.position.set(x, y - this.proto.centerOff, z);
    else g.position.set(x, y - this.proto.feetOff, z);
    g.rotation.y = yaw;
    this.mixer?.update(dt);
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
      case 'idle': return c.idle ?? c.move ?? c.swim ?? c.fly ?? null;
      case 'wander':
      case 'pursue':
        if (this.species.fly) return c.fly ?? c.idle ?? null;
        if (this.species.water) return c.swim ?? c.idle ?? null;
        return c.move ?? c.idle ?? null;
      case 'attack':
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
        case 'idle': return 0.25;
        case 'wander': return 0.5;
        case 'pursue': case 'flee': return 1.0;
        case 'attack': return 1.3;
        case 'dead': return 0.8;
        default: return 0.3;
      }
    }
    switch (state) {
      case 'idle': return 1;
      case 'wander': return 0.7;
      case 'pursue': case 'flee': return 1.15;
      case 'attack': return 1.2;
      case 'dead': return 1;
      default: return 1;
    }
  }

  private playStateClip(state: string): void {
    const name = this.clipFor(state);
    if (!name || !this.actions[name]) return;
    const a = this.actions[name];
    const prev = this.current ? this.actions[this.current] : null;

    // Attack-only species (bat/dragon) hold the first frame when idle.
    if (this.species.attackOnce && state === 'idle') {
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

  /** Sight radius: nocturnal species hunt at night, sleep by day. */
  private sightRadius(night: boolean): number {
    const s = this.species;
    if (s.passive && s.aggro <= 0) return 0;
    if (night) return s.aggro * (s.nocturnal ? 1.5 : 0.45);
    return s.aggro * (s.nocturnal ? 0.4 : 1);
  }

  private canSee(p: PlayerInfo, night: boolean): boolean {
    const r = this.sightRadius(night);
    if (r <= 0) return false;
    const dx = p.pos.x - this.group.position.x;
    const dy = p.pos.y - this.group.position.y;
    const dz = p.pos.z - this.group.position.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > r) return false;
    if (this.species.fly) return true; // flyers see all around
    // Facing cone: within ~108 deg of the direction the body faces.
    const fx = Math.sin(this.group.rotation.y);
    const fz = Math.cos(this.group.rotation.y);
    const inv = 1 / (dist || 1);
    return dx * fx * inv + dz * fz * inv > -0.3;
  }

  private heard(noise: NoiseEvent | null): boolean {
    if (!noise) return false;
    const dx = noise.x - this.group.position.x;
    const dz = noise.z - this.group.position.z;
    return Math.hypot(dx, dz) < noise.r;
  }

  private setState(state: CreatureState): void {
    if (state === this.state) return;
    // A hostile creature noticing the player: an alert edge for captions.
    if (state === 'alert' && !this.species.passive && (this.state === 'idle' || this.state === 'wander')) {
      this.alerted = true;
    }
    this.state = state;
    this.t = 0;
    this.attackT = 0;
    this.hitDealt = false;
    if (state === 'wander' || state === 'flee') {
      const a = Math.random() * Math.PI * 2;
      this.moveDir.set(Math.sin(a), 0, Math.cos(a));
    }
    this.playStateClip(state);
  }

  update(dt: number, player: PlayerInfo, night: boolean, noise: NoiseEvent | null): void {
    this.hitT += dt;
    if (this.state === 'dead') {
      this.deadT += dt;
      this.mixer?.update(dt);
      this.present();
      return;
    }
    this.t += dt;
    const s = this.species;
    const gp = this.group.position;

    // ---- perception ------------------------------------------------------
    const sees = this.canSee(player, night);
    const hears = this.heard(noise);
    const dx = player.pos.x - gp.x;
    const dz = player.pos.z - gp.z;
    const dist = Math.hypot(dx, dz);

    if (this.state === 'idle' || this.state === 'wander') {
      if (sees || hears) {
        this.setState(s.passive ? 'flee' : 'alert');
      } else if (this.state === 'idle' && this.t > 2 + Math.random() * 4) {
        this.setState('wander');
      } else if (this.state === 'wander' && this.t > 3 + Math.random() * 5) {
        this.setState('idle');
      }
    } else if (this.state === 'alert') {
      // Face the player, then commit.
      this.group.rotation.y = Math.atan2(dx, dz);
      if (this.t > 0.35) this.setState(s.passive ? 'flee' : 'pursue');
      if (!sees && !hears && this.t > 2) this.setState('idle');
    } else if (this.state === 'pursue') {
      if (!sees && this.t > 3) {
        this.setState('idle');
      } else if (dist < s.attackRange) {
        this.setState('attack');
      } else if (dist > s.aggro * 2.5) {
        this.setState('idle');
      }
    } else if (this.state === 'attack') {
      this.attackT += dt;
      // The hit lands at the midpoint of the attack interval.
      if (!this.hitDealt && this.attackT >= s.attackInterval * 0.5) {
        this.hitDealt = true;
        const annex = radTown(this.seed);
        const screened = dist < s.attackRange * 1.4 && annex && Math.abs(gp.x - annex.x) < 35 && Math.abs(gp.z - annex.z) < 35 &&
          annex.panels.some(p => panelHit(p, gp.x, this.y + 0.8, gp.z, dx, player.pos.y - this.y, dz, 1));
        if (dist < s.attackRange * 1.4 && !screened) {
          this.onHit(s.damage, gp.x, gp.y + 1, gp.z);
        }
      }
      if (s.fly) {
        // Fliers stay in attack through the pull-away (hard timeout after).
        if (dist > s.attackRange * 2.5 || this.attackT >= s.attackInterval * 3) {
          this.setState(dist < s.aggro ? 'pursue' : 'idle');
        }
      } else if (this.attackT >= s.attackInterval) {
        this.setState(dist < s.aggro ? 'pursue' : 'idle');
      }
    } else if (this.state === 'flee') {
      if (this.t > 4 + Math.random() * 3) this.setState('idle');
      if (dist < 1.2) this.setState('idle'); // cornered
    }

    // ---- movement ---------------------------------------------------------
    this.move(dt, player, dist);
    this.mixer?.update(dt);
    this.present();
  }

  /**
   * Visual-only telegraph: a breathing idle, an attack windup squash and a
   * strike stretch. Presentation only - positions, hit timing and AI state
   * are unchanged.
   */
  private present(): void {
    const p = this.proto.scale;
    let sy = 1;
    let sxz = 1;
    if (this.state === 'idle') {
      const b = Math.sin(this.t * 2.2);
      sy = 1 + 0.012 * b;
      sxz = 1 - 0.006 * b;
    } else if (this.state === 'attack') {
      const half = Math.max(0.2, this.species.attackInterval * 0.5);
      if (!this.hitDealt) {
        const k = Math.min(1, this.attackT / half);
        sy = 1 - 0.12 * k;
        sxz = 1 + 0.08 * k;
      } else {
        sy = 1.1;
        sxz = 0.95;
      }
    }
    // Hit reaction: a short rear-back and squash, presentation only.
    const f = this.hitT < FLINCH ? Math.sin(Math.PI * this.hitT / FLINCH) : 0;
    const g = this.group;
    if (this.state === 'dead') {
      this.presentDeath(f);
      return;
    }
    g.rotation.x = -0.2 * f;
    g.rotation.z = 0;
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

  private move(dt: number, player: PlayerInfo, dist: number): void {
    const s = this.species;
    const gp = this.group.position;

    if (this.state === 'idle' || this.state === 'dead') {
      if (this.state === 'idle' && !s.fly && !s.water) {
        // Idle animals slowly turn toward the player when it is close.
        if (dist < 6) {
          const want = Math.atan2(player.pos.x - gp.x, player.pos.z - gp.z);
          let dRot = want - this.group.rotation.y;
          while (dRot > Math.PI) dRot -= Math.PI * 2;
          while (dRot < -Math.PI) dRot += Math.PI * 2;
          this.group.rotation.y += dRot * Math.min(1, dt * 2);
        }
      }
      return;
    }

    let speed = 0;
    if (this.state === 'wander') speed = s.speed * 0.4;
    else if (this.state === 'pursue' || this.state === 'flee') speed = s.speed * (this.state === 'flee' ? 1.15 : 1);
    else if (this.state === 'alert') speed = 0;
    else if (this.state === 'attack') speed = s.speed * 0.3; // lunge in place

    if (s.fly) {
      // Raptor stoop: idle/wander = lazy circle around the HOME point at
      // terrain-relative altitude (circling the player made them permanently
      // inside their own sight radius); pursue = dive at the player; attack =
      // lunge, then pull away on a personal arc so a pack doesn't stack on
      // the player; flee = climb.
      const [lo, hi] = s.altitude ?? [15, 25];
      const ground = terrainHeight(gp.x, gp.z, this.seed);
      if (this.state === 'pursue' || this.state === 'attack') {
        let tx = player.pos.x, ty = player.pos.y, tz = player.pos.z;
        let sp = s.speed * 2;
        if (this.state === 'attack' && this.hitDealt) {
          // Pull away: away from the player, offset on a personal lateral
          // arc, climbing back toward hover altitude.
          sp = s.speed * 1.2;
          const d = dist || 1;
          const ax = (gp.x - player.pos.x) / d, az = (gp.z - player.pos.z) / d;
          tx = gp.x + ax * 12 + Math.cos(this.orbitA) * 6;
          tz = gp.z + az * 12 + Math.sin(this.orbitA) * 6;
          ty = Math.max(ground + hi, gp.y + 4);
        } else if (this.state === 'attack') {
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
        return;
      }
      if (this.state === 'flee') {
        this.orbitA += dt * 1.2;
        gp.x = player.pos.x + Math.sin(this.orbitA) * (this.orbitR + 10);
        gp.z = player.pos.z + Math.cos(this.orbitA) * (this.orbitR + 10);
        gp.y = Math.min(ground + hi + 6, gp.y + s.speed * 0.5 * dt);
        this.group.rotation.y = Math.atan2(Math.cos(this.orbitA), -Math.sin(this.orbitA));
        return;
      }
      // idle/wander: lazy circle around the home point.
      this.orbitA += dt * (this.state === 'wander' ? 0.5 : 0.25);
      const r = this.state === 'wander' ? this.orbitR : this.orbitR * 0.5;
      gp.x = this.homeX + Math.sin(this.orbitA) * r;
      gp.z = this.homeZ + Math.cos(this.orbitA) * r;
      gp.y += (ground + lo + (hi - lo) * 0.5 - gp.y) * Math.min(1, dt * 0.4);
      this.group.rotation.y = Math.atan2(Math.cos(this.orbitA), -Math.sin(this.orbitA));
      return;
    }

    if (s.water) {
      // Swim a circle at fixed depth; pursue closes in on the player.
      if (this.state === 'pursue' || this.state === 'attack') {
        const d = dist || 1;
        gp.x += ((player.pos.x - gp.x) / d) * speed * dt;
        gp.z += ((player.pos.z - gp.z) / d) * speed * dt;
        this.group.rotation.y = Math.atan2(player.pos.x - gp.x, player.pos.z - gp.z);
      } else {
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

    // Ground: walk the heightfield.
    let dir = this.moveDir;
    if (this.state === 'pursue' || this.state === 'attack') {
      const d = dist || 1;
      V.set((player.pos.x - gp.x) / d, 0, (player.pos.z - gp.z) / d);
      dir = V;
    } else if (this.state === 'flee') {
      const d = dist || 1;
      V.set(-(player.pos.x - gp.x) / d, 0, -(player.pos.z - gp.z) / d);
      dir = V;
    }
    if (speed > 0) {
      const nx = gp.x + dir.x * speed * dt, nz = gp.z + dir.z * speed * dt;
      const annex = radTown(this.seed);
      if (annex && Math.abs(nx - annex.x) < 35 && Math.abs(nz - annex.z) < 35) {
        if (!annex.panels.some(p => overlapsPanel(p, nx, this.y, gp.z, 0.3, s.size))) gp.x = nx;
        if (!annex.panels.some(p => overlapsPanel(p, gp.x, this.y, nz, 0.3, s.size))) gp.z = nz;
      } else { gp.x = nx; gp.z = nz; }
      const targetRot = Math.atan2(dir.x, dir.z);
      let dRot = targetRot - this.group.rotation.y;
      while (dRot > Math.PI) dRot -= Math.PI * 2;
      while (dRot < -Math.PI) dRot += Math.PI * 2;
      this.group.rotation.y += dRot * Math.min(1, dt * 8);
    }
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
