/**
 * Crafting recipes. `level` is the crafting level required:
 * 0 = hands, 1/2/3 = a placed Workbench 1/2/3 within reach.
 * `smelt` recipes require a placed furnace within reach.
 */
export interface Recipe {
  id: string; // item id produced
  level: number;
  cost: Record<string, number>;
  smelt?: boolean;
  /** Units produced per craft (default 1): ammo and cloth come in batches. */
  count?: number;
}

export const SMELT_BATCH_LIMIT = 100; // input units per batch press: one full ore stack
/** Recipe executions per craft request (dedicated server validator too). */
export const CRAFT_BATCH_LIMIT = 10;

export const RECIPES: Recipe[] = [
  // ---- tier 0 (hands) ----
  { id: 'handcart_kit', level: 0, cost: { wood: 60, metal_fragment: 10 } },
  { id: 'skiff_kit', level: 0, cost: { wood: 100, metal_fragment: 50, scrap: 10 } },
  { id: 'motorboat_kit', level: 1, cost: { wood: 140, metal_fragment: 90, scrap: 18 } },
  { id: 'buggy_kit', level: 1, cost: { wood: 200, metal_fragment: 150, scrap: 25 } },
  { id: 'motorcycle_kit', level: 1, cost: { wood: 120, metal_fragment: 80, scrap: 15 } },
  { id: 'minicopter_kit', level: 2, cost: { wood: 200, metal_fragment: 250, scrap: 40 } },
  { id: 'repair_kit', level: 1, cost: { wood: 60, metal_fragment: 40, scrap: 5 } },
  { id: 'bandage', level: 0, cost: { cloth: 4 } },
  { id: 'medical_kit', level: 1, cost: { cloth: 6, metal_fragment: 4 } },
  { id: 'hide_vest', level: 0, cost: { hide: 4, cloth: 8 } },
  { id: 'bone_armour', level: 1, cost: { bone: 12, hide: 6, cloth: 4 } },
  { id: 'metal_armour', level: 2, cost: { metal_fragment: 25, hide: 8, cloth: 6 } },
  { id: 'stone_hatchet', level: 0, cost: { wood: 200, stone: 100 } },
  { id: 'stone_pickaxe', level: 0, cost: { wood: 200, stone: 100 } },
  { id: 'spear', level: 0, cost: { wood: 300 } },
  { id: 'arrow', level: 0, cost: { wood: 2, stone: 1 } },
  { id: 'fishing_rod', level: 0, cost: { wood: 6, cloth: 2 } },
  // ---- by-product uses (confluence R7): wool, slime gel, sulfur, eggs ----
  { id: 'cloth', level: 0, cost: { wool: 2 }, count: 3 },
  { id: 'gel_salve', level: 0, cost: { slime_gel: 3, cloth: 2 } },
  { id: 'gunpowder', level: 1, cost: { sulfur: 2, wood: 3 }, count: 2 },
  { id: 'ammo_9', level: 1, cost: { gunpowder: 5, metal_fragment: 5 }, count: 10 },
  { id: 'ammo_12', level: 2, cost: { gunpowder: 6, metal_fragment: 4 }, count: 5 },
  // ---- jungle tools (roadmap 1.7) ----
  { id: 'dart', level: 0, cost: { wood: 1, feather: 1 } },
  { id: 'boomerang', level: 1, cost: { wood: 200, cloth: 20, bone: 5 } },
  { id: 'blowpipe', level: 1, cost: { wood: 150, cloth: 60 } },
  { id: 'campfire', level: 0, cost: { wood: 100 } },
  { id: 'snare_trap', level: 0, cost: { wood: 20, cloth: 4 } },
  { id: 'saddle', level: 1, cost: { hide: 6, cloth: 8, wood: 40 } },
  { id: 'torch', level: 0, cost: { wood: 25, cloth: 5 } },
  { id: 'sleeping_bag', level: 0, cost: { cloth: 30 } },
  { id: 'sapling', level: 0, cost: { wood: 10, cloth: 1 } },
  // ---- livestock & farming (roadmap 1.4) ----
  { id: 'crop_plot', level: 0, cost: { wood: 50, stone: 20 } },
  { id: 'cow_pen', level: 1, cost: { wood: 300, cloth: 30 } },
  { id: 'sheep_pen', level: 1, cost: { wood: 300, cloth: 30 } },
  { id: 'foundation', level: 0, cost: { wood: 100 } },
  { id: 'wall', level: 0, cost: { wood: 100 } },
  { id: 'roof', level: 0, cost: { wood: 100 } },
  { id: 'door', level: 0, cost: { wood: 300 } },
  { id: 'storage_box', level: 0, cost: { wood: 100 } },
  { id: 'workbench1', level: 0, cost: { wood: 500, metal_fragment: 100 } },
  { id: 'furnace', level: 0, cost: { stone: 200, wood: 100 } },
  // ---- tier 1 (workbench 1) ----
  { id: 'metal_hatchet', level: 1, cost: { wood: 100, metal_fragment: 40 } },
  { id: 'metal_pickaxe', level: 1, cost: { wood: 100, metal_fragment: 40 } },
  { id: 'machete', level: 1, cost: { wood: 100, metal_fragment: 40 } },
  { id: 'knife', level: 1, cost: { wood: 150, metal_fragment: 60 } },
  { id: 'bow', level: 1, cost: { wood: 300, cloth: 300 } },
  { id: 'wire', level: 1, cost: { wood: 5, metal_fragment: 2 } },
  { id: 'pistol', level: 1, cost: { wood: 1000, metal_fragment: 1000, cloth: 400 } },
  { id: 'workbench2', level: 1, cost: { wood: 1000, metal_fragment: 1000, scrap: 50 } },
  // ---- tier 2 (workbench 2) ----
  { id: 'fireaxe', level: 2, cost: { wood: 400, metal_fragment: 250 } },
  { id: 'ak47', level: 2, cost: { wood: 1500, metal_fragment: 1500, cloth: 400 } },
  { id: 'rifle', level: 2, cost: { wood: 1500, metal_fragment: 1500, cloth: 500 } },
  { id: 'uzi', level: 2, cost: { wood: 1200, metal_fragment: 1200, cloth: 300 } },
  { id: 'workbench3', level: 2, cost: { wood: 2000, metal_fragment: 2000, scrap: 100 } },
  // ---- base upkeep (roadmap 1.2) ----
  { id: 'generator', level: 2, cost: { wood: 400, metal_fragment: 200, scrap: 20 } },
  { id: 'recycler', level: 2, cost: { wood: 300, metal_fragment: 250, scrap: 30 } },
  { id: 'battery', level: 2, cost: { wood: 300, metal_fragment: 300, scrap: 30 } },
  // ---- tier 3 (workbench 3) ----
  { id: 'katana', level: 3, cost: { wood: 300, metal_fragment: 800 } },
  { id: 'battleaxe', level: 3, cost: { wood: 400, metal_fragment: 600 } },
  { id: 'sledge', level: 3, cost: { wood: 300, metal_fragment: 700 } },
  { id: 'suomi', level: 3, cost: { wood: 1800, metal_fragment: 1800, scrap: 60 } },
  { id: 'luger', level: 3, cost: { wood: 600, metal_fragment: 900, scrap: 30 } },
  { id: 'm16', level: 3, cost: { wood: 1800, metal_fragment: 1800, scrap: 50 } },
  // ---- blueprint books (roadmap 1.1: combine researched pages) ----
  // Assembled at the workbench of the tier they unlock. Crafting a book is
  // a normal recipe, but Game.craft() routes it through Research so the
  // book also becomes a permanent unlock (not just an inventory item).
  { id: 'book_1', level: 1, cost: { page_1: 2 } },
  { id: 'book_2', level: 2, cost: { page_2: 3 } },
  { id: 'book_3', level: 3, cost: { page_3: 4 } },
  // ---- furnace ----
  { id: 'metal_fragment', level: 0, cost: { metal_ore: 1 }, smelt: true },
  { id: 'sulfur', level: 0, cost: { sulfur_ore: 1 }, smelt: true },
];

export const recipeById = (id: string): Recipe | undefined => RECIPES.find((r) => r.id === id);

/** Crafting level available at a position: highest placed workbench within reach. */
export function workbenchLevelAt(placed: { type: string; x: number; z: number }[], x: number, z: number, reach = 8): number {
  let level = 0;
  for (const p of placed) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d > reach) continue;
    if (p.type === 'workbench1') level = Math.max(level, 1);
    if (p.type === 'workbench2') level = Math.max(level, 2);
    if (p.type === 'workbench3') level = Math.max(level, 3);
  }
  return level;
}

/** True when a placed furnace is within reach. */
export function furnaceAt(placed: { type: string; x: number; z: number }[], x: number, z: number, reach = 8): boolean {
  for (const p of placed) {
    if (p.type === 'furnace' && Math.hypot(p.x - x, p.z - z) <= reach) return true;
  }
  return false;
}
