/**
 * Isomorphic vehicle simulation (Naval Update, increment 1: rafts).
 *
 * Same contract as movement.ts: the same step runs in the browser
 * (Vehicle) and, later, on the multiplayer server, so client prediction
 * and server authority agree exactly. No three.js, no DOM: plain numbers
 * and a small world interface.
 *
 * The state is serializable (pos, vel, heading, occupants) for the network
 * lane. The origin is the waterline at the hull centre: `y` tracks the sea
 * surface at (x, z), water drag bleeds off speed, sideslip bleeds faster
 * than forward motion (a keel effect), and steering authority grows with
 * speed (a paddled raft only pivots slowly from rest).
 */
import { WATER_LEVEL, terrainHeight } from '../world/terrain.ts';
import { hash2 } from '../world/noise.ts';
import { findSpawn } from '../world/gen.ts';
import { worldFor } from '../world/worldgen.ts';

export type VehicleKind = 'raft' | 'skiff' | 'motorboat' | 'buggy' | 'motorcycle' | 'minicopter';
/** Seconds at full throttle. Idle and unoccupied boats consume nothing. */
export const SKIFF_TANK = 120;
/** The motorboat's smaller tank (fuel-seconds at its burn rate). */
export const MOTORBOAT_TANK = 90;
/** Fuel burned per second at full throttle, relative to the skiff's 1. */
export const MOTORBOAT_BURN = 1.5;
export const SKIFF_SERVICE_SPEED = 0.4;
/** Seconds of fuel one wood adds to a powered boat's tank. */
export const BOAT_FUEL_PER_WOOD = 60;

/** Water hulls with a fuel tank and an engine (skiff, motorboat). */
export const isPoweredBoat = (kind: VehicleKind): boolean => kind === 'skiff' || kind === 'motorboat';
/** Aircraft: fly free of the ground and the sea. */
export const isAircraft = (kind: VehicleKind): boolean => kind === 'minicopter';
/** Every hull with a fuel tank (refuelled with wood through G). */
export const usesFuel = (kind: VehicleKind): boolean => isPoweredBoat(kind) || isAircraft(kind);
/** Tank size in fuel-seconds for a fuelled hull. */
export const boatTank = (kind: VehicleKind): number =>
  kind === 'motorboat' ? MOTORBOAT_TANK : kind === 'minicopter' ? HELI_TANK : SKIFF_TANK;

/** Serializable vehicle state (the multiplayer lane ships this). */
export interface VehicleState {
  kind: VehicleKind;
  /** Only present on powered hulls. Raft snapshots stay byte-compatible. */
  fuel?: number;
  x: number;
  /** Waterline height: tracks the sea surface. */
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Yaw in radians; forward = (-sin, -cos), the player's convention. */
  heading: number;
  /** Yaw rate (rad/s): steering builds and decays with inertia. */
  yawRate: number;
  /** Occupant player ids ('local' in singleplayer). */
  occupants: string[];
  /** True while the hull is touching the bed (shallows / beach). */
  grounded: boolean;
  /** Aircraft attitude (rad): nose-down pitch and right-down roll. */
  pitch?: number;
  roll?: number;
  /** Aircraft main rotor speed, 0..1 of flight RPM: the engine spools it;
   *  with an empty tank the descent keeps it windmilling (autorotation). */
  rpm?: number;
  /** Aircraft passenger seat (a player id, '' or absent when free). The
   *  pilot is occupants[0]; a passenger never flies it. */
  passenger?: string;
  /** Aircraft down on the sea: the engine is flooded (no power, ever
   *  again), the hull floods (HELI_FLOOD_DPS) and at zero it sinks. */
  ditched?: boolean;
  /** A ditched wreck has reached the seabed: the owner removes it. */
  sunk?: boolean;
}

/** One tick of paddle intent. */
export interface VehicleInput {
  /** -1..1: paddle forward/back (W/S); an aircraft's pitch. */
  throttle: number;
  /** -1..1: turn right/left (D/A); an aircraft's roll. */
  steer: number;
  /** Aircraft: -1..1 collective (Space climbs, Ctrl descends). */
  lift?: number;
  /** Aircraft: the heading the pilot is looking along; the nose follows. */
  aimYaw?: number;
  /** Hull integrity as a fraction of full (absent: undamaged). A damaged
   *  hull loses power and drinks more fuel (HULL_CONDITION_EFFECTS). */
  hull?: number;
}

/** The world surface a vehicle sits on. */
export interface VehicleWorld {
  heightAt(x: number, z: number): number;
  /** Placed structures can obstruct powered hulls independently of bed depth. */
  blocksSkiff?(from: VehicleState, x: number, z: number, heading: number): boolean;
  /** Land vehicles: structures, trunks and other hulls at (x, z). */
  vehicleBlocked?(x: number, z: number, radius: number): boolean;
  /** Push-out normal from the nearest obstacle at (x, z), or null when the
   *  spot is clear. Lets a glancing contact slide instead of stopping dead. */
  vehicleContact?(x: number, z: number, radius: number): { x: number; z: number } | null;
  /** Sea surface height at (x, z). Flat WATER_LEVEL today; deep-sea areas
   *  can vary it later. */
  waterLevelAt?(x: number, z: number): number;
  /** Optional finite-world bounds (metres), like MoveWorld. */
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Aircraft: standing trees near (x, z) within r (base y, scale), for
   *  the canopy volumes the rotor and the body can strike at any height. */
  treesNear?(x: number, z: number, r: number): Iterable<TreeLike>;
}

/** A standing tree as the aircraft rule sees it (World and SimWorld objects). */
export interface TreeLike { type: string; x: number; y: number; z: number; scale: number; hp: number }

// Raft tuning. Paddled, heavy and slow to respond, judged against Rust's
// rowboat (top ~4-5 m/s, slow spin-up, coasts a long way) and ARK's raft
// (big turning circle, no pivot): the hull carries momentum and a turn
// builds and settles instead of snapping.
/** Forward thrust at full paddle (m/s^2). */
export const RAFT_ACCEL = 2.6;
/** Reverse paddling is weaker than forward. */
export const RAFT_REVERSE = 0.55;
/** Forward water drag (1/s). Top speed = ACCEL / DRAG ≈ 4.3 m/s. */
export const RAFT_DRAG = 0.6;
/** Sideslip drag (1/s): the hull resists crabbing, so it tracks its nose. */
export const RAFT_LAT_DRAG = 3.2;
/** Max yaw rate at full authority (rad/s). */
export const RAFT_TURN = 0.95;
/** Yaw-rate response (1/s): how fast a turn builds and settles. */
export const RAFT_YAW_RESPONSE = 2.6;
/** Speed (m/s) at which steering authority is full. */
export const RAFT_TURN_SPEED = 2.0;
/** Fraction of authority available from rest (a slow paddle pivot). */
export const RAFT_PIVOT = 0.35;
/** Water depth (m) under which the hull starts to drag on the bed. */
export const RAFT_SHALLOW = 0.6;
/** Water depth (m) under which the hull is aground and cannot advance. */
export const RAFT_AGROUND = 0.15;
/** Hull depth below the waterline (m). The waterline never sits so low that
 *  this much hull would be inside the bed: over a shoal, bank or beach the
 *  hull rides up clear of the ocean floor instead of clipping through it. */
