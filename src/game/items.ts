/**
 * Item definitions. `harvest` maps object type -> speed multiplier
 * (1 = bare-hand pace). Weapons carry damage; guns carry an ammo id.
 */

export type ObjType =
  | 'tree_oak' | 'tree_pine' | 'stump'
  | 'stone' | 'metal' | 'sulfur' | 'boulder'
  | 'hemp' | 'bush'
  | 'barrel' | 'crate' | 'milcrate' | 'ammo';

export type ItemKind = 'resource' | 'tool' | 'weapon' | 'building' | 'consumable';

/** Rust-style rarity ladder: drives toast colour-coding. */
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic';

export interface ItemDef {
  id: string;
  name: string;
  icon: string;
  max: number;
  kind: ItemKind;
  desc: string;
  rarity?: Rarity;
  harvest?: Partial<Record<ObjType, number>>;
  damage?: number;
  ammo?: string;
  placeable?: string;
}

/** Options for HUD toasts: kind styling + an item icon with rarity colour. */
export interface ToastOpts {
  kind?: 'damage' | 'item' | 'good';
  /** Item id: prepends the 3D icon and colours the toast by rarity. */
  item?: string;
}

const I = (d: ItemDef): ItemDef => d;

export const rarityOf = (id: string): Rarity => ITEMS[id]?.rarity ?? 'common';

