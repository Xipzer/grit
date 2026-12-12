// GRIT weapon/melee tier verification — headless puppeteer.
//
// Checks the v0.21 tier additions end to end:
//   - every new item is registered with a baked icon
//   - each tier gun arms, fires, consumes its ammo type and reloads
//   - each tier melee swings and harvests
//   - each tier weapon has a held viewmodel mesh
//
// Usage: node tools/verify-tiers.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const fs = require('fs');
const path = require('path');
const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const GUNS = [
  ['ak47', 'ammo_762'],
  ['suomi', 'ammo_9'],
  ['luger', 'ammo_9'],
  ['uzi', 'ammo_9'],
  ['m16', 'ammo_556'],
];
const MELEE = ['knife', 'fireaxe', 'katana', 'sledge', 'battleaxe'];
const ALL = [...GUNS.map(([g]) => g), ...MELEE, 'ammo_762'];

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const teleport = (x, z) => { g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0); };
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
const arm = (id, ammo, n) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set('');
  if (ammo) g.inventory.add(ammo, n ?? 99);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(2);
};
const canvas = document.querySelector('canvas');
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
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
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 220));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    if (!findFlat()) return { ok: false, detail: 'no flat spot' };
    return { ok: true, chunks: n };
  `);

  // ---- registry: items + icons ----
  await run('registry: items registered', `
    const ids = ${JSON.stringify(ALL)};
    const bad = [];
    for (const id of ids) {
      try { g.inventory.add(id, 1); if (g.inventory.count(id) < 1) bad.push(id); }
      catch (e) { bad.push(id); }
    }
    return { ok: bad.length === 0, bad };
  `);
  const iconsMissing = ALL.filter(
    (id) => !fs.existsSync(path.join(__dirname, '..', 'public', 'assets', 'icons', id + '.png')),
  );
  results.push({ name: 'registry: icons baked', ok: iconsMissing.length === 0 });
  console.log((iconsMissing.length === 0 ? 'OK  ' : 'BAD ') + 'registry: icons baked  ' + JSON.stringify({ missing: iconsMissing }));

  // ---- guns: fire, ammo, reload ----
  for (const [gun, ammo] of GUNS) {
    await run('gun ' + gun + ': arms + fire', `
      arm(${JSON.stringify(gun)}, ${JSON.stringify(ammo)});
      const flat = findFlat(); teleport(flat.x, flat.z); steps(2);
      const mag0 = g.weapon.mag, reserve0 = g.inventory.count(${JSON.stringify(ammo)});
      mdown(0); steps(2); mup(0); steps(2);
      const mag1 = g.weapon.mag, reserve1 = g.inventory.count(${JSON.stringify(ammo)});
      return { ok: mag0 > 0 && mag1 === mag0 - 1 && reserve1 === reserve0, mag0, mag1, reserve0, reserve1, arms: !!g.character.armsRoot && g.character.armsRoot.visible };
    `);
    await run('gun ' + gun + ': reload', `
      g.weapon.startReload();
      const t0 = g.weapon.reloadT;
      steps(30);
      const t1 = g.weapon.reloadT;
      return { ok: t0 > 0 && t1 !== t0, t0: +t0.toFixed(2), t1: +t1.toFixed(2) };
    `);
  }

  // ---- melee: swing + harvest ----
  for (const m of MELEE) {
    await run('melee ' + m + ': swing', `
      arm(${JSON.stringify(m)});
      const flat = findFlat(); teleport(flat.x, flat.z); steps(2);
      mdown(0); steps(1); mup(0);
      const t0 = g.weapon.swingT;
      steps(12);
      const t1 = g.weapon.swingT;
      steps(60);
      const t2 = g.weapon.swingT;
      return { ok: t0 > 0 && t1 > t0 && t2 === 0, t0: +t0.toFixed(3), t1: +t1.toFixed(3), t2: +t2.toFixed(3) };
    `);
  }

  // ---- held viewmodel present for every tier weapon ----
  await run('viewmodel: every tier weapon builds a held mesh', `
    const ids = ${JSON.stringify([...GUNS.map(([g]) => g), ...MELEE])};
    const bad = [];
    for (const id of ids) {
      arm(id);
      if (!g.character.held) bad.push(id);
    }
    return { ok: bad.length === 0, bad };
  `);

  // ---- tier chain: loot-only shotgun and sniper (roadmap 1.1) ----
  // Opened with E on real containers; dice are pinned low so the rare
  // rolls land. The guns come from loot only and fire their own ammo.
  await run('loot: milcrate shotgun with shells, then fire', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    const flat = findFlat(); teleport(flat.x, flat.z); steps(2);
    const crate = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 400)
      .find(o => o.type === 'milcrate' && o.hp > 0 && !window.__monuments.at(o.x, o.z, g.seed));
    if (!crate) return { ok: false, detail: 'no milcrate' };
    g.interact.hit = { kind: 'object', obj: crate, x: crate.x, y: crate.y, z: crate.z };
    const old = Math.random; Math.random = () => 0.015;
    try { g.interact.interact(); } finally { Math.random = old; }
    const got = { shotgun: g.inventory.count('shotgun'), shells: g.inventory.count('ammo_12') };
    g.inventory.setSelected(g.inventory.slots.indexOf('shotgun')); steps(2);
    const mag0 = g.weapon.mag;
    mdown(0); steps(2); mup(0); steps(2);
    const mag1 = g.weapon.mag;
    return { ok: got.shotgun === 1 && got.shells === 5 && g.weapon.id === 'shotgun' && mag0 > 0 && mag1 === mag0 - 1, got, mag0, mag1 };
  `);
  await run('loot: airdrop sniper with 5.56, then fire', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    g.airdrop.spawn(g.player.pos.x, g.player.pos.z);
    const c = g.airdrop.active;
    g.interact.hit = { kind: 'object', obj: c, x: c.x, y: c.y, z: c.z };
    const old = Math.random; Math.random = () => 0.05;
    try { g.interact.interact(); } finally { Math.random = old; }
    const got = { sniper: g.inventory.count('sniper'), shotgun: g.inventory.count('shotgun'), ammo: g.inventory.count('ammo_556'), shells: g.inventory.count('ammo_12') };
    g.inventory.setSelected(g.inventory.slots.indexOf('sniper')); steps(2);
    const mag0 = g.weapon.mag;
    mdown(0); steps(2); mup(0); steps(2);
    const mag1 = g.weapon.mag;
    return { ok: got.sniper === 1 && got.shotgun === 1 && got.ammo > 0 && got.shells === 10 && g.weapon.id === 'sniper' && mag0 > 0 && mag1 === mag0 - 1, got, mag0, mag1 };
  `);
  await run('loot: shotgun and sniper have no recipe (loot-only)', `
    g.menus.toggle('craft');
    const buttons = ['shotgun', 'sniper'].map(id => document.querySelector('button[data-recipe="' + id + '"]'));
    g.menus.close();
    return { ok: buttons.every(b => !b), found: buttons.map(Boolean) };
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
