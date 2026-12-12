import * as THREE from 'three';
import { World, WorldObject } from '../world/World';
import { Assets } from '../world/assets';
import { ITEMS } from './items';
import type { Inventory } from './Inventory';
import { skiffModel } from './skiffModel';
import { motorboatModel } from './motorboatModel';
import { buggyModel } from './buggyModel';
import { motorcycleModel } from './motorcycleModel';
import { minicopterModel } from './minicopterModel';
import { WATER_LEVEL } from '../world/terrain';
import { WORLD_EXTENT } from '../world/worldgen';
import { seaSwell, WATER_SURFACE_OFFSET } from '../world/water';
import {
  VehicleState, VehicleKind, VehicleInput, VehicleWorld, createVehicleState, stepVehicle, raftSites,
  isPoweredBoat, boatTank, usesFuel, isAircraft, heliPadProblem, vehicleObstacleRadius, heliSeat, seatPoint, collisionDamage, floodDamage, fuelBurnRate, vehicleSheltered, upkeepStep, upkeepLabel, type HullUpkeep, hullCondition, HULL_CONDITION_EFFECTS, HULL_CONDITION_LABEL, type HullCondition, HELI_THRUST, HELI_DRAG, HELI_TILT, RAFT_SEAT, BOARD_RANGE, raftExit, withinBoardReach, landSpec, hullRadius,
} from './vehicles';
export { RAFT_RADIUS, RAFT_SEAT, BOARD_RANGE } from './vehicles';

/**
 * A boat in the world (Naval Update): the isomorphic VehicleState plus its
 * rendered hull.
 *
 * The sim (vehicles.ts) floats on the logical sea level WATER_LEVEL. The
 * hull is drawn on the rendered sea: WATER_SURFACE_OFFSET higher, riding
 * the exact swell of the water shader (heave + pitch + roll). That motion
 * is presentation only, so the multiplayer lane never has to agree on the
 * waves.
 */

/** Hull bottom below the rendered waterline (the raft floats this deep). */
export const RAFT_DRAFT = 0.3;
/** Raft hull HP (projectiles chip it; no drops). */
export const RAFT_HP = 40;
/** Hull integrity restored by one repair kit. */
export { REPAIR_HULL } from './vehicles';
import { REPAIR_HULL } from './vehicles';
/** Seconds the camera body eases between the water and the deck. */
export const BOARD_EASE = 0.35;
/** The hull spans several metres, so it averages the swell: heave and tilt
 *  are damped versions of the surface at its centre. */
const HEAVE = 0.6;
const TILT = 2.2;

const IDLE: VehicleInput = { throttle: 0, steer: 0 };
/** Engine (smoke) anchor per kind, in the model frame (nose toward -z). */
const SMOKE_ANCHOR: Partial<Record<VehicleKind, { x: number; y: number; z: number }>> = {
  skiff: { x: 0, y: 1.15, z: 0.35 }, motorboat: { x: 0, y: 0.85, z: 1.22 }, buggy: { x: 0, y: 0.85, z: 1.15 },
  motorcycle: { x: 0, y: 0.62, z: 0.12 }, minicopter: { x: 0, y: 1.62, z: 0.6 },
};
const SMOKE_PUFFS = 6;
const SMOKE_GEO = new THREE.SphereGeometry(0.16, 6, 4);
const FIRE_GEO = new THREE.ConeGeometry(0.13, 0.42, 6);

/** Collision footprint per hull kind. */
export { hullRadius } from './vehicles';
/** Buggy suspension travel (m) each way per wheel. */
const WHEEL_TRAVEL = 0.3;
/** Chassis suspension: how fast the body takes up a change of grade (1/s),
 *  how firmly it is pulled back onto the wheel plane (1/s), and the largest
 *  offset it may carry from it, so the wheels always stay on the ground. */
const SUSPENSION_SMOOTH = 10;
const SUSPENSION_PULL = 5;
const SUSPENSION_SNAP = 0.08;

/** Rendered-sea frame the hulls ride: the water plane's origin + clock. */
export interface SeaFrame {
  ox: number;
  oz: number;
  t: number;
}

/** Complete single-player fleet for the enclosing save's seed. An absent
 * hull (including an empty fleet) stays gone. nextId includes retired IDs. */
export interface FleetSave {
  version: 1;
  nextId: number;
  hulls: HullSave[];
}

/** One stack in a hull's hold (resources only, one slot per item). */
export interface CargoSlot { id: string; count: number }
/** Hold width of the skiff: a few stacks of expedition loot. */
export const HOLD_SLOTS = 4;
export interface HullSave {
  id: string;
  hp: number;
  state: VehicleState;
  /** Skiff cargo hold. Absent on old saves and on rafts. */
  cargo?: CargoSlot[];
  /** Upkeep clocks (seconds). Absent on old saves: a fresh clock. */
  idle?: number;
  wreckAge?: number;
}

function validFleet(f: FleetSave): boolean {
  if (f.version !== 1 || !Number.isSafeInteger(f.nextId) || f.nextId < 0 || !Array.isArray(f.hulls)) return false;
  const ids = new Set<string>();
  let occupied = false;
  return f.hulls.every((h) => {
    if (!h || typeof h.id !== 'string' || !/^(raft|skiff|motorboat|buggy|motorcycle|minicopter):(0|[1-9]\d*)$/.test(h.id) ||
        Number(h.id.split(':')[1]) >= f.nextId || ids.has(h.id)) return false;
    ids.add(h.id);
    const s = h.state;
    if (!s || s.kind !== h.id.split(':')[0] || ![h.hp, s.x, s.y, s.z, s.vx, s.vy, s.vz, s.heading, s.yawRate].every(Number.isFinite) ||
        h.hp < 0 || h.hp > RAFT_HP || typeof s.grounded !== 'boolean' || !Array.isArray(s.occupants)) return false;
    if (usesFuel(s.kind) && (typeof s.fuel !== 'number' || !Number.isFinite(s.fuel) || s.fuel < 0 || s.fuel > boatTank(s.kind))) return false;
    for (const c of [h.idle, h.wreckAge]) if (c !== undefined && !(typeof c === 'number' && Number.isFinite(c) && c >= 0)) return false;
    if (h.cargo !== undefined) {
      if (!Array.isArray(h.cargo) || h.cargo.length > HOLD_SLOTS || (h.cargo.length && s.kind !== 'skiff')) return false;
      const held = new Set<string>();
      for (const c of h.cargo) {
        const def = c && ITEMS[c.id];
        if (!def || def.kind !== 'resource' || held.has(c.id) || !Number.isInteger(c.count) || c.count <= 0 || c.count > def.max) return false;
        held.add(c.id);
      }
    }
    if (!s.occupants.length) return true;
    if (h.hp <= 0) return false; // nobody sits in a wreck
    if (occupied || s.occupants.length !== 1 || s.occupants[0] !== 'local') return false;
    occupied = true;
    return true;
  });
}