export const HULL_DRAFT = 0.36;

// Land vehicle (buggy) tuning: grip and weight, a brake that becomes a
// reverse, and a slope pull that slows climbs and speeds descents.
export const BUGGY_ACCEL = 9;
export const BUGGY_BRAKE = 14;
export const BUGGY_REVERSE = 0.6;
export const BUGGY_TOP = 13;
export const BUGGY_REVERSE_TOP = 5;
/** Powered drag (1/s) and coasting rolling resistance. */
export const BUGGY_DRAG = 0.28;
export const BUGGY_ROLL = 1.2;
/** Lateral grip: the wheels hold the line, so crabbing dies fast. */
export const BUGGY_LAT_DRAG = 6;
export const BUGGY_TURN = 1.35;
export const BUGGY_YAW_RESPONSE = 8;
/** Speed (m/s) at which steering is at full lock. */
export const BUGGY_TURN_SPEED = 1.8;
/** Share of steering authority kept at a crawl: tight low-speed turns. */
export const BUGGY_PIVOT = 0.15;
/** Slope pull along the nose (m/s^2 per unit grade). */
export const BUGGY_GRAVITY = 5;
/** Collision footprint and tallest step it can climb. */
export const BUGGY_RADIUS = 1.1;
export const BUGGY_STEP = 0.55;
/** Deepest water it will ford: ground this far under the surface blocks it. */
export const BUGGY_FORD = 0.35;
/** Seat height above the chassis base (feet in the footwell). */
export const BUGGY_SEAT = 0.55;

// Motorcycle tuning: lighter and quicker than the buggy. It spins up fast,
// carries less momentum, turns harder at speed and is narrower, so it fits
// between trees and fords a little less water.
export const MOTORCYCLE_ACCEL = 12;
export const MOTORCYCLE_BRAKE = 16;
export const MOTORCYCLE_REVERSE = 0.5;
export const MOTORCYCLE_TOP = 17;
export const MOTORCYCLE_REVERSE_TOP = 4;
export const MOTORCYCLE_DRAG = 0.24;
export const MOTORCYCLE_ROLL = 0.9;
export const MOTORCYCLE_LAT_DRAG = 5;
export const MOTORCYCLE_TURN = 1.8;
export const MOTORCYCLE_YAW_RESPONSE = 9;
export const MOTORCYCLE_TURN_SPEED = 1.2;
/** The bike pivots harder than the buggy at walking pace. */
export const MOTORCYCLE_PIVOT = 0.25;
export const MOTORCYCLE_GRAVITY = 5;
export const MOTORCYCLE_RADIUS = 0.55;
export const MOTORCYCLE_STEP = 0.5;
export const MOTORCYCLE_FORD = 0.3;
export const MOTORCYCLE_SEAT = 0.62;

// Minicopter tuning, judged against Rust's minicopter: a light two-seat-ish
// gyro that hovers hands-off, tilts to translate (~19 m/s flat out), climbs
// and sinks at 5 m/s on the collective, and turns its nose toward where the
// pilot looks. Without a pilot or fuel it has no lift and falls.
/** Seconds of flight in a full tank (it burns while piloted, even idle). */
export const HELI_TANK = 150;
export const HELI_BURN = 1;
/** Largest pitch/roll tilt (rad) and how fast the attitude follows (1/s). */
export const HELI_TILT = 0.38;
export const HELI_TILT_RATE = 3;
/** Horizontal acceleration per unit sin(tilt) (m/s^2) and air drag (1/s). */
export const HELI_THRUST = 26;
export const HELI_DRAG = 0.45;
/** Climb and sink speed at full collective, and how fast it is reached.
 *  The sink is kept under COLLISION_SAFE_SPEED: a full-down landing is
 *  free, a fall is not. */
export const HELI_CLIMB = 5;
export const HELI_SINK = 4;
export const HELI_VERT_RESPONSE = 2.2;
/** Nose-follows-view: gain on the heading error, the yaw-rate limit and
 *  how fast the rate follows (near critically damped: no overshoot). */
export const HELI_YAW_GAIN = 2.5;
export const HELI_YAW_RATE = 1.6;
export const HELI_YAW_RESPONSE = 8;
export const HELI_GRAVITY = 9.8;
export const HELI_TERMINAL = 30;
/** Highest it flies, above sea level. */
export const HELI_CEILING = 220;
export const HELI_RADIUS = 1.3;
/** Pilot feet above the skids. */
export const HELI_SEAT = 0.55;
/** Main rotor radius (m): the disc the landing pad must keep clear. */
export const HELI_ROTOR = 2.4;
/** Rotor disc height above the skids (m) and the airframe's height. */
export const HELI_ROTOR_Y = 2.05;
export const HELI_BODY_H = 1.9;
/** A rotor striking a canopy at speed costs at least this impact (m/s):
 *  about 9 hull per strike (collisionDamage). */
export const HELI_ROTOR_STRIKE = 8;
/** Flooding of a ditched aircraft (hull per second) and a wreck's sink rate. */
export const HELI_FLOOD_DPS = 3;
export const HELI_WRECK_SINK = 0.8;

/** Tree volume per unit of scale, from the authored models (2.5 to 4 m
 *  tall, crowns 0.7 to 1.5 m in half-width at scale 1): crown from 30 %
 *  of the height to the top. */
export const TREE_HEIGHT = 3;
export const TREE_CROWN = 0.95;
const TREE_CROWN_BASE = 0.3;

/** True when an aircraft with its skids at (x, y, z) touches tree `t`:
 *  the airframe (a HELI_RADIUS cylinder HELI_BODY_H tall) against the
 *  trunk or the crown, or the rotor disc against the crown. */
export function heliTreeContact(t: TreeLike, x: number, y: number, z: number): boolean {
  if (t.hp <= 0 || (t.type !== 'tree_oak' && t.type !== 'tree_pine')) return false;
  const h = TREE_HEIGHT * t.scale, top = t.y + h, crownLo = t.y + h * TREE_CROWN_BASE;
  const crown = TREE_CROWN * t.scale * (t.type === 'tree_pine' ? 0.9 : 1);
  const d = Math.hypot(t.x - x, t.z - z);
  const overlap = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
  if (d < TRUNK * t.scale + HELI_RADIUS && overlap(y, y + HELI_BODY_H, t.y, top)) return true;
  if (d < crown + HELI_RADIUS && overlap(y, y + HELI_BODY_H, crownLo, top)) return true;
  const ry = y + HELI_ROTOR_Y;
  return d < crown + HELI_ROTOR && ry > crownLo && ry < top;
}

