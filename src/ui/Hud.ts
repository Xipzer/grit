import { Inventory } from '../game/Inventory';
import { iconHtml } from '../game/icons';
import { item, rarityOf, ToastOpts } from '../game/items';
import { Stats } from '../game/Survival';
import { TargetInfo } from '../game/Interact';
import { Weapon } from '../game/Weapon';
import { Research, blueprintById } from '../game/blueprints';
import { BUILD_PIECE_LIST, BuildKind } from '../world/building';
import {
  StructureMaterial, STRUCTURE_MATERIALS, STRUCTURE_MATERIAL_LIST, materialCost,
} from '../world/structureMaterials';
import { recipeById } from '../game/recipes';
import { Onboarding } from './Onboarding';
import { glyph, glyphHtml, inputDevice, localizePrompt, onInputDeviceChange } from '../game/glyphs';
import { angleDelta, bearingTo } from '../game/waypoints';

/** Hit marker variant: body or headshot, each in a normal and a killing blow. */
export type HitKind = 'body' | 'head' | 'kill' | 'head-kill';

/** Marker variant for a hit: headshot colour, kill ring. */
export function hitKind(head: boolean, kill: boolean): HitKind {
  return kill ? (head ? 'head-kill' : 'kill') : head ? 'head' : 'body';
}

/**
 * Rust-style HUD:
 *  - horizontal compass across the top (BR/Skyrim scrolling degree tape)
 *  - 6-slot horizontal hotbar along the bottom edge
 *  - character info (HP + vitals) in the bottom-right corner
 *  - toasts originating from the bottom-left, stacked and gracefully dismissed
 *  - crosshair with a harvest progress ring, plus a target readout
 */
export class Hud {
  private static readonly HOTBAR = 6;
  private static readonly PX_PER_DEG = 5;
  private static readonly MAX_TOASTS = 6;
  private static readonly TOAST_MS = 2600;

  private slots: HTMLElement[] = [];
  private stats: HTMLElement;
  private toasts: HTMLElement;
  private target: HTMLElement;
  private targetKey = '';
  /** First-hour tips, objective tracker and empty-state hint. */
  readonly onboarding = new Onboarding();
  private raftHelm = document.getElementById('raft-helm')!;
  private surveyNote = document.getElementById('survey-note')!;
  private diveAid = document.getElementById('dive-aid')!;

  setSurveyNote(text: string): void {
    if (this.surveyNote.textContent !== text) this.surveyNote.textContent = text;
  }

  setDiveAid(text: string): void {
    if (this.diveAid.textContent !== text) this.diveAid.textContent = text;
  }

  private readonly raftControls = this.raftHelm.innerHTML;
  private helmFuel?: number;
  private helmHold?: string;
  private helmKmh?: number;
  private helmLand?: string;
  private helmHull?: string;
  private helmBoat?: string;
  private helmAir?: string;
  setRaftHelm(visible: boolean, fuel?: number, hold?: string, landSpeed?: number, landName = 'Dune Buggy', hull?: string, boatName = 'Steam Skiff',
    air?: { fuel: number; altitude: number; speed: number; passenger?: boolean }): void {
    if (this.raftHelm.hidden === visible) this.raftHelm.hidden = !visible;
    if (air) {
      const key = `${Math.ceil(air.fuel)}|${Math.round(air.altitude)}|${Math.round(air.speed * 3.6)}|${hull ?? ''}|${air.passenger}`;
      if (this.helmAir !== key) {
        this.helmAir = key;
        this.helmKmh = -1;
        this.helmLand = undefined;
        this.helmFuel = -1;
        const fuelText = air.fuel > 0 ? `Fuel ${Math.ceil(air.fuel)}s`
          : air.altitude > 0.5 ? 'Tank empty · Autorotating · Space flares' : 'Tank empty';
        this.raftHelm.innerHTML = air.passenger
          ? `<strong>Minicopter · Passenger</strong><span>Alt ${Math.round(air.altitude)} m</span><span>${Math.round(air.speed * 3.6)} km/h</span>${hull ? `<span>${hull}</span>` : ''}<span><kbd>E</kbd> Exit</span>`
          : `<strong>Minicopter</strong><span>${fuelText}</span><span>Alt ${Math.round(air.altitude)} m</span><span>${Math.round(air.speed * 3.6)} km/h</span>${hull ? `<span>${hull}</span>` : ''}<span><kbd>Space</kbd>/<kbd>Ctrl</kbd> Climb · Sink</span><span><kbd>W/S</kbd> Pitch</span><span><kbd>A/D</kbd> Roll</span><span>Look / <kbd>←→</kbd> Yaw</span><span><kbd>G</kbd> Wood</span><span><kbd>E</kbd> Exit</span>`;
      }
      return;
    }
    this.helmAir = undefined;
    if (landSpeed !== undefined) {
      const kmh = Math.round(landSpeed * 3.6);
      if (this.helmKmh !== kmh || this.helmLand !== landName || this.helmHull !== hull) {
        this.helmKmh = kmh;
        this.helmLand = landName;
        this.helmHull = hull;
        this.helmFuel = undefined;
        this.helmHold = undefined;
        this.raftHelm.innerHTML = `<strong>${landName}</strong><span>${kmh} km/h</span>${hull ? `<span>${hull}</span>` : ''}<span><kbd>W</kbd> Throttle</span><span><kbd>S</kbd> Brake · Reverse</span><span><kbd>A/D</kbd> Steer</span><span><kbd>E</kbd> Exit</span>`;
      }
      return;
    }
    if (this.helmKmh !== undefined) {
      this.helmKmh = undefined;
      this.helmLand = undefined;
      this.helmFuel = -1;
    }
    const seconds = fuel === undefined ? undefined : Math.ceil(fuel);
    if (this.helmFuel !== seconds || this.helmHold !== hold || this.helmHull !== hull || this.helmBoat !== boatName) {
      this.helmFuel = seconds;
      this.helmHold = hold;
      this.helmHull = hull;
      this.helmBoat = boatName;
      this.raftHelm.innerHTML = seconds === undefined
        ? (hull ? `<strong>Raft</strong><span>${hull}</span><span><kbd>W/S</kbd> Paddle</span><span><kbd>A/D</kbd> Steer</span><span><kbd>E</kbd> Exit</span>` : this.raftControls)
        : `<strong>${boatName}</strong><span>${seconds ? `Fuel ${seconds}s` : 'Tank empty'}</span>${hull ? `<span>${hull}</span>` : ''}${hold ? `<span>${hold}</span>` : ''}<span><kbd>W/S</kbd> Drive</span><span><kbd>A/D</kbd> Steer</span><span><kbd>G</kbd> Wood</span>${hold ? `<span><kbd>T</kbd> Stow · <kbd>⇧T</kbd> Take</span>` : ''}<span><kbd>E</kbd> Exit</span>`;
    }
  }
  private ring: HTMLElement;
  private compassEl: HTMLElement;
  private compassTape: HTMLElement;
  private compassHalf = 310;
  /** Waypoint markers over the compass and the waypoints they stand for. */
  private wpWrap: HTMLElement;
  private wpEls: HTMLElement[] = [];
  private waypoints: { x: number; z: number; label: string }[] = [];
  /** On-screen captions for important sounds (accessibility). */
  captionsEnabled = false;
  private captionEl: HTMLElement | null = null;
  private captions: {
    key: string; el: HTMLElement; text: string; count: number; until: number;
    x?: number; z?: number;
  }[] = [];
  /** Seconds of HUD time, the caption clock (advances with update()). */
  private hudClock = 0;
  private static readonly CAPTION_MAX = 4;
  private hpVal: HTMLElement;
  private bleedingEl = document.getElementById('ci-bleeding')!;
  private staminaLabel = document.querySelector<HTMLElement>('#ci-stamina .ci-label')!;
  private hpEl: HTMLElement;
  private bars: Record<string, HTMLElement> = {};
  private barVals: Record<string, HTMLElement> = {};
  private hotbarName: HTMLElement;
  private bearingDeg: HTMLElement;
  private bearingDir: HTMLElement;
  private buildTag: HTMLElement;
  private buildName: HTMLElement;
  private buildState: HTMLElement;
  private buildBar: HTMLElement;
  private buildSlots: HTMLElement[] = [];
  private buildMats: HTMLElement[] = [];
  private hotbarEl: HTMLElement;
  private hitTimer: number | null = null;
  private lowHp: HTMLElement;
  private charinfo: HTMLElement;
  /** Seconds the vitals have been comfortable (drives the idle fade). */
  private calm = 0;
  private lastVitals = '';
  private lastCounts: (number | null)[] = [];
  private lastSelected = -1;
  private fps = 60;
  private toastTimers: number[] = [];
  private pickupEl: HTMLElement;
  private pickupTimer: number | null = null;
  private ammoEl: HTMLElement;
  private ammoName: HTMLElement;
  private ammoMag: HTMLElement;
  private ammoReserve: HTMLElement;
  private ammoReload: HTMLElement;
  private dmgFlash: HTMLElement;
  private crosshair: HTMLElement;
  private researchEl: HTMLElement;
  private researchLabel: HTMLElement;
  private researchFill: HTMLElement;

