import {
  createVehicleState, raftExit, raftSites, stepVehicle, withinBoardReach, landSpec, hullRadius,
  isAircraft, usesFuel, boatTank, landParkSite, heliPadProblem, seatPoint, hasPassengerSeat, waterLaunchSite, NET_VEHICLE_KITS, SKIFF_SERVICE_SPEED, BOAT_FUEL_PER_WOOD,
  collisionDamage, vehicleObstacleRadius, REPAIR_HULL, floodDamage, vehicleSheltered, upkeepStep, upkeepLabel, RAFT_COUNT,
} from '../../game/vehicles.ts';
import type { VehicleState, VehicleWorld, VehicleKind, VehicleInput, HullUpkeep } from '../../game/vehicles.ts';
import { WATER_LEVEL } from '../../world/terrain.ts';
import { chunkOf } from '../Interest.ts';
import { INTEREST_CHUNKS, TICK_RATE, BUTTON } from '../protocol.ts';
import type { InputCmd, RaftPose } from '../protocol.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld, SimPlaced } from './SimWorld.ts';
import { removeItem } from './SimPlayer.ts';

/** Every hull starts (and repairs to) this; it matches the solo RAFT_HP. */
export const HULL_HP = 40;
/** Hull ids are one byte on the wire; zero means on foot. */
const MAX_HULL_ID = 255;

interface Hull {
  id: number;
  state: VehicleState;
  hp: number;
  intent: VehicleInput;
  inputTick: number;
  /** Who deployed it (name: the only identity a HELLO carries; there are
   *  no accounts). Ownership grants a map marker, no rights. '' for the
   *  seed rafts. */
  owner: string;
  /** Upkeep clocks (idle and wreck seconds) and the garage flag, refreshed
   *  once a second. */
  upkeep: HullUpkeep;
  sheltered: boolean;
}

/** A persisted hull: no occupants (seats are session state). */
export interface HullSave {
  id: number;
  hp: number;
  state: Omit<VehicleState, 'occupants'>;
  owner?: string;
  /** Upkeep clocks (seconds). Absent on older saves: a fresh clock. */
  idle?: number;
  wreckAge?: number;
}

/** One owned hull for its owner's map, wherever it is (private event). */
export interface OwnedHull {
  id: number;
  kind: VehicleKind;
  x: number;
  z: number;
  heading: number;
  hp: number;
  /** Someone is driving it. */
  inUse: boolean;
  /** Upkeep status: '', 'Decaying', 'Sheltered' or 'Cleared in N min'. */
  upkeep: string;
}

export interface FleetSave {
  nextId: number;
  hulls: HullSave[];
}

/** Placed structures near a point (the simulation's spatial grid). */
export type NearPlaced = (x: number, z: number) => Iterable<SimPlaced>;

/** A hull losing integrity this tick (collision or weapon). */
export interface HullHit {
  id: number;
  kind: VehicleKind;
  dmg: number;
  hp: number;
  wrecked: boolean;
  cause: 'collision' | 'weapon' | 'flood';
  /** Rider thrown out when the hull was wrecked (0 when empty). */
  ejected: number;
  /** Aircraft passenger thrown out with it (0 when none). */
  ejectedPassenger: number;
}

/** Result of a fleet action that touches the bag (deploy, refuel, repair). */
export interface FleetResult {
  reason: string | null;
  message: string;
  hullId: number;
}

/**
 * The sole writer of seat assignments and hull state, for every kind: the
 * seed's rafts plus buggies, motorcycles and motorboats deployed from kits.
 * Hulls lose integrity to hard impacts and weapons; at zero a hull becomes a
 * wreck (rider thrown out, no seat) that stays in the world and the save
 * until a repair kit patches it. No socket, renderer or local save state.
 */
export class RaftFleet {
  private readonly hulls = new Map<number, Hull>();
  private nextId = 1;

  constructor(seed: number, private readonly nearPlaced: NearPlaced = () => []) {
    for (const site of raftSites(seed)) {
      this.add(createVehicleState('raft', site.x, site.z, site.heading), HULL_HP);
    }
  }

