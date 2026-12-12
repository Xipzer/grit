import type { Species } from './creatures';

/**
 * Creature decision layer, shared by the solo client (Creature.ts) and the
 * dedicated server (net/sim/SimCreatures.ts). Pure: no THREE, no DOM, no
 * world access. The host supplies what the creature perceives each frame
 * and applies the movement this layer asks for.
 *
 * Design goal: predators are readable and escapable. A suspicion meter
 * (0..1) fills over half a second to a second and a half while the player
 * is in sight (range, field of view, line of sight, light, how the player
 * moves), faster up close; hearing and a short all-round "feel" radius
 * feed it without sight. Seeing is not the same as attacking: a creature
 * that sees the player beyond its aggro distance only watches and growls.
 *
 *   idle / wander (patrol near home)
 *     -> alert   meter full (or a loud noise): stop, face, bark
 *     -> stalk   pack hunters circle in, growling, before they commit
 *     -> pursue  a straight run at the target
 *     -> attack  telegraphed: windup, strike at the midpoint, recover
 *     -> search  lost sight for a few seconds: sniff the last known spot
 *     -> return  gave up (target too far, search over, leash): walk home,
 *                and stay forgiving for a while
 *   passive species: alert -> flee. Badly hurt predators flee, and
 *   fire-shy ones keep away from lit campfires and torches.
 *
 * References for the behaviour (studied, not copied): sight vs aggro
 * distances and a psyche-driven state machine as in Veloren's agents; a
 * small timed FSM with give-up ranges, line-of-sight bites and fire-shy
 * night wolves as in island-survival; Rust's wolf rework and the complaints
 * about it (spotted from too far, endless packs, no escape); and the
 * stealth-game rule of a filling suspicion meter with a window to react.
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

/** A noise this loud (or louder) makes a calm creature stop and look. */
export const NOTICE = 0.3;

/** Fire: a creature that fears it keeps this far from a flame (m). */
export const FIRE_FEAR_R = 6;
/** A target this close to a flame is out of reach for fire-shy hunters. */
export const FIRE_SAFE_R = 7;

export interface Senses {
  /** Daylight sight range (m): seeing, not attacking. */
  sight: number;
  /** Commits to a hunt only when the target is this close (m). */
  aggro: number;
  /** cos(half field of view). */
  fovCos: number;
  /** Notices anything this close, any direction, no line of sight (m). */
  touch: number;
  /** Multiplier on every noise radius. */
  hearing: number;
  /** Sight multiplier by night (and by day for nocturnal species). */
  nightSight: number;
  daySight: number;
  /** Seconds an alerted creature stares before it commits. */
  reaction: number;
  /** Seconds without seeing the target before the hunt turns into search. */
  memory: number;
  /** Seconds spent searching the last known spot before giving up. */
  search: number;
  /** A hunt ends when the target gets this far away (m). */
  giveUp: number;
  /** Furthest it follows from home before it loses interest (m). */
  leash: number;
  /** Gives up a hunt that has not drawn blood after this long (s). */
  patience: number;
  /** Seconds of forgiveness after giving up: no new hunt unless provoked. */
  forgive: number;
  /** Pack hunters circle before committing. */
  stalk: boolean;
  /** Keeps away from fire and will not hunt a player standing by one. */
  fearsFire: boolean;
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
  // Sees 30 m but only hunts inside 16 m. A player sprints at 8.4 m/s and
  // a wolf runs 9.2, so the ways out are distance before it commits, a
  // wall or a hill between you, a fire, or a fight.
  wolf: {
    sight: 30, aggro: 16, fov: 200, touch: 4, hearing: 1.2, nightSight: 1.15, reaction: 0.6,
    memory: 4, search: 4, giveUp: 40, leash: 70, patience: 35, forgive: 15,
    stalk: true, fearsFire: true, fleeHp: 0.2, run: 9.2,
  },
  dog: {
    sight: 22, aggro: 13, fov: 180, touch: 3, hearing: 1.3, reaction: 0.7,
    memory: 4, search: 4, giveUp: 35, leash: 50, patience: 25, forgive: 12, fleeHp: 0.25, run: 7.6,
  },
  cat: { sight: 10, aggro: 7, fov: 200, touch: 2.5, hearing: 1.1, reaction: 0.45, memory: 3, search: 3, giveUp: 25, leash: 35, patience: 20, fearsFire: true, fleeHp: 0.3, run: 7.2 },
  redfox: { sight: 14, aggro: 9, fov: 200, touch: 2.5, hearing: 1.2, reaction: 0.6, memory: 3, search: 4, giveUp: 28, leash: 40, patience: 20, fearsFire: true, fleeHp: 0.35, run: 7.4 },
  skeleton: { sight: 20, aggro: 15, fov: 160, touch: 3, hearing: 1, reaction: 0.5, memory: 6, search: 6, giveUp: 35, leash: 45, patience: 60, run: 6 },
  slime: { sight: 8, aggro: 6, fov: 360, touch: 2, hearing: 0.6, reaction: 0.8, memory: 3, search: 3, giveUp: 18, leash: 25, patience: 20, run: 3.2 },
  dartfrog: { sight: 7, aggro: 5, fov: 360, touch: 2, hearing: 0.6, reaction: 0.5, memory: 3, search: 3, giveUp: 15, leash: 20, patience: 15, run: 4.5 },
  bat: { fov: 360, touch: 3, memory: 4, giveUp: 40, leash: 60, fearsFire: true },
  eagle: { fov: 360, touch: 4, memory: 5, giveUp: 60, leash: 90 },
  dragon: { fov: 360, touch: 6, memory: 10, giveUp: 90, leash: 120 },
  piranha: { fov: 360, touch: 2, memory: 3, giveUp: 20, leash: 30 },
};

