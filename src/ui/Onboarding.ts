import { codeFor, keyLabel } from '../game/keybinds';

/**
 * First-hour onboarding: contextual one-line tips and a small objective
 * tracker, shown only for the first minutes of a save and then never again.
 *
 * Design:
 *  - every tip and objective is driven by a real action (a harvest, a craft,
 *    a placement, eating, drinking) or a real state (hunger/thirst low), never
 *    by a timer alone, so help arrives exactly when it is useful
 *  - one tip is on screen at a time; others queue and follow after it fades
 *  - state (tips shown, objectives done) persists per save in localStorage,
 *    so a reload does not repeat what the player already did
 *  - the DOM is built once and only text/classes change afterwards
 */
export type StarterEvent = 'harvest' | 'craft' | 'build' | 'eat' | 'drink';

/** What the game knows each frame that the tips can react to. */
export interface OnboardingCtx {
  hunger: number;
  thirst: number;
  inWater: boolean;
  /** A food item is in the bag. */
  hasFood: boolean;
}

interface Persisted {
  seen: string[];
  done: StarterEvent[];
}

interface TipDef {
  id: string;
  text: (ctx: OnboardingCtx) => string;
  when: (ctx: OnboardingCtx, state: Onboarding, t: number) => boolean;
  /** The advice no longer applies (the player already did that step of the
   *  starter chain): drop it from the queue, or retire it if on screen.
   *  Need tips (eat, drink) recur, so they never go stale. */
  stale?: (ctx: OnboardingCtx, state: Onboarding) => boolean;
}

const OBJECTIVES: { id: StarterEvent; label: string }[] = [
  { id: 'harvest', label: 'Gather wood or stone' },
  { id: 'craft', label: 'Craft your first item' },
  { id: 'build', label: 'Place a structure' },
  { id: 'eat', label: 'Eat something' },
  { id: 'drink', label: 'Drink water' },
];

const TIP_MS = 7000;
const TIP_FADE_MS = 400;
const COMPLETE_HOLD_MS = 6000;

/** Live key label for a rebindable action, so a tip never names a stale key. */
const key = (a: 'build' | 'interact'): string => `<kbd>${keyLabel(codeFor(a))}</kbd>`;

const TIPS: TipDef[] = [
  {
    id: 'tip-harvest',
    text: () => 'Hold <kbd>LMB</kbd> on a tree or rock to gather materials',
    when: (_c, _s, t) => t > 3,
    stale: (_c, s) => s.isDone('harvest'),
  },
  {
    id: 'tip-craft',
    text: () => 'Press <kbd>Q</kbd> to craft · a campfire needs 100 wood',
    when: (_c, s) => s.isDone('harvest'),
    // Shown after the first harvest, it used to stay up after the first
    // craft too (CONFLUENCE-AUDIT H).
    stale: (_c, s) => s.isDone('craft'),
  },
  {
    id: 'tip-build',
    text: () => `Press ${key('build')} for build mode · <kbd>RMB</kbd> places the piece`,
    when: (_c, s) => s.isDone('craft'),
    stale: (_c, s) => s.isDone('build'),
  },
  {
    id: 'tip-eat',
    text: () => `Hunger is dropping · select food and press ${key('interact')} to eat`,
    when: (c) => c.hunger < 60 && c.hasFood,
  },
  {
    id: 'tip-drink',
    text: (c) => c.inWater
      ? 'Thirst is dropping · press <kbd>R</kbd> to drink'
      : 'Thirst is dropping · stand in water and press <kbd>R</kbd> to drink',
    when: (c) => c.thirst < 60,
  },
];

export class Onboarding {
  private key = '';
  private seen = new Set<string>();
  private done = new Set<StarterEvent>();
  private complete = false;
  private t = 0;

  /** Queued tips (ids), the one on screen and its remaining time. */
  private queue: string[] = [];
  private showing: string | null = null;
  private showT = 0;

  private tipEl: HTMLElement | null = null;
  private objEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private rows = new Map<StarterEvent, HTMLElement>();
  private completeT = -1;
  private lastHint = '';
  private enabled = true;

