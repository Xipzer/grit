import { WORLD_EXTENT, worldFor, landMaskAt } from '../world/worldgen';
import type { MonumentSite } from '../world/terrain';
import { WAYPOINT_CAP, nextWaypointId, normalizeWaypoints, type Waypoint } from '../game/waypoints';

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
  /** Parked and known vehicles (the parking indicator). */
  vehicles?(): VehicleMarker[];
  /** Where the player last died (online: their dropped bag). */
  death?(): { x: number; z: number; label: string } | null;
}

/** A vehicle on the map. `parked`: free to board; `occupied`: someone
 *  else's seat; `aboard`: yours now; `wreck`: needs a repair kit;
 *  `remembered`: one of yours out of sight, at its last known spot. */
export interface VehicleMarker {
  id: string;
  kind: string;
  name: string;
  x: number;
  z: number;
  heading: number;
  state: 'parked' | 'occupied' | 'aboard' | 'wreck' | 'remembered';
  /** One of yours (deployed by you): outlined and tagged YOURS. */
  owned?: boolean;
  /** Damage state label when not intact ("Worn", "Damaged", "Critical"). */
  condition?: string;
  /** Upkeep status ("Decaying", "Sheltered", "Cleared in 40 min"). */
  upkeep?: string;
}

const VEHICLE_GLYPH: Record<string, string> = {
  raft: 'R', skiff: 'S', motorboat: 'B', buggy: 'C', motorcycle: 'M', minicopter: 'H',
};
const VEHICLE_COLOR = '#5ec8c8';
const WRECK_COLOR = '#c8644e';

/** A square window onto the world: centre and half-size, in metres. */
export interface MapView {
  cx: number;
  cz: number;
  half: number;
}

/** Canvas backing size; the CSS scales it down on small screens. */
export const MAP_SIZE = 640;
/** Silhouette cells across the fitted frame (sharp to about 3x zoom). */
const GRID = 256;
/** Coarse scan used to find the land bounds (cells across the world). */
const SCAN = 192;
/** Extra room around the island chain, as a fraction of its half-size. */
export const MAP_MARGIN = 0.08;
/** Never frame less than this half-size (a tiny world stays readable). */
const MIN_FRAME_HALF = 600;
/** Deepest zoom: the view is the frame divided by this. */
export const MAP_MAX_ZOOM = 8;
/** Wheel notch zoom factor. */
const WHEEL_STEP = 1.25;
/** Pointer travel (CSS px) before a press becomes a pan, not a click. */
const DRAG_SLOP = 5;

const MONUMENT_STYLE: Record<string, { color: string; glyph: string; name: string }> = {
  airdrop_pad: { color: '#f0a53a', glyph: '◆', name: 'Airdrop pad' },
  oil_rig: { color: '#e0563f', glyph: '◆', name: 'Oil rig' },
  space_center: { color: '#4aa8d8', glyph: '◆', name: 'Space centre' },
};

/**
 * The frame the map opens on: the island chain plus every monument, with a
 * small margin, as a square. Land is found by scanning the real land mask
 * over the whole world; the result is cached per seed.
 */
export function fitIslandFrame(seed: number, monuments: { x: number; z: number; radius?: number }[]): MapView {
  const def = worldFor(seed);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const step = (2 * WORLD_EXTENT) / SCAN;
  for (let j = 0; j < SCAN; j++) {
    const z = -WORLD_EXTENT + (j + 0.5) * step;
    for (let i = 0; i < SCAN; i++) {
      const x = -WORLD_EXTENT + (i + 0.5) * step;
      if (landMaskAt(x, z, def) < 0.05) continue;
      // The cell may hold land anywhere inside it: widen by a whole cell.
      if (x - step < x0) x0 = x - step;
      if (x + step > x1) x1 = x + step;
      if (z - step < z0) z0 = z - step;
      if (z + step > z1) z1 = z + step;
    }
  }
  for (const m of monuments) {
    const r = m.radius ?? 0;
    x0 = Math.min(x0, m.x - r); x1 = Math.max(x1, m.x + r);
    z0 = Math.min(z0, m.z - r); z1 = Math.max(z1, m.z + r);
  }
  if (!Number.isFinite(x0)) return { cx: 0, cz: 0, half: WORLD_EXTENT };
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const raw = Math.max(x1 - x0, z1 - z0) / 2;
  const half = Math.min(WORLD_EXTENT, Math.max(MIN_FRAME_HALF, raw * (1 + MAP_MARGIN)));
  // Keep the square inside the world so nothing beyond the edge is shown.
  const lim = WORLD_EXTENT - half;
  return { cx: Math.max(-lim, Math.min(lim, cx)), cz: Math.max(-lim, Math.min(lim, cz)), half };
}

