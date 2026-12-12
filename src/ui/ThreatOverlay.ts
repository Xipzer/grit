/**
 * Threat cues drawn over the world:
 *
 *  - Awareness: a small eye above each creature that has noticed the
 *    player (noticing: hollow, its iris filling with the AI's awareness
 *    meter; alert: amber; hostile: red), or a chevron ping on the screen
 *    edge pointing at it when it is off-screen or behind. A creature that
 *    loses interest closes its eye and fades. Driven only by the creature
 *    AI: `CreatureManager.detection()` each frame and `onAlertState` edges.
 *  - Damage direction: an arc on a ring around the crosshair pointing at
 *    where a hit came from. It tracks the source as the player turns and
 *    fades out over 1.6 s; repeated hits from one place refresh one arc.
 *
 * It lives on <body> (not the zoomed #hud) because it positions in screen
 * pixels; sizes scale with --ui-scale in CSS.
 */
import type { AlertStateEvent, Detection } from '../game/CreatureManager';
import type { AlertLevel } from '../game/creatureBrain';

type Level = AlertLevel;

/** Camera-space projection of a world point, supplied by the Game. */
export interface Projected {
  /** Screen position in CSS px (meaningful only when not behind). */
  sx: number;
  sy: number;
  /** Camera-space right / up, for pointing at points off-screen. */
  cx: number;
  cy: number;
  behind: boolean;
}

export type ProjectFn = (x: number, y: number, z: number) => Projected;

interface Marker {
  id: string;
  name: string;
  level: Level;
  /** The AI's awareness meter, 0..1. */
  meter: number;
  x: number; y: number; z: number;
  /** Calm markers fade out over this many seconds. */
  fade: number;
  el: HTMLElement;
  /** On-screen eye vs edge ping, as last drawn (tests read it). */
  mode: 'on' | 'edge' | 'hidden';
  angle: number;
}

interface Arc {
  x: number; z: number;
  life: number;
  strength: number;
  el: HTMLElement;
  angle: number;
}

const MAX_MARKERS = 6;
const MARKER_RANGE = 70;
const CALM_FADE = 1.2;
const ARC_LIFE = 1.6;
const ARC_MERGE = 2;
const MAX_ARCS = 6;
const LEVEL_RANK: Record<Level, number> = { calm: 0, noticing: 1, alert: 2, hostile: 3 };

/** Where a creature is: its live world ref, when the renderer has one. */
export type LocateFn = (id: string) => { x: number; y: number; z: number; headY: number } | undefined;

const EYE_SVG = '<svg viewBox="0 0 24 14" aria-hidden="true"><path class="lid" d="M1 7C5 1.5 19 1.5 23 7C19 12.5 5 12.5 1 7Z"/>'
  + '<circle class="pupil" cx="12" cy="7" r="3.2"/></svg>';
const PING_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 15L10 4L17 15" /></svg>';