export class Vehicle {
  readonly id: string;
  get kind(): VehicleKind { return this.state.kind; }
  readonly state: VehicleState;
  readonly group: THREE.Group;
  /** Expedition loot in the hold (skiff only). */
  cargo: CargoSlot[] = [];
  /** Display name (HUD target readout). */
  get name(): string {
    return this.kind === 'skiff' ? 'Steam Skiff' : this.kind === 'motorboat' ? 'Motorboat'
      : this.kind === 'buggy' ? 'Dune Buggy' : this.kind === 'minicopter' ? 'Minicopter'
      : this.kind === 'motorcycle' ? 'Motorcycle' : 'Raft';
  }
  /** Current rendered heave (m) above the logical waterline, swell and the
   *  sea plane offset included — the seat rides it. */
  heave = WATER_SURFACE_OFFSET;
  /** Buggy: rendered body height (mean of the wheel contacts). */
  bodyY = 0;
  /** Land vehicles: chassis spring velocity and last wheel-plane height. */
  private bodyVy = 0;
  private planeY: number | null = null;
  /** Water hulls: lean into the current turn (rad, 0 when straight). */
  bank = 0;
  /** Network hulls: server hull integrity from the last snapshot. */
  netHp = 0;
  /** Minicopter / motorboat: the local occupant sits in the passenger seat. */
  seatPassenger = false;
  /** Network hulls: server tick of the last applied pose. */
  netTick = 0;
  /** True while the hull is a wreck (zero integrity): drawn burnt and listing. */
  wrecked = false;
  /** Fuel drawn per second by the last step (fuelBurnRate; the helm). */
  burnRate = 0;
  /** Fleet upkeep clocks (seconds) and whether a roof shelters it. */
  upkeep: HullUpkeep = { idle: 0, wreckAge: 0 };
  sheltered = false;
  /** Upkeep status for the target, the helm and the map ('' when none). */
  upkeepNote = '';
  /** Damage state from the hull's integrity (smoke, helm, map, target). */
  condition: HullCondition = 'intact';
  /** Engine smoke and fire for damaged and critical hulls (built lazily). */
  private smoke: THREE.Group | null = null;

  /** Set the damage state from integrity (hp of max). */
  setHull(hp: number, max: number): void {
    this.condition = hullCondition(hp, max);
    this.setWrecked(hp <= 0);
  }

  /** Short state label, e.g. "Damaged". */
  get conditionLabel(): string {
    return HULL_CONDITION_LABEL[this.condition];
  }

  /** Engine smoke: grey puffs from a damaged engine, thick dark smoke and
   *  a flicker of flame when critical. Advances on the sea clock (network
   *  hulls too). Hulls without an engine (the raft) never smoke. */
  private syncSmoke(sea: SeaFrame): void {
    const level = HULL_CONDITION_EFFECTS[this.condition].smoke;
    const at = SMOKE_ANCHOR[this.kind];
    if (!at || (!level && !this.smoke)) return;
    if (!this.smoke) {
      this.smoke = new THREE.Group();
      this.smoke.name = 'damage-smoke';
      for (let i = 0; i < SMOKE_PUFFS; i++) {
        const puff = new THREE.Mesh(SMOKE_GEO, new THREE.MeshBasicMaterial({ color: 0x77736c, transparent: true, depthWrite: false }));
        puff.name = 'smoke-puff';
        this.smoke.add(puff);
      }
      const fire = new THREE.Mesh(FIRE_GEO, new THREE.MeshBasicMaterial({ color: 0xff7a22, transparent: true, opacity: 0.85, depthWrite: false }));
      fire.name = 'damage-fire';
      fire.position.set(at.x, at.y + 0.12, at.z);
      this.smoke.add(fire);
      this.group.add(this.smoke);
    }
    this.smoke.visible = level > 0;
    if (!level) return;
    const t = sea.t;
    this.smoke.children.forEach((o, i) => {
      if (o.name === 'damage-fire') {
        o.visible = level >= 2;
        o.scale.set(1, 0.8 + 0.35 * Math.abs(Math.sin(t * 23 + i)), 1);
        return;
      }
      const phase = (t * (level >= 2 ? 0.75 : 0.55) + i / SMOKE_PUFFS) % 1;
      o.position.set(at.x + Math.sin(i * 2.1 + t) * 0.12 * phase, at.y + phase * (level >= 2 ? 2.2 : 1.5), at.z + phase * 0.45);
      o.scale.setScalar((0.55 + phase * 1.7) * (level >= 2 ? 1.35 : 1));
      const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
      m.opacity = (1 - phase) * (level >= 2 ? 0.7 : 0.42);
      m.color.setHex(level >= 2 ? 0x2c2a28 : 0x77736c);
    });
  }