  /** Every hull (tests and persistence). */
  get list(): readonly { id: number; state: VehicleState; hp: number }[] {
    return [...this.hulls.values()];
  }

  /** The next hull id: fresh ids first (clients key models by id), then,
   *  once the one-byte range is spent, the lowest id a cleared hull freed
   *  (never a seed raft's). 0 when all 255 are in use. */
  private freeId(): number {
    if (this.nextId <= MAX_HULL_ID) return this.nextId;
    for (let id = RAFT_COUNT + 1; id <= MAX_HULL_ID; id++) if (!this.hulls.has(id)) return id;
    return 0;
  }

  private add(state: VehicleState, hp: number, id = this.nextId): Hull | null {
    if (id > MAX_HULL_ID || this.hulls.has(id)) return null;
    const hull: Hull = { id, state, hp, intent: { throttle: 0, steer: 0 }, inputTick: -Infinity, owner: '',
      upkeep: { idle: 0, wreckAge: 0 }, sheltered: false };
    this.hulls.set(id, hull);
    this.nextId = Math.max(this.nextId, id + 1);
    return hull;
  }

  /** Use a vehicle kit: park a land vehicle ahead or launch a boat, with the
   *  same site rules as the solo game, and consume the kit. */
  deploy(p: SimPlayer, kit: unknown, yaw: unknown, world: SimWorld): FleetResult {
    const fail = (reason: string): FleetResult => ({ reason, message: reason, hullId: 0 });
    const kind = typeof kit === 'string' ? NET_VEHICLE_KITS[kit] : undefined;
    if (!kind || typeof yaw !== 'number' || !Number.isFinite(yaw)) return fail('Unknown vehicle kit');
    if (p.dead || p.raftId) return fail('Step off your vehicle first');
    if ((p.inventory[kit as string] ?? 0) < 1) return fail('No kit in your bag');
    if (this.freeId() === 0) return fail('The server fleet is full');
    const margin = 10;
    const b = world.bounds;
    const sw = {
      heightAt: (x: number, z: number) => world.heightAt(x, z),
      inBounds: (x: number, z: number) => !b || (x > b.minX + margin && x < b.maxX - margin && z > b.minZ + margin && z < b.maxZ - margin),
    };
    // Aircraft set down on a land pad like a wheeled vehicle.
    const land = !!landSpec(kind) || isAircraft(kind);
    const site = land ? landParkSite(kind, p.ms, yaw, sw) : waterLaunchSite(p.ms, yaw, sw);
    if (typeof site === 'string') return fail(site);
    if (isAircraft(kind)) {
      // The landing pad rule: flat, dry and nothing inside the rotor disc.
      const problem = heliPadProblem(site.x, site.z, sw, (x, z, r) => this.bladeStrike(world, x, z, r));
      if (problem) return fail(problem);
    }
    const r = hullRadius(kind) + 0.5;
    if (this.structureNear(site.x, site.z, land ? r : 2.6, land ? world.heightAt(site.x, site.z) : WATER_LEVEL)) {
      return fail('Move clear of structures');
    }
    if (land && world.objectsNear(site.x, site.z, r + 4).some((o) => {
      const or = vehicleObstacleRadius(o);
      return or !== null && Math.hypot(o.x - site.x, o.z - site.z) < or + r;
    })) return fail('Move clear of trees and rocks');
    const spacing = land ? 3 : 4.8;
    for (const h of this.hulls.values()) {
      if (Math.hypot(h.state.x - site.x, h.state.z - site.z) < spacing) return fail('Move clear of other vehicles');
    }
    const state = createVehicleState(kind, site.x, site.z, yaw);
    if (land) state.y = world.heightAt(site.x, site.z);
    const hull = this.add(state, HULL_HP, this.freeId());
    if (!hull) return fail('The server fleet is full');
    hull.owner = p.name;
    removeItem(p, kit as string, 1);
    const name = kind === 'motorboat' ? 'Motorboat launched' : kind === 'buggy' ? 'Dune buggy parked'
      : kind === 'minicopter' ? 'Minicopter set down' : 'Motorcycle parked';
    return { reason: null, message: `${name}. Press E to board.`, hullId: hull.id };
  }