/** Any tree an aircraft at (x, y, z) touches (the world's treesNear). */
function heliTreeHit(world: VehicleWorld, x: number, y: number, z: number): boolean {
  if (!world.treesNear) return false;
  for (const t of world.treesNear(x, z, TREE_CROWN * 10 + HELI_ROTOR)) if (heliTreeContact(t, x, y, z)) return true;
  return false;
}

/** Hull a ditched aircraft loses to flooding over dt (0 otherwise). */
export const floodDamage = (s: VehicleState, dt: number): number => (s.ditched && !s.sunk ? HELI_FLOOD_DPS * dt : 0);
/** Height above the surface where structures and trunks still matter. */
const HELI_LOW = 3;
/** Engine spool rate (rpm/s) and the rotor's run-down without a pilot. */
export const HELI_SPOOL = 1.2;
/** Autorotation: the steady sink (m/s) of a piloted, unpowered rotor, how
 *  fast the descent winds the rotor back up, and how fast a flare (the
 *  collective held up) spends it. A good flare lands under the damage
 *  threshold; no flare costs a little hull; no rotor speed is a fall. */
export const HELI_AUTO_SINK = 6;
export const HELI_AUTO_WINDUP = 0.5;
export const HELI_FLARE_COST = 0.6;
/** Seat offsets across the bench (m, right = +): pilot left, passenger right. */
export const HELI_PILOT_X = -0.22;
export const HELI_PASSENGER_X = 0.22;
/** Landing pad: everything inside the rotor disc plus this margin must be
 *  clear, and the ground under the disc this flat (m of relief). */
export const HELI_PAD_MARGIN = 0.6;
export const HELI_PAD_RELIEF = 0.9;

/** Handling profile of a wheeled land vehicle (buggy, motorcycle). */
export interface LandSpec {
  accel: number; brake: number; reverse: number; top: number; reverseTop: number;
  drag: number; roll: number; latDrag: number; turn: number; yawResponse: number;
  turnSpeed: number; pivot: number; gravity: number; radius: number; step: number;
  ford: number; seat: number;
}

export const BUGGY_SPEC: LandSpec = {
  accel: BUGGY_ACCEL, brake: BUGGY_BRAKE, reverse: BUGGY_REVERSE, top: BUGGY_TOP, reverseTop: BUGGY_REVERSE_TOP,
  drag: BUGGY_DRAG, roll: BUGGY_ROLL, latDrag: BUGGY_LAT_DRAG, turn: BUGGY_TURN, yawResponse: BUGGY_YAW_RESPONSE,
  turnSpeed: BUGGY_TURN_SPEED, pivot: BUGGY_PIVOT, gravity: BUGGY_GRAVITY, radius: BUGGY_RADIUS,
  step: BUGGY_STEP, ford: BUGGY_FORD, seat: BUGGY_SEAT,
};

export const MOTORCYCLE_SPEC: LandSpec = {
  accel: MOTORCYCLE_ACCEL, brake: MOTORCYCLE_BRAKE, reverse: MOTORCYCLE_REVERSE, top: MOTORCYCLE_TOP,
  reverseTop: MOTORCYCLE_REVERSE_TOP, drag: MOTORCYCLE_DRAG, roll: MOTORCYCLE_ROLL, latDrag: MOTORCYCLE_LAT_DRAG,
  turn: MOTORCYCLE_TURN, yawResponse: MOTORCYCLE_YAW_RESPONSE, turnSpeed: MOTORCYCLE_TURN_SPEED,
  pivot: MOTORCYCLE_PIVOT, gravity: MOTORCYCLE_GRAVITY, radius: MOTORCYCLE_RADIUS, step: MOTORCYCLE_STEP,
  ford: MOTORCYCLE_FORD, seat: MOTORCYCLE_SEAT,
};

/** Handling profile for a land kind, or null for a water hull. */
export function landSpec(kind: VehicleKind): LandSpec | null {
  return kind === 'buggy' ? BUGGY_SPEC : kind === 'motorcycle' ? MOTORCYCLE_SPEC : null;
}

/** Gameplay distances shared by the local interaction and the server. */
export const BOARD_RANGE = 4.5;
export const RAFT_SEAT = -0.45;
export const RAFT_RADIUS = 1.6;

export function withinBoardReach(hull: { x: number; y: number; z: number }, feet: { x: number; y: number; z: number }): boolean {
  return Math.abs(feet.y - hull.y) <= 2.5 && Math.hypot(feet.x - hull.x, feet.z - hull.z) <= BOARD_RANGE;
}

export function raftExit(s: VehicleState) {
  const off = RAFT_RADIUS + 0.4;
  return { x: s.x + Math.cos(s.heading) * off, y: s.y - 0.2, z: s.z - Math.sin(s.heading) * off };
}

/** Collision footprint per hull kind (land radius, else the raft's). */
export const hullRadius = (kind: VehicleKind): number =>
  isAircraft(kind) ? HELI_RADIUS : landSpec(kind)?.radius ?? RAFT_RADIUS;

/** Impacts below this speed (m/s) are bumps; above it the hull takes
 *  COLLISION_DAMAGE per m/s of the excess (a head-on wall at a buggy's
 *  top speed costs about 24 of its 40). */
export const COLLISION_SAFE_SPEED = 5;
export const COLLISION_DAMAGE = 3;
export const collisionDamage = (impact: number): number =>
  impact > COLLISION_SAFE_SPEED ? Math.max(1, Math.round((impact - COLLISION_SAFE_SPEED) * COLLISION_DAMAGE)) : 0;

/** Hull integrity restored by one repair kit (solo and server). */
export const REPAIR_HULL = 20;
/** Full hull integrity for every kind (solo RAFT_HP, server HULL_HP). */
export const HULL_MAX = 40;

/** Damage states, from the hull fraction: intact (75 %+), worn (50 %+),
 *  damaged (25 %+), critical (above 0) and wrecked (0: no seat until a
 *  repair kit patches it). Shared by the client and the server. */
export type HullCondition = 'intact' | 'worn' | 'damaged' | 'critical' | 'wrecked';
export function hullCondition(hp: number, max = HULL_MAX): HullCondition {
  if (hp <= 0) return 'wrecked';
  const f = hp / max;
  return f >= 0.75 ? 'intact' : f >= 0.5 ? 'worn' : f >= 0.25 ? 'damaged' : 'critical';
}
export const HULL_CONDITION_LABEL: Readonly<Record<HullCondition, string>> = {
  intact: 'Intact', worn: 'Worn', damaged: 'Damaged', critical: 'Critical', wrecked: 'Wrecked',
};
/** What a state costs: `power` scales thrust, acceleration, top speed and
 *  climb; `burn` scales the fuel drawn for it (a holed tank and a sick
 *  engine). `smoke` puffs from the engine (0 none .. 1 thick, 2 on fire). */
