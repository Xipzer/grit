/**
 * Storage boxes and dropping, server side. Every move here is checked
 * against the authoritative counts: the client only says what it wants.
 *
 *  - boxView                  read a box in reach
 *  - boxPut  {item, count}    bag -> box, as much as fits
 *  - boxTake {item, count}    box -> bag, as much as fits
 *  - boxPutAll {items?}       "Deposit all": the given stacks (or the whole
 *                             bag), each as much as fits
 *  - boxTakeAll               "Loot all": everything that fits
 *  - boxLabel {label}         rename the box (its owner only)
 *
 * Capacity is a slot question, so both sides are packed into the same
 * Inventory the browser uses (bag 24 slots, box 18) before deciding.
 */
import { ITEMS } from '../../game/items.ts';
import { packBag } from './bag.ts';
import { addItem, removeItem, type SimPlayer } from './SimPlayer.ts';

import { BOX_SLOTS } from '../../game/storageBox.ts';

export { BOX_SLOTS };
export const BAG_SLOTS = 24;
/** How close a box must be to use it (metres, box centre to player). */
export const BOX_REACH = 3.5;
export const STORAGE_OPS = new Set(['boxView', 'boxPut', 'boxTake', 'boxPutAll', 'boxTakeAll', 'boxLabel']);

export type Counts = Record<string, number>;

export interface StorageResult {
  reason: string | null;
  /** Stacks that moved, [item, count]; box ops only. */
  moved: [string, number][];
}

/** How many of `id` fit into `counts` packed into `size` slots. */
export function roomIn(counts: Counts, size: number, id: string): number {
  const bag = packBag(counts, size);
  return bag ? bag.roomFor(id) : 0;
}

const known = (id: unknown): id is string => typeof id === 'string' && !!ITEMS[id];
const wholeCount = (n: unknown): number | null => {
  const v = Number(n);
  return Number.isInteger(v) && v >= 1 && v <= 10000 ? v : null;
};

function addTo(box: Counts, id: string, n: number): void {
  box[id] = (box[id] ?? 0) + n;
  if (box[id] <= 0) delete box[id];
}

/** Move up to `want` of `id` bag -> box. */
function put(p: SimPlayer, box: Counts, id: string, want: number): number {
  const n = Math.min(want, p.inventory[id] ?? 0, roomIn(box, BOX_SLOTS, id));
  if (n <= 0) return 0;
  removeItem(p, id, n);
  addTo(box, id, n);
  return n;
}

/** Move up to `want` of `id` box -> bag. */
function take(p: SimPlayer, box: Counts, id: string, want: number): number {
  const n = Math.min(want, box[id] ?? 0, roomIn(p.inventory, BAG_SLOTS, id));
  if (n <= 0) return 0;
  addTo(box, id, -n);
  addItem(p, id, n);
  return n;
}

/**
 * Apply one storage op to player `p` and box contents `box` (mutated).
 * The caller has already checked the box exists and is in reach.
 */
export function storageIntent(p: SimPlayer, box: Counts, op: string, payload: Record<string, unknown>): StorageResult {
  const moved: [string, number][] = [];
  const done = (reason: string | null): StorageResult => ({ reason, moved });
  if (p.dead) return done('Cannot use storage while dead');
  switch (op) {
    case 'boxView':
      return done(null);
    case 'boxPut':
    case 'boxTake': {
      const item = payload.item;
      const count = wholeCount(payload.count);
      if (!known(item)) return done('Unknown item');
      if (count === null) return done('Bad count');
      if (op === 'boxPut' && (p.inventory[item] ?? 0) < count) return done('Not enough items');
      if (op === 'boxTake' && (box[item] ?? 0) < count) return done('Not in the box');
      const n = op === 'boxPut' ? put(p, box, item, count) : take(p, box, item, count);
      if (n > 0) moved.push([item, n]);
      return done(n > 0 ? null : op === 'boxPut' ? 'Box is full' : 'Inventory full');
    }
    case 'boxPutAll': {
      // The client names the stacks (its backpack, so the hotbar stays put);
      // the server only ever moves what the player owns.
      let wanted: Counts;
      if (payload.items && typeof payload.items === 'object') {
        wanted = {};
        for (const [id, v] of Object.entries(payload.items as Record<string, unknown>)) {
          const n = wholeCount(v);
          if (!known(id) || n === null) return done('Bad stack list');
          wanted[id] = n;
        }
        if (Object.keys(wanted).length > 48) return done('Bad stack list');
      } else {
        wanted = { ...p.inventory };
      }
      for (const [id, n] of Object.entries(wanted)) {
        const k = put(p, box, id, n);
        if (k > 0) moved.push([id, k]);
      }
      const owned = Object.keys(wanted).some((id) => (p.inventory[id] ?? 0) > 0 || moved.some(([m]) => m === id));
      if (!owned) return done(Object.keys(wanted).length ? 'Nothing to deposit' : null);
      return done(moved.length ? null : 'Box is full');
    }
    case 'boxTakeAll': {
      for (const [id, n] of Object.entries({ ...box })) {
        const k = take(p, box, id, n);
        if (k > 0) moved.push([id, k]);
      }
      const any = Object.keys(box).length + moved.length > 0;
      return done(moved.length || !any ? null : 'Inventory full');
    }
    default:
      return done(`Unknown storage op ${op}`);
  }
}

/** Validate a drop request; returns [item, count] or the refusal reason. */
export function parseDrop(p: SimPlayer, payload: Record<string, unknown>): [string, number] | string {
  if (p.dead) return 'Cannot drop while dead';
  const item = payload.item;
  const count = wholeCount(payload.count);
  if (!known(item)) return 'Unknown item';
  if (count === null) return 'Bad count';
  if ((p.inventory[item] ?? 0) < count) return 'Not enough items';
  return [item, count];
}
