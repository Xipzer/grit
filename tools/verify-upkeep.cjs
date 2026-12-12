// GRIT base upkeep & decay verification (roadmap 1.2) — headless puppeteer.
//
// Checks:
//   - decay scales with base size and is capped
//   - placed structures lose hp over time and decay to nothing
//   - stone and metal resist decay more than wood
//   - repair restores hp and consumes the right material
//   - a fuelled generator halves nearby decay, then runs dry
//   - a fuelled recycler turns scrap into metal fragments
//
// Usage: node tools/verify-upkeep.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const U = window.__upkeep;
const DT = 1 / 60;
const clearPlaced = () => { for (const p of g.world.placedList()) g.world.removePlaced(p.id); };
const clearInv = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); };
const place = (type, dx, dz, extra) => {
  const x = Math.floor(g.player.pos.x + dx), z = Math.floor(g.player.pos.z + dz);
  const y = g.world.heightAt(x + 0.5, z + 0.5);
  const p = { id: g.world.placedKey(x, z), type, x, y, z, extra };
  g.world.setPlaced(p);
  return g.world.placedAt(x, z);
};
const hpOf = (p, max) => (p.extra && p.extra.hp !== undefined ? p.extra.hp : max);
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
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 240));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    for (let i = 0; i < 30; i++) g.update(DT);
    clearPlaced(); clearInv();
    return { ok: true, x: Math.round(g.player.pos.x), z: Math.round(g.player.pos.z) };
  `);

  await run('decay: scales with base size and caps', `
    const s = [1, 2, 10, 100, 1000].map((n) => U.decayScale(n));
    const d = [1, 2, 10, 100, 1000].map((n) => U.decayPerSecond(n));
    let mono = true;
    for (let i = 1; i < d.length; i++) if (d[i] < d[i - 1]) mono = false;
    return {
      ok: s[0] === 1 && mono && s[4] === 6 && Math.abs(d[0] * 6 - d[4]) < 1e-9,
      scale: s.map((v) => +v.toFixed(2)), perSec: d.map((v) => +v.toFixed(4)),
    };
  `);

  await run('decay: a structure loses hp over time', `
    clearPlaced();
    const w = place('wall', 20, 20);
    const before = hpOf(w, 15);
    g.upkeep.update(60);
    const after = hpOf(w, 15);
    return { ok: after < before, before, after: +after.toFixed(3) };
  `);

  await run('decay: a bigger base decays faster', `
    clearPlaced();
    const w = place('wall', 20, 20);
    const b0 = hpOf(w, 15);
    g.upkeep.update(60);
    const loss1 = b0 - hpOf(w, 15);
    for (let i = 0; i < 40; i++) place('foundation', 20 + (i % 8) * 2, 24 + Math.floor(i / 8) * 2);
    w.extra = { ...w.extra, hp: 15 };
    g.upkeep.update(60);
    const loss2 = 15 - hpOf(w, 15);
    return { ok: loss2 > loss1 * 2, loss1: +loss1.toFixed(3), loss2: +loss2.toFixed(3), structures: g.world.placedList().length };
  `);

  await run('decay: stone and metal resist decay more than wood', `
    clearPlaced();
    const trial = (material) => {
      clearPlaced();
      const w = place('wall', 20, 20, { hp: 15, material });
      g.upkeep.update(60);
      return 15 - hpOf(w, 15);
    };
    const wood = trial('wood'), stone = trial('stone'), metal = trial('metal');
    // resistedDamage: decay resistance is 1 / 0.8 / 0.6 (structureMaterials).
    return { ok: wood > 0 && Math.abs(stone / wood - 0.8) < 1e-9 && Math.abs(metal / wood - 0.6) < 1e-9,
      wood: +wood.toFixed(4), stone: +stone.toFixed(4), metal: +metal.toFixed(4) };
  `);

  await run('decay: a structure decays to nothing and is removed', `
    clearPlaced();
    const w = place('wall', 20, 20, { hp: 0.01 });
    const id = w.id;
    g.upkeep.update(10);
    return { ok: g.world.placedList().length === 0 && g.world.objectById(id) === undefined, left: g.world.placedList().length };
  `);

  await run('repair: wood restores a wall', `
    clearPlaced(); clearInv();
    const w = place('wall', 20, 20, { hp: 5 });
    g.inventory.add('wood', 50);
    g.interact.hit = { kind: 'placed', x: w.x, y: w.y, z: w.z, nx: 0, ny: 1, nz: 0, dist: 2, placed: w };
    g.interact.place();
    const hp = hpOf(w, 15);
    return {
      ok: hp > 5 && hp <= 15 && g.inventory.count('wood') < 50,
      hp: +hp.toFixed(2), wood: g.inventory.count('wood'),
    };
  `);

  await run('repair: metal stations need fragments', `
    clearPlaced(); clearInv();
    const wb = place('workbench1', 20, 20, { hp: 5 });
    g.inventory.add('wood', 50);
    g.interact.hit = { kind: 'placed', x: wb.x, y: wb.y, z: wb.z, nx: 0, ny: 1, nz: 0, dist: 2, placed: wb };
    g.interact.place();
    const noChange = hpOf(wb, 30) === 5 && g.inventory.count('wood') === 50;
    g.inventory.add('metal_fragment', 50);
    g.interact.place();
    return {
      ok: noChange && hpOf(wb, 30) > 5 && g.inventory.count('metal_fragment') < 50,
      hp: +hpOf(wb, 30).toFixed(2), frags: g.inventory.count('metal_fragment'),
      cost: U.repairCost('wall', 10), metalCost: U.repairCost('workbench1', 10),
    };
  `);

  await run('generator: fuelled halves decay, runs dry', `
    clearPlaced();
    const w = place('wall', 20, 20, { hp: 15 });
    g.upkeep.update(60);
    const lossPlain = 15 - hpOf(w, 15);
    const gen = place('generator', 22, 20, { fuel: 600 });
    w.extra = { ...w.extra, hp: 15 };
    g.upkeep.update(60);
    const lossPowered = 15 - hpOf(w, 15);
    const fuelAfter = gen.extra.fuel;
    gen.extra = { ...gen.extra, fuel: 0 };
    w.extra = { ...w.extra, hp: 15 };
    g.upkeep.update(60);
    const lossDry = 15 - hpOf(w, 15);
    return {
      ok: Math.abs(lossPowered * 2 - lossPlain) < 0.05 && Math.abs(lossDry - lossPlain) < 0.05 && fuelAfter < 600,
      lossPlain: +lossPlain.toFixed(3), lossPowered: +lossPowered.toFixed(3),
      lossDry: +lossDry.toFixed(3), fuelAfter: +fuelAfter.toFixed(1),
    };
  `);

  await run('recycler: fuels scrap into fragments', `
    clearPlaced(); clearInv();
    const r = place('recycler', 1, 1, { fuel: 60 });
    g.inventory.add('scrap', 5);
    g.upkeep.update(6);
    const out = { ok: g.inventory.count('metal_fragment') >= 1 && g.inventory.count('scrap') < 5 && r.extra.fuel < 60,
      frags: g.inventory.count('metal_fragment'), scrap: g.inventory.count('scrap'), fuel: r.extra.fuel };
    g.upkeep.update(6);
    out.ok = out.ok && g.inventory.count('metal_fragment') >= 2;
    out.frags2 = g.inventory.count('metal_fragment');
    return out;
  `);

  console.log('\n=== SUMMARY ===');
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length === 0 ? 'all checks passed (' + results.length + ')' : 'FAILED: ' + JSON.stringify(bad));
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(bad.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