  /** Off (sandbox): nothing is shown and update() is a no-op. */
  setEnabled(on: boolean): void {
    this.enabled = on;
    for (const el of [this.tipEl, this.objEl, this.hintEl]) if (el) el.hidden = !on;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Bind to one save's storage; loads what this save already saw. */
  configure(key: string): void {
    this.key = `grit-onboarding-v1:${key}`;
    try {
      const raw = localStorage.getItem(this.key);
      const data = raw ? (JSON.parse(raw) as Persisted) : null;
      this.seen = new Set(data?.seen ?? []);
      this.done = new Set(data?.done ?? []);
    } catch {
      this.seen = new Set();
      this.done = new Set();
    }
    this.complete = this.done.size >= OBJECTIVES.length;
    // The HUD may already be mounted: reflect the loaded state.
    for (const [id, row] of this.rows) row.classList.toggle('done', this.done.has(id));
    this.objEl?.classList.toggle('done', this.complete);
  }

  private save(): void {
    if (!this.key) return;
    try {
      localStorage.setItem(this.key, JSON.stringify({ seen: [...this.seen], done: [...this.done] }));
    } catch {
      // Private mode / storage full: the state lives for this session.
    }
  }

  /** Bind the HUD elements (called once by Hud). */
  mount(hosts: { tips: HTMLElement; objectives: HTMLElement; hint: HTMLElement }): void {
    this.tipEl = hosts.tips;
    this.objEl = hosts.objectives;
    this.hintEl = hosts.hint;
    this.objEl.textContent = '';
    for (const o of OBJECTIVES) {
      const row = document.createElement('div');
      row.className = 'obj-row';
      row.dataset.obj = o.id;
      row.innerHTML = '<span class="obj-mark"></span><span class="obj-label"></span>';
      row.querySelector('.obj-label')!.textContent = o.label;
      this.objEl.appendChild(row);
      this.rows.set(o.id, row);
    }
    for (const [id, row] of this.rows) row.classList.toggle('done', this.done.has(id as StarterEvent));
    this.objEl.classList.toggle('done', this.complete);
  }

  isDone(e: StarterEvent): boolean {
    return this.done.has(e);
  }

  get objectivesDone(): StarterEvent[] {
    return [...this.done];
  }

  get tipsSeen(): string[] {
    return [...this.seen];
  }

  /** A real action happened. Completes its objective and persists. */
  event(e: StarterEvent): void {
    if (!this.done.has(e)) {
      this.done.add(e);
      this.rows.get(e)?.classList.add('done');
      this.save();
      if (this.done.size >= OBJECTIVES.length && !this.complete) {
        this.complete = true;
        this.completeT = 0;
      }
    }
  }

  /** Per-frame: advance the tip schedule, the empty-state hint and the
   *  completion fade. Cheap: a few comparisons, DOM writes only on change. */
  update(dt: number, ctx: OnboardingCtx): void {
    if (!this.enabled) return;
    this.t += dt;

    // Empty-state hint above the hotbar: only until the first harvest.
    if (this.hintEl) {
      const hint = this.done.has('harvest') ? '' : 'Gather wood and stone · hold LMB on a tree or rock';
      if (hint !== this.lastHint) {
        this.lastHint = hint;
        this.hintEl.textContent = hint;
        this.hintEl.classList.toggle('on', hint !== '');
      }
    }

    // Queue newly eligible tips (each at most once per save); queued tips
    // that went stale are dropped unseen.
    for (const tip of TIPS) {
      if (this.seen.has(tip.id) || this.queue.includes(tip.id) || this.showing === tip.id) continue;
      if (tip.when(ctx, this, this.t) && !tip.stale?.(ctx, this)) this.queue.push(tip.id);
    }
    this.queue = this.queue.filter((id) => !TIPS.find((d) => d.id === id)?.stale?.(ctx, this));

    // Show / fade the current tip. A tip that went stale on screen leaves
    // now rather than finishing its seven seconds.
    if (this.showing) {
      const def = TIPS.find((d) => d.id === this.showing);
      if (def?.stale?.(ctx, this)) this.showT = TIP_MS + TIP_FADE_MS;
      this.showT += dt * 1000;
      if (this.showT > TIP_MS + TIP_FADE_MS) {
        this.showing = null;
        if (this.tipEl) {
          this.tipEl.classList.remove('on');
          this.tipEl.textContent = '';
        }
      }
    } else if (this.queue.length && this.tipEl) {
      const id = this.queue.shift()!;
      const def = TIPS.find((d) => d.id === id)!;
      this.showing = id;
      this.showT = 0;
      this.seen.add(id);
      this.save();
      this.tipEl.innerHTML = def.text(ctx);
      this.tipEl.classList.add('on');
    }

    // All starter goals done: hold the line briefly, then recede for good.
    if (this.completeT >= 0) {
      this.completeT += dt * 1000;
      if (this.completeT < COMPLETE_HOLD_MS) {
        this.objEl?.classList.remove('done');
      } else {
        this.objEl?.classList.add('done');
        this.completeT = -1;
      }
    }
  }

  /** Test hook: forget everything for this save (memory and storage). */
  reset(): void {
    this.seen.clear();
    this.done.clear();
    this.complete = false;
    this.completeT = -1;
    this.t = 0;
    this.queue = [];
    this.showing = null;
    this.showT = 0;
    if (this.key) {
      try { localStorage.removeItem(this.key); } catch { /* private mode */ }
    }
    for (const row of this.rows.values()) row.classList.remove('done');
    this.objEl?.classList.remove('done');
    this.tipEl?.classList.remove('on');
    if (this.tipEl) this.tipEl.textContent = '';
  }
}
