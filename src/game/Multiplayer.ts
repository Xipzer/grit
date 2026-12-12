import * as THREE from 'three';
import { BoxPeeks } from './storageBox';
import { NetClient } from '../net/NetClient';
import { ENTITY_KIND, materialFromFlags, doorStateFromFlags, creatureHp, creatureMode, TICK_RATE } from '../net/protocol';
import type { Snapshot, EventMsg, WorldIdentity } from '../net/protocol';
import { placedTypeAt, PLACED_RENDER_HEIGHT } from '../net/placedTypes';
import { speciesAt } from './creatures';
import type { StructureMaterial } from '../world/structureMaterials';
import type { MoveWorld } from './movement';
import { Vehicle, type SeaFrame } from './Vehicle';
import { hasPassengerSeat, hullCondition, HULL_CONDITION_LABEL } from './vehicles';
import { WATER_LEVEL } from '../world/terrain';

const VEHICLE_NAMES: Record<string, string> = {
  raft: 'Raft', skiff: 'Steam Skiff', motorboat: 'Motorboat', buggy: 'Dune Buggy', motorcycle: 'Motorcycle', minicopter: 'Minicopter',
};
import type { VehicleMarker } from '../ui/Map';
import type { Assets } from '../world/assets';

export interface MultiplayerHooks {
  onInventory?(): void;
  onStationSnapshot?(): void;
  onClan?(): void;
  onShop?(): void;
  onDoor?(): void;
  /** Craft/inventory receipt: mirror the authoritative bag. */
  onBagReceipt?(payload: Record<string, unknown>): void;
  /** Interpolated server fauna, pushed once per frame (empty prunes). */
  onCreatures?(list: { id: number; species: string; x: number; y: number; z: number; yaw: number; hp: number; mode?: number }[], dt: number): void;
  /** Private container receipt: mirror loot, remainder and depletion. */
  onContainer?(payload: Record<string, unknown>): void;
  /** A chat message arrived (channel defaults to global for old servers). */
  onChat?(from: number, name: string, text: string, channel: 'global' | 'local'): void;
  /** Someone died: victim name and killer name ("the wild" for fauna). */
  onDeath?(name: string, byName: string): void;
  /** The server respawned this player: reset local survival presentation. */
  onRespawn?(): void;
  /** The server refilled a looted container: draw it again. */
  onContainerRespawn?(id: string): void;
  /** Someone felled, mined or emptied a world object: hide it. */
  onObjectDepleted?(id: string): void;
  /** The server's whole depleted set at join (the source of truth). */
  onDepletedSync?(ids: ReadonlySet<string>): void;
  /** The online roster or its clan tags changed. */
  onRoster?(): void;
  /** Another player fired at (x, z): for the gunshot caption. */
  onShot?(x: number, z: number, weapon: string): void;
  toast(text: string, opts?: { kind?: 'damage' | 'good' }): void;
  /** We died: the server's death event for this player. */
  onLocalDeath?(d: { byName: string; bag: number | null; dropped: Record<string, number>; x?: number; z?: number; respawnIn?: number }): void;
  /** We were hit; `from` is where it came from (world x/z), when known. */
  onLocalDamage?(dmg: number, from?: { x: number; z: number }): void;
}

export interface MultiplayerOptions {
  identity: WorldIdentity;
  url: string;
  name: string;
  world: MoveWorld;
  assets: Assets;
  scene: THREE.Scene;
  hooks: MultiplayerHooks;
}

const BODY_GEO = new THREE.CapsuleGeometry(0.22, 0.5, 4, 10);
const HEAD_GEO = new THREE.SphereGeometry(0.2, 12, 10);
const LEG_GEO = new THREE.CapsuleGeometry(0.07, 0.42, 3, 6);
const ARM_GEO = new THREE.CapsuleGeometry(0.055, 0.34, 3, 6);

/** Cheap procedural humanoid gait. Scalars only: no per-frame allocations. */
interface Avatar {
  group: THREE.Group;
  rig: THREE.Group;
  label: THREE.Sprite;
  name: string;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  phase: number;
  speed: number;
  gait: number;
  run: number;
  airT: number;
  idleT: number;
  lastX: number;
  lastY: number;
  lastZ: number;
  hasLast: boolean;
}
const PLACED_GEO = new THREE.BoxGeometry(1, 1, 1);
const BAG_GEO = new THREE.BoxGeometry(0.5, 0.35, 0.4);
const BAG_MAT = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 });
const LIMB_MAT = new THREE.MeshStandardMaterial({ color: 0x37414a, roughness: 0.9 });

/** Short "wood ×10, scrap ×2" summary for clan toasts. */
function countsText(value: unknown): string {
  const entries = Object.entries((value ?? {}) as Record<string, number>);
  return entries.length ? entries.map(([id, n]) => `${id} ×${n}`).join(', ') : 'empty';
}

/** Browser mirror of the server-owned clan session, for the clan panel. */
export interface ClanView {
  clan: string | null;
  members: { id: number; name: string }[];
  storage: Record<string, number>;
  invite: { clan: string; from: string } | null;
  status: string;
}

/** Browser mirror of one trade post's server-owned listings and held scrap. */
export interface ShopView {
  postId: number | null;
  listings: { id: number; item: string; count: number; price: number }[];
  pendingScrap: number;
  status: string;
}

/** Last server-confirmed door state (the code itself never reaches the client). */
export interface DoorView {
  placedId: number | null;
  locked: boolean | null;
  open: boolean | null;
  status: string;
}

/**
 * Browser-side multiplayer presentation: remote avatars, placed structures
 * and event toasts. Movement authority and prediction live in NetClient;
 * this class only draws what the server sent.
 */
