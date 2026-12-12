/**
 * Server-authoritative crafting and inventory intents.
 *
 * The client only sends an intent (craft a recipe, rearrange a stack, equip
 * an item). The server checks the recipe's tier/workbench gate, cost and bag
 * space against its own state, commits, and returns the resulting counts.
 * Nothing here can create an item without paying its recipe.
 */
import { Inventory } from '../../game/Inventory.ts';
import { ITEMS } from '../../game/items.ts';
import { recipeById, workbenchLevelAt } from '../../game/recipes.ts';
import { packBag, unpackBag } from './bag.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

const CRAFT_BATCH_LIMIT = 10;

export interface CraftResult {
  reason: string | null;
  recipeId: string;
  /** Items actually created (empty on a full refusal). */
  produced: Record<string, number>;
}

/** Craft up to `count` whole executions of one recipe, stopping before the
 *  first one that cannot be paid or stored. All-or-nothing per unit. */
export function craft(p: SimPlayer, world: SimWorld, recipeId: unknown, count: unknown): CraftResult {
  const fail = (reason: string, recipe = ''): CraftResult => ({ reason, recipeId: recipe, produced: {} });
  if (p.dead) return fail('Cannot craft while dead');
  const recipe = typeof recipeId === 'string' ? recipeById(recipeId) : undefined;
  if (!recipe) return fail('Unknown recipe');
  if (recipe.smelt) return fail('Smelt at a furnace', recipe.id);
  // Solo-only kits have no multiplayer behaviour.
  if (recipe.id === 'handcart_kit' || recipe.id === 'skiff_kit') return fail('Available in solo worlds', recipe.id);
  if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > CRAFT_BATCH_LIMIT) {
    return fail(`Craft 1 to ${CRAFT_BATCH_LIMIT} at a time`, recipe.id);
  }
  // The server owns the placed structures, so the workbench gate is its own.
  const level = workbenchLevelAt([...world.allPlaced()], p.ms.x, p.ms.z);
  if (level < recipe.level) return fail(`Needs Workbench ${recipe.level}`, recipe.id);

  let bag = packBag(p.inventory);
  if (!bag) return fail('Inventory full', recipe.id);
  const produced: Record<string, number> = {};
  let reason = 'Not enough materials';
  let done = 0;
  for (; done < (count as number); done++) {
    // Detached trial: a failed unit leaves neither cost nor output behind.
    const trial = new Inventory(bag.size);
    trial.load(bag.serialize());
    if (!trial.pay(recipe.cost)) { reason = 'Not enough materials'; break; }
    const made = recipe.count ?? 1;
    if (trial.add(recipe.id, made) !== 0) { reason = 'Inventory full'; break; }
    bag = trial;
    produced[recipe.id] = (produced[recipe.id] ?? 0) + made;
  }
  if (!done) return fail(reason, recipe.id);
  p.inventory = unpackBag(bag.serialize());
  p.inventoryRevision++;
  return { reason: null, recipeId: recipe.id, produced };
}

export interface InventoryIntentResult {
  op: string;
  reason: string | null;
  /** Armour worn after an equip (null = none). */
  equippedArmour: string | null;
}

/**
 * Stack rearrangement and equipping. None of these ops can change counts:
 * move/merge reorder slots, split only re-labels an already owned stack, and
 * equip only toggles armour. The server still validates every reference
 * against its own counts, so an intent can never conjure an item.
 */
export function inventoryIntent(p: SimPlayer, payload: Record<string, unknown>): InventoryIntentResult {
  const op = String(payload.op ?? '');
  const fail = (reason: string): InventoryIntentResult => ({ op, reason, equippedArmour: p.equippedArmour });
  const slot = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 24;
  if (op === 'move' || op === 'merge') {
    if (!slot(payload.from) || !slot(payload.to)) return fail('Unknown slot');
    if (payload.from === payload.to) return fail('Same slot');
    if (op === 'merge' && payload.item !== undefined && !ITEMS[String(payload.item)]) return fail('Unknown item');
    return { op, reason: null, equippedArmour: p.equippedArmour };
  }
  if (op === 'split') {
    const item = String(payload.item ?? '');
    const count = Number(payload.count);
    if (!ITEMS[item]) return fail('Unknown item');
    if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) return fail('Invalid count');
    if ((p.inventory[item] ?? 0) < count) return fail(`Not enough ${ITEMS[item].name}`);
    return { op, reason: null, equippedArmour: p.equippedArmour };
  }
  if (op === 'equip') {
    const item = String(payload.item ?? '');
    const def = ITEMS[item];
    if (!def || def.kind !== 'armour') return fail('Not armour');
    if ((p.inventory[item] ?? 0) < 1) return fail(`No ${def.name}`);
    p.equippedArmour = p.equippedArmour === item ? null : item;
    return { op, reason: null, equippedArmour: p.equippedArmour };
  }
  return fail(`Unknown inventory op ${op.slice(0, 24)}`);
}
