/**
 * What eating or using a consumable restores.
 *
 * One table for the browser and the dedicated server, so the solo path and
 * the server receipt can never disagree on the numbers. Medical items are
 * listed separately because their effect depends on the wound, not on food.
 */
import { COOK_BY_ID } from './cooking.ts';

export interface ConsumeEffect {
  hunger?: number;
  thirst?: number;
  health?: number;
}

/** Plain food items; campfire meals come from `COOK_BY_ID`. */
export const CONSUME_FOOD: Readonly<Record<string, ConsumeEffect>> = {
  food: { hunger: 40, health: 5 },
  meat: { hunger: 15 },
  cooked_meat: { hunger: 60, health: 10 },
  milk: { hunger: 10, thirst: 25, health: 5 },
};

/** Medical items: they clear a wound instead of feeding. `heal` is the
 *  health restored, `heavy` whether it can close a heavy wound. */
export const MEDICAL: Readonly<Record<string, { heal: number; heavy: boolean }>> = {
  bandage: { heal: 0, heavy: false },
  gel_salve: { heal: 15, heavy: false },
  medical_kit: { heal: 40, heavy: true },
};
export const MEDICAL_ITEMS: ReadonlySet<string> = new Set(Object.keys(MEDICAL));

/** Effect of eating `id`, or null when it is not food. */
export function consumeEffect(id: string): ConsumeEffect | null {
  const plain = CONSUME_FOOD[id];
  if (plain) return plain;
  const cooked = COOK_BY_ID.get(id);
  return cooked ? { hunger: cooked.hunger, health: cooked.health, thirst: cooked.thirst } : null;
}

/** Anything the consume action accepts (food and medical items). */
export function isConsumable(id: string): boolean {
  return MEDICAL_ITEMS.has(id) || consumeEffect(id) !== null;
}
