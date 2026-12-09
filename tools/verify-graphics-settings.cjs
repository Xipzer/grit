// GRIT graphics settings verification: Puppeteer at 1440x810.
//
// Proves the Settings panel is player-visible and live:
//   - Low/Medium/High presets change pixel ratio, shadow maps, SSAO and bloom
//     without a reload
//   - each individual toggle (shadows, SSAO, bloom) and both sliders change
//     the live renderer state
//   - the choice persists in localStorage across a reload
//   - the adaptive quality fallback drops a fresh device to Low only after
//     sustained slow frames, and never fights a saved choice
//   - frame time at Low is well below 16 ms (measured, software GPU)
//   - Low and High render visibly different captures
//
// Usage: node tools/verify-graphics-settings.cjs [capture dir]
// Requires: npm run build && a preview server (GRIT_URL, default :4173).

const puppeteer = require('./puppeteer.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-graphics';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.setViewport({ width: 1440, height: 810 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  const load = async () => {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
  };
  const state = () => page.evaluate(() => {
    const g = window.__game;
    return {
      preset: g.graphics.preset,
      scale: g.graphics.resolutionScale,
      shadows: g.graphics.shadows,
      ssao: g.graphics.ssao,
      bloom: g.graphics.bloom,
      dist: g.graphics.renderDistance,
      ratio: g.renderer.getPixelRatio(),
      shadowMap: g.renderer.shadowMap.enabled,
      sunShadow: g.sun.castShadow,
      postAO: g.post.effects.ao,
      postBloom: g.post.effects.bloom,
      renderDist: g.renderDistance,
      saved: JSON.parse(localStorage.getItem('grit-graphics-v1') || 'null'),
    };
  });
  const openPanel = async () => {
    await page.evaluate(() => {
      const g = window.__game;
      if (g.menus.open) g.menus.close();
      g.menus.toggle('settings');
    });
    await page.waitForSelector('#menu-settings:not(.hidden) .set-presets', { timeout: 5000 });
  };
  const click = async (sel) => page.click(sel);

  try {
    await load();

    // ---- High is today's full look ------------------------------------
    const high = await state();
    assert.equal(high.preset, 'high', 'a fresh device starts on High');
    assert.equal(high.shadowMap, true);
    assert.equal(high.postAO, true);
    assert.equal(high.postBloom, true);
    assert.equal(high.ratio, 1, 'pixel ratio 1 at 1440x810 (devicePixelRatio 1)');
    assert.equal(high.renderDist, 4);
    console.log('PASS High is the full look');

    // ---- the pause screen exposes the panel ---------------------------
    await page.evaluate(() => document.querySelector('#overlay')?.classList.remove('hidden'));
    await page.waitForSelector('#settings-btn');
    await click('#settings-btn');
    await page.waitForSelector('#menu-settings:not(.hidden) .set-presets', { timeout: 5000 });
    console.log('PASS pause screen opens the graphics panel');

    // ---- Low preset ---------------------------------------------------
    await click('#menu-settings button[data-value="low"]');
    const low = await state();
    assert.equal(low.preset, 'low');
    assert.equal(low.ratio, 0.5, 'Low halves the pixel ratio');
    assert.equal(low.shadowMap, false);
    assert.equal(low.sunShadow, false);
    assert.equal(low.postAO, false);
    assert.equal(low.postBloom, false);
    assert.equal(low.renderDist, 2, 'Low caps the view distance at its floor');
    assert.deepEqual(low.saved, {
      preset: 'low', resolutionScale: 0.5, shadows: false, ssao: false, bloom: false, renderDistance: 2,
    }, 'Low is persisted');
    console.log('PASS Low preset applied live and saved');

    // ---- each option toggles independently -----------------------------
    await click('#menu-settings button[data-key="shadows"]');
    let s = await state();
    assert.equal(s.shadows, true); assert.equal(s.shadowMap, true); assert.equal(s.sunShadow, true);
    assert.equal(s.preset, 'custom', 'a tuned preset reads as custom');
    await click('#menu-settings button[data-key="ssao"]');
    s = await state();
    assert.equal(s.ssao, true); assert.equal(s.postAO, true);
    await click('#menu-settings button[data-key="bloom"]');
    s = await state();
    assert.equal(s.bloom, true); assert.equal(s.postBloom, true);
    await page.evaluate(() => {
      const el = document.getElementById('gfx-scale');
      el.value = '0.8'; el.dispatchEvent(new Event('input', { bubbles: true }));
      const d = document.getElementById('gfx-dist');
      d.value = '3'; d.dispatchEvent(new Event('input', { bubbles: true }));
    });
    s = await state();
    assert.equal(s.scale, 0.8);
    assert.ok(Math.abs(s.ratio - 0.8) < 1e-6, `resolution scale drives the pixel ratio (${s.ratio})`);
    assert.equal(s.dist, 3);
    assert.equal(s.renderDist, 3);
    assert.equal(await page.$eval('#gfx-scale-val', (el) => el.textContent), '80%');
    console.log('PASS each toggle and slider changes the live renderer');

    // ---- Medium preset ------------------------------------------------
    await click('#menu-settings button[data-value="medium"]');
    s = await state();
    assert.equal(s.preset, 'medium');
    assert.equal(s.ratio, 0.75);
    assert.equal(s.shadows, true); assert.equal(s.ssao, false); assert.equal(s.bloom, true);
    assert.equal(s.renderDist, 3);
    console.log('PASS Medium preset');

    // ---- the choice survives a reload ---------------------------------
    await click('#menu-settings button[data-value="high"]');
    await load();
    const reloaded = await state();
    assert.equal(reloaded.preset, 'high', 'the saved choice loads at boot');
    assert.equal(reloaded.ratio, 1);
    console.log('PASS settings persist across reload');

    // ---- a saved choice wins over the automatic fallback --------------
    const lockedFallback = await page.evaluate((DT) => {
      const g = window.__game;
      g.frameEma = 40; g.adaptTimer = 0;
      // 40 ms frames: the EMA stays over budget so the trend holds.
      for (let i = 0; i < 80; i++) g.update(0.04);
      return { preset: g.graphics.preset, dist: g.renderDistance };
    }, 1 / 60);
    assert.equal(lockedFallback.preset, 'high', 'a saved choice is never overridden');
    console.log('PASS saved choice is not overridden by adaptQuality');

    // ---- fresh device, bad frames: automatic Low ----------------------
    await page.evaluate(() => localStorage.clear());
    await load();
    const auto = await page.evaluate((DT) => {
      const g = window.__game;
      const before = g.graphics.preset;
      g.frameEma = 40; g.adaptTimer = 0;
      g.renderDist = 2;
      for (let i = 0; i < 80; i++) g.update(0.04);
      return { before, after: g.graphics.preset, ratio: g.renderer.getPixelRatio(),
        shadows: g.renderer.shadowMap.enabled, ao: g.post.effects.ao };
    }, 1 / 60);
    assert.equal(auto.before, 'high');
    assert.equal(auto.after, 'low', 'sustained slow frames drop a fresh device to Low');
    assert.equal(auto.ratio, 0.5);
    assert.equal(auto.shadows, false);
    assert.equal(auto.ao, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('grit-graphics-v1')), null,
      'the automatic fallback is not persisted as a player choice');
    console.log('PASS automatic Low fallback on sustained slow frames');

    // ---- frame time: Low well under budget, High like today -----------
    await page.evaluate(() => localStorage.clear());
    await load();
    const frames = async (preset) => page.evaluate((DT, preset) => {
      const g = window.__game;
      if (preset) g.applyGraphics({ preset });
      g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      g.input.lock();
      g.input.yaw = 0.6; g.input.pitch = -0.08;
      for (let i = 0; i < 900; i++) g.update(DT);
      g.renderer.compile(g.scene, g.camera);
      for (let i = 0; i < 5; i++) g.render();
      const times = [];
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        g.update(DT); g.render();
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return { median: times[5], graphics: g.graphics.preset, dist: g.renderDistance };
    }, 1 / 60, preset);
    const perfLow = await frames('low');
    const perfHigh = await frames('high');
    console.log(`  frame time: Low ${perfLow.median.toFixed(2)} ms, High ${perfHigh.median.toFixed(2)} ms`);
    assert.ok(perfLow.median < 16, `Low frame time ${perfLow.median.toFixed(2)} ms is under 16 ms`);
    assert.ok(perfLow.median < perfHigh.median, 'Low is faster than High');
    console.log('PASS frame time at Low is under 16 ms');

    // ---- visible difference: each toggle changes the frame ------------
    // A fresh session, a fixed view, and deterministic renders: if a toggle
    // changed nothing on screen its PNG would be byte-identical.
    await page.evaluate(() => localStorage.clear());
    await load();
    await page.evaluate((DT) => {
      const g = window.__game;
      g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      g.input.lock();
      g.input.yaw = g.player.yaw = 0.6;
      g.input.pitch = g.player.pitch = -0.08;
      for (let i = 0; i < 900; i++) g.update(DT);
      g.applyGraphics({ preset: 'high' });
      for (let i = 0; i < 5; i++) { g.update(DT); g.render(); }
    }, 1 / 60);
    const shot = async () => (await page.screenshot()).toString('base64');
    const highShot = await shot();
    await page.screenshot({ path: path.join(OUT, '1440-high.png') });
    const seen = [highShot];
    for (const patch of [{ ssao: false }, { bloom: false }, { shadows: false }, { resolutionScale: 0.5 }]) {
      await page.evaluate((patch, DT) => {
        const g = window.__game;
        g.applyGraphics(patch);
        for (let i = 0; i < 3; i++) { g.update(DT); g.render(); }
      }, patch, 1 / 60);
      const now = await shot();
      assert.ok(!seen.includes(now), `toggling ${Object.keys(patch)[0]} changes the frame`);
      seen.push(now);
    }
    await page.screenshot({ path: path.join(OUT, '1440-low.png') });
    console.log(`PASS every toggle changes the rendered frame (captures in ${OUT})`);

    assert.deepEqual(problems, [], 'no page errors');
    console.log('PASS graphics settings');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
