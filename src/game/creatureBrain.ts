import type { Species } from './creatures';

/**
 * Creature decision layer, shared by the solo client (Creature.ts) and the
 * dedicated server (net/sim/SimCreatures.ts). Pure: no THREE, no DOM, no
 * world access. The host supplies what the creature perceives each frame
 * and applies the movement this layer asks for.
 *
 * Detection is an awareness meter (0..1) toward one target. Sight fills it
 * (range, field of view, line of sight, light and how the target moves);
 * hearing and touch fill it without line of sight; it drains when nothing
 * is perceived. The mode follows the meter:
 *
 *   idle / wander (patrol near home)
 *     -> alert   awareness crossed NOTICE: stop, face, growl or bark
 *     -> stalk   hostile pack hunters circle in before committing
 *     -> pursue  hostile: run straight at the target
 *     -> attack  telegraphed: windup, strike at the midpoint, recover
 *     -> search  lost sight: go to the last known spot and sniff around
 *     -> return  gave up (search timed out, leash, chase too long): walk home
 *   passive species: alert -> flee. Badly hurt predators flee too.
 *
 * Tuning references (behaviour, not code): Rust's wolf rework (vision cone
 * with a short all-round "feel" radius, crouch/sprint scaling sight, howl
 * pack calls, circling before a charge, giving up after a while) and the
 * calm -> suspicious -> alerted ladder common to survival AI.
 */

export type Mode =
  | 'idle' | 'wander' | 'alert' | 'stalk' | 'pursue' | 'attack'
  | 'flee' | 'search' | 'return' | 'dead';

/** Wire order for the snapshot (3 bits, 0 reserved). Never reorder: old
 *  clients. Wander, return and dead travel as idle (the client reads the
 *  motion and hp for those). */
export const MODE_LIST: Mode[] = ['idle', 'alert', 'stalk', 'pursue', 'attack', 'flee', 'search'];

export function wireMode(m: Mode): number {
  const i = MODE_LIST.indexOf(m);
  return i < 0 ? 0 : i;
}

/** How the local player is being treated, for the HUD indicator. */
export type AlertLevel = 'calm' | 'noticing' | 'alert' | 'hostile';

export const NOTICE = 0.3;

export interface Senses {
  /** Daylight sight range (m) at full alertness. */
  sight: number;
  /** cos(half field of view). */
  fovCos: number;
  /** Notices anything this close, any direction, no line of sight (m). */
  touch: number;
  /** Multiplier on every noise radius. */
  hearing: number;
  /** Seconds an alerted creature stares before it commits. */
  reaction: number;
  /** Seconds without seeing the target before pursuit turns into search. */
  memory: number;
  /** Seconds spent searching the last known spot before giving up. */
  search: number;
  /** Furthest it follows from home before it loses interest (m). */
  leash: number;
  /** Gives up a chase that has not drawn blood after this long (s). */
  patience: number;
  /** Pack hunters circle before committing. */
  stalk: boolean;
  /** Flees below this hp fraction (0 = never). */
  fleeHp: number;
  /** Chase speed (m/s); species.speed when unset. */
  run: number;
  /** Patrol / search walking speed (m/s). */
  walk: number;
}

const DEG = Math.PI / 180;

