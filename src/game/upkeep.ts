import { World, Placed, PLACED_HP } from '../world/World';
import { Inventory } from './Inventory';
import { StructureMaterial } from '../world/structureMaterials';

/**
 * Base upkeep & decay (roadmap 1.2, the "Breach and Clear" scaling).
 *
 * Every placed structure slowly decays. The rate scales with the size of
 * the base (number of decaying structures), so a sprawling base is a real
 * upkeep commitment. Wooden pieces are repaired with wood, metal stations
 * with metal fragments.
 *
 * Powered structures need fuel:
 *  - generator: burns wood; while fuelled it halves decay within its radius
 *  - recycler: burns fuel to turn scrap into metal fragments
 */

/** Structures that decay. Campfires burn out on their own; saplings grow. */
export const DECAY_TYPES: ReadonlySet<string> = new Set([
  'foundation', 'wall', 'roof', 'door',
  'workbench1', 'workbench2', 'workbench3', 'furnace',
  'generator', 'recycler', 'battery', 'sleeping_bag',
]);

/** Metal stations repair with fragments instead of wood. */
const METAL_TYPES: ReadonlySet<string> = new Set([
  'workbench1', 'workbench2', 'workbench3', 'furnace', 'generator', 'recycler', 'battery',
]);

export const GENERATOR_RADIUS = 18;
export const GENERATOR_FUEL_MAX = 600; // seconds of fuel
export const RECYCLER_FUEL_MAX = 300;
export const RECYCLER_INTERVAL = 5; // seconds per scrap -> fragment (fuelled)
export const RECYCLER_GRID_INTERVAL = 3; // faster on grid power (roadmap 1.3)
export const FUEL_PER_WOOD = 60; // seconds added per wood

/** hp per second lost by a lone structure. */
const DECAY_BASE = 0.006;
/** Extra decay per additional structure (a bigger base costs more). */
const DECAY_STEP = 0.08;
const DECAY_MAX = 6;

/** Decay multiplier from base size: 1 for a hut, capped at 6. */
export function decayScale(structureCount: number): number {
  return Math.min(DECAY_MAX, 1 + Math.max(0, structureCount - 1) * DECAY_STEP);
}

/** hp lost per second by every decaying structure in a base of `n`. */
export function decayPerSecond(structureCount: number): number {
  return DECAY_BASE * decayScale(structureCount);
}

/** hp restored by one repair action (a quarter of the structure's max). */
export function repairAmount(type: string, maxHp?: number): number {
  return (maxHp ?? PLACED_HP[type] ?? 0) * 0.25;
}

/** Materials one repair action costs: the structure's own material, with
 *  metal stations repaired by fragments as before. */
export function repairCost(type: string, missingHp: number, material: StructureMaterial = 'wood'): Record<string, number> {
  const units = Math.max(1, Math.ceil(missingHp / 5));
  if (material === 'stone') return { stone: units * 2 };
  if (material === 'metal') return { metal_fragment: units };
  return METAL_TYPES.has(type) ? { metal_fragment: units } : { wood: units * 2 };
}

export class Upkeep {
  /** A structure decayed to nothing (already removed from the world). */
  onDestroyed: (p: Placed) => void = () => {};
  /** A powered station produced an item. */
  onProduce: (id: string, n: number, p: Placed) => void = () => {};

  private recycleTimer = new Map<string, number>();
  /** Power fraction at a placed structure (roadmap 1.3), set by Game. */
  powerAt: ((p: Placed) => number) | null = null;

  constructor(
    private world: World,
    private inventory: Inventory,
    private playerPos: () => { x: number; z: number },
  ) {}

  update(dt: number): void {
    const list = this.world.placedList();
    const decaying = list.filter((p) => DECAY_TYPES.has(p.type));
    const n = decaying.length;

    // Fuelled generators slow decay around them.
    const gens = list.filter((p) => p.type === 'generator' && (p.extra?.fuel ?? 0) > 0);

    for (const p of decaying) {
      const max = this.world.placedMaxHp(p);
      if (max <= 0) continue;
      let mult = 1;
      for (const g of gens) {
        if (Math.hypot(g.x - p.x, g.z - p.z) <= GENERATOR_RADIUS) { mult = 0.5; break; }
      }
      if (this.world.damagePlaced(p, decayPerSecond(n) * mult * dt, 'decay')) this.onDestroyed(p);
    }

    for (const p of list) {
      const extra = p.extra;
      if (!extra) continue;
      if (p.type === 'generator' && (extra.fuel ?? 0) > 0) {
        extra.fuel = Math.max(0, (extra.fuel ?? 0) - dt);
      }
      if (p.type === 'recycler') {
        // Grid power replaces the recycler's own fuel and speeds it up
        // (roadmap 1.3); otherwise it runs on fuel exactly as before.
        const gridPowered = (this.powerAt?.(p) ?? 0) >= 0.999;
        const interval = gridPowered ? RECYCLER_GRID_INTERVAL : RECYCLER_INTERVAL;
        if (!gridPowered && (extra.fuel ?? 0) < interval) continue;
        const pos = this.playerPos();
        const near = Math.hypot(pos.x - p.x, pos.z - p.z) <= 8;
        if (!near || !this.inventory.has('scrap', 1)) {
          this.recycleTimer.set(p.id, 0);
          continue;
        }
        const t = (this.recycleTimer.get(p.id) ?? 0) + dt;
        if (t >= interval) {
          this.recycleTimer.set(p.id, t - interval);
          if (this.inventory.remove('scrap', 1) === 1) {
            if (!gridPowered) extra.fuel = Math.max(0, (extra.fuel ?? 0) - interval);
            this.onProduce('metal_fragment', 1, p);
          }
        } else {
          this.recycleTimer.set(p.id, t);
        }
      }
    }
  }
}
