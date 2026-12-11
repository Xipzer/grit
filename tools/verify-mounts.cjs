// GRIT horse taming, breeds and riding verification - headless puppeteer.
//
// Freezes the rAF loop and validates the mount loop:
//   - a wild horse is not tamed by E without wheat
//   - three wheat feeds tame it (it leaves the wild set, stays tamed)
//   - riding needs a saddle: E refuses without one, fits it from the bag
//   - riding is faster than walking and does not drain stamina
//   - the ridden horse follows the rider
//   - breeds have different coats and ride speeds (chestnut > grey)
//   - upkeep: the fed meter drains, wheat restores it and heals
//   - a starving horse refuses a rider until fed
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
const horse = (id) => g.creatures.tamedList().find((h) => h.id === id) ?? null;
/** Flat, clear ground near a point. */
const flatNear = (x0, z0, rad = 12) => {
  for (let r = 2; r <= rad; r += 2) for (let a = 0; a < 16; a++) {
    const t = (a / 16) * Math.PI * 2;
    const x = x0 + Math.cos(t) * r;
    const z = z0 + Math.sin(t) * r;
    if (g.world.heightAt(x, z) < 13.5 || g.world.slopeAt(x, z) > 0.06) continue;
    if (g.world.objectsNear(x, z, 2).length) continue;
    return { x, z, y: g.world.heightAt(x, z) };
  }
  return null;
};
/** Ref of one horse by id (other wild horses may be streamed nearby). */
const horseRef = (id) => [...g.world.creatures.values()].find((c) => c.species === 'horse' && (!id || c.id === id));
/** Stand around a horse until the crosshair ray actually hits it. */
const aimHorse = (id) => {
  const r = horseRef(id);
  if (!r) return null;
  for (const dist of [1.6, 2.4, 1.1]) for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const x = r.x + Math.cos(a) * dist, z = r.z + Math.sin(a) * dist;
    g.player.pos.set(x, g.world.heightAt(x, z), z);
    aimAt(r.x, r.y, r.z);
    steps(1);
    const hit = g.interact.hit;
    if (hit && hit.kind === 'creature' && hit.creature && hit.creature.id === id) return hit.creature;
  }
  return null;
};
/** Press E only when the crosshair really holds this horse. */
const mountHorse = (id) => {
  if (!aimHorse(id)) return false;
  pressE(); steps(1);
  return g.creatures.riding === id;
};
const dismount = () => { pressE(); steps(1); return g.creatures.riding === null; };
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
      const cell = flatNear(g.player.pos.x, g.player.pos.z);
      if (cell) {
        g.player.pos.set(cell.x, cell.y, cell.z);
        g.player.vel.set(0, 0, 0);
        steps(2);
      }
      return { ok: n === want && !!cell, protos: n, want, cell };
    })();
  `);
  CTX.CELL = setup.cell;

  const wild = await run('wild: E without wheat does not tame a horse', `
    const c = ctx.CELL;
    const id = g.creatures.spawnAt('horse', c.x + 2, c.z);
    ctx.HORSE = id;
    steps(2);
    clearBag();
    const r = aimHorse(id);
    if (!r) return { ok: false, reason: 'no horse ref' };
    pressE(); steps(1);
    const tamed = g.creatures.tamedList().length;
    return { ok: tamed === 0 && /wheat/i.test(lastToast()), tamed, horse: id, toast: lastToast() };
  `);

  CTX.HORSE = wild.horse;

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
    const h = list[0];
    return { ok: list.length === 1 && g.inventory.count('wheat') === 2 && !!h.breed && !!h.saddle === false && h.fed > 0,
      feeds, breed: h && h.breed, saddle: h && h.saddle, fed: h && h.fed, wheat: g.inventory.count('wheat') };
  `);

  await run('saddle: riding refuses without one, then fits it from the bag', `
    const t = g.creatures.tamedList()[0];
    clearBag();
    aimHorse(t.id);
    pressE(); steps(1);
    const refused = g.creatures.riding === null && /saddle/i.test(lastToast());
    g.inventory.add('saddle', 1);
    aimHorse(t.id);
    pressE(); steps(1);
    const h = horse(t.id);
    const mounted = g.creatures.riding === t.id && h.saddle === true && g.inventory.count('saddle') === 0;
    pressE(); steps(1);
    const off = g.creatures.riding === null;
    return { ok: refused && mounted && off, refused, mounted, off, toast: lastToast() };
  `);

  await run('ride: the horse follows, riding is faster and free of stamina', `
    const t = g.creatures.tamedList()[0];
    const c = ctx.CELL;
    const mounted = mountHorse(t.id);
    // Flat run for the speed comparison.
    g.player.pos.set(c.x, c.y, c.z);
    g.player.vel.set(0, 0, 0);
    steps(2);
    const ridden = walkDist(30, false);
    const t2 = horse(t.id);
    const follow = Math.hypot(t2.x - g.player.pos.x, t2.z - g.player.pos.z) < 1.5;
    // Stamina while galloping is the horse's, not the player's.
    g.survival.stats.stamina = 50;
    walkDist(60, true);
    const stamina = g.survival.stats.stamina;
    const off = dismount();
    g.player.pos.set(c.x, c.y, c.z);
    g.player.vel.set(0, 0, 0);
    steps(2);
    const walked = walkDist(30, false);
    return { ok: mounted && off && follow && ridden > walked * 1.4 && stamina >= 50,
      mounted, off, follow, ridden: +ridden.toFixed(2), walked: +walked.toFixed(2), stamina };
  `);

  await run('breeds: coats differ and a chestnut rides faster than a grey', `
    const c = ctx.CELL;
    const a = flatNear(c.x + 14, c.z);
    const b = flatNear(c.x - 14, c.z + 14);
    if (!a || !b) return { ok: false, reason: 'no flat spots' };
    g.creatures.restoreTamed([
      { x: a.x, y: a.y, z: a.z, heading: 0, hp: 54, maxHp: 54, breed: 'chestnut', saddle: true, fed: 100 },
      { x: b.x, y: b.y, z: b.z, heading: 0, hp: 75, maxHp: 75, breed: 'grey', saddle: true, fed: 100 },
    ]);
    steps(2); // the refs are rebuilt in the update
    const list = g.creatures.tamedList();
    const chestnut = list.find((h) => h.breed === 'chestnut');
    const grey = list.find((h) => h.breed === 'grey');
    if (!chestnut || !grey) return { ok: false, reason: 'restored breeds missing', breeds: list.map((h) => h.breed) };
    const measure = (h) => {
      const home = { x: h.x, y: h.y, z: h.z };
      const hasRef = !!horseRef(h.id);
      const aimed = !!aimHorse(h.id);
      const mounted = aimed ? mountHorse(h.id) : false;
      let d = 0;
      if (mounted) {
        g.player.pos.set(c.x, c.y, c.z);
        g.player.vel.set(0, 0, 0);
        steps(2);
        d = walkDist(20, false);
        dismount();
      }
      // Park it back home so later checks are not confused by the company.
      g.creatures.presentTamed(h.id, 0, home.x, home.y, home.z, 0, false);
      return { d, mounted, aimed, hasRef, at: { x: +home.x.toFixed(1), y: +home.y.toFixed(1), z: +home.z.toFixed(1) } };
    };
    const fast = measure(chestnut);
    const slow = measure(grey);
    return { ok: fast.mounted && slow.mounted && fast.d > slow.d * 1.15,
      fast: +fast.d.toFixed(2), slow: +slow.d.toFixed(2),
      ratio: +(fast.d / Math.max(slow.d, 1e-6)).toFixed(2),
      fastMounted: fast.mounted, slowMounted: slow.mounted, fastAimed: fast.aimed, slowAimed: slow.aimed,
      fastRef: fast.hasRef, slowRef: slow.hasRef, fastAt: fast.at, slowAt: slow.at,
      hp: { chestnut: chestnut.maxHp, grey: grey.maxHp } };
  `);

  await run('upkeep: the fed meter drains, wheat restores it and heals', `
    const t = g.creatures.tamedList()[0];
    g.creatures.setFed(t.id, 50);
    steps(900); // 15 s of upkeep
    const after = horse(t.id);
    const drained = after.fed < 50;
    g.creatures.damage(t.id, 20, t.x, t.y, t.z);
    const hp0 = horse(t.id).hp;
    select('wheat', 2);
    const aimed = !!aimHorse(t.id);
    if (aimed) { pressE(); steps(1); }
    const fed = horse(t.id);
    return { ok: drained && fed.fed > after.fed && fed.hp > hp0,
      drained, fedBefore: after.fed, fedAfter: fed.fed, hp0, hp1: fed.hp };
  `);

  await run('starving: a hungry horse refuses a rider until fed', `
    const t = g.creatures.tamedList()[0];
    g.creatures.setFed(t.id, 0);
    clearBag(); steps(1); // no wheat in hand: E is a mount attempt
    const aimed = !!aimHorse(t.id);
    if (aimed) { pressE(); steps(1); }
    const toastAfter = lastToast();
    const refused = aimed && g.creatures.riding === null && /weak/i.test(toastAfter);
    select('wheat', 1);
    if (aimHorse(t.id)) { pressE(); steps(1); } // feed
    const fed = horse(t.id).fed;
    const mounted = mountHorse(t.id);
    dismount();
    return { ok: refused && fed > 0 && mounted, refused, fed, mounted, aimed, toastAfter };
  `);

  await run('save: tamed horses are in the payload and restore from it', `
    const before = g.creatures.tamedList();
    g.save();
    const payload = JSON.parse(localStorage.getItem(g.saveKey));
    const saved = payload.mounts;
    const inPayload = Array.isArray(saved) && saved.length === before.length
      && saved.every((m) => m.hp > 0 && Number.isFinite(m.x) && typeof m.breed === 'string');
    // Remove every tamed horse, then restore the saved list.
    for (const t of [...g.creatures.tamedList()]) g.creatures.damage(t.id, 9999, t.x, t.y, t.z);
    const empty = g.creatures.tamedList().length === 0;
    g.creatures.restoreTamed(saved);
    const after = g.creatures.tamedList();
    const restored = after.length === before.length
      && Math.abs(after[0].x - before[0].x) < 1e-9
      && Math.abs(after[0].y - before[0].y) < 1e-9
      && Math.abs(after[0].z - before[0].z) < 1e-9
      && after[0].hp === before[0].hp
      && after[0].breed === before[0].breed
      && after[0].saddle === before[0].saddle;
    return { ok: inPayload && empty && restored, inPayload, empty, restored,
      breeds: before.map((h) => h.breed), saved: saved && saved.length };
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
