/**
 * Campfire cooking (roadmap Phase 3 survival depth): raw ingredients become
 * real meals, and the recipes map what the early and mid game actually
 * yields (creature meat, canned food, farmed wheat, cow milk, fish meat).
 * A cook needs a lit campfire within reach; the campfire panel (E on the
 * fire) lists the recipes, and the old E-on-held-meat shortcut still roasts
 * plain meat.
 */

/** One campfire recipe: the raw inputs and what eating the meal restores. */
export interface CookRecipe {
  id: string;
  cost: Record<string, number>;
  /** Hunger / health / thirst restored on eating the result. */
  hunger: number;
  health: number;
  thirst?: number;
}

export const COOK_RECIPES: CookRecipe[] = [
  // Plain roast: the original shortcut, kept as a panel entry.
  { id: 'cooked_meat', cost: { meat: 1 }, hunger: 60, health: 10 },
  // Seared fish: meat plus a scrap turns into a light, thirst-quenching meal.
  { id: 'grilled_fish', cost: { meat: 1, scrap: 1 }, hunger: 35, health: 5, thirst: 5 },
  // Hearty stew: every early food in one pot, the best meal before cans.
  { id: 'hearty_stew', cost: { meat: 2, food: 1, wheat: 2 }, hunger: 90, health: 25, thirst: 10 },
  // Fried eggs: two eggs from chicks and birds, a quick early snack.
  { id: 'fried_eggs', cost: { egg: 2 }, hunger: 30, health: 6 },
  // Sweet porridge: farmed wheat and cow milk, a slow sustain meal.
  { id: 'porridge', cost: { wheat: 3, milk: 1 }, hunger: 55, health: 8, thirst: 10 },
];

export const COOK_BY_ID: ReadonlyMap<string, CookRecipe> = new Map(COOK_RECIPES.map((r) => [r.id, r]));

/** Recipes the bag can pay for right now (the fire is checked separately). */
export function cookable(count: (id: string) => number): CookRecipe[] {
  return COOK_RECIPES.filter((r) => Object.entries(r.cost).every(([id, n]) => count(id) >= n));
}
