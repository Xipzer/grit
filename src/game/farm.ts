import { World, Placed } from '../world/World';
import { Inventory } from './Inventory';

/**
 * Livestock & farming (roadmap 1.4, the "Livestock" update).
 *
 * Sustainable mid-game loops replace one-off loot:
 *  - crop plots grow wheat/hemp over time and are harvested repeatedly
 *  - cow/sheep pens produce milk/wool while fed, and breed up to a cap
 *  - milk is a food/drink with its own stat effects
 *
 * All state lives in `Placed.extra`, so farms persist with the normal save.
 */

export type CropKind = 'wheat' | 'hemp';
export type PenKind = 'cow' | 'sheep';

export interface CropDef {
  /** Planted seed item. */
  seed: string;
  /** Seconds from planted to harvest. */
  growTime: number;
  /** Harvest yield: [item, min, max]. */
  yield: [string, number, number];
}

export const CROPS: Record<CropKind, CropDef> = {
  wheat: { seed: 'wheat_seed', growTime: 120, yield: ['wheat', 2, 4] },
  hemp: { seed: 'hemp_seed', growTime: 180, yield: ['cloth', 3, 6] },
};

export interface PenDef {
  /** Item produced while fed. */
  produce: string;
  /** Seconds of feed per stored produce item (per animal). */
  produceTime: number;
  /** Feed seconds per animal bred. */
  breedTime: number;
}

export const PENS: Record<PenKind, PenDef> = {
  cow: { produce: 'milk', produceTime: 60, breedTime: 120 },
  sheep: { produce: 'wool', produceTime: 60, breedTime: 120 },
};

export const PEN_CAP = 4;
/** Feed seconds one wheat adds. */
export const FEED_PER_WHEAT = 60;
/** Feed seconds one wood adds. */
export const FEED_PER_WOOD = 15;
export const MAX_FEED = 240;

/** Crop growth clamped to fully grown. */
export function cropGrowth(grow: number, dt: number, kind: CropKind): number {
  return Math.min(1, Math.max(0, grow) + dt / CROPS[kind].growTime);
}

/** True for the placed types the farm owns. */
export function isFarmType(type: string): boolean {
  return type === 'crop_plot' || type === 'cow_pen' || type === 'sheep_pen';
}

const rand = (a: number, b: number): number => a + Math.floor(Math.random() * (b - a + 1));

export class Farm {
  /** A farm produced an item (Game adds it to the inventory + HUD). */
  onProduce: (id: string, n: number, p: Placed) => void = () => {};
  /** A short status line for the HUD. */
  onMessage: (text: string) => void = () => {};

  constructor(
    private world: World,
    private inventory: Inventory,
  ) {}

  update(dt: number): void {
    for (const p of this.world.placedList()) {
      const e = p.extra;
      if (!e) continue;
      if (p.type === 'crop_plot' && e.seed) {
        e.grow = cropGrowth(e.grow ?? 0, dt, e.seed as CropKind);
      }
      const pen = p.type === 'cow_pen' ? 'cow' : p.type === 'sheep_pen' ? 'sheep' : null;
      if (pen && (e.fed ?? 0) > 0) {
        const def = PENS[pen];
        const animals = e.animals ?? 1;
        e.fed = Math.max(0, (e.fed ?? 0) - dt);
        e.produce = (e.produce ?? 0) + (dt * animals) / def.produceTime;
        e.breed = (e.breed ?? 0) + dt;
        if (e.breed >= def.breedTime && animals < PEN_CAP) {
          e.breed -= def.breedTime;
          e.animals = animals + 1;
          this.onMessage(`A ${pen} was born (${animals + 1}/${PEN_CAP})`);
        }
      }
    }
  }

  /** E on a farm structure. Returns true when the type was handled. */
  use(p: Placed): boolean {
    if (p.type === 'crop_plot') return this.useCrop(p);
    if (p.type === 'cow_pen' || p.type === 'sheep_pen') return this.usePen(p);
    return false;
  }

  private useCrop(p: Placed): boolean {
    p.extra = p.extra ?? {};
    const e = p.extra;
    const selected = this.inventory.selectedId();
    if (!e.seed) {
      const kind: CropKind | null =
        selected === 'wheat_seed' ? 'wheat' : selected === 'hemp_seed' ? 'hemp' : null;
      if (!kind) {
        this.onMessage('Select wheat or hemp seed to plant');
        return true;
      }
      if (this.inventory.remove(selected!, 1) < 1) return true;
      e.seed = kind;
      e.grow = 0;
      e.harvests = 0;
      this.onMessage(`Planted ${kind}`);
      return true;
    }
    if ((e.grow ?? 0) < 1) {
      this.onMessage(`Growing ${Math.floor((e.grow ?? 0) * 100)}%`);
      return true;
    }
    const def = CROPS[e.seed as CropKind];
    const n = rand(def.yield[1], def.yield[2]);
    const left = this.inventory.add(def.yield[0], n);
    if (n - left > 0) this.onProduce(def.yield[0], n - left, p);
    e.harvests = (e.harvests ?? 0) + 1;
    e.grow = 0.25; // crops regrow: a plot is harvested repeatedly
    this.onMessage(`Harvested ${n - left} ${def.yield[0]}`);
    return true;
  }

  private usePen(p: Placed): boolean {
    p.extra = p.extra ?? {};
    const e = p.extra;
    const kind: PenKind = p.type === 'cow_pen' ? 'cow' : 'sheep';
    const def = PENS[kind];
    e.animals = e.animals ?? 1;

    const stored = Math.floor(e.produce ?? 0);
    if (stored > 0) {
      e.produce = (e.produce ?? 0) - stored;
      const left = this.inventory.add(def.produce, stored);
      if (stored - left > 0) this.onProduce(def.produce, stored - left, p);
      this.onMessage(`Collected ${stored - left} ${def.produce}`);
      return true;
    }

    const selected = this.inventory.selectedId();
    const feed = selected === 'wheat' ? FEED_PER_WHEAT : selected === 'wood' ? FEED_PER_WOOD : 0;
    if (feed > 0 && (e.fed ?? 0) < MAX_FEED) {
      if (this.inventory.remove(selected!, 1) < 1) return true;
      e.fed = Math.min(MAX_FEED, (e.fed ?? 0) + feed);
      this.onMessage(`Fed the ${kind} (${Math.ceil(e.fed)}s)`);
      return true;
    }
    this.onMessage(`Feed with wheat or wood (${Math.ceil(e.fed ?? 0)}s left)`);
    return true;
  }
}
