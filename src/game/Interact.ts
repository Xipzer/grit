import { World, WorldObject, ObjType, Placed } from '../world/World';
import { boxPreview, type BoxPreview } from './storageBox';
import { Player } from './Player';
import { Input } from './Input';
import { Inventory } from './Inventory';
import { Survival } from './Survival';
import { ITEMS, item, ToastOpts } from './items';
import { recipeById } from './recipes';
import { Weapon } from './Weapon';
import { bookForItem } from './blueprints';
import { Farm } from './farm';
import {
  repairCost, repairAmount, FUEL_PER_WOOD,
  GENERATOR_FUEL_MAX, RECYCLER_FUEL_MAX,
} from './upkeep';
import { Power, isPowerNode, WIRE_REACH } from './power';
import type { Vehicles } from './Vehicle';
import type { Handcarts } from './Handcarts';
import { WATER_LEVEL, monumentSiteAt, monumentTier } from '../world/terrain';
import {
  Anchor, BuildKind, BUILD_PIECE_LIST, BUILD_RANGE, FOUNDATION_H, isBuildKind, resolveAnchor, validateAnchor,
} from '../world/building';
import {
  DamageKind, StructureMaterial, STRUCTURE_MATERIALS,
  materialCost, materialOf, normalizeMaterial,
} from '../world/structureMaterials';
import * as THREE from 'three';
import { radTown } from '../world/radTown';
import { LOOT_ONLY, containerRolls, planContainerLoot, rollMonumentLoot } from './containers';
import { SPECIES_BY_ID } from './creatures';
import { COOK_BY_ID } from './cooking';
import { hullHint } from './vehicles';
import { HORSE_TAME_FEEDS } from './horses';

export { LOOT, RARE, monumentLootTable } from './containers';

const REACH = 6;
/** Items that treat the player instead of the crosshair target. */
const MEDICAL = new Set(['bandage', 'medical_kit']);
const rand = (a: number, b: number, random = Math.random): number => a + Math.floor(random() * (b - a + 1));

export const OBJ_NAMES: Record<ObjType, string> = {
  tree_oak: 'Oak Tree', tree_pine: 'Pine Tree', stump: 'Stump',
  stone: 'Stone Node', metal: 'Metal Node', sulfur: 'Sulfur Node', boulder: 'Boulder',
  hemp: 'Hemp', bush: 'Berry Bush',
  barrel: 'Barrel', crate: 'Crate', milcrate: 'Military Crate', ammo: 'Ammo Box',
  airdrop: 'Airdrop', raft: 'Raft', skiff: 'Steam Skiff', motorboat: 'Motorboat', buggy: 'Dune Buggy', motorcycle: 'Motorcycle', minicopter: 'Minicopter',
};

/** Drops per hp point of damage: [item, min, max]. Loot types roll tables. */
const DROPS: Partial<Record<ObjType, [string, number, number][]>> = {
  tree_oak: [['wood', 3, 6]],
  tree_pine: [['wood', 3, 6]],
  stump: [['wood', 2, 4]],
  stone: [['stone', 2, 4]],
  boulder: [['stone', 4, 7]],
  metal: [['metal_ore', 1, 2]],
  sulfur: [['sulfur_ore', 1, 2]],
  hemp: [['cloth', 1, 2], ['hemp_seed', 1, 1]],
  bush: [['food', 1, 1], ['wheat_seed', 1, 1]],
};

/** Placed stations that open the craft menu with E. */
const CRAFT_STATIONS: ReadonlySet<string> = new Set(['workbench1', 'workbench2', 'workbench3', 'furnace']);

/** Drops when a destructible placed structure is destroyed. */
const PLACED_DROPS: Record<string, [string, number][]> = {
  foundation: [['wood', 30]],
  wall: [['wood', 30]],
  roof: [['wood', 30]],
  door: [['wood', 100]],
  workbench1: [['wood', 200]],
  workbench2: [['wood', 300], ['metal_fragment', 100]],
  workbench3: [['wood', 400], ['metal_fragment', 200]],
  furnace: [['stone', 80]],
  generator: [['metal_fragment', 50]],
  recycler: [['metal_fragment', 40]],
};

export interface TargetInfo {
  name: string;
  hp: number;
  maxHp: number;
  /** What is under the crosshair, for HUD state styling. */
  kind: 'creature' | 'object' | 'station' | 'vehicle';
  /** Action hint shown next to the name ("Press E to open"). */
  hint?: string;
  /** Storage box contents summary, drawn as a second line. `stale`: the
   *  last server answer, not live. */
  preview?: BoxPreview & { stale?: boolean };
}

/** Mount actions Interact needs: Game owns the riding state. */
export interface MountsApi {
  /** Id of the horse being ridden, or null. */
  mounted(): string | null;
  isTamed(id: string): boolean;
  /** Feed wheat to a wild horse: feed count and whether it tamed. */
  feed(id: string): { fed: number; tamed: boolean } | null;
  /** Mount a tamed horse, or dismount the current one. */
  toggle(id: string): boolean;
}

/** Mount actions Interact needs: Game owns the riding state. */
export interface MountsApi {
  /** Id of the mount being ridden, or null. */
  mounted(): string | null;
  isTamed(id: string): boolean;
  /** The feed item for a tameable species, or null when it is not one. */
  tameable(species: string): { feed: string } | null;
  /** Species, breed, saddle and upkeep state of a tamed mount. */
  state(id: string): { species: string; breed: string; saddle: boolean; fed: number; stamina: number } | null;
  /** Feed a wild animal: feed count and whether it tamed. */
  feedWild(id: string): { fed: number; tamed: boolean } | null;
  /** Feed a tamed mount: upkeep fed and health restored. */
  feedTamed(id: string): { fed: number; healed: number } | null;
  /** Mount a tamed animal, or dismount the current one. */
  toggle(id: string): boolean;
}

/**
 * Interaction: hold-left harvesting with progress, drops and loot,
 * right-click placement (buildings, campfire relight), eat/drink.
 */
export class Interact {
  /** Ghost preview for the selected placeable item (real structure shape). */
  readonly ghost: THREE.Group;
  /** Build preview state for the HUD tag (wired by Game). */
  onBuildPreview: ((name: string | null, valid: boolean, reason?: string) => void) | null = null;

  /** Harvest hit: impact burst at the hit point (wired by Game). */
  onHit: ((o: WorldObject, x: number, y: number, z: number) => void) | null = null;
  /** DROPS-table pickup: HUD pickup label instead of a toast. */
  onPickup: ((id: string, n: number) => void) | null = null;
  /** Placement / campfire relight: dust or spark burst. */
  onPlace: ((x: number, y: number, z: number, kind: 'dust' | 'spark' | 'splash') => void) | null = null;
  /** A new structure or item was placed in the world (not a refuel, relight
   *  or repair): drives the first-steps objective. */
  onBuilt: ((type: string) => void) | null = null;
  /** The player ate or drank something that counted. */
  onConsume: ((what: 'eat' | 'drink') => void) | null = null;
  /** E on a loot container: dust burst at the hit point. */
  onOpen: ((x: number, y: number, z: number) => void) | null = null;
  /** E on a placed workbench/furnace: Game opens the craft menu. */
  onCraftStation: ((type: string) => void) | null = null;
  /** E on a campfire: Game opens the campfire cooking panel. */
  onCookFire: ((id: string) => void) | null = null;
  /** E on a storage box (solo): the game opens it beside the bag. */
  onStorage: ((p: Placed) => void) | null = null;
  /** A door was swung open (true) or shut. */
  onDoor: ((open: boolean) => void) | null = null;
  /** A melee swing landed on a creature: Game routes it to the creature manager. */
  onCreatureHit: ((id: string, dmg: number, x: number, y: number, z: number) => void) | null = null;
  /** A hit landed on a placed structure: Game plays the material impact. */
  onPlacedHit: ((material: StructureMaterial, kind: DamageKind, x: number, y: number, z: number) => void) | null = null;
  /** A blueprint book was looted (skip-ahead): Game grants the unlock. */
  onBlueprintLoot: ((bookId: string) => void) | null = null;
  /** Dedicated session: the server owns the container roll. Returning true
   *  means the request was sent and the local world must not be mutated. */
  onRemoteContainer: ((o: WorldObject, openedWithE: boolean) => boolean) | null = null;
  /** Power grid (roadmap 1.3), set by Game after construction. */
  power: Power | null = null;

