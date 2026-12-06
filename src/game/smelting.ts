import { Inventory, type InventorySave } from './Inventory.ts';
import { SMELT_BATCH_LIMIT, type Recipe } from './recipes.ts';

export interface SmeltPlan {
  acceptedUnits: number;
  produced: number;
  reason: string | null;
  nextBag: InventorySave;
}

/** Calculate a whole-unit prefix on detached slots. The caller owns the
 * furnace, determines its yield and commits nextBag once on success. */
export function planSmelt(bag: InventorySave, recipe: Recipe, requestedUnits: number, yieldPerUnit: 1 | 2): SmeltPlan {
  let nextBag = bag;
  let acceptedUnits = 0;
  if (!recipe.smelt || !Number.isSafeInteger(requestedUnits) || requestedUnits < 1 || requestedUnits > SMELT_BATCH_LIMIT) {
    return { acceptedUnits, produced: 0, reason: 'Invalid smelt request', nextBag };
  }

  const trial = new Inventory(bag.slots.length);
  trial.load(bag);
  let reason = 'Not enough materials';
  while (acceptedUnits < requestedUnits && trial.pay(recipe.cost)) {
    if (trial.add(recipe.id, yieldPerUnit) !== 0) { reason = 'Inventory full'; break; }
    // add() may partially fill a stack. Only checkpoint after the entire
    // yield fits, so the failed unit spends no ore and produces no output.
    nextBag = trial.serialize();
    acceptedUnits++;
  }
  return { acceptedUnits, produced: acceptedUnits * yieldPerUnit, reason: acceptedUnits ? null : reason, nextBag };
}
