import { WORLD_EXTENT, worldFor, landMaskAt } from '../world/worldgen';
import type { MonumentSite } from '../world/terrain';
import { WAYPOINT_CAP, nextWaypointId, type Waypoint } from '../game/waypoints';

export interface MapPanelHooks {
  seed(): number;
  player(): { x: number; z: number; yaw: number };
  monuments(): MonumentSite[];
  /** The player's base, if any (centre of the placed structures). */
  base(): { x: number; z: number } | null;
  /** Online clan mates with authoritative positions. */
  mates(): { id: number; name: string; x: number; z: number }[];
  waypoints(): Waypoint[];
  setWaypoints(list: Waypoint[]): void;
}

/** Canvas backing size; the CSS scales it down on small screens. */
export const MAP_SIZE = 640;
/** Sampling grid for the island silhouette (cells of MAP_SIZE / GRID px). */
const GRID = 160;

const MONUMENT_STYLE: Record<string, { color: string; glyph: string; name: string }> = {
  airdrop_pad: { color: '#f0a53a', glyph: '◆', name: 'Airdrop pad' },
  oil_rig: { color: '#e0563f', glyph: '◆', name: 'Oil rig' },
  space_center: { color: '#4aa8d8', glyph: '◆', name: 'Space centre' },
};

/**
 * The world map: the island chain silhouette sampled from the real land
 * mask, with monuments, the base, clan mates, the player and clickable
 * waypoints. Waypoints persist through the hooks; everything else is
 * read straight from the game each time the map opens.
 */
export class MapPanel {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private base: HTMLCanvasElement | null = null;
  private baseSeed = NaN;
  private activeState = false;

  constructor(private hooks: MapPanelHooks, panel: HTMLElement) {
    this.panel = panel;
    this.canvas = panel.querySelector<HTMLCanvasElement>('#map-canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.canvas.width = MAP_SIZE;
    this.canvas.height = MAP_SIZE;
    this.canvas.addEventListener('click', (e) => this.onClick(e));
  }

  private panel: HTMLElement;

  get active(): boolean {
    return this.activeState;
  }

  open(): void {
    if (this.activeState) return;
    this.activeState = true;
    this.panel.classList.remove('hidden');
    this.draw();
  }

  close(): void {
    if (!this.activeState) return;
    this.activeState = false;
    this.panel.classList.add('hidden');
  }

  /** World x/z -> canvas pixel (both axes share the extent). */
  static toPx(v: number): number {
    return (v / (2 * WORLD_EXTENT) + 0.5) * MAP_SIZE;
  }

  static toWorld(px: number): number {
    return (px / MAP_SIZE - 0.5) * 2 * WORLD_EXTENT;
  }

  /** Click: on a waypoint removes it, elsewhere places a new one. */
  private onClick(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0) return;
    const px = (e.clientX - rect.left) * (MAP_SIZE / rect.width);
    const py = (e.clientY - rect.top) * (MAP_SIZE / rect.height);
    const list = this.hooks.waypoints();
    let hit: Waypoint | null = null;
    let best = 14;
    for (const w of list) {
      const d = Math.hypot(MapPanel.toPx(w.x) - px, MapPanel.toPx(w.z) - py);
      if (d < best) { best = d; hit = w; }
    }
    if (hit) {
      this.hooks.setWaypoints(list.filter((w) => w.id !== hit!.id));
    } else {
      if (list.length >= WAYPOINT_CAP) return;
      const id = nextWaypointId(list);
      this.hooks.setWaypoints([...list, {
        id, x: Math.round(MapPanel.toWorld(px)), z: Math.round(MapPanel.toWorld(py)), label: `WP ${id}`,
      }]);
    }
    this.draw();
  }

