import { ITEMS, rarityOf } from './items';

/** Wearable armour sets, strongest last. One is worn at a time. */
export const ARMOUR_IDS = ['hide_vest', 'bone_armour', 'metal_armour'] as const;
export type Armour = (typeof ARMOUR_IDS)[number] | null;
const isArmour = (id: string | null | undefined): id is Exclude<Armour, null> =>
  !!id && (ARMOUR_IDS as readonly string[]).includes(id);
export interface InventorySave {
  slots: (string | null)[];
  counts: number[];
  selected: number;
  equippedArmour?: Armour; // absent in older saves
}

/**
 * Slot inventory: 6 hotbar + the rest backpack (24 slots in survival,
 * 48 in sandbox). Slots hold an item id; counts are parallel.
 */
export class Inventory {
  readonly size: number;
  readonly hotbar = 6;
  slots: (string | null)[];
  counts: number[];
  selected = 0;
  private worn: Armour = null;
  get equippedArmour(): Armour { return this.worn; }

  /** Wear the selected armour (swapping), or take the worn one off. */
  toggleArmour(): void {
    const sel = this.selectedId();
    if (!isArmour(sel) || !this.has(sel)) return;
    this.worn = this.worn === sel ? null : sel;
    this.emit();
  }
  onChange: (() => void) | null = null;

  constructor(size = 24) {
    this.size = size;
    this.slots = new Array(size).fill(null);
    this.counts = new Array(size).fill(0);
  }

  private emit(): void {
    this.onChange?.();
  }

  count(id: string): number {
    let n = 0;
    for (let i = 0; i < this.size; i++) if (this.slots[i] === id) n += this.counts[i];
    return n;
  }

  has(id: string, n = 1): boolean {
    return this.count(id) >= n;
  }

  /** Add n of an item; returns the number that did not fit. */
  add(id: string, n: number): number {
    const def = ITEMS[id];
    if (!def) return n;
    let left = n;
    // stack onto existing first
    for (let i = 0; i < this.size && left > 0; i++) {
      if (this.slots[i] !== id) continue;
      const room = def.max - this.counts[i];
      const take = Math.min(room, left);
      this.counts[i] += take;
      left -= take;
    }
    // then free slots
    for (let i = 0; i < this.size && left > 0; i++) {
      if (this.slots[i] !== null) continue;
      const take = Math.min(def.max, left);
      this.slots[i] = id;
      this.counts[i] = take;
      left -= take;
    }
    this.emit();
    return left;
  }

  /** Remove n of an item; returns the number actually removed. */
  remove(id: string, n: number): number {
    let left = n;
    for (let i = 0; i < this.size && left > 0; i++) {
      if (this.slots[i] !== id) continue;
      const take = Math.min(this.counts[i], left);
      this.counts[i] -= take;
      left -= take;
      if (this.counts[i] <= 0) {
        this.slots[i] = null;
        this.counts[i] = 0;
      }
    }
    if (id === this.worn && !this.has(id)) this.worn = null;
    this.emit();
    return n - left;
  }

  /** Pay a cost map; true when the whole cost was paid. */
  pay(cost: Record<string, number>): boolean {
    for (const [id, n] of Object.entries(cost)) {
      if (!this.has(id, n)) return false;
    }
    for (const [id, n] of Object.entries(cost)) this.remove(id, n);
    return true;
  }

  selectedId(): string | null {
    return this.slots[this.selected];
  }

  /** Whole-stack transfers must be all-or-nothing, unlike ordinary pickups. */
  canFit(id: string, n: number): boolean {
    const max = ITEMS[id]?.max;
    if (!max) return false;
    let room = 0;
    for (let i = 0; i < this.size; i++) {
      if (this.slots[i] === null) room += max;
      else if (this.slots[i] === id) room += max - this.counts[i];
      if (room >= n) return true;
    }
    return false;
  }

  takeSelectedStack(): void {
    this.slots[this.selected] = null;
    this.counts[this.selected] = 0;
    this.emit();
  }