export class ThreatOverlay {
  enabled = true;
  private root: HTMLElement;
  private markers = new Map<string, Marker>();
  private arcs: Arc[] = [];
  private ring: HTMLElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'threat-layer';
    this.root.setAttribute('aria-hidden', 'true');
    this.ring = document.createElement('div');
    this.ring.className = 'dmg-ring';
    this.root.appendChild(this.ring);
    document.body.appendChild(this.root);
  }

  /** A level edge from the creature AI (`onAlertState`). */
  edge(e: Pick<AlertStateEvent, 'id' | 'name' | 'level'>): void {
    let m = this.markers.get(e.id);
    if (e.level === 'calm') {
      if (m && m.level !== 'calm') { m.level = 'calm'; m.fade = CALM_FADE; m.el.dataset.level = 'calm'; }
      return;
    }
    if (!m) {
      const el = document.createElement('div');
      el.className = 'aw-mark';
      el.dataset.id = e.id;
      this.root.appendChild(el);
      m = { id: e.id, name: e.name, level: 'calm', meter: 0, x: 0, y: 0, z: 0, fade: 0, el, mode: 'hidden', angle: 0 };
      this.markers.set(e.id, m);
    }
    const rising = LEVEL_RANK[e.level] > LEVEL_RANK[m.level];
    m.level = e.level;
    m.fade = 0;
    m.el.dataset.level = e.level;
    m.el.title = `${e.name || m.name}: ${e.level}`;
    // A rising level pings once (the CSS animation), never a falling one.
    if (rising) {
      m.el.classList.remove('ping');
      void m.el.offsetWidth;
      m.el.classList.add('ping');
    }
  }

  /** A hit landed from world point (x, z). */
  damageFrom(x: number, z: number, dmg: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const strength = Math.max(0.45, Math.min(1, dmg / 30));
    const same = this.arcs.find((a) => Math.hypot(a.x - x, a.z - z) < ARC_MERGE);
    if (same) {
      same.x = x; same.z = z; same.life = ARC_LIFE;
      same.strength = Math.min(1, Math.max(same.strength, strength) + 0.1);
      return;
    }
    if (this.arcs.length >= MAX_ARCS) this.dropArc(0);
    const el = document.createElement('div');
    el.className = 'dmg-arc';
    el.innerHTML = '<i></i>';
    this.ring.appendChild(el);
    this.arcs.push({ x, z, life: ARC_LIFE, strength, el, angle: 0 });
  }

  /**
   * Draw for this frame. `list` is the creature AI's `detection()` (bearing
   * and distance from the player's view); `locate` gives a creature's live
   * position for the over-creature eye, else the bearing places it.
   */
  update(
    dt: number,
    list: readonly Detection[],
    project: ProjectFn,
    view: { w: number; h: number },
    pos: { x: number; y: number; z: number },
    yaw: number,
    locate: LocateFn = () => undefined,
  ): void {
    this.root.classList.toggle('off', !this.enabled);
    if (!this.enabled) { this.clear(); return; }
    const live = new Set<string>();
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (const d of list) {
      live.add(d.id);
      let m = this.markers.get(d.id);
      if (!m || m.level !== d.level) { this.edge(d); m = this.markers.get(d.id)!; }
      m.name = d.name;
      m.meter = Math.max(0, Math.min(1, d.awareness));
      const at = locate(d.id);
      if (at) { m.x = at.x; m.z = at.z; m.y = at.headY; }
      else {
        // No render ref (still loading): place it by the AI's bearing.
        const sb = Math.sin(d.bearing), cb = Math.cos(d.bearing);
        m.x = pos.x + (fx * cb + rx * sb) * d.dist;
        m.z = pos.z + (fz * cb + rz * sb) * d.dist;
        m.y = pos.y + 1.2;
      }
      m.el.style.setProperty('--aw-meter', m.meter.toFixed(2));
    }
    // Dropped from the list without a calm edge (out of the top few or out
    // of range): calm it here so nothing lingers.
    for (const m of this.markers.values()) {
      if (m.level !== 'calm' && !live.has(m.id)) { m.level = 'calm'; m.fade = CALM_FADE; m.el.dataset.level = 'calm'; }
    }
    // Calm ones fade, then go.
    for (const m of [...this.markers.values()]) {
      if (m.level !== 'calm') continue;
      m.fade -= dt;
      if (m.fade <= 0) { m.el.remove(); this.markers.delete(m.id); }
    }
    // The nearest few (most threatening first on ties) draw.
    const ranked = [...this.markers.values()].sort((a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || dist(a, pos) - dist(b, pos));
    const shown = new Set(ranked.filter((m) => dist(m, pos) <= MARKER_RANGE).slice(0, MAX_MARKERS));
    for (const m of this.markers.values()) this.place(m, shown.has(m), project, view, pos);
    this.updateArcs(dt, pos, yaw);
  }

  private place(m: Marker, show: boolean, project: ProjectFn, view: { w: number; h: number },
    pos: { x: number; y: number; z: number }): void {
    const el = m.el;
    if (!show) { m.mode = 'hidden'; el.style.display = 'none'; return; }
    el.style.display = '';
    const p = project(m.x, m.y + 0.45, m.z);
    const d = dist(m, pos);
    // Subtle with distance: full at 12 m, faint at the range edge.
    const near = 1 - Math.max(0, Math.min(1, (d - 12) / (MARKER_RANGE - 12)));
    const fade = m.level === 'calm' ? Math.max(0, m.fade / CALM_FADE) : 1;
    el.style.opacity = ((0.45 + 0.55 * near) * fade).toFixed(3);
    const onScreen = !p.behind && p.sx > view.w * 0.04 && p.sx < view.w * 0.96 && p.sy > view.h * 0.06 && p.sy < view.h * 0.94;
    if (onScreen) {
      if (m.mode !== 'on') el.innerHTML = EYE_SVG;
      m.mode = 'on';
      el.classList.remove('edge');
      el.style.left = `${p.sx}px`;
      el.style.top = `${p.sy}px`;
      el.style.transform = '';
      return;
    }
    // Off-screen or behind: point from the screen centre along the
    // camera-space direction (behind and dead centre reads as "below").
    let dx = p.cx, dy = -p.cy;
    if (p.behind && Math.hypot(dx, dy) < 0.05) { dx = 0; dy = 1; }
    if (p.behind && dy < 0.2) dy = Math.max(dy, 0.2);
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const rx = view.w / 2 - 46, ry = view.h / 2 - 46;
    const t = 1 / Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2);
    m.angle = Math.atan2(dx, -dy);
    if (m.mode !== 'edge') el.innerHTML = PING_SVG + EYE_SVG;
    m.mode = 'edge';
    el.classList.add('edge');
    el.style.left = `${view.w / 2 + dx * t}px`;
    el.style.top = `${view.h / 2 + dy * t}px`;
    el.style.setProperty('--aw-rot', `${(m.angle * 180) / Math.PI}deg`);
  }

  private updateArcs(dt: number, pos: { x: number; z: number }, yaw: number): void {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.life -= dt;
      if (a.life <= 0) { this.dropArc(i); continue; }
      const dx = a.x - pos.x, dz = a.z - pos.z;
      // Clockwise from straight ahead, as the screen shows it.
      a.angle = Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz);
      a.el.style.transform = `rotate(${((a.angle * 180) / Math.PI).toFixed(1)}deg)`;
      a.el.style.opacity = (a.strength * Math.min(1, a.life / (ARC_LIFE * 0.6))).toFixed(3);
    }
  }

  private dropArc(i: number): void {
    this.arcs[i].el.remove();
    this.arcs.splice(i, 1);
  }

  clear(): void {
    for (const m of this.markers.values()) m.el.remove();
    this.markers.clear();
    while (this.arcs.length) this.dropArc(0);
  }

  /** What is drawn now (tests and debugging). */
  state(): {
    markers: { id: string; level: Level; meter: number; mode: string; x: number; y: number; angle: number; opacity: number }[];
    arcs: { angle: number; opacity: number }[];
  } {
    return {
      markers: [...this.markers.values()].map((m) => ({
        id: m.id, level: m.level, meter: m.meter, mode: m.mode,
        x: parseFloat(m.el.style.left) || 0, y: parseFloat(m.el.style.top) || 0,
        angle: m.angle, opacity: parseFloat(m.el.style.opacity || '1'),
      })),
      arcs: this.arcs.map((a) => ({ angle: a.angle, opacity: parseFloat(a.el.style.opacity || '1') })),
    };
  }
}

function dist(m: { x: number; z: number }, pos: { x: number; z: number }): number {
  return Math.hypot(m.x - pos.x, m.z - pos.z);
}
