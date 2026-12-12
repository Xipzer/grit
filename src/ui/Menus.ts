import { Inventory, type Armour } from '../game/Inventory';
import { item, rarityOf } from '../game/items';
import { iconHtml } from '../game/icons';
import { morphInto } from './morph';
import { nearestInDirection, type NavDir } from './PadNav';
import { BOX_LABEL_MAX, BOX_NEAR_FULL } from '../game/storageBox';
import { RECIPES, Recipe, SMELT_BATCH_LIMIT } from '../game/recipes';
import { COOK_RECIPES, CookRecipe } from '../game/cooking';
import { BLUEPRINTS, Research, blueprintForTier } from '../game/blueprints';
import type { ClanView, ShopView, DoorView } from '../game/Multiplayer';
import type { GraphicsSettings } from '../game/graphicsSettings';
import {
  KEYBINDS, KeybindAction, Keybinds, isModifierCode, keyLabel,
} from '../game/keybinds';
import type { AudioSettings } from '../game/audioSettings';
import { PALETTES, UI_SCALE_MAX, UI_SCALE_MIN, type AccessibilitySettings, type PaletteId } from '../game/accessibility';
import { PAD_BINDS, padButtonLabel, type GamepadSettings, type PadAction } from '../game/gamepadSettings';

/** Research-only materials and where they come from. DNA has a single
 *  source, so a Tier 3 page shortfall must name it. */
const RESEARCH_SOURCE: Record<string, string> = {
  fragment: 'loot or creatures',
  scrap: 'loot',
  dna: 'hunt creatures',
};

/**
 * One inventory-panel operation. The panel only describes what the player
 * asked for; the Game carries it out locally (solo) or through the
 * server's inventory intents (online).
 */
export type BagOp =
  | { kind: 'move'; from: number; to: number; n?: number }
  | { kind: 'split'; from: number; n: number }
  | { kind: 'quick'; from: number }
  | { kind: 'drop'; from: number; n?: number }
  | { kind: 'put'; from: number; n?: number }
  | { kind: 'take'; slot: number; n?: number }
  | { kind: 'takeAll' }
  | { kind: 'putAll' }
  | { kind: 'sort' }
  | { kind: 'label'; label: string };

/** An open container as the panel draws it. */
export interface ContainerView {
  /** The player's label, else the kind. */
  title: string;
  /** What it is ("Wood Storage Box"), shown under a label. */
  kind?: string;
  /** The player's label ('' when none). */
  label?: string;
  size: number;
  slots: (string | null)[];
  counts: number[];
}

/**
 * The pause menus: Q = crafting (tiered, workbench/furnace aware, with
 * the blueprint research tree on top), Tab = inventory (24 slots, Rust
 * handling: drag to move / merge / swap, right-drag or the split control
 * for part of a stack, shift-click quick-move, drag out to drop, an open
 * storage box beside the bag with Loot all / Deposit all), C = clan
 * (multiplayer roster + shared storage), B = trade post (server-owned
 * shop), O = door controls, P = settings (saved per device).
 */
export class Menus {
  open: 'craft' | 'inv' | 'clan' | 'shop' | 'door' | 'settings' | 'cook' | null = null;

  private craftEl: HTMLElement;
  private cookEl: HTMLElement;
  private invEl: HTMLElement;
  private clanEl: HTMLElement;
  private shopEl: HTMLElement;
  private doorEl: HTMLElement;
  private settingsEl: HTMLElement;
  private invSel = -1;
  /** Selected slot of the open container (-1: none). */
  private boxSel = -1;
  /** The slot that holds keyboard focus (roving tabindex), and whether a
   *  re-render should put DOM focus back on it. */
  private kbFocus: { grid: 'bag' | 'box'; slot: number } | null = null;
  private kbRefocus = false;
  /** Box rename field open, and what is typed in it (survives re-renders). */
  private boxRenaming = false;
  private labelDraft = '';
  /** Quantity for the split / drop / deposit controls (0: half). */
  private splitN = 0;
  /** Two-slot swap sent to the server, applied when its receipt returns. */

  private inspectedRecipe: string | null = null;
  private renderedFurnaceReach = false;
  private renderedShopPost: number | null = null;
  private renderedDoor: number | null = null;
  /** Settings tab shown in the P panel. */
  private settingsTab: 'graphics' | 'audio' | 'keys' | 'controller' | 'access' = 'graphics';
  /** Controller action waiting for its replacement button, if any. */
  private pendingPadRebind: PadAction | null = null;
  /** Action waiting for its replacement key, if any. */
  private pendingRebind: KeybindAction | null = null;
  /** Pointer drag in the inventory grid (works for mouse and touch). */
  private drag: {
    from: number; grid: 'bag' | 'box'; half: boolean;
    x: number; y: number; active: boolean; ghost: HTMLElement | null;
  } | null = null;
  /** The click synthesized after a drag must not also swap or select. */
  private suppressClick = false;
  /** Live search text for the inventory and crafting panels. */
  private invQuery = '';
  private craftQuery = '';