  /** Show or clear the wreck look. Materials are cloned per hull first, so
   *  a shared model material never darkens other vehicles. */
  setWrecked(on: boolean): void {
    if (on === this.wrecked) return;
    this.wrecked = on;
    const body = this.group.children[0];
    if (!body) return;
    body.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (on) {
        o.userData.liveMat = o.material;
        const burn = (m: THREE.Material): THREE.Material => {
          const c = m.clone();
          if ('color' in c && c.color instanceof THREE.Color) c.color.multiplyScalar(0.3);
          return c;
        };
        o.material = Array.isArray(o.material) ? o.material.map(burn) : burn(o.material);
      } else if (o.userData.liveMat) {
        o.material = o.userData.liveMat;
        delete o.userData.liveMat;
      }
    });
    body.rotation.z = on ? 0.22 : 0;
  }

  private sw = { h: 0, dx: 0, dz: 0 };
  private wheels: THREE.Object3D[] = [];
  /** Motorcycle body group, banked into turns. */
  private lean: THREE.Object3D | null = null;
  /** Minicopter rotors, spun while the engine runs. */
  private rotorMain: THREE.Object3D | null = null;
  private rotorTail: THREE.Object3D | null = null;
  private rotorHead: THREE.Object3D | null = null;
  private rotorDisc: THREE.Mesh | null = null;
  private rotorBlades: THREE.Object3D[] = [];
  /** Rendered rotor speed (0..1), eased toward the sim's rpm. */
  rotorVis = 0;
  /** Rotor spin angle (rad) and the sea clock it was last advanced at. */
  private rotorAngle = 0;
  private rotorClock: number | null = null;
  /** Water hull footprint (half extents) and lowest point, in group space. */
  private hullHalfX = 1.2;
  private hullHalfZ = 2.4;
  private hullBottom = -RAFT_DRAFT;
  private tmp = new THREE.Vector3();

  constructor(
    id: string,
    x: number,
    z: number,
    heading: number,
    assets: Assets,
    private world: VehicleWorld,
    kind: VehicleKind = 'raft',
  ) {
    this.id = id;
    this.state = createVehicleState(kind, x, z, heading);

    const gm = assets.glb('raft');
    const hull = kind === 'skiff' ? skiffModel(assets) : kind === 'motorboat' ? motorboatModel(assets)
      : kind === 'buggy' ? buggyModel() : kind === 'minicopter' ? minicopterModel()
      : kind === 'motorcycle' ? motorcycleModel() : new THREE.Mesh(gm.geo, gm.mat);
    // Water hulls float their deck above the waterline; a land vehicle's
    // wheels and an aircraft's skids sit on the ground, so its model base
    // is the reference.
    if (!landSpec(kind) && !isAircraft(kind)) hull.position.y = -RAFT_DRAFT;
    hull.castShadow = true;
    hull.receiveShadow = true;
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    this.group.add(hull);
    hull.traverse((o) => {
      if (/^wheel-/.test(o.name)) {
        o.userData.base = o.position.clone();
        this.wheels.push(o);
      }
      if (o.name === 'lean') this.lean = o;
      if (o.name === 'rotor-main') this.rotorMain = o;
      if (o.name === 'rotor-tail') this.rotorTail = o;
      if (o.name === 'rotor-head') this.rotorHead = o;
      if (o.name === 'rotor-disc' && o instanceof THREE.Mesh) this.rotorDisc = o;
      if (o.name === 'rotor-blade') this.rotorBlades.push(o);
    });
    // Hull footprint in group space, for the seabed clearance of water hulls.
    const hb = new THREE.Box3().setFromObject(hull);
    this.hullHalfX = Math.max(-hb.min.x, hb.max.x);
    this.hullHalfZ = Math.max(-hb.min.z, hb.max.z);
    this.hullBottom = hb.min.y;
    this.bodyY = this.state.y;
    this.sync({ ox: 0, oz: 0, t: 0 });
  }

  /** One sim step + render sync. `input` is the occupant's paddle intent
   *  (idle when unoccupied: a moored raft stays put and coasts to rest). */
  update(dt: number, input: VehicleInput, sea: SeaFrame): number {
    // The renderer's first frame has dt=0: sync the visual without
    // reprojecting a just-restored velocity or changing the grounded flag.
    const impact = dt > 0 ? stepVehicle(this.state, input, this.world, dt) : 0;
    this.sync(sea, dt);
    return impact;
  }

  /** Rotor presentation: spin at the rotor's speed (it spools up, runs
   *  down, and windmills in autorotation), cone the blades up with lift,
   *  blur them into a disc at speed, and tilt the disc ahead of the body
   *  the way the cyclic leans it. Advances on the sea clock, so network
   *  hulls (synced with dt 0) spin too. */
  private syncRotor(sea: SeaFrame): void {
    const s = this.state;
    const dt = this.rotorClock === null ? 0 : Math.max(0, Math.min(0.1, sea.t - this.rotorClock));
    this.rotorClock = sea.t;
    const target = this.wrecked ? 0 : s.rpm ?? 0;
    this.rotorVis += (target - this.rotorVis) * (1 - Math.exp(-3 * dt));
    if (dt === 0 && this.rotorVis === 0) this.rotorVis = target;
    this.rotorAngle = (this.rotorAngle + this.rotorVis * 38 * dt) % (Math.PI * 2);
    if (this.rotorMain) this.rotorMain.rotation.y = this.rotorAngle;
    if (this.rotorTail) this.rotorTail.rotation.x = (this.rotorAngle * 1.6) % (Math.PI * 2);
    for (const b of this.rotorBlades) b.rotation.x = (b.userData.side as number) * -0.06 * this.rotorVis;
    if (this.rotorDisc) {
      const blur = Math.max(0, (this.rotorVis - 0.55) / 0.45);
      this.rotorDisc.visible = blur > 0.01;
      (this.rotorDisc.material as THREE.MeshBasicMaterial).opacity = 0.32 * blur;
    }
    // The disc leads the body into the manoeuvre (relative to the airframe).
    if (this.rotorHead) this.rotorHead.rotation.set(-(s.pitch ?? 0) * 0.45 * this.rotorVis, 0, -(s.roll ?? 0) * 0.45 * this.rotorVis);
  }

  /** Network aircraft: the wire carries no attitude, so tilt it from its
   *  velocity in the body frame (steady flight is a steady tilt). */
  tiltFromVelocity(): void {
    const s = this.state;
    const fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
    const top = HELI_THRUST * Math.sin(HELI_TILT) / HELI_DRAG;
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    s.pitch = clamp((s.vx * fx + s.vz * fz) / top) * HELI_TILT;
    s.roll = clamp((s.vx * -fz + s.vz * fx) / top) * HELI_TILT;
  }

  /** Spring the chassis onto the wheel plane. It follows the plane's own
   *  vertical speed (no lag on a steady grade) while a sudden change of
   *  grade (a bump or dip) is absorbed over a few frames. The offset is
   *  capped so the wheels keep contact inside their travel; a jump (spawn,
   *  restore, teleport) snaps. */
  private suspension(target: number, dt: number): number {
    const prev = this.planeY;
    this.planeY = target;
    if (dt <= 0 || prev === null || Math.abs(target - prev) > 0.5) {
      this.bodyVy = 0;
      return target;
    }
    const planeVy = (target - prev) / dt;
    // Low-pass the plane's vertical speed (a steady grade passes with no
    // lag; a kink in it is spread over a few frames), with a weak pull
    // back onto the plane so the body never drifts.
    this.bodyVy += (planeVy - this.bodyVy) * (1 - Math.exp(-SUSPENSION_SMOOTH * dt));
    let y = this.bodyY + this.bodyVy * dt;
    y += (target - y) * (1 - Math.exp(-SUSPENSION_PULL * dt));
    if (Math.abs(y - target) <= SUSPENSION_SNAP) return y;
    this.bodyVy = planeVy;
    return target + Math.sign(y - target) * SUSPENSION_SNAP;
  }

  /** Live ref for the world's vehicle map (multiplayer-shaped). */
  ref(): { id: string; name: string; x: number; y: number; z: number; radius: number; heading: number } {
    const s = this.state;
    return { id: this.id, name: this.name, x: s.x, y: s.y, z: s.z, radius: hullRadius(this.kind), heading: s.heading };
  }

  /** Feet position of an occupant: kneeling in the hull, riding the heave;
   *  on a land vehicle, seated on the chassis on the ground. */
  seatPosition(out: THREE.Vector3): THREE.Vector3 {
    const s = this.state;
    if (isAircraft(this.kind)) {
      // The pilot's side of the bench (the passenger sits to the right).
      const seat = heliSeat(s, this.seatPassenger);
      return out.set(seat.x, seat.y, seat.z);
    }
    const spec = landSpec(this.kind);
    if (spec) out.set(s.x, this.bodyY + spec.seat, s.z);
    else if (this.seatPassenger) {
      // The motorboat's stern bench, riding the same swell.
      const seat = seatPoint(s, true, this.heave);
      out.set(seat.x, seat.y, seat.z);
    } else out.set(s.x, s.y + this.heave + RAFT_SEAT, s.z);
    return out;
  }

  /** Where an exiting player drops: into the water beside a boat, or onto
   *  the ground beside a land vehicle (preferring the dry side). */
  exitPosition(out: THREE.Vector3): THREE.Vector3 {
    const s = this.state;
    if (isAircraft(this.kind)) {
      // Step off the side; in the air that is a jump (the player falls).
      const x = s.x + Math.cos(s.heading) * 1.8, z = s.z - Math.sin(s.heading) * 1.8;
      return out.set(x, Math.max(this.world.heightAt(x, z), s.y), z);
    }
    const spec = landSpec(this.kind);
    if (!spec) return out.copy(raftExit(s));
    const rx = Math.cos(s.heading);
    const rz = -Math.sin(s.heading);
    const off = spec.radius + 0.8;
    let x = s.x + rx * off, z = s.z + rz * off;
    if (this.world.heightAt(x, z) < WATER_LEVEL) { x = s.x - rx * off; z = s.z - rz * off; }
    out.set(x, this.world.heightAt(x, z), z);
    return out;
  }

  /** Place the hull: boats ride the rendered swell; land vehicles follow the
   *  terrain, pitching and rolling with the slope under their wheels. `dt`
   *  lets the suspension ease; 0 snaps (constructor, restore). */
  sync(sea: SeaFrame, dt = 0): void {
    const s = this.state;
    this.syncSmoke(sea);
    if (isAircraft(this.kind)) {
      this.heave = 0;
      this.bodyY = s.y;
      this.group.position.set(s.x, s.y, s.z);
      // YXZ: yaw, then nose-down pitch, then right-down roll.
      this.group.rotation.set(-(s.pitch ?? 0), s.heading, -(s.roll ?? 0));
      this.syncRotor(sea);
      return;
    }
    if (landSpec(this.kind)) {
      this.heave = 0;
      // Suspension: the body rides the plane through the wheel contact
      // points; each wheel then travels on its own spring onto the ground
      // under it, so no wheel floats or sinks on uneven terrain.
      const fx = -Math.sin(s.heading);
      const fz = -Math.cos(s.heading);
      const rx = -fz, rz = fx;
      const at = (along: number, across: number): number =>
        this.world.heightAt(s.x + fx * along + rx * across, s.z + fz * along + rz * across);
      if (this.kind === 'motorcycle') {
        const hf = at(0.86, 0), hb = at(-0.82, 0);
        this.bodyY = this.suspension((hf + hb) / 2, dt);
        this.group.position.set(s.x, this.bodyY, s.z);
        this.group.rotation.set(Math.atan2(hf - hb, 1.68), s.heading, Math.atan2(at(0, 0.3) - at(0, -0.3), 0.6));
        // Bank the body into the turn like a rider, proportional to how
        // hard the turn is at the current speed.
        if (this.lean) {
          const speed = Math.hypot(s.vx, s.vz);
          this.lean.rotation.z = Math.max(-0.45, Math.min(0.45, s.yawRate * speed * 0.035));
        }
      } else {
        const fl = at(1.25, -0.82), fr = at(1.25, 0.82), bl = at(-1.3, -0.82), br = at(-1.3, 0.82);
        this.bodyY = this.suspension((fl + fr + bl + br) / 4, dt);
        this.group.position.set(s.x, this.bodyY, s.z);
        this.group.rotation.set(Math.atan2((fl + fr) / 2 - (bl + br) / 2, 2.55), s.heading,
          Math.atan2((fr + br) / 2 - (fl + bl) / 2, 1.64));
      }
      this.group.updateMatrixWorld(true);
      for (const w of this.wheels) {
        const base = w.userData.base as THREE.Vector3;
        const radius = (w.userData.radius as number | undefined) ?? 0.44;
        w.position.copy(base);
        w.updateMatrixWorld(true);
        const c = w.getWorldPosition(this.tmp);
        const travel = this.world.heightAt(c.x, c.z) + radius - c.y;
        w.position.y = base.y + Math.max(-WHEEL_TRAVEL, Math.min(WHEEL_TRAVEL, travel));
      }
      return;
    }
    const w = seaSwell(s.x - sea.ox, s.z - sea.oz, sea.t, this.sw);
    this.heave = WATER_SURFACE_OFFSET + w.h * HEAVE;
    const fx = -Math.sin(s.heading);
    const fz = -Math.cos(s.heading);
    // Lean into a turn like a planing hull, easing back when straight. The
    // sign matches the rider lean: a right turn (negative yaw rate) rolls
    // the right side down.
    const speed = Math.hypot(s.vx, s.vz);
    this.bank = Math.max(-0.18, Math.min(0.18, s.yawRate * speed * 0.03));
    // Surface slope along the nose (forward = (-sin, -cos)) and across it.
    const along = w.dx * fx + w.dz * fz;
    const across = w.dx * -fz + w.dz * fx;
    const pitch = Math.atan(along) * TILT;
    const roll = -Math.atan(across) * TILT;    // Deep-sea safe: the rendered hull bottom never goes under the bed,
    // even in a swell trough over a shoal or a beached hull. In open water
    // the centre sample alone already proves there is room; near the bed,
    // refine across the whole footprint (bow, stern, both beams).
    let bed = this.world.heightAt(s.x, s.z);
    if (s.y - bed < 3) {
      for (const a of [-this.hullHalfZ, 0, this.hullHalfZ]) for (const c of [-this.hullHalfX, 0, this.hullHalfX]) {
        if (!a && !c) continue;
        bed = Math.max(bed, this.world.heightAt(s.x + fx * a - fz * c, s.z + fz * a + fx * c));
      }
    }
    // A tilted hull corner is lower than the untilted hull bottom.
    const lowest = this.hullBottom * Math.cos(pitch) * Math.cos(roll)
      - Math.abs(Math.sin(roll)) * this.hullHalfX - Math.abs(Math.sin(pitch)) * this.hullHalfZ;
    this.heave = Math.max(this.heave, bed + 0.02 - s.y - lowest);
    this.group.position.set(s.x, s.y + this.heave, s.z);
    // YXZ: yaw, then pitch (nose up when the sea rises ahead), then roll
    // (swell slope plus the turn lean).
    this.group.rotation.set(pitch, s.heading, roll + this.bank);
  }
}