/** Per-species senses. Anything not listed derives from the species row. */
const TUNING: Record<string, Partial<Senses> & { fov?: number }> = {
  // A player sprints at 8.4 m/s: a wolf at 9.2 wins on open ground, so the
  // way out is breaking line of sight or fighting, as in Rust.
  wolf: { sight: 20, fov: 200, touch: 4, hearing: 1.2, reaction: 0.55, memory: 6, search: 7, leash: 70, patience: 40, stalk: true, fleeHp: 0.2, run: 9.2 },
  dog: { sight: 14, fov: 180, touch: 3, hearing: 1.3, reaction: 0.7, memory: 5, search: 5, leash: 50, patience: 30, fleeHp: 0.25, run: 7.6 },
  cat: { sight: 10, fov: 200, touch: 2.5, hearing: 1.1, reaction: 0.45, memory: 4, search: 4, leash: 35, patience: 20, fleeHp: 0.3, run: 7.2 },
  redfox: { sight: 12, fov: 200, touch: 2.5, hearing: 1.2, reaction: 0.6, memory: 4, search: 5, leash: 40, patience: 25, fleeHp: 0.35, run: 7.4 },
  skeleton: { sight: 18, fov: 160, touch: 3, hearing: 1, reaction: 0.5, memory: 8, search: 8, leash: 45, patience: 60, run: 6 },
  slime: { sight: 8, fov: 360, touch: 2, hearing: 0.6, reaction: 0.8, memory: 3, search: 4, leash: 25, patience: 20, run: 3.2 },
  dartfrog: { sight: 7, fov: 360, touch: 2, hearing: 0.6, reaction: 0.5, memory: 3, search: 3, leash: 20, patience: 15, run: 4.5 },
  bat: { fov: 360, touch: 3, memory: 4, leash: 60 },
  eagle: { fov: 360, touch: 4, memory: 5, leash: 90 },
  dragon: { fov: 360, touch: 6, memory: 10, leash: 120 },
  piranha: { fov: 360, touch: 2, memory: 3, leash: 30 },
};

const cache = new Map<string, Senses>();

export function sensesOf(sp: Species): Senses {
  let s = cache.get(sp.id);
  if (s) return s;
  const t = TUNING[sp.id] ?? {};
  s = {
    sight: t.sight ?? sp.aggro,
    fovCos: Math.cos(((t.fov ?? (sp.passive ? 300 : 200)) / 2) * DEG),
    touch: t.touch ?? (sp.passive ? 2 : 2.5),
    hearing: t.hearing ?? 1,
    reaction: t.reaction ?? (sp.passive ? 0.5 : 0.35),
    memory: t.memory ?? 4,
    search: t.search ?? 5,
    leash: t.leash ?? 50,
    patience: t.patience ?? 30,
    stalk: t.stalk ?? false,
    fleeHp: t.fleeHp ?? 0,
    run: t.run ?? sp.speed,
    walk: t.walk ?? Math.min(sp.speed * 0.4, 2.4),
  };
  cache.set(sp.id, s);
  return s;
}

/** A sound the world made: radius is how far it carries at hearing 1. */
export interface Noise {
  x: number;
  z: number;
  r: number;
  kind: 'step' | 'sprint' | 'harvest' | 'melee' | 'shot' | 'other';
}

/** Standard noise radii (m). */
export const NOISE_R = { step: 4, sprint: 12, harvest: 22, melee: 10, shot: 60 } as const;

export type BrainEvent =
  /** idle/patrol -> alert (first notice) */
  | 'alert'
  /** committed to the hunt */
  | 'hostile'
  /** asks the host to rally the pack */
  | 'call'
  /** attack windup started (telegraph) */
  | 'windup'
  /** attack reached its strike beat: the host checks reach and applies damage */
  | 'strike'
  /** lost the target and gave up */
  | 'lost'
  /** back home and calm */
  | 'calm'
  | 'flee'
  | 'hurt';

export interface Brain {
  mode: Mode;
  /** Seconds in the current mode. */
  t: number;
  awareness: number;
  /** Saw the target this frame. */
  sees: boolean;
  sinceSeen: number;
  /** Last known target position (seen, heard or told by the pack). */
  lastX: number;
  lastZ: number;
  known: boolean;
  homeX: number;
  homeZ: number;
  wanderX: number;
  wanderZ: number;
  /** Seconds the current hunt has lasted (patience). */
  huntT: number;
  attackT: number;
  hitDealt: boolean;
  orbitDir: number;
  stalkR0: number;
  /** Pending pack call: seconds until it lands (< 0 none). */
  callT: number;
  callX: number;
  callZ: number;
  /** Seconds of cooldown after giving up, when the meter fills slower. */
  calmT: number;
  /** Line-of-sight cache. */
  losT: number;
  los: boolean;
  /** Hold time drawn for idle/wander. */
  hold: number;
  events: BrainEvent[];
}