  constructor() {
    this.stats = document.getElementById('stats')!;
    this.toasts = document.getElementById('toasts')!;
    this.target = document.getElementById('target')!;
    this.pickupEl = document.getElementById('pickup')!;
    this.ring = document.getElementById('ch-ring')!;
    this.compassEl = document.getElementById('compass')!;
    this.compassTape = document.getElementById('compass-tape')!;
    this.hpVal = document.getElementById('ci-hp-val')!;
    this.hpEl = document.getElementById('ci-hp')!;
    this.ammoEl = document.getElementById('ammo')!;
    this.ammoName = this.ammoEl.querySelector('.ammo-name')!;
    this.ammoMag = this.ammoEl.querySelector('.ammo-mag')!;
    this.ammoReserve = this.ammoEl.querySelector('.ammo-reserve')!;
    this.ammoReload = this.ammoEl.querySelector('.ammo-reload')!;
    this.dmgFlash = document.getElementById('dmg-flash')!;
    this.crosshair = document.getElementById('crosshair')!;
    this.researchEl = document.getElementById('research')!;
    this.researchLabel = this.researchEl.querySelector('.research-label')!;
    this.researchFill = this.researchEl.querySelector('.research-fill')!;
    this.hotbarName = document.getElementById('hotbar-name')!;
    this.bearingDeg = document.querySelector('#compass-bearing b')!;
    this.bearingDir = document.querySelector('#compass-bearing span')!;
    this.buildTag = document.getElementById('build-tag')!;
    this.buildName = this.buildTag.querySelector('.bt-name')!;
    this.buildState = this.buildTag.querySelector('.bt-state')!;
    this.lowHp = document.getElementById('lowhp')!;
    this.charinfo = document.getElementById('charinfo')!;

    const hotbar = document.getElementById('hotbar')!;
    this.hotbarEl = hotbar;
    for (let i = 0; i < Hud.HOTBAR; i++) {
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML = `<span class="slot-idx">${i + 1}</span><span class="icon"></span><span class="count"></span>`;
      hotbar.appendChild(el);
      this.slots.push(el);
    }

    // Build mode bar: one slot per anchor piece, shown in place of the
    // hotbar while build mode is on.
    this.buildBar = document.getElementById('buildbar')!;
    BUILD_PIECE_LIST.forEach((kind, i) => {
      const el = document.createElement('div');
      el.className = 'bslot';
      el.innerHTML = `<span class="bslot-idx">${i + 1}</span>`
        + `<span class="bslot-icon">${item(kind).icon}</span>`
        + `<span class="bslot-name">${item(kind).name.replace(/^Wood /, '')}</span>`
        + `<span class="bslot-cost"></span>`;
      this.buildBar.appendChild(el);
      this.buildSlots.push(el);
    });
    const mats = document.createElement('div');
    mats.className = 'bmaterials';
    STRUCTURE_MATERIAL_LIST.forEach((m, i) => {
      const el = document.createElement('div');
      el.className = 'bmat';
      el.innerHTML = `<span class="bmat-key">${i + 5}</span>`
        + `<span class="bmat-name">${STRUCTURE_MATERIALS[m].name}</span>`;
      mats.appendChild(el);
      this.buildMats.push(el);
    });
    this.buildBar.appendChild(mats);
    const hint = document.createElement('div');
    hint.className = 'bhint';
    hint.id = 'buildbar-hint';
    this.buildBar.appendChild(hint);
    this.renderBuildHints();
    // Prompts follow the device in use (keyboard or controller).
    onInputDeviceChange(() => this.refreshKeyHints());

    for (const id of ['stamina', 'hunger', 'thirst', 'temp']) {
      const row = document.getElementById(`ci-${id}`)!;
      this.bars[id] = row.querySelector('.bar-fill')!;
      this.barVals[id] = row.querySelector('.ci-val')!;
    }

    this.buildCompass();
    this.measureCompass();
    // Waypoint pips ride above the tape, in the same pixel-per-degree frame.
    this.wpWrap = document.createElement('div');
    this.wpWrap.id = 'compass-wp';
    this.compassEl.appendChild(this.wpWrap);
    window.addEventListener('resize', () => this.measureCompass());

    this.onboarding.mount({
      tips: document.getElementById('starter-tips')!,
      objectives: document.getElementById('objectives')!,
      hint: document.getElementById('hotbar-hint')!,
    });
  }

