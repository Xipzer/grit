// GRIT by-product uses verification (confluence audit R7).
//
// Wool, eggs, slime gel and sulfur were dropped or produced with no use.
// This battery replays each new chain the way a player meets it:
//   - Q panel: 2 wool hand-craft into 3 cloth
//   - Q panel at Workbench 1: 2 sulfur + 3 wood make 2 gunpowder, and
//     5 gunpowder + 5 metal fragments make 10 pistol rounds
//   - Q panel at Workbench 2: 6 gunpowder + 4 fragments make 5 shells
//   - gel salve: hand-crafted, E stops light bleeding and heals 15; a heavy
//     wound refuses it
//   - campfire panel: 2 eggs fry into a meal that restores 30 hunger, 6 HP
// and the dedicated server's craft and consume rules agree (counts per
// craft, salve on light and heavy wounds).
//
// Usage: node tools/verify-byproducts.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

require('../server/resolve-ts.cjs');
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
const lastToast = () => { const t = [...document.querySelectorAll('#toasts .toast')].map((e) => e.textContent); return t.length ? t[t.length - 1] : ''; };
const craftRow = (id) => {
  g.menus.close(); g.menus.toggle('craft');
  const b = document.querySelector('button[data-recipe="' + id + '"]');
  const row = b && b.closest('.recipe');
  const label = row ? row.querySelector('.r-name').textContent : '';
  const enabled = !!b && !b.disabled;
  if (enabled) b.click();
  g.menus.close();
  return { enabled, label };
};
/** Place a station beside the player (the craft gate reads placed structures). */
const station = (type) => {
  const x = Math.floor(g.player.pos.x) + 2, z = Math.floor(g.player.pos.z);
  g.world.setPlaced({ id: g.world.placedKey(x, z), type, x, z, y: g.world.heightAt(x + 0.5, z + 0.5),
    extra: type === 'campfire' ? { lit: 1 } : undefined });
  steps(1);
  return { x, z };
};
const unlockTier = (tier) => {
  const bp = window.__blueprints.find((b) => b.id === 'bp' + tier);
  g.research.grantBook(bp, g.inventory);
};
`;

async function serverChecks() {
  const { craft } = await import('../src/net/sim/craft.ts');
  const { consume } = await import('../src/net/sim/consume.ts');
  const { freshStats } = await import('../src/game/Survival.ts');
  const player = (inventory) => ({
    id: 1, dead: false, ms: { x: 0, y: 14, z: 0 }, inventory, inventoryRevision: 0,
    health: 50, stats: { ...freshStats(), health: 50 },
  });
  const world = (types) => ({ allPlaced: () => types.map((type) => ({ type, x: 1, z: 0 })) });
  const out = {};
  const wool = player({ wool: 4 });
  const r1 = craft(wool, world([]), 'cloth', 2);
  out.cloth = r1.produced.cloth === 6 && !wool.inventory.wool;
  const gun = player({ sulfur: 2, wood: 3, gunpowder: 5, metal_fragment: 5 });
  const r2 = craft(gun, world(['workbench1']), 'gunpowder', 1);
  const r3 = craft(gun, world(['workbench1']), 'ammo_9', 1);
  out.gunpowder = r2.produced.gunpowder === 2 && r3.produced.ammo_9 === 10 && gun.inventory.gunpowder === 2;
  const light = player({ gel_salve: 2 });
  light.stats.bleeding = 1;
  const c1 = consume(light, 'gel_salve');
  const heavy = player({ gel_salve: 1 });
  heavy.stats.bleeding = 2;
  const c2 = consume(heavy, 'gel_salve');
  out.salve = c1.reason === null && light.health === 65 && light.stats.bleeding === 0
    && /Heavy/.test(c2.reason ?? '') && heavy.inventory.gel_salve === 1;
  return { ok: out.cloth && out.gunpowder && out.salve, ...out, r1, c2: c2.reason };
}

(async () => {
  const results = [];
  const log = (name, detail) => {
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 280));
  };

  try {
    log('server: craft counts and salve rules match the browser', await serverChecks());
  } catch (e) {
    log('server: craft counts and salve rules match the browser', { ok: false, error: String(e).slice(0, 300) });
  }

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

  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    log(name, detail);
  };

  await run('setup: lock and clear the creatures', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(30);
    return { ok: true };
  `);

  await run('wool: 2 wool hand-craft into 3 cloth', `
    clearBag();
    g.inventory.add('wool', 2);
    const r = craftRow('cloth');
    return { ok: r.enabled && /×3/.test(r.label) && g.inventory.count('cloth') === 3 && g.inventory.count('wool') === 0,
      label: r.label, cloth: g.inventory.count('cloth'), wool: g.inventory.count('wool') };
  `);

  await run('sulfur: gunpowder then pistol rounds at Workbench 1', `
    clearBag();
    const gated = craftRow('gunpowder').enabled;
    unlockTier(1);
    station('workbench1');
    g.inventory.add('sulfur', 6); g.inventory.add('wood', 9); g.inventory.add('metal_fragment', 5);
    for (let i = 0; i < 3; i++) craftRow('gunpowder');
    const gp = g.inventory.count('gunpowder');
    const ammo = craftRow('ammo_9');
    return { ok: !gated && gp === 6 && ammo.enabled && g.inventory.count('ammo_9') === 10 && g.inventory.count('gunpowder') === 1
      && g.inventory.count('sulfur') === 0,
      gatedWithoutBench: gated, gunpowder: gp, ammo9: g.inventory.count('ammo_9'), left: g.inventory.count('gunpowder') };
  `);

  await run('shells: 6 gunpowder + 4 fragments make 5 at Workbench 2', `
    clearBag();
    unlockTier(2);
    station('workbench2');
    g.inventory.add('gunpowder', 6); g.inventory.add('metal_fragment', 4);
    const r = craftRow('ammo_12');
    return { ok: r.enabled && g.inventory.count('ammo_12') === 5 && g.inventory.count('gunpowder') === 0,
      shells: g.inventory.count('ammo_12'), label: r.label };
  `);

  await run('slime gel: salve stops light bleeding and heals, heavy refuses', `
    clearBag();
    g.inventory.add('slime_gel', 6); g.inventory.add('cloth', 4);
    craftRow('gel_salve'); craftRow('gel_salve');
    const made = g.inventory.count('gel_salve');
    const st = g.survival.stats;
    st.health = 50; st.bleeding = 1;
    g.inventory.setSelected(g.inventory.slots.indexOf('gel_salve')); steps(1);
    aimAt(g.player.pos.x, g.player.pos.y + 40, g.player.pos.z); steps(1);
    pressE(); steps(1);
    const light = { health: Math.round(st.health), bleeding: st.bleeding };
    st.bleeding = 2;
    pressE(); steps(1);
    const heavy = { bleeding: st.bleeding, left: g.inventory.count('gel_salve'), toast: lastToast() };
    st.bleeding = 0;
    return { ok: made === 2 && light.health === 65 && light.bleeding === 0 && heavy.bleeding === 2 && heavy.left === 1
      && /Heavy/.test(heavy.toast), made, light, heavy };
  `);

  await run('eggs: fry two at the campfire panel, eat for 30 hunger and 6 HP', `
    clearBag();
    station('campfire');
    g.inventory.add('egg', 2);
    g.menus.close(); g.menus.toggle('cook');
    const b = document.querySelector('button[data-cook="fried_eggs"]');
    const enabled = !!b && !b.disabled;
    if (enabled) b.click();
    g.menus.close();
    const fried = g.inventory.count('fried_eggs');
    const st = g.survival.stats;
    st.hunger = 20; st.health = 50;
    select('fried_eggs');
    aimAt(g.player.pos.x, g.player.pos.y + 40, g.player.pos.z); steps(1);
    pressE(); steps(1);
    const near = (v, w) => Math.abs(v - w) < 0.1;
    return { ok: enabled && fried === 1 && near(st.hunger, 50) && near(st.health, 56),
      enabled, fried, hunger: +st.hunger.toFixed(2), health: +st.health.toFixed(2) };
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