const cache = new Map<string, Senses>();

export function sensesOf(sp: Species): Senses {
  let s = cache.get(sp.id);
  if (s) return s;
  const t = TUNING[sp.id] ?? {};
  const sight = t.sight ?? sp.aggro;
  s = {
    sight,
    aggro: t.aggro ?? sight * 0.65,
    fovCos: Math.cos(((t.fov ?? (sp.passive ? 300 : 200)) / 2) * DEG),
    touch: t.touch ?? (sp.passive ? 2 : 2.5),
    hearing: t.hearing ?? 1,
    // Nocturnal species see far by night and poorly by day; the rest the
    // other way round (wolves are the exception: keener at night).
    nightSight: t.nightSight ?? (sp.nocturnal ? 1.5 : 0.45),
    daySight: t.daySight ?? (sp.nocturnal ? 0.4 : 1),
    reaction: t.reaction ?? (sp.passive ? 0.5 : 0.35),
    memory: t.memory ?? 4,
    search: t.search ?? 4,
    giveUp: t.giveUp ?? Math.max(20, sight * 1.6),
    leash: t.leash ?? 50,
    patience: t.patience ?? 30,
    forgive: t.forgive ?? 10,
    stalk: t.stalk ?? false,
    fearsFire: t.fearsFire ?? false,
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

/** Standard noise radii (m): running, chopping and shooting carry. */
export const NOISE_R = { step: 4, sprint: 12, harvest: 22, melee: 10, shot: 50 } as const;

export type BrainEvent =
  /** idle/patrol -> alert (first notice) */
  | 'alert'
  /** committed to the hunt */
  | 'hostile'
  /** asks the host to rally the pack */
  | 'call'
  /** a low growl while watching or stalking (readability) */
  | 'growl'
  /** attack windup started (telegraph) */
  | 'windup'
  /** attack reached its strike beat: the host checks reach, sight and applies damage */
  | 'strike'
  /** lost the target and gave up */
  | 'lost'
  /** back home and calm */
  | 'calm'
  /** backed off from fire */
  | 'deterred'
  | 'flee'
  | 'hurt';

export interface Brain {
  mode: Mode;
  /** Seconds in the current mode. */
  t: number;
  awareness: number;
  /** Saw (or felt) the target this frame. */
  sees: boolean;
  sinceSeen: number;
  /** Seconds since the last noise it heard. */
  heardT: number;
  /** Last known target position (seen, heard or told by the pack). */
  lastX: number;
  lastZ: number;
  known: boolean;
  homeX: number;
  homeZ: number;
  wanderX: number;
  wanderZ: number;
  /** What it runs from while fleeing. */
  fleeX: number;
  fleeZ: number;
  /** Seconds the current hunt has lasted (patience). */
  huntT: number;
  attackT: number;
  hitDealt: boolean;
  orbitDir: number;
  stalkR0: number;
  /** Seconds to the next growl. */
  growlT: number;
  /** Pending pack call: seconds until it lands (< 0 none). */
  callT: number;
  callX: number;
  callZ: number;
  /** Forgiveness left after giving up: no new hunt unless provoked. */
  calmT: number;
  /** Line-of-sight cache. */
  losT: number;
  los: boolean;
  /** Hold time drawn for idle/wander/flee. */
  hold: number;
  events: BrainEvent[];
}

export function createBrain(x: number, z: number, seed = Math.random()): Brain {
  return {
    mode: 'idle', t: 0, awareness: 0, sees: false, sinceSeen: 99, heardT: 99,
    lastX: x, lastZ: z, known: false,
    homeX: x, homeZ: z, wanderX: x, wanderZ: z, fleeX: x, fleeZ: z,
    huntT: 0, attackT: 0, hitDealt: false,
    orbitDir: seed < 0.5 ? -1 : 1, stalkR0: 0, growlT: 0,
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
  b.growlT = 0.8;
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

/** Effective sight range right now (before how the target moves). */
export function sightRange(sp: Species, s: Senses, night: boolean): number {
  if (sp.passive && sp.aggro <= 0) return 0;
  return s.sight * (night ? s.nightSight : s.daySight);
}

/** Update the suspicion meter from sight, touch and hearing. */
export function perceive(b: Brain, sp: Species, s: Senses, p: Percept, dt: number): void {
  b.sees = false;
  b.sinceSeen += dt;
  b.heardT += dt;
  b.losT -= dt;
  if (b.calmT > 0) b.calmT -= dt;
  let gain = 0;
  if (!p.none) {
    const flat = Math.hypot(p.dx, p.dz);
    const dist = Math.hypot(flat, p.dy);
    // Sprinting is conspicuous, a still figure is not.
    const moveK = p.motion >= 2 ? 1.3 : p.motion >= 1 ? 1 : 0.75;
    const range = sightRange(sp, s, p.night) * moveK;
    const felt = dist < s.touch && (!sp.passive || sp.aggro > 0);
    const inv = 1 / (flat || 1);
    const dot = (p.dx * p.fx + p.dz * p.fz) * inv;
    if ((felt || (range > 0 && dist < range && (sp.fly || dot >= s.fovCos))) && b.losT <= 0) {
      b.los = p.los();
      b.losT = 0.2;
    }
    if (felt && b.los) {
      // Felt: any direction, but not through a wall, and still not instant.
      gain = 3;
      b.sees = true;
    } else if (range > 0 && dist < range) {
      if (sp.fly || dot >= s.fovCos) {
        if (b.los) {
          b.sees = true;
          // Full suspicion takes 0.5 s point blank and 1.5 s at the edge of
          // sight; the corner of the eye is slower, a sprint quicker.
          const central = dot > 0.5 ? 1 : 0.6;
          gain = central * (p.motion >= 2 ? 1.3 : 1) / (0.5 + dist / range);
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
  // Hearing: no line of sight, gives a position but never full certainty.
  for (const n of p.noises) {
    const r = n.r * s.hearing * (p.night ? 1.15 : 1);
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d >= r) continue;
    const k = 1 - d / r;
    const loud = n.kind === 'shot' ? 0.55 + 0.4 * k : n.kind === 'step' ? 0.1 + 0.3 * k : 0.3 + 0.45 * k;
    if (b.awareness < loud) b.awareness = loud;
    b.heardT = 0;
    if (!b.sees) {
      b.lastX = n.x;
      b.lastZ = n.z;
      b.known = true;
    }
  }
  if (gain > 0) {
    // Already suspicious creatures re-acquire faster; one that just gave up
    // is slower to get worked up again.
    const k = (b.mode === 'search' || b.mode === 'alert' ? 1.5 : 1) * (b.calmT > 0 ? 0.5 : 1);
    b.awareness = Math.min(1, b.awareness + gain * k * dt);
  } else if (!isHostile(b.mode)) {
    // An alerted creature holds its suspicion for a moment before it fades.
    const hold = b.mode === 'alert' ? b.t > 2 && b.sinceSeen > 1.2 : b.sinceSeen > 0.4 && b.heardT > 0.4;
    if (hold) b.awareness = Math.max(0, b.awareness - (b.mode === 'alert' ? 0.25 : 0.35) * dt);
  }
}

/** The pack (or a guard post) tells this creature where the target is. */
export function callIn(b: Brain, x: number, z: number, delay: number): boolean {
  if (b.mode === 'dead' || isHostile(b.mode) || b.mode === 'flee' || b.calmT > 0) return false;
  if (b.callT >= 0) return false;
  b.callT = delay;
  b.callX = x;
  b.callZ = z;
  return true;
}

function flee(b: Brain, x: number, z: number, secs: number): void {
  b.fleeX = x;
  b.fleeZ = z;
  b.hold = secs;
  if (b.mode !== 'flee') b.events.push('flee');
  setMode(b, 'flee');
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
  b.calmT = 0; // provoked: forgiveness is over
  if (sp.passive || (s.fleeHp > 0 && hpFrac < s.fleeHp)) {
    flee(b, x, z, 4 + Math.random() * 3);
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
  /** Nearest flame to the creature (Infinity none) and where it is. */
  fireD: number;
  fireX: number;
  fireZ: number;
  /** The target stands by a fire or carries a lit torch. */
  targetFire: boolean;
  rand: () => number;
}

/** A ThinkCtx with no target and no fire (hosts reuse one per frame). */
export function thinkCtx(): ThinkCtx {
  return {
    x: 0, z: 0, dist: Infinity, tx: 0, tz: 0, hpFrac: 1, fly: false,
    fireD: Infinity, fireX: 0, fireZ: 0, targetFire: false, rand: Math.random,
  };
}

function commit(b: Brain, s: Senses, c: ThinkCtx, call: boolean): void {
  b.huntT = 0;
  b.events.push('hostile');
  if (call) b.events.push('call');
  if (s.stalk && !c.fly && c.dist > 9 && c.dist < 40) {
    b.stalkR0 = c.dist;
    setMode(b, 'stalk');
  } else {
    setMode(b, 'pursue');
  }
}

function giveUp(b: Brain, s: Senses): void {
  b.events.push('lost');
  b.awareness = 0;
  b.known = false;
  b.calmT = s.forgive;
  setMode(b, 'return');
}

/** Can this creature start (or keep) a hunt on its target right now? */
function mayHunt(s: Senses, c: ThinkCtx): boolean {
  return !(s.fearsFire && c.targetFire);
}

function growl(b: Brain, dt: number, every: number): void {
  b.growlT -= dt;
  if (b.growlT <= 0) {
    b.growlT = every;
    b.events.push('growl');
  }
}

/** Advance the mode machine one step. */
export function think(b: Brain, sp: Species, s: Senses, c: ThinkCtx, dt: number): void {
  if (b.mode === 'dead') return;
  b.t += dt;
  const passive = !!sp.passive;
  const fromHome = Math.hypot(c.x - b.homeX, c.z - b.homeZ);

  // Fire-shy creatures back off from any flame close to them.
  if (s.fearsFire && c.fireD < FIRE_FEAR_R && b.mode !== 'flee') {
    b.events.push('deterred');
    flee(b, c.fireX, c.fireZ, 2.5);
    return;
  }

  if (b.callT >= 0) {
    b.callT -= dt;
    if (b.callT < 0 && !isHostile(b.mode) && b.mode !== 'flee' && mayHunt(s, c)) {
      b.lastX = b.callX;
      b.lastZ = b.callZ;
      b.known = true;
      // The pack's word is as good as a sighting until memory runs out.
      b.sinceSeen = 0;
      b.awareness = 1;
      commit(b, s, c, false);
      return;
    }
  }

  switch (b.mode) {
    case 'idle':
    case 'wander':
    case 'return': {
      // Seen in full, or a noise loud enough to make it look up.
      const heard = b.heardT === 0 && b.awareness >= NOTICE;
      if (b.awareness >= 1 || heard || (passive && b.awareness >= NOTICE)) {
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
        if (b.t >= s.reaction && (b.awareness >= 0.8 || c.dist < s.touch * 3 || b.heardT < 0.1)) {
          flee(b, b.lastX, b.lastZ, 2 + c.rand() * 4);
        } else if (b.awareness <= 0.05 && b.t > 1) {
          setMode(b, 'idle');
        }
        break;
      }
      // Watching: seen in full but too far (or forgiven, or the target is
      // by a fire). It holds its ground and growls; come closer and it goes.
      const close = c.dist <= s.aggro || c.dist < s.touch;
      if (b.t >= s.reaction && b.awareness >= 1 && b.sees && close && b.calmT <= 0 && mayHunt(s, c)) {
        commit(b, s, c, true);
      } else if (b.sees && b.awareness >= 1) {
        growl(b, dt, 2.6);
      } else if (b.t >= s.reaction + 1 && !b.sees && b.known && b.awareness > 0.15) {
        // Heard (or lost) something it cannot see: go and look.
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
      growl(b, dt, 1.8);
      if (c.dist > s.giveUp || fromHome > s.leash || b.huntT > s.patience) giveUp(b, s);
      else if (b.sinceSeen > s.memory) setMode(b, 'search');
      else if (mayHunt(s, c) && (c.dist < 6.5 || b.t > 4.5)) setMode(b, 'pursue');
      break;
    }
    case 'pursue': {
      b.huntT += dt;
      growl(b, dt, 2.2);
      if (c.dist > s.giveUp || fromHome > s.leash || b.huntT > s.patience) giveUp(b, s);
      else if (!mayHunt(s, c)) {
        // The player reached a fire: hold off and circle at a distance.
        b.events.push('deterred');
        b.stalkR0 = Math.max(c.dist, FIRE_SAFE_R + 4);
        setMode(b, 'stalk');
      } else if (c.dist < sp.attackRange && b.sinceSeen < 0.5) setMode(b, 'attack');
      else if (b.sinceSeen > s.memory) setMode(b, 'search');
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
      const close = c.dist <= s.aggro || c.dist < s.touch;
      if (b.awareness >= 1 && b.sees && close && b.calmT <= 0 && mayHunt(s, c)) commit(b, s, c, false);
      else if (b.t > s.search + 2 || fromHome > s.leash || c.dist > s.giveUp) giveUp(b, s);
      break;
    }
    case 'flee': {
      if (b.t > b.hold) {
        b.awareness = Math.min(b.awareness, 0.2);
        setMode(b, passive ? 'idle' : 'return');
        if (!passive) b.calmT = Math.max(b.calmT, 4);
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
      // A target by a fire is circled outside the firelight.
      const k = Math.min(1, b.t / 4.5);
      const floor = mayHunt(s, c) ? 6 : FIRE_SAFE_R + 4;
      const r = Math.max(floor, b.stalkR0 + (floor - b.stalkR0) * k);
      const a = Math.atan2(c.z - c.tz, c.x - c.tx) + b.orbitDir * 0.55;
      out.x = c.tx + Math.cos(a) * r;
      out.z = c.tz + Math.sin(a) * r;
      out.speed = s.run * 0.55;
      break;
    }
    case 'pursue':
      // A straight line at the target (or where it was last seen).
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
      const dx = c.x - b.fleeX, dz = c.z - b.fleeZ;
      const d = Math.hypot(dx, dz) || 1;
      out.x = c.x + (dx / d) * 10;
      out.z = c.z + (dz / d) * 10;
      out.speed = (sp.passive ? sp.speed : s.run) * 1.15;
      break;
    }
  }
  return out;
}