  /** G at the helm of a stopped powered boat: one wood into the tank. */
  refuel(p: SimPlayer): FleetResult {
    const hull = this.hulls.get(p.raftId);
    const fail = (reason: string): FleetResult => ({ reason, message: reason, hullId: hull?.id ?? 0 });
    if (!hull || hull.state.occupants[0] !== String(p.id)) return fail('Not at a helm');
    const s = hull.state;
    if (!usesFuel(s.kind)) return fail('This vehicle takes no fuel');
    if (isAircraft(s.kind) && !s.grounded) return fail('Land to refuel');
    if (Math.hypot(s.vx, s.vz) > SKIFF_SERVICE_SPEED || hull.intent.throttle !== 0) return fail('Release the throttle and stop to refuel');
    const tank = boatTank(s.kind);
    if ((s.fuel ?? 0) >= tank) return fail('Tank full');
    if ((p.inventory.wood ?? 0) < 1) return fail('Need 1 Wood for the engine');
    removeItem(p, 'wood', 1);
    s.fuel = Math.min(tank, (s.fuel ?? 0) + BOAT_FUEL_PER_WOOD);
    hull.upkeep.idle = 0;
    return { reason: null, message: `Loaded 1 Wood · ${Math.ceil(s.fuel)}s fuel`, hullId: hull.id };
  }

  /** E with a repair kit: patch a hull within reach (or the one ridden),
   *  wrecks included, by REPAIR_HULL up to full; spends one kit. */
  repair(p: SimPlayer, id: unknown): FleetResult {
    const hull = typeof id === 'number' ? this.hulls.get(id) : undefined;
    const fail = (reason: string): FleetResult => ({ reason, message: reason, hullId: hull?.id ?? 0 });
    if (!hull || p.dead) return fail('No vehicle to repair');
    if (p.raftId !== hull.id && !withinBoardReach(hull.state, p.ms)) return fail('Vehicle out of reach');
    if (hull.hp >= HULL_HP) return fail('Hull undamaged');
    if ((p.inventory.repair_kit ?? 0) < 1) return fail('Need a Repair Kit');
    removeItem(p, 'repair_kit', 1);
    const before = hull.hp;
    hull.hp = Math.min(HULL_HP, hull.hp + REPAIR_HULL);
    hull.upkeep.idle = 0;
    hull.upkeep.wreckAge = 0;
    return { reason: null, hullId: hull.id,
      message: `${before <= 0 ? 'Wreck patched' : 'Repaired'} +${hull.hp - before} · hull ${hull.hp}/${HULL_HP}` };
  }

  /** Every hull deployed by a player of this name, anywhere in the world
   *  (the owner's map markers; positions rounded to 0.1 m). */
  ownedBy(name: string): OwnedHull[] {
    const out: OwnedHull[] = [];
    if (!name) return out;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    for (const h of this.hulls.values()) {
      if (h.owner !== name) continue;
      out.push({ id: h.id, kind: h.state.kind, x: r1(h.state.x), z: r1(h.state.z),
        heading: Math.round(h.state.heading * 100) / 100, hp: h.hp, inUse: h.state.occupants.length > 0,
        upkeep: upkeepLabel(h.upkeep, h.hp, h.sheltered) });
    }
    return out;
  }