export const HULL_CONDITION_EFFECTS: Readonly<Record<HullCondition, { power: number; burn: number; smoke: number }>> = {
  intact: { power: 1, burn: 1, smoke: 0 },
  worn: { power: 1, burn: 1, smoke: 0 },
  damaged: { power: 0.85, burn: 1.15, smoke: 1 },
  critical: { power: 0.6, burn: 1.35, smoke: 2 },
  wrecked: { power: 0, burn: 0, smoke: 0 },
};
const effectsOf = (input: VehicleInput) =>
  HULL_CONDITION_EFFECTS[hullCondition((input.hull ?? 1) * HULL_MAX)];

/**
 * The target readout for a hull beside you: its damage state, what E does
 * and, with a repair kit selected, what one kit restores it to. Shared by
 * the solo and the network target.
 *   "Damaged · E · Board · E · Repair → 34/40", "Wrecked · Needs a Repair Kit"
 */
export function hullHint(hp: number, max: number, o: { free: boolean; kit: boolean; passengerSeat?: boolean; upkeep?: string }): string {
  const c = hullCondition(hp, max);
  const fix = o.kit && hp < max ? `E · Repair → ${Math.min(max, Math.max(0, hp) + REPAIR_HULL)}/${max}` : '';
  if (c === 'wrecked') return ['Wrecked', fix || 'Needs a Repair Kit', o.upkeep ?? ''].filter(Boolean).join(' · ');
  const seat = o.free ? 'E · Board' : o.passengerSeat ? 'E · Passenger seat' : 'Occupied';
  return [c === 'intact' ? '' : HULL_CONDITION_LABEL[c], o.upkeep ?? '', seat, fix].filter(Boolean).join(' · ');
}

/**
 * Fleet upkeep (shared by the server and solo, in real seconds): a vehicle
 * nobody has used for VEHICLE_DECAY_GRACE starts to decay, losing a full
 * hull over VEHICLE_DECAY_HOURS, unless it is parked under a roof (a
 * garage). A wreck left unrepaired for WRECK_TTL is cleared away. Riding,
 * refuelling or repairing a vehicle resets its idle clock. The world's seed
 * rafts never decay.
 */
export const VEHICLE_DECAY_GRACE = 30 * 60;
export const VEHICLE_DECAY_HOURS = 4;
export const VEHICLE_DECAY_RATE = HULL_MAX / (VEHICLE_DECAY_HOURS * 3600);
export const WRECK_TTL = 60 * 60;
/** A roof piece this close (horizontally, m) and above the hull shelters it. */
export const GARAGE_REACH = 3;

/** True when a roof covers the vehicle: a garage, where it never decays. */
export function vehicleSheltered(s: { x: number; y: number; z: number },
  placed: Iterable<{ type: string; x: number; y: number; z: number }>): boolean {
  for (const p of placed) {
    if (p.type !== 'roof' || p.y < s.y + 1) continue;
    if (Math.hypot(p.x + 0.5 - s.x, p.z + 0.5 - s.z) <= GARAGE_REACH) return true;
  }
  return false;
}

/** Upkeep clocks a hull carries (seconds; saved). */
export interface HullUpkeep { idle: number; wreckAge: number }

/**
 * Advance one hull's upkeep by dt: the idle clock runs while it stands
 * empty, the wreck clock while it is a wreck. Returns the hull lost to
 * decay this step and whether a wreck is due to be cleared.
 */
export function upkeepStep(u: HullUpkeep, o: { occupied: boolean; hp: number; sheltered: boolean; exempt: boolean }, dt: number):
  { decay: number; clear: boolean } {
  if (o.exempt) { u.idle = 0; u.wreckAge = 0; return { decay: 0, clear: false }; }
  if (o.hp <= 0) {
    u.wreckAge += dt;
    return { decay: 0, clear: u.wreckAge >= WRECK_TTL };
  }
  u.wreckAge = 0;
  if (o.occupied) { u.idle = 0; return { decay: 0, clear: false }; }
  u.idle += dt;
  const decaying = !o.sheltered && u.idle > VEHICLE_DECAY_GRACE;
  return { decay: decaying ? VEHICLE_DECAY_RATE * dt : 0, clear: false };
}

/** Short upkeep status for a hull, or '' when nothing is happening:
 *  "Decaying", "Cleared in 40 min" (a wreck), "Sheltered". */
export function upkeepLabel(u: HullUpkeep, hp: number, sheltered: boolean): string {
  if (hp <= 0) return `Cleared in ${Math.max(1, Math.ceil((WRECK_TTL - u.wreckAge) / 60))} min`;
  if (sheltered) return u.idle > VEHICLE_DECAY_GRACE ? 'Sheltered' : '';
  return u.idle > VEHICLE_DECAY_GRACE ? 'Decaying' : '';
}

/** Extra fuel a second (passenger) seat's weight costs per second. */
export const PASSENGER_BURN = 1.15;
/** Minicopter burn (fuel-seconds per second) by what the rotor is doing:
 *  idling on the skids, descending, hovering (1) and full collective. */
export const HELI_BURN_IDLE = 0.4;
export const HELI_BURN_DESCEND = 0.8;
export const HELI_BURN_CLIMB = 1.5;

/**
 * Fuel drawn per second by a fuelled hull for this input, before the tank
 * runs out: the skiff burns 1 at full throttle, the motorboat 1.5; the
 * minicopter idles at 0.4 on the skids, 1 in a hover, up to 1.5 climbing
 * and 0.8 descending. A passenger adds 15 %, a damaged or critical hull
 * 15 % or 35 %. Idle boats and an unpiloted minicopter burn nothing. The
 * sim spends exactly this, and the helm shows it.
 */
export function fuelBurnRate(s: VehicleState, input: VehicleInput): number {
  if (!usesFuel(s.kind)) return 0;
  const load = (s.passenger ? PASSENGER_BURN : 1) * effectsOf(input).burn;
  if (isAircraft(s.kind)) {
    if (!s.occupants.length) return 0;
    const lift = Math.max(-1, Math.min(1, input.lift ?? 0));
    const base = s.grounded && lift <= 0 ? HELI_BURN_IDLE
      : lift >= 0 ? HELI_BURN + (HELI_BURN_CLIMB - HELI_BURN) * lift
        : HELI_BURN + (HELI_BURN_DESCEND - HELI_BURN) * -lift;
    return base * load;
  }
  const throttle = Math.min(1, Math.abs(input.throttle));
  return throttle * (s.kind === 'motorboat' ? MOTORBOAT_BURN : 1) * load;
}

/** Trunk radius of a tree, by its scale: the canopy is drivable under. */
const TRUNK = 0.45;
const SOLID_PROPS = new Set(['stump', 'stone', 'metal', 'sulfur', 'boulder', 'milcrate', 'airdrop',
  'raft', 'skiff', 'motorboat', 'buggy', 'motorcycle', 'minicopter']);
