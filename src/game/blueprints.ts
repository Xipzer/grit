import { Inventory } from './Inventory';

/**
 * Blueprint research tree (roadmap 1.1, the "Printed and Polished" rework).
 *
 * Fragment -> Page -> Book:
 *  - `fragment` is a research material that drops from loot and creatures.
 *  - Each tier has a BLUEPRINT: a set of pages. Researching one page costs
 *    materials and real time at a workbench (the research station); the
 *    finished page is an inventory item. Loot can hand out pages and books
 *    directly (skip-ahead).
 *  - Combining a blueprint's full page set at a workbench (a normal recipe)
 *    grants the BOOK. The book is a permanent unlock: crafting a tier-N
 *    recipe requires the tier-N book. Loot can skip ahead, crafting cannot —
 *    the book is always the gate.
 *
 * The tree is linear (bp1 -> bp2 -> bp3): researching tier N's pages
 * requires tier N-1's book.
 */

export interface BlueprintDef {
  /** Stable id: 'bp1' | 'bp2' | 'bp3'. */
  id: string;
  /** Item id of the page this blueprint produces. */
  page: string;
  /** Item id of the book the full page set combines into. */
  book: string;
  /** Display name. */
  name: string;
  /** Pages the book requires. */
  pages: number;
  /** Materials consumed per page researched. */
  pageCost: Record<string, number>;
  /** Real seconds of research per page (at a workbench). */
  pageTime: number;
  /** Previous blueprint id (the tree edge), or null for the root. */
  requires: string | null;
}

export const BLUEPRINTS: BlueprintDef[] = [
  {
    id: 'bp1',
    page: 'page_1',
    book: 'book_1',
    name: 'Tier 1 Blueprint',
    pages: 2,
    pageCost: { fragment: 8, wood: 200 },
    pageTime: 45,
    requires: null,
  },
  {
    id: 'bp2',
    page: 'page_2',
    book: 'book_2',
    name: 'Tier 2 Blueprint',
    pages: 3,
    pageCost: { fragment: 20, metal_fragment: 150, scrap: 8 },
    pageTime: 150,
    requires: 'bp1',
  },
  {
    id: 'bp3',
    page: 'page_3',
    book: 'book_3',
    name: 'Tier 3 Blueprint',
    pages: 4,
    pageCost: { fragment: 40, metal_fragment: 400, scrap: 25, dna: 2 },
    pageTime: 360,
    requires: 'bp2',
  },
];

export const blueprintById = (id: string): BlueprintDef | undefined =>
  BLUEPRINTS.find((b) => b.id === id);

/** Blueprint that gates a crafting tier (1..3), or undefined. */
export const blueprintForTier = (tier: number): BlueprintDef | undefined =>
  BLUEPRINTS[tier - 1];

/** Blueprint whose book item is `id` (loot skip-ahead), or undefined. */
export const bookForItem = (id: string): BlueprintDef | undefined =>
  BLUEPRINTS.find((b) => b.book === id);

export interface ResearchSave {
  active: string | null;
  progress: number;
  books: string[];
}

/**
 * Per-player research state: one active research at a time (a page of some
 * blueprint), its progress in seconds, and the set of researched books.
 * Pages themselves live in the inventory (loot and research grant the same
 * items); the book set is permanent knowledge, so it is saved separately —
 * a lost book item never locks a tier again.
 */
export class Research {
  /** Blueprint id being researched, or null. */
  active: string | null = null;
  /** Seconds of the active research completed. */
  progress = 0;
  private books = new Set<string>();
  onChange: (() => void) | null = null;

  hasBook(id: string): boolean {
    return this.books.has(id);
  }

  bookList(): string[] {
    return [...this.books];
  }

  /** Pages the player holds for a blueprint (capped at the page count). */
  pagesHeld(bp: BlueprintDef, inv: Inventory): number {
    return Math.min(bp.pages, inv.count(bp.page));
  }

  /** Why research of the next page is (not) possible. */
  canResearch(bp: BlueprintDef, inv: Inventory): { ok: boolean; reason: string } {
    if (this.books.has(bp.id)) return { ok: false, reason: 'Book already researched' };
    if (this.pagesHeld(bp, inv) >= bp.pages) return { ok: false, reason: 'All pages found' };
    if (this.active) return { ok: false, reason: 'Research in progress' };
    if (bp.requires && !this.books.has(bp.requires)) {
      const prev = blueprintById(bp.requires);
      return { ok: false, reason: `Requires the ${prev ? prev.name : bp.requires}` };
    }
    for (const [id, n] of Object.entries(bp.pageCost)) {
      if (!inv.has(id, n)) return { ok: false, reason: 'Not enough materials' };
    }
    return { ok: true, reason: '' };
  }

  /** Pay the page cost and start the timer. False when not possible. */
  startResearch(bp: BlueprintDef, inv: Inventory): boolean {
    const c = this.canResearch(bp, inv);
    if (!c.ok) return false;
    inv.pay(bp.pageCost);
    this.active = bp.id;
    this.progress = 0;
    this.emit();
    return true;
  }

  /** Drop the active research (the page cost is not refunded). */
  cancel(): void {
    if (!this.active) return;
    this.active = null;
    this.progress = 0;
    this.emit();
  }

  /**
   * Advance the active research. Only progresses while the player is at a
   * workbench. Returns the blueprint whose page just completed (the page
   * item is added to the inventory), or null.
   */
  update(dt: number, nearWorkbench: boolean, inv: Inventory): BlueprintDef | null {
    if (!this.active || !nearWorkbench) return null;
    const bp = blueprintById(this.active);
    if (!bp) {
      this.active = null;
      this.progress = 0;
      return null;
    }
    this.progress = Math.min(this.progress + dt, bp.pageTime);
    if (this.progress < bp.pageTime) return null;
    // Inventory full: hold the finished page until there is room rather than
    // dropping it (the time and materials are already spent).
    if (inv.add(bp.page, 1) > 0) return null;
    this.active = null;
    this.progress = 0;
    this.emit();
    return bp;
  }

  /**
   * Grant a book: permanent unlock + the book item (when the inventory has
   * room). Returns true when the book was newly granted.
   */
  grantBook(bp: BlueprintDef, inv: Inventory): boolean {
    if (this.books.has(bp.id)) return false;
    this.books.add(bp.id);
    inv.add(bp.book, 1);
    this.emit();
    return true;
  }

  /** Combine a full page set into the book (the recipe path). */
  craftBook(bp: BlueprintDef, inv: Inventory): boolean {
    if (this.books.has(bp.id)) return false;
    if (!inv.has(bp.page, bp.pages)) return false;
    inv.remove(bp.page, bp.pages);
    return this.grantBook(bp, inv);
  }

  serialize(): ResearchSave {
    return { active: this.active, progress: this.progress, books: [...this.books] };
  }

  load(s: ResearchSave): void {
    this.active = s.active && blueprintById(s.active) ? s.active : null;
    this.progress = typeof s.progress === 'number' ? Math.max(0, s.progress) : 0;
    this.books = new Set((s.books ?? []).filter((id) => blueprintById(id)));
    this.emit();
  }

  private emit(): void {
    this.onChange?.();
  }
}
