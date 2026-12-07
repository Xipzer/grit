import { Inventory } from '../game/Inventory';
import { item, rarityOf } from '../game/items';
import { iconHtml } from '../game/icons';
import { RECIPES, Recipe, SMELT_BATCH_LIMIT } from '../game/recipes';
import { BLUEPRINTS, Research, blueprintForTier } from '../game/blueprints';

/**
 * The two pause menus: Q = crafting (tiered, workbench/furnace aware, with
 * the blueprint research tree on top), Tab = inventory (24 slots,
 * click-to-swap).
 */
export class Menus {
  open: 'craft' | 'inv' | null = null;

  private craftEl: HTMLElement;
  private invEl: HTMLElement;
  private invSel = -1;
  private inspectedRecipe: string | null = null;
  private renderedFurnaceReach = false;

  constructor(
    private inventory: Inventory,
    private opts: {
      craftLevel: () => number;
      nearFurnace: () => boolean;
      smeltCounts?: () => Record<string, number> | undefined;
      onCraft: (r: Recipe, batch: boolean) => void;
      research: Research;
      nearWorkbench: () => boolean;
      onResearch: (bpId: string) => void;
      onCancelResearch: () => void;
    },
  ) {
    this.craftEl = document.getElementById('menu-craft')!;
    this.invEl = document.getElementById('menu-inv')!;
    this.craftEl.addEventListener('click', (e) => {
      const el = e.target as HTMLElement;
      const recipeBtn = el.closest<HTMLButtonElement>('button[data-recipe],button[data-smelt-batch]');
      if (recipeBtn) {
        const { recipe, smeltBatch } = recipeBtn.dataset;
        const r = RECIPES.find((x) => x.id === (smeltBatch ?? recipe));
        if (r) this.opts.onCraft(r, smeltBatch !== undefined);
        return;
      }
      const researchBtn = el.closest('button[data-research]');
      if (researchBtn) {
        this.opts.onResearch((researchBtn as HTMLButtonElement).dataset.research!);
        return;
      }
      if (el.closest('button[data-cancel-research]')) this.opts.onCancelResearch();
    });
    this.invEl.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest('.inv-slot');
      if (!el) return;
      const i = parseInt((el as HTMLElement).dataset.slot ?? '', 10);
      if (Number.isNaN(i)) return;
      if (this.invSel < 0) this.invSel = i;
      else {
        this.inventory.swap(this.invSel, i);
        this.invSel = -1;
      }
      this.renderInv();
    });
    // Hovering a slot previews it in the detail strip below the grid.
    this.invEl.addEventListener('mouseover', (e) => {
      const el = (e.target as HTMLElement).closest('.inv-slot') as HTMLElement | null;
      if (!el) return;
      const i = parseInt(el.dataset.slot ?? '', 10);
      if (!Number.isNaN(i)) this.showInvDetail(i);
    });
    // Hovering a recipe previews its description in the crafting detail strip.
    this.craftEl.addEventListener('mouseover', (e) => {
      const el = (e.target as HTMLElement).closest('.recipe[data-item]') as HTMLElement | null;
      if (!el) return;
      this.showCraftDetail(el.dataset.item!);
    });
  }

  /** Shared item detail markup (inventory + crafting strips). */
  private detailHtml(id: string, meta?: string): string {
    const def = item(id);
    const rarity = rarityOf(id);
    return (
      `<span class="id-icon">${iconHtml(id)}</span>` +
      `<span class="id-body">` +
      `<span class="id-line"><span class="id-name">${def.name}</span><span class="id-rarity r-${rarity}">${rarity}</span></span>` +
      `<span class="id-desc">${def.desc ?? ''}</span>` +
      `</span>` +
      (meta ? `<span class="id-meta">${meta}</span>` : '')
    );
  }

  private showInvDetail(i: number): void {
    const box = this.invEl.querySelector('.item-detail');
    if (!box) return;
    const id = this.inventory.slots[i];
    box.innerHTML = id
      ? this.detailHtml(id, `Slot ${i + 1} / ${this.inventory.size} &middot; x${this.inventory.counts[i]}<br>${i < this.inventory.hotbar ? 'Hotbar' : 'Backpack'}`)
      : `<span class="id-empty">Empty slot ${i + 1}</span>`;
  }

  private recipeStock(id: string, recipe?: Recipe): number {
    const counts = recipe?.smelt ? this.opts.smeltCounts?.() : undefined;
    return counts ? counts[id] ?? 0 : this.inventory.count(id);
  }

  private showCraftDetail(id: string): void {
    const box = this.craftEl.querySelector('.item-detail');
    if (!box) return;
    const r = RECIPES.find((x) => x.id === id);
    this.inspectedRecipe = id;
    const meta = r
      ? Object.entries(r.cost)
          .map(([cid, n]) => `${item(cid).name} ${this.recipeStock(cid, r)}/${n}`)
          .join('<br>')
      : '';
    box.innerHTML = this.detailHtml(id, meta && `Owned / required<br>${meta}`);
  }

  toggle(which: 'craft' | 'inv'): void {
    if (this.open === which) this.close();
    else {
      this.open = which;
      this.refresh();
    }
  }

  close(): void {
    this.open = null;
    this.craftEl.classList.add('hidden');
    this.invEl.classList.add('hidden');
  }

  /** Show/hide + re-render the open menu. */
  refresh(): void {
    this.craftEl.classList.toggle('hidden', this.open !== 'craft');
    this.invEl.classList.toggle('hidden', this.open !== 'inv');
    if (this.open === 'craft') this.renderCraft();
    if (this.open === 'inv') this.renderInv();
  }

  // ------------------------------------------------------------ crafting

  /** Inventory receipts already refresh stock. Position-only snapshots need a
   * new view only when they change the station gate the player can see. */
  refreshFurnaceReach(): void {
    if (this.open !== 'craft') return;
    const near = this.opts.nearFurnace();
    if (near !== this.renderedFurnaceReach) this.renderCraft(near);
  }

  private renderCraft(furnace = this.opts.nearFurnace()): void {
    const level = this.opts.craftLevel();
    this.renderedFurnaceReach = furnace;
    const inv = this.inventory;
    const research = this.opts.research;

    const serverCounts = this.opts.smeltCounts?.();
    const canAfford = (r: Recipe): boolean =>
      Object.entries(r.cost).every(([id, n]) => this.recipeStock(id, r) >= n);

    const costHtml = (cost: Record<string, number>, r?: Recipe): string =>
      Object.entries(cost)
        .map(([id, n]) => {
          const owned = this.recipeStock(id, r);
          const label = `${item(id).name}: ${owned} owned, ${n} required`;
          return `<span class="cost ${owned >= n ? '' : 'lack'}" title="${label}" aria-label="${label}">${iconHtml(id)} ${owned}/${n}</span>`;
        })
        .join(' ');

    const shortage = (cost: Record<string, number>, have = (id: string) => inv.count(id)): string => Object.entries(cost)
      .filter(([id, n]) => have(id) < n)
      .map(([id, n]) => `${n - have(id)} ${item(id).name}`).join(' + ');

    const row = (r: Recipe, tag: string): string => {
      const def = item(r.id);
      // Blueprint gate (roadmap 1.1): a tier-N recipe needs the tier-N book;
      // book recipes produce the gate and are exempt.
      const isBook = BLUEPRINTS.some((b) => b.book === r.id);
      const gate = isBook ? undefined : blueprintForTier(r.level);
      const bookOk = !gate || research.hasBook(gate.id);
      const unlocked = level >= r.level && (!r.smelt || furnace) && bookOk;
      const afford = canAfford(r);
      const steps: string[] = [];
      if (level < r.level) steps.push(`Stand near Workbench ${r.level} or higher`);
      if (r.smelt && !furnace) steps.push('Stand near a placed Furnace');
      if (!bookOk) steps.push(`Research pages and assemble the ${item(gate!.book).name}, or find it in loot`);
      if (!afford) steps.push(`${isBook ? 'Research or find' : 'Gather'} ${shortage(r.cost, id => this.recipeStock(id, r))}`);
      const cls = unlocked && afford ? '' : 'dim';
      return (
        `<div class="recipe ${cls}" data-item="${r.id}">` +
        `<span class="r-icon">${iconHtml(r.id)}</span>` +
        `<span class="r-name">${def.name}${tag ? ` <em>${tag}</em>` : ''}${r.smelt && serverCounts ? ` · own ${serverCounts[r.id] ?? 0}` : ''}${steps.length ? `<small class="r-guide">${steps.join(' · ')}</small>` : ''}</span>` +
        `<span class="r-cost">${costHtml(r.cost, r)}</span>` +
        `<button data-recipe="${r.id}" ${unlocked && afford ? '' : 'disabled'}>Craft</button>` +
        (r.smelt ? `<button data-smelt-batch="${r.id}" ${unlocked && afford ? '' : 'disabled'}>Smelt up to ${SMELT_BATCH_LIMIT}</button>` : '') +
        `</div>`
      );
    };

    const tiers: [string, Recipe[]][] = [
      ['Hands', RECIPES.filter((r) => r.level === 0 && !r.smelt)],
      ['Workbench 1', RECIPES.filter((r) => r.level === 1)],
      ['Workbench 2', RECIPES.filter((r) => r.level === 2)],
      ['Workbench 3', RECIPES.filter((r) => r.level === 3)],
    ];

    const nearWb = this.opts.nearWorkbench();

    let html = `<div class="menu-head">
      <h2>Crafting</h2>
      <div class="menu-sub">Level ${level}${furnace ? ' · near furnace' : ''}${nearWb ? ' · at workbench' : ''} — Q to close</div>
    </div><div class="craft-list" tabindex="0" aria-label="Research and recipes">`;

    // ---- Blueprint research (roadmap 1.1): fragment -> page -> book ----
    html += `<div class="tier">Blueprint Research</div><p class="bp-guide">Find fragments in loot or creature drops. Research pages at a workbench, then craft the book to unlock its tier.</p>`;
    for (const bp of BLUEPRINTS) {
      const held = research.pagesHeld(bp, inv);
      const owned = research.hasBook(bp.id);
      const active = research.active === bp.id;
      const otherActive = research.active !== null && !active;
      const can = research.canResearch(bp, inv);
      const bookRecipe = RECIPES.find(r => r.id === bp.book);
      const ready = held === bp.pages && bookRecipe && !active && !owned;

      let status: string;
      let action: string;
      let dim = false;
      if (owned) {
        status = 'book owned';
        action = '';
        dim = true;
      } else if (active) {
        const pct = Math.min(100, (research.progress / bp.pageTime) * 100);
        const remain = Math.max(0, Math.ceil(bp.pageTime - research.progress));
        status = `researching · ${Math.round(pct)}% · ${remain}s`;
        action = `<span class="r-prog"><span class="r-prog-fill" style="width:${pct}%"></span></span>` +
          `<button data-cancel-research>Cancel</button>`;
      } else if (ready) {
        // Finding a full page set skips research, but not the assembly bench.
        dim = level < bookRecipe.level;
        status = dim ? `Pages complete · Stand near Workbench ${bookRecipe.level} or higher to assemble the ${item(bp.book).name}`
          : `Pages complete · Assemble the ${item(bp.book).name}`;
        action = `<button data-recipe="${bp.book}" ${dim ? 'disabled' : ''}>Assemble book</button>`;
      } else if (otherActive) {
        status = 'Wait for the active page to finish';
        action = '';
        dim = true;
      } else if (bp.requires && !research.hasBook(bp.requires)) {
        const prev = BLUEPRINTS.find(b => b.id === bp.requires)!;
        status = `Assemble or loot the ${item(prev.book).name} first`;
        action = '';
        dim = true;
      } else {
        status = `page ${held}/${bp.pages} · ${Math.round(bp.pageTime)}s each`;
        if (!nearWb) status += ' · Stand near a placed workbench';
        if (!can.ok) status += ` · Gather ${shortage(bp.pageCost)}`;
        const enabled = nearWb && can.ok;
        action = `<button data-research="${bp.id}" ${enabled ? '' : 'disabled'}>Research</button>`;
        if (!enabled) dim = true;
      }

      html +=
        `<div class="recipe ${dim ? 'dim' : ''}">` +
        `<span class="r-icon">${iconHtml(bp.page)}</span>` +
        `<span class="r-name">${bp.name}<small class="r-guide">${status}</small></span>` +
        `<span class="r-cost">${costHtml(ready ? bookRecipe.cost : bp.pageCost)}</span>` +
        action +
        `</div>`;
    }

    for (const [name, list] of tiers) {
      if (list.length === 0) continue;
      html += `<div class="tier">${name}</div>` + list.map((r) => row(r, '')).join('');
    }
    const smelts = RECIPES.filter((r) => r.smelt);
    html += `<div class="tier">Furnace ${furnace ? '' : '(stand next to one)'}</div>` +
      smelts.map((r) => row(r, 'smelt')).join('');

    html += '</div><div class="item-detail"><span class="id-empty">Inspect a recipe to see its field notes.</span></div>';

    const body = this.craftEl.querySelector('.menu-body')!;
    const offset = body.querySelector('.craft-list')?.scrollTop ?? 0;
    body.innerHTML = html;
    if (this.inspectedRecipe) this.showCraftDetail(this.inspectedRecipe);
    body.querySelector('.craft-list')!.scrollTop = offset;
  }

  // ------------------------------------------------------------ inventory

  private renderInv(): void {
    const inv = this.inventory;
    const used = inv.slots.filter(Boolean).length;
    let html = `<div class="menu-head">
      <h2>Inventory</h2>
      <div class="menu-sub">Click two slots to swap -- Tab to close</div>
    </div>
    <div class="inv-meta"><span><b>${used}</b> / ${inv.size} slots used</span><span>Hotbar <b>1-6</b></span><span>Backpack <b>7+</b></span></div>
    <div class="inv-grid">`;
    for (let i = 0; i < inv.size; i++) {
      const id = inv.slots[i];
      const cls = [
        'inv-slot',
        i < inv.hotbar ? 'hot' : '',
        i === this.invSel ? 'sel' : '',
        i === inv.selected ? 'cur' : '',
      ].join(' ');
      html +=
        `<div class="${cls}" data-slot="${i}"${id ? ` data-rarity="${rarityOf(id)}" title="${item(id).name}"` : ''}>` +
        (id ? `<span class="icon">${iconHtml(id)}</span><span class="count">${inv.counts[i]}</span>` : '') +
        `</div>`;
    }
    html += `</div>
    <div class="item-detail">${this.invDetailDefault()}</div>
    <div class="inv-legend"><span class="l-hot">Hotbar</span><span class="l-cur">Equipped</span><span class="l-sel">Selected</span></div>`;
    this.invEl.querySelector('.menu-body')!.innerHTML = html;
  }

  private invDetailDefault(): string {
    const inv = this.inventory;
    let i = inv.selectedId() ? inv.selected : inv.slots.findIndex(Boolean);
    if (i < 0) return '<span class="id-empty">Backpack empty</span>';
    const id = inv.slots[i]!;
    return this.detailHtml(id, `Slot ${i + 1} / ${inv.size} &middot; x${inv.counts[i]}<br>${i < inv.hotbar ? 'Hotbar' : 'Backpack'}`);
  }
}
