import { recipeById } from '../../game/recipes.ts';
import { ITEMS } from '../../game/items.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

/** The network action carries intent only. The recipe table and live hull of
 * the furnace (including its height) are read on the server at commit time. */
export function smelt(p: SimPlayer, world: SimWorld, recipeId: unknown, batches: unknown) {
  if (p.dead) return { reason: 'Cannot smelt while dead', produced: 0 };
  const recipe = typeof recipeId === 'string' && recipeById(recipeId);
  if (!recipe || !recipe.smelt) return { reason: 'Not a furnace recipe', produced: 0 };
  if (typeof batches !== 'number' || !Number.isSafeInteger(batches) || batches < 1 || batches > 100) {
    return { reason: 'Choose 1 to 100 batches', produced: 0 };
  }
  let inReach = false;
  for (const f of world.allPlaced()) {
    if (f.type === 'furnace' && f.hp > 0 && Math.hypot(f.x + 0.5 - p.ms.x, f.y - p.ms.y, f.z + 0.5 - p.ms.z) <= 8) {
      inReach = true;
      break;
    }
  }
  if (!inReach) return { reason: 'Stand next to a furnace', produced: 0 };
  const costs = Object.entries(recipe.cost);
  for (const [id, n] of costs) {
    if ((p.inventory[id] ?? 0) < n * batches) return { reason: 'Not enough ore', produced: 0 };
  }
  // Dedicated furnaces are unpowered until authority includes the power grid.
  const produced = batches;
  // The server bag has counts rather than a visual slot order. Pack each
  // item into canonical stacks *after* payment, then commit exactly once.
  const next = { ...p.inventory };
  for (const [id, n] of costs) {
    next[id] -= n * batches;
    if (!next[id]) delete next[id];
  }
  next[recipe.id] = (next[recipe.id] ?? 0) + produced;
  const slots = Object.entries(next).reduce((used, [id, n]) => used + Math.ceil(n / ITEMS[id].max), 0);
  if (slots > 24) return { reason: 'Inventory full', produced: 0 };
  p.inventory = next;
  p.inventoryRevision++;
  return { reason: null, produced };
}