  /** Keep the heading centred when the responsive CSS resizes the compass. */
  private measureCompass(): void {
    this.compassHalf = (this.compassEl.clientWidth || 620) / 2;
  }

  /** Re-measure after a layout change that is not a resize (UI scale). */
  relayout(): void {
    this.measureCompass();
  }

  /**
   * Pin the player's waypoints on the compass: each pip sits at its bearing
   * relative to the heading, clamped to the tape's edge (as a pointing
   * arrow) when the target is outside the visible window.
   */
  setWaypoints(list: { x: number; z: number; label: string }[]): void {
    this.waypoints = list.slice(0, 12);
    this.wpWrap.innerHTML = '';
    this.wpEls = this.waypoints.map((w) => {
      const el = document.createElement('div');
      el.className = 'c-wp';
      el.title = w.label;
      this.wpWrap.appendChild(el);
      return el;
    });
  }

  /**
   * Caption an important sound: "[▲ Gunshot ×2 · NE · 40 m]". A caption
   * with a world position shows a live arrow relative to the view and the
   * distance; the same key refreshes and counts instead of stacking. Does
   * nothing while captions are off.
   */
  caption(key: string, text: string, opts: { x?: number; z?: number; kind?: 'threat' | 'info'; ttl?: number } = {}): void {
    if (!this.captionsEnabled) return;
    if (!this.captionEl) this.captionEl = document.getElementById('captions');
    const box = this.captionEl;
    if (!box) return;
    const ttl = opts.ttl ?? 4;
    let c = this.captions.find((k) => k.key === key);
    if (c) {
      c.count++;
      c.until = this.hudClock + ttl;
    } else {
      const el = document.createElement('div');
      el.className = `cap cap-${opts.kind ?? 'info'}`;
      el.innerHTML = '<span class="cap-arrow"><svg viewBox="0 0 10 10" width="11" height="11"><path d="M5 0.5 9.2 9.5 5 7.2 0.8 9.5Z" fill="currentColor"/></svg></span><span class="cap-text"></span><span class="cap-meta"></span>';
      box.appendChild(el);
      c = { key, el, text, count: 1, until: this.hudClock + ttl };
      this.captions.push(c);
      while (this.captions.length > Hud.CAPTION_MAX) this.captions.shift()!.el.remove();
    }
    c.text = text;
    c.x = opts.x;
    c.z = opts.z;
    c.el.dataset.key = key;
    c.el.querySelector('.cap-text')!.textContent = c.count > 1 ? `${text} ×${c.count}` : text;
    c.el.classList.toggle('cap-dir', opts.x !== undefined);
  }

  /** Drop every caption (captions turned off). */
  clearCaptions(): void {
    for (const c of this.captions) c.el.remove();
    this.captions = [];
  }

  /** Advance the caption clock, expire old captions, aim the arrows. */
  private updateCaptions(dt: number, heading: number, pos: { x: number; z: number }): void {
    this.hudClock += dt;
    if (!this.captions.length) return;
    this.captions = this.captions.filter((c) => {
      if (this.hudClock < c.until) return true;
      c.el.remove();
      return false;
    });
    for (const c of this.captions) {
      if (c.x === undefined || c.z === undefined) continue;
      const bearing = bearingTo(pos.x, pos.z, c.x, c.z);
      const rel = angleDelta(bearing, heading);
      (c.el.querySelector('.cap-arrow') as HTMLElement).style.transform = `rotate(${rel}deg)`;
      c.el.dataset.rel = String(Math.round(rel));
      const dist = Math.round(Math.hypot(c.x - pos.x, c.z - pos.z));
      c.el.querySelector('.cap-meta')!.textContent = `${COMPASS_DIRS[Math.round(bearing / 45) % 8]} · ${dist} m`;
    }
  }

  /** Per-frame placement of the waypoint pips (heading is 0..360). */
  private updateWaypointPips(heading: number, pos: { x: number; z: number }): void {
    const max = Math.max(10, this.compassHalf - 8);
    for (let i = 0; i < this.waypoints.length; i++) {
      const w = this.waypoints[i];
      const el = this.wpEls[i];
      if (!el) continue;
      const raw = angleDelta(bearingTo(pos.x, pos.z, w.x, w.z), heading) * Hud.PX_PER_DEG;
      const clamped = Math.max(-max, Math.min(max, raw));
      el.style.left = `${this.compassHalf + clamped}px`;
      const edge = Math.abs(raw) > max;
      el.classList.toggle('edge', edge);
      if (edge) el.dataset.side = raw < 0 ? 'l' : 'r';
      else delete el.dataset.side;
      el.title = `${w.label} · ${Math.round(Math.hypot(w.x - pos.x, w.z - pos.z))} m`;
    }
  }

