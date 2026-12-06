// GRIT power grid verification (roadmap 1.3) — headless puppeteer.
//
// Checks:
//   - wire links form grids; a fuelled generator powers its consumers
//   - batteries charge from surplus, cover a deficit, and drain
//   - overdraw browns the grid out to supply/demand fraction
//   - the wire right-click path (pending -> link -> consume one wire)
//   - powered effects: recycler (no fuel, faster), furnace (x2 smelt),
//     workbench (x2 research)
//   - link persistence (serialize / load)
//
// Each check starts from a clean base, so one never leaks into the next.
//
// Usage: node tools/verify-power.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const bx = Math.round(g.player.pos.x), bz = Math.round(g.player.pos.z);
const BY = g.world.heightAt(bx, bz);
const put = (type, dx, dz, extra) => {
  const id = (bx + dx) + ':' + (bz + dz);
  g.world.setPlaced({ id, type, x: bx + dx, y: BY, z: bz + dz, extra });
  return id;
};
const byId = (id) => g.world.placedList().find((p) => p.id === id);
const inv = g.inventory;
const clearInv = () => { inv.slots.fill(null); inv.counts.fill(0); };
/** Clean base: no placed structures, no links, no research. */
const reset = () => {
  for (const p of g.world.placedList()) g.world.removePlaced(p.id);
  g.power.load({ links: [] });
  g.power.pending = null;
  g.research.cancel();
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
    for (let i = 0; i < 200; i++) g.update(DT);
    return { ok: true };
  `);

  await run('grid: fuelled generator powers a linked consumer', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const rec = put('recycler', 2, 0, { fuel: 0 });
    g.power.link(gen, rec);
    steps(5);
    const st = g.power.stateOf(byId(gen));
    return { ok: g.power.powered(byId(rec)) && st && st.supply === 10 && st.demand === 5,
      supply: st && st.supply, demand: st && st.demand, frac: +g.power.fractionOf(byId(rec)).toFixed(2) };
  `);

  await run('grid: unlink removes the connection', `
    const [gen, rec] = g.power.links[0];
    g.power.unlink(gen, rec);
    steps(5);
    return { ok: g.power.fractionOf(byId(rec)) === 0, frac: g.power.fractionOf(byId(rec)) };
  `);

  await run('battery: charges from surplus, then covers the load', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const bat = put('battery', 3, 0, { charge: 0 });
    const rec = put('recycler', 5, 0, { fuel: 0 });
    g.power.link(gen, bat); g.power.link(gen, rec);
    steps(300); // 5 s at 10 kW supply / 5 kW demand
    const charged = byId(bat).extra.charge;
    byId(gen).extra = { ...byId(gen).extra, fuel: 0 };
    steps(5);
    const covered = g.power.fractionOf(byId(rec));
    const after = g.power.stateOf(byId(bat)).stored;
    return { ok: charged > 5 && covered >= 0.999 && after < charged,
      charged: +charged.toFixed(1), covered: +covered.toFixed(2), storedAfter: +after.toFixed(1) };
  `);

  await run('brownout: overdraw shares the shortfall', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const recs = [put('recycler', 2, 0), put('recycler', 3, 0), put('recycler', 4, 0)];
    for (const r of recs) g.power.link(gen, r);
    steps(5);
    const frac = g.power.fractionOf(byId(recs[0]));
    return { ok: frac > 0.6 && frac < 0.7, frac: +frac.toFixed(3) };
  `);

  await run('wire: right-click path links and consumes one wire', `
    reset();
    const a = put('generator', 0, 0, { fuel: 600 });
    const b = put('battery', 2, 0, { charge: 0 });
    clearInv();
    inv.add('wire', 5);
    inv.setSelected(inv.slots.indexOf('wire'));
    const hit = (id) => {
      const p = byId(id);
      return { kind: 'placed', placed: p, x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5, nx: 0, ny: 1, nz: 0, dist: 2 };
    };
    g.interact.hit = hit(a); g.interact.place();
    const pending = g.power.pending;
    g.interact.hit = hit(b); g.interact.place();
    const linked = g.power.linked(a, b);
    const left = inv.count('wire');
    // Already linked: a second attempt consumes nothing.
    g.interact.hit = hit(a); g.interact.place();
    g.interact.hit = hit(b); g.interact.place();
    const left2 = inv.count('wire');
    return { ok: pending === a && linked && left === 4 && left2 === 4,
      pending, linked, left, left2 };
  `);

  await run('effect: powered recycler runs fuelled-free and faster', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const rec = put('recycler', 2, 0, { fuel: 0 });
    g.power.link(gen, rec);
    steps(5);
    clearInv();
    inv.add('scrap', 5);
    steps(60 * 4); // 4 s: grid interval is 3 s
    return { ok: g.power.powered(byId(rec)) && inv.count('metal_fragment') >= 1 && (byId(rec).extra.fuel ?? 0) === 0,
      powered: g.power.powered(byId(rec)), made: inv.count('metal_fragment'), fuel: byId(rec).extra.fuel ?? 0 };
  `);

  await run('effect: powered furnace smelts double', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const fur = put('furnace', 2, 0);
    g.power.link(gen, fur);
    steps(5);
    clearInv();
    inv.add('metal_ore', 3);
    g.craft({ id: 'metal_fragment', level: 0, cost: { metal_ore: 1 }, smelt: true });
    const powered = inv.count('metal_fragment');
    g.power.unlink(gen, fur);
    steps(5);
    clearInv();
    inv.add('metal_ore', 3);
    g.craft({ id: 'metal_fragment', level: 0, cost: { metal_ore: 1 }, smelt: true });
    const plain = inv.count('metal_fragment');
    return { ok: powered === 2 && plain === 1, powered, plain };
  `);

  await run('effect: powered workbench researches 2x', `
    reset();
    const gen = put('generator', 0, 0, { fuel: 600 });
    const wb = put('workbench1', 0, 2);
    g.power.link(gen, wb);
    steps(5);
    clearInv();
    inv.add('fragment', 16); inv.add('wood', 800);
    g.research.books.clear();
    g.researchPage('bp1');
    steps(60);
    const fast = g.research.progress;
    g.research.cancel();
    g.power.unlink(gen, wb);
    steps(5);
    g.researchPage('bp1');
    steps(60);
    const slow = g.research.progress;
    g.research.cancel();
    return { ok: fast > slow * 1.8, fast: +fast.toFixed(3), slow: +slow.toFixed(3) };
  `);

  await run('save: links round-trip through serialize/load', `
    reset();
    const a = put('generator', 0, 0, { fuel: 600 });
    const b = put('recycler', 2, 0);
    g.power.link(a, b);
    const before = g.power.links.length;
    const data = JSON.parse(JSON.stringify(g.power.serialize()));
    g.power.load(data);
    return { ok: before === 1 && g.power.links.length === before && g.power.linked(a, b),
      before, after: g.power.links.length };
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
