import { recipeById, SMELT_BATCH_LIMIT } from '../../game/recipes.ts';
import { ITEMS } from '../../game/items.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimPlaced, SimWorld } from './SimWorld.ts';

/** `batches` counts input units; `produced` counts output items. */
export function smelt(p: SimPlayer, world: SimWorld, recipeId: unknown, batches: unknown) {
  if (p.dead) return { reason: 'Cannot smelt while dead', produced: 0 };
  const recipe = typeof recipeId === 'string' && recipeById(recipeId);
  if (!recipe || !recipe.smelt || recipe.level !== 0 || (recipe.id !== 'metal_fragment' && recipe.id !== 'sulfur')) {
    return { reason: 'Not a furnace recipe', produced: 0 };
  }
  if (typeof batches !== 'number' || !Number.isSafeInteger(batches) || batches < 1 || batches > SMELT_BATCH_LIMIT) {
    return { reason: `Choose 1 to ${SMELT_BATCH_LIMIT} batches`, produced: 0 };
  }
  let nearest: SimPlaced | undefined;
  let reach = 8;
  for (const f of world.allPlaced()) {
    if (f.type !== 'furnace' || f.hp <= 0) continue;
    const distance = Math.hypot(f.x - p.ms.x, f.z - p.ms.z);
    if (distance <= reach) { nearest = f; reach = distance; }
  }
  if (!nearest) return { reason: 'Stand next to a furnace', produced: 0 };
  const costs = Object.entries(recipe.cost);
  const yieldPerUnit = nearest.powered === true ? 2 : 1;
  let accepted = p.inventory, units = 0, reason = 'Not enough ore';
  for (; units < batches; units++) {
    if (costs.some(([id, n]) => (accepted[id] ?? 0) < n)) break;
    const next = { ...accepted };
    for (const [id, n] of costs) {
      next[id] -= n;
      if (!next[id]) delete next[id];
    }
    next[recipe.id] = (next[recipe.id] ?? 0) + yieldPerUnit;
    const slots = Object.entries(next).reduce((used, [id, n]) => used + Math.ceil(n / ITEMS[id].max), 0);
    if (!(slots <= 24)) { reason = 'Inventory full'; break; }
    accepted = next;
  }
  if (!units) return { reason, produced: 0 };
  p.inventory = accepted;
  p.inventoryRevision++;
  return { reason: null, produced: units * yieldPerUnit };
}