  /**
   * Build the compass tape: notched ruler at 5° steps — minor tick every
   * 5°, mid every 15°, major every 45°, cardinal every 90° — with
   * N/NE/E/... labels every 45°. Three full rotations are laid out so the
   * visible window is always covered while the tape scrolls.
   */
  private buildCompass(): void {
    const p = Hud.PX_PER_DEG;
    const rotations = 3;
    this.compassTape.style.width = `${rotations * 360 * p}px`;
    const labels = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const parts: string[] = [];
    for (let rot = 0; rot < rotations; rot++) {
      for (let d = 0; d < 360; d += 5) {
        const x = (d + rot * 360) * p;
        const cardinal = d % 90 === 0;
        const major = d % 45 === 0;
        const mid = d % 15 === 0;
        const cls = cardinal ? 'c-tick card' : major ? 'c-tick maj' : mid ? 'c-tick mid' : 'c-tick';
        parts.push(`<div class="${cls}" style="left:${x}px"></div>`);
        if (major) {
          const label = labels[(d / 45) % 8];
          const lcls = cardinal ? 'c-label card' : 'c-label';
          parts.push(`<div class="${lcls}" style="left:${x}px">${label}</div>`);
        }
      }
    }
    this.compassTape.innerHTML = parts.join('');
  }

  setSelected(i: number): void {
    this.slots.forEach((s, j) => s.classList.toggle('selected', j === i));
  }

  /** Restart a one-shot CSS animation class on an element; the class is
   *  dropped when the element's own animation ends (fallback timer `ms`). */
  private replay(el: HTMLElement, cls: string, ms: number): void {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    const done = (e?: Event): void => {
      if (e && e.target !== el) return;
      el.classList.remove(cls);
      el.removeEventListener('animationend', done);
    };
    el.addEventListener('animationend', done);
    window.setTimeout(() => {
      if (el.getAnimations().length === 0) done();
    }, ms);
  }

  renderHotbar(inv: Inventory): void {
    for (let i = 0; i < Hud.HOTBAR; i++) {
      const id = inv.slots[i];
      const el = this.slots[i];
      const icon = el.querySelector('.icon')!;
      const count = el.querySelector('.count')!;
      if (id) {
        // 3D-rendered icon; rebuild only when the slot's item changed (the
        // emoji onerror fallback removes the img, which also triggers a
        // rebuild on the next inventory change).
        const img = icon.querySelector('img');
        const same = !!img && img.dataset.item === id;
        if (!same) icon.innerHTML = iconHtml(id);
        count.textContent = inv.counts[i] > 1 ? String(inv.counts[i]) : '';
        // Same item, more of it: flash the slot (harvest/pickup feedback).
        const prev = this.lastCounts[i];
        if (same && prev !== null && prev !== undefined && inv.counts[i] > prev) this.replay(el, 'gain', 650);
        this.lastCounts[i] = inv.counts[i];
      } else {
        icon.innerHTML = '';
        count.textContent = '';
        this.lastCounts[i] = null;
      }
    }
    if (inv.selected !== this.lastSelected) {
      this.lastSelected = inv.selected;
      this.setSelected(inv.selected);
    }
    // Selected item name above the hotbar, tinted by rarity.
    const sel = inv.selectedId();
    this.hotbarName.textContent = sel ? item(sel).name : '';
    this.hotbarName.className = sel ? `r-${rarityOf(sel)}` : '';
  }

  private hitEl: HTMLElement | null = null;
  private hitRing: HTMLElement | null = null;
  private hitDot: HTMLElement | null = null;

  /** Reusable damage-number elements and the ones currently animating. */
  private dmgPool: HTMLElement[] = [];
  private dmgActive: HTMLElement[] = [];
  private static readonly DMG_POOL_MAX = 32;

  /**
   * Floating damage number at a screen position (CSS px): pooled elements,
   * one CSS animation per hit, a bigger orange variant for headshots and a
   * white/red one for kills. Elements recycle on animationend, so a long
   * fight allocates nothing after the pool warms.
   */
  damageNumber(x: number, y: number, dmg: number, kind: HitKind = 'body'): void {
    this.ensureDamageStyles();
    const head = kind === 'head' || kind === 'head-kill';
    const kill = kind === 'kill' || kind === 'head-kill';
    let el = this.dmgPool.pop();
    if (!el) {
      // Pool empty: recycle the oldest number once the cap is reached, so a
      // chaotic fight stays bounded.
      if (this.dmgActive.length >= Hud.DMG_POOL_MAX) {
        el = this.dmgActive.shift()!;
        el.onanimationend = null;
      } else {
        el = document.createElement('div');
        document.body.appendChild(el);
      }
    }
    el.className = `dmg-num${head ? ' head' : ''}${kill ? ' kill' : ''}`;
    el.textContent = `-${Math.max(1, Math.round(dmg))}`;
    // A little scatter so overlapping hits stay readable.
    el.style.left = `${x + (Math.random() * 24 - 12)}px`;
    el.style.top = `${y + (Math.random() * 12 - 6)}px`;
    void el.offsetWidth; // restart the animation on reuse
    el.classList.add('pop');
    this.dmgActive.push(el);
    el.onanimationend = () => {
      el!.classList.remove('pop');
      const i = this.dmgActive.indexOf(el!);
      if (i >= 0) this.dmgActive.splice(i, 1);
      if (this.dmgPool.length < Hud.DMG_POOL_MAX) this.dmgPool.push(el!);
    };
  }

  // ------------------------------------------------------------ detection

  private detectEl: HTMLElement | null = null;
  private detectPips: HTMLElement[] = [];
  private detectBanner: HTMLElement | null = null;
  private static readonly DETECT_RING = 62;

