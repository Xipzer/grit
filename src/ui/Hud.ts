import * as THREE from 'three';
import { PLACEABLE } from '../game/blocks';

/** Crosshair stats readout + block hotbar. */
export class Hud {
  private stats: HTMLElement;
  private slots: HTMLElement[] = [];
  private selected = 0;
  private fps = 60;

  constructor() {
    this.stats = document.getElementById('stats')!;
    const hotbar = document.getElementById('hotbar')!;
    PLACEABLE.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML =
        `<span class="key">${i + 1}</span>` +
        `<span class="swatch" style="background:${p.css}"></span>` +
        `<span class="name">${p.name}</span>`;
      hotbar.appendChild(el);
      this.slots.push(el);
    });
    this.setSelected(0);
  }

  getSelected(): number {
    return this.selected;
  }

  setSelected(i: number): void {
    if (i < 0 || i >= this.slots.length) return;
    this.selected = i;
    this.slots.forEach((s, j) => s.classList.toggle('selected', j === i));
  }

  update(dt: number, pos: THREE.Vector3, timeOfDay: number, seed: number): void {
    const inst = 1 / Math.max(dt, 1e-4);
    this.fps = this.fps * 0.95 + inst * 0.05;

    // Sun: t=0 sunrise, t=0.25 noon, t=0.5 sunset, t=0.75 midnight.
    const dayFrac = (timeOfDay + 0.25) % 1;
    const hours = Math.floor(dayFrac * 24);
    const mins = Math.floor((dayFrac * 24 - hours) * 60);
    this.stats.textContent =
      `FPS ${Math.round(this.fps)}   ` +
      `x ${pos.x.toFixed(1)}  y ${pos.y.toFixed(1)}  z ${pos.z.toFixed(1)}   ` +
      `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}   ` +
      `seed ${seed}`;
  }
}
