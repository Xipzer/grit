import { recipeById, SMELT_BATCH_LIMIT } from '../../game/recipes.ts';
import { Inventory } from '../../game/Inventory.ts';
import { planSmelt } from '../../game/smelting.ts';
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
  // Dedicated inventories are counts. Pack the server's own counts into
  // survival slots; refuse an overfull bag rather than silently truncating it.
  const bag = new Inventory(24);
  for (const [id, n] of Object.entries(p.inventory)) {
    if (bag.add(id, n) !== 0) return { reason: 'Inventory full', produced: 0 };
  }
  const plan = planSmelt(bag.serialize(), recipe, batches, nearest.powered === true ? 2 : 1);
  if (plan.reason !== null) return { reason: plan.reason, produced: 0 };
  const counts: Record<string, number> = {};
  plan.nextBag.slots.forEach((id, i) => {
    if (id !== null) counts[id] = (counts[id] ?? 0) + plan.nextBag.counts[i];
  });
  p.inventory = counts;
  p.inventoryRevision++;
  return { reason: null, produced: plan.produced };
}