  /** The player's weapon (assigned by Game after construction). */
  weapon: Weapon | null = null;
  /** Livestock & farming (assigned by Game after construction). */
  farm: Farm | null = null;
  /** Vehicles (Naval Update), assigned by Game after construction. */
  vehicles: Vehicles | null = null;
  /** Horse taming and riding, assigned by Game after construction. */
  mounts: MountsApi | null = null;
  carts: Handcarts | null = null;

  /** Build mode (V): place anchor pieces straight from materials, with no
   *  building item held. The survivor hotbar stays as it is. */
  buildMode = false;
  /** Anchor piece selected while build mode is on. */
  buildKind: BuildKind = 'foundation';
  /** Material the selected piece is placed in. */
  buildMaterial: StructureMaterial = 'wood';
  /** Anchor pieces offered by build mode, in bar order. */
  static readonly BUILD_PIECES: readonly BuildKind[] = BUILD_PIECE_LIST;

  /** Active fishing cast: water point, seconds to the bite, then the
   *  remaining bite window. Solo only (multiplayer never calls interact()). */
  fishing: { x: number; y: number; z: number; biteIn: number; biteLeft: number } | null = null;

  private progress = 0;
  private targetId: string | null = null;
  private prevSwing = 0;
  private eye = new THREE.Vector3();
  private dir = { x: 0, y: 0, z: 0 };
  private hit: ReturnType<World['raycast']> = null;
  /** Shared translucent material for the ghost preview. */
  private ghostMat: THREE.MeshBasicMaterial;
  /** What the current ghost child was built for (type:edge or box:type). */
  private ghostKey = '';
  private ghostTarget = new THREE.Vector3();

  constructor(
    private world: World,
    private player: Player,
    private input: Input,
    private inventory: Inventory,
    private survival: Survival,
    private toast: (text: string, opts?: ToastOpts) => void,
  ) {
    this.ghostMat = new THREE.MeshBasicMaterial({
      color: 0x40ff60, transparent: true, opacity: 0.35, depthWrite: false,
    });
    this.ghost = new THREE.Group();
    this.ghost.visible = false;
  }

  /** The object currently under the crosshair (for the HUD). */
  get target(): TargetInfo | null {
    const h = this.hit;
    // E also boards alongside the hull with no ray hit. A loot container,
    // station or farm under the reticle consumes E before that action.
    if (this.vehicles && !this.vehicles.boarded && this.input.locked && !this.survival.dead) {
      const p = h?.placed?.type;
      const otherAction = (h?.obj && h.obj.hp > 0 && LOOT_ONLY.has(h.obj.type)) ||
        (p && (CRAFT_STATIONS.has(p) || p === 'storage_box' || p === 'crop_plot' || p === 'cow_pen' || p === 'sheep_pen'));
      // A selected medical item consumes E before any boarding attempt.
      if (!otherAction && !MEDICAL.has(this.inventory.selectedId() ?? '')) {
        const { x, y, z } = this.player.pos;
        const hull = this.vehicles.nearestHull(x, z, y);
        if (hull) {
          const { hp, max } = this.vehicles.hullHp(hull);
          return { name: hull.name, hp, maxHp: max, kind: 'vehicle',
            hint: hullHint(hp, max, { free: !hull.state.occupants.length, kit: this.inventory.selectedId() === 'repair_kit' }) };
        }
      }
    }
    if (!h) return null;
    if (h.kind === 'creature' && h.creature) {
      const c = h.creature;
      if (c.hp <= 0) return null;
      const tame = this.mounts?.tameable(c.species);
      const st = tame ? this.mounts?.state(c.id) : undefined;
      const holding = tame ? this.inventory.selectedId() === tame.feed : false;
      const feedName = tame ? item(tame.feed).name : '';
      const hint = !tame ? undefined
        : st ? (st.fed <= 0 ? `Too weak · feed ${feedName}`
          : holding ? 'Press E to feed'
          : st.saddle || st.species !== 'horse' ? 'Press E to ride' : 'Needs a saddle · E to ride')
        : holding ? 'Press E to feed (taming)' : `Feed ${feedName} to tame`;
      return { name: c.name, hp: Math.ceil(c.hp), maxHp: c.maxHp, kind: 'creature', hint };
    }
    if (h.kind === 'object' && h.obj) {
      const o = h.obj;
      if (o.hp <= 0) return null;
      // A ray hit alone does not make a distant hull boardable.
      if (o.type === 'raft' || o.type === 'skiff' || o.type === 'motorboat' || o.type === 'buggy' || o.type === 'motorcycle' || o.type === 'minicopter') {
        return null;
      }
      const woodSource = o.type === 'tree_oak' || o.type === 'tree_pine' || o.type === 'stump';
      const hint = this.world.containerRemainders[o.id] ? 'Loot remains · E to collect'
        : LOOT_ONLY.has(o.type) ? 'Press E to open'
        : woodSource && this.harvestMult(o) > 0 ? 'Hold LMB: gather wood' : undefined;
      const name = o.id === this.world.diveSite?.id ? 'Sunken survey cache' : OBJ_NAMES[o.type];
      return { name, hp: o.hp, maxHp: o.maxHp, hint, kind: 'object' };
    }
    if (h.kind === 'placed' && h.placed && CRAFT_STATIONS.has(h.placed.type)) {
      return {
        name: item(h.placed.type).name,
        hp: 0, maxHp: 0, kind: 'station',
        hint: h.placed.type === 'furnace' ? 'Press E to smelt' : 'Press E to craft',
      };
    }
    if (h.kind === 'placed' && h.placed?.type === 'storage_box') {
      const p = h.placed;
      return {
        name: p.extra?.label || item('storage_box').name, hp: 0, maxHp: 0, kind: 'station', hint: 'E · Open',
        preview: boxPreview(p.extra?.box ?? {}),
      };
    }
    if (h.kind === 'placed' && h.placed?.type === 'campfire') {
      const lit = (h.placed.extra?.lit ?? 0) > 0;
      return {
        name: item('campfire').name,
        hp: 0, maxHp: 0, kind: 'station',
        hint: lit ? 'Press E to cook' : 'Press E to cook · right-click to relight',
      };
    }
    if (h.kind === 'placed' && h.placed) {
      const p = h.placed;
      if (p.type === 'crop_plot') {
        const grow = p.extra?.grow ?? 0;
        return {
          name: item(p.type).name, hp: 0, maxHp: 0, kind: 'station',
          hint: !p.extra?.seed ? 'Press E to plant' : grow >= 1 ? 'Press E to harvest' : `Growing ${Math.floor(grow * 100)}%`,
        };
      }
      if (p.type === 'cow_pen' || p.type === 'sheep_pen') {
        const stored = Math.floor(p.extra?.produce ?? 0);
        return {
          name: item(p.type).name, hp: 0, maxHp: 0, kind: 'station',
          hint: stored > 0 ? 'Press E to collect' : `Press E to feed (${Math.ceil(p.extra?.fed ?? 0)}s)`,
        };
      }
      const max = this.world.placedMaxHp(p);
      if (max > 0) {
        const hp = p.extra?.hp ?? max;
        const material = materialOf(p.extra);
        const materialName = STRUCTURE_MATERIALS[material].name;
        // "Wood Wall" is the item name; stone and metal pieces read as
        // "Stone Wall", "Metal Door" instead of always saying Wood.
        const piece = item(p.type).name.replace(/^Wood /, '');
        const name = `${materialName} ${piece}`;
        const parts: string[] = [];
        if (p.type === 'door') parts.push(p.extra?.open ? 'E · Close' : 'E · Open');
        if (hp < max) parts.push(`Right-click to repair (${material})`);
        if (p.type === 'generator' || p.type === 'recycler') {
          parts.push(`Fuel ${Math.ceil(p.extra?.fuel ?? 0)}s`);
        }
        // Power grid state (roadmap 1.3): charge for batteries, else the
        // share of its draw the grid is supplying.
        const grid = this.power?.stateOf(p);
        if (grid) {
          if (p.type === 'battery') {
            parts.push(`Charge ${Math.floor(p.extra?.charge ?? 0)}/${grid.capacity}`);
          } else if (grid.fraction >= 0.999) {
            parts.push('Powered');
          } else if (grid.fraction > 0) {
            parts.push(`Brownout ${Math.round(grid.fraction * 100)}%`);
          } else {
            parts.push('Unpowered');
          }
        }
        if (parts.length) return { name, hp: Math.ceil(hp), maxHp: max, kind: 'object', hint: parts.join(' · ') };
      }
    }
    return null;
  }