  /** Damage a hull. At zero it becomes a wreck and throws its rider out. */
  damage(id: number, dmg: number, cause: HullHit['cause'], players: Map<number, SimPlayer>, world: SimWorld): HullHit | null {
    const hull = this.hulls.get(id);
    if (!hull || hull.hp <= 0 || !(dmg > 0)) return null;
    hull.hp = Math.max(0, hull.hp - dmg);
    let ejected = 0;
    let ejectedPassenger = 0;
    if (hull.hp <= 0) {
      const rider = players.get(Number(hull.state.occupants[0]));
      if (rider && rider.raftId === hull.id) {
        this.exit(rider, hull.id, world);
        ejected = rider.id;
      }
      const passenger = players.get(Number(hull.state.passenger || 0));
      if (passenger && passenger.raftId === hull.id) {
        this.exit(passenger, hull.id, world);
        ejectedPassenger = passenger.id;
      }
      hull.state.occupants.length = 0;
      if (hull.state.passenger) hull.state.passenger = '';
      hull.intent.throttle = hull.intent.steer = 0;
      hull.intent.lift = 0;
      hull.inputTick = -Infinity;
    }
    return { id, kind: hull.state.kind, dmg, hp: hull.hp, wrecked: hull.hp <= 0, cause, ejected, ejectedPassenger };
  }

