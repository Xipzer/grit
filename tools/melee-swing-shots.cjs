// GRIT per-weapon melee swing screenshots — headless puppeteer.
//
// Arms each melee weapon and captures the first-person viewmodel at fixed
// swing phases (windup, contact, recovery) by driving weapon.swingT directly.
// Verifies the per-weapon swing arcs: chops (axe) read overhead with an early
// contact and an up/right recoil, slashes (knife/katana/machete) sweep
// diagonally low, the spear thrusts along the view axis, and the rock/sledge
// smash overhead.
//
// Usage: node tools/melee-swing-shots.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-melee-swing';

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const findFlat = () => {
  for (let r = 4; r <= 200; r += 5) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = g.player.pos.x + Math.cos(ang) * r, z = g.player.pos.z + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) return { x, z };
    }
  }
  return null;
};
const arm = (id) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
// Drive the swing to a fixed phase and render. swingT is 0..1 over the swing.
const swingTo = (t) => {
  g.weapon.swingT = t;
  steps(1);
  g.render();
};
`;

// Weapons to capture, with the swingT of each keyframe (windup peak, contact,
// recovery peak) so the shots land on the actual arc extremes. These mirror
// the MELEE_ARC table in Character.ts.
const WEAPONS = [
  ['stone_hatchet', 0.25, 0.45, 0.7],
  ['metal_hatchet', 0.25, 0.45, 0.7],
  ['fireaxe', 0.24, 0.46, 0.72],
  ['battleaxe', 0.26, 0.5, 0.75],
  ['stone_pickaxe', 0.25, 0.48, 0.72],
  ['metal_pickaxe', 0.25, 0.48, 0.72],
  ['knife', 0.2, 0.42, 0.62],
  ['katana', 0.22, 0.48, 0.7],
  ['machete', 0.2, 0.46, 0.68],
  ['spear', 0.18, 0.42, 0.62],
  ['rock', 0.3, 0.55, 0.78],
  ['sledge', 0.32, 0.58, 0.8],
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 200));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    const flat = findFlat();
    if (flat) { g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    g.input.yaw = 0.7; g.input.pitch = -0.05;
    steps(3);
    return { ok: !!flat, chunks: n };
  `);

  for (const [m, tWindup, tContact, tRecovery] of WEAPONS) {
    // windup peak, contact, recovery peak — each weapon's own keyframe times.
    for (const [tag, t] of [['windup', tWindup], ['contact', tContact], ['recovery', tRecovery]]) {
      await run('swing-' + m + '-' + tag, `
        arm(${JSON.stringify(m)});
        steps(2);
        swingTo(${t});
        const held = g.character.held;
        return { ok: !!held, swingT: +g.weapon.swingT.toFixed(3) };
      `);
      await page.screenshot({ path: OUT + '-' + m + '-' + tag + '.png' });
    }
  }

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
