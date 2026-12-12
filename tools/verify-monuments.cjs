// GRIT monuments + airdrops verification (roadmap 1.5) — headless puppeteer.
//
// Checks:
//   - deterministic site mask (55% of cells, all three types appear)
//   - flat terrain pad inside a monument's radius
//   - layout fully stamped into chunks (loot containers + structures),
//     no vegetation on the plaza
//   - bonus loot scales with the monument tier (higher = better)
//   - airdrop spawn / beacon / loot / cleanup / expiry / timer
//
// Usage: node tools/verify-monuments.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const M = window.__monuments;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const nearSite = () => M.sites(g.seed).slice().sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0] ?? null;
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
    for (let i = 0; i < 400; i++) g.update(DT);
    const site = nearSite();
    if (!site) return { ok: false, err: 'no monument near origin' };
    g.player.pos.set(site.x, g.world.heightAt(site.x, site.z) + 1, site.z);
    g.player.vel.set(0, 0, 0);
    steps(200);
    return { ok: true, type: site.type, x: Math.round(site.x), z: Math.round(site.z) };
  `);

  // ---- site list ----
  await run('sites: deterministic + all three types', `
    const a = M.sites(g.seed), b = M.sites(g.seed);
    const types = new Set(a.map((s) => s.type));
    const same = a.length === b.length && a.every((s, i) => s.x === b[i].x && s.z === b[i].z && s.type === b[i].type);
    return { ok: same && a.length >= 3 && types.size === 3, count: a.length, types: [...types] };
  `);

  // ---- flat pad ----
  await run('pad: flat inside the radius', `
    const site = nearSite();
    const hs = [];
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
      const x = site.x + i * 6, z = site.z + j * 6;
      if (Math.hypot(x - site.x, z - site.z) > site.radius) continue;
      hs.push(g.world.heightAt(x, z));
    }
    const spread = Math.max(...hs) - Math.min(...hs);
    return { ok: hs.length > 20 && spread < 0.02, samples: hs.length, spread: +spread.toFixed(4) };
  `);

  // ---- layout stamped into chunks ----
  await run('layout: loot + structures stamped, plaza clear', `
    const site = nearSite();
    const objs = g.world.objectsNear(site.x, site.z, site.radius);
    const loot = objs.filter((o) => ['barrel', 'crate', 'milcrate', 'ammo'].includes(o.type));
    const veg = objs.filter((o) => o.type.startsWith('tree') || o.type === 'stone' || o.type === 'boulder');
    const layout = M.layout(site, g.seed);
    const expectedLoot = layout.filter((p) => p.kind === 'loot').length;
    // Structure instances in the chunks around the site.
    const models = ['tent', 'fence', 'campfire-pit', 'workbench'];
    const geos = models.map((m) => g.world.propGeos.get(m));
    let structs = 0;
    const ccx = Math.floor(site.x / 64), ccz = Math.floor(site.z / 64);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const c = g.world.getChunk(ccx + dx, ccz + dz);
      if (!c) continue;
      for (const child of c.group.children) {
        if (child.isInstancedMesh && geos.includes(child.geometry)) structs += child.count;
      }
    }
    const expectedStruct = layout.filter((p) => p.kind === 'struct').length;
    return { ok: loot.length === expectedLoot && structs === expectedStruct && veg.length === 0,
      loot: loot.length, expectedLoot, structs, expectedStruct, veg: veg.length };
  `);

  // ---- bonus loot scales with the tier ----
  await run('loot: tier scaling (pure table)', `
    const t = [1, 2, 3].map((n) => M.lootTable(n));
    const max = (spec, id) => (spec.guaranteed.find((e) => e[0] === id) ?? [0, 0, 0])[2];
    const frag = t.map((s) => max(s, 'fragment'));
    const ammo = t.map((s) => max(s, 'ammo_9') + max(s, 'ammo_556'));
    const page = (s, id) => s.chances.some((e) => e[0] === id);
    const metal = t.map((s) => s.guaranteed.some((e) => e[0] === 'metal_fragment'));
    const scrap = t.map((s) => s.guaranteed.some((e) => e[0] === 'scrap'));
    return {
      ok: frag[0] < frag[1] && frag[1] < frag[2] && ammo[0] < ammo[1] && ammo[1] < ammo[2] &&
        !metal[0] && metal[1] && metal[2] && !scrap[0] && !scrap[1] && scrap[2] &&
        page(t[0], 'page_1') && page(t[1], 'page_2') && page(t[2], 'page_3'),
      frag, ammo, metal, scrap,
    };
  `);

  await run('loot: a monument container pays the bonus', `
    const site = nearSite();
    const tier = M.tier(site);
    const objs = g.world.objectsNear(site.x, site.z, site.radius)
      .filter((o) => ['barrel', 'crate', 'milcrate', 'ammo'].includes(o.type));
    const inv = g.inventory;
    inv.slots.fill(null); inv.counts.fill(0);
    g.interact.openContainer(objs[0]);
    const frag = inv.count('fragment');
    return { ok: frag >= 3 + tier * 2, tier, frag, min: 3 + tier * 2 };
  `);

  // ---- airdrops ----
  await run('airdrop: spawn, beacon, loot, cleanup, expiry, timer', `
    const events = [];
    g.airdrop.onSpawn = () => events.push('spawn');
    g.airdrop.onLooted = () => events.push('looted');
    g.airdrop.onExpire = () => events.push('expire');
    const px = g.player.pos.x, pz = g.player.pos.z;
    const spawned = g.airdrop.spawn(px, pz);
    const c = g.airdrop.active;
    const dist = c ? Math.hypot(c.x - px, c.z - pz) : -1;
    const beacon = !!g.airdrop.beacon;
    const inWorld = c ? g.world.objectsNear(c.x, c.z, 2).some((o) => o.id === c.id && o.type === 'airdrop') : false;
    const inv = g.inventory;
    inv.slots.fill(null); inv.counts.fill(0);
    g.interact.openContainer(c);
    const gained = inv.slots.filter(Boolean).length;
    g.update(DT);
    const cleared = g.airdrop.active === null && !g.airdrop.beacon && g.world.objectById(c.id) === undefined;
    g.airdrop.spawn(px, pz);
    const c2 = g.airdrop.active;
    g.airdrop.update(400, px, pz);
    const expired = g.airdrop.active === null && !g.airdrop.beacon && g.world.objectById(c2.id) === undefined;
    g.airdrop.update(360, px, pz);
    const auto = !!g.airdrop.active;
    return {
      ok: spawned && dist >= 60 && dist <= 100 && beacon && inWorld && gained > 0 && cleared && expired && auto &&
        events.join(',') === 'spawn,looted,spawn,expire,spawn',
      dist: +dist.toFixed(1), beacon, inWorld, gained, cleared, expired, auto, events,
    };
  `);

  await run('airdrop: E opens it from the real aim ray, a full bag keeps the rest', `
    const inv = g.inventory, a = g.interact;
    const aimAt = (c) => {
      const x = c.x - 1.6, z = c.z;
      g.player.pos.set(x, g.world.heightAt(x, z), z); g.player.vel.set(0, 0, 0);
      g.input.locked = true;
      for (let yaw = 0; yaw < Math.PI * 2; yaw += 0.05) for (let pitch = -1.2; pitch < 0.4; pitch += 0.05) {
        g.input.yaw = yaw; g.input.pitch = pitch; a.update(0);
        if (a.hit?.obj?.id === c.id) return true;
      }
      return false;
    };
    const pressE = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
    // Full bag: E takes nothing, the airdrop stays and keeps its loot.
    g.airdrop.spawn(g.player.pos.x, g.player.pos.z);
    const c = g.airdrop.active;
    inv.slots.fill(null); inv.counts.fill(0); inv.add('rock', inv.size);
    const aimed = aimAt(c);
    const hint = a.target?.hint;
    pressE();
    const kept = g.airdrop.active === c && c.hp > 0 && !!g.world.containerRemainders[c.id];
    // Room in the bag: the same press empties it and the drop clears.
    inv.slots.fill(null); inv.counts.fill(0);
    aimAt(c); pressE();
    const gained = inv.slots.filter(Boolean).length;
    g.update(DT);
    const cleared = g.airdrop.active === null && !g.airdrop.beacon && g.world.objectById(c.id) === undefined;
    return { ok: aimed && hint === 'Press E to open' && kept && gained > 0 && cleared, aimed, hint, kept, gained, cleared };
  `);

  await page.waitForFunction(() => ['wolf','skeleton'].every(id => window.__game.creatures.protos.has(id)), { timeout: 30000 });
  await run('rad-town: streamed rooms, guard encounter and medical cache', `
    const site = M.sites(g.seed).find(s => s.type === 'space_center');
    g.player.spawn(site.x, g.world.heightAt(site.x, site.z) + 0.1, site.z);
    steps(150);
    const panels = [...g.world.entries()].flatMap(c => c.casters).filter(m => m.userData.model === 'annex-panel');
    const total = panels.reduce((n, im) => n + im.count, 0);
    const caches = g.world.objectsNear(site.x, site.z, 34).filter(o => ['crate','barrel','milcrate','ammo'].includes(o.type) && Math.hypot(o.x-site.x,o.z-site.z)>20);
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    for (const o of caches) g.interact.openContainer(o);
    const guards = [...g.creatures.live.values()].filter(l => ['skeleton','wolf'].includes(l.c.species.id) && Math.hypot(l.c.group.position.x-site.x,l.c.group.position.z-site.z)<35);
    return {ok: total === 16 && caches.length === 6 && g.inventory.count('bandage') === 1 && guards.length >= 2,
      panels:total, caches:caches.length, guards:guards.length, bandages:g.inventory.count('bandage')};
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