/**
 * The vehicle layer: owns the world's rafts, steps them, and mediates
 * boarding. World rafts come from raftSites(seed) — the same deterministic
 * sites the multiplayer server will derive.
 */
export class Vehicles {
  readonly list: Vehicle[] = [];
  /** The local player's current vehicle (null when on foot). */
  boarded: Vehicle | null = null;
  /** 0..1 board ease: the body glides from where it stood onto the deck. */
  boardT = 1;
  /** Feet position the board ease starts from. */
  readonly boardFrom = new THREE.Vector3();

  /** Local player boarded a vehicle. */
  onLocalBoard: ((v: Vehicle) => void) | null = null;
  /** Local player exited (Game drops them into the swim state). */
  onLocalExit: ((v: Vehicle) => void) | null = null;
  /** A hull was destroyed; `wasAboard` when the local player rode it. */
  onDestroyed: ((v: Vehicle, wasAboard: boolean) => void) | null = null;
  /** A hull reached zero integrity and became a wreck (it stays in the
   *  world and the save until a repair kit patches it); `wasAboard` when the
   *  local player was thrown out of it. */
  onWrecked: ((v: Vehicle, wasAboard: boolean) => void) | null = null;
  /** A wreck left unrepaired for WRECK_TTL was cleared away. */
  onCleared: ((v: Vehicle) => void) | null = null;

