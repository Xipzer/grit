// GRIT trapping verification - headless puppeteer.
//
// Freezes the rAF loop and validates the snare trap loop:
//   - hand-craft from 20 wood + 4 cloth
//   - right-click places it on the ground, armed
//   - a small ground animal wandering onto it is caught with its drop table
//     rolled, while a flyer and a tier-2 predator are ignored
//   - E collects the catch (all-or-nothing) and re-arms the trap
//   - a caught trap survives the game save and a placed-list reload
//   - E on an empty trap packs it back into the bag
//
// Usage: node tools/verify-trapping.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const canvas = document.querySelector('canvas');
const ground = (x, z) => g.world.heightAt(x, z);
const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aimAt = (tx, ty, tz) => {
  const e = eye();
  const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const aimGround = (x, z) => aimAt(x + 0.5, ground(x + 0.5, z + 0.5) + 0.05, z + 0.5);
const rmb = () => canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
const pressE = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const select = (id, n = 1) => { clearBag(); g.inventory.add(id, n); g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1); };
/** Flat, clear cell within build range. */
const flatCell = () => {
  for (let r = 3; r <= 7; r++) for (let a = 0; a < 24; a++) {
    const t = (a / 24) * Math.PI * 2;
    const x = Math.floor(g.player.pos.x + Math.cos(t) * r);
    const z = Math.floor(g.player.pos.z + Math.sin(t) * r);
    if (ground(x + 0.5, z + 0.5) < 13.5 || g.world.slopeAt(x + 0.5, z + 0.5) > 0.18) continue;
    if (g.world.objectsNear(x + 0.5, z + 0.5, 1.5).length) continue;
    return { x, z };
  }
  return null;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    headless: true, // never open a window (house rule)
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
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const CTX = {};
  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(
        new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'),
        CTX,
      );
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  const setup = await run('setup: lock, wait for species protos, find a flat cell', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(60);
    return (async () => {
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      g.world.placedList().forEach((p) => g.world.removePlaced(p.id));
      const cell = flatCell();
      return { ok: n === want && !!cell, protos: n, want, cell };
    })();
  `);
  CTX.CELL = setup.cell;

  await run('craft: 20 wood + 4 cloth makes a snare', `
    clearBag();
    g.inventory.add('wood', 20); g.inventory.add('cloth', 4);
    g.menus.toggle('craft');
    const button = document.querySelector('button[data-recipe="snare_trap"]');
    const disabled = !button || button.disabled;
    if (button) button.click();
    g.menus.close();
    return { ok: !disabled && g.inventory.count('snare_trap') === 1 && g.inventory.count('wood') === 0,
      disabled, snares: g.inventory.count('snare_trap'), wood: g.inventory.count('wood') };
  `);

  await run('place: right-click arms a trap in the cell', `
    const c = ctx.CELL;
    select('snare_trap', 2);
    aimGround(c.x, c.z); steps(1);
    rmb(); steps(1);
    const p = g.world.placedAt(c.x, c.z);
    return { ok: !!p && p.type === 'snare_trap' && p.extra && p.extra.armed === 1 && g.inventory.count('snare_trap') === 1,
      trap: p && { type: p.type, y: +p.y.toFixed(2), extra: p.extra }, snares: g.inventory.count('snare_trap') };
  `);

  await run('catch: a small ground animal is caught, flyers and predators are not', `
    const c = ctx.CELL;
    const trap = g.world.placedAt(c.x, c.z);
    g.creatures.spawnAt('bat', c.x + 0.5, c.z + 0.5);
    g.creatures.spawnAt('wolf', c.x + 0.5, c.z + 0.5);
    steps(60);
    const ignored = !trap.extra.catch && trap.extra.armed === 1;
    const id = g.creatures.spawnAt('pug', c.x + 0.5, c.z + 0.5);
    let waited = 0;
    while (!trap.extra.catch && waited < 300) { steps(1); waited++; }
    const caught = trap.extra.catch === 'pug' && trap.extra.armed === 0 && Array.isArray(trap.extra.loot);
    return { ok: !!id && ignored && caught, ignored, caught, catch: trap.extra.catch, loot: trap.extra.loot, waited };
  `);

  await run('collect: E takes the catch, re-arms, and the save keeps it', `
    const c = ctx.CELL;
    const trap = g.world.placedAt(c.x, c.z);
    // Stage a second catch so the save check has something to persist.
    g.creatures.spawnAt('pug', c.x + 0.5, c.z + 0.5);
    let waited = 0;
    while (!trap.extra.catch && waited < 300) { steps(1); waited++; }
    const meat0 = g.inventory.count('meat'), hide0 = g.inventory.count('hide');
    aimAt(c.x + 0.5, trap.y + 0.1, c.z + 0.5); steps(1);
    pressE(); steps(1);
    const collected = g.inventory.count('meat') > meat0 && g.inventory.count('hide') > hide0;
    const rearmed = trap.extra.armed === 1 && !trap.extra.catch;
    // Catch once more, save, then reload the placed list from the payload.
    g.creatures.spawnAt('pug', c.x + 0.5, c.z + 0.5);
    waited = 0;
    while (!trap.extra.catch && waited < 300) { steps(1); waited++; }
    g.save();
    const payload = JSON.parse(localStorage.getItem(g.saveKey)).placed;
    const saved = payload.find((p) => p.id === trap.id);
    const persisted = !!saved && saved.extra.catch === 'pug' && Array.isArray(saved.extra.loot);
    for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id);
    g.world.loadPlaced(payload);
    const back = g.world.placedAt(c.x, c.z);
    const restored = !!back && back.extra.catch === 'pug' && Math.abs(back.y - trap.y) < 1e-9;
    return { ok: collected && rearmed && persisted && restored,
      collected, rearmed, persisted, restored, y: back && back.y, extra: back && back.extra };
  `);

  await run('pickup: E on an empty trap returns the item', `
    const c = ctx.CELL;
    const trap = g.world.placedAt(c.x, c.z);
    trap.extra = { ...trap.extra, armed: 1, catch: undefined, loot: undefined };
    const before = g.inventory.count('snare_trap');
    aimAt(c.x + 0.5, trap.y + 0.1, c.z + 0.5); steps(1);
    pressE(); steps(1);
    const gone = !g.world.placedAt(c.x, c.z);
    const after = g.inventory.count('snare_trap');
    return { ok: gone && after === before + 1, gone, before, after };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