/**
 * The world map: the island chain silhouette sampled from the real land
 * mask, with monuments, the base, clan mates, the player and clickable
 * waypoints. It opens framed on the island chain; the wheel or a pinch
 * zooms about the pointer, a drag pans, and the view stays inside the frame.
 * Waypoints persist through the hooks; everything else is read straight
 * from the game each draw.
 */
export class MapPanel {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private panel: HTMLElement;
  private silhouette: HTMLCanvasElement | null = null;
  /** A sharper silhouette of the settled view while zoomed in. */
  private detail: { canvas: HTMLCanvasElement; view: MapView } | null = null;
  private detailTimer: number | null = null;
  private frameSeed = NaN;
  private activeState = false;
  /** The fitted island frame (zoom 1) and the current view inside it. */
  frame: MapView = { cx: 0, cz: 0, half: WORLD_EXTENT };
  view: MapView = { cx: 0, cz: 0, half: WORLD_EXTENT };

  /** Vehicle markers in the last draw, with their canvas position and
   *  label (the parking indicator; read by the batteries). */
  drawnVehicles: (VehicleMarker & { px: number; py: number; label: string })[] = [];

  /** Live pointers on the canvas (CSS px), for drag and pinch. */
  private pointers = new Map<number, { x: number; y: number }>();
  /** A press moved past the slop: the next click is not a placement. */
  private dragged = false;
  private pressStart: { x: number; y: number } | null = null;
  private pinchDist = 0;

