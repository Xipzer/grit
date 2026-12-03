import { Game } from './game/Game';

const app = document.getElementById('app')!;
const canvas = document.createElement('canvas');
app.appendChild(canvas);

// ?seed=123 for a reproducible world; random otherwise.
// ?menu=0 starts straight into the world (no click-to-play overlay).
const params = new URLSearchParams(location.search);
const seedParam = params.get('seed');
const seed =
  seedParam !== null && seedParam !== ''
    ? parseInt(seedParam, 10) || 0
    : (Math.random() * 0x7fffffff) | 0;

if (params.get('menu') === '0') {
  document.getElementById('overlay')?.classList.add('hidden');
}

// ?time=21 starts at 21:00 (0-24). t=0 is 06:00 sunrise, t=0.25 is noon.
let startT = 0.2;
const timeParam = params.get('time');
if (timeParam !== null && timeParam !== '') {
  const hours = parseFloat(timeParam);
  if (!Number.isNaN(hours)) startT = ((hours + 18) % 24) / 24;
}

new Game(canvas, seed, startT);
