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

export type VehicleKind = 'raft' | 'skiff' | 'motorboat' | 'buggy' | 'motorcycle';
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
/** Tank size in fuel-seconds for a powered hull. */
export const boatTank = (kind: VehicleKind): number => kind === 'motorboat' ? MOTORBOAT_TANK : SKIFF_TANK;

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
}

/** One tick of paddle intent. */
export interface VehicleInput {
  /** -1..1: paddle forward/back (W/S). */
  throttle: number;
  /** -1..1: turn right/left (D/A). */
  steer: number;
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
}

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
export const hullRadius = (kind: VehicleKind): number => landSpec(kind)?.radius ?? RAFT_RADIUS;

/** Impacts below this speed (m/s) are bumps; above it the hull takes
 *  COLLISION_DAMAGE per m/s of the excess (a head-on wall at a buggy's
 *  top speed costs about 24 of its 40). */
export const COLLISION_SAFE_SPEED = 5;
export const COLLISION_DAMAGE = 3;
export const collisionDamage = (impact: number): number =>
  impact > COLLISION_SAFE_SPEED ? Math.max(1, Math.round((impact - COLLISION_SAFE_SPEED) * COLLISION_DAMAGE)) : 0;

/** Hull integrity restored by one repair kit (solo and server). */
export const REPAIR_HULL = 20;

/** Trunk radius of a tree, by its scale: the canopy is drivable under. */
const TRUNK = 0.45;
const SOLID_PROPS = new Set(['stump', 'stone', 'metal', 'sulfur', 'boulder', 'milcrate', 'airdrop',
  'raft', 'skiff', 'motorboat', 'buggy', 'motorcycle']);
/** Footprint a world object presents to a land vehicle, or null when the
 *  vehicle drives through it (bushes, hemp, small loot). The client and the
 *  server share this rule, so both stop at the same trunk. */
export function vehicleObstacleRadius(o: { type: string; radius: number; scale: number }): number | null {
  if (o.type === 'tree_oak' || o.type === 'tree_pine') return TRUNK * o.scale;
  return SOLID_PROPS.has(o.type) ? o.radius * o.scale : null;
}

/** Feet height of a seated occupant, before any cosmetic swell or spring. */
export function seatHeight(s: VehicleState): number {
  const spec = landSpec(s.kind);
  return spec ? s.y + spec.seat : s.y + RAFT_SEAT;
}

/** Wire ids for hull kinds (multiplayer snapshot byte). */
export const KIND_CODES: readonly VehicleKind[] = ['raft', 'skiff', 'motorboat', 'buggy', 'motorcycle'];

/** Kits that deploy a server-owned hull in multiplayer, and their kind. */
export const NET_VEHICLE_KITS: Readonly<Record<string, VehicleKind>> = {
  buggy_kit: 'buggy', motorcycle_kit: 'motorcycle', motorboat_kit: 'motorboat',
};

interface SiteWorld {
  heightAt(x: number, z: number): number;
  /** False outside a finite world (with margin). */
  inBounds(x: number, z: number): boolean;
}

/** Where a land kit parks: `ahead` m in front of the feet on dry, gentle
 *  ground, or the reason it cannot. Obstacles are the caller's check. */
export function landParkSite(kind: VehicleKind, feet: { x: number; z: number }, yaw: number, w: SiteWorld): string | { x: number; z: number } {
  const ahead = kind === 'motorcycle' ? 3 : 3.5;
  const maxRelief = kind === 'motorcycle' ? 1.8 : 1.6;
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
    ...(isPoweredBoat(kind) ? { fuel: 0 } : {}),
    heading, yawRate: 0, occupants: [], grounded: false,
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
  if (spec) return stepLand(s, throttle, steer, world, dt, spec);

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
  if (isPoweredBoat(s.kind)) {
    const fuel = s.fuel ?? 0;
    // The motorboat's engine drinks faster than the skiff's boiler, and
    // the extra burn is what makes it the quicker hull.
    const burn = Math.min(fuel, Math.abs(throttle) * dt * (s.kind === 'motorboat' ? MOTORBOAT_BURN : 1));
    s.fuel = fuel - burn;
    // A partial last drop powers just its fraction of the tick.
    fwd += Math.sign(thrust) * burn * 5.8 * (throttle < 0 ? RAFT_REVERSE : 1);
  } else {
    fwd += thrust * RAFT_ACCEL * dt;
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
  if (throttle > 0) fwd += throttle * spec.accel * dt;
  else if (throttle < 0) fwd += throttle * (fwd > 0.3 ? spec.brake : spec.accel * spec.reverse) * dt;

  // The grade along the nose always pulls downhill.
  const grade = (world.heightAt(s.x + fx * 1.2, s.z + fz * 1.2) -
    world.heightAt(s.x - fx * 1.2, s.z - fz * 1.2)) / 2.4;
  fwd -= grade * spec.gravity * dt;

  fwd *= Math.exp(-(throttle === 0 ? spec.roll : spec.drag) * dt);
  fwd = Math.max(-spec.reverseTop, Math.min(spec.top, fwd));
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
