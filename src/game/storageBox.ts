/**
 * Storage box helpers shared by the browser and the dedicated server:
 * player labels and the contents summary shown on the crosshair hint and
 * the panel's fill warning.
 */
import { Inventory } from './Inventory';

export const BOX_SLOTS = 18;
export const BOX_LABEL_MAX = 24;
/** Slots used at which the panel starts warning (amber); full is red. */
export const BOX_NEAR_FULL = BOX_SLOTS - 3;

/**
 * Clean a player-typed box label: printable text only, no markup
 * characters, spaces collapsed, at most BOX_LABEL_MAX characters.
 * Returns '' to clear the label, or null when it is not a string.
 */
export function sanitizeBoxLabel(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const clean = raw
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f<>&"'`\\]/g, '')
    .replace(/ +/g, ' ')
    .trim();
  return [...clean].slice(0, BOX_LABEL_MAX).join('').trim();
}

/** What the crosshair hint shows about a box's contents. */
export interface BoxPreview {
  used: number;
  size: number;
  full: boolean;
  /** Largest stacks first, at most `limit`. */
  items: [string, number][];
  /** How many more item kinds are not listed. */
  more: number;
}

/** Summarise box contents given as counts (online) or slots (solo). */
export function boxPreview(
  contents: Record<string, number> | { slots: (string | null)[]; counts: number[] },
  limit = 3,
): BoxPreview {
  const totals: Record<string, number> = {};
  let used: number;
  if (Array.isArray(contents.slots)) {
    const { slots, counts } = contents as { slots: (string | null)[]; counts: number[] };
    used = 0;
    slots.forEach((id, i) => {
      if (!id) return;
      used++;
      totals[id] = (totals[id] ?? 0) + (counts[i] ?? 0);
    });
  } else {
    const counts = contents as Record<string, number>;
    const inv = new Inventory(BOX_SLOTS);
    for (const [id, n] of Object.entries(counts)) {
      if (n > 0) { inv.add(id, n); totals[id] = n; }
    }
    used = inv.slots.filter(Boolean).length;
  }
  const sorted = Object.entries(totals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    used, size: BOX_SLOTS, full: used >= BOX_SLOTS,
    items: sorted.slice(0, limit), more: Math.max(0, sorted.length - limit),
  };
}

/**
 * Bookkeeping for quiet box looks: the crosshair preview asks the server
 * what a box holds at most once per `every` ms per box, and the answers to
 * those looks must not toast (a refusal just means "walked out of reach").
 */
export class BoxPeeks {
  private last = new Map<number, number>();
  private pending = new Set<number>();

  constructor(readonly every = 1500) {}

  /** Is a fresh look at `box` allowed now? Marks it as looked at. */
  due(box: number, now: number): boolean {
    if (now - (this.last.get(box) ?? -Infinity) < this.every) return false;
    this.last.set(box, now);
    return true;
  }

  track(actionId: number): void {
    this.pending.add(actionId);
  }

  /** Was this receipt the answer to a quiet look? (Forgets it.) */
  settle(actionId: number): boolean {
    return this.pending.delete(actionId);
  }
}
