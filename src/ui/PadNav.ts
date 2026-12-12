/**
 * Controller navigation for menus and the pause screen: the D-pad or left
 * stick moves a visible focus between the controls of the open panel by
 * their on-screen position, A presses the focused control and left/right
 * step a focused slider.
 *
 * Panels re-render their HTML often (a tab click, an inventory change), so
 * the focus is remembered by the element's identity (id + data attributes)
 * and found again in the new markup.
 */
export type NavDir = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE = [
  'button:not([disabled])',
  'input[type="range"]',
  '.inv-slot',
  '[data-pad-focus]',
].join(',');

export class PadNav {
  current: HTMLElement | null = null;
  private currentKey = '';

  /** Controls of a root that are visible and reachable. */
  candidates(root: HTMLElement): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
      if (el.closest('.hidden')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  /** Identity that survives a re-render of the same control. */
  private keyOf(el: HTMLElement): string {
    const data = Object.entries(el.dataset).filter(([k]) => k !== 'rel').map(([k, v]) => `${k}=${v}`).sort().join('&');
    return `${el.tagName}#${el.id}|${data}|${el.textContent?.trim().slice(0, 24) ?? ''}`;
  }

  /** Keep a valid focus inside `root`: the same control after a re-render,
   *  else the first one. Returns the focused element. */
  ensure(root: HTMLElement | null): HTMLElement | null {
    if (!root) { this.clear(); return null; }
    const list = this.candidates(root);
    if (this.current && list.includes(this.current)) return this.current;
    const again = this.currentKey ? list.find((el) => this.keyOf(el) === this.currentKey) : undefined;
    // A panel can name where focus starts (the first inventory slot rather
    // than a header button).
    this.mark(again ?? list.find((el) => el.hasAttribute('data-pad-first')) ?? list[0] ?? null);
    return this.current;
  }

  /** Move toward `dir`: nearest control whose centre lies that way,
   *  weighting sideways drift so rows and columns feel straight. */
  move(root: HTMLElement | null, dir: NavDir): boolean {
    if (!root) return false;
    const from = this.ensure(root);
    if (!from) return false;
    if (dir === 'left' || dir === 'right') {
      if (this.adjust(from, dir === 'right' ? 1 : -1)) return true;
    }
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best: HTMLElement | null = null;
    let bestScore = Infinity;
    for (const el of this.candidates(root)) {
      if (el === from) continue;
      const r = el.getBoundingClientRect();
      const dx = r.left + r.width / 2 - ax, dy = r.top + r.height / 2 - ay;
      const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
      const perp = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
      if (along <= 2) continue;
      const score = along + perp * 2.5;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (!best) return false;
    this.mark(best);
    return true;
  }

  /** Step a focused slider; false when the focus is not a slider. */
  adjust(el: HTMLElement, step: number): boolean {
    if (!(el instanceof HTMLInputElement) || el.type !== 'range') return false;
    const before = el.value;
    if (step > 0) el.stepUp(); else el.stepDown();
    if (el.value !== before) el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  /** Press the focused control. Returns the element pressed, if any. */
  confirm(root: HTMLElement | null): HTMLElement | null {
    const el = this.ensure(root);
    if (!el) return null;
    if (el instanceof HTMLInputElement && el.type === 'range') return el;
    el.click();
    return el;
  }

  mark(el: HTMLElement | null): void {
    if (this.current && this.current !== el) this.current.classList.remove('pad-focus');
    this.current = el;
    if (!el) { this.currentKey = ''; return; }
    this.currentKey = this.keyOf(el);
    el.classList.add('pad-focus');
    if (typeof el.focus === 'function' && el.tabIndex >= 0) el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    // Focus acts as hover, so detail strips (inventory, recipes) follow it.
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  }

  clear(): void {
    this.current?.classList.remove('pad-focus');
    this.current = null;
    this.currentKey = '';
  }
}