  /** Harvest progress 0..1 while chopping the current target. */
  get harvestProgress(): number {
    return this.progress;
  }

  /** True while actively harvesting (drives the arm swing). The held item
   *  must actually harvest the target type — a bow on a tree is a draw,
   *  not a chop. */
  get harvesting(): boolean {
    return (
      this.input.locked &&
      this.input.harvestHeld &&
      this.hit?.kind === 'object' &&
      !!this.hit.obj &&
      this.harvestMult(this.hit.obj) > 0
    );
  }

  /** Speed multiplier of the selected item on the given object type. */
  private harvestMult(o: WorldObject): number {
    if (o.id === this.world.diveSite?.id) return 0;
    const heldId = this.inventory.selectedId();
    const def = heldId ? ITEMS[heldId] : null;
    return def?.harvest?.[o.type] ?? 0;
  }

  update(dt: number): void {
    if (this.carts?.pushing) {
      this.hit = this.targetId = null;
      this.progress = this.prevSwing = 0;
      this.ghost.visible = false;
      this.onBuildPreview?.(null, true);
      return;
    }
    this.player.eyePosition(this.eye);
    this.input.viewDirection(this.dir);
    this.hit = this.world.raycast(
      this.eye.x, this.eye.y, this.eye.z,
      this.dir.x, this.dir.y, this.dir.z,
      REACH,
    );

    this.tickMelee();
    this.tickHarvest(dt);
    this.tickFishing(dt);
    this.updateGhost(dt);
  }

  /**
   * Melee weapons and tools swing at creatures: the hit registers on the
   * weapon's contact beat (swingT crossing `contactTime`, the same fraction
   * the viewmodel arc strikes at) if the crosshair is on a creature within
   * reach. Guns/bows go through the projectile system instead.
   */
  private tickMelee(): void {
    const w = this.weapon;
    if (w && w.kind === 'melee') {
      const s = w.swingT;
      const contact = w.contactTime;
      // swingT climbs monotonically within a swing (0.0001 -> 1, wraps to 0).
      // A drop means a new swing or a mid-swing weapon swap (Weapon.set
      // resets swingT). Reset prevSwing there: a stale value above the new
      // weapon's contactTime would suppress the contact crossing, so the hit
      // fires late or not at all (review blocker 10).
      if (this.prevSwing > s) this.prevSwing = 0;
      if (this.prevSwing < contact && s >= contact) {
        const h = this.hit;
        if (h?.kind === 'creature' && h.creature) {
          const c = h.creature;
          const dx = c.x - this.player.pos.x;
          const dy = c.y - (this.player.pos.y + 1);
          const dz = c.z - this.player.pos.z;
          if (Math.hypot(dx, dy, dz) <= w.reach + 0.3) {
            this.onCreatureHit?.(c.id, w.damage, h.x, h.y, h.z);
          }
        } else if (h?.kind === 'placed' && h.placed) {
          // Melee also chews structures; the material decides how much.
          const p = h.placed;
          const dx = p.x + 0.5 - this.player.pos.x;
          const dz = p.z + 0.5 - this.player.pos.z;
          if (Math.hypot(dx, dz) <= w.reach + 0.5) {
            this.damagePlaced(p, w.damage, h.x, h.y, h.z, 'melee');
          }
        }
      }
      this.prevSwing = s;
    } else {
      this.prevSwing = 0;
    }
  }

  private tickHarvest(dt: number): void {
    const h = this.hit;
    if (!this.input.locked || !this.input.harvestHeld || !h || h.kind !== 'object' || !h.obj) {
      this.progress = 0;
      this.targetId = null;
      return;
    }
    const o = h.obj;
    if (o.hp <= 0) {
      this.progress = 0;
      this.targetId = null;
      return;
    }
    const mult = this.harvestMult(o);
    if (mult <= 0) {
      this.progress = 0;
      this.targetId = null;
      return;
    }

    if (o.id !== this.targetId) {
      this.targetId = o.id;
      this.progress = 0;
    }
    this.progress += dt * mult;
    if (this.progress < 1) return;
    this.progress = 0;

    if (this.onHit) this.onHit(o, h.x, h.y, h.z);
    if (LOOT_ONLY.has(o.type)) {
      this.openContainer(o, false);
      this.targetId = null;
      return;
    }
    o.hp -= 1;
    this.dropFor(o);
    if (o.hp <= 0) {
      this.world.deplete(o);
      this.world.objHp[o.id] = 0;
      this.targetId = null;
    }
  }

  /**
   * Damage an object from a projectile (or future creature combat).
   * Depletes on the killing blow and rolls drops once per hp point dealt —
   * the same loot pacing as melee harvesting.
   */
  damageObject(o: WorldObject, dmg: number, x: number, y: number, z: number): void {
    if (o.id === this.world.diveSite?.id) return; // salvage by diving, not by shooting from deck
    if (o.hp <= 0) return;
    if (LOOT_ONLY.has(o.type) && dmg > 0) {
      this.onHit?.(o, x, y, z);
      this.openContainer(o, false);
      return;
    }
    const before = o.hp;
    o.hp -= dmg;
    if (this.onHit) this.onHit(o, x, y, z);
    if (o.hp <= 0) {
      o.hp = 0;
      // A hull at zero is a wreck, not gone: Vehicles turns it into one
      // (it stays in the world and the save until repaired).
      if (this.world.vehicles.has(o.id)) return;
      this.world.deplete(o);
      this.world.objHp[o.id] = 0;
    }
    for (let i = 0; i < Math.min(dmg, before); i++) this.dropFor(o);
  }

  /**
   * Damage a placed structure from a projectile or a melee swing. On the
   * killing blow the structure is removed and its refund drops are granted
   * in the structure's material.
   */
  damagePlaced(p: Placed, dmg: number, x: number, y: number, z: number, kind: DamageKind = 'bullet'): void {
    const material = materialOf(p.extra);
    if (this.world.damagePlaced(p, dmg, kind)) {
      this.onPlacedHit?.(material, kind, x, y, z);
      const resource = STRUCTURE_MATERIALS[material].resource;
      for (const [it, n] of PLACED_DROPS[p.type] ?? []) {
        const drop = material === 'wood' ? it : resource;
        const left = this.inventory.add(drop, n);
        if (n - left > 0) this.toast(`+${n - left} ${item(drop).name}`, { item: drop });
      }
      this.toast(`${item(p.type).name} destroyed`, { kind: 'item' });
    }
  }

  /** Roll the object's drop table once (public for projectile kills). */
  harvestRandom = Math.random;

