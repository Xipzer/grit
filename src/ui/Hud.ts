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
  private barVals: Record<string, HTMLElement> = {};
  private slots: HTMLElement[] = [];
  private stats: HTMLElement;
  private toasts: HTMLElement;
  private target: HTMLElement;
  private progress: HTMLElement;
  private wrap: HTMLElement;
  private fps = 60;
  private toastTimers: number[] = [];

  constructor() {
    this.stats = document.getElementById('stats')!;
    this.toasts = document.getElementById('toasts')!;
    this.target = document.getElementById('target')!;
    this.progress = document.getElementById('harvest-progress')!;
    this.wrap = document.getElementById('harvest-wrap')!;
    const hotbar = document.getElementById('hotbar')!;
    for (let i = 0; i < 8; i++) {
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML = `<span class="key">${i + 1}</span><span class="icon"></span><span class="count"></span>`;
      hotbar.appendChild(el);
      this.slots.push(el);
    }
    for (const [id, label] of [
      ['health', 'Health'], ['hunger', 'Hunger'], ['thirst', 'Thirst'],
      ['temp', 'Temp'], ['stamina', 'Stamina'],
    ] as [string, string][]) {
      const row = document.createElement('div');
      row.className = 'bar-row';
      row.innerHTML = `<span class="bar-label">${label}</span><div class="bar"><div class="bar-fill" id="bar-${id}"></div></div><span class="bar-val" id="barval-${id}"></span>`;
      document.getElementById('bars')!.appendChild(row);
      this.bars[id] = document.getElementById(`bar-${id}`)!;
      this.barVals[id] = document.getElementById(`barval-${id}`)!;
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

    const set = (id: string, v: number, max: number, text: string): void => {
      this.bars[id].style.width = `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
      this.barVals[id].textContent = text;
    };
    set('health', stats.health, 100, `${Math.round(stats.health)}`);
    set('hunger', stats.hunger, 100, `${Math.round(stats.hunger)}`);
    set('thirst', stats.thirst, 100, `${Math.round(stats.thirst)}`);
    set('temp', stats.temp, 50, `${Math.round(stats.temp)}°`);
    set('stamina', stats.stamina, 100, `${Math.round(stats.stamina)}`);
    this.bars.temp.style.opacity = String(stats.temp < 20 ? 1 : 0.55);

    if (target) {
      this.target.textContent = `${target.name}  ${target.hp}/${target.maxHp}`;
      this.target.style.display = 'block';
    } else {
      this.target.style.display = 'none';
    }

    this.wrap.style.display = harvest > 0 ? 'block' : 'none';
    this.progress.style.width = harvest > 0 ? `${Math.min(100, harvest * 100)}%` : '0%';
  }
}
