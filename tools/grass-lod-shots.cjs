// Detail-ring LOD pop probe. One fixed eye exactly on a chunk seam, one
// detail layer at a time, so every capture differs from its neighbour by the
// chunk set the LOD adds or drops and nothing else (other layers are filtered
// out after every batch rebuild).
//
//   old    - pre-change ring: chunk-centre distance, hard cutoff. Captured
//            with the player 1 m on either side of the seam.
//   hard   - nearest-point ring, no fade. Player sweeps +/-32 m across the
//            seam in `--steps` steps.
//   dither - nearest-point ring + screen-door fade at the cutoff (uniform).
//   a2c    - nearest-point ring + alpha-to-coverage fade (material flag).
//
// The pop stat is the pixel diff between consecutive captures of a mode
// (ImageMagick or PIL, threshold 8): a hard cutoff spikes on one step, a fade
// spreads the same change over many steps or removes it. The `hidden` capture
// at the end is the no-detail reference for a coverage count.
//
// Usage:
//   GRIT_URL=http://localhost:4174 node tools/grass-lod-shots.cjs OUT_PREFIX [--swift] [--steps=16] [--old-only]
//     [--layer=grass|decor|all] [--biome=forest]
//   --old-only works against a build without the fade (e.g. master).
// Requires: npm run build && npm run preview.
const p = require('./puppeteer.cjs');
const fs = require('fs');
const OUT = process.argv[2] || '/tmp/opencode/grit-grass-lod';
const SWIFT = process.argv.includes('--swift');
const STEPS = Number((process.argv.find(a => a.startsWith('--steps=')) || '--steps=16').split('=')[1]);
const LAYER = (process.argv.find(a => a.startsWith('--layer=')) || '--layer=grass').split('=')[1];
const BIOME = (process.argv.find(a => a.startsWith('--biome=')) || '--biome=').split('=')[1] || null;
(async () => {
  const b = await p.launch({headless:true, executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args:['--no-sandbox', ...(SWIFT?['--enable-unsafe-swiftshader']:['--use-angle=gl','--ozone-platform=x11','--ignore-gpu-blocklist','--disable-software-rasterizer','--window-position=-3200,-200','--window-size=1280,800','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'])],
    protocolTimeout:900000});
  try {
    const page = await b.newPage(); await page.setViewport({width:1280,height:720});
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    await page.goto(process.env.GRIT_URL + '/?menu=0&fresh=1&seed=123&time=12');
    await page.waitForFunction('window.__game', {polling:100, timeout:120000});
    const meta = await page.evaluate((layer, biome) => {
      const g = window.__game; g.creatures.update = () => {};
      g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      g.input.lock();
      g.input.yaw = -Math.PI/2; g.input.pitch = -0.06;   // look +x
      for (let i = 0; i < 900; i++) g.update(1/60);
      // Optional biome spot, then stand exactly on a chunk seam in x.
      let spot = null;
      if (biome) {
        for (let r = 40; r < 3200 && !spot; r += 24) for (let k = 0; k < 32 && !spot; k++) {
          const a = k / 32 * Math.PI * 2, x = Math.round(Math.cos(a) * r), z = Math.round(Math.sin(a) * r);
          const h = g.world.heightAt(x, z);
          if (h > 12.5 && window.__terrain.biomeAt(x, z, 123, h) === biome) spot = {x, z};
        }
        if (!spot) throw Error('no ' + biome + ' spot');
        g.player.pos.set(spot.x, g.world.heightAt(spot.x, spot.z), spot.z);
      }
      const p = g.player.pos, sx = Math.floor(p.x/64)*64, sz = p.z;
      g.player.pos.set(sx, g.world.heightAt(sx, sz), sz); g.player.vel.set(0,0,0);
      g.player.yaw = g.input.yaw; g.player.pitch = g.input.pitch;
      g.time = 150;                                     // fixed wind phase
      for (let i = 0; i < 60; i++) g.update(1/60);
      g.player.yaw = g.input.yaw; g.player.pitch = g.input.pitch;
      g.update(0);
      const cx = Math.floor(g.player.pos.x/64), cz = Math.floor(g.player.pos.z/64);
      const mats = () => {
        const s = new Set();
        g.world.detailBatch.group.traverse(o => { if (o.isInstancedMesh && o.material) s.add(o.material); });
        return [...s];
      };
      window.__cap = (mode, off) => {
        const g = window.__game, u = g.assets.lodUniforms;
        const a2c = mode === 'a2c';
        for (const m of mats()) if (m.alphaToCoverage !== a2c) { m.alphaToCoverage = a2c; m.needsUpdate = true; }
        if (u) u.uLodDither.value = mode === 'dither' ? 1 : 0;
        if (mode === 'old') {
          // Pre-change behaviour: ring by chunk index, hard cutoff.
          g.world.updateBatches(Math.floor((g.player.pos.x + off)/64), cz, 2, 2, g.frustum);
        } else {
          g.world.updateBatches(cx, cz, 2, 2, g.frustum, g.player.pos.x + off, g.player.pos.z);
        }
        // Re-applied after every rebuild: a reallocated batch comes back
        // visible, and other layers must not leak into the diff. Grass
        // shells are ordinary meshes toggled by the same ring, so they are
        // hidden too unless every layer is wanted.
        g.world.detailBatch.group.traverse(o => { if (o.isInstancedMesh) o.visible = layer === 'all' || o.userData.kind === layer; });
        if (layer !== 'all') for (const c of g.world.chunks.values()) for (const m of c.shells) m.visible = false;
        g.render();
      };
      window.__time = (mode) => {
        const g = window.__game, gl = g.renderer.getContext();
        window.__cap(mode, 0);
        for (let i = 0; i < 30; i++) g.render();          // warm clocks + compile
        const t = [];
        for (let i = 0; i < 120; i++) { const s = performance.now(); g.render(); gl.finish(); t.push(performance.now() - s); }
        t.sort((a, b) => a - b);
        return { medianMs: +t[60].toFixed(2), p95Ms: +t[114].toFixed(2) };
      };
      const detailCount = () => { let n = 0; g.world.detailBatch.group.traverse(o => { if (o.isInstancedMesh) n += o.count; }); return n; };
      window.__cap('hard', 0);
      return { seam: { sx, sz, cx, cz }, biomeAt: biome ? window.__terrain.biomeAt(sx, sz, 123, g.world.heightAt(sx, sz)) : null, detailCount: detailCount() };
    }, LAYER, BIOME);
    const results = { timing: {} };
    const jobs = [{ mode: 'old', offs: [-1, 1] }];
    if (!process.argv.includes('--old-only')) {
      for (const mode of ['hard', 'dither', 'a2c']) {
        jobs.push({ mode, offs: Array.from({length: STEPS + 1}, (_, i) => -32 + (64 * i) / STEPS) });
      }
    }
    for (const { mode, offs } of jobs) {
      for (let i = 0; i < offs.length; i++) {
        await page.evaluate((m, o) => window.__cap(m, o), mode, offs[i]);
        await page.screenshot({path:`${OUT}-${mode}-${String(i).padStart(2,'0')}.png`});
      }
    }
    // No-detail reference at the same centre position as sweep step 8.
    await page.evaluate(() => {
      const g = window.__game;
      window.__cap('dither', 0);
      g.world.detailBatch.group.traverse(o => { if (o.isInstancedMesh) o.visible = false; });
      g.render();
    });
    await page.screenshot({path:`${OUT}-hidden.png`});
    // Interleaved rounds so GPU clock ramp hits every mode equally; keep the
    // best median per mode.
    for (let round = 0; round < 3; round++) {
      for (const { mode } of jobs) {
        if (SWIFT) { results.timing[mode] = { medianMs: null, p95Ms: null }; continue; }
        const t = await page.evaluate((m) => window.__time(m), mode);
        const prev = results.timing[mode];
        if (!prev || t.medianMs < prev.medianMs) results.timing[mode] = t;
      }
    }
    fs.writeFileSync(OUT + '.json', JSON.stringify({ ...meta, ...results }, null, 2));
    console.log(JSON.stringify({ ...meta, timing: results.timing }));
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
