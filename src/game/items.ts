/**
 * Item definitions. `harvest` maps object type -> speed multiplier
 * (1 = bare-hand pace). Weapons carry damage; guns carry an ammo id.
 */

// Single source of truth: the world's object types (type-only import, so
// there is no runtime cycle between items and World).
import type { ObjType } from '../world/World';
export type { ObjType };

export type ItemKind = 'resource' | 'tool' | 'weapon' | 'building' | 'consumable' | 'blueprint' | 'armour';

/** Rust-style rarity ladder: drives toast colour-coding. */
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic';

/**
 * Full mechanical description of a weapon:
 *  - 'gun':   magazine + semi/auto fire, pellets (shotgun), reload time
 *  - 'bow':   draw-and-release, consumes `arrow`
 *  - 'melee': timed swing (harvest multipliers live in `harvest`)
 * Damage per hit is `ItemDef.damage`.
 */
export interface WeaponStats {
  kind: 'melee' | 'bow' | 'gun';
  /** Gun: fires while held (true) vs one shot per click (false). */
  auto?: boolean;
  /** Gun: seconds between shots. */
  fireInterval?: number;
  /** Gun: rounds per magazine. */
  magSize?: number;
  /** Gun: seconds per full reload. */
  reloadTime?: number;
  /** Gun: pellets per shot (shotgun). */
  pellets?: number;
  /** Half-angle cone spread in radians (reduced while aiming). */
  spread?: number;
  /** Projectile speed (m/s). */
  speed?: number;
  /** Max range (m) — the distance a projectile travels before it dies. */
  range?: number;
  /** Full-damage distance (m): damage is full out to here, then falls off
   *  linearly to a 40% floor at `range`. Defaults to 40% of `range` when
   *  unset (viewmodel-research S10). */
  fullRange?: number;
  /** Recoil impulse per shot (drives viewmodel kick). */
  recoil?: number;
  /** ADS zoom factor (FOV / zoom). */
  zoom?: number;
  /** Headshot damage multiplier (a hit in the creature's head region).
   *  Per-class: pistol 1.3, SMG 1.4, rifle 1.5, shotgun 1.2, sniper 2.0
   *  (viewmodel-research S10/S11). Defaults to 1 (no bonus) when unset. */
  headshot?: number;
  /** Melee: seconds per swing. */
  swingTime?: number;
  /** Melee: reach for creature hits (m). */
  reach?: number;
  /** Melee: fraction of the swing (0..1) at which the tool makes contact —
   *  the hit registers here, and the viewmodel arc strikes on the same beat.
   *  Defaults to 0.5 (mid-swing) when unset. */
  contactTime?: number;
  /** Bow: seconds to full draw. */
  drawTime?: number;
  /** Bow: ammo item id. */
  bowAmmo?: string;
}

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
  weapon?: WeaponStats;
}

/** Options for HUD toasts: kind styling + an item icon with rarity colour. */
export interface ToastOpts {
  kind?: 'damage' | 'item' | 'good' | 'warn';
  /** Item id: prepends the 3D icon and colours the toast by rarity. */
  item?: string;
}

const I = (d: ItemDef): ItemDef => d;

export const rarityOf = (id: string): Rarity => ITEMS[id]?.rarity ?? 'common';