export function createBrain(x: number, z: number, seed = Math.random()): Brain {
  return {
    mode: 'idle', t: 0, awareness: 0, sees: false, sinceSeen: 99,
    lastX: x, lastZ: z, known: false,
    homeX: x, homeZ: z, wanderX: x, wanderZ: z,
    huntT: 0, attackT: 0, hitDealt: false,
    orbitDir: seed < 0.5 ? -1 : 1, stalkR0: 0,
    callT: -1, callX: 0, callZ: 0, calmT: 0,
    losT: 0, los: true,
    hold: 2 + seed * 4,
    events: [],
  };
}

export function isHostile(mode: Mode): boolean {
  return mode === 'stalk' || mode === 'pursue' || mode === 'attack';
}

/** What the HUD indicator should show for this creature. */
export function alertLevel(b: Brain, sp: Species): AlertLevel {
  if (sp.passive || b.mode === 'dead' || b.mode === 'flee') return 'calm';
  if (isHostile(b.mode)) return 'hostile';
  if (b.mode === 'alert' || b.mode === 'search') return 'alert';
  return b.awareness > 0.04 ? 'noticing' : 'calm';
}

export function setMode(b: Brain, mode: Mode): void {
  if (b.mode === mode) return;
  b.mode = mode;
  b.t = 0;
  b.attackT = 0;
  b.hitDealt = false;
  if (mode === 'attack') b.events.push('windup');
}

/** What the creature can sense of its target this frame. */
export interface Percept {
  /** Target minus creature. */
  dx: number;
  dy: number;
  dz: number;
  /** Creature facing (unit, xz). */
  fx: number;
  fz: number;
  night: boolean;
  /** 0 still, 1 walking, 2 sprinting. */
  motion: number;
  /** Line of sight test, called at most a few times a second. */
  los: () => boolean;
  noises: readonly Noise[];
  x: number;
  z: number;
  /** No target to perceive (dead, absent, sandbox). */
  none?: boolean;
}

/** Effective sight range right now. */
export function sightRange(sp: Species, s: Senses, night: boolean): number {
  if (sp.passive && sp.aggro <= 0) return 0;
  const light = night ? (sp.nocturnal ? 1.5 : 0.45) : (sp.nocturnal ? 0.4 : 1);
  return s.sight * light;
}

