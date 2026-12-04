import { Inventory } from '../game/Inventory';
import { ITEMS } from '../game/items';
import { Stats } from '../game/Survival';
import { TargetInfo } from '../game/Interact';

/**
 * Rust-style HUD: survival bars, hotbar, crosshair with harvest
 * progress, toasts and a target readout.
 */
export class Hud {
  private bars: Record<string, HTMLElement> = {};
  private slots: HTMLElement[] = [];
  private stats: HTMLElement;
  private toasts: HTMLElement;
  private target: HTMLElement;
  private ring: HTMLElement;
  private fps = 60;
  private toastTimers: number[] = [];

  constructor() {
    this.stats = document.getElementById('stats')!;
    this.toasts = document.getElementById('toasts')!;
    this.target = document.getElementById('target')!;
    this.ring = document.getElementById('ch-ring')!;
    const hotbar = document.getElementById('hotbar')!;
    for (let i = 0; i < 8; i++) {
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML = `<span class="icon"></span><span class="count"></span>`;
      hotbar.appendChild(el);
      this.slots.push(el);
    }
    for (const id of ['health', 'hunger', 'thirst', 'temp', 'stamina']) {
      const row = document.createElement('div');
      row.className = 'bar';
      row.title = id;
      row.innerHTML = `<div class="bar-fill" id="bar-${id}"></div>`;
      document.getElementById('bars')!.appendChild(row);
      this.bars[id] = document.getElementById(`bar-${id}`)!;
    }
  }

  setSelected(i: number): void {
    this.slots.forEach((s, j) => s.classList.toggle('selected', j === i));
  }

  renderHotbar(inv: Inventory): void {
    for (let i = 0; i < 8; i++) {
      const id = inv.slots[i];
      const el = this.slots[i];
      const icon = el.querySelector('.icon')!;
      const count = el.querySelector('.count')!;
      if (id) {
        icon.textContent = ITEMS[id].icon;
        count.textContent = inv.counts[i] > 1 ? String(inv.counts[i]) : '';
      } else {
        icon.textContent = '';
        count.textContent = '';
      }
    }
    this.setSelected(inv.selected);
  }

  toast(text: string): void {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    this.toasts.appendChild(el);
    while (this.toasts.children.length > 5) this.toasts.firstChild?.remove();
    const t = window.setTimeout(() => el.remove(), 2600);
    this.toastTimers.push(t);
    if (this.toastTimers.length > 12) this.toastTimers.shift();
  }

  update(
    dt: number,
    pos: { x: number; z: number },
    timeOfDay: number,
    seed: number,
    stats: Stats,
    target: TargetInfo | null,
    harvest: number,
  ): void {
    const inst = 1 / Math.max(dt, 1e-4);
    this.fps = this.fps * 0.95 + inst * 0.05;

    const dayFrac = (timeOfDay + 0.25) % 1;
    const hours = Math.floor(dayFrac * 24);
    const mins = Math.floor((dayFrac * 24 - hours) * 60);
    this.stats.textContent =
      `FPS ${Math.round(this.fps)}   ` +
      `x ${pos.x.toFixed(1)}  z ${pos.z.toFixed(1)}   ` +
      `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}   ` +
      `seed ${seed}`;

    const set = (id: string, v: number, max: number): void => {
      this.bars[id].style.width = `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
    };
    set('health', stats.health, 100);
    set('hunger', stats.hunger, 100);
    set('thirst', stats.thirst, 100);
    set('temp', stats.temp, 50);
    set('stamina', stats.stamina, 100);
    // Temperature bar shifts blue (cold) -> white (comfortable) -> red (hot).
    this.bars.temp.style.background = tempColor(stats.temp);

    if (target) {
      this.target.textContent = `${target.name}  ${target.hp}/${target.maxHp}`;
      this.target.style.display = 'block';
    } else {
      this.target.style.display = 'none';
    }

    // Harvest progress: Rust-style ring around the crosshair.
    if (harvest > 0) {
      const deg = Math.min(1, harvest) * 360;
      this.ring.style.display = 'block';
      this.ring.style.background = `conic-gradient(rgba(255,255,255,0.95) ${deg}deg, transparent ${deg}deg)`;
    } else {
      this.ring.style.display = 'none';
    }
  }
}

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