  /** The rendered sea frame (Game writes the water plane's origin + clock
   *  each frame) so hulls ride the waves the player sees. */
  readonly sea: SeaFrame = { ox: 0, oz: 0, t: 0 };

  private seq = 0;
  private readonly skiffWorld: VehicleWorld;

  constructor(
    private world: World,
    private assets: Assets,
    private seed: number,
  ) {
    this.skiffWorld = {
      heightAt: (x,z) => world.heightAt(x,z),
      blocksSkiff: (from,x,z,h) => this.structureBlocks(x,z,h,from),
    };
  }

  /** Spawn the deterministic world rafts (Naval Update increment 1). */
  spawnWorld(): void {
    for (const site of raftSites(this.seed)) {
      const id = `raft:${this.seq++}`;
      // Pre-fleet saves can still have a destruction mark from damageObject.
      const hp = this.world.objHp[id] ?? RAFT_HP;
      if (hp > 0) this.addHull(id, createVehicleState('raft', site.x, site.z, site.heading), hp);
    }
  }

  serialize(): FleetSave {
    const hulls: FleetSave['hulls'] = [];
    for (const v of this.list) {
      const hull = this.world.objectById(v.id);
      // Wrecks (hp 0) persist until repaired, like the server's.
      if (hull) hulls.push({ id: v.id, hp: Math.max(0, hull.hp),
        state: { ...v.state, occupants: [...v.state.occupants] },
        ...(v.kind === 'skiff' ? { cargo: v.cargo.map(c => ({ ...c })) } : {}),
        ...(v.upkeep.idle ? { idle: Math.round(v.upkeep.idle) } : {}), ...(v.upkeep.wreckAge ? { wreckAge: Math.round(v.upkeep.wreckAge) } : {}) });
    }
    return { version: 1, nextId: this.seq, hulls };
  }

  /** Initialise once on startup. Validate before adding any meshes. */
  restore(saved?: FleetSave): void {
    if (!saved || !validFleet(saved)) { this.spawnWorld(); return; }
    this.seq = saved.nextId;
    for (const { id, hp, state, cargo, idle, wreckAge } of saved.hulls) {
      const v = this.addHull(id, state, hp);
      v.setHull(hp, RAFT_HP);
      v.upkeep = { idle: idle ?? 0, wreckAge: wreckAge ?? 0 };
      v.cargo = (cargo ?? []).map(c => ({ ...c }));
      if (state.occupants.includes('local')) {
        this.boarded = v;
        this.world.raycastIgnore = id;
      }
    }
  }

  /** Spawn a raft at (x, z) on the sea surface (also used by headless
   *  tooling). */
  spawnRaft(x: number, z: number, heading = 0): Vehicle {
    return this.addHull(`raft:${this.seq++}`, createVehicleState('raft', x, z, heading), RAFT_HP);
  }

  /** Park a dune buggy on dry ground (kit deploy and headless tooling). */
  spawnBuggy(x: number, z: number, heading = 0): Vehicle {
    return this.spawnLand('buggy', x, z, heading);
  }

  /** Park a motorcycle on dry ground. */
  spawnMotorcycle(x: number, z: number, heading = 0): Vehicle {
    return this.spawnLand('motorcycle', x, z, heading);
  }

  /** Float a motorboat on the sea surface (kit deploy and headless tooling). */
  spawnMotorboat(x: number, z: number, heading = 0): Vehicle {
    return this.addHull(`motorboat:${this.seq++}`, createVehicleState('motorboat', x, z, heading), RAFT_HP);
  }

