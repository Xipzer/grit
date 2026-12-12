/**
 * Loot containers: tables, rolls and the bag ledger, shared by the solo
 * world and the dedicated server. Pure (no DOM, no three.js): the server
 * imports this module to own the roll and the remaining-stacks state.
 */
import { Inventory, type InventorySave } from './Inventory.ts';

export type LootStack = [string, number];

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

/** Rare "skip ahead" loot: [chance, item, count = 1]. Pages and books
 *  (roadmap 1.1) let a player jump a tier without researching - crafting
 *  still needs the book, but finding one in loot grants the unlock directly.
 *  The shotgun and sniper close the tier chain as loot-only guns; shells
 *  ride along so a found shotgun can fire before shells are craftable. */
export const RARE: Record<string, [number, string, number?][]> = {
  barrel: [[0.03, 'stone_hatchet'], [0.03, 'page_1']],
  crate: [[0.05, 'machete'], [0.04, 'page_1']],
  milcrate: [[0.05, 'pistol'], [0.03, 'rifle'], [0.03, 'page_2'], [0.02, 'book_1'], [0.012, 'book_2'], [0.008, 'book_3'], [0.02, 'shotgun'], [0.06, 'ammo_12', 5]],
  ammo: [[0.03, 'page_2'], [0.08, 'ammo_12', 5]],
  airdrop: [[0.4, 'page_2'], [0.25, 'page_3'], [0.18, 'book_2'], [0.1, 'book_3'], [0.1, 'shotgun'], [0.06, 'sniper'], [0.2, 'ammo_12', 10]],
};

/** Containers opened as one loot roll instead of being harvested. An
 *  airdrop is one too: no tool harvests it, so E is how a player opens it. */
export const LOOT_ONLY: ReadonlySet<string> = new Set(['barrel', 'crate', 'milcrate', 'ammo', 'airdrop']);

const rand = (a: number, b: number, random = Math.random): number => a + Math.floor(random() * (b - a + 1));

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
export function rollMonumentLoot(tier: number, random = Math.random): LootStack[] {
  const spec = monumentLootTable(tier);
  const out: LootStack[] = [];
  for (const [it, a, b] of spec.guaranteed) out.push([it, rand(a, b, random)]);
  for (const [it, chance] of spec.chances) if (random() < chance) out.push([it, 1]);
  return out;
}

/** One container's own weighted roll plus its rare skip-ahead chances. */
export function rollLoot(type: string, random = Math.random): LootStack[] {
  const out: LootStack[] = [];
  const table = LOOT[type];
  if (table) {
    let total = 0;
    for (const [w] of table) total += w;
    // Airdrops are supply drops: two weighted rolls instead of one.
    const rolls = type === 'airdrop' ? 2 : 1;
    for (let k = 0; k < rolls; k++) {
      let r = random() * total;
      for (const [w, it, a, b] of table) {
        r -= w;
        if (r <= 0) {
          out.push([it, rand(a, b, random)]);
          break;
        }
      }
    }
  }
  for (const [chance, it, n = 1] of RARE[type] ?? []) {
    if (random() < chance) out.push([it, n]);
  }
  return out;
}

export interface ContainerRollContext {
  random?: () => number;
  /** Deep-water salvage cache: guaranteed research material and scrap. */
  dive?: boolean;
  /** Authored monument socket manifest for this exact container. */
  manifest?: LootStack;
}

/** Everything one container pays before bag capacity is considered. */
export function containerRolls(type: string, ctx: ContainerRollContext = {}): LootStack[] {
  const random = ctx.random ?? Math.random;
  const out = rollLoot(type, random);
  if (ctx.dive) out.push(['fragment', 8], ['scrap', 5]);
  if (ctx.manifest) out.push([ctx.manifest[0], ctx.manifest[1]]);
  return out;
}

export interface ContainerPlan {
  /** Stacks actually accepted by the bag (partial stacks included). */
  produced: LootStack[];
  /** What did not fit, in loot order; empty means the container is drained. */
  remaining: LootStack[];
  /** Bag after every accepted stack; unchanged when nothing was accepted. */
  nextBag: InventorySave;
}

/**
 * Add loot to a detached copy of the bag and report what fit. Callers own
 * the container state: store `remaining` to retry later, or deplete the
 * container when it is empty.
 */
export function planContainerLoot(bag: InventorySave, loot: LootStack[]): ContainerPlan {
  const trial = new Inventory(bag.slots.length);
  trial.load(bag);
  const produced: LootStack[] = [];
  const remaining: LootStack[] = [];
  for (const [id, n] of loot) {
    const left = trial.add(id, n);
    if (left < n) produced.push([id, n - left]);
    if (left > 0) remaining.push([id, left]);
  }
  return { produced, remaining, nextBag: trial.serialize() };
}