  /**
   * Detection indicator: one pip per creature that has noticed the player,
   * on a ring around the crosshair at its bearing. A filling arc while it is
   * still making up its mind, an amber "?" once it is alerted, a pulsing red
   * "!" while it hunts. `list` is the creature manager's detection().
   */
  setDetection(list: readonly { id: string; name: string; level: string; awareness: number; bearing: number; dist: number }[]): void {
    if (!this.detectEl) {
      if (!list.length) return;
      this.ensureDetectStyles();
      const box = document.createElement('div');
      box.id = 'detect';
      box.setAttribute('aria-hidden', 'true');
      (document.getElementById('hud') ?? document.body).appendChild(box);
      this.detectEl = box;
    }
    while (this.detectPips.length < list.length) {
      const el = document.createElement('div');
      el.className = 'det';
      el.innerHTML = '<span class="det-arc"></span><b class="det-glyph"></b>';
      this.detectEl.appendChild(el);
      this.detectPips.push(el);
    }
    this.detectPips.forEach((el, i) => {
      const d = list[i];
      if (!d) {
        if (!el.hidden) el.hidden = true;
        return;
      }
      el.hidden = false;
      el.dataset.id = d.id;
      el.dataset.level = d.level;
      el.dataset.bearing = String(Math.round((d.bearing * 180) / Math.PI));
      el.title = d.name;
      // Closer creatures sit a little further in, so the ring reads depth.
      const r = Hud.DETECT_RING + Math.min(26, d.dist * 0.5);
      el.style.transform = `rotate(${d.bearing.toFixed(3)}rad) translateY(-${r.toFixed(0)}px)`;
      el.style.setProperty('--fill', `${Math.round(Math.max(0.06, Math.min(1, d.awareness)) * 360)}deg`);
      const glyph = el.lastElementChild as HTMLElement;
      const g = d.level === 'hostile' ? '!' : d.level === 'alert' ? '?' : '';
      if (glyph.textContent !== g) glyph.textContent = g;
      // Keep the glyph upright whatever the bearing.
      glyph.style.transform = `rotate(${(-d.bearing).toFixed(3)}rad)`;
    });
  }

  /** A creature's attitude changed: a short "DETECTED" call-out when one
   *  starts hunting the player. */
  creatureAlert(id: string, level: string, prev: string): void {
    if (level !== 'hostile' || prev === 'hostile') return;
    this.ensureDetectStyles();
    if (!this.detectBanner) {
      const el = document.createElement('div');
      el.id = 'detect-banner';
      el.setAttribute('role', 'status');
      (document.getElementById('hud') ?? document.body).appendChild(el);
      this.detectBanner = el;
    }
    this.detectBanner.textContent = 'DETECTED';
    this.detectBanner.dataset.id = id;
    this.replay(this.detectBanner, 'on', 1800);
  }

  private ensureDetectStyles(): void {
    if (document.getElementById('detect-css')) return;
    const st = document.createElement('style');
    st.id = 'detect-css';
    st.textContent = `
#detect{position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;z-index:5}
#detect .det{position:absolute;left:-13px;top:-13px;width:26px;height:26px;transform-origin:13px 13px;transition:opacity .2s}
#detect .det[hidden]{display:none}
#detect .det-arc{position:absolute;inset:0;border-radius:50%;
  background:conic-gradient(var(--det-c) var(--fill), rgba(255,255,255,.12) var(--fill));
  -webkit-mask:radial-gradient(circle, transparent 8px, #000 9px);mask:radial-gradient(circle, transparent 8px, #000 9px);
  filter:drop-shadow(0 0 3px rgba(0,0,0,.7))}
#detect .det::before{content:'';position:absolute;left:50%;top:-7px;margin-left:-5px;border:5px solid transparent;
  border-bottom:7px solid var(--det-c);filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
#detect .det-glyph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  font:800 15px/1 var(--font);color:var(--det-c);text-shadow:0 1px 2px #000}
#detect .det[data-level="noticing"]{--det-c:#f3e3b0;opacity:.85}
#detect .det[data-level="alert"]{--det-c:#ffb347}
#detect .det[data-level="hostile"]{--det-c:var(--threat,#e06050)}
#detect .det[data-level="hostile"] .det-arc{animation:det-pulse .7s ease-in-out infinite}
@keyframes det-pulse{50%{filter:drop-shadow(0 0 7px rgba(var(--threat-rgb,224,96,80),.9))}}
#detect-banner{position:absolute;left:50%;top:calc(50% - 128px);transform:translateX(-50%);pointer-events:none;
  font:800 13px/1 var(--font);letter-spacing:.32em;padding:5px 10px 5px 14px;color:var(--threat-soft,#ffb0a8);
  background:rgba(20,8,6,.55);box-shadow:inset 3px 0 0 var(--threat,#e06050);opacity:0}
#detect-banner.on{animation:det-banner 1.8s ease-out forwards}
@keyframes det-banner{0%{opacity:0;transform:translateX(-50%) scale(1.25)}10%{opacity:1;transform:translateX(-50%) scale(1)}75%{opacity:1}100%{opacity:0}}`;
    document.head.appendChild(st);
  }

  /** The damage-number stylesheet, injected once. */
  private ensureDamageStyles(): void {
    if (document.getElementById('damage-number-css')) return;
    const st = document.createElement('style');
    st.id = 'damage-number-css';
    st.textContent = `
.dmg-num{position:absolute;pointer-events:none;z-index:6;transform:translate(-50%,-50%);
  font-weight:800;font-size:calc(15px * var(--ui-scale, 1));line-height:1;color:var(--dmg-body,#ffd7a0);opacity:0;
  text-shadow:0 1px 2px #000,0 0 6px rgba(0,0,0,.65);font-variant-numeric:tabular-nums}
.dmg-num.head{font-size:calc(20px * var(--ui-scale, 1));color:var(--hm-head,#ff8a2a)}
.dmg-num.kill{color:var(--hm-kill,#fff)}
.dmg-num.head.kill{color:var(--dmg-headkill,#ff5c33)}
.dmg-num.pop{animation:dmg-float .8s cubic-bezier(.15,.6,.3,1) forwards}
@keyframes dmg-float{
  0%{opacity:0;transform:translate(-50%,-50%) scale(.6)}
  12%{opacity:1;transform:translate(-50%,-62%) scale(1.15)}
  30%{transform:translate(-50%,-72%) scale(1)}
  100%{opacity:0;transform:translate(-50%,-150%) scale(.92)}
}`;
    document.head.appendChild(st);
  }

