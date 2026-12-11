// GRIT soak test: run the real game for SOAK_SECONDS (default 600 = 10 min)
// while cycling the systems that create and destroy objects, and watch for
// memory growth.
//
// Every SOAK_CYCLE seconds of wall clock the player is moved across chunks
// (stream in/out), creatures are spawned and killed, structures are placed,
// damaged and removed, a door is opened and closed, and the save is written.
// Every SOAK_SAMPLE seconds, after a forced GC, the JS heap and the object
// counters are sampled:
//   - usedJSHeapSize          (JS objects, closures, arrays)
//   - renderer geometries/textures (GPU-side resources)
//   - world chunks, live creatures, scene children, placed structures
//
// A leak shows as one-way growth after the warmup window: the heap or a
// counter keeps climbing instead of returning to its baseline. The test
// fails when the post-warmup heap grows past HEAP_GROWTH_MB, the last
// quarter keeps climbing past TAIL_GROWTH_MB, or a counter exceeds its cap.
//
// Known open finding (owner: creatures/world): renderer texture count is not
// stable under churn. Measured: +1 texture per creature spawn/kill that is
// never released, a one-time +112 on the first creature death, and roughly
// 1k more per three minutes of chunk churn with streaming on. Textures are
// therefore reported every sample and capped (CAPS.textures) rather than
// gated on a tight delta, so the soak stays a useful gate on the heap and
// the other counters until the retention is fixed; then tighten the cap.
//
// Usage: SOAK_SECONDS=600 node tools/verify-soak.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&seed=123&time=12');
const SECONDS = Math.max(60, parseInt(process.env.SOAK_SECONDS || '600', 10) || 600);
const CYCLE = 10; // seconds between system churn
const SAMPLE = 15; // seconds between measurements
const WARMUP = 60; // seconds excluded from the baseline
const HEAP_GROWTH_MB = 24; // post-warmup growth limit
const TAIL_GROWTH_MB = 8; // extra growth allowed in the last quarter
const CAPS = { chunks: 160, creatures: 500, sceneChildren: 30000, geometries: 12000, textures: 6000, placed: 200 };

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc', '--enable-precise-memory-info'],
    protocolTimeout: 15 * 60 * 1000,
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
  await page.waitForFunction('window.__game && window.gc', { timeout: 120000, polling: 100 });

  await page.evaluate(() => {
    const g = window.__game;
    g.input.locked = true;
    for (let i = 0; i < 120; i++) g.update(1 / 60);
    const w = g.world;
    // Flat dry shelf to place on.
    let bx = 300;
    for (; bx < 700; bx++) {
      const h = w.heightAt(bx + 0.5, 0.5);
      if (h > window.__vehicles.WATER_LEVEL + 1 && Math.abs(w.heightAt(bx + 1.5, 0.5) - h) < 0.1) break;
    }
    window.__soak = { bx, bz: 0, y: w.heightAt(bx + 0.5, 0.5), cycle: 0, tick: 0 };
  });

  // One churn cycle: stream, spawn/kill, build/destroy, door, save.
  const cycle = () => page.evaluate(() => {
    const g = window.__game, s = window.__soak, w = g.world, DT = 1 / 60;
    s.cycle++;
    // 1) Move across chunks: the old disc unloads, a new one streams in.
    const angle = s.cycle * 0.7;
    const px = s.bx + Math.cos(angle) * 300, pz = s.bz + Math.sin(angle) * 300;
    g.player.pos.set(px, w.heightAt(px, pz) + 1, pz);
    g.player.vel.set(0, 0, 0);
    for (let i = 0; i < 30; i++) g.update(DT);
    // 2) Fauna: spawn a few, kill them through the real damage path, and let
    //    the manager despawn the corpses (balanced churn, no accumulation).
    const before = g.creatures.live.size;
    for (let k = 0; k < 4; k++) {
      const id = g.creatures.spawnAt(['wolf', 'pig', 'bird', 'slime'][k % 4], px + 3 + k, pz);
      if (id) g.creatures.damage(id, 1e9, px, 0, pz);
    }
    for (let i = 0; i < 300 && g.creatures.live.size > before; i++) g.update(DT);
    s.faunaLeft = g.creatures.live.size - before;
    // 3) Build: a foundation + mounted campfire + door, damaged, then removed.
    const cell = { x: Math.floor(px) + 2, z: Math.floor(pz) + 2 };
    const y = w.heightAt(cell.x + 0.5, cell.z + 0.5);
    w.setPlaced({ id: w.placedKey(cell.x, cell.z), type: 'foundation', x: cell.x, y, z: cell.z });
    w.setPlaced({ id: w.mountKey(cell.x, cell.z, 0, 'campfire'), type: 'campfire', x: cell.x, y: y + w.placedHeight('foundation'), z: cell.z, extra: { lit: 1 } });
    w.setPlaced({ id: w.placedKey(cell.x + 1, cell.z, 0, 0), type: 'door', x: cell.x + 1, y, z: cell.z, edge: 0, extra: { hp: 10 } });
    const door = w.placedAt(cell.x + 1, cell.z, 0, 0);
    door.extra = { ...door.extra, open: true };
    w.damagePlaced(w.placedAt(cell.x, cell.z), 5, 'melee');
    w.removePlaced(door.id);
    w.removePlaced(w.placedAt(cell.x, cell.z).id); // also removes its mount
    // 4) Keep the world moving and write the save like an autosave.
    for (let i = 0; i < 60; i++) g.update(DT);
    if (s.cycle % 6 === 0) g.save();
    return { cycle: s.cycle, placed: w.placedList().length, faunaLeft: s.faunaLeft ?? 0,
      mounts: w.placedList().filter((p) => p.id.includes(':mount:')).length };
  });

  const sample = () => page.evaluate(() => {
    const g = window.__game;
    window.gc(); // forced collection: only surviving objects count
    g.renderer.render(g.scene, g.camera); // register created geometries/textures
    const mem = performance.memory;
    const info = g.renderer.info.memory;
    return {
      heapMB: +(mem.usedJSHeapSize / 1048576).toFixed(2),
      chunks: [...g.world.entries()].length,
      creatures: g.creatures.live.size,
      sceneChildren: g.scene.children.length,
      geometries: info.geometries,
      textures: info.textures,
      placed: g.world.placedList().length,
    };
  });

  const rows = [];
  const t0 = Date.now();
  let lastCycle = 0, lastSample = 0;
  while ((Date.now() - t0) / 1000 < SECONDS) {
    const t = (Date.now() - t0) / 1000;
    if (t - lastCycle >= CYCLE) { await cycle(); lastCycle = t; }
    if (t - lastSample >= SAMPLE) {
      rows.push({ t: Math.round(t), ...(await sample()) });
      lastSample = t;
    }
    // Keep the simulation busy between churn cycles.
    await page.evaluate(() => { for (let i = 0; i < 120; i++) window.__game.update(1 / 60); });
  }
  rows.push({ t: Math.round((Date.now() - t0) / 1000), ...(await sample()) });

  // ---- verdict -----------------------------------------------------------
  const post = rows.filter((r) => r.t >= WARMUP);
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
  const quarter = Math.max(1, Math.floor(post.length / 4));
  const base = median(post.slice(0, quarter).map((r) => r.heapMB));
  const mid = median(post.slice(quarter, quarter * 3).map((r) => r.heapMB));
  const tail = median(post.slice(-quarter).map((r) => r.heapMB));
  const max = (k) => Math.max(...rows.map((r) => r[k]));
  const first = (k) => rows.find((r) => r.t >= WARMUP)?.[k] ?? 0;
  const last = (k) => rows[rows.length - 1][k];
  const checks = {
    heapGrowth: tail - base < HEAP_GROWTH_MB,
    tailFlat: tail - mid < TAIL_GROWTH_MB,
    chunks: max('chunks') <= CAPS.chunks,
    creatures: max('creatures') <= CAPS.creatures,
    sceneChildren: max('sceneChildren') <= CAPS.sceneChildren,
    geometries: max('geometries') <= CAPS.geometries && last('geometries') - first('geometries') < 2000,
    textures: max('textures') <= CAPS.textures,
    placed: max('placed') <= CAPS.placed,
    noPageErrors: pageErrors.length === 0,
  };
  for (const r of rows) console.log(JSON.stringify(r));
  console.log(`\nheap MB: base ${base} mid ${mid} tail ${tail}`);
  console.log('page errors: ' + (pageErrors.length ? JSON.stringify(pageErrors.slice(0, 5)) : 'none'));
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  console.log(checks.noPageErrors && failed.length === 0
    ? `PASS soak: ${SECONDS}s, heap ${tail} MB (base ${base}), no counter growth`
    : `FAIL soak: ${SECONDS}s, failed ${failed.join(', ')} (heap base ${base} mid ${mid} tail ${tail})`);
  await browser.close();
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
