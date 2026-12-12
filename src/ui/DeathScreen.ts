/**
 * What happened when the player died, and what to do next.
 *
 *  - Online the server holds a dead player for a few seconds before it
 *    respawns them: a full death screen covers that wait with the cause,
 *    how long this life lasted, where the dropped bag is and a countdown,
 *    and "Wake now" (Space / Enter / A / click) asks the server to respawn
 *    at once (the existing `respawn` action; the server decides).
 *  - Solo the game wakes the player on the same frame (at the newest
 *    sleeping bag, else the world spawn), so a recap card follows instead:
 *    the same facts plus where they woke, without blocking play.
 *
 * Presentation only: it never decides death, cause or respawn.
 */
export interface DeathInfo {
  /** "Killed by Wolf", "Starved", "Died of thirst"... */
  cause: string;
  /** Seconds this life lasted (null when unknown). */
  alive: number | null;
  /** Online: seconds until the server respawns the player. */
  respawnIn?: number;
  /** A bag with the dropped items lies where the player fell. */
  bag?: { dist: number; ttl: number } | null;
  /** Solo: where the player woke and how far from where they fell. */
  woke?: { at: 'bag' | 'spawn'; dist: number };
}

const RECAP_S = 7;

export function formatAlive(s: number | null): string {
  if (s === null || !Number.isFinite(s)) return '';
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export class DeathScreen {
  readonly el: HTMLElement;
  private recapEl: HTMLElement;
  private mode: 'none' | 'screen' | 'recap' = 'none';
  private left = 0;
  private recapT = 0;
  private info: DeathInfo | null = null;
  private lastCount = '';
  /** Asked to wake now (online). */
  onWakeNow: () => void = () => {};

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'death-screen';
    this.el.className = 'hidden';
    this.el.setAttribute('role', 'alertdialog');
    this.el.setAttribute('aria-labelledby', 'death-title');
    this.el.setAttribute('aria-describedby', 'death-cause');
    this.el.innerHTML = `<div class="death-plate">
        <div class="death-kicker">Signal lost</div>
        <h2 id="death-title">You died</h2>
        <div id="death-cause" class="death-cause"></div>
        <dl class="death-facts"></dl>
        <div class="death-foot">
          <span class="death-count" aria-live="polite"></span>
          <button class="death-wake" data-pad-first>Wake now <kbd>Space</kbd></button>
        </div>
      </div>`;
    document.body.appendChild(this.el);
    this.el.querySelector('.death-wake')!.addEventListener('click', () => this.wake());
    this.recapEl = document.createElement('div');
    this.recapEl.id = 'death-recap';
    this.recapEl.setAttribute('role', 'status');
    this.recapEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.recapEl);
    window.addEventListener('keydown', (e) => {
      if (this.mode !== 'screen' || e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.wake();
      }
    }, true);
  }

  /** The blocking screen is up (online, dead). */
  get active(): boolean {
    return this.mode === 'screen';
  }

  /** Online: show the screen until the server respawns the player. */
  show(info: DeathInfo): void {
    this.info = info;
    this.mode = 'screen';
    this.left = info.respawnIn ?? 0;
    this.lastCount = '';
    this.hideRecap();
    this.el.querySelector('#death-cause')!.textContent = info.cause;
    this.el.querySelector('.death-facts')!.innerHTML = this.facts(info);
    this.el.classList.remove('hidden');
    this.renderCount();
  }

  /** Solo: a short recap after the instant wake. */
  recap(info: DeathInfo): void {
    this.info = info;
    this.hide();
    this.mode = 'recap';
    this.recapT = RECAP_S;
    const w = info.woke;
    const where = w ? (w.at === 'bag' ? 'Woke at your sleeping bag' : 'Woke at the world spawn') : '';
    const woke = w ? (w.dist >= 5 ? `${where} · ${Math.round(w.dist)} m from where you fell` : where) : '';
    const alive = formatAlive(info.alive);
    this.recapEl.innerHTML = `<b>You died</b><span class="dr-cause"></span>`
      + (alive ? `<span class="dr-alive">Survived ${alive}</span>` : '')
      + (woke ? `<span class="dr-woke"></span>` : '');
    this.recapEl.querySelector('.dr-cause')!.textContent = info.cause;
    if (woke) this.recapEl.querySelector('.dr-woke')!.textContent = woke;
    this.recapEl.classList.remove('out');
    this.recapEl.classList.add('on');
  }

  /** The server respawned us (or the session ended): close the screen. */
  hide(): void {
    if (this.mode === 'screen') this.mode = 'none';
    this.el.classList.add('hidden');
  }

  private hideRecap(): void {
    this.recapEl.classList.remove('on', 'out');
    this.recapEl.textContent = '';
    if (this.mode === 'recap') this.mode = 'none';
  }

  update(dt: number): void {
    if (this.mode === 'screen') {
      this.left = Math.max(0, this.left - dt);
      if (this.info?.bag) this.info.bag.ttl = Math.max(0, this.info.bag.ttl - dt);
      this.renderCount();
    } else if (this.mode === 'recap') {
      this.recapT -= dt;
      if (this.recapT <= 0.4) this.recapEl.classList.add('out');
      if (this.recapT <= 0) this.hideRecap();
    }
  }

  private wake(): void {
    if (this.mode !== 'screen') return;
    this.onWakeNow();
    const c = this.el.querySelector('.death-count')!;
    c.textContent = 'Waking…';
    this.lastCount = 'Waking…';
  }

  private renderCount(): void {
    const t = this.left > 0 ? `Waking in ${Math.ceil(this.left)}` : 'Waking…';
    if (t === this.lastCount) return;
    this.lastCount = t;
    this.el.querySelector('.death-count')!.textContent = t;
  }

  private facts(info: DeathInfo): string {
    const rows: [string, string][] = [];
    const alive = formatAlive(info.alive);
    if (alive) rows.push(['Survived', alive]);
    if (info.bag) rows.push(['Your items', `In a bag where you fell · ${Math.round(info.bag.dist)} m · marked on your compass`]);
    else if (info.bag === null) rows.push(['Your items', 'Nothing was dropped']);
    return rows.map(([k, v]) => `<dt>${k}</dt><dd>${v.replace(/[<>&]/g, '')}</dd>`).join('');
  }

  /** Test and debug view. */
  state(): { mode: string; cause: string; count: string; facts: string; recap: string } {
    return {
      mode: this.mode,
      cause: this.el.querySelector('#death-cause')!.textContent ?? '',
      count: this.el.querySelector('.death-count')!.textContent ?? '',
      facts: this.el.querySelector('.death-facts')!.textContent ?? '',
      recap: this.recapEl.textContent ?? '',
    };
  }
}