export const ITEMS: Record<string, ItemDef> = {
  handcart_kit: I({ id: 'handcart_kit', name: 'Handcart Kit', icon: '🛒', max: 1, kind: 'building', desc: 'Right-click on clear, dry ground. G loads the selected supply stack or unloads the cart. H takes or parks the handles.' }),
  skiff_kit: I({ id: 'skiff_kit', name: 'Steam Skiff Kit', icon: '🚤', max: 1, kind: 'building', rarity: 'rare', desc: 'Right-click towards clear water to launch. Board with E; G loads wood at rest. W/S drive, A/D steer.' }),
  motorboat_kit: I({ id: 'motorboat_kit', name: 'Motorboat Kit', icon: '🛥️', max: 1, kind: 'building', rarity: 'rare', desc: 'Right-click towards clear water to launch. Board with E; G loads wood at rest. Faster than the skiff, but thirstier.' }),
  buggy_kit: I({ id: 'buggy_kit', name: 'Dune Buggy Kit', icon: '🛞', max: 1, kind: 'building', rarity: 'rare', desc: 'Right-click on clear, level, dry ground. E to drive; W/S throttle and brake, A/D steer.' }),
  minicopter_kit: I({ id: 'minicopter_kit', name: 'Minicopter Kit', icon: '🚁', max: 1, kind: 'building', rarity: 'epic', desc: 'Right-click on a flat, dry pad. E boards; G loads wood on the ground. Space/Ctrl climb and sink, W/S pitch, A/D roll; the nose follows your view (arrows turn it).' }),
  motorcycle_kit: I({ id: 'motorcycle_kit', name: 'Motorcycle Kit', icon: '🏍️', max: 1, kind: 'building', rarity: 'rare', desc: 'Right-click on clear, dry ground. E to ride; W/S throttle and brake, A/D steer.' }),
  // ---- resources ----
  gel_salve: I({ id: 'gel_salve', name: 'Gel Salve', icon: '🧴', max: 10, kind: 'consumable', rarity: 'common', desc: '3 slime gel + 2 cloth. Equip and press E: stops light bleeding and restores 15 health. Not for a heavy wound.' }),
  bandage: I({ id: 'bandage', name: 'Cloth Bandage', icon: '🩹', max: 10, kind: 'consumable', desc: 'Equip and press E to stop light bleeding. Does not restore health or close a heavy wound.' }),
  medical_kit: I({ id: 'medical_kit', name: 'Medical Kit', icon: '🧰', max: 5, kind: 'consumable', rarity: 'uncommon', desc: 'Equip and press E to close any bleeding and restore 40 health.' }),
  repair_kit: I({ id: 'repair_kit', name: 'Repair Kit', icon: '🔧', max: 5, kind: 'consumable', rarity: 'uncommon', desc: 'Equip and press E next to a damaged vehicle (or while riding) to restore 20 hull.' }),
  wood: I({ id: 'wood', name: 'Wood', icon: '🪵', max: 500, kind: 'resource', rarity: 'common', desc: 'From trees, stumps and saplings.' }),
  stone: I({ id: 'stone', name: 'Stone', icon: '🪨', max: 100, kind: 'resource', rarity: 'common', desc: 'From stone nodes and boulders.' }),
  metal_ore: I({ id: 'metal_ore', name: 'Metal Ore', icon: '⚙️', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelt in a furnace for metal fragments.' }),
  metal_fragment: I({ id: 'metal_fragment', name: 'Metal Fragment', icon: '🔩', max: 500, kind: 'resource', rarity: 'common', desc: 'Smelted metal. Tools and buildings.' }),
  scrap: I({ id: 'scrap', name: 'Scrap', icon: '🔧', max: 500, kind: 'resource', rarity: 'uncommon', desc: 'Rare salvage from crates and barrels.' }),
  cloth: I({ id: 'cloth', name: 'Cloth', icon: '🧵', max: 500, kind: 'resource', rarity: 'common', desc: 'Stripped from hemp plants.' }),
  sulfur_ore: I({ id: 'sulfur_ore', name: 'Sulfur Ore', icon: '🟠', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelt in a furnace for sulfur.' }),
  sulfur: I({ id: 'sulfur', name: 'Sulfur', icon: '🟡', max: 100, kind: 'resource', rarity: 'common', desc: 'Smelted sulfur. Mix with wood at Workbench 1 for gunpowder.' }),
  gunpowder: I({ id: 'gunpowder', name: 'Gunpowder', icon: '⚫', max: 200, kind: 'resource', rarity: 'uncommon', desc: 'Workbench 1: 2 sulfur + 3 wood make 2. Packs pistol rounds and shotgun shells.' }),
  food: I({ id: 'food', name: 'Canned Food', icon: '🥫', max: 10, kind: 'consumable', rarity: 'uncommon', desc: 'Eat (E): +40 hunger.' }),
  ammo_9: I({ id: 'ammo_9', name: '9mm Ammo', icon: '🟤', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Pistol rounds. Workbench 1: 5 gunpowder + 5 metal fragments make 10.' }),
  ammo_556: I({ id: 'ammo_556', name: '5.56 Ammo', icon: '🟣', max: 100, kind: 'resource', rarity: 'rare', desc: 'Rifle rounds.' }),
  ammo_12: I({ id: 'ammo_12', name: '12 Gauge Shells', icon: '🟥', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Shotgun shells. Workbench 2: 6 gunpowder + 4 metal fragments make 5.' }),
  ammo_762: I({ id: 'ammo_762', name: '7.62 Ammo', icon: '🟠', max: 100, kind: 'resource', rarity: 'rare', desc: 'AK-47 rounds.' }),
  arrow: I({ id: 'arrow', name: 'Arrow', icon: '➤', max: 100, kind: 'resource', rarity: 'common', desc: '2 wood + 1 stone. Bow ammo.' }),
  dart: I({ id: 'dart', name: 'Dart', icon: '📍', max: 100, kind: 'resource', rarity: 'common', desc: '1 wood + 1 feather. Blowpipe ammo.' }),

  // ---- creature resources (fauna layer) ----
  hide_vest: I({ id: 'hide_vest', name: 'Hide Vest', icon: '🦺', max: 1, kind: 'armour', desc: 'Select and press E to wear or remove. Blocks 1 HP per 4 creature damage before bleeding is checked.' }),
  bone_armour: I({ id: 'bone_armour', name: 'Bone Armour', icon: '🦴', max: 1, kind: 'armour', rarity: 'uncommon', desc: 'Select and press E to wear or remove. Blocks 1 HP per 3 creature damage. One armour set at a time.' }),
  metal_armour: I({ id: 'metal_armour', name: 'Metal Armour', icon: '🛡️', max: 1, kind: 'armour', rarity: 'rare', desc: 'Select and press E to wear or remove. Blocks 1 HP per 2 creature damage. One armour set at a time.' }),
  meat: I({ id: 'meat', name: 'Raw Meat', icon: '🍖', max: 50, kind: 'consumable', rarity: 'common', desc: 'From creatures. Cook at a lit campfire (E) or eat raw: +15 hunger.' }),
  cooked_meat: I({ id: 'cooked_meat', name: 'Cooked Meat', icon: '🥩', max: 50, kind: 'consumable', rarity: 'common', desc: 'Cooked at a campfire. Eat (E): +60 hunger, +10 health.' }),
  grilled_fish: I({ id: 'grilled_fish', name: 'Grilled Fish', icon: '🍢', max: 30, kind: 'consumable', rarity: 'common', desc: 'Cooked at a campfire. Eat (E): +35 hunger, +5 thirst, +5 health.' }),
  hearty_stew: I({ id: 'hearty_stew', name: 'Hearty Stew', icon: '🍲', max: 20, kind: 'consumable', rarity: 'uncommon', desc: 'Cooked at a campfire. Eat (E): +90 hunger, +10 thirst, +25 health.' }),
  fried_eggs: I({ id: 'fried_eggs', name: 'Fried Eggs', icon: '🍳', max: 20, kind: 'consumable', rarity: 'common', desc: 'Cooked at a campfire. Eat (E): +30 hunger, +6 health.' }),
  porridge: I({ id: 'porridge', name: 'Porridge', icon: '🥣', max: 20, kind: 'consumable', rarity: 'common', desc: 'Cooked at a campfire. Eat (E): +55 hunger, +10 thirst, +8 health.' }),
  hide: I({ id: 'hide', name: 'Hide', icon: '🟤', max: 50, kind: 'resource', rarity: 'common', desc: 'From creatures. Leather and clothing.' }),
  bone: I({ id: 'bone', name: 'Bone', icon: '🦴', max: 50, kind: 'resource', rarity: 'common', desc: 'From creatures. Tools and spears.' }),
  slime_gel: I({ id: 'slime_gel', name: 'Slime Gel', icon: '🟢', max: 50, kind: 'resource', rarity: 'uncommon', desc: 'From slimes. Mix 3 with 2 cloth into a gel salve.' }),
  feather: I({ id: 'feather', name: 'Feather', icon: '🪶', max: 50, kind: 'resource', rarity: 'common', desc: 'From birds and chicks.' }),
  egg: I({ id: 'egg', name: 'Egg', icon: '🥚', max: 20, kind: 'resource', rarity: 'uncommon', desc: 'From chicks and birds. Fry two at a lit campfire.' }),
  dna: I({ id: 'dna', name: 'DNA Sample', icon: '🧬', max: 20, kind: 'resource', rarity: 'epic', desc: 'Rare drop from hunted creatures. Tier 3 research needs it.' }),

  // ---- livestock & farming (roadmap 1.4) ----
  milk: I({ id: 'milk', name: 'Milk', icon: '🥛', max: 20, kind: 'consumable', rarity: 'uncommon', desc: 'From cows. Drink (E): +25 thirst, +10 hunger, +5 health.' }),
  wool: I({ id: 'wool', name: 'Wool', icon: '🧶', max: 50, kind: 'resource', rarity: 'common', desc: 'From sheep. Spin 2 wool into 3 cloth by hand.' }),
  wheat: I({ id: 'wheat', name: 'Wheat', icon: '🌾', max: 100, kind: 'resource', rarity: 'common', desc: 'Harvested from crop plots. Feed livestock.' }),
  wheat_seed: I({ id: 'wheat_seed', name: 'Wheat Seed', icon: '🌱', max: 50, kind: 'resource', rarity: 'common', desc: 'Plant in a crop plot.' }),
  hemp_seed: I({ id: 'hemp_seed', name: 'Hemp Seed', icon: '🌿', max: 50, kind: 'resource', rarity: 'common', desc: 'Plant in a crop plot for cloth.' }),

  // ---- blueprint research (roadmap 1.1: fragment -> page -> book) ----
  fragment: I({ id: 'fragment', name: 'Blueprint Fragment', icon: '🧩', max: 100, kind: 'resource', rarity: 'uncommon', desc: 'Research material. Loot and creatures. Feeds blueprint pages.' }),
  page_1: I({ id: 'page_1', name: 'Tier 1 Page', icon: '📄', max: 3, kind: 'blueprint', rarity: 'uncommon', desc: 'Blueprint page. Research at a workbench or find in loot. 2 pages make the Tier 1 book.' }),
  page_2: I({ id: 'page_2', name: 'Tier 2 Page', icon: '📄', max: 4, kind: 'blueprint', rarity: 'rare', desc: 'Blueprint page. 3 pages make the Tier 2 book.' }),
  page_3: I({ id: 'page_3', name: 'Tier 3 Page', icon: '📄', max: 5, kind: 'blueprint', rarity: 'epic', desc: 'Blueprint page. 4 pages make the Tier 3 book.' }),
  book_1: I({ id: 'book_1', name: 'Tier 1 Book', icon: '📗', max: 1, kind: 'blueprint', rarity: 'uncommon', desc: 'Unlocks Tier 1 crafting. Combine 2 pages at a workbench — or find one in loot.' }),
  book_2: I({ id: 'book_2', name: 'Tier 2 Book', icon: '📘', max: 1, kind: 'blueprint', rarity: 'rare', desc: 'Unlocks Tier 2 crafting. Combine 3 pages at a workbench — or find one in loot.' }),
  book_3: I({ id: 'book_3', name: 'Tier 3 Book', icon: '📙', max: 1, kind: 'blueprint', rarity: 'epic', desc: 'Unlocks Tier 3 crafting. Combine 4 pages at a workbench — or find one in loot.' }),

  // ---- tools (every tool also swings at creatures) ----
  rock: I({
    id: 'rock', name: 'Rock', icon: '👊', max: 1, kind: 'tool', rarity: 'common', damage: 3,
    desc: 'Your spawn kit. Slow at everything, but it is there.',
    weapon: { kind: 'melee', swingTime: 0.6, reach: 1.8, contactTime: 0.55 },
    harvest: { tree_oak: 1, tree_pine: 1, stump: 1, stone: 0.8, metal: 0.5, sulfur: 0.5, boulder: 0.6, hemp: 1, bush: 1, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  stone_hatchet: I({
    id: 'stone_hatchet', name: 'Stone Hatchet', icon: '🪓', max: 1, kind: 'tool', rarity: 'common', damage: 8,
    desc: 'Fast on wood. 200 wood + 100 stone.',
    weapon: { kind: 'melee', swingTime: 0.55, reach: 2.0, contactTime: 0.45 },
    harvest: { tree_oak: 3, tree_pine: 3, stump: 3, stone: 1, hemp: 2, bush: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  metal_hatchet: I({
    id: 'metal_hatchet', name: 'Metal Hatchet', icon: '🪓', max: 1, kind: 'tool', rarity: 'uncommon', damage: 12,
    desc: 'The best wood tool. Workbench 1.',
    weapon: { kind: 'melee', swingTime: 0.55, reach: 2.0, contactTime: 0.45 },
    harvest: { tree_oak: 5, tree_pine: 5, stump: 5, stone: 1, hemp: 2, bush: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  stone_pickaxe: I({
    id: 'stone_pickaxe', name: 'Stone Pickaxe', icon: '⛏️', max: 1, kind: 'tool', rarity: 'common', damage: 6,
    desc: 'Fast on stone and ore. 200 wood + 100 stone.',
    weapon: { kind: 'melee', swingTime: 0.6, reach: 1.9, contactTime: 0.48 },
    harvest: { stone: 3, metal: 2, sulfur: 2, boulder: 2, tree_oak: 0.5, tree_pine: 0.5, stump: 0.5, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  metal_pickaxe: I({
    id: 'metal_pickaxe', name: 'Metal Pickaxe', icon: '⛏️', max: 1, kind: 'tool', rarity: 'uncommon', damage: 10,
    desc: 'The best mining tool. Workbench 1.',
    weapon: { kind: 'melee', swingTime: 0.6, reach: 1.9, contactTime: 0.48 },
    harvest: { stone: 5, metal: 4, sulfur: 4, boulder: 4, tree_oak: 0.5, tree_pine: 0.5, stump: 0.5, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  machete: I({
    id: 'machete', name: 'Machete', icon: '🔪', max: 1, kind: 'tool', rarity: 'uncommon', damage: 9,
    desc: 'Fast on plants. Workbench 1.',
    weapon: { kind: 'melee', swingTime: 0.45, reach: 2.0, contactTime: 0.46 },
    harvest: { hemp: 4, bush: 4, tree_oak: 2, tree_pine: 2, stump: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),

  // ---- weapons ----
  spear: I({
    id: 'spear', name: 'Spear', icon: '🗡️', max: 1, kind: 'weapon', rarity: 'common', damage: 10,
    desc: '300 wood. Melee: swings, harvests, stabs.',
    weapon: { kind: 'melee', swingTime: 0.55, reach: 2.2, contactTime: 0.42 },
    harvest: { tree_oak: 2, tree_pine: 2, stump: 2, bush: 2, hemp: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  bow: I({
    id: 'bow', name: 'Bow', icon: '🏹', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 15,
    desc: 'Workbench 1. Draw (hold LMB) and release. Fires arrows.',
    weapon: { kind: 'bow', drawTime: 0.7, spread: 0.008, speed: 38, range: 80, recoil: 0.25, bowAmmo: 'arrow' },
  }),
  // ---- jungle tools (roadmap 1.7) ----
  boomerang: I({
    id: 'boomerang', name: 'Boomerang', icon: '🪃', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 16,
    desc: 'Workbench 1. Long-reach melee throw that comes back. Fells brush.',
    weapon: { kind: 'melee', swingTime: 0.55, reach: 2.6, contactTime: 0.42 },
    harvest: { bush: 4, hemp: 4, tree_oak: 2, tree_pine: 2, stump: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  fishing_rod: I({
    id: 'fishing_rod', name: 'Fishing Rod', icon: '🎣', max: 1, kind: 'tool', rarity: 'common', damage: 1,
    desc: '6 wood + 2 cloth. Face open water and press E to cast, then E again on the bite.',
  }),
  blowpipe: I({
    id: 'blowpipe', name: 'Blowpipe', icon: '🎋', max: 1, kind: 'weapon', rarity: 'rare', damage: 8,
    desc: 'Workbench 1. Silent ranged dart (hold LMB, release). Does not spook creatures.',
    weapon: { kind: 'bow', drawTime: 0.3, spread: 0.006, speed: 60, range: 70, recoil: 0.1, bowAmmo: 'dart' },
  }),
  pistol: I({
    id: 'pistol', name: 'Pistol', icon: '🔫', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 14, ammo: 'ammo_9',
    desc: 'Workbench 1. 9mm, semi-auto, 8-round mag. R reloads.',
    weapon: { kind: 'gun', auto: false, fireInterval: 0.18, magSize: 8, reloadTime: 1.6, spread: 0.012, speed: 380, range: 120, fullRange: 40, recoil: 0.55, zoom: 1.25, headshot: 1.3 },
  }),
  rifle: I({
    id: 'rifle', name: 'Rifle', icon: '🎯', max: 1, kind: 'weapon', rarity: 'rare', damage: 22, ammo: 'ammo_556',
    desc: 'Workbench 2. 5.56, full auto, 30-round mag. R reloads.',
    weapon: { kind: 'gun', auto: true, fireInterval: 0.09, magSize: 30, reloadTime: 2.6, spread: 0.016, speed: 850, range: 250, fullRange: 65, recoil: 0.35, zoom: 1.6, headshot: 1.5 },
  }),
  sniper: I({
    id: 'sniper', name: 'Sniper Rifle', icon: '🔭', max: 1, kind: 'weapon', rarity: 'epic', damage: 40, ammo: 'ammo_556',
    desc: 'Workbench 3. 5.56, semi-auto, 5-round mag. Long range, big zoom.',
    weapon: { kind: 'gun', auto: false, fireInterval: 1.1, magSize: 5, reloadTime: 2.8, spread: 0.004, speed: 1400, range: 400, fullRange: 150, recoil: 1.0, zoom: 3.0, headshot: 2.0 },
  }),
  shotgun: I({
    id: 'shotgun', name: 'Shotgun', icon: '💥', max: 1, kind: 'weapon', rarity: 'rare', damage: 28, ammo: 'ammo_12',
    desc: 'Workbench 2. 12 gauge, 2-shell tube, 9 pellets per shell. R reloads.',
    weapon: { kind: 'gun', auto: false, fireInterval: 0.85, magSize: 2, reloadTime: 1.2, pellets: 9, spread: 0.05, speed: 320, range: 60, fullRange: 25, recoil: 0.95, zoom: 1.3, headshot: 1.2 },
  }),

  // ---- melee tiers (CC0 Melee Weapons Pack) ----
  knife: I({
    id: 'knife', name: 'Combat Knife', icon: '🔪', max: 1, kind: 'weapon', rarity: 'common', damage: 8,
    desc: 'Workbench 1. Fast swing, short reach.',
    weapon: { kind: 'melee', swingTime: 0.38, reach: 1.7, contactTime: 0.42 },
  }),
  fireaxe: I({
    id: 'fireaxe', name: 'Fire Axe', icon: '🪓', max: 1, kind: 'weapon', rarity: 'uncommon', damage: 15,
    desc: 'Workbench 2. Heavy swing, fells trees.',
    weapon: { kind: 'melee', swingTime: 0.62, reach: 2.1, contactTime: 0.46 },
    harvest: { tree_oak: 3, tree_pine: 3, stump: 3, bush: 2, hemp: 2, barrel: 1, crate: 1, milcrate: 1, ammo: 1 },
  }),
  katana: I({
    id: 'katana', name: 'Katana', icon: '⚔️', max: 1, kind: 'weapon', rarity: 'rare', damage: 20,
    desc: 'Workbench 3. Fast swing, long reach.',
    weapon: { kind: 'melee', swingTime: 0.45, reach: 2.2, contactTime: 0.48 },
  }),
  battleaxe: I({
    id: 'battleaxe', name: 'Battle Axe', icon: '🪓', max: 1, kind: 'weapon', rarity: 'epic', damage: 24,
    desc: 'Workbench 3. Two-handed, brutal.',
    weapon: { kind: 'melee', swingTime: 0.75, reach: 2.3, contactTime: 0.5 },
  }),
  sledge: I({
    id: 'sledge', name: 'Sledgehammer', icon: '🔨', max: 1, kind: 'weapon', rarity: 'epic', damage: 28,
    desc: 'Workbench 3. Slowest swing, biggest hit.',
    weapon: { kind: 'melee', swingTime: 0.85, reach: 2.1, contactTime: 0.52 },
  }),

  // ---- gun tiers (CC0 Guns & Explosives pack) ----
  ak47: I({
    id: 'ak47', name: 'AK-47', icon: '🔫', max: 1, kind: 'weapon', rarity: 'rare', damage: 26, ammo: 'ammo_762',
    desc: 'Workbench 2. 7.62, full auto, 30-round mag. R reloads.',
    weapon: { kind: 'gun', auto: true, fireInterval: 0.1, magSize: 30, reloadTime: 2.7, spread: 0.015, speed: 700, range: 220, fullRange: 60, recoil: 0.5, zoom: 1.5, headshot: 1.5 },
  }),
  suomi: I({
    id: 'suomi', name: 'Suomi KP', icon: '🔫', max: 1, kind: 'weapon', rarity: 'epic', damage: 12, ammo: 'ammo_9',
    desc: 'Workbench 3. 9mm, 71-round drum, very fast. R reloads.',
    weapon: { kind: 'gun', auto: true, fireInterval: 0.055, magSize: 71, reloadTime: 3.0, spread: 0.022, speed: 480, range: 80, fullRange: 30, recoil: 0.18, zoom: 1.2, headshot: 1.4 },
  }),
  luger: I({
    id: 'luger', name: 'Luger', icon: '🔫', max: 1, kind: 'weapon', rarity: 'rare', damage: 20, ammo: 'ammo_9',
    desc: 'Workbench 3. 9mm, semi-auto, 8-round mag. R reloads.',
    weapon: { kind: 'gun', auto: false, fireInterval: 0.15, magSize: 8, reloadTime: 1.4, spread: 0.008, speed: 420, range: 140, fullRange: 40, recoil: 0.45, zoom: 1.35, headshot: 1.3 },
  }),
  // ---- blueprint rework additions (roadmap 1.1): SMG + rifle slots ----
  uzi: I({
    id: 'uzi', name: 'Uzi', icon: '🔫', max: 1, kind: 'weapon', rarity: 'rare', damage: 10, ammo: 'ammo_9',
    desc: 'Workbench 2. 9mm SMG, full auto, 32-round mag. Shreddes at close range. R reloads.',
    weapon: { kind: 'gun', auto: true, fireInterval: 0.075, magSize: 32, reloadTime: 2.2, spread: 0.02, speed: 450, range: 90, fullRange: 30, recoil: 0.2, zoom: 1.2, headshot: 1.4 },
  }),
  m16: I({
    id: 'm16', name: 'M16A2', icon: '🎯', max: 1, kind: 'weapon', rarity: 'epic', damage: 24, ammo: 'ammo_556',
    desc: 'Workbench 3. 5.56 rifle, full auto, 30-round mag. Hard-hitting mid-range. R reloads.',
    weapon: { kind: 'gun', auto: true, fireInterval: 0.1, magSize: 30, reloadTime: 2.7, spread: 0.014, speed: 900, range: 280, fullRange: 70, recoil: 0.4, zoom: 1.7, headshot: 1.5 },
  }),

  // ---- building ----
  campfire: I({ id: 'campfire', name: 'Campfire', icon: '🔥', max: 5, kind: 'building', rarity: 'common', placeable: 'campfire', desc: '100 wood. Warmth and light. Burns for 10 min.' }),
  saddle: I({ id: 'saddle', name: 'Horse Saddle', icon: '🐎', max: 5, kind: 'tool', rarity: 'uncommon', desc: 'Fit to a tamed horse: stand close and press E to ride. One saddle per horse.' }),
  snare_trap: I({ id: 'snare_trap', name: 'Snare Trap', icon: '🪤', max: 5, kind: 'building', rarity: 'common', placeable: 'snare_trap', desc: 'Right-click on open ground. Catches small animals that wander onto it. E collects the catch or packs it up.' }),
  workbench1: I({ id: 'workbench1', name: 'Workbench 1', icon: '🛠️', max: 3, kind: 'building', rarity: 'uncommon', placeable: 'workbench1', desc: '500 wood + 100 metal. Unlocks tier 1 crafting.' }),
  workbench2: I({ id: 'workbench2', name: 'Workbench 2', icon: '🛠️', max: 3, kind: 'building', rarity: 'rare', placeable: 'workbench2', desc: '1000 wood + 1000 metal + 50 scrap. Unlocks tier 2.' }),
  workbench3: I({ id: 'workbench3', name: 'Workbench 3', icon: '🛠️', max: 3, kind: 'building', rarity: 'epic', placeable: 'workbench3', desc: '2000 wood + 2000 metal + 100 scrap. Unlocks tier 3.' }),
  furnace: I({ id: 'furnace', name: 'Furnace', icon: '♨️', max: 5, kind: 'building', rarity: 'uncommon', placeable: 'furnace', desc: '200 stone + 100 wood. Smelts ore.' }),
  generator: I({ id: 'generator', name: 'Generator', icon: '⚡', max: 3, kind: 'building', rarity: 'rare', placeable: 'generator', desc: 'Workbench 2. Burns wood to halve base decay nearby. Right-click with wood to refuel.' }),
  recycler: I({ id: 'recycler', name: 'Recycler', icon: '♻️', max: 3, kind: 'building', rarity: 'rare', placeable: 'recycler', desc: 'Workbench 2. Turns scrap into metal fragments while fuelled. Right-click with wood to refuel.' }),
  battery: I({ id: 'battery', name: 'Battery', icon: '🔋', max: 3, kind: 'building', rarity: 'rare', placeable: 'battery', desc: 'Workbench 2. Stores generator power and covers brownouts when demand spikes.' }),
  wire: I({ id: 'wire', name: 'Wire', icon: '🔌', max: 100, kind: 'tool', rarity: 'common', desc: 'Workbench 1. Right-click two power structures to link them into one grid.' }),
  foundation: I({ id: 'foundation', name: 'Wood Foundation', icon: '🟫', max: 50, kind: 'building', rarity: 'common', placeable: 'foundation', desc: '100 wood. Base building.' }),
  wall: I({ id: 'wall', name: 'Wood Wall', icon: '🧱', max: 50, kind: 'building', rarity: 'common', placeable: 'wall', desc: '100 wood. Base building.' }),
  roof: I({ id: 'roof', name: 'Wood Roof', icon: '📐', max: 50, kind: 'building', rarity: 'common', placeable: 'roof', desc: '100 wood. Base building.' }),
  door: I({ id: 'door', name: 'Wood Door', icon: '🚪', max: 10, kind: 'building', rarity: 'common', placeable: 'door', desc: '300 wood. Base building.' }),
  storage_box: I({ id: 'storage_box', name: 'Wood Storage Box', icon: '📦', max: 10, kind: 'building', rarity: 'common', placeable: 'storage_box', desc: '100 wood. 18 slots of storage. E to open; shift-click moves stacks, Loot all / Deposit all.' }),
  sapling: I({ id: 'sapling', name: 'Sapling', icon: '🌱', max: 20, kind: 'building', rarity: 'common', placeable: 'sapling', desc: '10 wood + 1 cloth. Grows into a tree in 3 min.' }),
  crop_plot: I({ id: 'crop_plot', name: 'Crop Plot', icon: '🪴', max: 10, kind: 'building', rarity: 'common', placeable: 'crop_plot', desc: '50 wood + 20 stone. Plant seeds, harvest repeatedly.' }),
  cow_pen: I({ id: 'cow_pen', name: 'Cow Pen', icon: '🐄', max: 5, kind: 'building', rarity: 'uncommon', placeable: 'cow_pen', desc: '300 wood + 30 cloth. Feed for milk; breeds.' }),
  sheep_pen: I({ id: 'sheep_pen', name: 'Sheep Pen', icon: '🐑', max: 5, kind: 'building', rarity: 'uncommon', placeable: 'sheep_pen', desc: '300 wood + 30 cloth. Feed for wool; breeds.' }),
  torch: I({ id: 'torch', name: 'Torch', icon: '🕯️', max: 10, kind: 'tool', rarity: 'common', desc: '25 wood + 5 cloth. Light in the dark.' }),
  sleeping_bag: I({ id: 'sleeping_bag', name: 'Sleeping Bag', icon: '🛏️', max: 1, kind: 'building', rarity: 'rare', placeable: 'sleeping_bag', desc: '30 cloth. Right-click on open ground or a foundation. After a death you wake at your newest bag.' }),
};

export const item = (id: string): ItemDef => ITEMS[id];
