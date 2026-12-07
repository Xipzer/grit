// Post stack: every effect toggle changes the frame, the unsupported
// fallback is pixel-identical to the direct path, and no save is written.
const p = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const assert = require('node:assert/strict');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'], protocolTimeout: 900000 });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 480, height: 640 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction('window.__game && window.__post', { polling: 100, timeout: 120000 });
    const result = await page.evaluate(() => {
      const g = window.__game, post = window.__post, gl = g.renderer.getContext();
      const W = 480, H = 640;
      g.input.lock = () => { g.input.locked = true; return Promise.resolve(true); };
      g.input.lock();
      g.input.yaw = 0.6; g.input.pitch = -0.08;
      for (let i = 0; i < 900; i++) g.update(1 / 60);
      const px = new Uint8Array(W * H * 4);
      const hash = () => {
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let h = 2166136261;
        // Per pixel: a sparse stride can miss a small sun glow.
        for (let i = 0; i < px.length; i += 4) {
          h = Math.imul(h ^ px[i], 16777619);
          h = Math.imul(h ^ px[i + 1], 16777619);
          h = Math.imul(h ^ px[i + 2], 16777619);
        }
        return h >>> 0;
      };
      const reset = () => { post.setEnabled(true); post.setAll(false); post.set('hdr', true); post.set('msaa', true); };
      post.setEnabled(false); g.render(); const direct = hash();
      reset(); g.render(); const hdr = hash();
      const effects = {};
      for (const e of ['aces', 'bloom', 'grade', 'ao']) {
        reset();
        // Bloom only has a source when a highlight is in view: face the sun.
        if (e === 'bloom') {
          const d = g.sky.material.uniforms.sunPosition.value.clone().normalize();
          g.input.yaw = Math.atan2(-d.x, -d.z);
          g.input.pitch = Math.asin(d.y);
          g.update(1 / 60); // the camera copies input in update, not render
        } else {
          g.input.yaw = 0.6; g.input.pitch = -0.08; g.update(1 / 60);
        }
        const cover = e === 'bloom' ? g.scene.getObjectByName('chunk-batches') : null;
        if (cover) cover.visible = false;
        g.render(); const before = hash();
        post.set(e, true); g.render(); effects[e] = [before, hash()];
        if (cover) cover.visible = true;
      }
      const storageBefore = localStorage.getItem('grit-save-v1');
      // Low-end path: no float target support means the direct renderer.
      // Compare back-to-back, before any simulation advances.
      post.available = false; post.setEnabled(true); g.render(); const fallback = hash();
      post.available = true; post.setEnabled(false); g.render(); const directNow = hash();
      post.setEnabled(true);
      const storageAfter = localStorage.getItem('grit-save-v1');
      return { hdr, direct, directNow, effects, fallback, storageSame: storageBefore === storageAfter, saveKey: g.saveKey };
    });
    assert.notEqual(result.hdr, result.direct, 'HDR path did not change the frame');
    for (const [e, [before, after]] of Object.entries(result.effects)) assert.notEqual(after, before, `${e} toggle had no effect`);
    assert.equal(result.fallback, result.directNow, 'unsupported fallback is not the direct path');
    assert.ok(result.storageSame, 'post toggles changed the save');
    assert.equal(result.saveKey, 'grit-save-v1');
    assert.deepEqual(errors, []);
    console.log('PASS post toggles, low-end fallback and save isolation', result);
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
