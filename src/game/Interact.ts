import { World, WorldObject, ObjType, Placed, PLACED_HP } from '../world/World';
import { Player } from './Player';
import { Input } from './Input';
import { Inventory } from './Inventory';
import { Survival } from './Survival';
import { ITEMS, item, ToastOpts } from './items';
import { Weapon } from './Weapon';
import { bookForItem } from './blueprints';
import { Farm } from './farm';
import {
  repairCost, repairAmount, FUEL_PER_WOOD,
  GENERATOR_FUEL_MAX, RECYCLER_FUEL_MAX,
} from './upkeep';
import { WATER_LEVEL, monumentSiteAt, monumentTier } from '../world/terrain';
import * as THREE from 'three';

const REACH = 6;

export const OBJ_NAMES: Record<ObjType, string> = {
  tree_oak: 'Oak Tree', tree_pine: 'Pine Tree', stump: 'Stump',
  stone: 'Stone Node', metal: 'Metal Node', sulfur: 'Sulfur Node', boulder: 'Boulder',
  hemp: 'Hemp', bush: 'Berry Bush',
  barrel: 'Barrel', crate: 'Crate', milcrate: 'Military Crate', ammo: 'Ammo Box',
  airdrop: 'Airdrop',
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

/** Loot tables: [weight, item, min, max]. `fragment` (roadmap 1.1) is the
 *  research material that feeds blueprint pages. */
export const LOOT: Record<string, [number, string, number, number][]> = {
  barrel: [[40, 'metal_fragment', 1, 3], [30, 'scrap', 1, 1], [20, 'food', 1, 1], [10, 'sulfur', 1, 2], [15, 'fragment', 1, 2]],
  crate: [[30, 'metal_fragment', 2, 4], [25, 'scrap', 1, 2], [20, 'food', 1, 2], [15, 'ammo_9', 5, 10], [10, 'cloth', 5, 10], [15, 'fragment', 1, 3]],
  milcrate: [[40, 'ammo_9', 10, 20], [25, 'ammo_556', 5, 10], [10, 'ammo_762', 5, 10], [20, 'metal_fragment', 3, 5], [15, 'scrap', 2, 3], [15, 'fragment', 2, 4]],
  ammo: [[50, 'ammo_9', 5, 15], [35, 'ammo_556', 3, 8], [15, 'ammo_762', 3, 6], [15, 'fragment', 1, 2]],
  // Airdrop (roadmap 1.5): a supply drop pays military-grade loot.
  airdrop: [[30, 'ammo_556', 15, 30], [25, 'ammo_762', 10, 20], [20, 'metal_fragment', 10, 20], [15, 'scrap', 5, 10], [10, 'fragment', 10, 20]],
};

/** Rare "skip ahead" loot: [chance, item]. Pages and books (roadmap 1.1)
 *  let a player jump a tier without researching — crafting still needs the
 *  book, but finding one in loot grants the unlock directly. */
export const RARE: Record<string, [number, string][]> = {
  barrel: [[0.03, 'stone_hatchet'], [0.03, 'page_1']],
  crate: [[0.05, 'machete'], [0.04, 'page_1']],
  milcrate: [[0.05, 'pistol'], [0.03, 'rifle'], [0.03, 'page_2'], [0.02, 'book_1'], [0.012, 'book_2'], [0.008, 'book_3']],
  ammo: [[0.03, 'page_2']],
  airdrop: [[0.4, 'page_2'], [0.25, 'page_3'], [0.18, 'book_2'], [0.1, 'book_3']],
};

/** Containers opened with E instead of punched (one roll = full loot). */
const LOOT_ONLY: ReadonlySet<ObjType> = new Set(['barrel', 'crate', 'milcrate', 'ammo']);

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

const rand = (a: number, b: number): number => a + Math.floor(Math.random() * (b - a + 1));

/** Bonus loot spec for a monument tier (1..3): guaranteed rolls plus
 *  skip-ahead chances. Pure so the scaling is verifiable; the rolls happen
 *  in rollMonumentLoot. Farther monuments (higher tier) pay better. */
export interface MonumentLootSpec {
  /** [item, min, max] rolled once each, guaranteed. */
  guaranteed: [string, number, number][];
  /** [item, chance] rolled once each. */
  chances: [string, number][];
}

export function monumentLootTable(tier: number): MonumentLootSpec {
  const t = Math.max(1, Math.min(3, tier));
  return {
    guaranteed: [
      // Research material and military supply scale with the tier.
      ['fragment', 3 + t * 2, 6 + t * 3],
      [t >= 3 ? 'ammo_556' : 'ammo_9', 5 * t, 10 * t],
      ...(t >= 2 ? [['metal_fragment', 2 * t, 4 * t] as [string, number, number]] : []),
      ...(t >= 3 ? [['scrap', 1, 3] as [string, number, number]] : []),
    ],
    chances: [
      // Blueprint skip-ahead: the tier's page, then books (rarer).
      [['page_1', 'page_2', 'page_3'][t - 1], 0.15 + 0.07 * t],
      ['book_1', t >= 2 ? 0.02 : 0.05],
      ['book_2', t >= 3 ? 0.04 : 0.015],
      ['book_3', 0.02],
    ],
  };
}

/** Roll a monument's bonus loot on top of a container's own table. */
export function rollMonumentLoot(tier: number): [string, number][] {
  const spec = monumentLootTable(tier);
  const out: [string, number][] = [];
  for (const [it, a, b] of spec.guaranteed) out.push([it, rand(a, b)]);
  for (const [it, chance] of spec.chances) if (Math.random() < chance) out.push([it, 1]);
  return out;
}

function rollLoot(type: string): [string, number][] {
  const out: [string, number][] = [];
  const table = LOOT[type];
  if (table) {
    let total = 0;
    for (const [w] of table) total += w;
    // Airdrops are supply drops: two weighted rolls instead of one.
    const rolls = type === 'airdrop' ? 2 : 1;
    for (let k = 0; k < rolls; k++) {
      let r = Math.random() * total;
      for (const [w, it, a, b] of table) {
        r -= w;
        if (r <= 0) {
          out.push([it, rand(a, b)]);
          break;
        }
      }
    }
  }
  for (const [chance, it] of RARE[type] ?? []) {
    if (Math.random() < chance) out.push([it, 1]);
  }
  return out;
}

export interface TargetInfo {
  name: string;
  hp: number;
  maxHp: number;
  /** Action hint shown next to the name ("Press E to open"). */
  hint?: string;
}

/**
 * Interaction: hold-left harvesting with progress, drops and loot,
 * right-click placement (buildings, campfire relight), eat/drink.
 */
export class Interact {
  /** Ghost preview for the selected placeable item. */
  readonly ghost: THREE.Mesh;
  /** Build preview state for the HUD tag (wired by Game). */
  onBuildPreview: ((name: string | null, valid: boolean, reason?: string) => void) | null = null;
  private ghostEdges: THREE.LineSegments;
  private ghostGrid: THREE.LineSegments;
  private ghostFoot: THREE.Mesh;
  private ghostPosts: THREE.Mesh[] = [];
  private ghostTarget = new THREE.Vector3();

  /** Harvest hit: impact burst at the hit point (wired by Game). */
  onHit: ((o: WorldObject, x: number, y: number, z: number) => void) | null = null;
  /** DROPS-table pickup: HUD pickup label instead of a toast. */
  onPickup: ((id: string, n: number) => void) | null = null;
  /** Placement / campfire relight: dust or spark burst. */
  onPlace: ((x: number, y: number, z: number, kind: 'dust' | 'spark') => void) | null = null;
  /** E on a loot container: dust burst at the hit point. */
  onOpen: ((x: number, y: number, z: number) => void) | null = null;
  /** E on a placed workbench/furnace: Game opens the craft menu. */
  onCraftStation: ((type: string) => void) | null = null;
  /** Melee swing landed on a creature: Game routes it to the creature manager. */
  onCreatureHit: ((id: string, dmg: number, x: number, y: number, z: number) => void) | null = null;
  /** A blueprint book was looted (skip-ahead): Game grants the unlock. */
  onBlueprintLoot: ((bookId: string) => void) | null = null;

  /** The player's weapon (assigned by Game after construction). */
  weapon: Weapon | null = null;
  /** Livestock & farming (assigned by Game after construction). */
  farm: Farm | null = null;

  private progress = 0;
  private targetId: string | null = null;
  private prevSwing = 0;
  private eye = new THREE.Vector3();
  private dir = { x: 0, y: 0, z: 0 };
  private hit: ReturnType<World['raycast']> = null;

  constructor(
    private world: World,
    private player: Player,
    private input: Input,
    private inventory: Inventory,
    private survival: Survival,
    private toast: (text: string, opts?: ToastOpts) => void,
  ) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe8a33d, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide,
    });
    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    this.ghost.visible = false;

    // Builder-style preview: bright edge cage + a ground footprint grid, both
    // children of the ghost so they inherit its position and height scale.
    const box = new THREE.BoxGeometry(1, 1, 1);
    this.ghostEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      new THREE.LineBasicMaterial({ color: 0xe8a33d, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.ghostEdges.renderOrder = 11;
    this.ghost.add(this.ghostEdges);

    // Footprint: outer square, midlines and an inner square, drawn just above
    // the ground plane at the ghost's base (local y = -0.5).
    const pts: THREE.Vector3[] = [];
    const y = -0.495;
    const seg = (x1: number, z1: number, x2: number, z2: number): void => {
      pts.push(new THREE.Vector3(x1, y, z1), new THREE.Vector3(x2, y, z2));
    };
    seg(-0.5, -0.5, 0.5, -0.5); seg(0.5, -0.5, 0.5, 0.5);
    seg(0.5, 0.5, -0.5, 0.5); seg(-0.5, 0.5, -0.5, -0.5);
    seg(0, -0.5, 0, 0.5); seg(-0.5, 0, 0.5, 0);
    for (const s of [-0.25, 0.25]) {
      seg(-0.25, s, 0.25, s); seg(s, -0.25, s, 0.25);
    }
    this.ghostGrid = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xe8a33d, transparent: true, opacity: 0.55, depthTest: false }),
    );
    this.ghostGrid.renderOrder = 12;
    this.ghost.add(this.ghostGrid);

    // Footprint plate: a white grid texture tinted by the material colour, so
    // the build cell reads even over bright grass (1px lines alone vanish).
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 5; ctx.strokeRect(2.5, 2.5, 123, 123);
    ctx.globalAlpha = 0.65; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(64, 0); ctx.lineTo(64, 128); ctx.moveTo(0, 64); ctx.lineTo(128, 64); ctx.stroke();
    ctx.globalAlpha = 0.3; ctx.strokeRect(32, 32, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    this.ghostFoot = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: tex, color: 0xe8a33d, transparent: true, opacity: 0.75,
        depthWrite: false, depthTest: false, side: THREE.DoubleSide,
      }),
    );
    this.ghostFoot.rotation.x = -Math.PI / 2;
    this.ghostFoot.position.y = -0.5;
    this.ghostFoot.renderOrder = 10;
    this.ghost.add(this.ghostFoot);

    // Corner posts make the structure height read at a glance.
    const postMat = new THREE.MeshBasicMaterial({ color: 0xe8a33d, transparent: true, opacity: 0.85, depthTest: false });
    for (const [px, pz] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.035, 1, 0.035), postMat.clone());
      post.position.set(px, 0, pz);
      post.renderOrder = 13;
      this.ghostPosts.push(post);
      this.ghost.add(post);
    }
  }

  /** The object currently under the crosshair (for the HUD). */
  get target(): TargetInfo | null {
    const h = this.hit;
    if (!h) return null;
    if (h.kind === 'creature' && h.creature) {
      const c = h.creature;
      if (c.hp <= 0) return null;
      return { name: c.name, hp: Math.ceil(c.hp), maxHp: c.maxHp };
    }
    if (h.kind === 'object' && h.obj) {
      const o = h.obj;
      if (o.hp <= 0) return null;
      const hint = LOOT_ONLY.has(o.type) ? 'Press E to open' : undefined;
      return { name: OBJ_NAMES[o.type], hp: o.hp, maxHp: o.maxHp, hint };
    }
    if (h.kind === 'placed' && h.placed && CRAFT_STATIONS.has(h.placed.type)) {
      return {
        name: item(h.placed.type).name,
        hp: 0, maxHp: 0,
        hint: h.placed.type === 'furnace' ? 'Press E to smelt' : 'Press E to craft',
      };
    }
    if (h.kind === 'placed' && h.placed) {
      const p = h.placed;
      if (p.type === 'crop_plot') {
        const grow = p.extra?.grow ?? 0;
        return {
          name: item(p.type).name, hp: 0, maxHp: 0,
          hint: !p.extra?.seed ? 'Press E to plant' : grow >= 1 ? 'Press E to harvest' : `Growing ${Math.floor(grow * 100)}%`,
        };
      }
      if (p.type === 'cow_pen' || p.type === 'sheep_pen') {
        const stored = Math.floor(p.extra?.produce ?? 0);
        return {
          name: item(p.type).name, hp: 0, maxHp: 0,
          hint: stored > 0 ? 'Press E to collect' : `Press E to feed (${Math.ceil(p.extra?.fed ?? 0)}s)`,
        };
      }
      const max = PLACED_HP[p.type] ?? 0;
      if (max > 0) {
        const hp = p.extra?.hp ?? max;
        const hint = hp < max
          ? 'Right-click to repair'
          : p.type === 'generator' || p.type === 'recycler'
            ? `Fuel ${Math.ceil(p.extra?.fuel ?? 0)}s`
            : undefined;
        if (hint) return { name: item(p.type).name, hp: Math.ceil(hp), maxHp: max, hint };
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
    const heldId = this.inventory.selectedId();
    const def = heldId ? ITEMS[heldId] : null;
    return def?.harvest?.[o.type] ?? 0;
  }

  update(dt: number): void {
    this.player.eyePosition(this.eye);
    this.input.viewDirection(this.dir);
    this.hit = this.world.raycast(
      this.eye.x, this.eye.y, this.eye.z,
      this.dir.x, this.dir.y, this.dir.z,
      REACH,
    );

    this.tickMelee();
    this.tickHarvest(dt);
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

    o.hp -= 1;
    if (this.onHit) this.onHit(o, h.x, h.y, h.z);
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
    if (o.hp <= 0) return;
    const before = o.hp;
    o.hp -= dmg;
    if (this.onHit) this.onHit(o, x, y, z);
    if (o.hp <= 0) {
      o.hp = 0;
      this.world.deplete(o);
      this.world.objHp[o.id] = 0;
    }
    for (let i = 0; i < Math.min(dmg, before); i++) this.dropFor(o);
  }

  /**
   * Damage a placed structure from a projectile. On the killing blow the
   * structure is removed and its refund drops are granted.
   */
  damagePlaced(p: Placed, dmg: number, _x: number, _y: number, _z: number): void {
    if (this.world.damagePlaced(p, dmg)) {
      for (const [it, n] of PLACED_DROPS[p.type] ?? []) {
        const left = this.inventory.add(it, n);
        if (n - left > 0) this.toast(`+${n - left} ${item(it).name}`, { item: it });
      }
      this.toast(`${item(p.type).name} destroyed`, { kind: 'item' });
    }
  }

  /** Roll the object's drop table once (public for projectile kills). */
  dropFor(o: WorldObject): void {
    const drops = DROPS[o.type];
    if (drops) {
      for (const [it, a, b] of drops) {
        const n = rand(a, b);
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
    const loot = rollLoot(o.type);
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

  /** Right-click: relight a campfire or place the selected building. */
  place(): void {
    const h = this.hit;
    if (!h) return;

    // Relight a campfire (5 wood).
    if (h.kind === 'placed' && h.placed?.type === 'campfire') {
      if (this.inventory.has('wood', 5)) {
        this.inventory.remove('wood', 5);
        this.world.relightCampfire(h.placed.id);
        if (this.onPlace) this.onPlace(h.x, h.y + 0.5, h.z, 'spark');
        this.toast('Campfire relit');
      } else {
        this.toast('Need 5 Wood to relight');
      }
      return;
    }

    // Base upkeep (roadmap 1.2): repair a damaged structure or refuel a
    // powered station before falling through to placement.
    if (h.kind === 'placed' && h.placed) {
      this.servicePlaced(h.placed);
      return;
    }

    const sel = this.inventory.selectedId();
    const def = sel ? ITEMS[sel] : null;
    if (!sel || !def?.placeable) return;

    const cell = this.placeCell(h);
    if (!cell) return;
    if (this.world.placedAt(cell.x, cell.z)) {
      this.toast('Cell occupied');
      return;
    }
    const ph = this.world.placedHeight(def.placeable);
    if (ph >= 0.5 && this.player.overlapsCell(cell.x, cell.y, cell.z, ph)) {
      this.toast('Too close');
      return;
    }
    if (this.inventory.remove(sel, 1) < 1) return;

    this.world.setPlaced({
      id: this.world.placedKey(cell.x, cell.z),
      type: def.placeable,
      x: cell.x,
      y: cell.y,
      z: cell.z,
      extra: def.placeable === 'campfire'
        ? { lit: 1 }
        : def.placeable === 'crop_plot'
          ? { grow: 0 }
          : def.placeable === 'cow_pen' || def.placeable === 'sheep_pen'
            ? { animals: 1, fed: 0, produce: 0, breed: 0 }
            : undefined,
    });
    if (this.onPlace) this.onPlace(cell.x + 0.5, cell.y + 0.15, cell.z + 0.5, 'dust');
    this.toast(`${def.name} placed`);
  }

  /**
   * Right-click service on a placed structure (roadmap 1.2): refuel a
   * generator/recycler with wood, or repair a damaged piece with its
   * material (wood for timber, metal fragments for stations).
   */
  private servicePlaced(p: Placed): void {
    const sel = this.inventory.selectedId();
    const max = PLACED_HP[p.type] ?? 0;
    const hp = p.extra?.hp ?? max;
    const fuelMax = p.type === 'generator'
      ? GENERATOR_FUEL_MAX
      : p.type === 'recycler' ? RECYCLER_FUEL_MAX : 0;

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
      const cost = repairCost(p.type, max - hp);
      if (this.inventory.pay(cost)) {
        p.extra = { ...p.extra, hp: Math.min(max, hp + repairAmount(p.type)) };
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

  /** Target 1x1 cell for placement, snapped to the terrain. */
  private placeCell(h: NonNullable<ReturnType<World['raycast']>>): { x: number; y: number; z: number } | null {
    let x: number, y: number, z: number;
    if (h.kind === 'terrain') {
      x = Math.floor(h.x);
      y = h.y;
      z = Math.floor(h.z);
    } else {
      x = Math.floor(h.x + h.nx * 0.5);
      z = Math.floor(h.z + h.nz * 0.5);
      y = h.kind === 'placed' ? h.placed!.y : this.world.heightAt(x, z);
    }
    const d = Math.hypot(x + 0.5 - this.player.pos.x, z + 0.5 - this.player.pos.z);
    if (d > 8) return null;
    if (y < WATER_LEVEL - 1 || y > 40) return null;
    return { x, y, z };
  }

  private updateGhost(dt = 1 / 60): void {
    const sel = this.inventory.selectedId();
    const def = sel ? ITEMS[sel] : null;
    const placeable = def?.placeable;
    const show = this.input.locked && !!placeable && !!this.hit && this.hit.kind !== 'object';
    if (!show || !this.hit || !placeable) {
      this.ghost.visible = false;
      this.onBuildPreview?.(null, true);
      return;
    }
    const cell = this.placeCell(this.hit);
    if (!cell) {
      this.ghost.visible = false;
      this.onBuildPreview?.(def!.name, false, 'OUT OF RANGE');
      return;
    }
    const ph = this.world.placedHeight(placeable);
    const tx = cell.x + 0.5, ty = cell.y + ph / 2 + 0.02, tz = cell.z + 0.5;
    // Builder-style snap: glide to the new cell instead of teleporting, but
    // appear in place when the preview first shows or jumps far.
    const far = Math.hypot(this.ghost.position.x - tx, this.ghost.position.z - tz) > 3;
    if (!this.ghost.visible || far) this.ghost.position.set(tx, ty, tz);
    else this.ghost.position.lerp(this.ghostTarget.set(tx, ty, tz), 1 - Math.exp(-dt * 28));
    this.ghost.visible = true;
    this.ghost.scale.set(1, ph, 1);
    const occupied = this.world.placedAt(cell.x, cell.z) !== undefined;

    // Valid = amber/cyan cage, invalid = pulsing red. The fill stays faint so
    // the world reads through the preview.
    const color = occupied ? 0xe06050 : 0xe8a33d;
    const t = performance.now() / 1000;
    const fill = this.ghost.material as THREE.MeshBasicMaterial;
    const edge = this.ghostEdges.material as THREE.LineBasicMaterial;
    const grid = this.ghostGrid.material as THREE.LineBasicMaterial;
    const foot = this.ghostFoot.material as THREE.MeshBasicMaterial;
    fill.color.setHex(color);
    edge.color.setHex(color);
    grid.color.setHex(color);
    foot.color.setHex(color);
    fill.opacity = occupied ? 0.26 : 0.16 + 0.05 * (0.5 + 0.5 * Math.sin(t * 3));
    edge.opacity = occupied ? 0.5 + 0.4 * (0.5 + 0.5 * Math.sin(t * 9)) : 1;
    grid.opacity = occupied ? 0.4 : 0.65;
    foot.opacity = occupied ? 0.55 : 0.8;
    for (const post of this.ghostPosts) {
      const m = post.material as THREE.MeshBasicMaterial;
      m.color.setHex(color);
      m.opacity = occupied ? 0.45 : 0.9;
    }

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
    const h = this.hit;
    if (h?.kind === 'object' && h.obj && LOOT_ONLY.has(h.obj.type) && h.obj.hp > 0) {
      this.openContainer(h.obj);
      return;
    }
    if (h?.kind === 'placed' && h.placed && CRAFT_STATIONS.has(h.placed.type)) {
      if (this.onCraftStation) this.onCraftStation(h.placed.type);
      return;
    }
    // Farm structures (roadmap 1.4): plant/harvest crops, feed/collect pens.
    if (h?.kind === 'placed' && h.placed && this.farm?.use(h.placed)) return;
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

  /** One full loot roll, then the container is gone (parity with melee). */
  private openContainer(o: WorldObject): void {
    const loot = rollLoot(o.type);
    // Monument containers pay bonus loot scaled by the monument's tier
    // (higher tier = farther from spawn): guaranteed supply plus a
    // blueprint skip-ahead chance.
    const site = monumentSiteAt(o.x, o.z, this.world.seed);
    if (site) loot.push(...rollMonumentLoot(monumentTier(site)));
    o.hp = 0;
    this.world.deplete(o);
    this.world.objHp[o.id] = 0;
    if (this.onOpen) this.onOpen(o.x, o.y + 1, o.z);
    if (loot.length === 0) {
      this.toast('Empty', { kind: 'item' });
      return;
    }
    for (const [it, n] of loot) {
      if (bookForItem(it)) continue; // books are added by the blueprint hook
      const left = this.inventory.add(it, n);
      const got = n - left;
      if (got <= 0) continue;
      this.toast(`+${got} ${item(it).name}`, { item: it });
    }
    this.fireBlueprintLoot(loot);
  }

  // ------------------------------------------------------------ eat/drink

  eat(): void {
    const sel = this.inventory.selectedId();
    if (sel === 'food') {
      if (this.survival.eat(40, 5)) {
        this.inventory.remove('food', 1);
        this.toast('Ate food (+40 hunger)', { item: 'food' });
      }
    } else if (sel === 'meat') {
      if (this.survival.eat(15, 0)) {
        this.inventory.remove('meat', 1);
        this.toast('Ate raw meat (+15 hunger)', { item: 'meat' });
      }
    } else if (sel === 'cooked_meat') {
      if (this.survival.eat(60, 10)) {
        this.inventory.remove('cooked_meat', 1);
        this.toast('Ate cooked meat (+60 hunger, +10 HP)', { item: 'cooked_meat' });
      }
    } else if (sel === 'milk') {
      if (this.survival.eat(10, 5)) {
        this.survival.drink(25);
        this.inventory.remove('milk', 1);
        this.toast('Drank milk (+25 thirst, +10 hunger, +5 HP)', { item: 'milk' });
      }
    }
  }

  drink(): void {
    if (!this.player.inWater) return;
    if (this.survival.drink()) this.toast('Drank water (+60 thirst)');
  }
}