  dropFor(o: WorldObject): void {
    const drops = DROPS[o.type];
    if (drops) {
      for (const [it, a, b] of drops) {
        const n = rand(a, b, this.harvestRandom);
        const left = this.inventory.add(it, n);
        const got = n - left;
        if (got <= 0) continue;
        // Routine drops use the crosshair pickup label; toasts stay for
        // rarer loot-container events.
        if (this.onPickup) this.onPickup(it, got);
        else this.toast(`+${got} ${item(it).name}`);
      }
      return;
    }
    // Loot containers: one roll, then gone.
    const loot = this.containerLoot(o);
    for (const [it, n] of loot) {
      if (bookForItem(it)) continue; // books are added by the blueprint hook
      const left = this.inventory.add(it, n);
      if (n - left > 0) this.toast(`+${n - left} ${item(it).name}`, { item: it });
    }
    this.fireBlueprintLoot(loot);
  }

  /** Looted blueprint books grant the permanent unlock (skip-ahead). */
  private fireBlueprintLoot(loot: [string, number][]): void {
    for (const [it] of loot) {
      if (bookForItem(it)) this.onBlueprintLoot?.(it);
    }
  }

  // ------------------------------------------------------------ placement

  /** Turn build mode on or off. Leaving it clears the ghost at once. */
  setBuildMode(on: boolean): void {
    this.buildMode = on;
    if (!on) {
      this.ghost.visible = false;
      this.ghostKey = '';
      this.onBuildPreview?.(null, true);
    }
  }

  /** Select the anchor piece build mode will place. */
  setBuildKind(kind: BuildKind): void {
    this.buildKind = kind;
  }

  /** Select the material build mode will place in. */
  setBuildMaterial(material: StructureMaterial): void {
    this.buildMaterial = normalizeMaterial(material);
  }

  /** Step through the build bar (mouse wheel while build mode is on). */
  cycleBuildKind(delta: number): BuildKind {
    const list = Interact.BUILD_PIECES;
    const i = list.indexOf(this.buildKind);
    this.buildKind = list[(((i + delta) % list.length) + list.length) % list.length];
    return this.buildKind;
  }

  /** Display name of a build piece in the selected material. */
  buildLabel(kind: BuildKind = this.buildKind): string {
    const piece = (ITEMS[kind]?.name ?? kind).replace(/^Wood /, '');
    return this.buildMaterial === 'wood'
      ? `Wood ${piece}`
      : `${STRUCTURE_MATERIALS[this.buildMaterial].name} ${piece}`;
  }

  /** Materials a build-mode piece costs in the selected material. */
  buildCost(kind: BuildKind): Record<string, number> {
    return materialCost(recipeById(kind)?.cost ?? {}, this.buildMaterial);
  }

  /** Can the piece be placed right now: a carried crafted wood piece or its
   *  materials. Mirrors the server's place rule. */
  canBuild(kind: BuildKind): boolean {
    if (this.buildMaterial === 'wood' && this.inventory.count(kind) > 0) return true;
    const cost = this.buildCost(kind);
    return Object.entries(cost).every(([id, n]) => this.inventory.has(id, n));
  }

  /** What is missing for a piece, as a short HUD reason. */
  private buildShortfall(kind: BuildKind): string {
    const cost = this.buildCost(kind);
    const need = Object.entries(cost)
      .filter(([id, n]) => !this.inventory.has(id, n))
      .map(([id, n]) => `${n} ${item(id).name}`);
    return need.length ? `NEED ${need.join(' + ')}` : '';
  }

  /** Right-click: relight a campfire or place the selected building. */
  place(): void {
    if (this.buildMode) {
      this.placeBuildPiece();
      return;
    }
    if (this.inventory.selectedId() === 'handcart_kit' && this.carts) {
      if (this.carts.deploy(this.player,this.input.yaw)) {
        this.inventory.remove('handcart_kit',1); this.toast('Handcart parked. Select supplies and press G to load.');
      } else this.toast('Find clear, dry ground for the cart');
      return;
    }
    if (this.inventory.selectedId() === 'buggy_kit' && this.vehicles) {
      if (this.vehicles.launchBuggy(this.player.pos, this.input.yaw)) {
        this.inventory.remove('buggy_kit', 1);
        this.toast('Dune buggy parked. Press E to drive.');
      } else this.toast('Find clear, level, dry ground for the buggy');
      return;
    }
    if (this.inventory.selectedId() === 'minicopter_kit' && this.vehicles) {
      if (this.vehicles.launchMinicopter(this.player.pos, this.input.yaw)) {
        this.inventory.remove('minicopter_kit', 1);
        this.toast('Minicopter set down. Board with E; G loads wood on the ground.');
      } else {
        const site = this.vehicles.minicopterSite(this.player.pos, this.input.yaw);
        this.toast(typeof site === 'string' ? site : 'Find a flat, clear, dry pad for the minicopter');
      }
      return;
    }
    if (this.inventory.selectedId() === 'motorcycle_kit' && this.vehicles) {
      if (this.vehicles.launchMotorcycle(this.player.pos, this.input.yaw)) {
        this.inventory.remove('motorcycle_kit', 1);
        this.toast('Motorcycle parked. Press E to ride.');
      } else this.toast('Find clear, dry ground for the motorcycle');
      return;
    }
    if (this.inventory.selectedId() === 'skiff_kit' && this.vehicles) {
      if (this.vehicles.launchSkiff(this.player.pos, this.input.yaw)) {
        this.inventory.remove('skiff_kit', 1);
        this.toast('Skiff launched. Board and press G to fuel with wood.');
      } else this.toast('Face clear water from shore or the surface to launch');
      return;
    }
    if (this.inventory.selectedId() === 'motorboat_kit' && this.vehicles) {
      if (this.vehicles.launchMotorboat(this.player.pos, this.input.yaw)) {
        this.inventory.remove('motorboat_kit', 1);
        this.toast('Motorboat launched. Board and press G to fuel with wood.');
      } else this.toast('Face clear water from shore or the surface to launch');
      return;
    }
    const h = this.hit;
    if (!h) {
      // Right-click also aims down sights: only a placeable item expects
      // something to happen where the crosshair sees nothing.
      if (ITEMS[this.inventory.selectedId() ?? '']?.placeable) {
        this.toast('Aim at the ground or a structure', { kind: 'warn' });
      }
      return;
    }

    // Relight a campfire (5 wood).
    if (h.kind === 'placed' && h.placed?.type === 'campfire') {
      if (this.inventory.has('wood', 5)) {
        this.inventory.remove('wood', 5);
        this.world.relightCampfire(h.placed.id);
        if (this.onPlace) this.onPlace(h.x, h.y + 0.5, h.z, 'spark');
        this.toast('Campfire relit');
      } else {
        this.toast('Need 5 Wood to relight', { kind: 'warn' });
      }
      return;
    }

    const sel = this.inventory.selectedId();
    const def = sel ? ITEMS[sel] : null;
    const placeable = def?.placeable;

    // Base upkeep (roadmap 1.2): repair a damaged structure or refuel a
    // powered station. Holding a building item aims THROUGH the structure
    // instead, so you can stack walls/roofs on it.
    const mounting = h.kind === 'placed' && h.placed?.type === 'foundation' && h.ny > 0.5
      && !!placeable && !isBuildKind(placeable);
    if (h.kind === 'placed' && h.placed && !mounting && !(placeable && isBuildKind(placeable))) {
      this.servicePlaced(h.placed);
      return;
    }

    if (!sel || !def?.placeable) return;

    if (isBuildKind(def.placeable)) {
      this.placeBuilding(sel, def.placeable, h);
      return;
    }

    const cell = this.placeCell(h);
    if (!cell) {
      this.toast('Out of range', { kind: 'warn' });
      return;
    }
    const mountLevel = cell.mount?.level ?? 0;
    const id = cell.mount
      ? this.world.mountKey(cell.x, cell.z, mountLevel, def.placeable)
      : this.world.placedKey(cell.x, cell.z);
    const occupied = cell.mount
      ? this.world.mountAt(cell.x, cell.z, mountLevel, def.placeable) !== undefined
      : this.world.placedAt(cell.x, cell.z) !== undefined;
    if (occupied) {
      this.toast('Cell occupied', { kind: 'warn' });
      return;
    }
    const ph = this.world.placedHeight(def.placeable);
    if (this.carts?.blocksBuild(cell.x,cell.y,cell.z,ph)) { this.toast('Handcart in the way', { kind: 'warn' }); return; }
    if (ph >= 0.5 && this.player.overlapsCell(cell.x, cell.y, cell.z, ph)) {
      this.toast('Too close', { kind: 'warn' });
      return;
    }
    if (this.inventory.remove(sel, 1) < 1) return;

    this.world.setPlaced({
      id,
      type: def.placeable,
      x: cell.x,
      y: cell.y,
      z: cell.z,
      extra: def.placeable === 'campfire'
        ? { lit: 1 }
        : def.placeable === 'snare_trap'
          ? { armed: 1 }
        : def.placeable === 'crop_plot'
          ? { grow: 0 }
          : def.placeable === 'cow_pen' || def.placeable === 'sheep_pen'
            ? { animals: 1, fed: 0, produce: 0, breed: 0 }
            : undefined,
    });
    if (this.onPlace) this.onPlace(cell.x + 0.5, cell.y + 0.15, cell.z + 0.5, 'dust');
    this.onBuilt?.(def.placeable);
    this.toast(`${def.name} placed`);
  }

