/** Slot packing for the server's count inventory.
 *
 * Dedicated inventories are `{ item: count }`. Capacity, stack limits and
 * "does this whole yield fit" are slot questions, so transactions pack the
 * counts into the same Inventory the browser uses, plan there, and unpack
 * the committed result back to counts.
 */
import { Inventory, type InventorySave } from '../../game/Inventory.ts';

/** Pack counts into `size` slots, or null when they cannot be represented. */
export function packBag(counts: Record<string, number>, size = 24): Inventory | null {
  const bag = new Inventory(size);
  for (const [id, n] of Object.entries(counts)) {
    if (bag.add(id, n) !== 0) return null;
  }
  return bag;
}

/** Flatten a slot bag back to counts (slot identity is not persisted). */
export function unpackBag(save: InventorySave): Record<string, number> {
  const counts: Record<string, number> = {};
  save.slots.forEach((id, i) => {
    if (id !== null) counts[id] = (counts[id] ?? 0) + save.counts[i];
  });
  return counts;
}