  private spawnLand(kind: VehicleKind, x: number, z: number, heading: number): Vehicle {
    const s = createVehicleState(kind, x, z, heading);
    s.y = this.world.heightAt(x, z);
    return this.addHull(`${kind}:${this.seq++}`, s, RAFT_HP);
  }

  /** Right-click a buggy kit: park it 3.5 m ahead when the ground there is
   *  dry, gentle and clear. */
  launchBuggy(feet: THREE.Vector3, yaw: number): boolean {
    return this.parkLand('buggy', feet, yaw, 3.5, 1.6);
  }

  /** Right-click a minicopter kit: set it down 4.5 m ahead on a flat, dry
   *  and clear pad. */
  launchMinicopter(feet: THREE.Vector3, yaw: number): boolean {
    const site = this.minicopterSite(feet, yaw);
    if (typeof site === 'string') return false;
    this.spawnLand('minicopter', site.x, site.z, yaw);
    return true;
  }

  /** Landing pad 4.5 m ahead (the shared heliPadProblem rule), or why not. */
  minicopterSite(feet: THREE.Vector3, yaw: number): string | { x: number; z: number } {
    if (this.boarded) return 'Step off your vehicle';
    const x = feet.x - Math.sin(yaw) * 4.5, z = feet.z - Math.cos(yaw) * 4.5;
    const problem = heliPadProblem(x, z, {
      heightAt: (px, pz) => this.world.heightAt(px, pz),
      inBounds: (px, pz) => Math.max(Math.abs(px), Math.abs(pz)) <= WORLD_EXTENT - 10,
    }, (px, pz, r) => this.bladeStrike(px, pz, r));
    return problem ?? { x, z };
  }

  /** Anything a rotor disc of radius `r` at (x, z) would hit: tree canopies
   *  (not just trunks), solid props, structures and other hulls. */
  private bladeStrike(x: number, z: number, r: number): boolean {
    for (const o of this.world.objectsNear(x, z, r + 4)) {
      if (o.hp <= 0) continue;
      const tree = o.type === 'tree_oak' || o.type === 'tree_pine';
      const or = tree ? o.radius * o.scale : vehicleObstacleRadius(o);
      if (or !== null && Math.hypot(o.x - x, o.z - z) < r + or) return true;
    }
    const ground = this.world.heightAt(x, z);
    for (const p of this.world.placedList()) {
      if (p.y > ground + 4) continue;
      const cx = Math.max(p.x, Math.min(x, p.x + 1)), cz = Math.max(p.z, Math.min(z, p.z + 1));
      if (Math.hypot(x - cx, z - cz) < r) return true;
    }
    return false;
  }

  /** Right-click a motorcycle kit: park it 3 m ahead on dry, clear ground. */
  launchMotorcycle(feet: THREE.Vector3, yaw: number): boolean {
    return this.parkLand('motorcycle', feet, yaw, 3, 1.8);
  }