export const ITEMS: Record<string, ItemDef> = {
  // ---- resources ----
  wood: I({ id: 'wood', name: 'Wood', icon: '🪵', max: 100, kind: 'resource', rarity: 'common', desc: 'From trees, stumps and saplings.' }),
  stone: I({ id: 'stone', name: 'Stone', icon: '🪨', max: 100, kind: 'resource', rarity: 'common', desc: 'From stone nodes and boulders.' }),
  metal_ore: I({ id: 'metal_ore', name: 'Metal Ore', icon: '⚙️', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelt in a furnace for metal fragments.' }),
  metal_fragment: I({ id: 'metal_fragment', name: 'Metal Fragment', icon: '🔩', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelted metal. Tools and buildings.' }),
  scrap: I({ id: 'scrap', name: 'Scrap', icon: '🔧', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Rare salvage from crates and barrels.' }),
  cloth: I({ id: 'cloth', name: 'Cloth', icon: '🧵', max: 100, kind: 'resource', rarity: 'common', desc: 'Stripped from hemp plants.' }),
  sulfur_ore: I({ id: 'sulfur_ore', name: 'Sulfur Ore', icon: '🟠', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelt in a furnace for sulfur.' }),
  sulfur: I({ id: 'sulfur', name: 'Sulfur', icon: '🟡', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelted sulfur.' }),
  food: I({ id: 'food', name: 'Canned Food', icon: '🥫', max: 10, kind: 'consumable', rarity: 'uncommon', desc: 'Eat (E): +40 hunger.' }),
  ammo_9: I({ id: 'ammo_9', name: '9mm Ammo', icon: '🟤', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Pistol rounds.' }),
  ammo_556: I({ id: 'ammo_556', name: '5.56 Ammo', icon: '🟣', max: 100, kind: 'resource', rarity: 'rare', desc: 'Rifle rounds.' }),
  ammo_12: I({ id: 'ammo_12', name: '12 Gauge Shells', icon: '🟥', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Shotgun shells.' }),

  // ---- tools ----
  rock: I({
    id: 'rock', name: 'Rock', icon: '👊', max: 1, kind: 'tool', rarity: 'common',
    desc: 'Your spawn kit. Slow at everything, but it is there.',
    harvest: { tree_oak: 1, tree_pine: 1, stump: 1, stone: 0.8, metal: 0.5, sulfur: 0.5, boulder: 0.6, hemp: 1, bush: 1, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  stone_hatchet: I({
    id: 'stone_hatchet', name: 'Stone Hatchet', icon: '🪓', max: 1, kind: 'tool', rarity: 'common',
    desc: 'Fast on wood. 200 wood + 100 stone.',
    harvest: { tree_oak: 3, tree_pine: 3, stump: 3, stone: 1, hemp: 2, bush: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  metal_hatchet: I({
    id: 'metal_hatchet', name: 'Metal Hatchet', icon: '🪓', max: 1, kind: 'tool', rarity: 'uncommon',
    desc: 'The best wood tool. Workbench 1.',
    harvest: { tree_oak: 5, tree_pine: 5, stump: 5, stone: 1, hemp: 2, bush: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  stone_pickaxe: I({
    id: 'stone_pickaxe', name: 'Stone Pickaxe', icon: '⛏️', max: 1, kind: 'tool', rarity: 'common',
    desc: 'Fast on stone and ore. 200 wood + 100 stone.',
    harvest: { stone: 3, metal: 2, sulfur: 2, boulder: 2, tree_oak: 0.5, tree_pine: 0.5, stump: 0.5, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  metal_pickaxe: I({
    id: 'metal_pickaxe', name: 'Metal Pickaxe', icon: '⛏️', max: 1, kind: 'tool', rarity: 'uncommon',
    desc: 'The best mining tool. Workbench 1.',
    harvest: { stone: 5, metal: 4, sulfur: 4, boulder: 4, tree_oak: 0.5, tree_pine: 0.5, stump: 0.5, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  machete: I({
    id: 'machete', name: 'Machete', icon: '🔪', max: 1, kind: 'tool', rarity: 'uncommon',
    desc: 'Fast on plants. Workbench 1.',
    harvest: { hemp: 4, bush: 4, tree_oak: 2, tree_pine: 2, stump: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),

  // ---- weapons ----
  spear: I({ id: 'spear', name: 'Spear', icon: '🗡️', max: 1, kind: 'weapon', rarity: 'common', damage: 10, desc: '300 wood. Melee.' }),
  bow: I({ id: 'bow', name: 'Bow', icon: '🏹', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 15, desc: 'Workbench 1. Ranged.' }),
  pistol: I({ id: 'pistol', name: 'Pistol', icon: '🔫', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 14, ammo: 'ammo_9', desc: 'Workbench 1. 9mm.' }),
  rifle: I({ id: 'rifle', name: 'Rifle', icon: '🎯', max: 1, kind: 'weapon', rarity: 'rare', damage: 22, ammo: 'ammo_556', desc: 'Workbench 2. 5.56.' }),
  sniper: I({ id: 'sniper', name: 'Sniper Rifle', icon: '🔭', max: 1, kind: 'weapon', rarity: 'epic', damage: 40, ammo: 'ammo_556', desc: 'Workbench 3. Long range.' }),
  shotgun: I({ id: 'shotgun', name: 'Shotgun', icon: '💥', max: 1, kind: 'weapon', rarity: 'rare', damage: 28, ammo: 'ammo_12', desc: 'Workbench 2. Close range.' }),

  // ---- building ----
  campfire: I({ id: 'campfire', name: 'Campfire', icon: '🔥', max: 5, kind: 'building', rarity: 'common', placeable: 'campfire', desc: '100 wood. Warmth and light. Burns for 10 min.' }),
  workbench1: I({ id: 'workbench1', name: 'Workbench 1', icon: '🛠️', max: 3, kind: 'building', rarity: 'uncommon', placeable: 'workbench1', desc: '500 wood + 100 metal. Unlocks tier 1 crafting.' }),
  workbench2: I({ id: 'workbench2', name: 'Workbench 2', icon: '🛠️', max: 3, kind: 'building', rarity: 'rare', placeable: 'workbench2', desc: '1000 wood + 1000 metal + 50 scrap. Unlocks tier 2.' }),
  workbench3: I({ id: 'workbench3', name: 'Workbench 3', icon: '🛠️', max: 3, kind: 'building', rarity: 'epic', placeable: 'workbench3', desc: '2000 wood + 2000 metal + 100 scrap. Unlocks tier 3.' }),
  furnace: I({ id: 'furnace', name: 'Furnace', icon: '♨️', max: 5, kind: 'building', rarity: 'uncommon', placeable: 'furnace', desc: '200 stone + 100 wood. Smelts ore.' }),
  foundation: I({ id: 'foundation', name: 'Wood Foundation', icon: '🟫', max: 50, kind: 'building', rarity: 'common', placeable: 'foundation', desc: '100 wood. Base building.' }),
  wall: I({ id: 'wall', name: 'Wood Wall', icon: '🧱', max: 50, kind: 'building', rarity: 'common', placeable: 'wall', desc: '100 wood. Base building.' }),
  roof: I({ id: 'roof', name: 'Wood Roof', icon: '📐', max: 50, kind: 'building', rarity: 'common', placeable: 'roof', desc: '100 wood. Base building.' }),
  door: I({ id: 'door', name: 'Wood Door', icon: '🚪', max: 10, kind: 'building', rarity: 'common', placeable: 'door', desc: '300 wood. Base building.' }),
  sapling: I({ id: 'sapling', name: 'Sapling', icon: '🌱', max: 20, kind: 'building', rarity: 'common', placeable: 'sapling', desc: '10 wood + 1 cloth. Grows into a tree in 3 min.' }),
  torch: I({ id: 'torch', name: 'Torch', icon: '🕯️', max: 10, kind: 'tool', rarity: 'common', desc: '25 wood + 5 cloth. Light in the dark.' }),
  sleeping_bag: I({ id: 'sleeping_bag', name: 'Sleeping Bag', icon: '🛏️', max: 1, kind: 'building', rarity: 'rare', desc: '30 cloth. (Skip to next morning — coming soon.)' }),
};

export const item = (id: string): ItemDef => ITEMS[id];