/** Update the awareness meter from sight, touch and hearing. */
export function perceive(b: Brain, sp: Species, s: Senses, p: Percept, dt: number): void {
  b.sees = false;
  b.sinceSeen += dt;
  b.losT -= dt;
  if (b.calmT > 0) b.calmT -= dt;
  let gain = 0;
  if (!p.none) {
    const flat = Math.hypot(p.dx, p.dz);
    const dist = Math.hypot(flat, p.dy);
    // Sprinting is conspicuous, a still figure is not (Rust: sprint 130%).
    const moveK = p.motion >= 2 ? 1.3 : p.motion >= 1 ? 1 : 0.75;
    const range = sightRange(sp, s, p.night) * moveK;
    if (dist < s.touch && (!sp.passive || sp.aggro > 0)) {
      // Felt: no cone and no sight line needed.
      gain = 4;
      b.sees = true;
    } else if (range > 0 && dist < range) {
      const inv = 1 / (flat || 1);
      const dot = (p.dx * p.fx + p.dz * p.fz) * inv;
      if (sp.fly || dot >= s.fovCos) {
        if (b.losT <= 0) {
          b.los = p.los();
          b.losT = 0.2;
        }
        if (b.los) {
          b.sees = true;
          const k = 1 - dist / range;
          // Close and centred fills in a blink; the edge of sight takes a
          // couple of seconds. Peripheral vision is half as quick.
          const central = dot > 0.5 ? 1 : 0.5;
          gain = (0.45 + 6 * k * Math.sqrt(k)) * central * (p.motion >= 2 ? 1.5 : 1);
        }
      }
    }
  }
  if (b.sees) {
    b.sinceSeen = 0;
    b.lastX = p.x + p.dx;
    b.lastZ = p.z + p.dz;
    b.known = true;
  }
  // Hearing: no line of sight, gives a position but only partial certainty.
  for (const n of p.noises) {
    const r = n.r * s.hearing * (p.night ? 1.15 : 1);
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d >= r) continue;
    const k = 1 - d / r;
    const loud = n.kind === 'shot' ? 0.55 + 0.45 * k : n.kind === 'step' ? 0.1 + 0.3 * k : 0.3 + 0.5 * k;
    if (b.awareness < loud) b.awareness = loud;
    if (!b.sees) {
      b.lastX = n.x;
      b.lastZ = n.z;
      b.known = true;
    }
    if (b.mode === 'idle' || b.mode === 'wander' || b.mode === 'return') {
      b.awareness = Math.max(b.awareness, NOTICE);
    }
  }
  if (gain > 0) {
    // Already suspicious creatures re-acquire faster; one that just gave up
    // is slower to get worked up again.
    const k = (b.mode === 'search' || b.mode === 'alert' ? 1.6 : 1) * (b.calmT > 0 ? 0.5 : 1);
    b.awareness = Math.min(1, b.awareness + gain * k * dt);
  } else if (!isHostile(b.mode)) {
    // An alerted creature holds its suspicion for a moment before it fades.
    const hold = b.mode === 'alert' ? b.t > 2 && b.sinceSeen > 1.2 : b.sinceSeen > 0.4;
    if (hold) b.awareness = Math.max(0, b.awareness - (b.mode === 'alert' ? 0.22 : 0.35) * dt);
  }
}

/** The pack (or a guard post) tells this creature where the target is. */
export function callIn(b: Brain, x: number, z: number, delay: number): void {
  if (b.mode === 'dead' || isHostile(b.mode) || b.mode === 'flee') return;
  if (b.callT >= 0) return;
  b.callT = delay;
  b.callX = x;
  b.callZ = z;
}

/** A hit landed on this creature from (x, z). */
export function hurt(b: Brain, sp: Species, s: Senses, x: number, z: number, hpFrac: number): void {
  if (b.mode === 'dead') return;
  b.events.push('hurt');
  b.lastX = x;
  b.lastZ = z;
  b.known = true;
  b.sinceSeen = 0;
  b.awareness = 1;
  b.huntT = 0;
  if (sp.passive || (s.fleeHp > 0 && hpFrac < s.fleeHp)) {
    if (b.mode !== 'flee') b.events.push('flee');
    setMode(b, 'flee');
    return;
  }
  if (!isHostile(b.mode)) {
    b.events.push('hostile', 'call');
    setMode(b, 'pursue');
  }
}

/** Context the decision step needs beyond the meter. */
export interface ThinkCtx {
  x: number;
  z: number;
  /** Distance to the target (xz), Infinity when there is none. */
  dist: number;
  tx: number;
  tz: number;
  hpFrac: number;
  /** Flyer: stays in attack through its pull-away. */
  fly: boolean;
  rand: () => number;
}

function commit(b: Brain, s: Senses, c: ThinkCtx): void {
  b.huntT = 0;
  b.events.push('hostile', 'call');
  if (s.stalk && !c.fly && c.dist > 9 && c.dist < 40) {
    b.stalkR0 = c.dist;
    setMode(b, 'stalk');
  } else {
    setMode(b, 'pursue');
  }
}