/** Footprint a world object presents to a land vehicle, or null when the
 *  vehicle drives through it (bushes, hemp, small loot). The client and the
 *  server share this rule, so both stop at the same trunk. */
export function vehicleObstacleRadius(o: { type: string; radius: number; scale: number }): number | null {
  if (o.type === 'tree_oak' || o.type === 'tree_pine') return TRUNK * o.scale;
  return SOLID_PROPS.has(o.type) ? o.radius * o.scale : null;
}

/** Feet height of a seated occupant, before any cosmetic swell or spring. */
export function seatHeight(s: VehicleState): number {
  if (isAircraft(s.kind)) return s.y + HELI_SEAT;
  const spec = landSpec(s.kind);
  return spec ? s.y + spec.seat : s.y + RAFT_SEAT;
}

/** Wire ids for hull kinds (multiplayer snapshot byte). */
export const KIND_CODES: readonly VehicleKind[] = ['raft', 'skiff', 'motorboat', 'buggy', 'motorcycle', 'minicopter'];

/** Kits that deploy a server-owned hull in multiplayer, and their kind. */
export const NET_VEHICLE_KITS: Readonly<Record<string, VehicleKind>> = {
  buggy_kit: 'buggy', motorcycle_kit: 'motorcycle', motorboat_kit: 'motorboat', minicopter_kit: 'minicopter',
};

interface SiteWorld {
  heightAt(x: number, z: number): number;
  /** False outside a finite world (with margin). */
  inBounds(x: number, z: number): boolean;
}

/** Where a land kit parks: `ahead` m in front of the feet on dry, gentle
 *  ground, or the reason it cannot. Obstacles are the caller's check. */