export class Multiplayer {
  readonly net: NetClient;
  readonly group = new THREE.Group();
  private avatars = new Map<number, Avatar>();
  private placed = new Map<number, THREE.Mesh>();
  private bags = new Map<number, THREE.Mesh>();
  // Presentation only. Network hulls never enter Vehicles.list or a local save.
  readonly hulls = new Map<number, Vehicle>();
  /** Hulls this player deployed or rode: their last seen pose, so the map
   *  can point back to them once they leave the interest radius. */
  readonly myHulls = new Map<number, { kind: string; name: string; x: number; z: number; heading: number; wrecked: boolean }>();
  private names = new Map<number, string>();
  /** Clan tag per player id, from the roster and clan receipts. */
  private clans = new Map<number, string>();
  private hooks: MultiplayerHooks;
  /** A depletedSync still arriving in parts. */
  private depletedSync: { parts: number; got: Set<number>; ids: Set<string> } | null = null;
  private clanView: ClanView = { clan: null, members: [], storage: {}, invite: null, status: '' };
  private shopView: ShopView = { postId: null, listings: [], pendingScrap: 0, status: '' };
  private doorView: DoorView = { placedId: null, locked: null, open: null, status: '' };
  private bodyMats = new Map<number, THREE.MeshStandardMaterial>();
  private placedMats = new Map<string, THREE.MeshStandardMaterial>();
  /** Fauna from the last snapshot: species and authoritative hp per entity. */
  private creatureInfo = new Map<number, { species: string; hp: number; mode?: number }>();

  constructor(private opts: MultiplayerOptions) {
    this.hooks = opts.hooks;
    const slot = `grit-session:${opts.url}:${opts.identity.seed}:${opts.identity.generationVersion}`;
    this.net = new NetClient({
      resume: {
        get() { try { return sessionStorage.getItem(slot) ?? ''; } catch { return ''; } },
        set(key) { try { sessionStorage.setItem(slot, key); } catch { /* private browsing */ } },
      },
      url: opts.url,
      identity: opts.identity,
      name: opts.name,
      world: opts.world,
      onWelcome: (playerId) => {
        this.hooks.toast(`Connected as #${playerId}`);
      },
      onSnapshot: (s) => {
        this.onSnapshot(s);
        this.hooks.onStationSnapshot?.();
      },
      onEvent: (e) => this.onEvent(e),
      onClose: (reason) => {
        for (const hull of this.hulls.values()) this.group.remove(hull.group);
        this.hulls.clear();
        this.myHulls.clear();
        this.ownedHulls.clear();
        this.pendingMine.clear();
        for (const bag of this.bags.values()) this.group.remove(bag);
        this.bags.clear();
        for (const id of this.avatars.keys()) this.removeAvatar(id);
        for (const mesh of this.placed.values()) this.group.remove(mesh);
        this.placed.clear();
        this.names.clear();
        this.clans.clear();
        this.hooks.onRoster?.();
        this.clanView = { clan: null, members: [], storage: {}, invite: null, status: '' };
        this.shopView = { postId: null, listings: [], pendingScrap: 0, status: '' };
        this.doorView = { placedId: null, locked: null, open: null, status: '' };
        this.hooks.onClan?.();
        this.hooks.onShop?.();
        this.hooks.onDoor?.();
        this.hooks.onInventory?.(); // disconnect cleared both authoritative stock and reach
        this.hooks.toast(reason || 'Disconnected from server', { kind: 'damage' });
      },
    });
    opts.scene.add(this.group);
    this.net.connect();
  }

  update(dt: number, sea: SeaFrame): void {
    this.net.update(dt);
    for (const hull of this.hulls.values()) hull.sync(sea);
    for (const [id, a] of this.avatars) {
      if (id === this.net.playerId) continue;
      const pose = this.net.sampleEntity(id);
      if (!pose) continue;
      a.group.position.set(pose.x, pose.y, pose.z);
      a.group.rotation.y = pose.yaw;
      this.animateAvatar(a, pose.x, pose.y, pose.z, dt);
    }
    // Fauna: the same interpolator as players, handed to the renderer.
    if (this.hooks.onCreatures) {
      const list: { id: number; species: string; x: number; y: number; z: number; yaw: number; hp: number; mode?: number }[] = [];
      for (const [id, info] of this.creatureInfo) {
        const pose = this.net.sampleEntity(id);
        if (!pose) continue;
        list.push({ id, species: info.species, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, hp: info.hp, mode: info.mode });
      }
      this.hooks.onCreatures(list, dt);
    }
  }

  /** Drive limbs from interpolated displacement, so speed reads from the
   *  body without touching the wire format or the server hitbox. */
  private animateAvatar(a: Avatar, x: number, y: number, z: number, dt: number): void {
    if (!a.hasLast) {
      a.hasLast = true;
      a.lastX = x; a.lastY = y; a.lastZ = z;
      return;
    }
    const dx = x - a.lastX, dy = y - a.lastY, dz = z - a.lastZ;
    a.lastX = x; a.lastY = y; a.lastZ = z;
    let moved = dt > 1e-4 ? Math.hypot(dx, dz) / dt : 0;
    if (moved > 25) moved = 0; // respawn / teleport, not a sprint
    a.speed += (moved - a.speed) * Math.min(1, dt * 10);
    const gaitTarget = Math.max(0, Math.min(1, (a.speed - 0.4) / 2.0));
    a.gait += (gaitTarget - a.gait) * Math.min(1, dt * 8);
    a.run = Math.max(0, Math.min(1, (a.speed - 4.6) / 3.2));
    if (dt > 1e-4 && dy / dt > 2.0) a.airT = 0.5;
    a.airT = Math.max(0, a.airT - dt);
    a.idleT += dt;

    if (a.airT > 0) {
      // Tuck on the way up, reach on the way down.
      const fall = Math.max(0, Math.min(1, -dy * 8));
      a.legL.rotation.x = -0.55 + fall * 0.3;
      a.legR.rotation.x = 0.35 - fall * 0.2;
      a.armL.rotation.x = -0.9;
      a.armR.rotation.x = -0.7;
      a.rig.position.y = 0.02;
      a.rig.rotation.x = -0.08;
      a.rig.rotation.z = 0;
    } else if (a.gait > 0.02) {
      a.phase += dt * (5.0 + Math.min(8, a.speed) * 0.85);
      const amp = (0.38 + 0.42 * a.run) * a.gait;
      const s = Math.sin(a.phase), c = Math.cos(a.phase);
      a.legL.rotation.x = s * amp;
      a.legR.rotation.x = -s * amp;
      a.armL.rotation.x = -s * amp * 0.75;
      a.armR.rotation.x = s * amp * 0.75;
      a.rig.position.y = Math.abs(c) * 0.035 * a.gait;
      a.rig.rotation.x = -0.1 * a.run - 0.04 * a.gait;
      a.rig.rotation.z = s * 0.03 * a.gait;
    } else {
      const br = Math.sin(a.idleT * 1.8);
      a.legL.rotation.x = a.legR.rotation.x = 0;
      a.armL.rotation.x = br * 0.025;
      a.armR.rotation.x = -br * 0.025;
      a.rig.position.y = br * 0.006;
      a.rig.rotation.x = 0;
      a.rig.rotation.z = 0;
    }
  }