  constructor(private hooks: MapPanelHooks, panel: HTMLElement) {
    this.panel = panel;
    this.canvas = panel.querySelector<HTMLCanvasElement>('#map-canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.canvas.width = MAP_SIZE;
    this.canvas.height = MAP_SIZE;
    this.canvas.addEventListener('click', (e) => this.onClick(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.canvas.addEventListener(t, (e) => this.onUp(e as PointerEvent));
    }
    panel.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-map-zoom]');
      if (!btn) return;
      const op = btn.dataset.mapZoom;
      if (op === 'fit') this.fit();
      else this.zoomAt(MAP_SIZE / 2, MAP_SIZE / 2, op === 'in' ? 1.5 : 1 / 1.5);
    });
  }

  get active(): boolean {
    return this.activeState;
  }

  /** Current zoom: 1 shows the whole frame. */
  get zoom(): number {
    return this.frame.half / this.view.half;
  }

  open(): void {
    if (this.activeState) return;
    this.activeState = true;
    this.panel.classList.remove('hidden');
    this.ensureFrame();
    this.draw();
  }

  close(): void {
    if (!this.activeState) return;
    this.activeState = false;
    this.pointers.clear();
    this.pressStart = null;
    this.panel.classList.add('hidden');
  }

  /** Back to the whole island chain. */
  fit(): void {
    this.view = { ...this.frame };
    this.draw();
  }

  // ---------------------------------------------------------------- mapping

  /** World x -> canvas pixel in the current view. */
  worldToPxX(x: number): number {
    return ((x - this.view.cx) / (2 * this.view.half) + 0.5) * MAP_SIZE;
  }

  worldToPxZ(z: number): number {
    return ((z - this.view.cz) / (2 * this.view.half) + 0.5) * MAP_SIZE;
  }

  pxToWorldX(px: number): number {
    return (px / MAP_SIZE - 0.5) * 2 * this.view.half + this.view.cx;
  }

  pxToWorldZ(py: number): number {
    return (py / MAP_SIZE - 0.5) * 2 * this.view.half + this.view.cz;
  }

  /** Client (CSS) coordinates -> canvas pixels. */
  private canvasPoint(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: (clientX - rect.left) * (MAP_SIZE / rect.width),
      y: (clientY - rect.top) * (MAP_SIZE / rect.height),
    };
  }

  /** Fit the frame (and reset the view) when the seed changes. */
  private ensureFrame(): void {
    const seed = this.hooks.seed();
    if (this.frameSeed === seed) return;
    this.frame = fitIslandFrame(seed, this.hooks.monuments());
    this.view = { ...this.frame };
    this.silhouette = null;
    this.detail = null;
    this.frameSeed = seed;
  }

  /** Keep the view inside the frame and between zoom 1 and the max. */
  private clampView(): void {
    const f = this.frame;
    const half = Math.max(f.half / MAP_MAX_ZOOM, Math.min(f.half, this.view.half));
    const room = f.half - half;
    this.view = {
      half,
      cx: Math.max(f.cx - room, Math.min(f.cx + room, this.view.cx)),
      cz: Math.max(f.cz - room, Math.min(f.cz + room, this.view.cz)),
    };
  }

  /** Zoom by `factor` keeping the world point under canvas (px, py) fixed. */
  zoomAt(px: number, py: number, factor: number): void {
    const wx = this.pxToWorldX(px);
    const wz = this.pxToWorldZ(py);
    const half = this.view.half / factor;
    this.view = {
      half,
      cx: wx - (px / MAP_SIZE - 0.5) * 2 * half,
      cz: wz - (py / MAP_SIZE - 0.5) * 2 * half,
    };
    this.clampView();
    this.draw();
  }

  /** Pan by a canvas-pixel delta (content follows the pointer). */
  panBy(dxPx: number, dyPx: number): void {
    const k = (2 * this.view.half) / MAP_SIZE;
    this.view = { ...this.view, cx: this.view.cx - dxPx * k, cz: this.view.cz - dyPx * k };
    this.clampView();
    this.draw();
  }

  // ---------------------------------------------------------------- input

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.canvasPoint(e.clientX, e.clientY);
    if (!p || e.deltaY === 0) return;
    this.zoomAt(p.x, p.y, e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP);
  }

  private onDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) {
      this.dragged = false;
      this.pressStart = { x: e.clientX, y: e.clientY };
    } else if (this.pointers.size === 2) {
      // A second finger turns the gesture into a pinch: never a placement.
      this.dragged = true;
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  }

  private onMove(e: PointerEvent): void {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX, y: e.clientY };
    if (this.pointers.size >= 2) {
      // Pinch: the world point under the old finger midpoint scales by the
      // change in finger spread and lands under the new midpoint, so a
      // pinch zooms and pans in one exact step.
      const others = [...this.pointers.entries()].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      const o = others[0];
      const before = this.canvasPoint((prev.x + o.x) / 2, (prev.y + o.y) / 2);
      this.pointers.set(e.pointerId, next);
      const after = this.canvasPoint((next.x + o.x) / 2, (next.y + o.y) / 2);
      const dist = Math.hypot(next.x - o.x, next.y - o.y);
      if (before && after && this.pinchDist > 0 && dist > 0) {
        const wx = this.pxToWorldX(before.x);
        const wz = this.pxToWorldZ(before.y);
        const half = this.view.half / (dist / this.pinchDist);
        this.view = {
          half,
          cx: wx - (after.x / MAP_SIZE - 0.5) * 2 * half,
          cz: wz - (after.y / MAP_SIZE - 0.5) * 2 * half,
        };
        this.clampView();
        this.draw();
      }
      this.pinchDist = dist;
      return;
    }
    this.pointers.set(e.pointerId, next);
    const start = this.pressStart;
    if (!this.dragged && start && Math.hypot(next.x - start.x, next.y - start.y) < DRAG_SLOP) return;
    this.dragged = true;
    this.canvas.classList.add('panning');
    const scale = this.canvasScale();
    this.panBy((next.x - prev.x) * scale, (next.y - prev.y) * scale);
  }

  private onUp(e: PointerEvent): void {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size < 2) this.pinchDist = 0;
    if (this.pointers.size === 0) {
      this.pressStart = null;
      this.canvas.classList.remove('panning');
    }
  }

  /** Canvas pixels per CSS pixel. */
  private canvasScale(): number {
    const w = this.canvas.getBoundingClientRect().width;
    return w > 0 ? MAP_SIZE / w : 1;
  }

  /** Click: on a waypoint removes it, elsewhere places a new one. A click
   *  that ends a drag or pinch does neither. */
  private onClick(e: MouseEvent): void {
    if (this.dragged) {
      this.dragged = false;
      return;
    }
    const p = this.canvasPoint(e.clientX, e.clientY);
    if (!p) return;
    this.toggleAt(p.x, p.y);
  }

  /** Draw a centre reticle (controller: A places at the centre). */
  reticle = false;

  /** Remove the waypoint under canvas (px, py), or place one there. */
  toggleAt(px: number, py: number): void {
    const p = { x: px, y: py };
    const list = this.hooks.waypoints();
    let hit: Waypoint | null = null;
    let best = 14;
    for (const w of list) {
      const d = Math.hypot(this.worldToPxX(w.x) - p.x, this.worldToPxZ(w.z) - p.y);
      if (d < best) { best = d; hit = w; }
    }
    if (hit) {
      this.hooks.setWaypoints(list.filter((w) => w.id !== hit!.id));
    } else {
      if (list.length >= WAYPOINT_CAP) return;
      const id = nextWaypointId(list);
      // normalizeWaypoints clamps to the world extent, whatever the view.
      const [w] = normalizeWaypoints([{
        id, x: Math.round(this.pxToWorldX(p.x)), z: Math.round(this.pxToWorldZ(p.y)), label: `WP ${id}`,
      }]);
      if (w) this.hooks.setWaypoints([...list, w]);
    }
    this.draw();
  }

  // ---------------------------------------------------------------- drawing

  /** The island silhouette over the fitted frame, built once per seed. */
  private silhouetteCanvas(): HTMLCanvasElement {
    if (this.silhouette) return this.silhouette;
    this.silhouette = this.renderLand(this.frame, GRID);
    return this.silhouette;
  }

  /** True when the detail layer matches the current view exactly. */
  get detailReady(): boolean {
    const d = this.detail?.view;
    return !!d && d.cx === this.view.cx && d.cz === this.view.cz && d.half === this.view.half;
  }

  /**
   * Once the view stops moving at a real zoom, resample just that view so
   * the coast stays sharp (the frame silhouette is too coarse past ~2x).
   */
  private scheduleDetail(): void {
    if (this.detailTimer !== null) window.clearTimeout(this.detailTimer);
    this.detailTimer = null;
    if (this.zoom < 1.6 || this.detailReady) return;
    this.detailTimer = window.setTimeout(() => {
      this.detailTimer = null;
      if (!this.activeState || this.zoom < 1.6) return;
      const view = { ...this.view };
      this.detail = { canvas: this.renderLand(view, GRID), view };
      this.draw();
    }, 120);
  }

  /** Sample the land mask over a square window into a MAP_SIZE canvas. */
  private renderLand(area: MapView, grid: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = c.height = MAP_SIZE;
    const ctx = c.getContext('2d')!;
    const def = worldFor(this.hooks.seed());
    const img = ctx.createImageData(grid, grid);
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const x = area.cx + ((gx + 0.5) / grid - 0.5) * 2 * area.half;
        const z = area.cz + ((gy + 0.5) / grid - 0.5) * 2 * area.half;
        const m = Math.min(1, landMaskAt(x, z, def));
        if (m < 0.05) continue;
        const o = (gy * grid + gx) * 4;
        // Shoreline reads lighter than the interior.
        img.data[o] = Math.round(28 + (1 - m) * 40);
        img.data[o + 1] = Math.round(38 + (1 - m) * 34);
        img.data[o + 2] = Math.round(30 + (1 - m) * 20);
        img.data[o + 3] = Math.round((0.35 + m * 0.6) * 255);
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = grid;
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, 0, 0, MAP_SIZE, MAP_SIZE);
    return c;
  }

  /** Redraw the whole map: water, silhouette, grid, then live markers. */
  draw(): void {
    this.ensureFrame();
    const ctx = this.ctx;
    const f = this.frame;
    const v = this.view;

    // Water: deep navy with a faint radial lightening toward the middle.
    const grad = ctx.createRadialGradient(MAP_SIZE / 2, MAP_SIZE / 2, MAP_SIZE * 0.1, MAP_SIZE / 2, MAP_SIZE / 2, MAP_SIZE * 0.7);
    grad.addColorStop(0, '#0d1c26');
    grad.addColorStop(1, '#070e14');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, MAP_SIZE, MAP_SIZE);

    // The view is a sub-square of the frame: crop the silhouette to it, or
    // use the sharper detail layer once it matches the settled view.
    ctx.imageSmoothingEnabled = true;
    if (this.detailReady) {
      ctx.drawImage(this.detail!.canvas, 0, 0);
    } else {
      const sScale = MAP_SIZE / (2 * f.half);
      const sx = (v.cx - v.half - (f.cx - f.half)) * sScale;
      const sy = (v.cz - v.half - (f.cz - f.half)) * sScale;
      const sw = 2 * v.half * sScale;
      ctx.drawImage(this.silhouetteCanvas(), sx, sy, sw, sw, 0, 0, MAP_SIZE, MAP_SIZE);
      this.scheduleDetail();
    }

    // Grid: 1 km lines, or 250 m once zoomed far enough that 1 km is wide.
    const spacing = v.half > 1500 ? 1000 : 250;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let g = Math.ceil((v.cx - v.half) / spacing) * spacing; g <= v.cx + v.half; g += spacing) {
      const p = Math.round(this.worldToPxX(g)) + 0.5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, MAP_SIZE); ctx.stroke();
    }
    for (let g = Math.ceil((v.cz - v.half) / spacing) * spacing; g <= v.cz + v.half; g += spacing) {
      const p = Math.round(this.worldToPxZ(g)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(MAP_SIZE, p); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(232, 163, 61, 0.18)';
    ctx.strokeRect(0.5, 0.5, MAP_SIZE - 1, MAP_SIZE - 1);

    // Scale bar (bottom-left) and north mark.
    const barM = spacing;
    const barPx = (barM / (2 * v.half)) * MAP_SIZE;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(14, MAP_SIZE - 16, barPx, 2);
    ctx.font = '600 10px Rajdhani, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(barM >= 1000 ? `${barM / 1000} km` : `${barM} m`, 14, MAP_SIZE - 22);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '700 11px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', MAP_SIZE / 2, 16);

    const inView = (x: number, y: number, pad = 20): boolean =>
      x > -pad && y > -pad && x < MAP_SIZE + pad && y < MAP_SIZE + pad;

    // Monuments: a diamond per type with its name underneath.
    ctx.textAlign = 'center';
    for (const site of this.hooks.monuments()) {
      const st = MONUMENT_STYLE[site.type] ?? { color: '#fff', glyph: '◆', name: site.type };
      const x = this.worldToPxX(site.x);
      const y = this.worldToPxZ(site.z);
      if (!inView(x, y)) continue;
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
      const x = this.worldToPxX(base.x);
      const y = this.worldToPxZ(base.z);
      if (inView(x, y)) {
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
    }

    // Vehicles (the parking indicator): a teal tile per hull with its kind
    // glyph, a nose tick for the heading, and name + distance underneath.
    // Wrecks are rust red; your out-of-sight ones are dimmed "last seen".
    this.drawnVehicles = [];
    const me = this.hooks.player();
    for (const vm of this.hooks.vehicles?.() ?? []) {
      if (vm.state === 'aboard') continue; // the player arrow is on it
      const x = this.worldToPxX(vm.x);
      const y = this.worldToPxZ(vm.z);
      if (!inView(x, y)) continue;
      const color = vm.state === 'wreck' ? WRECK_COLOR : VEHICLE_COLOR;
      const dist = Math.round(Math.hypot(vm.x - me.x, vm.z - me.z));
      const tag = [vm.owned ? 'YOURS' : '',
        vm.state === 'wreck' ? 'WRECK' : vm.state === 'remembered' ? 'LAST SEEN' : vm.state === 'occupied' ? 'IN USE' : 'PARKED',
        vm.state !== 'wreck' && vm.condition ? vm.condition.toUpperCase() : '', vm.upkeep ? vm.upkeep.toUpperCase() : ''].filter(Boolean).join(' · ');
      const label = `${vm.name.toUpperCase()} · ${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${dist} m`}`;
      ctx.save();
      ctx.globalAlpha = vm.state === 'remembered' ? 0.55 : vm.state === 'occupied' ? 0.75 : 1;
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x - 6.5, y - 6.5, 13, 13, 3);
      ctx.fill();
      if (vm.owned) {
        // Yours: a white ring around the tile.
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(x - 9, y - 9, 18, 18, 4);
        ctx.stroke();
      }
      // Nose tick: the hull's facing (nose toward -z at heading 0).
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - Math.sin(vm.heading) * 8, y - Math.cos(vm.heading) * 8);
      ctx.lineTo(x - Math.sin(vm.heading) * 12, y - Math.cos(vm.heading) * 12);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#0c0e11';
      ctx.font = '700 10px Rajdhani, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(VEHICLE_GLYPH[vm.kind] ?? 'V', x, y + 3.5);
      ctx.fillStyle = 'rgba(200, 240, 240, 0.85)';
      ctx.font = '600 9px Rajdhani, sans-serif';
      ctx.fillText(label, x, y + 19);
      ctx.fillStyle = vm.state === 'wreck' ? 'rgba(230, 150, 130, 0.8)' : 'rgba(170, 215, 215, 0.6)';
      ctx.fillText(tag, x, y + 29);
      ctx.restore();
      this.drawnVehicles.push({ ...vm, px: x, py: y, label: `${label} · ${tag}` });
    }

    // Clan mates: green dots with names.
    ctx.textAlign = 'left';
    for (const m of this.hooks.mates()) {
      const x = this.worldToPxX(m.x);
      const y = this.worldToPxZ(m.z);
      if (!inView(x, y)) continue;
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
      const x = this.worldToPxX(w.x);
      const y = this.worldToPxZ(w.z);
      if (!inView(x, y)) continue;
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

    // Where the player last died: a red cross with its label.
    const death = this.hooks.death?.();
    if (death) {
      const x = this.worldToPxX(death.x);
      const y = this.worldToPxZ(death.z);
      if (inView(x, y)) {
        ctx.save();
        ctx.shadowColor = '#e06050';
        ctx.shadowBlur = 8;
        ctx.strokeStyle = '#e06050';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5);
        ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5);
        ctx.stroke();
        ctx.restore();
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(255, 190, 180, 0.9)';
        ctx.font = '600 10px Rajdhani, sans-serif';
        ctx.fillText(death.label, x + 9, y + 3);
        ctx.textAlign = 'center';
      }
    }

    // The player: a white arrow facing the view direction. Off the map
    // (sailing beyond the frame, or panned away) it pins to the edge, dimmed.
    const p = this.hooks.player();
    let x = this.worldToPxX(p.x);
    let y = this.worldToPxZ(p.z);
    const off = !inView(x, y, -8);
    if (off) {
      x = Math.max(10, Math.min(MAP_SIZE - 10, x));
      y = Math.max(10, Math.min(MAP_SIZE - 10, y));
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-p.yaw);
    ctx.globalAlpha = off ? 0.55 : 1;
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

    const zoomEl = this.panel.querySelector('#map-zoom-val');
    if (zoomEl) zoomEl.textContent = `${this.zoom.toFixed(this.zoom < 10 ? 1 : 0)}×`;

    if (this.reticle) {
      const c = MAP_SIZE / 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(c - 12, c); ctx.lineTo(c - 4, c);
      ctx.moveTo(c + 4, c); ctx.lineTo(c + 12, c);
      ctx.moveTo(c, c - 12); ctx.lineTo(c, c - 4);
      ctx.moveTo(c, c + 4); ctx.lineTo(c, c + 12);
      ctx.stroke();
    }
  }
}