  /** Resolve the anchor a building item would snap to under the crosshair. */
  private anchorFor(kind: BuildKind, h: NonNullable<ReturnType<World['raycast']>>): Anchor | null {
    return resolveAnchor(
      kind,
      h,
      { x: this.player.pos.x, z: this.player.pos.z },
      this.world,
    );
  }

  private inBuildRange(a: Anchor): boolean {
    return Math.hypot(a.x + 0.5 - this.player.pos.x, a.z + 0.5 - this.player.pos.z) <= BUILD_RANGE;
  }

  private placementProblem(kind: BuildKind, a: Anchor): string | undefined {
    if (!this.inBuildRange(a)) return 'Too far';
    const v = validateAnchor(kind, a, this.world);
    if (!v.ok) return v.reason ?? 'Cannot place';
    const h = this.world.placedHeight(kind);
    if (this.carts?.blocksBuild(a.x,a.y,a.z,h)) return 'Handcart in the way';
    if (h >= 0.5 && this.player.overlapsCell(a.x, a.y, a.z, h)) return 'Too close';
    return undefined;
  }

  /** Why the crosshair cannot anchor a piece, as a short HUD reason. */
  private anchorHint(kind: BuildKind, h: ReturnType<World['raycast']>): string {
    if (!h || h.kind === 'object' || h.kind === 'creature') return 'Aim at the ground or a structure';
    if (kind === 'roof' && h.kind === 'terrain') return 'Roof needs a wall or foundation';
    return 'Nothing to build on here';
  }

  /** Place an anchor-model building piece (foundation, wall, roof, door). */
  private placeBuilding(sel: string, kind: BuildKind, h: NonNullable<ReturnType<World['raycast']>>): void {
    const anchor = this.anchorFor(kind, h);
    if (!anchor) {
      this.toast(this.anchorHint(kind, h), { kind: 'warn' });
      return;
    }
    const problem = this.placementProblem(kind, anchor);
    if (problem) {
      this.toast(problem, { kind: 'warn' });
      return;
    }
    const name = ITEMS[sel]?.name ?? kind;
    if (this.inventory.remove(sel, 1) < 1) {
      this.toast(`No ${name} left`, { kind: 'warn' });
      return;
    }

    this.world.setPlaced({
      id: this.world.placedKey(anchor.x, anchor.z, anchor.level, anchor.edge),
      type: kind,
      x: anchor.x,
      y: anchor.y,
      z: anchor.z,
      level: anchor.level,
      edge: anchor.edge,
    });
    if (this.onPlace) this.onPlace(anchor.x + 0.5, anchor.y + 0.2, anchor.z + 0.5, 'dust');
    this.onBuilt?.('structure');
    this.toast(`${name} placed`);
  }

  /**
   * Build mode placement: one anchor piece from the build bar. A carried
   * crafted item is spent first; otherwise the piece's hand recipe is paid
   * on the spot (the same rule the dedicated server applies).
   */
  private placeBuildPiece(): void {
    const h = this.hit;
    const kind = this.buildKind;
    if (!h) {
      this.toast('Aim at the ground or a structure', { kind: 'warn' });
      return;
    }
    const anchor = this.anchorFor(kind, h);
    if (!anchor) {
      this.toast(this.anchorHint(kind, h), { kind: 'warn' });
      return;
    }
    const problem = this.placementProblem(kind, anchor);
    if (problem) {
      this.toast(problem, { kind: 'warn' });
      return;
    }
    if (this.buildMaterial !== 'wood' || this.inventory.remove(kind, 1) < 1) {
      const cost = this.buildCost(kind);
      if (!this.inventory.pay(cost)) {
        this.toast(this.buildShortfall(kind) || 'Not enough materials', { kind: 'warn' });
        return;
      }
    }
    this.world.setPlaced({
      id: this.world.placedKey(anchor.x, anchor.z, anchor.level, anchor.edge),
      type: kind,
      x: anchor.x,
      y: anchor.y,
      z: anchor.z,
      level: anchor.level,
      edge: anchor.edge,
      extra: this.buildMaterial === 'wood' ? undefined : { material: this.buildMaterial },
    });
    if (this.onPlace) this.onPlace(anchor.x + 0.5, anchor.y + 0.2, anchor.z + 0.5, 'dust');
    this.onBuilt?.('structure');
    this.toast(`${this.buildLabel(kind)} placed`);
  }

  /**
   * Right-click service on a placed structure (roadmap 1.2): refuel a
   * generator/recycler with wood, or repair a damaged piece with its
   * material (wood for timber, metal fragments for stations).
   */
  private servicePlaced(p: Placed): void {
    const sel = this.inventory.selectedId();
    const max = this.world.placedMaxHp(p);
    const hp = p.extra?.hp ?? max;
    const fuelMax = p.type === 'generator'
      ? GENERATOR_FUEL_MAX
      : p.type === 'recycler' ? RECYCLER_FUEL_MAX : 0;

    // Power grid (roadmap 1.3): with wire in hand, right-click two power
    // nodes to link them into one grid.
    if (sel === 'wire' && this.power) {
      if (!isPowerNode(p.type)) {
        if (this.power.pending) {
          this.power.pending = null;
          this.toast('Wire cancelled');
        }
        return;
      }
      const pending = this.power.pending;
      if (!pending) {
        this.power.pending = p.id;
        this.toast(`Wire started at ${item(p.type).name} — right-click another node`);
        return;
      }
      if (pending === p.id) {
        this.power.pending = null;
        this.toast('Wire cancelled');
        return;
      }
      const a = this.world.placedList().find((q) => q.id === pending);
      const d = a ? Math.hypot(a.x - p.x, a.z - p.z) : Infinity;
      if (!a || d > WIRE_REACH) {
        this.power.pending = null;
        this.toast(`Out of reach (max ${WIRE_REACH} m)`);
      } else if (this.power.linked(pending, p.id)) {
        this.toast('Already linked'); // keep the pending end for another try
      } else if (this.inventory.remove('wire', 1) !== 1) {
        this.toast('No wire left');
      } else {
        this.power.link(pending, p.id);
        this.power.pending = null;
        if (this.onPlace) this.onPlace(p.x + 0.5, p.y + 0.7, p.z + 0.5, 'spark');
        this.toast(`Wired ${item(a.type).name} → ${item(p.type).name} (${Math.round(d)} m)`);
      }
      return;
    }

    if (fuelMax > 0 && sel === 'wood' && (p.extra?.fuel ?? 0) < fuelMax) {
      if (this.inventory.remove('wood', 1) === 1) {
        const fuel = Math.min(fuelMax, (p.extra?.fuel ?? 0) + FUEL_PER_WOOD);
        p.extra = { ...p.extra, fuel };
        if (this.onPlace) this.onPlace(p.x + 0.5, p.y + 0.5, p.z + 0.5, 'spark');
        this.toast(`${item(p.type).name} fuelled (${Math.ceil(fuel)}s)`);
      }
      return;
    }

    if (max > 0 && hp < max) {
      const material = materialOf(p.extra);
      const cost = repairCost(p.type, max - hp, material);
      if (this.inventory.pay(cost)) {
        p.extra = { ...p.extra, hp: Math.min(max, hp + repairAmount(p.type, max)) };
        if (this.onPlace) this.onPlace(p.x + 0.5, p.y + 0.5, p.z + 0.5, 'dust');
        this.toast(`Repaired ${item(p.type).name}`, { item: p.type });
      } else {
        const need = Object.entries(cost)
          .map(([id, n]) => `${n} ${item(id).name}`)
          .join(' + ');
        this.toast(`Need ${need} to repair`);
      }
    }
  }