  /** The island silhouette, cached per seed (markers are drawn on top). */
  private baseMap(seed: number): HTMLCanvasElement {
    if (this.base && this.baseSeed === seed) return this.base;
    const c = document.createElement('canvas');
    c.width = c.height = MAP_SIZE;
    const ctx = c.getContext('2d')!;
    // Water: deep navy with a faint radial lightening toward the middle.
    const grad = ctx.createRadialGradient(MAP_SIZE / 2, MAP_SIZE / 2, MAP_SIZE * 0.1, MAP_SIZE / 2, MAP_SIZE / 2, MAP_SIZE * 0.7);
    grad.addColorStop(0, '#0d1c26');
    grad.addColorStop(1, '#070e14');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, MAP_SIZE, MAP_SIZE);
    const def = worldFor(seed);
    const cell = MAP_SIZE / GRID;
    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        const x = MapPanel.toWorld((gx + 0.5) * cell);
        const z = MapPanel.toWorld((gy + 0.5) * cell);
        const m = landMaskAt(x, z, def);
        if (m < 0.05) continue;
        // Shoreline reads lighter than the interior.
        const land = Math.min(1, m);
        const r = Math.round(28 + (1 - land) * 40);
        const g = Math.round(38 + (1 - land) * 34);
        const b = Math.round(30 + (1 - land) * 20);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${0.35 + land * 0.6})`;
        ctx.fillRect(gx * cell, gy * cell, cell + 0.5, cell + 0.5);
      }
    }
    // 1 km grid, faint; the outer extent ring; a north mark.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let km = -9; km <= 9; km++) {
      const p = Math.round(MapPanel.toPx(km * 1000)) + 0.5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, MAP_SIZE); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(MAP_SIZE, p); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(232, 163, 61, 0.18)';
    ctx.strokeRect(0.5, 0.5, MAP_SIZE - 1, MAP_SIZE - 1);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '700 11px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', MAP_SIZE / 2, 16);
    this.base = c;
    this.baseSeed = seed;
    return c;
  }

  /** Redraw the whole map: silhouette then live markers. */
  draw(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
    ctx.drawImage(this.baseMap(this.hooks.seed()), 0, 0);

    // Monuments: a diamond per type with its name underneath.
    ctx.textAlign = 'center';
    for (const site of this.hooks.monuments()) {
      const st = MONUMENT_STYLE[site.type] ?? { color: '#fff', glyph: '◆', name: site.type };
      const x = MapPanel.toPx(site.x);
      const y = MapPanel.toPx(site.z);
      ctx.save();
      ctx.shadowColor = st.color;
      ctx.shadowBlur = 10;
      ctx.fillStyle = st.color;
      ctx.font = '700 16px Rajdhani, sans-serif';
      ctx.fillText(st.glyph, x, y + 5);
      ctx.restore();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.font = '600 10px Rajdhani, sans-serif';
      ctx.fillText(st.name.toUpperCase(), x, y + 20);
    }

    // Base: an amber house square.
    const base = this.hooks.base();
    if (base) {
      const x = MapPanel.toPx(base.x);
      const y = MapPanel.toPx(base.z);
      ctx.save();
      ctx.shadowColor = '#e8a33d';
      ctx.shadowBlur = 10;
      ctx.fillStyle = '#e8a33d';
      ctx.fillRect(x - 5, y - 5, 10, 10);
      ctx.restore();
      ctx.strokeStyle = 'rgba(232, 163, 61, 0.5)';
      ctx.strokeRect(x - 8.5, y - 8.5, 17, 17);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
      ctx.font = '600 10px Rajdhani, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('BASE', x, y + 20);
    }

    // Clan mates: green dots with names.
    ctx.textAlign = 'left';
    for (const m of this.hooks.mates()) {
      const x = MapPanel.toPx(m.x);
      const y = MapPanel.toPx(m.z);
      ctx.save();
      ctx.shadowColor = '#7fc46a';
      ctx.shadowBlur = 8;
      ctx.fillStyle = '#7fc46a';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(190, 230, 175, 0.85)';
      ctx.font = '600 10px Rajdhani, sans-serif';
      ctx.fillText(m.name, x + 7, y + 3);
    }

    // Waypoints: numbered amber pins (clicking them removes them).
    ctx.textAlign = 'center';
    for (const w of this.hooks.waypoints()) {
      const x = MapPanel.toPx(w.x);
      const y = MapPanel.toPx(w.z);
      ctx.save();
      ctx.shadowColor = '#f0c060';
      ctx.shadowBlur = 9;
      ctx.fillStyle = '#f0c060';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 6, y - 9);
      ctx.lineTo(x - 6, y - 9);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y - 13, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#0c0e11';
      ctx.font = '700 9px Rajdhani, sans-serif';
      ctx.fillText(String(w.id), x, y - 10);
    }

    // The player: a white arrow pointing where the view faces.
    const p = this.hooks.player();
    const x = MapPanel.toPx(p.x);
    const y = MapPanel.toPx(p.z);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-p.yaw);
    ctx.shadowColor = '#fff';
    ctx.shadowBlur = 8;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