  private parkLand(kind: VehicleKind, feet: THREE.Vector3, yaw: number, ahead: number, maxRelief: number): boolean {
    const radius = isAircraft(kind) ? hullRadius(kind) : landSpec(kind)?.radius;
    if (radius === undefined || this.boarded) return false;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const x = feet.x + fx * ahead, z = feet.z + fz * ahead;
    if (Math.max(Math.abs(x), Math.abs(z)) > WORLD_EXTENT - 10) return false;
    if (this.world.heightAt(x, z) < WATER_LEVEL + 0.3) return false;
    let lo = Infinity, hi = -Infinity;
    for (const along of [-1.5, 0, 1.5]) for (const across of [-1, 0, 1]) {
      const h = this.world.heightAt(x + fx * along - fz * across, z + fz * along + fx * across);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    if (hi - lo > maxRelief || lo < WATER_LEVEL + 0.2) return false;
    if (this.world.vehicleBlocked(x, z, radius + 0.5)) return false;
    if (this.list.some(v => Math.hypot(x - v.state.x, z - v.state.z) < (isAircraft(kind) ? 4 : 3))) return false;
    this.spawnLand(kind, x, z, yaw);
    return true;
  }

  /** Launch from shore with enough water under both ends and room at the helm. */
  skiffLaunchSite(feet: THREE.Vector3, yaw: number): string | { x: number; z: number } {
    if (this.boarded) return 'Step off your boat';
    if (Math.abs(feet.y - WATER_LEVEL) > 3) return 'Approach the waterline';
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const x = feet.x + fx * 4, z = feet.z + fz * 4;
    // Test the beam as well as the keel; a bank or dock can clip the
    // gunwale while the centre line still reads as clear water.
    for (const along of [-2.35, 0, 2.35]) for (const across of [-1.2, 0, 1.2]) {
      const px = x + fx * along - fz * across, pz = z + fz * along + fx * across;
      if (Math.max(Math.abs(px), Math.abs(pz)) > WORLD_EXTENT) return 'Face back into the bay';
      if (this.world.heightAt(px, pz) > WATER_LEVEL - 0.6) return 'Aim towards deeper water';
    }
    if (this.structureBlocks(x,z,yaw)) return 'Move clear of structures';
    if (this.list.some(v => Math.hypot(x-v.state.x,z-v.state.z) < 4.8)) return 'Move clear of other boats';
    return { x, z };
  }

  private structureBlocks(x: number, z: number, yaw: number, from?: VehicleState): boolean {
    // Conservative hull OBB vs 1 m cell; use the launch footprint underway
    // too. If an old save starts overlapped, permit retreat out of contact.
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    for (const p of this.world.placedList()) {
      if (p.y > WATER_LEVEL + 2.2 || p.y + this.world.placedHeight(p.type) < WATER_LEVEL - 0.6) continue;
      const dx = p.x + 0.5 - x, dz = p.z + 0.5 - z;
      const overlap = Math.min(3.06 - Math.abs(dx*fx + dz*fz), 1.91 - Math.abs(-dx*fz + dz*fx));
      if (overlap < 0) continue;
      if (from) {
        const px = p.x + 0.5 - from.x, pz = p.z + 0.5 - from.z;
        const a = -Math.sin(from.heading), b = -Math.cos(from.heading);
        if (overlap < Math.min(3.06 - Math.abs(px*a + pz*b), 1.91 - Math.abs(-px*b + pz*a))) continue;
      }
      return true;
    }
    const buoy = this.world.diveSite;
    if (buoy) {
      const overlap = (px: number, pz: number, h: number) => {
        const dx = buoy.x - px, dz = buoy.z - pz;
        return Math.min(3.0 - Math.abs(dx*Math.sin(h) + dz*Math.cos(h)),
          1.85 - Math.abs(dx*Math.cos(h) - dz*Math.sin(h)));
      };
      const next = overlap(x,z,yaw);
      if (next >= 0 && (!from || next >= overlap(from.x,from.z,from.heading))) return true;
    }
    return false;
  }

  launchSkiff(feet: THREE.Vector3, yaw: number): boolean {
    const site = this.skiffLaunchSite(feet, yaw);
    if (typeof site === 'string') return false;
    const { x, z } = site;
    this.addHull(`skiff:${this.seq++}`, createVehicleState('skiff', x, z, yaw), RAFT_HP);
    return true;
  }

  /** Right-click a motorboat kit: float it at the same checked shoreline
   *  site as the skiff (the hull is no wider). */
  launchMotorboat(feet: THREE.Vector3, yaw: number): boolean {
    const site = this.skiffLaunchSite(feet, yaw);
    if (typeof site === 'string') return false;
    const { x, z } = site;
    this.addHull(`motorboat:${this.seq++}`, createVehicleState('motorboat', x, z, yaw), RAFT_HP);
    return true;
  }

  private addHull(id: string, state: VehicleState, hp: number): Vehicle {
    const { x, z, heading } = state;
    const vworld: VehicleWorld = isPoweredBoat(state.kind) ? this.skiffWorld : landSpec(state.kind) || isAircraft(state.kind) ? {
      heightAt: (px, pz) => this.world.heightAt(px, pz),
      vehicleBlocked: (px, pz, r) => this.world.vehicleBlocked(px, pz, r, id),
      vehicleContact: (px, pz, r) => this.world.vehicleContact(px, pz, r, id),
      treesNear: (px, pz, r) => this.world.objectsNear(px, pz, r),
    } : this.world;
    const v = new Vehicle(id, x, z, heading, this.assets, vworld, state.kind);
    Object.assign(v.state, state, { occupants: [...state.occupants] });
    this.list.push(v);
    // Hull collision for swimmers + crosshair target: a WorldObject that
    // the movement push-out and the raycast both see (like the airdrop
    // crate). addExtraObject parents the hull group into the scene.
    const obj: WorldObject = {
      id: v.id, type: state.kind, x, y: v.state.y, z,
      radius: hullRadius(state.kind), hp, maxHp: RAFT_HP,
      scale: 1, rot: heading, inst: -1,
    };
    this.world.addExtraObject(obj, v.group);
    this.world.vehicles.set(v.id, v.ref());
    return v;
  }

  /** Step every raft. `input` is the local player's paddle intent, applied
   *  to the boarded raft only. Runs on the world clock (like airdrops). */
  update(dt: number, input: VehicleInput): void {
    if (this.boardT < 1) this.boardT = Math.min(1, this.boardT + dt / BOARD_EASE);
    for (const v of [...this.list]) {
      const o = this.world.objectById(v.id);
      // A hull whose world object is gone (removed by tooling), or a ditched
      // wreck that reached the seabed, goes too.
      if (!o || v.state.sunk) {
        const wasAboard = this.boarded === v;
        this.remove(v);
        this.onDestroyed?.(v, wasAboard);
        continue;
      }
      // Zero integrity: a wreck. The rider is thrown out; it stays in the
      // world and the save until a repair kit patches it (the server rule).
      if (o.hp <= 0 && !v.wrecked) {
        o.hp = 0;
        const wasAboard = this.boarded === v;
        if (wasAboard) this.tryExit();
        v.state.occupants.length = 0;
        v.setHull(0, o.maxHp);
        this.onWrecked?.(v, wasAboard);
      } else if (o.hp > 0) v.setHull(o.hp, o.maxHp);
      // The damage state costs power and fuel (HULL_CONDITION_EFFECTS).
      const intent = { ...(v === this.boarded ? input : IDLE), hull: Math.max(0, o.hp) / o.maxHp };
      v.burnRate = (v.state.fuel ?? 0) > 0 ? fuelBurnRate(v.state, intent) : 0;
      const impact = v.update(dt, intent, this.sea);
      // A hard landing or a crash costs hull (the collisionDamage the server
      // applies to every kind): the minicopter's falls and every driven
      // hull's hard crashes; the wreck check above runs on the next frame.
      if (!v.wrecked && (isAircraft(v.kind) || v.state.occupants.length)) o.hp = Math.max(0, o.hp - collisionDamage(impact));
      // A ditched aircraft floods (then sinks once wrecked).
      if (!v.wrecked) o.hp = Math.max(0, o.hp - floodDamage(v.state, dt));
      // Upkeep, on the world clock: idle hulls outside a garage decay, old
      // wrecks are cleared (the world's rafts are exempt; the server rule).
      if (dt > 0 && this.upkeepTick(v, o, dt)) {
        this.remove(v);
        this.onCleared?.(v);
        continue;
      }
      // Keep the WorldObject (collision + raycast) on the live state.
      o.x = v.state.x;
      o.y = landSpec(v.kind) || isAircraft(v.kind) ? v.state.y : v.state.y + WATER_SURFACE_OFFSET - RAFT_DRAFT;
      o.z = v.state.z;
      o.rot = v.state.heading;
      this.world.vehicles.set(v.id, v.ref());
    }
  }

  /** Seconds since the last shelter check, per hull (once a second). */
  private shelterClock = new Map<string, number>();

  /** Advance one hull's upkeep; true when its wreck is due to be cleared. */
  private upkeepTick(v: Vehicle, o: WorldObject, dt: number): boolean {
    const t = (this.shelterClock.get(v.id) ?? 1) + dt;
    if (t >= 1) {
      const near = this.world.placedList().filter((p) => Math.abs(p.x - v.state.x) < 6 && Math.abs(p.z - v.state.z) < 6);
      v.sheltered = vehicleSheltered(v.state, near);
      this.shelterClock.set(v.id, 0);
    } else this.shelterClock.set(v.id, t);
    const r = upkeepStep(v.upkeep, { occupied: v.state.occupants.length > 0, hp: o.hp, sheltered: v.sheltered, exempt: v.kind === 'raft' }, dt);
    if (r.decay > 0) o.hp = Math.max(0, o.hp - r.decay);
    v.upkeepNote = v.kind === 'raft' ? '' : upkeepLabel(v.upkeep, o.hp, v.sheltered);
    return r.clear;
  }

  /** Nearest raft within BOARD_RANGE of (x, z) whose deck is within a
   *  step/climb of the player's feet. */
  nearestBoardable(x: number, z: number, feetY: number): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = BOARD_RANGE;
    for (const v of this.list) {
      const s = v.state;
      // One driver per seat: an occupied hull is never offered, nor a wreck.
      if (s.occupants.length || v.wrecked) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d > bestD) continue;
      if (!withinBoardReach(s, { x, y: feetY, z })) continue;
      best = v;
      bestD = d;
    }
    return best;
  }

  /** Nearest hull within reach of (x, z), occupied or not (repair/target). */
  nearestHull(x: number, z: number, feetY: number): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = BOARD_RANGE;
    for (const v of this.list) {
      const s = v.state;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d > bestD) continue;
      if (!withinBoardReach(s, { x, y: feetY, z })) continue;
      best = v;
      bestD = d;
    }
    return best;
  }

  /** Current hull integrity from its world object (the damage authority). */
  hullHp(v: Vehicle): { hp: number; max: number } {
    const o = this.world.objectById(v.id);
    return { hp: o ? Math.max(0, Math.ceil(o.hp)) : 0, max: o?.maxHp ?? RAFT_HP };
  }

  /** Patch a hull with one repair kit: restores up to REPAIR_HULL, never
   *  past its maximum. The caller owns and consumes the kit on success. */
  repair(v: Vehicle): { ok: boolean; message: string } {
    const o = this.world.objectById(v.id);
    if (!o) return { ok: false, message: `${v.name} is gone` };
    if (o.hp >= o.maxHp) return { ok: false, message: `${v.name} is undamaged` };
    const before = Math.max(0, o.hp);
    o.hp = Math.min(o.maxHp, before + REPAIR_HULL);
    // A repaired hull is no longer a destruction mark for later spawns.
    if (this.world.objHp[v.id] === 0) delete this.world.objHp[v.id];
    v.setHull(o.hp, o.maxHp);
    v.upkeep.idle = 0;
    v.upkeep.wreckAge = 0;
    return { ok: true, message: `${before <= 0 ? `${v.name} wreck patched` : `${v.name} repaired`} +${Math.round(o.hp - before)} · hull ${Math.round(o.hp)}/${o.maxHp} · ${v.conditionLabel}` };
  }

  /** E near a raft: board it. Returns true when a board happened. */
  tryBoard(x: number, z: number, feetY: number): boolean {
    if (this.boarded) return false;
    const v = this.nearestBoardable(x, z, feetY);
    if (!v) return false;
    this.boarded = v;
    this.boardFrom.set(x, feetY, z);
    this.boardT = 0;
    v.state.occupants.push('local');
    this.world.raycastIgnore = v.id;
    this.onLocalBoard?.(v);
    return true;
  }

  /** E while aboard: exit. Returns the exited vehicle (null when on foot). */
  tryExit(): Vehicle | null {
    const v = this.boarded;
    if (!v) return null;
    this.release();
    this.onLocalExit?.(v);
    return v;
  }

  /** Drop the local occupant without the exit placement (death, respawn). */
  release(): void {
    const v = this.boarded;
    if (!v) return;
    v.state.occupants = v.state.occupants.filter((p) => p !== 'local');
    this.boarded = null;
    this.boardT = 1;
    this.world.raycastIgnore = null;
  }

  /**
   * Feet position for the boarded occupant this frame: the deck, eased in
   * from where the player stood over BOARD_EASE (smoothstep), so boarding
   * glides instead of popping.
   */
  occupantFeet(out: THREE.Vector3): THREE.Vector3 {
    const v = this.boarded;
    if (!v) return out;
    v.seatPosition(out);
    if (this.boardT < 1) {
      const t = this.boardT * this.boardT * (3 - 2 * this.boardT);
      out.lerpVectors(this.boardFrom, out, t);
    }
    return out;
  }

  /** Remove a vehicle (hull destroyed). */
  private remove(v: Vehicle): void {
    const i = this.list.indexOf(v);
    if (i < 0) return;
    this.list.splice(i, 1);
    if (this.boarded === v) this.release();
    this.world.vehicles.delete(v.id);
    // The hull group lives in the world's extra group: removeObject detaches
    // it (deplete has already run on the killing blow; this is a no-op then).
    this.world.removeObject(v.id);
  }
}

