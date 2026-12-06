import { recipeById, SMELT_BATCH_LIMIT } from '../../game/recipes.ts';
import { ITEMS } from '../../game/items.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

/** The network action carries intent only. The recipe table and live hull of
 * the furnace (including its height) are read on the server at commit time. */
export function smelt(p: SimPlayer, world: SimWorld, recipeId: unknown, batches: unknown, upTo = false) {
  if (p.dead) return { reason: 'Cannot smelt while dead', produced: 0 };
  const recipe = typeof recipeId === 'string' && recipeById(recipeId);
  if (!recipe || !recipe.smelt) return { reason: 'Not a furnace recipe', produced: 0 };
  if (typeof batches !== 'number' || !Number.isSafeInteger(batches) || batches < 1 || batches > SMELT_BATCH_LIMIT) {
    return { reason: `Choose 1 to ${SMELT_BATCH_LIMIT} batches`, produced: 0 };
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
  // Up-to mode mirrors successive single smelts: keep only complete units
  // and stop at the first that won't fit. Exact requests commit all or none.
  const step = upTo ? 1 : batches;
  let accepted = p.inventory, produced = 0, reason = 'Not enough ore';
  for (; produced < batches; produced += step) {
    if (costs.some(([id, n]) => (accepted[id] ?? 0) < n * step)) break;
    const next = { ...accepted };
    for (const [id, n] of costs) {
      next[id] -= n * step;
      if (!next[id]) delete next[id];
    }
    // Dedicated furnaces are unpowered until authority includes the power grid.
    next[recipe.id] = (next[recipe.id] ?? 0) + step;
    const slots = Object.entries(next).reduce((used, [id, n]) => used + Math.ceil(n / ITEMS[id].max), 0);
    if (!(slots <= 24)) { reason = 'Inventory full'; break; }
    accepted = next;
  }
  if (!produced) return { reason, produced: 0 };
  p.inventory = accepted;
  p.inventoryRevision++;
  return { reason: null, produced };
}
