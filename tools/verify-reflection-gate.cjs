// GRIT water reflection gate - headless puppeteer.
//
// The planar reflection pass is skipped when no reflected water pixel can
// reach the screen (Game.renderReflection, World.waterMayShow). Skipping must
// never change the image. For each pose the reflection target is first
// filled with magenta, then one frame is drawn with the gate and one with
// the pass forced on; no pixel may differ by more than one level (SwiftShader
// repeats a frame to within one level near the horizon). A wrong skip shows
// the stale magenta mirror on the water: 4000-76000 pixels, up to 99 levels,
// with the gate forced to always skip.
//
// Poses: spawn meadow, conifer forest, the coast looking out to sea and
// looking inland. Then full turns in 15 degree steps on the coast and on a
// land spot (seeded search) where the gate skips some headings and renders
// others, so water enters and leaves the view while the mirror is poisoned:
// the first frame it is visible must already have a fresh mirror. Also
// checks that the gate renders at the coast and skips on that turn.
//
// Usage: node tools/verify-reflection-gate.cjs
// Requires: npm run build && npm run preview running (GRIT_URL or port 4173).

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
};

(async () => {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
    protocolTimeout: 900000,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 960, height: 540 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    await page.goto(URL);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game, w = g.world;
      g.creatures.update = () => {};
      g.input.lock = () => { g.input.locked = true; return Promise.resolve(true); };
      g.input.lock();
      const canvas = g.renderer.domElement;
      const scratch = document.createElement('canvas');
      scratch.width = canvas.width; scratch.height = canvas.height;
      const ctx = scratch.getContext('2d', { willReadFrequently: true });
      const grab = () => { ctx.drawImage(canvas, 0, 0); return ctx.getImageData(0, 0, scratch.width, scratch.height).data; };
      const poison = () => {
        const t = g.reflectionTarget;
        if (!t) return;
        const r = g.renderer, prev = new window.__THREE.Color(), a = r.getClearAlpha();
        r.getClearColor(prev);
        r.setRenderTarget(t); r.setClearColor(0xff00ff, 1); r.clear(); r.setRenderTarget(null);
        r.setClearColor(prev, a);
      };
      // One gated frame over a magenta mirror vs one forced frame.
      const forced = () => { w.waterMayShow = () => true; g.render(); delete w.waterMayShow; return grab(); };
      const count = (a, b) => {
        // SwiftShader repeats a frame to within one level near the horizon;
        // a stale magenta mirror moves water pixels by far more than that.
        let n = 0, mx = 0;
        for (let i = 0; i < a.length; i += 4) {
          const m = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
          if (m > 1) n++;
          if (m > mx) mx = m;
        }
        return { over1: n, max: mx };
      };
      window.__compare = () => {
        forced();
        poison();
        g.render();
        const gated = g.reflectionRendered;
        const a = grab();
        const b = forced();
        const c = forced();
        const d = count(a, b);
        return { gated, diff: d.over1, max: d.max, control: count(b, c).max };
      };
      window.__pose = async (P, settle) => {
        g.player.pos.set(P.x, w.heightAt(P.x, P.z) + 0.2, P.z); g.player.vel.set(0, 0, 0);
        g.input.yaw = g.player.yaw = P.yaw; g.input.pitch = g.player.pitch = P.pitch; g.time = 155;
        for (let i = 0; i < settle; i++) { g.update(1 / 60); if (i % 10 === 0) await new Promise((r) => setTimeout(r, 4)); }
        g.update(0);
      };
      // A land spot where some view directions skip the mirror and others
      // need it: walk a seeded list of land points, sweep 24 headings each.
      window.__gateAt = () => {
        const T = window.__THREE, f = new T.Frustum(), m = new T.Matrix4();
        const sea = g.water.position.y, e = g.camera.position;
        g.update(0); g.camera.updateMatrixWorld();
        f.setFromProjectionMatrix(m.multiplyMatrices(g.camera.projectionMatrix, g.camera.matrixWorldInverse));
        return w.waterMayShow(f, e.x, e.z, 212, sea - 0.7, sea + 0.7);
      };
      window.__findMixed = async () => {
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const sea = g.water.position.y;
        for (let n = 0; n < 40;) {
          const x = Math.round((rnd() - 0.5) * 3000), z = Math.round((rnd() - 0.5) * 3000);
          if (w.heightAt(x, z) < sea + 1) continue;
          n++;
          await window.__pose({ x, z, yaw: 0, pitch: -0.05 }, 240);
          let on = 0;
          for (let k = 0; k < 24; k++) {
            g.input.yaw = g.player.yaw = (k / 24) * Math.PI * 2;
            if (window.__gateAt()) on++;
          }
          if (on > 0 && on < 24) return { x, z, yaw: 0, pitch: -0.05, on, tried: n };
        }
        return null;
      };
    });

    const POSES = {
      spawn: { x: 0, z: 0, yaw: 0.6, pitch: -0.05 },
      forest: { x: 0, z: -240, yaw: 0, pitch: -0.02 },
      coast: { x: 272, z: 229, yaw: Math.PI, pitch: -0.05 },
      coastInland: { x: 272, z: 229, yaw: 0, pitch: -0.05 },
    };
    const seen = {};
    for (const [name, P] of Object.entries(POSES)) {
      await page.evaluate((P) => window.__pose(P, 600), P);
      const r = await page.evaluate(() => window.__compare());
      seen[name] = r.gated;
      check(`${name}: gated frame matches forced reflection`, r.diff === 0, { ...r, pose: P });
    }
    check('gate renders the mirror with the sea in view', seen.coast === true, { coast: seen.coast });

    // Full turns: on the coast, and where the gate both skips and renders,
    // so water enters and leaves the view while the mirror is poisoned.
    const mixed = await page.evaluate(() => window.__findMixed());
    check('found a land spot where the gate skips some headings', !!mixed, mixed);
    for (const [name, P] of [['coast', POSES.coast], ['mixed', mixed]]) {
      if (!P) continue;
      await page.evaluate((P) => window.__pose(P, 600), P);
      const turn = await page.evaluate((yaw0) => {
        const g = window.__game, out = [];
        for (let k = 0; k < 24; k++) {
          g.input.yaw = g.player.yaw = yaw0 + (k / 24) * Math.PI * 2;
          g.update(0);
          out.push(window.__compare());
        }
        return out;
      }, P.yaw);
      const bad = turn.filter((t) => t.diff !== 0);
      const on = turn.filter((t) => t.gated).length;
      check(`${name} turn: every heading matches forced reflection`, bad.length === 0,
        { headings: turn.length, rendered: on, skipped: turn.length - on, worst: Math.max(...turn.map((t) => t.max)), bad });
      if (name === 'mixed') check('mixed turn both skips and renders', on > 0 && on < turn.length, { rendered: on });
    }
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log('\n=== SUMMARY ===');
  console.log(`${results.length} tests, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