/**
 * Move one stack between the bag and a hull's hold. All-or-nothing: a
 * stack that only partly fits is refused and neither side changes.
 * Loading stows the selected bag stack; unloading takes the oldest hold
 * stack back into the bag.
 */
export function transferCargo(v: Vehicle, bag: Inventory, into: 'hold' | 'bag'): string {
  if (v.kind !== 'skiff') return 'Only the skiff has a hold';
  if (into === 'hold') {
    const id = bag.selectedId();
    const n = id ? bag.counts[bag.selected] : 0;
    const def = id ? ITEMS[id] : undefined;
    if (!id || !n || def?.kind !== 'resource') return 'Select a supply stack to stow';
    const slot = v.cargo.find((c) => c.id === id);
    if (!slot && v.cargo.length >= HOLD_SLOTS) return 'Hold full';
    if (slot && slot.count + n > def.max) return `Hold already has ${slot.count} ${def.name}`;
    if (slot) slot.count += n;
    else v.cargo.push({ id, count: n });
    bag.takeSelectedStack();
    return `Stowed ${n} ${def.name} · hold ${v.cargo.length}/${HOLD_SLOTS}`;
  }
  const slot = v.cargo[0];
  if (!slot) return 'Hold empty';
  const def = ITEMS[slot.id];
  if (!bag.canFit(slot.id, slot.count)) return `No room for ${slot.count} ${def.name}`;
  // canFit guarantees the full stack; keep any remainder in the hold so an
  // item can never be lost.
  const left = bag.add(slot.id, slot.count);
  if (left) slot.count = left;
  else v.cargo.shift();
  return `Took ${slot.count} ${def.name} · hold ${v.cargo.length}/${HOLD_SLOTS}`;
}