export function landParkSite(kind: VehicleKind, feet: { x: number; z: number }, yaw: number, w: SiteWorld): string | { x: number; z: number } {
  const ahead = kind === 'motorcycle' ? 3 : kind === 'minicopter' ? 4.5 : 3.5;
  // The minicopter needs a flatter pad for its skids.
  const maxRelief = kind === 'motorcycle' ? 1.8 : kind === 'minicopter' ? 1.0 : 1.6;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const x = feet.x + fx * ahead, z = feet.z + fz * ahead;
  if (!w.inBounds(x, z)) return 'Too close to the edge of the world';
  if (w.heightAt(x, z) < WATER_LEVEL + 0.3) return 'Find dry ground';
  let lo = Infinity, hi = -Infinity;
  for (const along of [-1.5, 0, 1.5]) for (const across of [-1, 0, 1]) {
    const h = w.heightAt(x + fx * along - fz * across, z + fz * along + fx * across);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  if (hi - lo > maxRelief || lo < WATER_LEVEL + 0.2) return 'Find clear, level, dry ground';
  return { x, z };
}

/**
 * Landing pad rule for a minicopter set down at (x, z): the whole rotor disc
 * (MINICOPTER rotor radius + HELI_PAD_MARGIN) must be dry, flat to within
 * HELI_PAD_RELIEF, and free of anything the blades would strike. `strike`
 * answers whether a point is obstructed (a trunk or canopy, a structure,
 * another hull). Returns the reason it cannot land there, or null.
 */
export function heliPadProblem(x: number, z: number, w: SiteWorld,
  strike: (x: number, z: number, radius: number) => boolean): string | null {
  if (!w.inBounds(x, z)) return 'Too close to the edge of the world';
  const disc = HELI_ROTOR + HELI_PAD_MARGIN;
  let lo = Infinity, hi = -Infinity;
  for (let ring = 0; ring <= 2; ring++) {
    const r = disc * ring / 2, n = ring ? 8 * ring : 1;
    for (let k = 0; k < n; k++) {
      const a = k / n * Math.PI * 2;
      const h = w.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  if (lo < WATER_LEVEL + 0.2) return 'The pad must be dry';
  if (hi - lo > HELI_PAD_RELIEF) return 'Find flatter ground for the skids';
  if (strike(x, z, disc)) return 'Clear the rotor disc (trees, structures, vehicles)';
  return null;
}

/** Pilot or passenger seat feet position (rotated with the heading). */
export function heliSeat(s: VehicleState, passenger: boolean): { x: number; y: number; z: number } {
  const across = passenger ? HELI_PASSENGER_X : HELI_PILOT_X;
  return { x: s.x + Math.cos(s.heading) * across, y: s.y + HELI_SEAT, z: s.z - Math.sin(s.heading) * across };
}

/** Kinds with a second seat: the minicopter's bench and the motorboat's
 *  stern bench. The passenger never drives and is the shooter seat: the
 *  held weapon fires from it (a driver's hands are on the controls). */
export const hasPassengerSeat = (kind: VehicleKind): boolean => kind === 'minicopter' || kind === 'motorboat';

/** Motorboat stern bench: how far behind the helm the passenger sits (m). */
export const BOAT_PASSENGER_BACK = 0.62;

/** Feet position of the driver's or the passenger's seat. `heave` is the
 *  client's cosmetic swell (the server passes 0). */
export function seatPoint(s: VehicleState, passenger: boolean, heave = 0): { x: number; y: number; z: number } {
  if (isAircraft(s.kind)) return heliSeat(s, passenger);
  const y = seatHeight(s) + heave;
  if (passenger && s.kind === 'motorboat') {
    // Nose toward -z: the stern is +sin/+cos of the heading.
    return { x: s.x + Math.sin(s.heading) * BOAT_PASSENGER_BACK, y, z: s.z + Math.cos(s.heading) * BOAT_PASSENGER_BACK };
  }
  return { x: s.x, y, z: s.z };
}

/** Where a boat kit launches: 4 m ahead with water under the keel and both
 *  beams, from the waterline. Obstacles are the caller's check. */
export function waterLaunchSite(feet: { x: number; y: number; z: number }, yaw: number, w: SiteWorld): string | { x: number; z: number } {
  if (Math.abs(feet.y - WATER_LEVEL) > 3) return 'Approach the waterline';
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const x = feet.x + fx * 4, z = feet.z + fz * 4;
  for (const along of [-2.35, 0, 2.35]) for (const across of [-1.2, 0, 1.2]) {
    const px = x + fx * along - fz * across, pz = z + fz * along + fx * across;
    if (!w.inBounds(px, pz)) return 'Face back into the bay';
    if (w.heightAt(px, pz) > WATER_LEVEL - 0.6) return 'Aim towards deeper water';
  }
  return { x, z };
}

export function createVehicleState(
  kind: VehicleKind,
  x: number,
  z: number,
  heading = 0,
): VehicleState {
  return {
    kind, x, y: WATER_LEVEL, z, vx: 0, vy: 0, vz: 0,
    ...(usesFuel(kind) ? { fuel: 0 } : {}),
    heading, yawRate: 0, occupants: [], grounded: false,
    ...(isAircraft(kind) ? { pitch: 0, roll: 0, rpm: 0, grounded: true } : {}),
  };
}

const waterAt = (w: VehicleWorld, x: number, z: number): number =>
  w.waterLevelAt ? w.waterLevelAt(x, z) : WATER_LEVEL;

/** Advance one step. Pure: mutates `s` from (s, input, world, dt) only.
 *  Returns the impact speed (m/s) lost to an obstacle, shore or structure
 *  this step (0 when the move was free); hull damage is the caller's. */
export function stepVehicle(
  s: VehicleState,
  input: VehicleInput,
  world: VehicleWorld,
  dt: number,
): number {
  const throttle = Math.max(-1, Math.min(1, input.throttle));
  const steer = Math.max(-1, Math.min(1, input.steer));
  const spec = landSpec(s.kind);
  if (spec) return stepLand(s, throttle, steer, world, dt, spec, effectsOf(input).power);
  if (isAircraft(s.kind)) return stepHeli(s, throttle, steer, input, world, dt);

  // Buoyancy: the waterline relaxes onto the sea surface at (x, z).
  const water = waterAt(world, s.x, s.z);
  s.y += (water - s.y) * Math.min(1, dt * 6);
  s.vy = 0;

  const floor = world.heightAt(s.x, s.z);
  const depth = water - floor;
  // Hull clearance: never let the hull bottom sit inside the bed. In the
  // open ocean the floor is far below and this is a no-op; over a shoal,
  // bank or beach the hull rides up instead of clipping the ocean floor.
  if (s.y - floor < HULL_DRAFT) s.y = floor + HULL_DRAFT;
  // 0 in open water, 1 at the aground line: the bed drags the hull.
  const shoal = Math.max(0, Math.min(1, (RAFT_SHALLOW - depth) / (RAFT_SHALLOW - RAFT_AGROUND)));

  // Decompose velocity into forward / sideslip relative to the heading.
  const fx = -Math.sin(s.heading);
  const fz = -Math.cos(s.heading);
  let fwd = s.vx * fx + s.vz * fz;
  let lat = s.vx * -fz + s.vz * fx; // right = (-fz, fx) = (cos h, -sin h)

  // Paddle thrust along the heading; reverse strokes are weaker.
  const thrust = throttle >= 0 ? throttle : throttle * RAFT_REVERSE;
  const fx0 = effectsOf(input);
  if (isPoweredBoat(s.kind)) {
    const fuel = s.fuel ?? 0;
    // The motorboat's engine drinks faster than the skiff's boiler, and
    // the extra burn is what makes it the quicker hull. A passenger and a
    // damaged hull draw more for the same push (fuelBurnRate).
    const want = fuelBurnRate(s, input) * dt;
    const burn = Math.min(fuel, want);
    s.fuel = fuel - burn;
    // A partial last drop powers just its fraction of the tick.
    const work = Math.abs(throttle) * dt * (s.kind === 'motorboat' ? MOTORBOAT_BURN : 1) * (want > 0 ? burn / want : 0);
    fwd += Math.sign(thrust) * work * 5.8 * fx0.power * (throttle < 0 ? RAFT_REVERSE : 1);
  } else {
    fwd += thrust * RAFT_ACCEL * fx0.power * dt;
  }

  // Water drag (exponential, frame-rate independent). Shoal water grinds.
  const drag = RAFT_DRAG * (1 + shoal * 6);
  const latDrag = RAFT_LAT_DRAG * (1 + shoal * 2);
  fwd *= Math.exp(-drag * dt);
  lat *= Math.exp(-latDrag * dt);

  // Steering: the target yaw rate scales with authority (speed), and the
  // actual rate eases toward it, so turns build and settle with weight.
  // Positive steer (D) turns right = decreasing yaw (player convention).
  const speed = Math.hypot(fwd, lat);
  const pivot = isPoweredBoat(s.kind) ? 0 : RAFT_PIVOT;
  const authority = pivot + (1 - pivot) * Math.min(1, speed / RAFT_TURN_SPEED);
  // Paddling backward steers the stern, like a car in reverse.
  const dir = fwd < -0.2 ? -1 : 1;
  // The motorboat is the nimble hull: quicker steering and a snappier
  // response than the heavy skiff.
  const turn = s.kind === 'motorboat' ? RAFT_TURN * 1.3 : RAFT_TURN;
  const response = s.kind === 'motorboat' ? RAFT_YAW_RESPONSE * 1.35 : RAFT_YAW_RESPONSE;
  const targetRate = -steer * turn * authority * dir;
  s.yawRate += (targetRate - s.yawRate) * (1 - Math.exp(-response * dt));
  const nextHeading = s.heading + s.yawRate * dt;

  // Recompose in the new heading frame: momentum carries through the turn
  // and the sideslip drag pulls it onto the nose.
  const nfx = -Math.sin(nextHeading);
  const nfz = -Math.cos(nextHeading);
  s.vx = nfx * fwd - nfz * lat;
  s.vz = nfz * fwd + nfx * lat;

  // Integrate, but never advance onto dry land: a move that ends aground
  // is cancelled (the hull stops at the shore; reverse paddles it off).
  const nx = s.x + s.vx * dt;
  const nz = s.z + s.vz * dt;
  let impact = 0;
  if (isPoweredBoat(s.kind) && (nx !== s.x || nz !== s.z || nextHeading !== s.heading) &&
      world.blocksSkiff?.(s, nx, nz, nextHeading)) {
    impact = Math.hypot(s.vx, s.vz);
    s.vx = s.vz = s.yawRate = 0;
    return impact;
  }
  s.heading = nextHeading;
  const nDepth = waterAt(world, nx, nz) - world.heightAt(nx, nz);
  if (nDepth < RAFT_AGROUND && nDepth < depth) {
    impact = Math.hypot(s.vx, s.vz);
    s.vx = 0;
    s.vz = 0;
    s.grounded = true;
  } else {
    s.x = nx;
    s.z = nz;
    s.grounded = depth < RAFT_AGROUND;
  }

  const b = world.bounds;
  if (b) {
    if (s.x < b.minX) { s.x = b.minX; s.vx = 0; }
    else if (s.x > b.maxX) { s.x = b.maxX; s.vx = 0; }
    if (s.z < b.minZ) { s.z = b.minZ; s.vz = 0; }
    else if (s.z > b.maxZ) { s.z = b.maxZ; s.vz = 0; }
  }
  return impact;
}

/**
 * Land vehicle step: terrain-following suspension, grip, brake/reverse and
 * slope pull. The chassis sits exactly on the ground at its centre (the
 * browser adapter tilts the body with the slope); a move is refused when it
 * would enter water deeper than a ford, climb a wall or hit a structure,
 * trunk or another hull, so the vehicle can never sink, fly or clip through.
 */
function stepLand(
  s: VehicleState,
  throttle: number,
  steer: number,
  world: VehicleWorld,
  dt: number,
  spec: LandSpec,
  power = 1,
): number {
  const ground = world.heightAt(s.x, s.z);
  s.y = ground;
  s.vy = 0;
  s.grounded = true;

  const fx = -Math.sin(s.heading);
  const fz = -Math.cos(s.heading);
  let fwd = s.vx * fx + s.vz * fz;
  let lat = s.vx * -fz + s.vz * fx;

  // W accelerates; S brakes hard, then reverses once nearly stopped.
  // A damaged engine pulls weaker and tops out lower; brakes still bite.
  if (throttle > 0) fwd += throttle * spec.accel * power * dt;
  else if (throttle < 0) fwd += throttle * (fwd > 0.3 ? spec.brake : spec.accel * spec.reverse) * dt;

  // The grade along the nose always pulls downhill.
  const grade = (world.heightAt(s.x + fx * 1.2, s.z + fz * 1.2) -
    world.heightAt(s.x - fx * 1.2, s.z - fz * 1.2)) / 2.4;
  fwd -= grade * spec.gravity * dt;

  fwd *= Math.exp(-(throttle === 0 ? spec.roll : spec.drag) * dt);
  fwd = Math.max(-spec.reverseTop, Math.min(spec.top * Math.max(power, 0.01), fwd));
  lat *= Math.exp(-spec.latDrag * dt);

  // A wheeled vehicle turns only while rolling; reversing swaps the sense.
  // A pivot share keeps the steering tight at a crawl instead of fading to
  // nothing with speed.
  const speed = Math.hypot(fwd, lat);
  const authority = spec.pivot + (1 - spec.pivot) * Math.min(1, speed / spec.turnSpeed);
  const target = -steer * spec.turn * authority * (fwd < -0.3 ? -1 : 1);
  s.yawRate += (target - s.yawRate) * (1 - Math.exp(-spec.yawResponse * dt));
  const nextHeading = s.heading + s.yawRate * dt;

  const nfx = -Math.sin(nextHeading);
  const nfz = -Math.cos(nextHeading);
  s.vx = nfx * fwd - nfz * lat;
  s.vz = nfz * fwd + nfx * lat;

  const dx = s.vx * dt, dz = s.vz * dt;
  const nx = s.x + dx;
  const nz = s.z + dz;
  let impact = 0;
  const canEnter = (x: number, z: number): boolean => {
    const h = world.heightAt(x, z);
    return h >= waterAt(world, x, z) - spec.ford
      && h - ground <= spec.step
      && world.vehicleBlocked?.(x, z, spec.radius) !== true;
  };
  if (canEnter(nx, nz)) {
    s.x = nx;
    s.z = nz;
  } else {
    // Glancing contact slides along the obstacle instead of stopping the
    // vehicle dead: drop the velocity into the face, then move along it.
    // (A jagged wall of separate cells can still wedge at a notch; the
    // common straight runs slide.) The speed lost into the obstacle is the
    // impact the caller may turn into hull damage.
    const before = Math.hypot(s.vx, s.vz);
    const n = world.vehicleContact?.(nx, nz, spec.radius) ?? null;
    let mx = 0, mz = 0;
    if (n) {
      const vn = s.vx * n.x + s.vz * n.z;
      if (vn < 0) { s.vx -= n.x * vn; s.vz -= n.z * vn; impact = -vn; }
      mx = s.vx * dt; mz = s.vz * dt;
      if (!canEnter(s.x + mx, s.z + mz)) { mx = 0; mz = 0; }
    }
    if (mx || mz) {
      s.x += mx;
      s.z += mz;
    } else {
      s.vx = 0;
      s.vz = 0;
      s.yawRate = 0;
      impact = before;
    }
  }
  s.heading = nextHeading;
  s.y = world.heightAt(s.x, s.z);

  const b = world.bounds;
  if (b) {
    if (s.x < b.minX) { s.x = b.minX; s.vx = 0; }
    else if (s.x > b.maxX) { s.x = b.maxX; s.vx = 0; }
    if (s.z < b.minZ) { s.z = b.minZ; s.vz = 0; }
    else if (s.z > b.maxZ) { s.z = b.maxZ; s.vz = 0; }
  }
  return impact;
}

/**
 * Minicopter step. Powered (a pilot aboard and fuel in the tank) it holds
 * altitude hands-off, climbs or sinks on the collective, tilts up to
 * HELI_TILT to translate and turns its nose toward the pilot's view.
 * Unpowered it has no lift and falls. The surface is the terrain or the sea,
 * whichever is higher; low over it, structures and trunks stop it. Returns
 * the impact speed of a touchdown or collision (a gentle landing is under
 * the damage threshold, a fall is not).
 */
function stepHeli(
  s: VehicleState,
  pitchIn: number,
  rollIn: number,
  input: VehicleInput,
  world: VehicleWorld,
  dt: number,
): number {
  const floorAt = (x: number, z: number): number => Math.max(world.heightAt(x, z), waterAt(world, x, z));
  const piloted = s.occupants.length > 0;
  if (s.ditched && (input.hull ?? 1) <= 0) {
    // A flooded wreck goes down to the seabed (the owner removes it).
    const bed = world.heightAt(s.x, s.z);
    s.vx = s.vz = s.vy = s.yawRate = 0;
    s.rpm = 0;
    s.y = Math.max(bed, s.y - HELI_WRECK_SINK * dt);
    if (s.y <= bed + 1e-6) s.sunk = true;
    return 0;
  }
  // A ditched engine is flooded: no power and no restart.
  const powered = piloted && (s.fuel ?? 0) > 0 && !s.ditched;
  if (powered) s.fuel = Math.max(0, (s.fuel ?? 0) - fuelBurnRate(s, input) * dt);
  const power = effectsOf(input).power;
  const airborne = !s.grounded;
  // Autorotation: piloted, airborne, tank dry, rotor still turning.
  let rpm = s.rpm ?? (powered ? 1 : 0);
  const autorotating = piloted && !powered && airborne && rpm > 0.05;
  const lift = powered ? Math.max(-1, Math.min(1, input.lift ?? 0))
    : autorotating ? Math.max(0, Math.min(1, input.lift ?? 0)) : 0;
  if (powered) rpm = Math.min(1, rpm + HELI_SPOOL * dt);
  else if (autorotating) {
    // The airflow of the descent winds the rotor; a flare spends it.
    rpm += (Math.min(1, -s.vy / HELI_AUTO_SINK) - rpm) * HELI_AUTO_WINDUP * dt - lift * HELI_FLARE_COST * dt;
    rpm = Math.max(0, Math.min(1, rpm));
  } else rpm = Math.max(0, rpm - HELI_SPOOL * 0.5 * dt);
  s.rpm = rpm;
  // The cyclic needs a turning rotor (full authority at flight RPM).
  const control = (powered || autorotating) ? Math.min(1, rpm / 0.6) : 0;

  // Attitude: the skids keep it level on the ground.
  const k = 1 - Math.exp(-HELI_TILT_RATE * dt);
  const tp = control && airborne ? pitchIn * HELI_TILT * control : 0;
  const tr = control && airborne ? rollIn * HELI_TILT * control : 0;
  s.pitch = (s.pitch ?? 0) + (tp - (s.pitch ?? 0)) * k;
  s.roll = (s.roll ?? 0) + (tr - (s.roll ?? 0)) * k;

  // Yaw: the nose turns toward the pilot's view, rate-limited.
  let targetRate = 0;
  if (control && (airborne || lift > 0) && input.aimYaw !== undefined) {
    const err = Math.atan2(Math.sin(input.aimYaw - s.heading), Math.cos(input.aimYaw - s.heading));
    targetRate = Math.max(-HELI_YAW_RATE, Math.min(HELI_YAW_RATE, err * HELI_YAW_GAIN));
  }
  s.yawRate += (targetRate - s.yawRate) * (1 - Math.exp(-HELI_YAW_RESPONSE * dt));
  s.heading += s.yawRate * dt;

  // Horizontal: tilt thrust in the body frame, then air (or skid) drag.
  const fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
  const rx = -fz, rz = fx;
  const fwdAcc = Math.sin(s.pitch) * HELI_THRUST * power, rightAcc = Math.sin(s.roll) * HELI_THRUST * power;
  s.vx += (fx * fwdAcc + rx * rightAcc) * dt;
  s.vz += (fz * fwdAcc + rz * rightAcc) * dt;
  const drag = Math.exp(-(airborne ? HELI_DRAG : 6) * dt);
  s.vx *= drag;
  s.vz *= drag;

  // Vertical: the collective sets the climb rate; no lift means a fall.
  if (powered) {
    // A spooling rotor lifts in proportion to its speed.
    const target = lift * (lift > 0 ? HELI_CLIMB * power : HELI_SINK) * rpm - (1 - rpm) * HELI_AUTO_SINK;
    s.vy += (target - s.vy) * (1 - Math.exp(-HELI_VERT_RESPONSE * dt));
    if (!airborne && rpm < 1 && s.vy > 0) s.vy = 0; // no lift-off before flight RPM
  } else if (autorotating) {
    // Steady autorotative sink; the flare (collective up) cushions it while
    // the rotor has speed to spend. As rpm falls, gravity takes over.
    const target = -HELI_AUTO_SINK * (1 - 0.92 * lift * Math.min(1, rpm / 0.5));
    s.vy += (target - s.vy) * (1 - Math.exp(-HELI_VERT_RESPONSE * 1.4 * rpm * dt));
    s.vy -= HELI_GRAVITY * Math.max(0, 0.35 - rpm) * dt;
    s.vy = Math.max(-HELI_TERMINAL, s.vy);
  } else s.vy = Math.max(-HELI_TERMINAL, s.vy - HELI_GRAVITY * dt);
  if (!airborne && s.vy < 0) s.vy = 0;

  let impact = 0;
  let nx = s.x + s.vx * dt, nz = s.z + s.vz * dt;
  let ny = s.y + s.vy * dt;
  // Low over the surface, structures and trunks stop it like a land hull.
  if (ny - floorAt(nx, nz) < HELI_LOW && world.vehicleBlocked?.(nx, nz, HELI_RADIUS)) {
    impact = Math.hypot(s.vx, s.vz);
    s.vx = s.vz = 0;
    nx = s.x;
    nz = s.z;
  }
  // Trees at any height: the airframe against trunk and crown, the rotor
  // disc against the crown. Moving into one stops it; at speed, or with the
  // rotor turning, it is a strike. Already inside (never from the pad rule)
  // it may move out freely.
  if ((nx !== s.x || nz !== s.z || ny !== s.y) && heliTreeHit(world, nx, ny, nz) && !heliTreeHit(world, s.x, s.y, s.z)) {
    const speed = Math.hypot(s.vx, s.vy, s.vz);
    impact = Math.max(impact, speed, speed > 0.5 && rpm > 0.5 ? HELI_ROTOR_STRIKE : 0);
    s.vx = s.vz = 0;
    if (s.vy < 0 || ny > s.y) s.vy = 0;
    nx = s.x;
    nz = s.z;
    ny = s.y;
  }
  // On the skids without climb input it stays on the surface as it slides
  // (a slope or a settling landing never lifts it off by a hair).
  if (!airborne && s.vy <= 0) ny = Math.min(ny, floorAt(nx, nz));
  ny = Math.min(ny, WATER_LEVEL + HELI_CEILING);
  if (ny >= HELI_CEILING + WATER_LEVEL && s.vy > 0) s.vy = 0;
  const floor = floorAt(nx, nz);
  if (ny <= floor) {
    // Touchdown (or a hillside): the speed into the surface is the impact.
    if (airborne) impact = Math.max(impact, Math.hypot(Math.max(0, -s.vy), 0.5 * Math.hypot(s.vx, s.vz)));
    ny = floor;
    s.vy = 0;
    s.grounded = true;
    // Down on the sea (not a shoal it can stand on): ditched.
    if (world.heightAt(nx, nz) < waterAt(world, nx, nz) - 0.2) s.ditched = true;
  } else s.grounded = false;
  s.x = nx;
  s.z = nz;
  s.y = ny;

  const b = world.bounds;
  if (b) {
    if (s.x < b.minX) { s.x = b.minX; s.vx = 0; }
    else if (s.x > b.maxX) { s.x = b.maxX; s.vx = 0; }
    if (s.z < b.minZ) { s.z = b.minZ; s.vz = 0; }
    else if (s.z > b.maxZ) { s.z = b.maxZ; s.vz = 0; }
  }
  return impact;
}

/** Number of world rafts (Naval Update increment 1). */
export const RAFT_COUNT = 4;

export interface RaftSite {
  x: number;
  z: number;
  heading: number;
}

/**
 * Deterministic raft sites: walk outward from the spawn along seeded
 * bearings to the first open water deep enough to float in, and moor a
 * raft there with its nose toward the island centre. Pure function of the
 * seed, so the multiplayer server derives the same sites.
 */
export function raftSites(seed: number): RaftSite[] {
  const def = worldFor(seed);
  const spawn = findSpawn(seed);
  const sites: RaftSite[] = [];
  for (let i = 0; i < RAFT_COUNT; i++) {
    const a = (i / RAFT_COUNT + hash2(i * 7 + 1, 3, seed ^ 0x5ea) * 0.2) * Math.PI * 2;
    for (let d = 40; d <= 2800; d += 8) {
      const x = spawn.x + Math.cos(a) * d;
      const z = spawn.z + Math.sin(a) * d;
      if (Math.abs(x) > def.extent - 200 || Math.abs(z) > def.extent - 200) break;
      if (terrainHeight(x, z, seed) < WATER_LEVEL - 1.2) {
        // Nose toward the island centre: forward (-sin h, -cos h) ∥ (-x, -z).
        sites.push({ x, z, heading: Math.atan2(x, z) });
        break;
      }
    }
  }
  return sites;
}