  /** Target 1x1 cell for placement, snapped to the terrain or to a
   *  foundation floor when aiming at a foundation top. */
  private placeCell(h: NonNullable<ReturnType<World['raycast']>>): { x: number; y: number; z: number; mount?: Placed } | null {
    let x: number, y: number, z: number;
    let mount: Placed | undefined;
    if (h.kind === 'obstacle') return null;
    if (h.kind === 'terrain') {
      x = Math.floor(h.x);
      y = h.y;
      z = Math.floor(h.z);
    } else if (h.kind === 'placed' && h.placed?.type === 'foundation' && h.ny > 0.5) {
      // Mountables sit flush on the foundation slab and inherit its floor Y,
      // so a campfire on a level-1 foundation is not buried at its base.
      const p = h.placed;
      x = p.x;
      z = p.z;
      y = p.y + FOUNDATION_H;
      mount = p;
    } else {
      x = Math.floor(h.x + h.nx * 0.5);
      z = Math.floor(h.z + h.nz * 0.5);
      y = h.kind === 'placed' ? h.placed!.y : this.world.heightAt(x, z);
    }
    const d = Math.hypot(x + 0.5 - this.player.pos.x, z + 0.5 - this.player.pos.z);
    if (d > 8) return null;
    if (y < WATER_LEVEL - 1 || y > 40) return null;
    return { x, y, z, mount };
  }

  /** Ghost and HUD tag for one anchor piece (foundation, wall, roof, door). */
  private updateAnchorGhost(kind: BuildKind, name: string): void {
    if (!this.hit) return;
    const anchor = this.anchorFor(kind, this.hit);
    if (!anchor) {
      this.ghost.visible = false;
      this.onBuildPreview?.(name, false, this.anchorHint(kind, this.hit));
      return;
    }
    let problem = this.placementProblem(kind, anchor);
    if (!problem && this.buildMode && !this.canBuild(kind)) problem = this.buildShortfall(kind);
    const valid = !problem;
    const key = `${kind}:${anchor.edge}`;
    if (key !== this.ghostKey) {
      this.ghost.clear();
      const inner = this.world.buildPreview(kind, anchor.edge);
      inner.traverse((o) => {
        if (o instanceof THREE.Mesh) o.material = this.ghostMat;
      });
      this.ghost.add(inner);
      this.ghostKey = key;
    }
    this.ghost.position.set(anchor.x, anchor.y, anchor.z);
    this.ghost.visible = true;
    this.ghostMat.color.setHex(valid ? 0x40ff60 : 0xff5040);
    this.onBuildPreview?.(name, valid, problem);
  }