  /** Nearest hull a shot ray hits before `maxT`, skipping the shooter's own. */
  raycast(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, maxT: number,
    raySphere: (o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number },
      c: { x: number; y: number; z: number }, r: number, maxT: number) => number,
    skipId: number): { id: number; t: number } | null {
    let best: { id: number; t: number } | null = null;
    for (const hull of this.hulls.values()) {
      if (hull.id === skipId) continue;
      const s = hull.state;
      const up = isAircraft(s.kind) ? 0.9 : landSpec(s.kind) ? 0.6 : 0.2;
      const t = raySphere(origin, dir, { x: s.x, y: s.y + up, z: s.z }, hullRadius(s.kind), best?.t ?? maxT);
      if (t >= 0 && t < (best?.t ?? maxT)) best = { id: hull.id, t };
    }
    return best;
  }

  board(p: SimPlayer, id: unknown): string | undefined {
    const hull = typeof id === 'number' && this.hulls.get(id);
    if (!hull || p.dead || p.raftId) return 'Cannot board';
    if (!withinBoardReach(hull.state, p.ms)) return 'Vehicle out of reach';
    if (hull.hp <= 0) return 'Wrecked: repair it first';
    if (hull.state.occupants.length) {
      // A second seat (minicopter, motorboat) takes a passenger, who never
      // drives it and may fire the held weapon.
      if (!hasPassengerSeat(hull.state.kind) || hull.state.passenger) return 'Seat occupied';
      hull.state.passenger = String(p.id);
      p.raftId = hull.id;
      this.seat(p, hull.state, true);
      return;
    }
    hull.state.occupants.push(String(p.id));
    p.raftId = hull.id;
    this.seat(p, hull.state);
  }

  exit(p: SimPlayer, id: unknown, world: SimWorld): string | undefined {
    const hull = this.hulls.get(p.raftId);
    if (!hull || id !== hull.id) return 'Not aboard this vehicle';
    const s = hull.state;
    const spec = landSpec(s.kind);
    let point: { x: number; y: number; z: number };
    if (isAircraft(s.kind)) {
      // Off your own side at the aircraft's height (pilot left, passenger
      // right); in the air that is a jump.
      const side = s.passenger === String(p.id) ? 1 : -1;
      const x = s.x + Math.cos(s.heading) * 1.8 * side, z = s.z - Math.sin(s.heading) * 1.8 * side;
      point = { x, y: Math.max(world.heightAt(x, z), s.y), z };
    } else if (spec) {
      // Beside the vehicle, preferring the dry side (the solo rule).
      const rx = Math.cos(s.heading), rz = -Math.sin(s.heading), off = spec.radius + 0.8;
      let x = s.x + rx * off, z = s.z + rz * off;
      if (world.heightAt(x, z) < WATER_LEVEL) { x = s.x - rx * off; z = s.z - rz * off; }
      point = { x, y: world.heightAt(x, z), z };
    } else if (s.passenger === String(p.id)) {
      // A boat passenger goes over the other gunwale from the helm's side.
      const e = raftExit(s);
      point = { x: 2 * s.x - e.x, y: e.y, z: 2 * s.z - e.z };
    } else point = raftExit(s);
    const b = world.bounds;
    if (b) {
      point.x = Math.max(b.minX, Math.min(b.maxX, point.x));
      point.z = Math.max(b.minZ, Math.min(b.maxZ, point.z));
    }
    const bed = world.heightAt(point.x, point.z);
    Object.assign(p.ms, point, { y: Math.max(bed, point.y), vx: 0, vy: 0, vz: 0,
      onGround: bed >= point.y, inWater: bed < WATER_LEVEL && bed < point.y, flying: false, sprinting: false });
    this.release(p);
  }

  /** True for a player in a passenger (shooter) seat. */
  isPassenger(p: SimPlayer): boolean {
    const hull = this.hulls.get(p.raftId);
    return !!hull && !!hull.state.passenger && hull.state.passenger === String(p.id);
  }

  release(p: SimPlayer): void {
    const hull = this.hulls.get(p.raftId);
    if (hull && hull.state.passenger === String(p.id)) hull.state.passenger = '';
    else if (hull && hull.state.occupants[0] === String(p.id)) {
      hull.state.occupants.length = 0;
      hull.inputTick = -Infinity;
      hull.intent.throttle = hull.intent.steer = 0;
      hull.intent.lift = 0;
    }
    p.raftId = 0;
  }

  paddle(p: SimPlayer, cmd: InputCmd, tick: number): void {
    const hull = this.hulls.get(p.raftId);
    if (!hull || cmd.raftId !== p.raftId || hull.state.occupants[0] !== String(p.id)) return;
    hull.intent.throttle = cmd.forward;
    hull.intent.steer = cmd.strafe;
    // Aircraft: jump climbs, descend sinks, and the nose follows the view.
    hull.intent.lift = (cmd.buttons & BUTTON.JUMP ? 1 : 0) - (cmd.buttons & BUTTON.DESCEND ? 1 : 0);
    hull.intent.aimYaw = cmd.yaw;
    hull.inputTick = tick;
  }

  /** One tick for every hull. Hard impacts damage the hull; the hits are
   *  returned for the caller's events. */
  step(world: SimWorld, players: Map<number, SimPlayer>, tick: number): HullHit[] {
    const hits: HullHit[] = [];
    if (tick % TICK_RATE === 0) this.upkeep(1);
    for (const hull of this.hulls.values()) {
      if (tick - hull.inputTick > 3 || hull.hp <= 0) {
        hull.intent.throttle = hull.intent.steer = 0;
        hull.intent.lift = 0;
      }
      // The damage state costs power and fuel (HULL_CONDITION_EFFECTS).
      hull.intent.hull = hull.hp / HULL_HP;
      const impact = stepVehicle(hull.state, hull.intent, this.worldFor(hull, world), 1 / TICK_RATE);
      // A ditched aircraft floods; at zero it sinks, and on the seabed it
      // is gone (no wreck to repair down there).
      if (hull.state.sunk) { this.hulls.delete(hull.id); continue; }
      const hit = this.damage(hull.id, collisionDamage(impact), 'collision', players, world);
      if (hit) hits.push(hit);
      // Flooding is quiet (the wire hp shows it) until it wrecks the hull.
      const flood = floodDamage(hull.state, 1 / TICK_RATE);
      if (flood > 0 && hull.hp > 0) {
        if (hull.hp > flood) hull.hp -= flood;
        else {
          const sunk = this.damage(hull.id, flood, 'flood', players, world);
          if (sunk) hits.push(sunk);
        }
      }
      const driver = players.get(Number(hull.state.occupants[0]));
      if (driver) this.seat(driver, hull.state);
      const passenger = hull.state.passenger ? players.get(Number(hull.state.passenger)) : undefined;
      if (passenger) this.seat(passenger, hull.state, true);
    }
    return hits;
  }

  /** One upkeep pass over dt seconds (once a second from step; tests may
   *  call it with a long dt): idle hulls outside a garage decay quietly, old
   *  wrecks are cleared. Seed rafts (no owner) are exempt. */
  upkeep(dt: number): number[] {
    const cleared: number[] = [];
    for (const hull of [...this.hulls.values()]) {
      hull.sheltered = vehicleSheltered(hull.state, this.nearPlaced(hull.state.x, hull.state.z));
      const r = upkeepStep(hull.upkeep, { occupied: hull.state.occupants.length > 0 || !!hull.state.passenger,
        hp: hull.hp, sheltered: hull.sheltered, exempt: !hull.owner }, dt);
      if (r.clear) { this.hulls.delete(hull.id); cleared.push(hull.id); continue; }
      // Decay never wrecks with a seat taken (nobody is seated while idle).
      if (r.decay > 0) hull.hp = Math.max(0, hull.hp - r.decay);
    }
    return cleared;
  }

  /** Upkeep clocks of a hull (tests and the owner list). */
  upkeepOf(id: number): (HullUpkeep & { sheltered: boolean }) | undefined {
    const h = this.hulls.get(id);
    return h && { ...h.upkeep, sheltered: h.sheltered };
  }

  /** The surface a hull drives on. Water hulls see the bed and bounds;
   *  land hulls also collide with placed structures and other hulls. */
  private worldFor(hull: Hull, world: SimWorld): VehicleWorld {
    if (!landSpec(hull.state.kind) && !isAircraft(hull.state.kind)) return world;
    const contact = (x: number, z: number, r: number) => this.contact(hull, world, x, z, r);
    return {
      heightAt: (x, z) => world.heightAt(x, z),
      bounds: world.bounds,
      vehicleContact: contact,
      vehicleBlocked: (x, z, r) => contact(x, z, r) !== null,
      treesNear: (x, z, r) => world.objectsNear(x, z, r),
    };
  }

  /** Push-out normal from the deepest overlap (placed cells by their face,
   *  other hulls radially), or null when clear. Mirrors World.vehicleContact. */
  private contact(self: Hull, world: SimWorld, x: number, z: number, radius: number): { x: number; z: number } | null {
    const y = world.heightAt(x, z);
    let best: { x: number; z: number } | null = null;
    let bestDepth = 0;
    for (const p of this.nearPlaced(x, z)) {
      const h = world.placedHeight(p.type, p.id);
      if (y + 1.2 < p.y || y > p.y + h) continue;
      const dx = x - (p.x + 0.5), dz = z - (p.z + 0.5);
      const ox = 0.5 + radius - Math.abs(dx), oz = 0.5 + radius - Math.abs(dz);
      if (ox <= 0 || oz <= 0) continue;
      const depth = Math.min(ox, oz);
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      best = ox < oz ? { x: Math.sign(dx) || 1, z: 0 } : { x: 0, z: Math.sign(dz) || 1 };
    }
    // Trees, stumps, rocks and boulders: the client's rule (bushes and
    // hemp are driven through), from the same seeded chunk objects.
    for (const o of world.objectsNear(x, z, radius + 4)) {
      const r = vehicleObstacleRadius(o);
      if (r === null) continue;
      const dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
      const depth = r + radius - d;
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      best = d > 1e-6 ? { x: dx / d, z: dz / d } : { x: 1, z: 0 };
    }
    for (const o of this.hulls.values()) {
      if (o === self) continue;
      const dx = x - o.state.x, dz = z - o.state.z, d = Math.hypot(dx, dz);
      const depth = hullRadius(o.state.kind) + radius - d;
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      best = d > 1e-6 ? { x: dx / d, z: dz / d } : { x: 1, z: 0 };
    }
    return best;
  }

  /** Anything a rotor disc of radius `r` at (x, z) would hit: tree
   *  canopies, solid props, structures near the ground and other hulls
   *  (the client's Vehicles.bladeStrike, on the server's world). */
  private bladeStrike(world: SimWorld, x: number, z: number, r: number): boolean {
    for (const o of world.objectsNear(x, z, r + 4)) {
      const tree = o.type === 'tree_oak' || o.type === 'tree_pine';
      const or = tree ? o.radius * o.scale : vehicleObstacleRadius(o);
      if (or !== null && Math.hypot(o.x - x, o.z - z) < r + or) return true;
    }
    if (this.structureNear(x, z, r, world.heightAt(x, z))) return true;
    for (const h of this.hulls.values()) {
      if (Math.hypot(h.state.x - x, h.state.z - z) < r + hullRadius(h.state.kind)) return true;
    }
    return false;
  }

  private structureNear(x: number, z: number, radius: number, y: number): boolean {
    for (const p of this.nearPlaced(x, z)) {
      if (p.y > y + 2.2 || p.y + 3 < y - 0.6) continue;
      const cx = Math.max(p.x, Math.min(x, p.x + 1)), cz = Math.max(p.z, Math.min(z, p.z + 1));
      if (Math.hypot(x - cx, z - cz) < radius) return true;
    }
    return false;
  }

  private seat(p: SimPlayer, s: VehicleState, passenger = false): void {
    const at = seatPoint(s, passenger);
    Object.assign(p.ms, { x: at.x, y: at.y, z: at.z, vx: s.vx, vy: s.vy, vz: s.vz,
      onGround: false, inWater: false, flying: false, sprinting: false });
  }

  /** Hulls inside the viewer's circular chunk radius (the entity grid's). */
  visible(x: number, z: number): RaftPose[] {
    const poses: RaftPose[] = [];
    for (const { id, state: s, hp } of this.hulls.values()) {
      const dx = chunkOf(s.x) - chunkOf(x), dz = chunkOf(s.z) - chunkOf(z);
      if (dx * dx + dz * dz > INTEREST_CHUNKS ** 2) continue;
      poses.push({ id, x: s.x, y: s.y, z: s.z, heading: s.heading, grounded: s.grounded,
        driver: Number(s.occupants[0] ?? 0), passenger: Number(s.passenger || 0), kind: s.kind, hp, fuel: s.fuel ?? 0 });
    }
    return poses;
  }

  /** Durable fleet: every hull's pose, hp and fuel, wrecks included.
   *  Seats are not saved. */
  save(): FleetSave {
    return {
      nextId: this.nextId,
      hulls: [...this.hulls.values()].map(({ id, hp, state, owner, upkeep }) => {
        const { occupants: _seats, passenger: _passenger, ...rest } = state;
        return { id, hp, state: { ...rest, vx: 0, vy: 0, vz: 0, yawRate: 0 }, ...(owner ? { owner } : {}),
          ...(upkeep.idle ? { idle: Math.round(upkeep.idle) } : {}), ...(upkeep.wreckAge ? { wreckAge: Math.round(upkeep.wreckAge) } : {}) };
      }),
    };
  }

  /** Replace the fleet from a save. Invalid entries are skipped; a missing
   *  or malformed save keeps the seed fleet. Returns false when ignored. */
  load(save: FleetSave | undefined): boolean {
    if (!save || !Array.isArray(save.hulls) || !Number.isSafeInteger(save.nextId)) return false;
    const valid = save.hulls.filter(validHull);
    this.hulls.clear();
    this.nextId = 1;
    for (const h of valid) {
      const hull = this.add({ ...h.state, occupants: [] } as VehicleState, h.hp, h.id);
      if (hull && typeof h.owner === 'string') hull.owner = h.owner.slice(0, 32);
      const clock = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 30 * 86400) : 0);
      if (hull) hull.upkeep = { idle: clock(h.idle), wreckAge: clock(h.wreckAge) };
    }
    this.nextId = Math.max(this.nextId, Math.min(MAX_HULL_ID + 1, save.nextId));
    return true;
  }
}

const KINDS = new Set<VehicleKind>(['raft', 'motorboat', 'buggy', 'motorcycle', 'minicopter']);

function validHull(h: HullSave): boolean {
  const s = h?.state;
  if (!s || !Number.isSafeInteger(h.id) || h.id < 1 || h.id > MAX_HULL_ID || !KINDS.has(s.kind)) return false;
  // hp 0 is a wreck: it persists until repaired.
  if (![h.hp, s.x, s.y, s.z, s.heading].every(Number.isFinite) || h.hp < 0 || h.hp > HULL_HP) return false;
  if (usesFuel(s.kind) && !(typeof s.fuel === 'number' && s.fuel >= 0 && s.fuel <= boatTank(s.kind))) return false;
  return true;
}
