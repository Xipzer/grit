// Post stack: every effect toggle changes the frame, the unsupported
// fallback is pixel-identical to the direct path, and no save is written.
const p = require('./puppeteer.cjs');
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
      // Whole frames, compared per pixel: a real GPU is not bit-exact between
      // two identical renders, so every check is measured against that noise.
      const hash = () => {
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px.slice();
      };
      const diff = (a, b) => {
        // strong: pixels beyond the GPU noise band (a few levels).
        let pixels = 0, strong = 0, max = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
          if (d) { pixels++; if (d > 4) strong++; if (d > max) max = d; }
        }
        return { pixels, strong, max };
      };
      const reset = () => { post.setEnabled(true); post.setAll(false); post.set('hdr', true); post.set('msaa', true); };
      post.setEnabled(false); g.render(); const direct = hash();
      g.render(); const noise = diff(direct, hash());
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
        post.set(e, true); g.render(); effects[e] = diff(before, hash());
        if (cover) cover.visible = true;
      }
      const storageBefore = localStorage.getItem('grit-save-v1');
      // Low-end path: no float target support means the direct renderer.
      // Compare back-to-back, before any simulation advances.
      post.available = false; post.setEnabled(true); g.render(); const fallback = hash();
      post.available = true; post.setEnabled(false); g.render(); const directNow = hash();
      post.setEnabled(true);
      const storageAfter = localStorage.getItem('grit-save-v1');
      return { noise, hdr: diff(hdr, direct), fallback: diff(fallback, directNow), effects,
        storageSame: storageBefore === storageAfter, saveKey: g.saveKey };
    });
    // Noise floor: two identical renders. SwiftShader is exact (0); a GPU
    // differs by a couple of levels on a few hundred pixels.
    // A real change moves pixels beyond that band; noise never does.
    assert.ok(result.noise.max <= 4, `renderer noise too large: ${JSON.stringify(result.noise)}`);
    assert.ok(result.hdr.strong > 100, `HDR path did not change the frame: ${JSON.stringify(result.hdr)}`);
    for (const [e, d] of Object.entries(result.effects)) {
      assert.ok(d.strong > 100, `${e} toggle had no effect beyond renderer noise: ${JSON.stringify(d)}`);
    }
    assert.ok(result.fallback.strong === 0 && result.fallback.pixels <= Math.max(4 * result.noise.pixels, 200),
      `unsupported fallback is not the direct path: ${JSON.stringify(result.fallback)}`);
    assert.ok(result.storageSame, 'post toggles changed the save');
    assert.equal(result.saveKey, 'grit-save-v1');
    assert.deepEqual(errors, []);
    console.log('PASS post toggles, low-end fallback and save isolation', result);
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
