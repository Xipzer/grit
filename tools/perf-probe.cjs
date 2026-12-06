// GRIT performance probe — headless puppeteer.
//
// Measures what the renderer actually does each frame at a fixed seed and
// spawn point: draw calls, triangles, GPU resource counts, CPU cost of
// update() vs render(), chunk-build cost and JS heap. Every perf claim in
// docs/PERFORMANCE.md comes from this script, never an estimate.
//
// The GPU here is SwiftShader (software), so absolute render() ms is not a
// real GPU frame budget. Draws and triangles are submission counters; the
// CPU and streaming timings are specific to the browser and host.
//
// Usage: node tools/perf-probe.cjs [port] [outJson] [biome] [--counts-only]
// Requires: npm run build && npm run preview (default port 4174).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');

const PORT = process.argv[2] || '4174';
const OUT = process.argv[3] || '/tmp/opencode/grit-perf-probe.json';
// Optional 3rd arg: a biome to stand in the middle of (e.g. jungle, forest),
// so the dense-vegetation worst case is measured, not only spawn.
const BIOME = process.argv[4] || '';
process.env.GRIT_URL ||= `http://localhost:${PORT}`;
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
    protocolTimeout: 900000,
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  page.on('console', (m) => { if (m.type() === 'error') console.error('PAGE', m.text()); });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 90000, polling: 100 });

  const result = await page.evaluate((BIOME, countsOnly) => {
    const g = window.__game;
    const DT = 1 / 60;
    const now = () => performance.now();

    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    g.input.yaw = 0;
    g.input.pitch = -0.05;
    // Freeze fauna so creature spawns over simulated time don't skew counts.
    g.creatures.update = () => {};

    let biomeSpot = null;
    if (BIOME) {
      const T = window.__terrain;
      // Chunk with the highest share of the biome within 16 chunks of spawn.
      let best = null;
      for (let cx = -16; cx <= 16; cx++) for (let cz = -16; cz <= 16; cz++) {
        let hit = 0;
        for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
          const x = cx * 64 + i * 8 + 4, z = cz * 64 + j * 8 + 4;
          if (g.world.heightAt(x, z) > 13 && T.biomeAt(x, z, g.seed) === BIOME) hit++;
        }
        if (!best || hit > best.hit) best = { cx, cz, hit };
      }
      const x = best.cx * 64 + 32, z = best.cz * 64 + 32;
      g.player.pos.set(x, g.world.heightAt(x, z) + 1, z);
      g.player.vel.set(0, 0, 0);
      if (g.player.flying !== undefined) g.player.flying = true; // hold position
      biomeSpot = { biome: BIOME, cx: best.cx, cz: best.cz, share: best.hit / 64 };
    }

    // Warm up: let the chunk ring stream in fully.
    for (let i = 0; i < 900; i++) g.update(DT);
    // Compile every shader and settle caches before measuring anything.
    g.renderer.compile(g.scene, g.camera);
    for (let i = 0; i < (countsOnly ? 1 : 30); i++) g.render();

    // ---- scene inventory -------------------------------------------------
    let meshes = 0, instanced = 0, instances = 0, groups = 0, lights = 0;
    let shadowCasters = 0;
    const triOf = (o, n) => {
      const g = o.geometry;
      const t = ((g.index ? g.index.count : g.attributes.position.count) / 3) * n;
      return t;
    };
    const visible = (o) => {
      for (let p = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    const byKind = new Map();
    let meshTriangles = 0;
    g.scene.traverse((o) => {
      if (!visible(o)) return;
      if (o.isInstancedMesh) {
        instanced++; instances += o.count;
        if (o.castShadow) shadowCasters++;
        const key = o.userData.kind || 'other';
        const e = byKind.get(key) || { meshes: 0, instances: 0, triangles: 0 };
        e.meshes++; e.instances += o.count; e.triangles += triOf(o, o.count);
        byKind.set(key, e);
      } else if (o.isMesh) {
        meshes++; if (o.castShadow) shadowCasters++;
        meshTriangles += triOf(o, 1);
      } else if (o.isGroup) groups++;
      else if (o.isLight) lights++;
    });
    const kindBreakdown = [...byKind.entries()]
      .map(([k, v]) => ({ kind: k, meshes: v.meshes, instances: v.instances, triangles: Math.round(v.triangles) }))
      .sort((a, b) => b.triangles - a.triangles);
    kindBreakdown.push({ kind: 'terrain/other-mesh', meshes, instances: 1, triangles: Math.round(meshTriangles) });
    const chunkCount = [...g.world.entries()].length;

    // ---- renderer.info after one world render ----------------------------
    // Call the world pass directly: g.render() also draws the viewmodel and
    // scope passes, which reset info.render to their own (tiny) counts.
    g.renderer.render(g.scene, g.camera);
    const info = g.renderer.info;
    const gl = g.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const renderInfo = {
      calls: info.render.calls,
      triangles: info.render.triangles,
      lines: info.render.lines,
      points: info.render.points,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs ? info.programs.length : -1,
    };
    if (countsOnly) return { seed: g.seed, biomeSpot, chunkCount, renderer, renderInfo };

    // ---- CPU cost: update() and render() separately -----------------------
    const N = 120;
    let t0 = now();
    for (let i = 0; i < N; i++) g.update(DT);
    const updateMs = (now() - t0) / N;
    // Full-res software render is fill-bound and meaningless as an absolute
    // number; also measure at 320x180 to expose draw-submission cost.
    t0 = now();
    for (let i = 0; i < 30; i++) g.render();
    const renderMs = (now() - t0) / 30;
    g.renderer.setSize(320, 180, false);
    g.camera.aspect = 320 / 180; g.camera.updateProjectionMatrix();
    const lowRes = [];
    for (let i = 0; i < 120; i++) { const t = now(); g.renderer.render(g.scene, g.camera); lowRes.push(now() - t); }
    lowRes.sort((a, b) => a - b);
    const renderLowResMs = lowRes[60];
    // Shadow-pass cost: same low-res pass with the sun's shadow map off.
    g.sun.castShadow = false;
    for (let i = 0; i < 20; i++) g.renderer.render(g.scene, g.camera); // shader recompile warmup
    const lowResNoShadow = [];
    for (let i = 0; i < 120; i++) { const t = now(); g.renderer.render(g.scene, g.camera); lowResNoShadow.push(now() - t); }
    lowResNoShadow.sort((a, b) => a - b);
    const renderLowResNoShadowMs = lowResNoShadow[60];
    g.sun.castShadow = true;
    g.renderer.setSize(1280, 720, false);
    g.camera.aspect = 1280 / 720; g.camera.updateProjectionMatrix();

    // ---- turning: update() cost + draw calls while the camera spins -------
    // View-dependent work (frustum-driven batching) only shows up here.
    const turnMs = [], turnCalls = [];
    const yaw0 = g.input.yaw;
    for (let i = 0; i < 120; i++) {
      g.input.yaw = yaw0 + (i / 120) * Math.PI * 2;
      const t = now();
      g.update(DT);
      turnMs.push(now() - t);
      g.renderer.render(g.scene, g.camera);
      turnCalls.push(g.renderer.info.render.calls);
    }
    g.input.yaw = yaw0;
    for (let i = 0; i < 5; i++) g.update(DT);
    turnMs.sort((a, b) => a - b);
    const turning = {
      updateMedianMs: +turnMs[60].toFixed(3),
      updateMaxMs: +turnMs[119].toFixed(3),
      callsAvg: Math.round(turnCalls.reduce((a, b) => a + b, 0) / turnCalls.length),
      callsMax: Math.max(...turnCalls),
    };

    // ---- streaming stalls: controlled regeneration ------------------------
    // Teleport far away, drop the whole ring, then time every update() while
    // the ring rebuilds from scratch. Deterministic: same 49 chunks every run.
    const frameMs = [];
    const saved = { x: g.player.pos.x, y: g.player.pos.y, z: g.player.pos.z };
    g.player.pos.x = saved.x + 20000;
    g.player.pos.z = saved.z + 20000;
    for (const c of [...g.world.entries()]) g.world.removeChunk(c.cx, c.cz, g.scene);
    for (let i = 0; i < 60; i++) {
      const t = now();
      g.update(DT);
      frameMs.push(now() - t);
    }
    g.player.pos.set(saved.x, saved.y, saved.z);
    for (const c of [...g.world.entries()]) g.world.removeChunk(c.cx, c.cz, g.scene);
    for (let i = 0; i < 300; i++) g.update(DT); // settle back
    const sorted = [...frameMs].sort((a, b) => a - b);
    const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const over = (ms) => frameMs.filter((f) => f > ms).length;
    const streaming = {
      maxMs: +sorted[sorted.length - 1].toFixed(2),
      p99Ms: +pct(0.99).toFixed(2),
      p95Ms: +pct(0.95).toFixed(2),
      medianMs: +pct(0.5).toFixed(2),
      framesOver16ms: over(16),
      framesOver33ms: over(33),
      framesOver50ms: over(50),
    };

    // ---- chunk build cost ------------------------------------------------
    const CHUNK = 64;
    const builds = [];
    for (let k = 0; k < 5; k++) {
      const cx = 40 + k, cz = 40;
      const t = now();
      g.world.ensureChunk(cx, cz, g.scene);
      builds.push(now() - t);
      g.world.removeChunk(cx, cz, g.scene);
    }
    builds.sort((a, b) => a - b);

    // ---- heap ------------------------------------------------------------
    let heapMB = -1;
    if (performance.memory) heapMB = performance.memory.usedJSHeapSize / 1048576;

    return {
      seed: g.seed,
      renderer,
      biomeSpot,
      chunkCount,
      scene: { meshes, instanced, instances, groups, lights, shadowCasters },
      kindBreakdown,
      renderInfo,
      cpu: {
        updateMs: +updateMs.toFixed(3),
        renderMs: +renderMs.toFixed(3),
        renderLowResMs: +renderLowResMs.toFixed(3),
        renderLowResNoShadowMs: +renderLowResNoShadowMs.toFixed(3),
        frameMs: +(updateMs + renderMs).toFixed(3),
      },
      streaming,
      turning,
      chunkBuildMs: {
        min: +builds[0].toFixed(2),
        median: +builds[2].toFixed(2),
        max: +builds[builds.length - 1].toFixed(2),
        samples: builds.map((b) => +b.toFixed(2)),
      },
      heapMB: +heapMB.toFixed(1),
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    };
  }, BIOME, process.argv.includes('--counts-only'));

  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('WROTE ' + OUT);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