function giveUp(b: Brain): void {
  b.events.push('lost');
  b.awareness = 0;
  b.known = false;
  b.calmT = 6;
  setMode(b, 'return');
}

/** Advance the mode machine one step. */
export function think(b: Brain, sp: Species, s: Senses, c: ThinkCtx, dt: number): void {
  if (b.mode === 'dead') return;
  b.t += dt;
  const passive = !!sp.passive;
  const fromHome = Math.hypot(c.x - b.homeX, c.z - b.homeZ);

  if (b.callT >= 0) {
    b.callT -= dt;
    if (b.callT < 0 && !isHostile(b.mode) && b.mode !== 'flee') {
      b.lastX = b.callX;
      b.lastZ = b.callZ;
      b.known = true;
      // The pack's word is as good as a sighting until memory runs out.
      b.sinceSeen = 0;
      b.awareness = 1;
      b.huntT = 0;
      b.events.push('hostile');
      setMode(b, s.stalk && !c.fly && c.dist > 9 && c.dist < 40 ? 'stalk' : 'pursue');
      if (b.mode === 'stalk') b.stalkR0 = c.dist;
      return;
    }
  }

  switch (b.mode) {
    case 'idle':
    case 'wander':
    case 'return': {
      if (b.awareness >= NOTICE) {
        if (!passive) b.events.push('alert');
        setMode(b, 'alert');
        break;
      }
      if (b.mode === 'return') {
        // Flyers circle their home point, so they are home once inside it.
        if (fromHome < (c.fly ? 24 : 3)) {
          b.events.push('calm');
          setMode(b, 'idle');
        }
      } else if (b.t > b.hold) {
        b.hold = b.mode === 'idle' ? 3 + c.rand() * 5 : 2 + c.rand() * 4;
        if (b.mode === 'idle') {
          // Patrol: a new spot inside the territory.
          const a = c.rand() * Math.PI * 2, r = 3 + c.rand() * 9;
          b.wanderX = b.homeX + Math.cos(a) * r;
          b.wanderZ = b.homeZ + Math.sin(a) * r;
          setMode(b, 'wander');
        } else {
          setMode(b, 'idle');
        }
      }
      break;
    }
    case 'alert': {
      if (passive) {
        if (b.t >= s.reaction && (b.awareness >= 0.6 || c.dist < s.touch * 3)) {
          b.events.push('flee');
          setMode(b, 'flee');
        } else if (b.awareness <= 0.05 && b.t > 1) {
          setMode(b, 'idle');
        }
        break;
      }
      if (b.t >= s.reaction && b.awareness >= 1) {
        commit(b, s, c);
      } else if (b.t >= s.reaction + 1 && !b.sees && b.known && b.awareness > 0.15) {
        // Heard something it cannot see: go and look.
        setMode(b, 'search');
      } else if (b.awareness <= 0.05 && b.t > 1) {
        b.known = false;
        b.events.push('calm');
        setMode(b, fromHome > 6 ? 'return' : 'idle');
      }
      break;
    }
    case 'stalk': {
      b.huntT += dt;
      if (b.sinceSeen > s.memory) setMode(b, 'search');
      else if (c.dist < 6.5 || b.t > 4.5) setMode(b, 'pursue');
      else if (fromHome > s.leash) giveUp(b);
      break;
    }
    case 'pursue': {
      b.huntT += dt;
      if (c.dist < sp.attackRange && b.sinceSeen < 0.5) setMode(b, 'attack');
      else if (b.sinceSeen > s.memory) setMode(b, 'search');
      else if (fromHome > s.leash || b.huntT > s.patience) giveUp(b);
      break;
    }
    case 'attack': {
      b.attackT += dt;
      // The hit lands at the midpoint of the attack interval.
      if (!b.hitDealt && b.attackT >= sp.attackInterval * 0.5) {
        b.hitDealt = true;
        b.huntT = 0;
        b.events.push('strike');
      }
      if (c.fly) {
        if (c.dist > sp.attackRange * 2.5 || b.attackT >= sp.attackInterval * 3) {
          setMode(b, b.sinceSeen < s.memory ? 'pursue' : 'search');
        }
      } else if (b.attackT >= sp.attackInterval) {
        setMode(b, b.sinceSeen < s.memory ? 'pursue' : 'search');
      }
      break;
    }
    case 'search': {
      if (b.awareness >= 1 && b.sees) commit(b, s, c);
      else if (b.t > s.search + 3 || fromHome > s.leash) giveUp(b);
      break;
    }
    case 'flee': {
      if (b.t > b.hold + 2) {
        b.awareness = Math.min(b.awareness, 0.2);
        setMode(b, passive ? 'idle' : 'return');
        if (!passive) b.calmT = 8;
      } else if (passive && c.dist < 1.2) {
        setMode(b, 'idle'); // cornered
      }
      break;
    }
  }
}