  private updateGhost(dt = 1 / 60): void {
    // Build mode owns the ghost while it is on: the piece comes from the
    // build bar, not from the hotbar.
    if (this.buildMode) {
      const kind = this.buildKind;
      const show = this.input.locked && !!this.hit
        && this.hit.kind !== 'object' && this.hit.kind !== 'creature';
      if (!show) {
        this.ghost.visible = false;
        // Still say why nothing appears: silence reads as a broken build key.
        if (this.input.locked) this.onBuildPreview?.(this.buildLabel(), false, this.anchorHint(kind, this.hit));
        else this.onBuildPreview?.(null, true);
        return;
      }
      this.updateAnchorGhost(kind, this.buildLabel());
      return;
    }
    const sel = this.inventory.selectedId();
    if (this.input.locked && sel === 'buggy_kit' && this.vehicles) {
      this.ghost.visible = false;
      this.onBuildPreview?.('Dune buggy', true, 'Right-click to park');
      return;
    }
    if (this.input.locked && sel === 'minicopter_kit' && this.vehicles) {
      const site = this.vehicles.minicopterSite(this.player.pos, this.input.yaw);
      this.ghost.visible = false;
      this.onBuildPreview?.('Minicopter', typeof site !== 'string', typeof site === 'string' ? site : 'Right-click to set down');
      return;
    }
    if (this.input.locked && sel === 'motorcycle_kit' && this.vehicles) {
      this.ghost.visible = false;
      this.onBuildPreview?.('Motorcycle', true, 'Right-click to park');
      return;
    }
    if (this.input.locked && sel === 'skiff_kit' && this.vehicles) {
      const site = this.vehicles.skiffLaunchSite(this.player.pos, this.input.yaw);
      this.ghost.visible = false;
      this.onBuildPreview?.('Steam skiff', typeof site !== 'string', typeof site === 'string' ? site : 'Launch');
      return;
    }
    if (this.input.locked && sel === 'motorboat_kit' && this.vehicles) {
      const site = this.vehicles.skiffLaunchSite(this.player.pos, this.input.yaw);
      this.ghost.visible = false;
      this.onBuildPreview?.('Motorboat', typeof site !== 'string', typeof site === 'string' ? site : 'Launch');
      return;
    }
    const def = sel ? ITEMS[sel] : null;
    const placeable = def?.placeable;
    const show = this.input.locked && !!placeable && !!this.hit
      && this.hit.kind !== 'object' && this.hit.kind !== 'creature';
    if (!show || !this.hit || !placeable) {
      this.ghost.visible = false;
      this.onBuildPreview?.(null, true);
      return;
    }

    if (isBuildKind(placeable)) {
      this.updateAnchorGhost(placeable, def!.name);
      return;
    }

    const cell = this.placeCell(this.hit);
    if (!cell) {
      this.ghost.visible = false;
      this.onBuildPreview?.(def!.name, false, 'OUT OF RANGE');
      return;
    }
    const ph = this.world.placedHeight(placeable);
    if (this.ghostKey !== `box:${placeable}`) {
      this.ghost.clear();
      const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.ghostMat);
      box.name = 'boxGhost';
      this.ghost.add(box);
      this.ghostKey = `box:${placeable}`;
    }
    const box = this.ghost.getObjectByName('boxGhost') as THREE.Mesh;
    box.scale.set(1, ph, 1);
    box.position.y = ph / 2;
    this.ghostTarget.set(cell.x + 0.5, cell.y, cell.z + 0.5);
    if (!this.ghost.visible || this.ghost.position.distanceToSquared(this.ghostTarget) > 9) {
      this.ghost.position.copy(this.ghostTarget);
    } else this.ghost.position.lerp(this.ghostTarget, 1 - Math.exp(-dt * 28));
    this.ghost.visible = true;
    const occupied = cell.mount
      ? this.world.mountAt(cell.x, cell.z, cell.mount.level ?? 0, placeable) !== undefined
      : this.world.placedAt(cell.x, cell.z) !== undefined;
    this.ghostMat.color.setHex(occupied ? 0xff5040 : 0x40ff60);
    this.onBuildPreview?.(def!.name, !occupied, occupied ? 'BLOCKED' : undefined);
  }

  // ------------------------------------------------------------ E interact

  /**
   * E key: open loot containers (barrel/crate/milcrate/ammo) and craft
   * stations (workbenches, furnace); cook raw meat at a lit campfire;
   * otherwise eat the selected food.
   * Containers can still be destroyed with melee — both paths roll once.
   */
  interact(): void {
    // A selected Repair Kit patches the hull you face (or ride) with E;
    // elsewhere E keeps its usual board/exit meaning.
    if (this.useRepairKit()) return;
    // Vehicles (Naval Update): aboard, E always exits.
    if (this.vehicles?.boarded) {
      this.vehicles.tryExit();
      return;
    }
    if (this.useMedical()) return;
    if (this.useFishing()) return;
    // Mounted: E steps off the horse, like exiting a vehicle.
    const ridden = this.mounts?.mounted() ?? null;
    if (ridden) {
      this.mounts!.toggle(ridden);
      return;
    }
    const h = this.hit;
    // Tameable animals: their feed item tames a wild one and tops up a
    // tamed one's upkeep; otherwise a tamed animal is ridden.
    const cr = h?.kind === 'creature' ? h.creature : undefined;
    const tame = cr && this.mounts ? this.mounts.tameable(cr.species) : null;
    if (cr && tame && this.mounts) {
      const feedName = item(tame.feed).name;
      const holding = this.inventory.selectedId() === tame.feed;
      if (this.mounts.isTamed(cr.id)) {
        if (holding) {
          const r = this.mounts.feedTamed(cr.id);
          if (r) {
            this.inventory.remove(tame.feed, 1);
            this.toast(`${cr.name} fed (+${r.fed} fed${r.healed ? `, +${r.healed} HP` : ''})`, { kind: 'good' });
            return;
          }
        }
        this.mounts.toggle(cr.id);
        return;
      }
      if (holding) {
        const r = this.mounts.feedWild(cr.id);
        if (r) {
          this.inventory.remove(tame.feed, 1);
          this.toast(r.tamed ? `${cr.name} tamed · press E to ride` : `${cr.name} calms (${r.fed}/${HORSE_TAME_FEEDS})`, r.tamed ? { kind: 'good' } : undefined);
          return;
        }
      } else {
        this.toast(`Feed ${feedName} to tame it`);
        return;
      }
    }
    // Crosshair on a raft: board it.
    if (h?.kind === 'object' && h.obj?.type === 'raft' && this.vehicles) {
      if (this.vehicles.tryBoard(this.player.pos.x, this.player.pos.z, this.player.pos.y)) return;
    }
    if (h?.kind === 'object' && h.obj && LOOT_ONLY.has(h.obj.type) && h.obj.hp > 0) {
      this.openContainer(h.obj);
      return;
    }
    // Doors: E swings them open and shut. The aim ray still sees an open
    // door (only movement and projectiles ignore it), so E closes it again.
    if (h?.kind === 'placed' && h.placed?.type === 'door') {
      const open = this.world.toggleDoor(h.placed);
      this.onDoor?.(open);
      this.toast(open ? 'Door opened' : 'Door closed');
      return;
    }
    if (h?.kind === 'placed' && h.placed?.type === 'snare_trap') {
      this.useSnare(h.placed);
      return;
    }
    if (h?.kind === 'placed' && h.placed && CRAFT_STATIONS.has(h.placed.type)) {
      if (this.onCraftStation) this.onCraftStation(h.placed.type);
      return;
    }
    if (h?.kind === 'placed' && h.placed?.type === 'storage_box' && this.onStorage) {
      this.onStorage(h.placed);
      return;
    }
    // Campfires open the cooking panel (recipes need a lit fire).
    if (h?.kind === 'placed' && h.placed?.type === 'campfire' && this.onCookFire) {
      this.onCookFire(h.placed.id);
      return;
    }
    // Farm structures (roadmap 1.4): plant/harvest crops, feed/collect pens.
    if (h?.kind === 'placed' && h.placed && this.farm?.use(h.placed)) return;
    // A raft within boarding range (crosshair off it, e.g. swimming
    // alongside): board it before falling through to cook/eat.
    if (this.vehicles?.tryBoard(this.player.pos.x, this.player.pos.z, this.player.pos.y)) return;
    if (this.useArmour()) return;
    // Cook raw meat at a lit campfire (3 m).
    const sel = this.inventory.selectedId();
    if (sel === 'meat' && this.world.nearLitFire(this.player.pos.x, this.player.pos.z, 3)) {
      if (this.inventory.add('cooked_meat', 1) === 0) {
        this.inventory.remove('meat', 1);
        this.toast('Cooked meat', { item: 'cooked_meat' });
      } else {
        this.toast('Inventory full');
      }
      return;
    }
    this.eat();
  }

  /** E on a loot container in a dedicated session: hand it to the server. */
  remoteInteract(): boolean {
    const h = this.hit;
    const o = h?.kind === 'object' ? h.obj : undefined;
    if (!o || o.hp <= 0 || !LOOT_ONLY.has(o.type) || !this.onRemoteContainer) return false;
    return this.onRemoteContainer(o, true);
  }

  /** E with a Repair Kit selected: patch the hull you ride or face within
   *  reach. Returns false (no message) when there is nothing to fix, so E
   *  keeps its normal meaning. Solo only: the caller never runs this in a
   *  multiplayer session, where hull damage is server-owned. */
  useRepairKit(): boolean {
    if (!this.vehicles || this.inventory.selectedId() !== 'repair_kit') return false;
    const v = this.vehicles.boarded
      ?? this.vehicles.nearestHull(this.player.pos.x, this.player.pos.z, this.player.pos.y);
    if (!v) return false;
    const r = this.vehicles.repair(v);
    if (!r.ok) return false;
    this.inventory.remove('repair_kit', 1);
    this.toast(r.message, { item: 'repair_kit' });
    return true;
  }

  /** E on a wearable: equip the selected armour set (swapping) or remove it. */
  useArmour(): boolean {
    const sel = this.inventory.selectedId();
    if (!sel || ITEMS[sel]?.kind !== 'armour') return false;
    this.inventory.toggleArmour();
    const worn = this.inventory.equippedArmour;
    this.toast(worn ? `${item(worn).name} equipped` : `${item(sel).name} removed`, { item: sel });
    return true;
  }

  /** A selected medical item treats the player rather than the crosshair
   *  target. The bandage closes light wounds; the kit closes any wound and
   *  restores health. */
  useMedical(): boolean {
    const sel = this.inventory.selectedId();
    if (!sel || !MEDICAL.has(sel)) return false;
    const st = this.survival.stats;
    if (!st.bleeding && (sel !== 'medical_kit' || st.health >= 100)) {
      this.toast('Not bleeding');
      return true;
    }
    if (sel === 'bandage') {
      if (st.bleeding >= 2) {
        this.toast('Heavy bleeding: use a Medical Kit');
      } else if (this.inventory.remove('bandage', 1) === 1) {
        this.survival.stopBleeding();
        this.toast('Bleeding stopped', { item: 'bandage' });
      }
    } else if (this.inventory.remove('medical_kit', 1) === 1) {
      this.survival.stopBleeding();
      st.health = Math.min(100, st.health + 40);
      this.toast('Wounds treated', { item: 'medical_kit' });
    }
    return true;
  }

  /** Count down the cast: the bite opens a short window, then the fish
   *  escapes. Switching items drops the line. */
  private tickFishing(dt: number): void {
    const f = this.fishing;
    if (!f) return;
    if (this.inventory.selectedId() !== 'fishing_rod') { this.fishing = null; return; }
    if (f.biteIn > 0) {
      f.biteIn -= dt;
      if (f.biteIn <= 0) {
        f.biteIn = 0;
        f.biteLeft = 1.4;
        this.toast('Bite! Press E to reel in', { kind: 'good' });
        this.onPlace?.(f.x, f.y, f.z, 'splash');
      }
    } else {
      f.biteLeft -= dt;
      if (f.biteLeft <= 0) {
        this.fishing = null;
        this.toast('The fish got away');
      }
    }
  }

  /** Fishing rod: E casts at open water, then reels in the bite. */
  useFishing(): boolean {
    if (this.inventory.selectedId() !== 'fishing_rod') return false;
    const f = this.fishing;
    if (f) {
      this.fishing = null;
      if (f.biteIn > 0) {
        this.toast('Reeled in too early');
      } else {
        const meat = 1 + (Math.random() < 0.3 ? 1 : 0);
        this.inventory.add('meat', meat);
        if (Math.random() < 0.2) this.inventory.add('scrap', 1);
        this.toast(`Caught ${meat} Raw Meat`, { item: 'meat', kind: 'good' });
        this.onPlace?.(f.x, f.y, f.z, 'splash');
      }
      return true;
    }
    const h = this.hit;
    // Water has no collider: the ray hits the bed, so a cast needs the hit
    // point below the waterline.
    if (!h || h.kind === 'creature' || h.kind === 'object' || h.y > WATER_LEVEL - 0.3) {
      this.toast('Cast at open water');
      return true;
    }
    if (Math.hypot(h.x - this.player.pos.x, h.z - this.player.pos.z) > 14) {
      this.toast('Too far to cast');
      return true;
    }
    this.fishing = { x: h.x, y: WATER_LEVEL, z: h.z, biteIn: 2.5 + Math.random() * 4, biteLeft: 0 };
    this.toast('Line cast');
    this.onPlace?.(h.x, WATER_LEVEL, h.z, 'splash');
    return true;
  }

  /** E on a snare: collect the catch (re-arms) or pack the trap up. */
  useSnare(p: Placed): void {
    if (p.extra?.catch) {
      const name = SPECIES_BY_ID[p.extra.catch]?.name ?? p.extra.catch;
      const loot = p.extra.loot ?? [];
      // All or nothing: a partial payout would lose the rest of the catch.
      if (!loot.every(([id, n]) => this.inventory.canFit(id, n))) {
        this.toast('Bag full · loot remains');
        return;
      }
      for (const [id, n] of loot) this.inventory.add(id, n);
      p.extra = { ...p.extra, armed: 1, catch: undefined, loot: undefined };
      this.toast(`Collected ${name}`, { kind: 'good' });
    } else {
      this.world.removePlaced(p.id);
      this.inventory.add('snare_trap', 1);
      this.toast('Snare packed up', { item: 'snare_trap' });
    }
  }

  /** Roll once. A fixed container stays in the world until its final stack fits. */
  private openContainer(o: WorldObject, openedWithE = true): void {
    if (o.hp <= 0) return;
    // Dedicated sessions: the server rolls and commits. The browser only
    // mirrors the receipt; it never touches its own bag or container state.
    if (this.onRemoteContainer?.(o, openedWithE)) return;
    if (o.id === this.world.diveSite?.id && (!this.player.inWater ||
        Math.hypot(o.x-this.player.pos.x, o.y-this.player.pos.y, o.z-this.player.pos.z) > REACH)) return;
    let loot = this.world.containerRemainders[o.id];
    if (!loot) {
      loot = this.containerLoot(o);
      // Keep the existing bonus for opening (rather than smashing) a crate.
      const site = openedWithE && monumentSiteAt(o.x, o.z, this.world.seed);
      if (site) loot.push(...rollMonumentLoot(monumentTier(site)));
      if (openedWithE) this.onOpen?.(o.x, o.y + 1, o.z);
    }
    const plan = planContainerLoot(
      this.inventory.serialize(),
      loot.filter(([it]) => !bookForItem(it)),
    );
    this.inventory.load(plan.nextBag);
    for (const [it, n] of plan.produced) this.toast(`+${n} ${item(it).name}`, { item: it });
    this.fireBlueprintLoot(loot);
    if (plan.remaining.length && LOOT_ONLY.has(o.type)) {
      this.world.containerRemainders[o.id] = plan.remaining;
      this.toast('Bag full · loot remains here', { kind: 'item' });
      return;
    }
    delete this.world.containerRemainders[o.id];
    o.hp = 0;
    this.world.deplete(o);
    this.world.objHp[o.id] = 0;
    if (!loot.length) this.toast('Empty', { kind: 'item' });
  }

  // ------------------------------------------------------------ eat/drink

  private containerLoot(o: WorldObject): [string, number][] {
    const socket = radTown(this.world.seed)?.sockets.find(s => s.type === o.type && s.x === o.x && s.z === o.z);
    return containerRolls(o.type, {
      dive: o.id === this.world.diveSite?.id,
      manifest: socket?.manifest,
    });
  }

  eat(): void {
    const sel = this.inventory.selectedId();
    const ate = (ok: boolean): boolean => {
      if (!ok) this.toast('Not hungry', { kind: 'warn' });
      return ok;
    };
    if (sel === 'food') {
      if (ate(this.survival.eat(40, 5))) {
        this.inventory.remove('food', 1);
        this.toast('Ate food (+40 hunger)', { item: 'food' });
        this.onConsume?.('eat');
      }
    } else if (sel === 'meat') {
      if (ate(this.survival.eat(15, 0))) {
        this.inventory.remove('meat', 1);
        this.toast('Ate raw meat (+15 hunger)', { item: 'meat' });
        this.onConsume?.('eat');
      }
    } else if (sel === 'cooked_meat') {
      if (ate(this.survival.eat(60, 10))) {
        this.inventory.remove('cooked_meat', 1);
        this.toast('Ate cooked meat (+60 hunger, +10 HP)', { item: 'cooked_meat' });
        this.onConsume?.('eat');
      }
    } else if (sel && COOK_BY_ID.has(sel) && sel !== 'cooked_meat') {
      // Campfire meals share their numbers with the recipe table.
      const r = COOK_BY_ID.get(sel)!;
      if (ate(this.survival.eat(r.hunger, r.health))) {
        if (r.thirst) this.survival.drink(r.thirst);
        this.inventory.remove(sel, 1);
        this.toast(`Ate ${item(sel).name} (+${r.hunger} hunger${r.health ? `, +${r.health} HP` : ''}${r.thirst ? `, +${r.thirst} thirst` : ''})`, { item: sel });
      }
    } else if (sel && COOK_BY_ID.has(sel) && sel !== 'cooked_meat') {
      // Campfire meals share their numbers with the recipe table.
      const r = COOK_BY_ID.get(sel)!;
      if (ate(this.survival.eat(r.hunger, r.health))) {
        if (r.thirst) this.survival.drink(r.thirst);
        this.inventory.remove(sel, 1);
        this.toast(`Ate ${item(sel).name} (+${r.hunger} hunger${r.health ? `, +${r.health} HP` : ''}${r.thirst ? `, +${r.thirst} thirst` : ''})`, { item: sel });
      }
    } else if (sel === 'milk') {
      if (ate(this.survival.eat(10, 5))) {
        this.survival.drink(25);
        this.inventory.remove('milk', 1);
        this.toast('Drank milk (+25 thirst, +10 hunger, +5 HP)', { item: 'milk' });
        this.onConsume?.('eat');
        this.onConsume?.('drink');
      }
    }
    // Any other held item: E is the interact key, silence is correct when
    // nothing is under the crosshair.
  }

  drink(): void {
    if (!this.player.inWater) {
      this.toast('Stand in water to drink', { kind: 'warn' });
      return;
    }
    if (this.survival.drink()) {
      this.toast('Drank water (+60 thirst)');
      this.onConsume?.('drink');
    }
  }
}