  /** Server-owned clan session the panel renders (never authoritative). */
  clan(): ClanView { return this.clanView; }

  /** Nearby online players the clan can invite (server ids + known names). */
  nearbyPlayers(): { id: number; name: string }[] {
    const snap = this.net.lastSnapshot;
    if (!snap) return [];
    return snap.entities
      .filter((e) => e.kind === ENTITY_KIND.PLAYER && e.id !== this.net.playerId)
      .map((e) => ({ id: e.id, name: this.names.get(e.id) ?? `#${e.id}` }));
  }

  /** Online players for the compact list: everyone known, self first. */
  players(): { id: number; name: string; clan: string | null; self: boolean }[] {
    const list = [...this.names.entries()].map(([id, name]) => ({
      id, name, clan: this.clans.get(id) ?? null, self: id === this.net.playerId,
    }));
    list.sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0) || a.name.localeCompare(b.name));
    return list;
  }

  /** Send a chat line on a channel; the server echoes it back to everyone. */
  chat(text: string, channel: 'global' | 'local' = 'global'): void {
    this.net.sendAction('chat', { text, channel });
  }

  /** Online clan mates with their authoritative interpolated positions. */
  /** Map parking indicator: every hull in view, plus this player's own
   *  hulls out of view at their last seen spot. */
  vehicleMarkers(): VehicleMarker[] {
    const out: VehicleMarker[] = [];
    for (const [id, h] of this.hulls) {
      const state = h.netHp <= 0 ? 'wreck' : this.net.raftId === id ? 'aboard'
        : h.state.occupants.length ? 'occupied' : 'parked';
      out.push({ id: `net:${id}`, kind: h.kind, name: h.name, x: h.state.x, z: h.state.z, heading: h.state.heading, state,
        owned: this.ownedHulls.has(id), condition: h.condition === 'intact' ? undefined : h.conditionLabel,
        upkeep: this.ownedHulls.get(id)?.upkeep || undefined });
    }
    // Owned hulls out of view: live from the server's owner list.
    for (const [id, m] of this.ownedHulls) {
      if (this.hulls.has(id)) continue;
      const c = hullCondition(m.hp, 40);
      out.push({ id: `net:${id}`, kind: m.kind, name: VEHICLE_NAMES[m.kind] ?? m.kind, x: m.x, z: m.z, heading: m.heading,
        state: m.hp <= 0 ? 'wreck' : m.inUse ? 'occupied' : 'parked', owned: true,
        condition: c === 'intact' ? undefined : HULL_CONDITION_LABEL[c], upkeep: m.upkeep || undefined });
    }
    for (const [id, m] of this.myHulls) {
      if (this.hulls.has(id) || this.ownedHulls.has(id)) continue;
      out.push({ id: `net:${id}`, kind: m.kind, name: m.name, x: m.x, z: m.z, heading: m.heading,
        state: m.wrecked ? 'wreck' : 'remembered' });
    }
    return out;
  }

  /** Remember a hull as this player's (deployed or boarded). */
  private rememberHull(id: number): void {
    const h = this.hulls.get(id);
    if (h) this.myHulls.set(id, { kind: h.kind, name: h.name, x: h.state.x, z: h.state.z, heading: h.state.heading, wrecked: h.netHp <= 0 });
    else if (!this.myHulls.has(id)) this.pendingMine.add(id);
  }
  /** The server's list of hulls this player deployed, wherever they are
   *  (the private ownedVehicles event, every 2 s). */
  readonly ownedHulls = new Map<number, { kind: string; x: number; z: number; heading: number; hp: number; inUse: boolean; upkeep: string }>();
  /** Deployed hull ids whose first snapshot has not arrived yet. */
  private pendingMine = new Set<number>();

  mateMarkers(): { id: number; name: string; x: number; z: number }[] {
    const out: { id: number; name: string; x: number; z: number }[] = [];
    for (const m of this.clanView.members) {
      if (m.id === this.net.playerId) continue;
      const pose = this.net.sampleEntity(m.id);
      if (pose) out.push({ id: m.id, name: m.name, x: pose.x, z: pose.z });
    }
    return out;
  }

  /** Send one clan/storage action; the private receipt updates the mirror. */
  clanAction(op: string, payload: Record<string, unknown> = {}): void {
    this.net.sendAction('clan', { op, ...payload });
  }

  /** Trade post the player is standing at, or null (same 6 m as the server). */
  nearTradePost(): number | null {
    const snap = this.net.lastSnapshot;
    if (!snap) return null;
    for (const e of snap.entities) {
      if (e.kind !== ENTITY_KIND.PLACED || placedTypeAt(e.aux) !== 'trade_post') continue;
      if (Math.hypot(e.x + 0.5 - snap.self.x, e.z + 0.5 - snap.self.z) <= 6) return e.id;
    }
    return null;
  }

  shop(): ShopView { return this.shopView; }

  /** Send one trade-post action for the post being stood at. */
  shopAction(op: string, payload: Record<string, unknown> = {}): void {
    const postId = this.nearTradePost() ?? this.shopView.postId;
    if (postId === null) return;
    this.net.sendAction('shop', { op, postId, ...payload });
  }

  /** Door the player is aiming at within reach (server uses the same 6 m). */
  nearDoor(yaw: number): number | null {
    return this.nearPlaced('door', yaw, 6);
  }

  /** Storage box in front of the player within the server's reach. */
  nearStorageBox(yaw: number): number | null {
    return this.nearPlaced('storage_box', yaw, 3.3);
  }

  /** The best placed structure of `type` roughly in front within `reach`. */
  private nearPlaced(type: string, yaw: number, reach: number): number | null {
    const snap = this.net.lastSnapshot;
    if (!snap) return null;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    let best: number | null = null, bestScore = -1;
    for (const e of snap.entities) {
      if (e.kind !== ENTITY_KIND.PLACED || placedTypeAt(e.aux) !== type) continue;
      const dx = e.x + 0.5 - snap.self.x, dz = e.z + 0.5 - snap.self.z;
      const d = Math.hypot(dx, dz);
      if (d > reach) continue;
      const dot = d < 0.01 ? 1 : (dx * fx + dz * fz) / d;
      if (dot < 0.35) continue; // must be roughly in front, not behind
      const score = dot - d * 0.01;
      if (score > bestScore) { best = e.id; bestScore = score; }
    }
    return best;
  }

  /** Last server view of a storage box (from a box receipt). */
  boxView: { id: number; items: Record<string, number>; label: string } | null = null;
  /** Every box this client has seen, with when (ms): the crosshair
   *  preview reads it. Contents only ever come from the server. */
  readonly boxSeen = new Map<number, { items: Record<string, number>; label: string; at: number }>();
  /** Quiet crosshair looks (throttled, no toast on refusal). */
  private peeks = new BoxPeeks();

  /**
   * Ask the server what is in a box the crosshair rests on, at most once
   * per 1.5 s per box. The answer fills `boxSeen`; a refusal (walked
   * out of reach) stays silent.
   */
  peekBox(id: number, now = performance.now()): boolean {
    if (!this.peeks.due(id, now)) return false;
    this.peeks.track(this.net.inventoryIntent('boxView', { box: id }));
    return true;
  }

  /** Send one inventory intent; returns its action id. */
  inventoryIntent(op: string, payload: Record<string, unknown> = {}): number {
    return this.net.inventoryIntent(op, payload);
  }

  door(): DoorView { return this.doorView; }

  /** Sends the code to the server; the panel never stores or echoes it. */
  doorAction(op: string, payload: Record<string, unknown> = {}): void {
    if (payload.placedId === undefined) return;
    this.net.sendAction('door', { op, ...payload });
  }

  private setClan(patch: Partial<ClanView>): void {
    const before = this.clanView.clan;
    Object.assign(this.clanView, patch);
    // Members in a receipt carry the clan tag in the player list.
    if (patch.members !== undefined || patch.clan !== undefined) {
      const name = this.clanView.clan;
      for (const m of this.clanView.members) {
        if (name) this.clans.set(m.id, name);
        else this.clans.delete(m.id);
      }
      if (before !== this.clanView.clan) this.hooks.onRoster?.();
    }
    this.hooks.onClan?.();
  }

  private onSnapshot(snap: Snapshot): void {
    for (const r of snap.rafts) {
      let hull = this.hulls.get(r.id);
      // A wipe can reuse an id for another kind: rebuild the model then.
      if (hull && hull.kind !== r.kind) {
        this.group.remove(hull.group);
        this.hulls.delete(r.id);
        hull = undefined;
      }
      if (!hull) {
        hull = new Vehicle(`net:${r.kind}:${r.id}`, r.x, r.z, r.heading, this.opts.assets, this.opts.world, r.kind);
        this.hulls.set(r.id, hull);
        this.group.add(hull.group);
        hull.netTick = snap.tick;
      }
      // Velocity and yaw rate from consecutive snapshots: the helm speed,
      // turn lean and banking read them; the wire carries only the pose.
      const ticks = snap.tick - hull.netTick;
      if (ticks > 0 && ticks < TICK_RATE) {
        const dt = ticks / TICK_RATE;
        hull.state.vx = (r.x - hull.state.x) / dt;
        hull.state.vz = (r.z - hull.state.z) / dt;
        const turn = Math.atan2(Math.sin(r.heading - hull.state.heading), Math.cos(r.heading - hull.state.heading));
        hull.state.yawRate = turn / dt;
      } else if (ticks !== 0) hull.state.vx = hull.state.vz = hull.state.yawRate = 0;
      hull.netTick = snap.tick;
      Object.assign(hull.state, { x: r.x, y: r.y, z: r.z, heading: r.heading,
        grounded: r.grounded, occupants: r.driver ? [String(r.driver)] : [] });
      if (hasPassengerSeat(hull.kind)) {
        hull.state.passenger = r.passenger ? String(r.passenger) : '';
        hull.seatPassenger = r.passenger === this.net.playerId;
      }
      if (hull.kind === 'minicopter') {
        // Ditched is derived from the pose (down on open water), as the
        // server's own rule: no wire field.
        hull.state.ditched = r.grounded && this.opts.world.heightAt(r.x, r.z) < WATER_LEVEL - 0.2;
        // The wire has no rotor speed: an engine with a pilot and fuel runs
        // at flight RPM, a piloted dry rotor in the air windmills.
        hull.state.rpm = r.driver && r.fuel > 0 ? 1 : r.driver && !r.grounded && r.hp > 0 ? 0.9 : 0;
      }
      if ('fuel' in hull.state) hull.state.fuel = r.fuel;
      if (hull.kind === 'minicopter') hull.tiltFromVelocity();
      hull.netHp = r.hp;
      hull.setHull(r.hp, 40);
    }
    // Own hulls: follow them while in view; a deploy receipt can beat the
    // hull's first snapshot. One that vanished in view was wiped.
    if (this.net.raftId) this.rememberHull(this.net.raftId);
    for (const id of this.pendingMine) {
      if (this.hulls.has(id)) { this.pendingMine.delete(id); this.rememberHull(id); }
    }
    const me = this.net.predictor?.state;
    for (const [id, m] of this.myHulls) {
      if (this.hulls.has(id)) this.rememberHull(id);
      else if (me && Math.hypot(m.x - me.x, m.z - me.z) < 40) this.myHulls.delete(id);
    }
    for (const [id, hull] of this.hulls) {
      if (!snap.rafts.some((r) => r.id === id)) {
        this.group.remove(hull.group);
        this.hulls.delete(id);
      }
    }
    const seenPlaced = new Set<number>();
    const seenBags = new Set<number>();
    const seenPlayers = new Set<number>();
    const seenCreatures = new Set<number>();
    for (const e of snap.entities) {
      if (e.kind === ENTITY_KIND.PLAYER) {
        if (e.id === this.net.playerId) continue;
        seenPlayers.add(e.id);
        this.ensureAvatar(e.id);
      } else if (e.kind === ENTITY_KIND.PLACED) {
        seenPlaced.add(e.id);
        this.ensurePlaced(e.id, e.aux, e.x, e.y, e.z, e.hp, e.flags);
      } else if (e.kind === ENTITY_KIND.CREATURE) {
        // Server-owned fauna: species in aux, hp and AI mode packed into flags.
        seenCreatures.add(e.id);
        this.creatureInfo.set(e.id, { species: speciesAt(e.aux)?.id ?? '', hp: creatureHp(e.flags, e.hp), mode: creatureMode(e.flags) });
      } else if (e.kind === ENTITY_KIND.RESOURCE) {
        // Loot bag dropped on death (aux 0). Press E next to it to loot.
        seenBags.add(e.id);
        let bag = this.bags.get(e.id);
        if (!bag) {
          bag = new THREE.Mesh(BAG_GEO, BAG_MAT);
          bag.castShadow = true;
          this.group.add(bag);
          this.bags.set(e.id, bag);
        }
        bag.position.set(e.x, e.y + 0.18, e.z);
      }
    }
    for (const id of this.avatars.keys()) if (!seenPlayers.has(id)) this.removeAvatar(id);
    // Interest management: structures outside the radius are hidden until
    // the server sends them again.
    for (const [id, mesh] of this.placed) {
      if (!seenPlaced.has(id)) {
        this.group.remove(mesh);
        this.placed.delete(id);
      }
    }
    for (const [id, mesh] of this.bags) {
      if (!seenBags.has(id)) {
        this.group.remove(mesh);
        this.bags.delete(id);
      }
    }
    for (const id of [...this.creatureInfo.keys()]) if (!seenCreatures.has(id)) this.creatureInfo.delete(id);
  }

  private ensureAvatar(id: number): void {
    let a = this.avatars.get(id);
    if (!a) {
      const g = new THREE.Group();
      const rig = new THREE.Group();
      g.add(rig);
      const mat = this.colorMat(id);
      const part = (geo: THREE.BufferGeometry, y: number, x = 0): THREE.Mesh => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(x, y, 0);
        mesh.castShadow = true;
        rig.add(mesh);
        return mesh;
      };
      part(BODY_GEO, 1.08);
      part(HEAD_GEO, 1.65);
      const limb = (geo: THREE.BufferGeometry, x: number, y: number): THREE.Group => {
        const pivot = new THREE.Group();
        pivot.position.set(x, y, 0);
        if (!geo.boundingSphere) geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, LIMB_MAT);
        mesh.position.y = -(geo.boundingSphere?.radius ?? 0.2);
        mesh.castShadow = true;
        pivot.add(mesh);
        rig.add(pivot);
        return pivot;
      };
      const legL = limb(LEG_GEO, -0.11, 0.64);
      const legR = limb(LEG_GEO, 0.11, 0.64);
      const armL = limb(ARM_GEO, -0.31, 1.28);
      const armR = limb(ARM_GEO, 0.31, 1.28);
      const label = this.makeLabel(`#${id}`);
      g.add(label);
      this.group.add(g);
      a = {
        group: g, rig, label, name: `#${id}`, legL, legR, armL, armR,
        phase: 0, speed: 0, gait: 0, run: 0, airT: 0, idleT: 0,
        lastX: 0, lastY: 0, lastZ: 0, hasLast: false,
      };
      this.avatars.set(id, a);
    }
    const name = this.names.get(id);
    if (name && name !== a.name) {
      a.name = name;
      a.group.remove(a.label);
      a.label = this.makeLabel(name);
      a.group.add(a.label);
    }
  }

  private removeAvatar(id: number): void {
    const avatar = this.avatars.get(id);
    if (!avatar) return;
    this.group.remove(avatar.group);
    avatar.label.material.map?.dispose();
    avatar.label.material.dispose();
    this.avatars.delete(id);
  }

  private ensurePlaced(id: number, aux: number, x: number, y: number, z: number, hp: number, flags: number): void {
    const type = placedTypeAt(aux);
    const material = materialFromFlags(flags);
    const h = PLACED_RENDER_HEIGHT[type] ?? 1;
    let mesh = this.placed.get(id);
    if (!mesh) {
      // Per-mesh clone: damage tinting must not leak between structures.
      mesh = new THREE.Mesh(PLACED_GEO, this.placedMaterial(type, material).clone());
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.id = id;
      mesh.userData.material = material;
      this.group.add(mesh);
      this.placed.set(id, mesh);
    } else if (mesh.userData.material !== material) {
      // Materials are fixed per structure, but never render a stale one.
      const old = mesh.material as THREE.MeshStandardMaterial;
      mesh.material = this.placedMaterial(type, material).clone();
      old.dispose();
      mesh.userData.material = material;
    }
    mesh.position.set(x, y + h / 2, z);
    // An open door is a thin slab at the hinge side: the server has stopped
    // its collision, so remote clients should not see a closed door either.
    if (type === 'door') {
      const door = doorStateFromFlags(flags);
      mesh.scale.set(door.open ? 0.12 : 1, h, 1);
    } else {
      mesh.scale.set(1, h, 1);
    }
    // Damaged structures darken toward red.
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const base = this.placedMaterial(type, material).color;
    const frac = Math.max(0, Math.min(1, hp / 15));
    mat.color.setRGB(
      base.r * (0.7 + (1 - frac) * 0.5),
      base.g * (frac * 0.6 + 0.15),
      base.b * (frac * 0.5 + 0.15),
    );
  }

  private onEvent(e: EventMsg): void {
    switch (e.type) {
      case 'roster': {
        const list = (e.payload.players as { id: number; name: string; clan?: string | null }[] | undefined) ?? [];
        for (const p of list) {
          this.names.set(p.id, p.name);
          if (p.clan) this.clans.set(p.id, p.clan);
          else this.clans.delete(p.id);
        }
        this.hooks.onRoster?.();
        break;
      }
      case 'join': {
        const id = Number(e.payload.id);
        const name = String(e.payload.name ?? `#${id}`);
        this.names.set(id, name);
        this.hooks.onRoster?.();
        break;
      }
      case 'leave': {
        const id = Number(e.payload.id);
        this.names.delete(id);
        this.clans.delete(id);
        this.removeAvatar(id);
        this.hooks.onRoster?.();
        break;
      }
      case 'hit': {
        if (Number(e.payload.target) === this.net.playerId) {
          const dmg = Number(e.payload.dmg ?? 0);
          // The server names the source point; else the attacker we see.
          const fx = Number(e.payload.fx), fz = Number(e.payload.fz);
          let from: { x: number; z: number } | undefined;
          if (Number.isFinite(fx) && Number.isFinite(fz)) from = { x: fx, z: fz };
          else if (Number(e.payload.by) > 0) {
            const pose = this.net.sampleEntity(Number(e.payload.by));
            if (pose) from = { x: pose.x, z: pose.z };
          }
          this.hooks.onLocalDamage?.(dmg, from);
          this.hooks.toast(`-${dmg} HP`, { kind: 'damage' });
        }
        break;
      }
      case 'death':
        this.hooks.onDeath?.(String(e.payload.name ?? 'Someone'), String(e.payload.byName ?? 'the wild'));
        if (Number(e.payload.id) === this.net.playerId) {
          const n = (v: unknown): number | undefined => (Number.isFinite(Number(v)) && v !== null && v !== undefined ? Number(v) : undefined);
          this.hooks.onLocalDeath?.({
            byName: String(e.payload.byName ?? 'the wild'),
            bag: n(e.payload.bag) ?? null,
            dropped: (e.payload.dropped ?? {}) as Record<string, number>,
            x: n(e.payload.x), z: n(e.payload.z), respawnIn: n(e.payload.respawnIn),
          });
        }
        break;
      case 'respawn':
        if (Number(e.payload.id) === this.net.playerId) this.hooks.onRespawn?.();
        break;
      case 'containerRespawn':
        if (typeof e.payload.id === 'string') this.hooks.onContainerRespawn?.(e.payload.id);
        break;
      case 'harvested':
      case 'depleted':
        if (typeof e.payload.id === 'string') this.hooks.onObjectDepleted?.(e.payload.id);
        break;
      case 'depletedSync': {
        const part = Number(e.payload.part), parts = Number(e.payload.parts);
        const ids = Array.isArray(e.payload.ids) ? e.payload.ids.filter((x): x is string => typeof x === 'string') : [];
        if (!Number.isSafeInteger(parts) || parts < 1 || !Number.isSafeInteger(part) || part < 0 || part >= parts) break;
        if (part === 0) this.depletedSync = { parts, got: new Set(), ids: new Set() };
        const sync = this.depletedSync;
        if (!sync || sync.parts !== parts) break;
        sync.got.add(part);
        for (const id of ids) sync.ids.add(id);
        if (sync.got.size === parts) {
          this.depletedSync = null;
          this.hooks.onDepletedSync?.(sync.ids);
        }
        break;
      }
      case 'shot':
        if (Number(e.payload.id) !== this.net.playerId) {
          this.hooks.onShot?.(Number(e.payload.x), Number(e.payload.z), String(e.payload.weapon ?? ''));
        }
        break;
      case 'looted':
        if (Number(e.payload.by) === this.net.playerId) this.hooks.toast('Looted a bag', { kind: 'good' });
        break;
      case 'chat':
        this.hooks.onChat?.(
          Number(e.payload.from ?? 0),
          String(e.payload.name ?? '???'),
          String(e.payload.text ?? ''),
          e.payload.channel === 'local' ? 'local' : 'global',
        );
        break;
      case 'wipe':
        // A live Game and its meshes belong to one generator and seed.
        // Rediscover both before constructing the replacement world.
        this.net.close();
        location.reload();
        break;
      case 'clan': {
        const p = e.payload;
        const clan = p.clan as string | null;
        const members = p.members as { id: number; name: string }[] | undefined;
        const storage = p.storage as Record<string, number> | undefined;
        if (p.op === 'storage') {
          this.setClan({ storage: storage ?? {}, status: `Shared box: ${countsText(storage)}` });
          this.hooks.toast(`Clan storage: ${countsText(storage)}`, { kind: 'good' });
        } else {
          this.setClan({
            clan, members: members ?? [],
            ...(clan ? {} : { storage: {} }),
            status: clan ? `Clan ${clan}` : 'Left clan',
          });
          const names = (members ?? []).map((m) => m.name).join(', ');
          if (clan) this.hooks.toast(`Clan ${clan}${names ? `: ${names}` : ''}`, { kind: 'good' });
          else this.hooks.toast('Left clan');
        }
        break;
      }
      case 'clanInvite':
        this.setClan({
          invite: { clan: String(e.payload.clan), from: String(e.payload.from) },
          status: 'Clan invite received',
        });
        this.hooks.toast(`Clan invite from ${e.payload.from}: ${e.payload.clan}`, { kind: 'good' });
        break;
      case 'action':
        if (e.payload.action === 'openContainer') this.hooks.onContainer?.(e.payload);
        else if (e.payload.action === 'clan') this.clanReceipt(e.payload);
        else if (e.payload.action === 'shop') this.shopReceipt(e.payload);
        else if (e.payload.action === 'door') this.doorReceipt(e.payload);
        else if (e.payload.action === 'craft' || e.payload.action === 'inventory' || e.payload.action === 'vehicle'
          || e.payload.action === 'consume' || e.payload.action === 'repair'
          || e.payload.action === 'campfire') this.bagReceipt(e.payload);
        else if (!e.payload.ok) this.hooks.toast(String(e.payload.reason ?? 'Action failed'), { kind: 'damage' });
        else if (e.payload.action === 'smelt') this.hooks.toast(`${e.payload.recovered ? 'Last smelt' : 'Smelted'}: ${e.payload.produced} × ${e.payload.recipeId}`, { kind: 'good' });
        else if (e.payload.action === 'boardRaft') this.hooks.toast(this.boardHint());
        else if (e.payload.action === 'exitRaft') this.hooks.toast('Left vehicle');
        break;
      case 'inventory': this.hooks.onInventory?.(); break;
      case 'ownedVehicles': {
        // Private: every hull this player deployed, wherever it is.
        this.ownedHulls.clear();
        const list = Array.isArray(e.payload.hulls) ? e.payload.hulls as Record<string, unknown>[] : [];
        for (const h of list) {
          if (typeof h.id !== 'number' || typeof h.kind !== 'string' || ![h.x, h.z, h.heading, h.hp].every((v) => typeof v === 'number')) continue;
          this.ownedHulls.set(h.id, { kind: h.kind, x: h.x as number, z: h.z as number, heading: h.heading as number,
            hp: h.hp as number, inUse: !!h.inUse, upkeep: typeof h.upkeep === 'string' ? h.upkeep.slice(0, 32) : '' });
        }
        break;
      }
      case 'vehicleHit': {
        // Only the shooter, the rider and an ejected rider hear about it.
        const me = this.net.playerId, p = e.payload;
        const hull = `${p.wrecked ? 'wrecked' : `hull ${p.hp}/40 · ${HULL_CONDITION_LABEL[hullCondition(Number(p.hp), 40)]}`}`;
        if (p.cause === 'flood' && (p.ejected === me || p.ejectedPassenger === me)) this.hooks.toast('Flooded: the minicopter is sinking. Swim clear.', { kind: 'damage' });
        else if (p.ejected === me) this.hooks.toast('Your vehicle was wrecked. A Repair Kit (E) patches it.', { kind: 'damage' });
        else if (p.by === me) this.hooks.toast(`Hit ${String(p.kind)} · ${hull}`, { kind: 'good' });
        else if (this.net.raftId === p.id) this.hooks.toast(`${p.cause === 'collision' ? 'Crash' : 'Under fire'} · ${hull}`, { kind: 'damage' });
        break;
      }
      default:
        break;
    }
  }

  /** Private clan storage receipt: the box and bag are already committed. */
  private clanReceipt(p: Record<string, unknown>): void {
    const ok = !!p.ok;
    const op = String(p.op ?? 'clan');
    const clan = p.clan as string | null | undefined;
    const members = p.members as { id: number; name: string }[] | undefined;
    const storage = p.storage as Record<string, number> | undefined;
    let status: string;
    if (!ok) status = String(p.reason ?? 'Clan action failed');
    else if (p.recovered) status = `Last clan action: ${op}`;
    else if (op === 'deposit' || op === 'withdraw') {
      const moved = ((p.moved as [string, number][] | undefined) ?? [])
        .map(([id, n]) => `${id} ×${n}`).join(', ');
      status = `${op === 'deposit' ? 'Stored' : 'Took'} ${moved || 'nothing'} · box ${countsText(storage)}`;
    } else if (op === 'storage') status = `Shared box: ${countsText(storage)}`;
    else status = clan ? `Clan ${clan}` : 'Left clan';
    this.setClan({
      clan: clan === undefined ? this.clanView.clan : clan,
      members: members ?? this.clanView.members,
      storage: storage ?? this.clanView.storage,
      invite: op === 'accept' ? null : this.clanView.invite,
      status,
    });
    if (!ok) {
      this.hooks.toast(status, { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last clan action: ${op}`, { kind: 'good' });
      return;
    }
    if (op === 'deposit' || op === 'withdraw') {
      const moved = ((p.moved as [string, number][] | undefined) ?? [])
        .map(([id, n]) => `${id} ×${n}`).join(', ');
      this.hooks.toast(`${op === 'deposit' ? 'Stored' : 'Took'} ${moved || 'nothing'} · box ${countsText(p.storage)}`, { kind: 'good' });
      return;
    }
    const names = (members ?? []).map((m) => m.name).join(', ');
    if (clan) this.hooks.toast(`Clan ${clan}${names ? `: ${names}` : ''}`, { kind: 'good' });
    else this.hooks.toast('Left clan');
  }

  /** Private trade-post receipt: listings, held scrap and the bag. */
  private shopReceipt(p: Record<string, unknown>): void {
    const ok = !!p.ok;
    const op = String(p.op);
    const postId = Number(p.postId);
    const listings = p.listings as ShopView['listings'] | undefined;
    const pendingScrap = Number(p.pendingScrap);
    const movedText = ((p.moved as [string, number][] | undefined) ?? [])
      .map(([id, n]) => `${id} ×${n}`).join(', ');
    let status: string;
    if (!ok) status = String(p.reason ?? 'Trade failed');
    else if (p.recovered) status = `Last trade: ${op}`;
    else if (op === 'place') status = `Trade post #${postId} raised`;
    else if (op === 'browse') status = listings?.length ? `${listings.length} listing${listings.length === 1 ? '' : 's'}` : 'No listings yet';
    else if (op === 'buy') status = `Bought ${movedText} for ${String(p.price)} scrap`;
    else if (op === 'list') status = `Listed ${movedText} for ${String(p.price)} scrap`;
    else if (op === 'cancel') status = `Returned ${movedText}`;
    else if (op === 'collect') status = `Collected ${movedText || 'nothing'}`;
    else status = op;
    this.shopView = {
      postId: Number.isSafeInteger(postId) ? postId : this.shopView.postId,
      listings: listings ?? this.shopView.listings,
      pendingScrap: Number.isFinite(pendingScrap) ? pendingScrap : this.shopView.pendingScrap,
      status,
    };
    this.hooks.onShop?.();
    if (!ok) {
      this.hooks.toast(String(p.reason ?? 'Trade failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last trade: ${String(p.op)}`, { kind: 'good' });
      return;
    }
    if (op === 'place') this.hooks.toast(`Trade post #${String(p.postId)} raised`, { kind: 'good' });
    else if (op === 'browse') {
      this.hooks.toast(listings?.length
        ? `Trade post: ${listings.map((l) => `${l.count} ${l.item} for ${l.price} scrap`).join('; ')}`
        : 'Trade post: no listings');
    } else if (op === 'collect') this.hooks.toast(`Collected ${movedText || 'nothing'}`, { kind: 'good' });
    else this.hooks.toast(`${op === 'list' ? 'Listed' : op === 'cancel' ? 'Returned' : 'Bought'} ${movedText || 'nothing'}`
      + (p.price ? ` for ${String(p.price)} scrap` : ''), { kind: 'good' });
  }

  /** Private door receipt: lock/open state only, never the code. */
  private doorReceipt(p: Record<string, unknown>): void {
    const op = String(p.op);
    const ok = !!p.ok;
    const id = Number(p.placedId);
    const known = Number.isSafeInteger(id);
    const locked = known && typeof p.locked === 'boolean' ? p.locked : this.doorView.locked;
    const open = known && typeof p.open === 'boolean' ? p.open : this.doorView.open;
    const state = open ? 'open' : locked ? 'locked' : 'closed';
    this.doorView = {
      placedId: known ? id : this.doorView.placedId,
      locked, open,
      status: ok ? `${op} · ${state}` : String(p.reason ?? 'Door action failed'),
    };
    this.hooks.onDoor?.();
    if (!ok) {
      this.hooks.toast(String(p.reason ?? 'Door action failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last door action: ${op}`, { kind: 'good' });
      return;
    }
    this.hooks.toast(`Door ${String(p.placedId)}: ${state}`, { kind: 'good' });
  }

  /** Toast for a granted seat, named for the kind of hull. */
  private boardHint(): string {
    const kind = (this.net.boardedHull() ?? this.net.nearestRaft())?.kind ?? 'raft';
    if (kind === 'raft') return 'Boarded raft: W/S paddle, A/D steer, E to exit';
    if (this.net.passengerSeat) return `Passenger seat: the ${kind === 'minicopter' ? 'pilot flies' : 'helm drives'}. Hold fire to shoot your weapon, E to exit`;
    if (kind === 'minicopter') return this.net.passengerSeat ? 'Passenger seat: the pilot flies. E to exit'
      : 'Minicopter: Space/Ctrl climb and sink, W/S pitch, A/D roll, look to yaw, G loads wood on the ground, E to exit';
    if (kind === 'motorboat') return 'Aboard the motorboat: W/S drive, A/D steer, G loads wood, E to exit';
    return `Riding the ${kind === 'buggy' ? 'dune buggy' : 'motorcycle'}: W throttle, S brake, A/D steer, E to exit`;
  }

  /** Private craft/inventory receipt: the bag is already committed. */
  private bagReceipt(p: Record<string, unknown>): void {
    // Box receipts carry the box's authoritative contents for the panel.
    const box = p.box as { id: number; items: Record<string, number>; label?: string } | null | undefined;
    if (box && typeof box.id === 'number') {
      const label = typeof box.label === 'string' ? box.label : '';
      this.boxView = { id: box.id, items: { ...box.items }, label };
      this.boxSeen.set(box.id, { items: { ...box.items }, label, at: performance.now() });
    }
    const peek = this.peeks.settle(Number(p.actionId));
    this.hooks.onBagReceipt?.(p);
    if (peek) return;
    if (!p.ok) {
      this.hooks.toast(String(p.reason ?? 'Inventory action failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last inventory action: ${String(p.action)}`, { kind: 'good' });
      return;
    }
    if (p.action === 'craft') {
      const made = Object.entries((p.produced ?? {}) as Record<string, number>)
        .map(([id, n]) => `${n} ${id}`).join(', ');
      this.hooks.toast(`Crafted ${made || 'nothing'}`, { kind: 'good' });
    } else if (p.action === 'vehicle') {
      if (p.op === 'deploy' && p.ok && typeof p.hullId === 'number' && p.hullId > 0) this.rememberHull(p.hullId);
      this.hooks.toast(String(p.message ?? 'Done'), { kind: 'good' });
    } else if (p.op === 'equip') {
      this.hooks.toast(p.equippedArmour ? 'Armour equipped' : 'Armour removed', { kind: 'good' });
    } else if (p.op === 'boxLabel') {
      const label = (p.box as { label?: string } | null)?.label;
      this.hooks.toast(label ? `Box renamed: ${label}` : 'Box name cleared', { kind: 'good' });
    } else if (p.op === 'drop' && Array.isArray(p.dropped)) {
      this.hooks.toast(`Dropped ${p.dropped[1]} ${p.dropped[0]}`);
    } else if (p.action === 'repair') {
      this.hooks.toast(`Repaired: ${Math.round(Number(p.hp))}/${Math.round(Number(p.maxHp))}`, { kind: 'good' });
    } else if (p.action === 'campfire') {
      this.hooks.toast(p.op === 'relight' ? 'Campfire relit' : `Cooked ${String(p.recipeId)}`, { kind: 'good' });
    } else if (p.action === 'consume') {
      const eff = (p.effect ?? {}) as Record<string, number>;
      const parts = Object.entries(eff).filter(([, n]) => n > 0).map(([k, n]) => `+${Math.round(n)} ${k}`);
      const what = p.item === 'water' ? 'Drank water' : `Used ${String(p.item)}`;
      this.hooks.toast(parts.length ? `${what} (${parts.join(', ')})` : what, { kind: 'good' });
    }
  }

  private colorMat(id: number): THREE.MeshStandardMaterial {
    let m = this.bodyMats.get(id);
    if (!m) {
      const hue = ((id * 137.508) % 360) / 360;
      m = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setHSL(hue, 0.6, 0.55),
        roughness: 0.8,
      });
      this.bodyMats.set(id, m);
    }
    return m;
  }

  private placedMaterial(type: string, material: StructureMaterial = 'wood'): THREE.MeshStandardMaterial {
    const key = `${type}:${material}`;
    let m = this.placedMats.get(key);
    if (!m) {
      const wood = type === 'foundation' || type === 'wall' || type === 'roof' || type === 'door';
      // Mirror the solo palette: stone reads as rock, metal as a steel shell.
      if (material === 'stone') m = new THREE.MeshStandardMaterial({ color: 0x8a8a86, roughness: 0.95 });
      else if (material === 'metal') m = new THREE.MeshStandardMaterial({ color: 0x8d99a6, roughness: 0.35, metalness: 0.65 });
      else m = new THREE.MeshStandardMaterial({ color: wood ? 0x8a6a42 : 0x777777, roughness: 0.9 });
      this.placedMats.set(key, m);
    }
    return m;
  }

  private makeLabel(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.roundRect(8, 8, 240, 48, 10);
    ctx.fill();
    ctx.fillStyle = '#e8f0ff';
    ctx.fillText(text.slice(0, 18), 128, 33);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
    sprite.position.y = 2.15;
    sprite.scale.set(2.4, 0.6, 1);
    return sprite;
  }
}
