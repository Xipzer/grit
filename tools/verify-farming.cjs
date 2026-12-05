// GRIT livestock & farming verification (roadmap 1.4) — headless puppeteer.
//
// Checks:
//   - crop growth is time-based, capped, and hemp grows slower than wheat
//   - crop plots plant from seed, grow, and are harvested repeatedly
//   - cow/sheep pens produce milk/wool while fed and breed up to the cap
//   - milk restores thirst/hunger and is consumed
//
// Usage: node tools/verify-farming.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = process.env.GRIT_URL || 'http://localhost:4177/?menu=0&fresh=1&seed=123&time=12';

const H = `
const g = window.__game;
const F = window.__farm;
const DT = 1 / 60;
const clearPlaced = () => { for (const p of g.world.placedList()) g.world.removePlaced(p.id); };
const clearInv = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); };
const select = (id, n = 1) => {
  g.inventory.slots[0] = id; g.inventory.counts[0] = n; g.inventory.selected = 0;
};
const place = (type, dx, dz, extra) => {
  const x = Math.floor(g.player.pos.x + dx), z = Math.floor(g.player.pos.z + dz);
  const y = g.world.heightAt(x + 0.5, z + 0.5);
  g.world.setPlaced({ id: g.world.placedKey(x, z), type, x, y, z, extra });
  return g.world.placedAt(x, z);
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
    return { ok: true };
  `);

  await run('crops: growth is time-based, capped, hemp slower', `
    const w0 = F.cropGrowth(0, 10, 'wheat');
    const h0 = F.cropGrowth(0, 10, 'hemp');
    const cap = F.cropGrowth(0.9, 10000, 'wheat');
    return { ok: w0 > h0 && w0 > 0 && cap === 1, wheat10: +w0.toFixed(3), hemp10: +h0.toFixed(3), cap };
  `);

  await run('crop plot: plant, grow, harvest twice', `
    clearPlaced(); clearInv();
    const plot = place('crop_plot', 2, 2, { grow: 0 });
    select('wheat_seed', 2);
    g.farm.use(plot);
    const planted = plot.extra.seed === 'wheat' && g.inventory.count('wheat_seed') === 1;
    g.farm.update(130);
    const grown = plot.extra.grow === 1;
    g.farm.use(plot);
    const first = g.inventory.count('wheat');
    const regrow = plot.extra.grow > 0 && plot.extra.grow < 1 && plot.extra.harvests === 1;
    g.farm.update(100);
    g.farm.use(plot);
    const second = g.inventory.count('wheat');
    return { ok: planted && grown && first >= 2 && regrow && second > first && plot.extra.harvests === 2,
      planted, grown, first, second, harvests: plot.extra.harvests };
  `);

  await run('cow pen: feed, produce milk, collect', `
    clearPlaced(); clearInv();
    const pen = place('cow_pen', 2, 2, { animals: 1, fed: 0, produce: 0, breed: 0 });
    select('wheat', 5);
    g.farm.use(pen);
    const fed = pen.extra.fed === 60 && g.inventory.count('wheat') === 4;
    g.farm.update(70);
    const stored = pen.extra.produce >= 1;
    g.farm.use(pen);
    const milk = g.inventory.count('milk');
    return { ok: fed && stored && milk >= 1, fed, produce: +pen.extra.produce.toFixed(2), milk,
      animals: pen.extra.animals };
  `);

  await run('cow pen: breeds up to the cap', `
    clearPlaced(); clearInv();
    const pen = place('cow_pen', 2, 2, { animals: 1, fed: 0, produce: 0, breed: 0 });
    select('wheat', 8);
    for (let i = 0; i < 4; i++) g.farm.use(pen);
    g.farm.update(130);
    const grew = pen.extra.animals === 2;
    for (let i = 0; i < 20; i++) { pen.extra.fed = 240; g.farm.update(130); }
    return { ok: grew && pen.extra.animals === F.penCap, grew, animals: pen.extra.animals, cap: F.penCap };
  `);

  await run('sheep pen: produces wool', `
    clearPlaced(); clearInv();
    const pen = place('sheep_pen', 2, 2, { animals: 2, fed: 0, produce: 0, breed: 0 });
    select('wheat', 3);
    g.farm.use(pen);
    g.farm.update(70);
    g.farm.use(pen);
    return { ok: g.inventory.count('wool') >= 1, wool: g.inventory.count('wool'), produce: +pen.extra.produce.toFixed(2) };
  `);

  await run('milk: drink restores thirst/hunger and is consumed', `
    clearInv();
    select('milk', 1);
    g.survival.stats.hunger = 50;
    g.survival.stats.thirst = 50;
    g.survival.stats.health = 90;
    g.interact.eat();
    const s = g.survival.stats;
    return { ok: s.thirst > 50 && s.hunger > 50 && s.health > 90 && g.inventory.count('milk') === 0,
      thirst: s.thirst, hunger: s.hunger, health: s.health };
  `);

  await run('items: farm items are defined', `
    clearInv();
    const ids = ['milk', 'wool', 'wheat', 'wheat_seed', 'hemp_seed', 'crop_plot', 'cow_pen', 'sheep_pen'];
    const missing = ids.filter((id) => g.inventory.add(id, 1) !== 0);
    return { ok: missing.length === 0, missing };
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