  /**
   * Hit marker: a short pop (scale + fade) of an X around the crosshair on a
   * confirmed creature hit. White for body hits, orange-red and bigger for a
   * headshot; a kill adds a ring and a centre dot so it reads without relying
   * on colour alone. One DOM subtree is built once and re-used for every hit,
   * and the animation restarts by class swap (no timers, no new nodes).
   */
  hitmarker(kind: HitKind = 'body'): void {
    if (!this.hitEl) {
      if (!document.getElementById('hitmarker-css')) {
        const st = document.createElement('style');
        st.id = 'hitmarker-css';
        st.textContent = `
#hitmarker{position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;opacity:0;--hm-scale:1.3}
#hitmarker.hm-head,#hitmarker.hm-head-kill{--hm-scale:1.55;color:var(--hm-head,#ff8a2a)}
#hitmarker.hm-kill{--hm-scale:1.5;color:var(--hm-kill,#fff)}
#hitmarker.hm-body{color:var(--hm-body,#fff)}
#hitmarker .hm-tick{position:absolute;left:-1px;top:-1px;width:2px;height:7px;background:currentColor;transform-origin:1px 1px;box-shadow:0 0 2px rgba(0,0,0,.8)}
#hitmarker.hm-head .hm-tick,#hitmarker.hm-head-kill .hm-tick,#hitmarker.hm-kill .hm-tick{width:2.5px;height:9px}
#hitmarker .hm-ring{display:none;position:absolute;left:-9px;top:-9px;width:18px;height:18px;border:1.5px solid currentColor;border-radius:50%;box-shadow:0 0 2px rgba(0,0,0,.7)}
#hitmarker.hm-kill .hm-ring,#hitmarker.hm-head-kill .hm-ring{display:block}
#hitmarker .hm-dot{display:none;position:absolute;left:-2px;top:-2px;width:4px;height:4px;border-radius:50%;background:currentColor}
#hitmarker.hm-kill .hm-dot,#hitmarker.hm-head-kill .hm-dot{display:block}
#hitmarker.hm-pop{animation:hm-pop .3s cubic-bezier(.2,.8,.3,1) forwards}
@keyframes hm-pop{
  0%{opacity:1;transform:scale(calc(var(--hm-scale) * .45))}
  55%{opacity:1;transform:scale(calc(var(--hm-scale) * 1.05))}
  100%{opacity:0;transform:scale(var(--hm-scale))}
}`;
        document.head.appendChild(st);
      }
      const el = document.createElement('div');
      el.id = 'hitmarker';
      for (const r of [45, 135, 225, 315]) {
        const t = document.createElement('div');
        t.className = 'hm-tick';
        t.style.transform = `rotate(${r}deg) translateY(-11px)`;
        el.appendChild(t);
      }
      this.hitRing = document.createElement('div');
      this.hitRing.className = 'hm-ring';
      this.hitDot = document.createElement('div');
      this.hitDot.className = 'hm-dot';
      el.append(this.hitRing, this.hitDot);
      // Inside #hud so it scales with the crosshair under the UI scale.
      (document.getElementById('hud') ?? document.body).appendChild(el);
      this.hitEl = el;
    }
    const el = this.hitEl;
    // Restart the pop even when the same variant lands twice in a row.
    el.className = '';
    void el.offsetWidth; // force reflow
    el.className = `hm-${kind} hm-pop`;
  }

  damageFlash(): void {
    const el = this.dmgFlash;
    el.classList.remove('pulse');
    void el.offsetWidth; // force reflow so the animation restarts
    el.classList.add('pulse');

    this.crosshair.classList.remove('hit');
    void this.crosshair.offsetWidth;
    this.crosshair.classList.add('hit');
    if (this.hitTimer !== null) window.clearTimeout(this.hitTimer);
    this.hitTimer = window.setTimeout(() => {
      this.hitTimer = null;
      this.crosshair.classList.remove('hit');
    }, 240);
  }

  /**
   * Bottom-left toast. `opts.item` prepends the 3D item icon and colours
   * the left border by the item's rarity (grey/green/blue/purple);
   * `opts.kind` styles plain (non-item) toasts.
   */
  toast(text: string, opts?: ToastOpts): void {
    const el = document.createElement('div');
    const rarity = opts?.item ? ` r-${rarityOf(opts.item)}` : '';
    el.className = `toast in${opts?.kind ? ' ' + opts.kind : ''}${rarity}`;
    if (opts?.item) el.innerHTML = iconHtml(opts.item);
    const span = document.createElement('span');
    span.textContent = text;
    el.appendChild(span);
    this.toasts.appendChild(el);

    // Cap the stack: gracefully dismiss the oldest (topmost) live toasts.
    const live = this.liveToasts();
    for (let i = 0; i + Hud.MAX_TOASTS < live.length; i++) this.dismiss(live[i]);

    const t = window.setTimeout(() => this.dismiss(el), Hud.TOAST_MS);
    this.toastTimers.push(t);
    if (this.toastTimers.length > 24) this.toastTimers.shift();
  }

  private liveToasts(): HTMLElement[] {
    return Array.from(this.toasts.children).filter(
      (c) => !c.classList.contains('out'),
    ) as HTMLElement[];
  }

  private dismiss(el: HTMLElement): void {
    if (!el.parentNode || el.classList.contains('out')) return;
    el.classList.remove('in');
    el.classList.add('out');
    window.setTimeout(() => el.remove(), 400);
  }

  /**
   * Rust-style pickup feedback: a compact "+N Item" label above the
   * crosshair that fades out after ~0.9 s. Used for routine harvest drops;
   * toasts stay for rarer loot-container events.
   */
  pickup(id: string, n: number): void {
    const el = this.pickupEl;
    el.innerHTML = `${iconHtml(id)}<span>+${n} ${item(id).name}</span>`;
    el.classList.remove('out');
    el.classList.add('in');
    if (this.pickupTimer !== null) window.clearTimeout(this.pickupTimer);
    this.pickupTimer = window.setTimeout(() => {
      this.pickupTimer = null;
      el.classList.remove('in');
      el.classList.add('out');
    }, 900);
  }

  /**
   * Blueprint research indicator (top-left): shown only while a page is
   * being researched. The label names the blueprint and the remaining time;
   * the bar fills as the page completes.
   */
  updateResearch(research: Research): void {
    if (!research.active) {
      this.researchEl.style.display = 'none';
      return;
    }
    const bp = blueprintById(research.active);
    if (!bp) {
      this.researchEl.style.display = 'none';
      return;
    }
    const pct = Math.min(100, (research.progress / bp.pageTime) * 100);
    const remain = Math.max(0, Math.ceil(bp.pageTime - research.progress));
    this.researchEl.style.display = 'block';
    this.researchLabel.textContent = `Researching ${bp.name} · ${remain}s`;
    this.researchFill.style.width = `${pct}%`;
  }