  constructor(
    private inventory: Inventory,
    private opts: {
      craftLevel: () => number;
      nearFurnace: () => boolean;
      smeltCounts?: () => Record<string, number> | undefined;
      onCraft: (r: Recipe, batch: boolean) => void;
      craftQueue?: () => { jobs: { recipe: { id: string }; batch: boolean }[]; progress: number; duration: number } | null;
      onQueueCraft?: (r: Recipe, batch: boolean) => void;
      onQueueCancel?: (i: number) => void;
      onQueueClear?: () => void;
      research: Research;
      nearWorkbench: () => boolean;
      onResearch: (bpId: string) => void;
      onCancelResearch: () => void;
      clan?: () => ClanView | null;
      nearby?: () => { id: number; name: string }[];
      onClanAction?: (op: string, payload?: Record<string, unknown>) => void;
      shop?: () => ShopView | null;
      nearShop?: () => number | null;
      shopCounts?: () => Record<string, number> | undefined;
      onShopAction?: (op: string, payload?: Record<string, unknown>) => void;
      door?: () => DoorView | null;
      nearDoor?: () => number | null;
      onDoorAction?: (op: string, payload?: Record<string, unknown>) => void;
      /** Dedicated session: inventory intents go to the server, and the
       *  panel renders the authoritative counts. Returns false in a solo
       *  world, where the panel edits the local bag itself. */
      onInventoryIntent?: (op: string, payload?: Record<string, unknown>) => boolean;
      /** Carry out an inventory-panel operation (solo or through the server). */
      onBagOp?: (op: BagOp) => void;
      /** The container open beside the bag, if any. */
      container?: () => ContainerView | null;
      graphics?: () => GraphicsSettings | null;
      onGraphics?: (patch: Partial<GraphicsSettings>) => void;
      keybinds?: () => Keybinds | null;
      onKeybind?: (action: KeybindAction, code: string) => void;
      resetKeybinds?: () => void;
      audio?: () => AudioSettings | null;
      onAudio?: (patch: Partial<AudioSettings>) => void;
      /** Campfire panel: cook a recipe at the fire in reach. */
      onCook?: (recipeId: string) => void;
      /** True while a lit campfire is within cooking range. */
      fireLit?: () => boolean;
      accessibility?: () => AccessibilitySettings | null;
      onAccessibility?: (patch: Partial<AccessibilitySettings>) => void;
      gamepad?: () => { settings: GamepadSettings; connected: string | null } | null;
      onGamepad?: (patch: Partial<GamepadSettings>) => void;
      onPadBind?: (action: PadAction, button: number) => void;
      resetPadBinds?: () => void;
    },
  ) {
    this.craftEl = document.getElementById('menu-craft')!;
    this.cookEl = document.getElementById('menu-cook')!;
    this.invEl = document.getElementById('menu-inv')!;
    this.clanEl = document.getElementById('menu-clan')!;
    this.shopEl = document.getElementById('menu-shop')!;
    this.doorEl = document.getElementById('menu-door')!;
    this.settingsEl = document.getElementById('menu-settings')!;
    this.craftEl.addEventListener('click', (e) => {
      const el = e.target as HTMLElement;
      const queueBtn = el.closest<HTMLButtonElement>('button[data-queue]');
      if (queueBtn) {
        const r = RECIPES.find((x) => x.id === queueBtn.dataset.queue);
        if (r) this.opts.onQueueCraft?.(r, queueBtn.dataset.batch !== undefined);
        return;
      }
      const queueCancel = el.closest<HTMLButtonElement>('button[data-queue-cancel]');
      if (queueCancel) {
        this.opts.onQueueCancel?.(Number(queueCancel.dataset.queueCancel));
        return;
      }
      if (el.closest('button[data-queue-clear]')) {
        this.opts.onQueueClear?.();
        return;
      }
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
      // A tap on the row inspects it: the only way on touch, where there
      // is no hover for the detail strip.
      const row = el.closest<HTMLElement>('.recipe[data-item]');
      if (row) this.showCraftDetail(row.dataset.item!);
    });
    this.cookEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cook]');
      if (btn && !btn.disabled) this.opts.onCook?.(btn.dataset.cook!);
    });
    this.invEl.addEventListener('click', (e) => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      const el = e.target as HTMLElement;
      const sortBtn = el.closest<HTMLButtonElement>('button[data-sort]');
      if (sortBtn) {
        this.bagOp({ kind: 'sort' });
        this.invSel = -1;
        this.renderInv();
        return;
      }
      const equip = el.closest<HTMLElement>('[data-equip]');
      if (equip) {
        this.equip(equip.dataset.equip!);
        return;
      }
      const act = el.closest<HTMLButtonElement>('button[data-bag-action]');
      if (act) {
        this.stackAction(act.dataset.bagAction!);
        return;
      }
      const slot = el.closest<HTMLElement>('.inv-slot');
      if (!slot) return;
      const i = parseInt(slot.dataset.slot ?? '', 10);
      if (Number.isNaN(i)) return;
      const box = slot.dataset.grid === 'box';
      // Shift-click: quick-move the whole stack across (bag <-> box when a
      // box is open, else hotbar <-> backpack).
      if (e.shiftKey) {
        if (box) this.bagOp({ kind: 'take', slot: i });
        else this.bagOp({ kind: 'quick', from: i });
        this.invSel = this.boxSel = -1;
        this.renderInv();
        return;
      }
      if (box) {
        if (this.invSel >= 0) {
          this.bagOp({ kind: 'put', from: this.invSel });
          this.invSel = -1;
        } else {
          this.boxSel = this.boxSel === i ? -1 : i;
          this.splitN = 0;
        }
        this.renderInv();
        return;
      }
      if (this.boxSel >= 0) {
        this.bagOp({ kind: 'take', slot: this.boxSel });
        this.boxSel = -1;
        this.renderInv();
        return;
      }
      if (this.invSel < 0) {
        this.invSel = i;
        this.splitN = 0;
        this.renderInv();
        // Touch has no hover: selecting a slot is the only way to inspect it.
        this.showInvDetail(i);
      } else if (i === this.invSel) {
        this.invSel = -1;
        this.renderInv();
      } else {
        this.bagOp({ kind: 'move', from: this.invSel, to: i });
        this.invSel = -1;
        this.renderInv();
      }
    });
    // The split quantity slider updates its readout without a re-render.
    this.invEl.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.id === 'box-label') { this.labelDraft = el.value; return; }
      if (el.id !== 'split-n') return;
      this.splitN = Number(el.value);
      const out = this.invEl.querySelector('#split-n-val');
      if (out) out.textContent = `×${this.splitN}`;
    });
    // Keyboard play of the grids: arrows move, Enter/Space select or move,
    // Shift+Enter quick-moves, S splits half, Delete drops. Escape keeps
    // its game meaning (cancel the selection, then close).
    this.invEl.addEventListener('keydown', (e) => this.slotKey(e));
    this.invEl.addEventListener('focusin', (e) => {
      const slot = (e.target as HTMLElement).closest?.<HTMLElement>('.inv-slot');
      if (!slot) return;
      this.kbFocus = { grid: slot.dataset.grid === 'box' ? 'box' : 'bag', slot: Number(slot.dataset.slot) };
      for (const s of this.invEl.querySelectorAll<HTMLElement>('.inv-slot[tabindex="0"]')) if (s !== slot) s.tabIndex = -1;
      slot.tabIndex = 0;
      if (slot.dataset.grid !== 'box' && this.invSel < 0 && this.boxSel < 0) this.showInvDetail(Number(slot.dataset.slot));
    });
    // The rename field: Enter saves, Escape cancels (before the game's own
    // Escape handling closes the panel).
    this.invEl.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).id !== 'box-label') return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.stackAction('saveLabel'); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.stackAction('cancelLabel'); }
    });
    // Right-drag splits half a stack: keep the browser menu out of the way.
    this.invEl.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('.inv-slot')) e.preventDefault();
    });
    // Drag and drop: pointerdown remembers the slot, a move past a small
    // threshold lifts a ghost, and the drop moves onto the slot under the
    // pointer (merge, split onto an empty slot, or swap), across to the box,
    // or out of the panel onto the ground. A right-button drag carries half.
    // Works for mouse and touch alike; a plain tap stays a click.
    this.invEl.addEventListener('pointerdown', (e) => {
      // Any fresh press clears a stale post-drag guard: the click a drag
      // synthesizes always arrives before the next pointerdown.
      this.suppressClick = false;
      if (this.open !== 'inv' || (e.button !== 0 && e.button !== 2)) return;
      const slot = (e.target as HTMLElement).closest<HTMLElement>('.inv-slot');
      if (!slot) return;
      const i = parseInt(slot.dataset.slot ?? '', 10);
      if (Number.isNaN(i)) return;
      const grid = slot.dataset.grid === 'box' ? 'box' : 'bag';
      const view = grid === 'box' ? this.opts.container?.() : null;
      if (grid === 'bag' ? !this.inventory.slots[i] : !view?.slots[i]) return;
      this.drag = { from: i, grid, half: e.button === 2, x: e.clientX, y: e.clientY, active: false, ghost: null };
    });
    window.addEventListener('pointermove', (e) => this.dragMove(e));
    window.addEventListener('pointerup', (e) => this.dragEnd(e));
    window.addEventListener('pointercancel', () => this.dragCancel());
    // Hovering a slot previews it in the detail strip below the grid.
    this.invEl.addEventListener('mouseover', (e) => {
      const el = (e.target as HTMLElement).closest('.inv-slot') as HTMLElement | null;
      if (!el || el.dataset.grid === 'box') return;
      const i = parseInt(el.dataset.slot ?? '', 10);
      if (!Number.isNaN(i) && this.invSel < 0 && this.boxSel < 0) this.showInvDetail(i);
    });
    // Hovering a recipe previews its description in the crafting detail strip.
    this.craftEl.addEventListener('mouseover', (e) => {
      const el = (e.target as HTMLElement).closest('.recipe[data-item]') as HTMLElement | null;
      if (!el) return;
      this.showCraftDetail(el.dataset.item!);
    });
    // Live search in both panels.
    this.wireSearch(this.invEl, (q) => { this.invQuery = q; this.applyInvFilter(); });
    this.wireSearch(this.craftEl, (q) => { this.craftQuery = q; this.applyCraftFilter(); });
    // Clan panel: every action is a server-owned receipt; the panel only sends.
    this.clanEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-clan]');
      if (!btn) return;
      const op = btn.dataset.clan!;
      if (op === 'create') {
        const input = this.clanEl.querySelector<HTMLInputElement>('#clan-name');
        this.opts.onClanAction?.('create', { name: input?.value.trim() ?? '' });
      } else if (op === 'invite') {
        this.opts.onClanAction?.('invite', { target: Number(btn.dataset.target) });
      } else if (op === 'deposit' || op === 'withdraw') {
        this.opts.onClanAction?.(op, { items: { [btn.dataset.item!]: Number(btn.dataset.n) } });
      } else {
        this.opts.onClanAction?.(op);
      }
    });
    this.clanEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || (e.target as HTMLElement).id !== 'clan-name') return;
      const input = this.clanEl.querySelector<HTMLInputElement>('#clan-name');
      this.opts.onClanAction?.('create', { name: input?.value.trim() ?? '' });
    });
    // Trade post: browse/buy/cancel/collect, or escrow one bag stack.
    this.shopEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-shop]');
      if (!btn) return;
      const op = btn.dataset.shop!;
      if (op === 'list') {
        const item = this.shopEl.querySelector<HTMLSelectElement>('#shop-item')?.value;
        const count = Number(this.shopEl.querySelector<HTMLInputElement>('#shop-count')?.value);
        const price = Number(this.shopEl.querySelector<HTMLInputElement>('#shop-price')?.value);
        if (item && count > 0 && price > 0) this.opts.onShopAction?.('list', { item, count, price });
      } else if (op === 'buy' || op === 'cancel') {
        this.opts.onShopAction?.(op, { listingId: Number(btn.dataset.listing) });
      } else {
        this.opts.onShopAction?.(op);
      }
    });
    // Door: the code is read once, sent, and never rendered back.
    this.doorEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-door]');
      if (!btn) return;
      const near = this.opts.nearDoor?.() ?? null;
      if (near === null) return;
      const op = btn.dataset.door!;
      const code = this.doorEl.querySelector<HTMLInputElement>('#door-code')?.value ?? '';
      if (op === 'open' || op === 'lock') this.opts.onDoorAction?.(op, { placedId: near, code });
      else this.opts.onDoorAction?.(op, { placedId: near });
      const input = this.doorEl.querySelector<HTMLInputElement>('#door-code');
      if (input) input.value = '';
    });
    // Settings: presets and effect toggles re-render; the sliders apply
    // live and update their own readout so a drag is never interrupted.
    // A keybind button waits for the next key (captured on window, see
    // below) instead of opening anything.
    this.settingsEl.addEventListener('click', (e) => {
      const el = e.target as HTMLElement;
      const tabBtn = el.closest<HTMLButtonElement>('button[data-set-tab]');
      if (tabBtn) {
        this.settingsTab = tabBtn.dataset.setTab as Menus['settingsTab'];
        this.pendingRebind = null;
        this.pendingPadRebind = null;
        this.renderSettings();
        return;
      }
      const padBtn = el.closest<HTMLButtonElement>('button[data-pad-bind],button[data-pad-reset],button[data-pad-invert]');
      if (padBtn) {
        if (padBtn.dataset.padBind) {
          this.pendingPadRebind = padBtn.dataset.padBind as PadAction;
        } else if (padBtn.dataset.padReset !== undefined) {
          this.pendingPadRebind = null;
          this.opts.resetPadBinds?.();
        } else {
          const s = this.opts.gamepad?.()?.settings;
          if (s) this.opts.onGamepad?.({ invertY: !s.invertY });
        }
        this.renderSettings();
        return;
      }
      const kbBtn = el.closest<HTMLButtonElement>('button[data-keybind],button[data-keybind-reset]');
      if (kbBtn) {
        if (kbBtn.dataset.keybind) {
          this.pendingRebind = kbBtn.dataset.keybind as KeybindAction;
        } else {
          this.pendingRebind = null;
          this.opts.resetKeybinds?.();
        }
        this.renderSettings();
        return;
      }
      const paletteBtn = el.closest<HTMLButtonElement>('button[data-a11y-palette]');
      if (paletteBtn) {
        this.opts.onAccessibility?.({ palette: paletteBtn.dataset.a11yPalette as PaletteId });
        this.renderSettings();
        return;
      }
      const cueBtn = el.closest<HTMLButtonElement>('button[data-a11y-threat]');
      if (cueBtn) {
        this.opts.onAccessibility?.({ threatCues: cueBtn.getAttribute('aria-pressed') !== 'true' });
        this.renderSettings();
        return;
      }
      const capBtn = el.closest<HTMLButtonElement>('button[data-a11y-captions]');
      if (capBtn) {
        this.opts.onAccessibility?.({ captions: capBtn.getAttribute('aria-pressed') !== 'true' });
        this.renderSettings();
        return;
      }
      const btn = el.closest<HTMLButtonElement>('button[data-graphics]');
      if (!btn) return;
      if (btn.dataset.graphics === 'preset') {
        const preset = btn.dataset.value as 'low' | 'medium' | 'high';
        this.opts.onGraphics?.({ preset });
        this.renderSettings();
      } else {
        const key = btn.dataset.key as 'shadows' | 'ssao' | 'bloom';
        this.opts.onGraphics?.({ [key]: btn.getAttribute('aria-pressed') !== 'true' });
        this.renderSettings();
      }
    });
    this.settingsEl.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.id === 'gfx-scale') {
        const scale = Number(el.value);
        this.opts.onGraphics?.({ resolutionScale: scale });
        const out = this.settingsEl.querySelector('#gfx-scale-val');
        if (out) out.textContent = `${Math.round(scale * 100)}%`;
      } else if (el.id === 'gfx-dist') {
        const dist = Number(el.value);
        this.opts.onGraphics?.({ renderDistance: dist });
        const out = this.settingsEl.querySelector('#gfx-dist-val');
        if (out) out.textContent = `${dist * 64} m`;
      } else if (el.id === 'aud-master' || el.id === 'aud-sfx' || el.id === 'aud-music') {
        const key = el.id.slice(4) as 'master' | 'sfx' | 'music';
        this.opts.onAudio?.({ [key]: Number(el.value) / 100 });
        const out = this.settingsEl.querySelector(`#${el.id}-val`);
        if (out) out.textContent = `${el.value}%`;
      } else if (el.id === 'acc-scale') {
        // Applied live; no re-render, so the drag is never interrupted.
        const scale = Number(el.value);
        this.opts.onAccessibility?.({ uiScale: scale });
        const out = this.settingsEl.querySelector('#acc-scale-val');
        if (out) out.textContent = `${Math.round(scale * 100)}%`;
      } else if (el.id === 'pad-deadzone') {
        const v = Number(el.value);
        this.opts.onGamepad?.({ deadzone: v });
        const out = this.settingsEl.querySelector('#pad-deadzone-val');
        if (out) out.textContent = `${Math.round(v * 100)}%`;
      } else if (el.id === 'pad-look') {
        const v = Number(el.value);
        this.opts.onGamepad?.({ lookSensitivity: v });
        const out = this.settingsEl.querySelector('#pad-look-val');
        if (out) out.textContent = `${v.toFixed(1)}×`;
      }
    });
    // Rebind capture: while a key button waits, the next key press is
    // swallowed (capture phase, before the game's shortcuts) and becomes
    // the new binding. Esc cancels; a bare modifier keeps waiting.
    window.addEventListener('keydown', (e) => {
      // Esc cancels a controller rebind that is waiting for a button.
      if (this.pendingPadRebind && e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.pendingPadRebind = null;
        this.renderSettings();
        return;
      }
      if (!this.pendingRebind) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') {
        this.pendingRebind = null;
        this.renderSettings();
        return;
      }
      if (isModifierCode(e.code)) return;
      const action = this.pendingRebind;
      this.pendingRebind = null;
      this.opts.onKeybind?.(action, e.code);
      this.renderSettings();
    }, true);
  }

  /** Escape text for an HTML attribute. */
  private esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Case-insensitive match of a search query against an item's text. */
  private itemMatch(id: string, q: string): boolean {
    const d = item(id);
    return `${id} ${d.name} ${d.desc ?? ''}`.toLowerCase().includes(q);
  }

  /**
   * Wire a panel's search box: typing filters in place (no re-render, so the
   * caret never jumps), and the first Escape clears the query instead of
   * closing the panel.
   */
  private wireSearch(root: HTMLElement, onInput: (q: string) => void): void {
    root.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (!el.classList.contains('menu-search')) return;
      onInput(el.value);
    });
    root.addEventListener('keydown', (e) => {
      const el = e.target as HTMLInputElement;
      if (!el.classList.contains('menu-search') || e.code !== 'Escape' || !el.value) return;
      e.preventDefault();
      e.stopPropagation();
      el.value = '';
      onInput('');
    });
  }

  /** Focus + caret to restore after the next re-render replaces the input. */
  private searchFocus: { id: string; caret: number } | null = null;

  private captureSearchFocus(): void {
    const el = document.activeElement as HTMLInputElement | null;
    this.searchFocus = el && el.classList?.contains('menu-search')
      ? { id: el.id, caret: el.selectionStart ?? el.value.length }
      : null;
  }

  private restoreSearchFocus(): void {
    const f = this.searchFocus;
    this.searchFocus = null;
    if (!f) return;
    const el = document.getElementById(f.id) as HTMLInputElement | null;
    if (!el) return;
    el.focus();
    el.setSelectionRange(f.caret, f.caret);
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
        + this.equipButton(id, this.inventory)
      : `<span class="id-empty">Empty slot ${i + 1}</span>`;
  }

  /** Wear/Remove for any armour set, wherever its detail is shown. */
  private equipButton(id: string, inv: { equippedArmour: string | null }): string {
    if (item(id).kind !== 'armour') return '';
    return ` <button data-equip="${id}">${inv.equippedArmour === id ? 'Remove' : 'Wear'}</button>`;
  }

  /** Online, crafting and smelting both pay from the server's counts, so
   *  every recipe is judged against them; solo reads the local bag. */
  private recipeStock(id: string, _recipe?: Recipe): number {
    const counts = this.opts.smeltCounts?.();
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

  toggle(which: 'craft' | 'inv' | 'clan' | 'shop' | 'door' | 'settings' | 'cook'): void {
    if (this.open === which) this.close();
    else {
      this.open = which;
      this.refresh();
      // Move focus off whatever was focused before (possibly an input in the
      // menu just replaced) so shortcuts keep reaching the window handler.
      this.elFor(which)?.focus();
    }
  }

  /** Clear an inventory slot selection (Escape's first layer).
   *  Returns true when there was a selection to clear. */
  cancelSelection(): boolean {
    if (this.open !== 'inv' || (this.invSel < 0 && this.boxSel < 0)) return false;
    this.invSel = this.boxSel = -1;
    this.splitN = 0;
    this.renderInv();
    return true;
  }

  /** A controller rebind is waiting: the pad's next button belongs to it. */
  get padCaptureActive(): boolean {
    return this.pendingPadRebind !== null;
  }

  /** Bind the waiting controller action to `button` (from the pad poller). */
  capturePadButton(button: number): void {
    const action = this.pendingPadRebind;
    if (!action) return;
    this.pendingPadRebind = null;
    this.opts.onPadBind?.(action, button);
    this.renderSettings();
  }

  /** Re-render the Controller tab when a pad connects or disconnects. */
  refreshControllerStatus(): void {
    if (this.open === 'settings' && this.settingsTab === 'controller') this.renderSettings();
  }

  close(): void {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.closest?.('.menu')) active.blur();
    this.open = null;
    this.invSel = -1;
    this.boxSel = -1;
    this.boxRenaming = false;
    this.kbFocus = null;
    this.splitN = 0;
    this.pendingRebind = null;
    this.pendingPadRebind = null;
    this.dragCancel();
    this.craftEl.classList.add('hidden');
    this.cookEl.classList.add('hidden');
    this.invEl.classList.add('hidden');
    this.clanEl.classList.add('hidden');
    this.shopEl.classList.add('hidden');
    this.doorEl.classList.add('hidden');
    this.settingsEl.classList.add('hidden');
  }

  // ------------------------------------------------------------ inventory drag

  private dragMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) return;
      d.active = true;
      const src = this.invEl.querySelector<HTMLElement>(`.inv-slot[data-grid="${d.grid}"][data-slot="${d.from}"]`);
      src?.classList.add('drag-src');
      const ghost = document.createElement('div');
      ghost.className = 'inv-ghost';
      ghost.innerHTML = src?.innerHTML ?? '';
      // A right-drag carries half the stack: say so on the ghost.
      const count = ghost.querySelector('.count');
      const total = this.dragCount(d);
      if (count && d.half) count.textContent = String(Math.max(1, Math.floor(total / 2)));
      document.body.appendChild(ghost);
      d.ghost = ghost;
    }
    if (d.ghost) {
      d.ghost.style.left = `${e.clientX}px`;
      d.ghost.style.top = `${e.clientY}px`;
      // Outside the panel body the stack will be dropped on the ground.
      d.ghost.classList.toggle('drop-out', d.grid === 'bag' && !this.insidePanel(e));
    }
    const over = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.inv-slot') ?? null;
    for (const el of this.invEl.querySelectorAll<HTMLElement>('.inv-slot.drag-over')) {
      if (el !== over) el.classList.remove('drag-over');
    }
    over?.classList.add('drag-over');
  }

  /** Items in the dragged slot. */
  private dragCount(d: NonNullable<Menus['drag']>): number {
    if (d.grid === 'bag') return this.inventory.counts[d.from] ?? 0;
    return this.opts.container?.()?.counts[d.from] ?? 0;
  }

  /** Is the pointer over the inventory panel body (not its backdrop)? */
  private insidePanel(e: PointerEvent): boolean {
    const body = this.invEl.querySelector('.menu-body');
    const r = body?.getBoundingClientRect();
    return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  private dragEnd(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const ghost = d.ghost;
    ghost?.remove();
    this.invEl.querySelectorAll('.inv-slot.drag-src,.inv-slot.drag-over').forEach((el) => {
      el.classList.remove('drag-src', 'drag-over');
    });
    if (!d.active) return;
    this.suppressClick = true;
    const total = this.dragCount(d);
    const n = d.half ? Math.max(1, Math.floor(total / 2)) : undefined;
    const slot = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.inv-slot') ?? null;
    this.invSel = this.boxSel = -1;
    if (!slot || !this.invEl.contains(slot)) {
      // Dragged out of the panel: a bag stack goes onto the ground.
      if (d.grid === 'bag' && !this.insidePanel(e)) this.bagOp({ kind: 'drop', from: d.from, n });
      this.renderInv();
      return;
    }
    const to = parseInt(slot.dataset.slot ?? '', 10);
    if (Number.isNaN(to)) return;
    const toBox = slot.dataset.grid === 'box';
    if (d.grid === 'bag' && !toBox) {
      if (to !== d.from) this.bagOp({ kind: 'move', from: d.from, to, n });
    } else if (d.grid === 'bag' && toBox) {
      this.bagOp({ kind: 'put', from: d.from, n });
    } else if (d.grid === 'box' && !toBox) {
      this.bagOp({ kind: 'take', slot: d.from, n });
    }
    this.renderInv();
  }

  /** What a screen reader says for one slot. */
  private slotLabel(grid: 'bag' | 'box', i: number, id: string | null, count: number, view: ContainerView | null): string {
    const where = grid === 'box' ? `${view?.title ?? 'Box'} slot ${i + 1}`
      : i < this.inventory.hotbar ? `Hotbar ${i + 1}` : `Backpack slot ${i + 1 - this.inventory.hotbar}`;
    if (!id) return `${where}, empty`;
    const extra = grid === 'bag' && i === this.inventory.selected ? ', equipped' : '';
    return `${where}, ${item(id).name} times ${count}${extra}`;
  }

  /** Say something in the panel's live region (screen readers). */
  announce(text: string): void {
    const live = this.invEl.querySelector('#inv-live');
    if (!live) return;
    live.textContent = '';
    // Clear first so a repeated identical message is spoken again.
    window.setTimeout(() => { live.textContent = text; }, 30);
  }

  /** Keyboard on a focused slot. */
  private slotKey(e: KeyboardEvent): void {
    const slot = (e.target as HTMLElement).closest?.<HTMLElement>('.inv-slot');
    if (!slot || this.open !== 'inv') return;
    const i = Number(slot.dataset.slot);
    const box = slot.dataset.grid === 'box';
    const dirs: Record<string, NavDir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const dir = dirs[e.key];
    if (dir) {
      e.preventDefault();
      const all = [...this.invEl.querySelectorAll<HTMLElement>('.inv-slot')];
      nearestInDirection(slot, all, dir)?.focus();
      return;
    }
    const view = this.opts.container?.() ?? null;
    const name = (id: string | null | undefined): string => (id ? item(id).name : 'nothing');
    const act = (fn: () => void, say: string): void => {
      e.preventDefault();
      e.stopPropagation();
      fn();
      // The op may re-render on its own; focus goes back after the last one.
      this.kbFocus = { grid: box ? 'box' : 'bag', slot: i };
      this.kbRefocus = true;
      this.renderInv();
      this.announce(say);
    };
    if (e.key === 'Enter' || e.key === ' ') {
      if (e.shiftKey) {
        const id = box ? view?.slots[i] : this.inventory.slots[i];
        if (!id) return;
        act(() => {
          if (box) this.bagOp({ kind: 'take', slot: i }); else this.bagOp({ kind: 'quick', from: i });
          this.invSel = this.boxSel = -1;
        }, `Quick-moved ${name(id)}`);
        return;
      }
      // Same as a click: select, or move the selection here.
      const moving = this.invSel >= 0 && !box;
      const before = moving ? this.inventory.slots[this.invSel] : null;
      const here = box
        ? this.slotLabel('box', i, view?.slots[i] ?? null, view?.counts[i] ?? 0, view)
        : this.slotLabel('bag', i, this.inventory.slots[i], this.inventory.counts[i], view);
      // A keyboard press has no pointerdown to clear a stale post-drag guard.
      act(() => { this.suppressClick = false; slot.click(); }, moving
        ? `Moved ${name(before)} to ${this.slotLabel('bag', i, null, 0, view).replace(/, empty$/, '')}`
        : `Selected ${here}. Press Enter on another slot to move it.`);
      return;
    }
    if (box) return;
    const id = this.inventory.slots[i];
    if (!id) return;
    if (e.code === 'KeyS' && !e.ctrlKey && !e.metaKey) {
      const n = Math.floor(this.inventory.counts[i] / 2);
      if (n < 1) return;
      act(() => this.bagOp({ kind: 'split', from: i, n }), `Split ${n} ${name(id)}`);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const n = this.inventory.counts[i];
      act(() => { this.bagOp({ kind: 'drop', from: i }); this.invSel = -1; }, `Dropped ${n} ${name(id)}`);
    }
  }

  /** Hand one operation to the game (solo-only fallbacks for tests that
   *  build Menus without the hook). */
  private bagOp(op: BagOp): void {
    if (this.opts.onBagOp) { this.opts.onBagOp(op); return; }
    if (op.kind === 'sort') this.inventory.sortBag();
    else if (op.kind === 'move') this.inventory.moveStack(op.from, op.to, op.n);
    else if (op.kind === 'split') this.inventory.splitStack(op.from, op.n);
    else if (op.kind === 'quick') this.inventory.quickMove(op.from);
  }

  /** Quantity the stack controls act on: the slider, or half by default. */
  private stackQty(count: number): number {
    const half = Math.max(1, Math.floor(count / 2));
    return this.splitN > 0 ? Math.min(this.splitN, count) : half;
  }

  /** Buttons of the stack control row under the detail strip. */
  private stackAction(action: string): void {
    const view = this.opts.container?.() ?? null;
    if (action === 'rename' && view) {
      this.boxRenaming = true;
      this.labelDraft = view.label ?? '';
      this.renderInv();
      return;
    }
    if (action === 'saveLabel' || action === 'cancelLabel') {
      if (action === 'saveLabel' && view) this.bagOp({ kind: 'label', label: this.labelDraft });
      this.boxRenaming = false;
      this.renderInv();
      return;
    }
    if (action === 'lootAll') { this.bagOp({ kind: 'takeAll' }); this.boxSel = -1; this.renderInv(); return; }
    if (action === 'depositAll') { this.bagOp({ kind: 'putAll' }); this.invSel = -1; this.renderInv(); return; }
    if (this.boxSel >= 0 && view) {
      const count = view.counts[this.boxSel] ?? 0;
      if (action === 'take') this.bagOp({ kind: 'take', slot: this.boxSel, n: this.stackQty(count) });
      if (action === 'takeStack') this.bagOp({ kind: 'take', slot: this.boxSel });
      this.boxSel = -1;
      this.renderInv();
      return;
    }
    const i = this.invSel;
    if (i < 0 || !this.inventory.slots[i]) return;
    const count = this.inventory.counts[i];
    const n = this.stackQty(count);
    if (action === 'half') { this.splitN = Math.max(1, Math.floor(count / 2)); this.renderInv(); return; }
    if (action === 'split') this.bagOp({ kind: 'split', from: i, n: Math.min(n, count - 1) });
    else if (action === 'drop') this.bagOp({ kind: 'drop', from: i, n });
    else if (action === 'dropStack') this.bagOp({ kind: 'drop', from: i });
    else if (action === 'put') this.bagOp({ kind: 'put', from: i, n });
    this.invSel = -1;
    this.splitN = 0;
    this.renderInv();
  }

  /**
   * Controller shortcuts on the focused slot (the pad navigator's focus):
   * X quick-moves, Y splits off half, RB drops the stack, RT loots all,
   * LT deposits all. Returns true when the panel used the button.
   */
  padInvAction(kind: 'quick' | 'split' | 'drop' | 'lootAll' | 'depositAll', el: HTMLElement | null): boolean {
    if (this.open !== 'inv') return false;
    const view = this.opts.container?.() ?? null;
    if (kind === 'lootAll' || kind === 'depositAll') {
      if (!view) return false;
      this.bagOp({ kind: kind === 'lootAll' ? 'takeAll' : 'putAll' });
      this.renderInv();
      return true;
    }
    const slot = el?.closest<HTMLElement>('.inv-slot');
    if (!slot) return false;
    const i = parseInt(slot.dataset.slot ?? '', 10);
    if (Number.isNaN(i)) return false;
    if (slot.dataset.grid === 'box') {
      if (kind !== 'quick') return false;
      this.bagOp({ kind: 'take', slot: i });
    } else if (this.inventory.slots[i]) {
      const count = this.inventory.counts[i];
      if (kind === 'quick') this.bagOp({ kind: 'quick', from: i });
      else if (kind === 'split') {
        if (count < 2) return true;
        this.bagOp({ kind: 'split', from: i, n: Math.floor(count / 2) });
      } else this.bagOp({ kind: 'drop', from: i });
    }
    this.invSel = this.boxSel = -1;
    this.renderInv();
    return true;
  }

  private dragCancel(): void {
    const d = this.drag;
    this.drag = null;
    d?.ghost?.remove();
    this.invEl?.querySelectorAll('.inv-slot.drag-src,.inv-slot.drag-over').forEach((el) => {
      el.classList.remove('drag-src', 'drag-over');
    });
  }

  private elFor(which: NonNullable<Menus['open']>): HTMLElement | null {
    const map: Record<string, HTMLElement> = {
      craft: this.craftEl, inv: this.invEl, clan: this.clanEl,
      shop: this.shopEl, door: this.doorEl, settings: this.settingsEl,
      cook: this.cookEl,
    };
    return map[which] ?? null;
  }

  /** Show/hide + re-render the open menu. */
  refresh(): void {
    this.craftEl.classList.toggle('hidden', this.open !== 'craft');
    this.cookEl.classList.toggle('hidden', this.open !== 'cook');
    this.invEl.classList.toggle('hidden', this.open !== 'inv');
    this.clanEl.classList.toggle('hidden', this.open !== 'clan');
    this.shopEl.classList.toggle('hidden', this.open !== 'shop');
    this.doorEl.classList.toggle('hidden', this.open !== 'door');
    this.settingsEl.classList.toggle('hidden', this.open !== 'settings');
    if (this.open === 'craft') this.renderCraft();
    if (this.open === 'cook') this.renderCook();
    if (this.open === 'inv') this.renderInv();
    if (this.open === 'clan') this.renderClan();
    if (this.open === 'shop') this.renderShop();
    if (this.open === 'door') this.renderDoor();
    if (this.open === 'settings') this.renderSettings();
  }

  /** Trade-post reach changes rebuild only when the panel is open. */
  refreshShopReach(): void {
    if (this.open !== 'shop') return;
    const near = this.opts.nearShop?.() ?? null;
    if (near !== this.renderedShopPost) this.renderShop();
  }

  /** Door aim changes rebuild only when the panel is open. */
  refreshDoorReach(): void {
    if (this.open !== 'door') return;
    const near = this.opts.nearDoor?.() ?? null;
    if (near !== this.renderedDoor) this.renderDoor();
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
    this.captureSearchFocus();
    const queue = this.opts.craftQueue?.() ?? null;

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

    const shortage = (cost: Record<string, number>, have = (id: string) => inv.count(id), where: Record<string, string> = {}): string => Object.entries(cost)
      .filter(([id, n]) => have(id) < n)
      .map(([id, n]) => `${n - have(id)} ${item(id).name}${where[id] ? ` (${where[id]})` : ''}`).join(' + ');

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
        `<div class="recipe ${cls}" data-item="${r.id}" data-search="${this.esc(`${r.id} ${def.name}`.toLowerCase())}">` +
        `<span class="r-icon">${iconHtml(r.id)}</span>` +
        `<span class="r-name">${def.name}${(r.count ?? 1) > 1 ? ` ×${r.count}` : ''}${tag ? ` <em>${tag}</em>` : ''}${r.smelt && serverCounts ? ` · own ${serverCounts[r.id] ?? 0}` : ''}${steps.length ? `<small class="r-guide">${steps.join(' · ')}</small>` : ''}</span>` +
        `<span class="r-cost">${costHtml(r.cost, r)}</span>` +
        `<button data-recipe="${r.id}" ${unlocked && afford ? '' : 'disabled'}>Craft</button>` +
        (r.smelt ? `<button data-smelt-batch="${r.id}" ${unlocked && afford ? '' : 'disabled'}>Smelt up to ${SMELT_BATCH_LIMIT}</button>` : '') +
        (queue ? `<button class="q-btn" data-queue="${r.id}"${r.smelt ? ' data-batch="1"' : ''} ${unlocked && afford ? '' : 'disabled'}>Queue</button>` : '') +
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

    let queueHtml = '';
    if (queue && queue.jobs.length) {
      const pct = Math.round(Math.min(1, queue.progress / Math.max(queue.duration, 1e-3)) * 100);
      queueHtml = `<div class="craft-queue">
        <div class="cq-head"><span class="cq-title">Craft queue</span><span class="cq-count">${queue.jobs.length}</span><button data-queue-clear>Clear</button></div>
        ${queue.jobs.slice(0, 5).map((j, i) => `<div class="cq-job${i === 0 ? ' cq-active' : ''}">
          <span class="cq-name">${item(j.recipe.id).name}${j.batch ? ' <em>batch</em>' : ''}</span>
          ${i === 0 ? `<span class="cq-bar"><span class="cq-fill" style="width:${pct}%"></span></span>` : ''}
          <button data-queue-cancel="${i}" title="Remove from queue">×</button>
        </div>`).join('')}
        ${queue.jobs.length > 5 ? `<div class="cq-more">+${queue.jobs.length - 5} more</div>` : ''}
      </div>`;
    }

    let html = `<div class="menu-head">
      <h2>Crafting</h2>
      <div class="menu-sub">Level ${level}${furnace ? ' · near furnace' : ''}${nearWb ? ' · at workbench' : ''} · Q / Esc to close</div>
    </div>${queueHtml}<div class="menu-search-row"><input id="craft-search" class="menu-search" type="text" placeholder="Search recipes" autocomplete="off" spellcheck="false" value="${this.esc(this.craftQuery)}"></div><div class="craft-list" tabindex="0" aria-label="Research and recipes">`;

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
        if (!can.ok) status += ` · Gather ${shortage(bp.pageCost, undefined, RESEARCH_SOURCE)}`;
        const enabled = nearWb && can.ok;
        action = `<button data-research="${bp.id}" ${enabled ? '' : 'disabled'}>Research</button>`;
        if (!enabled) dim = true;
      }

      html +=
        `<div class="recipe ${dim ? 'dim' : ''}" data-search="${this.esc(`${bp.name} ${bp.page}`.toLowerCase())}">` +
        `<span class="r-icon">${iconHtml(bp.page)}</span>` +
        `<span class="r-name">${bp.name}<small class="r-guide">${status}</small></span>` +
        `<span class="r-cost">${owned ? '' : costHtml(ready ? bookRecipe.cost : bp.pageCost)}</span>` +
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
    // Patched in place (online the counts push while the player clicks
    // Craft): the button under the pointer and the pad focus survive.
    morphInto(body, html);
    this.applyCraftFilter();
    this.restoreSearchFocus();
    if (this.inspectedRecipe) this.showCraftDetail(this.inspectedRecipe);
    body.querySelector('.craft-list')!.scrollTop = offset;
  }

  /** Hide recipe rows that do not match the crafting search (and empty tiers). */
  private applyCraftFilter(): void {
    const q = this.craftQuery.trim().toLowerCase();
    for (const row of this.craftEl.querySelectorAll<HTMLElement>('.recipe[data-search]')) {
      row.classList.toggle('filtered', !!q && !row.dataset.search!.includes(q));
    }
    for (const tier of this.craftEl.querySelectorAll<HTMLElement>('.tier')) {
      let any = false;
      for (let el = tier.nextElementSibling; el && !el.classList.contains('tier'); el = el.nextElementSibling) {
        if (el.classList.contains('recipe') && !el.classList.contains('filtered')) { any = true; break; }
      }
      tier.classList.toggle('filtered', !!q && !any);
    }
  }

  /** Move the active queue bar without re-rendering the panel. */
  updateQueueProgress(frac: number): void {
    if (this.open !== 'craft') return;
    const fill = this.craftEl.querySelector<HTMLElement>('.cq-active .cq-fill');
    if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
  }

  // ------------------------------------------------------------ inventory

  /** The server answered an inventory intent: the Game already applied it. */
  inventoryAck(_p: Record<string, unknown>): void {
    if (this.open === 'inv') this.renderInv();
  }

  private equip(id: string): void {
    if (!this.opts.onInventoryIntent?.('equip', { item: id })) {
      this.inventory.setWorn(this.inventory.equippedArmour === id ? null : (id as Armour));
    }
    this.renderInv();
  }

  /// ---------------------------------------------------------- campfire

  private renderedFireLit: boolean | null = null;

  /** Dim/brighten the fire rows when the campfire in reach burns out or is
   *  relit while the panel is open. */
  refreshFireReach(): void {
    if (this.open !== 'cook') return;
    const lit = this.opts.fireLit?.() ?? false;
    if (lit !== this.renderedFireLit) this.renderCook();
  }

  private renderCook(): void {
    const lit = this.opts.fireLit?.() ?? false;
    this.renderedFireLit = lit;
    const inv = this.inventory;
    const afford = (r: CookRecipe): boolean =>
      Object.entries(r.cost).every(([id, n]) => inv.count(id) >= n);
    const rows = COOK_RECIPES.map((r) => {
      const ok = lit && afford(r);
      const cost = Object.entries(r.cost)
        .map(([id, n]) => {
          const owned = inv.count(id);
          const label = `${item(id).name}: ${owned} owned, ${n} required`;
          return `<span class="cost ${owned >= n ? '' : 'lack'}" title="${label}" aria-label="${label}">${iconHtml(id)} ${owned}/${n}</span>`;
        })
        .join(' ');
      const effect = [`+${r.hunger} hunger`, r.thirst ? `+${r.thirst} thirst` : '', r.health ? `+${r.health} HP` : '']
        .filter(Boolean).join(', ');
      return `<div class="recipe ${ok ? '' : 'dim'}" data-cook-row="${r.id}">
        <span class="r-icon">${iconHtml(r.id)}</span>
        <span class="r-name">${item(r.id).name}<small class="r-guide">Eat: ${effect}</small></span>
        <span class="r-cost">${cost}</span>
        <button data-cook="${r.id}" ${ok ? '' : 'disabled'}>Cook</button>
      </div>`;
    }).join('');
    const html = `<div class="menu-head">
      <h2>Campfire</h2>
      <div class="menu-sub">E / Esc to close &middot; meals need a lit fire</div>
    </div>
    ${lit ? '' : '<p class="bp-guide">The fire is out. Right-click it with 5 wood to relight.</p>'}
    <div class="tier">Cook a meal</div>${rows}`;
    morphInto(this.cookEl.querySelector('.menu-body')!, html);
  }

  private renderInv(): void {
    // The local layout is the view online too: the Game reconciles it with
    // the server's counts (layout kept) before and after every intent.
    const inv = this.inventory;
    const view = this.opts.container?.() ?? null;
    if (!view) { this.boxSel = -1; this.boxRenaming = false; }
    this.captureSearchFocus();
    const q = this.invQuery.trim().toLowerCase();
    const used = inv.slots.filter(Boolean).length;
    const hint = this.invSel >= 0
      ? `Slot ${this.invSel + 1} selected -- click another to move -- Esc to cancel`
      : view ? 'L loots all -- shift-click deposits or takes -- drag out to drop -- Esc to close'
      : 'Drag to move -- right-drag splits -- shift-click hotbar / backpack -- drag out to drop';
    // Opening a box puts the controller (and keyboard) on its first slot,
    // as Rust does; otherwise the bag's first slot.
    const firstGrid = view ? 'box' : 'bag';
    const kbFocus = this.kbFocus && (this.kbFocus.grid === 'bag' || view) ? this.kbFocus : { grid: firstGrid, slot: 0 };
    const slotHtml = (grid: 'bag' | 'box', i: number, id: string | null, count: number, cls: string[]): string =>
      `<div class="${['inv-slot', ...cls].filter(Boolean).join(' ')}" data-grid="${grid}" data-slot="${i}" data-pad-key="${grid}:${i}"`
      + ` role="gridcell" tabindex="${kbFocus.grid === grid && kbFocus.slot === i ? 0 : -1}"`
      + ` aria-label="${this.esc(this.slotLabel(grid, i, id, count, view))}"`
      + `${cls.includes('sel') ? ' aria-selected="true"' : ''}`
      + `${grid === firstGrid && i === 0 ? ' data-pad-first' : ''}${id ? ` data-rarity="${rarityOf(id)}" title="${item(id).name}"` : ''}>`
      + (id ? `<span class="icon" aria-hidden="true">${iconHtml(id)}</span><span class="count" aria-hidden="true">${count}</span>` : '')
      + `</div>`;
    let html = `<div class="menu-head">
      <h2>Inventory</h2>
      <div class="menu-sub">${hint}</div>
    </div>
    <div class="menu-search-row"><input id="inv-search" class="menu-search" type="text" placeholder="Search items" autocomplete="off" spellcheck="false" value="${this.esc(this.invQuery)}"></div>
    <div class="inv-meta"><span><b>${used}</b> / ${inv.size} slots used</span><span>Hotbar <b>1-6</b></span><span>Backpack <b>7+</b></span>
      <button class="inv-sort" data-sort="bag" title="Tidy the backpack: rarest first, stacks merged. The hotbar keeps its order.">Sort bag</button></div>
    <div class="inv-grid" role="grid" aria-label="Your bag, ${inv.size} slots: hotbar 1 to ${inv.hotbar}, backpack after" aria-describedby="inv-keys-help">`;
    for (let i = 0; i < inv.size; i++) {
      const id = inv.slots[i];
      html += slotHtml('bag', i, id, inv.counts[i], [
        i < inv.hotbar ? 'hot' : '',
        i === this.invSel ? 'sel' : '',
        i === inv.selected ? 'cur' : '',
        q && (!id || !this.itemMatch(id, q)) ? 'filtered' : '',
      ]);
    }
    html += '</div>';
    if (view) {
      const boxUsed = view.slots.filter(Boolean).length;
      const fill = boxUsed >= view.size ? 'full' : boxUsed >= BOX_NEAR_FULL ? 'near' : '';
      const name = this.boxRenaming
        ? `<input id="box-label" class="box-label" data-pad-focus aria-label="Box name" type="text" maxlength="${BOX_LABEL_MAX}" placeholder="${this.esc(view.kind ?? view.title)}"
            autocomplete="off" spellcheck="false" value="${this.esc(this.labelDraft)}">
          <button data-bag-action="saveLabel">Save</button><button data-bag-action="cancelLabel">Cancel</button>`
        : `<span class="box-title">${this.esc(view.title)}</span>`
          + (view.label && view.kind ? `<span class="box-kind">${this.esc(view.kind)}</span>` : '')
          + `<button class="box-rename" data-bag-action="rename" title="Name this box">Rename</button>`;
      html += `<div class="box-head">${name}
        <span class="box-used ${fill}"><b>${boxUsed}</b> / ${view.size}</span>
        <button data-bag-action="lootAll" ${boxUsed ? '' : 'disabled'} title="Loot all (L)">Loot all <kbd>L</kbd></button>
        <button data-bag-action="depositAll" title="Deposit the backpack; the hotbar stays">Deposit all</button></div>`;
      // The keys, right under the box (the sticky detail strip would cover
      // anything placed below the grid once the panel scrolls).
      html += `<div class="box-keys"><span><kbd>L</kbd> Loot all</span><span><kbd>Shift</kbd>+click Deposit / take</span>`
        + `<span>Drag out Drop</span><span>Right-drag Half</span></div>`;
      if (fill === 'full') {
        html += `<div class="box-warn full" role="status">Box full -- no free slots. Only matching stacks can still top up; take something out or place another box.</div>`;
      } else if (fill === 'near') {
        const left = view.size - boxUsed;
        html += `<div class="box-warn near" role="status">Nearly full -- ${left} free slot${left === 1 ? '' : 's'} left</div>`;
      }
      html += `<div class="inv-grid box-grid" role="grid" aria-label="${this.esc(view.title)}, ${view.size} slots, ${boxUsed} used">`;
      for (let i = 0; i < view.size; i++) {
        const id = view.slots[i];
        html += slotHtml('box', i, id, view.counts[i], [
          'box-slot',
          i === this.boxSel ? 'sel' : '',
          q && (!id || !this.itemMatch(id, q)) ? 'filtered' : '',
        ]);
      }
      html += '</div>';
    }
    html += `<p id="inv-keys-help" class="sr-only">Arrow keys move between slots. Enter selects a stack, then Enter on another slot moves it.`
      + ` Shift+Enter quick-moves${view ? ' between bag and box' : ' between hotbar and backpack'}. S splits half, Delete drops the stack.`
      + `${view ? ' L loots all.' : ''} Escape cancels.</p>`;
    html += `<div class="item-detail">${this.invDetailDefault(view)}</div>
    ${this.stackControls(view)}
    <div class="inv-legend"><span class="l-hot">Hotbar</span><span class="l-cur">Equipped</span><span class="l-sel">Selected</span></div>`;
    // Patched in place: a count push mid-drag keeps the drag source, the
    // focused slot (keyboard or pad) and a half-typed search or box name.
    morphInto(this.invEl.querySelector('.menu-body')!, html);
    this.restoreSearchFocus();
    if (this.kbRefocus && this.kbFocus) {
      this.kbRefocus = false;
      const f = this.kbFocus;
      this.invEl.querySelector<HTMLElement>(`.inv-slot[data-grid="${f.grid}"][data-slot="${f.slot}"]`)?.focus();
    }
    if (this.boxRenaming) {
      const field = this.invEl.querySelector<HTMLInputElement>('#box-label');
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }
  }

  /** Split / drop / deposit (bag selection) or take (box selection) row. */
  private stackControls(view: ContainerView | null): string {
    if (this.boxSel >= 0 && view?.slots[this.boxSel]) {
      const count = view.counts[this.boxSel];
      const n = this.stackQty(count);
      return `<div class="stack-ctl">
        ${count > 1 ? `<input id="split-n" type="range" min="1" max="${count}" step="1" value="${n}" /><b id="split-n-val">×${n}</b>` : ''}
        <button data-bag-action="take">Take</button><button data-bag-action="takeStack">Take stack</button></div>`;
    }
    const i = this.invSel;
    const id = i >= 0 ? this.inventory.slots[i] : null;
    if (!id) return '';
    const count = this.inventory.counts[i];
    const n = this.stackQty(count);
    return `<div class="stack-ctl">
      ${count > 1 ? `<button data-bag-action="half">Half</button>
        <input id="split-n" type="range" min="1" max="${count - 1}" step="1" value="${Math.min(n, count - 1)}" />
        <b id="split-n-val">×${Math.min(n, count - 1)}</b>
        <button data-bag-action="split">Split</button>` : ''}
      <button data-bag-action="drop">Drop</button>
      <button data-bag-action="dropStack">Drop stack</button>
      ${view ? '<button data-bag-action="put">Deposit</button>' : ''}</div>`;
  }

  /** Dim (never move) slots that do not match the inventory search. */
  private applyInvFilter(): void {
    const q = this.invQuery.trim().toLowerCase();
    const view = this.opts.container?.() ?? null;
    for (const slot of this.invEl.querySelectorAll<HTMLElement>('.inv-slot')) {
      const i = parseInt(slot.dataset.slot ?? '', 10);
      const id = slot.dataset.grid === 'box' ? view?.slots[i] ?? null : this.inventory.slots[i];
      slot.classList.toggle('filtered', !!q && (!id || !this.itemMatch(id, q)));
    }
  }

  private invDetailDefault(view: ContainerView | null = this.opts.container?.() ?? null): string {
    const inv = this.inventory;
    if (this.boxSel >= 0 && view?.slots[this.boxSel]) {
      const id = view.slots[this.boxSel]!;
      return this.detailHtml(id, `${this.esc(view.title)} &middot; slot ${this.boxSel + 1}<br>x${view.counts[this.boxSel]}`);
    }
    const i = this.invSel >= 0 ? this.invSel : inv.selectedId() ? inv.selected : inv.slots.findIndex(Boolean);
    if (i < 0) return '<span class="id-empty">Backpack empty -- gather or craft something to carry</span>';
    const id = inv.slots[i];
    if (!id) return `<span class="id-empty">Empty slot ${i + 1}</span>`;
    return this.detailHtml(id, `Slot ${i + 1} / ${inv.size} &middot; x${inv.counts[i]}<br>${i < inv.hotbar ? 'Hotbar' : 'Backpack'}`)
      + this.equipButton(id, inv);
  }

  // ------------------------------------------------------------ clan

  private renderClan(): void {
    const prev = this.clanEl.querySelector<HTMLInputElement>('#clan-name')?.value ?? '';
    const view = this.opts.clan?.() ?? null;
    const nearby = view?.clan ? this.opts.nearby?.() ?? [] : [];

    let html = `<div class="menu-head">
      <h2>Clan</h2>
      <div class="menu-sub">C / Esc to close &middot; server-owned &middot; private receipts</div>
    </div><div class="clan-body">`;

    if (!view) {
      html += `<div class="clan-empty">Clans are available in online worlds.<br><span>Join a server to create or accept a clan.</span></div></div>`;
    } else {
      html += `<div class="clan-status">${view.status || (view.clan ? `Clan ${view.clan}` : 'No clan yet. Found one below or accept an invite.')}</div>`;

      if (view.invite && !view.clan) {
        html += `<section class="clan-card clan-invite">
          <div class="clan-card-head"><h3>Invite pending</h3><span class="clan-chip">JOIN</span></div>
          <div class="clan-invite-row">
            <span>From <b>${view.invite.from}</b></span>
            <span class="clan-name">${view.invite.clan}</span>
            <button data-clan="accept">Accept</button>
          </div>
        </section>`;
      }

      if (!view.clan) {
        html += `<section class="clan-card">
          <div class="clan-card-head"><h3>Found a clan</h3><span class="clan-chip">OPEN</span></div>
          <div class="clan-create">
            <input id="clan-name" maxlength="24" placeholder="Clan name" autocomplete="off" value="${prev.replace(/"/g, '&quot;')}" />
            <button data-clan="create">Create</button>
          </div>
          <p class="clan-note">Clan names are server-wide and unique. Once inside, invite nearby players and share one 24-slot box.</p>
        </section>`;
      } else {
        html += `<section class="clan-card">
          <div class="clan-card-head"><h3>${view.clan}</h3><button class="clan-danger" data-clan="leave">Leave</button></div>
          <ul class="clan-roster">${view.members.map((m, i) =>
            `<li><span class="clan-idx">${String(i + 1).padStart(2, '0')}</span><span class="clan-member">${m.name}</span><span class="clan-tag">#${m.id}</span></li>`).join('')}
          </ul>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Invite nearby</h3><span class="clan-chip">${nearby.length} ONLINE</span></div>
          ${nearby.length
            ? `<div class="clan-chips">${nearby.slice(0, 12).map((p) =>
                `<button class="clan-invite" data-clan="invite" data-target="${p.id}">${p.name}<small>#${p.id}</small></button>`).join('')}</div>`
            : '<p class="clan-note">No other players nearby.</p>'}
        </section>
        <section class="clan-storage">
          <div class="clan-box">
            <div class="clan-card-head"><h3>Your bag</h3></div>
            ${this.clanRows(this.bagCounts(), undefined)}
          </div>
          <div class="clan-box">
            <div class="clan-card-head"><h3>Shared box</h3><span class="clan-chip">SERVER</span></div>
            ${this.clanRows(undefined, view.storage)}
          </div>
        </section>`;
      }
      html += '</div>';
    }
    // Patched in place: server pushes (bag counts, roster, the shared box)
    // redraw this panel while the player is clicking its buttons.
    morphInto(this.clanEl.querySelector('.menu-body')!, html);
  }

  /** Authoritative bag counts when online, else the local inventory totals. */
  private bagCounts(): Record<string, number> {
    const net = this.opts.smeltCounts?.();
    if (net) return net;
    const totals: Record<string, number> = {};
    const inv = this.inventory;
    for (let i = 0; i < inv.size; i++) {
      const id = inv.slots[i];
      if (id) totals[id] = (totals[id] ?? 0) + inv.counts[i];
    }
    return totals;
  }

  /** Bag rows offer deposit; box rows offer withdraw. Counts are live mirrors. */
  private clanRows(bag?: Record<string, number>, box?: Record<string, number>): string {
    const rows: string[] = [];
    if (bag) {
      for (const [id, n] of Object.entries(bag)) if (n > 0) rows.push(this.clanRow(id, n, 'deposit'));
    } else if (box) {
      for (const [id, n] of Object.entries(box)) if (n > 0) rows.push(this.clanRow(id, n, 'withdraw'));
    }
    if (!rows.length) return '<p class="clan-note">Empty.</p>';
    return rows.join('');
  }

  private clanRow(id: string, n: number, op: 'deposit' | 'withdraw'): string {
    return `<div class="clan-item">
      <span class="clan-ico">${iconHtml(id)}</span>
      <span class="clan-item-name" title="${item(id).name}">${item(id).name}</span>
      <span class="clan-item-count">&times;${n}</span>
      <button data-clan="${op}" data-item="${id}" data-n="1">${op === 'deposit' ? '+' : '-'}1</button>
      <button data-clan="${op}" data-item="${id}" data-n="${n}">ALL</button>
    </div>`;
  }

  // ------------------------------------------------------------ trade post

  private renderShop(): void {
    const near = this.opts.nearShop?.() ?? null;
    this.renderedShopPost = near;
    const view = this.opts.shop?.() ?? null;
    const counts = this.opts.shopCounts?.() ?? {};
    const prev = {
      item: this.shopEl.querySelector<HTMLSelectElement>('#shop-item')?.value ?? '',
      count: this.shopEl.querySelector<HTMLInputElement>('#shop-count')?.value ?? '',
      price: this.shopEl.querySelector<HTMLInputElement>('#shop-price')?.value ?? '',
    };
    const listings = view && (near === null || view.postId === near) ? view.listings : [];

    let html = `<div class="menu-head">
      <h2>Trade Post</h2>
      <div class="menu-sub">B / Esc to close &middot; server-owned &middot; private receipts</div>
    </div><div class="shop-body">`;

    if (!view) {
      html += `<div class="clan-empty">Trade posts are available in online worlds.<br><span>Join a server and stand at a trade post.</span></div></div>`;
    } else {
      html += `<div class="clan-status">${view.status || 'Stand at a trade post to browse.'}</div>`;
      if (near === null) {
        html += `<section class="clan-card"><p class="clan-note">No trade post within reach. Stand within 6 m of one.</p></section></div>`;
      } else {
        html += `<section class="clan-card">
          <div class="clan-card-head"><h3>Trade Post #${near}</h3><button data-shop="browse">Refresh</button></div>
          <div class="shop-wallet">
            <span>Held payment</span><b>${view.pendingScrap} scrap</b>
            <button data-shop="collect" ${view.pendingScrap > 0 ? '' : 'disabled'}>Collect</button>
          </div>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Listings</h3><span class="clan-chip">${listings.length}</span></div>
          ${listings.length ? listings.map((l) => `<div class="clan-item shop-listing" data-listing="${l.id}">
            <span class="clan-ico">${iconHtml(l.item)}</span>
            <span class="clan-item-name">${item(l.item).name} &times;${l.count}</span>
            <span class="clan-item-count">${l.price} scrap</span>
            <button data-shop="buy" data-listing="${l.id}">Buy</button>
            <button data-shop="cancel" data-listing="${l.id}" class="shop-owner">Cancel</button>
          </div>`).join('') : '<p class="clan-note">No listings yet. The post owner can escrow a stack below.</p>'}
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>List a stack</h3><span class="clan-chip">OWNER</span></div>
          <div class="shop-list-form">
            <select id="shop-item">${Object.entries(counts).filter(([, n]) => n > 0).map(([id, n]) =>
              `<option value="${id}"${prev.item === id ? ' selected' : ''}>${item(id).name} ×${n}</option>`).join('')}</select>
            <input id="shop-count" type="number" min="1" placeholder="Count" value="${prev.count}" />
            <input id="shop-price" type="number" min="1" placeholder="Scrap" value="${prev.price}" />
            <button data-shop="list">List</button>
          </div>
          <p class="clan-note">The stack leaves your bag into server escrow. Ownership, price and payment are checked server-side.</p>
        </section></div>`;
      }
    }
    // Patched in place: browse receipts and snapshot reach updates redraw
    // this panel while the player is clicking Buy / Collect / List.
    morphInto(this.shopEl.querySelector('.menu-body')!, html);
  }

  // ------------------------------------------------------------ door

  private renderDoor(): void {
    const near = this.opts.nearDoor?.() ?? null;
    this.renderedDoor = near;
    const view = this.opts.door?.() ?? null;
    const known = !!view && near !== null && (view.placedId === near || view.placedId === null);
    const locked = known ? view!.locked : null;
    const open = known ? view!.open : null;
    const stateChip = open ? 'OPEN' : open === false ? 'CLOSED' : 'UNKNOWN';

    let html = `<div class="menu-head">
      <h2>Door</h2>
      <div class="menu-sub">O / Esc to close &middot; server-owned &middot; codes never shown</div>
    </div><div class="door-body">`;

    if (!view) {
      html += `<div class="clan-empty">Doors are controlled in online worlds.<br><span>Join a server and aim at a door.</span></div></div>`;
    } else {
      html += `<div class="clan-status">${view.status || 'Aim at a door within reach.'}</div>`;
      if (near === null) {
        html += `<section class="clan-card"><p class="clan-note">No door in reach. Aim at a door within 6 m.</p></section></div>`;
      } else {
        html += `<section class="clan-card">
          <div class="clan-card-head"><h3>Door #${near}</h3><span class="clan-chip">${stateChip}</span></div>
          <div class="door-state">
            <span class="door-pill ${locked ? 'bad' : locked === false ? 'ok' : ''}">${locked === null ? 'LOCK UNKNOWN' : locked ? 'LOCKED' : 'UNLOCKED'}</span>
            <span class="door-pill ${open ? 'ok' : ''}">${open === null ? 'POSITION UNKNOWN' : open ? 'OPEN' : 'CLOSED'}</span>
          </div>
          <div class="door-code">
            <input id="door-code" type="password" inputmode="numeric" maxlength="12" placeholder="4-12 digit code" autocomplete="off" />
            <button data-door="open">Open</button>
            <button data-door="close">Close</button>
          </div>
          <div class="door-owner">
            <span class="clan-chip">OWNER</span>
            <button data-door="lock">Set lock</button>
            <button data-door="clear" class="shop-owner">Clear lock</button>
          </div>
          <p class="clan-note">Codes go straight to the server and are never shown again. Anyone in reach can close an open door; owner-only actions are checked server-side.</p>
        </section></div>`;
      }
    }
    morphInto(this.doorEl.querySelector('.menu-body')!, html);
  }

  // ------------------------------------------------------------ settings

  private renderSettings(): void {
    const s = this.opts.graphics?.();
    const a = this.opts.audio?.() ?? null;
    const k = this.opts.keybinds?.() ?? null;
    const tabBtn = (id: Menus['settingsTab'], label: string): string =>
      `<button data-set-tab="${id}" class="${this.settingsTab === id ? 'on' : ''}">${label}</button>`;

    let body = '';
    if (this.settingsTab === 'graphics') {
      if (!s) return;
      const pct = Math.round(s.resolutionScale * 100);
      const presetBtn = (id: 'low' | 'medium' | 'high', label: string): string =>
        `<button data-graphics="preset" data-value="${id}" class="${s.preset === id ? 'on' : ''}">${label}</button>`;
      const toggle = (key: 'shadows' | 'ssao' | 'bloom', label: string, on: boolean): string =>
        `<button class="set-toggle ${on ? 'on' : ''}" data-graphics="toggle" data-key="${key}" aria-pressed="${on}">${label}<b>${on ? 'ON' : 'OFF'}</b></button>`;
      body = `
        <section class="clan-card">
          <div class="clan-card-head"><h3>Quality preset</h3><span class="clan-chip">${s.preset.toUpperCase()}</span></div>
          <div class="set-presets">${presetBtn('low', 'Low')}${presetBtn('medium', 'Medium')}${presetBtn('high', 'High')}</div>
          <p class="clan-note">Low drops resolution, shadows, SSAO, bloom and view distance; High is the full look. A preset can be tuned below.</p>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Display</h3><span class="clan-chip">LIVE</span></div>
          <label class="set-row"><span>Resolution scale</span>
            <input id="gfx-scale" type="range" min="0.5" max="1" step="0.05" value="${s.resolutionScale}" />
            <b id="gfx-scale-val">${pct}%</b></label>
          <label class="set-row"><span>Render distance cap</span>
            <input id="gfx-dist" type="range" min="2" max="4" step="1" value="${s.renderDistance}" />
            <b id="gfx-dist-val">${s.renderDistance * 64} m</b></label>
          <p class="clan-note">The view distance still shrinks on its own when frames run long; this is its ceiling.</p>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Effects</h3></div>
          <div class="set-toggles">${toggle('shadows', 'Shadows', s.shadows)}${toggle('ssao', 'SSAO', s.ssao)}${toggle('bloom', 'Bloom', s.bloom)}</div>
        </section>`;
    } else if (this.settingsTab === 'audio') {
      const row = (id: 'master' | 'sfx' | 'music', label: string, v: number): string =>
        `<label class="set-row"><span>${label}</span>
          <input id="aud-${id}" type="range" min="0" max="100" step="5" value="${Math.round(v * 100)}" />
          <b id="aud-${id}-val">${Math.round(v * 100)}%</b></label>`;
      body = a ? `
        <section class="clan-card">
          <div class="clan-card-head"><h3>Mix</h3><span class="clan-chip">LIVE</span></div>
          ${row('master', 'Master', a.master)}
          ${row('sfx', 'Effects', a.sfx)}
          ${row('music', 'Music &amp; ambience', a.music)}
          <p class="clan-note">Saved on this device. Effects covers guns, harvest and UI; music rides the ambient beds (birds, crickets, wind, water, fire, rain).</p>
        </section>` : '';
    } else if (this.settingsTab === 'controller') {
      const pad = this.opts.gamepad?.() ?? null;
      if (pad) {
        const s = pad.settings;
        const groups = new Map<string, typeof PAD_BINDS>();
        for (const def of PAD_BINDS) {
          const list = groups.get(def.group) ?? [];
          list.push(def);
          groups.set(def.group, list);
        }
        let rows = '';
        for (const [group, defs] of groups) {
          rows += `<div class="kb-group"><div class="kb-group-name">${group}</div>` + defs.map((def) => {
            const waiting = this.pendingPadRebind === def.id;
            const label = padButtonLabel(s.bindings[def.id]);
            const face = /^[ABXY]$/.test(label) ? ` pad-face pad-${label.toLowerCase()}` : '';
            return `<div class="kb-row"><span>${def.label}</span>
              <button class="kb-key${waiting ? ' waiting' : ''}" data-pad-bind="${def.id}">${waiting ? 'Press a button…' : `<kbd class="glyph${face}">${label}</kbd>`}</button></div>`;
          }).join('') + '</div>';
        }
        body = `
        <section class="clan-card">
          <div class="clan-card-head"><h3>Controller</h3><span class="clan-chip">${pad.connected ? 'CONNECTED' : 'NONE'}</span></div>
          <p class="clan-note pad-status">${pad.connected
            ? `Using ${pad.connected.replace(/</g, '&lt;').slice(0, 60)}`
            : 'No controller detected. Connect one and press any button.'}</p>
          <label class="set-row"><span>Stick deadzone</span>
            <input id="pad-deadzone" type="range" min="0.05" max="0.4" step="0.01" value="${s.deadzone}" />
            <b id="pad-deadzone-val">${Math.round(s.deadzone * 100)}%</b></label>
          <label class="set-row"><span>Look sensitivity</span>
            <input id="pad-look" type="range" min="0.3" max="3" step="0.1" value="${s.lookSensitivity}" />
            <b id="pad-look-val">${s.lookSensitivity.toFixed(1)}×</b></label>
          <div class="set-toggles"><button class="set-toggle ${s.invertY ? 'on' : ''}" data-pad-invert aria-pressed="${s.invertY}">Invert look Y<b>${s.invertY ? 'ON' : 'OFF'}</b></button></div>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Buttons</h3><span class="clan-chip">THIS DEVICE</span></div>
          <div class="kb-groups">${rows}</div>
          <div class="kb-foot">
            <button data-pad-reset>Reset defaults</button>
            <span>Select an action, then press its new button. A button already in use swaps. Menus always use A to select and B to go back.</span>
          </div>
        </section>`;
      }
    } else if (this.settingsTab === 'access') {
      const acc = this.opts.accessibility?.() ?? null;
      if (acc) {
        const pct = Math.round(acc.uiScale * 100);
        const paletteBtn = (p: typeof PALETTES[number]): string =>
          `<button data-a11y-palette="${p.id}" class="${acc.palette === p.id ? 'on' : ''}" title="${p.note}">`
          + `<span class="pal-sw pal-${p.id}"><i class="sw-u"></i><i class="sw-r"></i><i class="sw-e"></i><i class="sw-t"></i></span>${p.label}</button>`;
        const note = PALETTES.find((p) => p.id === acc.palette)?.note ?? '';
        body = `
        <section class="clan-card">
          <div class="clan-card-head"><h3>Interface size</h3><span class="clan-chip">LIVE</span></div>
          <label class="set-row"><span>UI scale</span>
            <input id="acc-scale" type="range" min="${UI_SCALE_MIN}" max="${UI_SCALE_MAX}" step="0.05" value="${acc.uiScale}" />
            <b id="acc-scale-val">${pct}%</b></label>
          <p class="clan-note">Scales the HUD, menus and touch controls together.</p>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Colour palette</h3><span class="clan-chip">${acc.palette === 'default' ? 'DEFAULT' : 'COLOUR-BLIND SAFE'}</span></div>
          <div class="set-presets pal-row">${PALETTES.map(paletteBtn).join('')}</div>
          <p class="clan-note">${note} Applies to rarity, hit markers, damage numbers and health / threat cues.</p>
        </section>
        <section class="clan-card">
          <div class="clan-card-head"><h3>Captions</h3></div>
          <div class="set-toggles"><button class="set-toggle ${acc.captions ? 'on' : ''}" data-a11y-captions aria-pressed="${acc.captions}">Sound captions<b>${acc.captions ? 'ON' : 'OFF'}</b></button></div>
          <p class="clan-note">On-screen captions with direction and distance for nearby gunshots, creatures noticing you, low health and thunder.</p>
          <div class="set-toggles"><button class="set-toggle ${acc.threatCues ? 'on' : ''}" data-a11y-threat aria-pressed="${acc.threatCues}">Threat cues<b>${acc.threatCues ? 'ON' : 'OFF'}</b></button></div>
          <p class="clan-note">An eye over a creature that has noticed you (an edge ping when it is off-screen) and arcs around the crosshair showing where damage came from.</p>
        </section>`;
      }
    } else if (k) {
      const groups = new Map<string, typeof KEYBINDS>();
      for (const def of KEYBINDS) {
        const list = groups.get(def.group) ?? [];
        list.push(def);
        groups.set(def.group, list);
      }
      let rows = '';
      for (const [group, defs] of groups) {
        rows += `<div class="kb-group"><div class="kb-group-name">${group}</div>` + defs.map((def) => {
          const waiting = this.pendingRebind === def.id;
          return `<div class="kb-row"><span>${def.label}</span>
            <button class="kb-key${waiting ? ' waiting' : ''}" data-keybind="${def.id}">${waiting ? 'Press a key…' : keyLabel(k[def.id])}</button></div>`;
        }).join('') + '</div>';
      }
      body = `
        <section class="clan-card">
          <div class="clan-card-head"><h3>Keybinds</h3><span class="clan-chip">THIS DEVICE</span></div>
          <div class="kb-groups">${rows}</div>
          <div class="kb-foot">
            <button data-keybind-reset>Reset defaults</button>
            <span>Click a key, then press its replacement. Esc cancels; a key already in use swaps.</span>
          </div>
        </section>`;
    }

    this.settingsEl.querySelector('.menu-body')!.innerHTML = `<div class="menu-head">
      <h2>Settings</h2>
      <div class="menu-sub">Saved on this device &middot; P / Esc to close</div>
    </div><div class="clan settings-body">
      <div class="set-tabs">${tabBtn('graphics', 'Graphics')}${tabBtn('audio', 'Audio')}${tabBtn('keys', 'Keys')}${tabBtn('controller', 'Controller')}${tabBtn('access', 'Access')}</div>
      ${body}
    </div>`;
  }
}
