// GRIT horse taming and riding verification - headless puppeteer.
//
// Freezes the rAF loop and validates the mount loop:
//   - a wild horse is not tamed by E without wheat
//   - three wheat feeds tame it (it leaves the wild set, stays tamed)
//   - E on a tamed horse mounts it, E again dismounts
//   - riding is faster than walking and does not drain stamina
//   - the ridden horse follows the rider
//   - tamed horses survive the save and restore from the payload
//
// Usage: node tools/verify-mounts.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aimAt = (tx, ty, tz) => {
  const e = eye();
  const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const pressE = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const select = (id, n = 1) => { clearBag(); g.inventory.add(id, n); g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1); };
const toasts = () => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);
const lastToast = () => { const t = toasts(); return t.length ? t[t.length - 1] : ''; };
/** Flat, clear ground cell. */
const flatCell = () => {
  for (let r = 2; r <= 8; r++) for (let a = 0; a < 24; a++) {
    const t = (a / 24) * Math.PI * 2;
    const x = g.player.pos.x + Math.cos(t) * r;
    const z = g.player.pos.z + Math.sin(t) * r;
    if (g.world.heightAt(x, z) < 13.5 || g.world.slopeAt(x, z) > 0.08) continue;
    if (g.world.objectsNear(x, z, 2).length) continue;
    return { x, z };
  }
  return null;
};
/** Stand 1.6 m from a creature ref, then aim at it. */
const standBy = (r) => {
  const x = r.x + 1.6, z = r.z;
  g.player.pos.set(x, g.world.heightAt(x, z), z);
  steps(1);
};
/** Ref of one horse by id (other wild horses may be streamed nearby). */
const horseRef = (id) => [...g.world.creatures.values()].find((c) => c.species === 'horse' && (!id || c.id === id));
const aimHorse = (id) => { const r = horseRef(id); if (!r) return null; standBy(r); const r2 = horseRef(id); if (!r2) return null; aimAt(r2.x, r2.y, r2.z); steps(1); return r2; };
const walkDist = (stepsN, sprint) => {
  g.input.keys.clear();
  if (sprint) g.input.keys.add('ShiftLeft');
  g.input.keys.add('KeyW');
  const x0 = g.player.pos.x, z0 = g.player.pos.z;
  steps(stepsN);
  g.input.keys.clear();
  steps(1);
  return Math.hypot(g.player.pos.x - x0, g.player.pos.z - z0);
};
`;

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
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 280));
    return detail;
  };

  const setup = await run('setup: lock, wait for protos, flatten to a clear spot', `
    g.input.locked = true;
    steps(60);
    return (async () => {
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const cell = flatCell();
      if (cell) {
        g.player.pos.set(cell.x, g.world.heightAt(cell.x, cell.z), cell.z);
        g.player.vel.set(0, 0, 0);
        steps(2);
      }
      return { ok: n === want && !!cell, protos: n, want, cell };
    })();
  `);
  CTX.CELL = setup.cell;

  await run('wild: E without wheat does not tame a horse', `
    const c = ctx.CELL;
    const id = g.creatures.spawnAt('horse', c.x + 2, c.z);
    ctx.HORSE = id;
    steps(2);
    clearBag();
    const r = aimHorse(id);
    if (!r) return { ok: false, reason: 'no horse ref' };
    pressE(); steps(1);
    const tamed = g.creatures.tamedList().length;
    return { ok: tamed === 0 && /wheat/i.test(lastToast()), tamed, toast: lastToast() };
  `);

  await run('tame: three wheat feeds tame the horse', `
    select('wheat', 5);
    const feeds = [];
    for (let i = 0; i < 3; i++) {
      const r = aimHorse(ctx.HORSE);
      if (!r) return { ok: false, reason: 'horse lost at feed ' + i, feeds };
      pressE(); steps(1);
      feeds.push(g.creatures.tamedList().length);
    }
    const list = g.creatures.tamedList();
    return { ok: list.length === 1 && g.inventory.count('wheat') === 2, feeds, tamed: list, wheat: g.inventory.count('wheat') };
  `);

  await run('mount: E rides the tamed horse, E again dismounts', `
    const t = g.creatures.tamedList()[0];
    if (!t) return { ok: false, reason: 'no tamed horse' };
    // Stand by the tamed horse and aim at it.
    g.player.pos.set(t.x + 1.6, g.world.heightAt(t.x + 1.6, t.z), t.z);
    steps(1);
    const r = horseRef(t.id);
    if (!r) return { ok: false, reason: 'tamed ref missing' };
    aimAt(r.x, r.y, r.z); steps(1);
    pressE(); steps(1);
    const hit = g.interact.hit;
    const mounted = g.creatures.riding === t.id && g.mountedId === t.id;
    pressE(); steps(1);
    const off = g.creatures.riding === null && g.mountedId === null;
    return { ok: mounted && off, mounted, off, id: t.id,
      hit: hit ? { kind: hit.kind, id: hit.creature && hit.creature.id, species: hit.creature && hit.creature.species } : null,
      refs: [...g.world.creatures.values()].filter((c) => c.species === 'horse').map((c) => ({ id: c.id, x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2) })),
      player: { x: +g.player.pos.x.toFixed(2), y: +g.player.pos.y.toFixed(2), z: +g.player.pos.z.toFixed(2) },
      toast: lastToast() };
  `);

  await run('ride: the horse follows, riding is faster and free of stamina', `
    const t = g.creatures.tamedList()[0];
    const c = ctx.CELL;
    // Mount directly through the public toggle path.
    g.player.pos.set(t.x + 1.6, g.world.heightAt(t.x + 1.6, t.z), t.z);
    steps(1);
    const r = horseRef(t.id);
    aimAt(r.x, r.y, r.z); steps(1);
    pressE(); steps(1);
    const mounted = g.creatures.riding === t.id;
    // Flat run for the speed comparison.
    g.player.pos.set(c.x, g.world.heightAt(c.x, c.z), c.z);
    g.player.vel.set(0, 0, 0);
    steps(2);
    const ridden = walkDist(30, false);
    // The horse under the rider after moving.
    const t2 = g.creatures.tamedList()[0];
    const follow = Math.hypot(t2.x - g.player.pos.x, t2.z - g.player.pos.z) < 1.5;
    // Stamina while galloping is the horse's, not the player's.
    g.survival.stats.stamina = 50;
    walkDist(60, true);
    const stamina = g.survival.stats.stamina;
    // Dismount and repeat the walk on foot from the same spot.
    pressE(); steps(1);
    const off = g.creatures.riding === null;
    g.player.pos.set(c.x, g.world.heightAt(c.x, c.z), c.z);
    g.player.vel.set(0, 0, 0);
    steps(2);
    const walked = walkDist(30, false);
    return { ok: mounted && off && follow && ridden > walked * 1.4 && stamina >= 50,
      mounted, off, follow, ridden: +ridden.toFixed(2), walked: +walked.toFixed(2), stamina };
  `);

  await run('save: tamed horses are in the payload and restore from it', `
    const before = g.creatures.tamedList();
    g.save();
    const payload = JSON.parse(localStorage.getItem(g.saveKey));
    const saved = payload.mounts;
    const inPayload = Array.isArray(saved) && saved.length === before.length && saved.every((m) => m.hp > 0 && Number.isFinite(m.x));
    // Remove every tamed horse, then restore the saved list.
    for (const t of [...g.creatures.tamedList()]) g.creatures.damage(t.id, 9999, t.x, t.y, t.z);
    const empty = g.creatures.tamedList().length === 0;
    g.creatures.restoreTamed(saved);
    const after = g.creatures.tamedList();
    const restored = after.length === before.length
      && Math.abs(after[0].x - before[0].x) < 1e-9
      && Math.abs(after[0].y - before[0].y) < 1e-9
      && Math.abs(after[0].z - before[0].z) < 1e-9
      && after[0].hp === before[0].hp;
    return { ok: inPayload && empty && restored, inPayload, empty, restored, before, after, saved };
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