  /**
   * Ammo readout (bottom-right, above the vitals): weapon name, magazine
   * count (big) and reserve (small) for guns, arrow count for the bow.
   * Hidden for everything else.
   */
  updateAmmo(w: Weapon): void {
    const id = w.ammoId();
    if (!id || !w.id) {
      this.ammoEl.style.display = 'none';
      return;
    }
    this.ammoEl.style.display = 'block';
    this.ammoName.textContent = item(w.id).name;
    if (w.kind === 'gun') {
      this.ammoMag.textContent = String(w.mag);
      this.ammoReserve.textContent = ` / ${w.reserve()}`;
      this.ammoReload.style.display = w.reloading ? 'block' : 'none';
      const cap = w.magSize() || 1;
      this.ammoEl.classList.toggle('low', w.mag <= Math.max(1, Math.floor(cap * 0.25)));
    } else {
      this.ammoMag.textContent = String(w.reserve());
      this.ammoReserve.textContent = '';
      this.ammoReload.style.display = 'none';
      this.ammoEl.classList.remove('low');
    }
  }

  /**
   * Build-placement tag above the hotbar. `reason` is shown when the spot is
   * not placeable ("BLOCKED", "OUT OF RANGE"); pass null to hide.
   */
  setBuildTag(name: string | null, valid = true, reason?: string): void {
    if (!name) {
      this.buildTag.style.display = 'none';
      return;
    }
    this.buildTag.style.display = 'flex';
    this.buildTag.classList.toggle('bad', !valid);
    if (this.buildName.textContent !== name) this.buildName.textContent = name;
    const state = reason || (valid ? 'PLACE' : 'BLOCKED');
    if (this.buildState.textContent !== state) this.buildState.textContent = state;
  }

  /**
   * Build mode bar: shown in place of the hotbar while build mode is on.
   * Each piece lists its cost in the selected material and dims when the
   * materials are short; the material chips show which one is selected.
   */
  renderBuild(on: boolean, kind: BuildKind, material: StructureMaterial, inv: Inventory): void {
    this.buildBar.classList.toggle('hidden', !on);
    this.hotbarEl.classList.toggle('hidden', on);
    BUILD_PIECE_LIST.forEach((k, i) => {
      const el = this.buildSlots[i];
      el.classList.toggle('sel', on && k === kind);
      const cost = materialCost(recipeById(k)?.cost ?? {}, material);
      const short = (material !== 'wood' || inv.count(k) < 1)
        && Object.entries(cost).some(([id, n]) => !inv.has(id, n));
      el.classList.toggle('short', short);
      const text = Object.entries(cost).map(([id, n]) => `${n} ${item(id).name}`).join(' + ');
      const ce = el.querySelector('.bslot-cost')!;
      if (ce.textContent !== text) ce.textContent = text;
    });
    STRUCTURE_MATERIAL_LIST.forEach((m, i) => {
      this.buildMats[i].classList.toggle('sel', on && m === material);
    });
  }

  /** Keep the build-bar and build-tag prompts in step with a rebind or a
   *  switch between keyboard and controller. */
  refreshKeyHints(): void {
    this.renderBuildHints();
    const key = this.buildTag.querySelector('.bt-key');
    if (key) key.textContent = glyph('place');
  }

  /** The build bar legend, in the glyphs of the active device. */
  private renderBuildHints(): void {
    const el = document.getElementById('buildbar-hint');
    if (!el) return;
    const pad = inputDevice() === 'pad';
    el.innerHTML = pad
      ? `<span>${glyphHtml('place')} place</span><span>${glyphHtml('hotbarPrev')}${glyphHtml('hotbarNext')} piece</span>`
        + `<span><kbd class="glyph pad">D←</kbd><kbd class="glyph pad">D→</kbd> material</span><span>${glyphHtml('build')} exit</span>`
      : `<span>${glyphHtml('place')} place</span><span><kbd>Wheel</kbd> piece</span>`
        + `<span><kbd>1-4</kbd> piece</span><span><kbd>5-7</kbd> material</span><span>${glyphHtml('build')} exit</span>`;
  }

  /** Second line of the crosshair readout: what a storage box holds. */
  private previewHtml(pv: NonNullable<TargetInfo['preview']>): string {
    const items = pv.items.map(([id, n]) =>
      `<span class="tp-item" title="${escapeHtml(item(id).name)}">${iconHtml(id)}<b>${n}</b></span>`).join('');
    const more = pv.more > 0 ? `<span class="tp-more">+${pv.more} more</span>` : '';
    const empty = pv.used === 0 ? '<span class="tp-empty">Empty</span>' : '';
    const fill = `<span class="tp-fill">${pv.used}/${pv.size}</span>`;
    const full = pv.full ? '<span class="tp-full">Full</span>' : '';
    const stale = pv.stale ? '<span class="tp-stale">last seen</span>' : '';
    return `<span class="tg-preview">${empty}${items}${more}${fill}${full}${stale}</span>`;
  }

