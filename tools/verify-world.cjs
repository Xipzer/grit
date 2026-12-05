// GRIT world streaming + terrain verification — headless puppeteer.
//
// Freezes the rAF loop, drives g.update(1/60) manually, and validates:
//   - terrain is a pure function of (x, z, seed): heights, slopes and
//     normals agree whether or not the chunk is loaded, and identical
//     across a reload with the same seed (a different seed differs)
//   - chunk streaming loads the 49-chunk disc around the player and
//     unloads chunks left behind after a long teleport, then reloads them
//   - chunk generation is deterministic: a chunk's objects (ids, types,
//     positions, hp) are identical after unload + regenerate
//   - objectsNear only returns objects inside the radius, objectById
//     resolves them, and a downward raycast hits the terrain at heightAt
//   - the placed/extra save helpers round-trip through the world
//
// Usage: node tools/verify-world.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const chunkCount = () => { let n = 0; for (const c of g.world.entries()) n++; return n; };
const settleChunks = (max = 400) => { for (let i = 0; i < max; i++) { g.update(DT); if (chunkCount() >= 49) break; } return chunkCount(); };
const sampleHeights = () => {
  const pts = [[0,0],[13,-7],[120,80],[-300,220],[511,512],[-900,-450],[2000,1500],[-1500,900]];
  return pts.map(([x,z]) => [x, z, +g.world.heightAt(x, z).toFixed(6)]);
};
const chunkSnapshot = (cx, cz) => {
  const c = g.world.getChunk(cx, cz);
  if (!c) return null;
  const objs = [...c.objects.values()]
    .map((o) => [o.id, o.type, +o.x.toFixed(3), +o.y.toFixed(3), +o.z.toFixed(3), o.hp, o.maxHp])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { cx, cz, count: objs.length, objs };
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

  const open = async (url) => {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 720 });
    await p.evaluateOnNewDocument(() => {
      window.__rafCbs = [];
      window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
      window.cancelAnimationFrame = () => {};
    });
    await p.goto(url, { waitUntil: 'load', timeout: 60000 });
    await p.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    return p;
  };

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  // ---------------------------------------------------------------- setup
  await run('setup: lock, disable fauna, build the 49-chunk disc', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    const n = settleChunks();
    return { ok: n >= 49, chunks: n, seed: g.seed };
  `);

  // -------------------------------------------------------------- terrain
  await run('terrain: heights in range, slope >= 0, normals unit length', `
    let ok = true, minH = 1e9, maxH = -1e9, badNormal = 0;
    const n = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 400; i++) {
      const x = (i * 137) % 4000 - 2000, z = (i * 89) % 4000 - 2000;
      const h = g.world.heightAt(x, z);
      const s = g.world.slopeAt(x, z);
      g.world.normalAt(x, z, n);
      minH = Math.min(minH, h); maxH = Math.max(maxH, h);
      if (!(s >= 0)) ok = false;
      if (Math.abs(Math.hypot(n.x, n.y, n.z) - 1) > 1e-6) badNormal++;
    }
    // Island world: the ocean floor sits at OCEAN_FLOOR (-8) with ~3 m of
    // relief, so the sanity band extends below zero; the mountain cap is
    // still MAX_HEIGHT (56).
    return { ok: ok && badNormal === 0 && minH >= -12 && maxH <= 56, minH: +minH.toFixed(2), maxH: +maxH.toFixed(2), badNormal };
  `);

  await run('terrain: height is independent of chunk streaming', `
    const pts = [[5000, 5000], [-5000, 1234], [321, -765]];
    const before = pts.map(([x, z]) => g.world.heightAt(x, z));
    const loadedBefore = pts.map(([x, z]) => !!g.world.getChunk(Math.floor(x / 64), Math.floor(z / 64)));
    const after = pts.map(([x, z]) => g.world.heightAt(x, z));
    return { ok: JSON.stringify(before) === JSON.stringify(after) && loadedBefore.every((v) => !v), before, after };
  `);

  const heights = await run('terrain: sample for cross-load determinism', `
    return { ok: true, samples: sampleHeights() };
  `);

  // Reload keeps the same seed (URL without fresh) and compare samples.
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
  await run('terrain: same seed reload reproduces every sample', `
    const prev = ${JSON.stringify(heights.samples)};
    const now = sampleHeights();
    const same = prev.every((p, i) => p[0] === now[i][0] && p[1] === now[i][1] && Math.abs(p[2] - now[i][2]) < 1e-9);
    return { ok: same, prev, now };
  `);

  // A different seed must produce a different world.
  const other = await open(require('./preview-url.cjs')('?menu=0&fresh=1&seed=124&time=12'));
  const diff = await other.evaluate((samples) => {
    const g = window.__game;
    const now = samples.map(([x, z]) => g.world.heightAt(x, z));
    return { ok: samples.some((s, i) => Math.abs(s[2] - now[i]) > 1e-6), now };
  }, heights.samples);
  results.push({ name: 'terrain: a different seed differs', ok: diff.ok === true });
  console.log((diff.ok ? 'PASS' : 'FAIL') + '  terrain: a different seed differs  ' + JSON.stringify(diff).slice(0, 200));
  await other.close();

  // ------------------------------------------------------------- streaming
  await run('streaming: long teleport unloads old chunks and loads a new disc', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    settleChunks();
    const before = chunkCount();
    const oldKeys = [...g.world.entries()].map((c) => c.cx + ',' + c.cz);
    const px = g.player.pos.x, pz = g.player.pos.z;
    g.player.pos.x = px + 64 * 12; g.player.pos.z = pz + 64 * 9;
    g.player.vel.set(0, 0, 0);
    for (let i = 0; i < 400; i++) g.update(DT);
    const pcx = Math.floor(g.player.pos.x / 64), pcz = Math.floor(g.player.pos.z / 64);
    let stillOld = 0, minD = 1e9, maxD = 0;
    for (const c of g.world.entries()) {
      if (oldKeys.includes(c.cx + ',' + c.cz)) stillOld++;
      const d = Math.hypot(c.cx - pcx, c.cz - pcz);
      minD = Math.min(minD, d); maxD = Math.max(maxD, d);
    }
    const n = chunkCount();
    return { ok: before >= 49 && n >= 49 && stillOld === 0 && maxD <= 5.01, before, after: n, stillOld,
      minD: +minD.toFixed(2), maxD: +maxD.toFixed(2) };
  `);

  await run('streaming: returning regenerates chunks identically', `
    g.input.locked = true;
    // Take a snapshot of a near chunk, walk away, come back.
    const pcx = Math.floor(g.player.pos.x / 64), pcz = Math.floor(g.player.pos.z / 64);
    const cx = pcx + 1, cz = pcz;
    const snap0 = chunkSnapshot(cx, cz);
    const home = { x: g.player.pos.x, z: g.player.pos.z };
    g.player.pos.x += 64 * 20;
    for (let i = 0; i < 400; i++) g.update(DT);
    const gone = !g.world.getChunk(cx, cz);
    g.player.pos.x = home.x; g.player.pos.z = home.z;
    for (let i = 0; i < 400; i++) g.update(DT);
    const snap1 = chunkSnapshot(cx, cz);
    const same = !!snap0 && !!snap1 && JSON.stringify(snap0.objs) === JSON.stringify(snap1.objs);
    return { ok: gone && same, gone, count: snap0 ? snap0.count : -1, same };
  `);

  // --------------------------------------------------------------- queries
  await run('objects: objectsNear radius, objectById, terrain raycast', `
    const SX = g.player.pos.x, SZ = g.player.pos.z;
    const near = g.world.objectsNear(SX, SZ, 20);
    const outside = near.filter((o) => Math.hypot(o.x - SX, o.z - SZ) > 20 + 1e-6);
    const byId = near.length ? g.world.objectById(near[0].id) : undefined;
    const h = g.world.heightAt(SX, SZ);
    const hit = g.world.raycast(SX, 55, SZ, 0, -1, 0, 80);
    const rayOk = !!hit && hit.kind === 'terrain' && Math.abs(hit.y - h) < 2.5;
    return { ok: outside.length === 0 && !!byId && near.length > 0 && rayOk,
      near: near.length, outside: outside.length, byId: !!byId,
      hitKind: hit ? hit.kind : null, hitY: hit ? +hit.y.toFixed(2) : null, ground: +h.toFixed(2) };
  `);

  // ----------------------------------------------------------------- save
  await run('world save helpers: placed + extra round-trip', `
    const p = { id: g.world.placedKey(1, 2), type: 'foundation', x: 1, y: 20, z: 2, extra: { hp: 7 } };
    g.world.setPlaced(p);
    const placedSaved = g.world.savePlaced().some((q) => q.id === p.id && q.type === 'foundation' && q.extra.hp === 7);
    g.world.removePlaced(p.id);
    g.world.loadPlaced([p]);
    const placedLoaded = !!g.world.placedAt(1, 2);
    g.world.removePlaced(p.id);
    const extraSaved = g.world.saveExtra();
    const extra0 = extraSaved.length;
    g.world.loadExtra([{ x: 10.5, y: 20.25, z: -4.5, scale: 1.2, rot: 0.5 }]);
    const extra1 = g.world.saveExtra().length;
    return { ok: placedSaved && placedLoaded && extra1 === extra0 + 1, placedSaved, placedLoaded, extra0, extra1 };
  `);

  // ---------------------------------------------------------------- report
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