/** Ground steering the host applies: a point to head for and a speed. */
export interface Steer {
  x: number;
  z: number;
  speed: number;
  /** Turn toward this point even when standing still. */
  face: boolean;
}

/** Where a ground creature should go this frame. */
export function steer(b: Brain, sp: Species, s: Senses, c: ThinkCtx, out: Steer): Steer {
  out.face = false;
  out.speed = 0;
  out.x = c.x;
  out.z = c.z;
  switch (b.mode) {
    case 'wander':
      out.x = b.wanderX; out.z = b.wanderZ;
      out.speed = Math.hypot(b.wanderX - c.x, b.wanderZ - c.z) > 0.6 ? s.walk : 0;
      break;
    case 'alert':
      out.x = b.lastX; out.z = b.lastZ; out.face = true;
      break;
    case 'stalk': {
      // Circle the target, spiralling in: tangential lope plus a steady
      // pull inward, so a pack fans out around the player before the charge.
      const k = Math.min(1, b.t / 4.5);
      const r = Math.max(6, b.stalkR0 + (6 - b.stalkR0) * k);
      const a = Math.atan2(c.z - c.tz, c.x - c.tx) + b.orbitDir * 0.55;
      out.x = c.tx + Math.cos(a) * r;
      out.z = c.tz + Math.sin(a) * r;
      out.speed = s.run * 0.55;
      break;
    }
    case 'pursue':
      out.x = b.sinceSeen < 0.5 ? c.tx : b.lastX;
      out.z = b.sinceSeen < 0.5 ? c.tz : b.lastZ;
      out.speed = s.run;
      break;
    case 'attack':
      // Close to just inside reach and hold: distance only shrinks.
      out.x = c.tx; out.z = c.tz; out.face = true;
      out.speed = c.dist > sp.attackRange * 0.7 ? s.run * 0.5 : 0;
      break;
    case 'search': {
      const d = Math.hypot(b.lastX - c.x, b.lastZ - c.z);
      if (d > 2) {
        out.x = b.lastX; out.z = b.lastZ; out.speed = Math.max(s.walk, s.run * 0.5);
      } else {
        // Sniff around the spot.
        const a = b.t * 1.3 * b.orbitDir;
        out.x = b.lastX + Math.cos(a) * 3;
        out.z = b.lastZ + Math.sin(a) * 3;
        out.speed = s.walk;
      }
      break;
    }
    case 'return':
      out.x = b.homeX; out.z = b.homeZ;
      out.speed = Math.hypot(b.homeX - c.x, b.homeZ - c.z) > 1 ? s.walk * 1.2 : 0;
      break;
    case 'flee': {
      const dx = c.x - b.lastX, dz = c.z - b.lastZ;
      const d = Math.hypot(dx, dz) || 1;
      out.x = c.x + (dx / d) * 10;
      out.z = c.z + (dz / d) * 10;
      out.speed = (sp.passive ? sp.speed : s.run) * 1.15;
      break;
    }
  }
  return out;
}