  update(
    dt: number,
    pos: { x: number; z: number },
    yaw: number,
    timeOfDay: number,
    seed: number,
    stats: Stats,
    target: TargetInfo | null,
    harvest: number,
    weather?: string,
    scoped = 0,
    inRadiation = false,
  ): void {
    const inst = 1 / Math.max(dt, 1e-4);
    this.fps = this.fps * 0.95 + inst * 0.05;

    // Scoped weapons draw their own reticle in the lens: crossfade the DOM
    // crosshair out as the PiP scope fades in (and back on release).
    this.crosshair.style.opacity = String(Math.max(0, 1 - scoped * 1.5));

    const dayFrac = (timeOfDay + 0.25) % 1;
    const hours = Math.floor(dayFrac * 24);
    const mins = Math.floor((dayFrac * 24 - hours) * 60);
    this.stats.textContent =
      `FPS ${Math.round(this.fps)}   ` +
      `x ${pos.x.toFixed(1)}  z ${pos.z.toFixed(1)}   ` +
      `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}${weather ? ` ${weather}` : ''}   ` +
      `seed ${seed}`;

    // Compass: heading in degrees, clockwise from north. yaw=0 faces -Z (north);
    // turning right decreases yaw, so heading = -yaw (normalized).
    const heading = (((-yaw * 180) / Math.PI) % 360 + 360) % 360;
    const p = Hud.PX_PER_DEG;
    const center = (heading + 360) * p;
    this.compassTape.style.transform = `translateX(${this.compassHalf - center}px)`;
    // Bearing readout under the tape.
    const deg = Math.round(heading) % 360;
    this.bearingDeg.textContent = `${deg}°`;
    this.bearingDir.textContent = COMPASS_DIRS[Math.round(heading / 45) % 8];
    this.updateWaypointPips(heading, pos);
    this.updateCaptions(dt, heading, pos);

    // Character info (bottom-right).
    this.hpVal.textContent = String(Math.max(0, Math.round(stats.health)));
    this.bleedingEl.hidden = !stats.bleeding;
    this.bleedingEl.textContent = stats.bleeding >= 2 ? 'HEAVY BLEEDING' : 'BLEEDING';
    this.hpEl.classList.toggle('low', stats.health < 30);
    const set = (id: string, v: number, max: number): void => {
      const pct = Math.max(0, Math.min(100, (v / max) * 100));
      this.bars[id].style.width = `${pct}%`;
      this.barVals[id].textContent = String(Math.max(0, Math.round(v)));
      this.bars[id].parentElement!.classList.toggle('low', pct < 25);
    };
    set('stamina', stats.stamina, 100);
    const staminaLabel = stats.radiation > 0
      ? (inRadiation ? 'STAMINA · RADIATION' : 'STAMINA · RECOVERING')
      : 'STAMINA';
    if (this.staminaLabel.textContent !== staminaLabel) this.staminaLabel.textContent = staminaLabel;
    set('hunger', stats.hunger, 100);
    set('thirst', stats.thirst, 100);
    set('temp', stats.temp, 50);
    // Temperature bar shifts blue (cold) -> white (comfortable) -> red (hot).
    this.bars.temp.style.background = tempColor(stats.temp);
    this.barVals.temp.textContent = `${Math.round(stats.temp)}°`;

    // Critical health: red edge layer ramps in under 35 HP with a heartbeat.
    const crit = Math.max(0, Math.min(1, (35 - stats.health) / 30));
    this.lowHp.style.opacity = crit.toFixed(2);
    this.lowHp.classList.toggle('beat', crit > 0 && stats.health > 0);

    // Idle fade: once every vital is comfortable and unchanged for 4 s the
    // panel recedes; any change (damage, eating, sprinting) snaps it back.
    // Hunger/thirst tick down slowly, so only health and stamina count as
    // "activity"; the hunger/thirst thresholds still wake the panel.
    const sig = `${Math.round(stats.health)}|${Math.round(stats.stamina)}`;
    const comfy = !stats.bleeding && !stats.radiation && stats.health >= 95 && stats.stamina >= 95 && stats.hunger >= 80 &&
      stats.thirst >= 80 && stats.temp >= 15 && stats.temp <= 38;
    if (!comfy || sig !== this.lastVitals) this.calm = 0;
    else this.calm += dt;
    this.lastVitals = sig;
    this.charinfo.classList.toggle('idle', this.calm > 4);

    if (target) {
      const hp = target.maxHp > 0 ? `  ${target.hp}/${target.maxHp}` : '';
      const hint = target.hint ? `   ${localizePrompt(target.hint)}` : '';
      const line = `${target.name}${hp}${hint}`;
      const pv = target.preview;
      // Rebuilt only when something changed: this runs every frame.
      const key = pv ? `${line}|${pv.used}|${pv.stale ? 1 : 0}|${pv.more}|${pv.items.join(';')}` : line;
      if (key !== this.targetKey) {
        this.targetKey = key;
        if (!pv) this.target.textContent = line;
        else this.target.innerHTML = `<span class="tg-line">${escapeHtml(line)}</span>${this.previewHtml(pv)}`;
      }
      this.target.style.display = 'block';
      this.target.dataset.kind = target.kind;
      this.target.classList.toggle('box-full', !!pv?.full);
    } else {
      this.target.style.display = 'none';
      // Clear the text too: a hidden node must not keep the last target's
      // hint around for tests, screen readers or a later re-show.
      this.target.textContent = '';
      this.targetKey = '';
      this.target.classList.remove('box-full');
      delete this.target.dataset.kind;
    }
    // Crosshair state: colour + gap tell you what is under the reticle
    // before you commit to a swing (harvestable / creature / station).
    this.crosshair.dataset.state = target ? target.kind : 'idle';
    this.crosshair.classList.toggle('targeting', !!target);

    // Harvest progress: Rust-style ring around the crosshair.
    if (harvest > 0) {
      const deg = Math.min(1, harvest) * 360;
      this.ring.style.display = 'block';
      this.ring.style.background = `conic-gradient(rgba(232,163,61,0.95) ${deg}deg, transparent ${deg}deg)`;
      this.crosshair.classList.add('harvesting');
    } else {
      this.ring.style.display = 'none';
      this.crosshair.classList.remove('harvesting');
    }
  }
}

/** Compass cardinal labels, clockwise from north. */
const COMPASS_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Map body temperature (0-50) to a bar color: cold blue -> neutral white -> hot red. */
function tempColor(temp: number): string {
  const t = Math.max(0, Math.min(1, (temp - 8) / 34));
  const lerp = (a: number, b: number, u: number): number => Math.round(a + (b - a) * u);
  let r: number, g: number, b: number;
  if (t < 0.5) {
    const u = t / 0.5;
    r = lerp(74, 235, u); g = lerp(163, 235, u); b = lerp(255, 235, u);
  } else {
    const u = (t - 0.5) / 0.5;
    r = lerp(235, 255, u); g = lerp(235, 80, u); b = lerp(235, 64, u);
  }
  return `rgb(${r},${g},${b})`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