  setSelected(i: number): void {
    if (i < 0 || i >= this.hotbar) return;
    this.selected = i;
    this.emit();
  }

  /** Swap two slots (used by the inventory UI). */
  swap(a: number, b: number): void {
    if (a === b || a < 0 || b < 0 || a >= this.size || b >= this.size) return;
    const s = this.slots[a];
    const c = this.counts[a];
    this.slots[a] = this.slots[b];
    this.counts[a] = this.counts[b];
    this.slots[b] = s;
    this.counts[b] = c;
    this.emit();
  }

  /**
   * Tidy the backpack (slots after the hotbar): merge duplicate stacks and
   * order them rarest first, then by name. The hotbar is the player's own
   * quick-row and keeps its order; the equipped stack is untouched.
   */
  sortBag(): void {
    const start = this.hotbar;
    const totals = new Map<string, number>();
    for (let i = start; i < this.size; i++) {
      const id = this.slots[i];
      if (id) totals.set(id, (totals.get(id) ?? 0) + this.counts[i]);
    }
    const rank: Record<string, number> = { common: 0, uncommon: 1, rare: 2, epic: 3 };
    const order = [...totals.keys()].sort((a, b) => {
      const r = (rank[rarityOf(b)] ?? 0) - (rank[rarityOf(a)] ?? 0);
      if (r !== 0) return r;
      const na = ITEMS[a]?.name ?? a;
      const nb = ITEMS[b]?.name ?? b;
      return na.localeCompare(nb) || a.localeCompare(b);
    });
    let i = start;
    for (const id of order) {
      let left = totals.get(id)!;
      const max = ITEMS[id]?.max ?? 1;
      while (left > 0 && i < this.size) {
        const take = Math.min(max, left);
        this.slots[i] = id;
        this.counts[i] = take;
        left -= take;
        i++;
      }
    }
    for (; i < this.size; i++) {
      this.slots[i] = null;
      this.counts[i] = 0;
    }
    this.emit();
  }

  serialize(): InventorySave {
    return { slots: [...this.slots], counts: [...this.counts], selected: this.selected, equippedArmour: this.worn };
  }

  load(data: InventorySave): void {
    if (!Array.isArray(data.slots) || data.slots.length !== this.size) return;
    for (let i = 0; i < this.size; i++) {
      const id = data.slots[i];
      if (id === null || !ITEMS[id]) {
        this.slots[i] = null;
        this.counts[i] = 0;
      } else {
        this.slots[i] = id;
        this.counts[i] = Math.max(0, Math.min(ITEMS[id].max, data.counts[i] ?? 0));
      }
    }
    this.selected = Math.max(0, Math.min(this.hotbar - 1, data.selected ?? 0));
    this.worn = isArmour(data.equippedArmour) && this.has(data.equippedArmour) ? data.equippedArmour : null;
    this.emit();
  }

  /** Set the worn armour (a server ack decides it in dedicated sessions). */
  setWorn(item: Armour): void {
    this.worn = item;
    this.emit();
  }

  /**
   * Reconcile this slot bag with authoritative counts: keep matching stacks
   * in place, trim excess, and add what is missing into free space. Used by a
   * dedicated client to mirror the server's inventory after a receipt.
   */
  applyCounts(counts: Record<string, number>): void {
    const want: Record<string, number> = { ...counts };
    for (let i = 0; i < this.size; i++) {
      const id = this.slots[i];
      if (!id) continue;
      const keep = Math.min(this.counts[i], want[id] ?? 0);
      if (keep <= 0) {
        this.slots[i] = null;
        this.counts[i] = 0;
      } else {
        this.counts[i] = keep;
        want[id] -= keep;
      }
    }
    for (const [id, n] of Object.entries(want)) if (n > 0) this.add(id, n);
    if (this.worn && !this.has(this.worn)) this.worn = null;
    this.emit();
  }
}
