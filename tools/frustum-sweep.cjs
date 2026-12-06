// GRIT frustum-culling sweep — headless puppeteer.
//
// Rotates the camera in 45 deg steps at a fixed spot and records
// renderer.info after each world render. If culling works, draw calls and
// triangles must vary with view direction; a flat line means everything is
// being submitted every frame. A final pass disables frustumCulled on every
// object to show the uncapped cost.
//
// Usage: node tools/frustum-sweep.cjs [port] [outJson]
// Requires: npm run build && npm run preview (default port 4174).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');

const PORT = process.argv[2] || '4174';
const OUT = process.argv[3] || '/tmp/opencode/grit-frustum.json';
const URL = `http://localhost:${PORT}/?menu=0&fresh=1&seed=123&time=12`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
    protocolTimeout: 900000,
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 90000, polling: 100 });

  const result = await page.evaluate(() => {
    const g = window.__game;
    const DT = 1 / 60;
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    for (let i = 0; i < 900; i++) g.update(DT);
    g.renderer.compile(g.scene, g.camera);
    for (let i = 0; i < 10; i++) g.render();

    const sample = (yaw, pitch) => {
      g.input.yaw = yaw; g.input.pitch = pitch;
      for (let i = 0; i < 3; i++) g.update(DT);
      g.renderer.render(g.scene, g.camera);
      const r = g.renderer.info.render;
      return { yawDeg: Math.round((yaw * 180) / Math.PI), calls: r.calls, triangles: r.triangles };
    };

    const sweep = [];
    for (let k = 0; k < 8; k++) sweep.push(sample((k / 8) * Math.PI * 2, -0.08));
    // Look at the sky: almost everything should cull.
    const sky = sample(0, 1.5);

    // Uncapped: disable culling everywhere and re-sample one direction.
    const toggled = [];
    g.scene.traverse((o) => { if (o.frustumCulled) { toggled.push(o); o.frustumCulled = false; } });
    g.input.yaw = 0; g.input.pitch = -0.08;
    for (let i = 0; i < 3; i++) g.update(DT);
    g.renderer.render(g.scene, g.camera);
    const noCull = { calls: g.renderer.info.render.calls, triangles: g.renderer.info.render.triangles };
    for (const o of toggled) o.frustumCulled = true;

    // Shadow-caster experiments: the shadow pass ignores the camera, so it
    // is the floor under every view. Measure all casters off, then only
    // casters within 128 m of the player.
    const measure = () => {
      g.input.yaw = 0; g.input.pitch = -0.08;
      for (let i = 0; i < 3; i++) g.update(DT);
      g.renderer.render(g.scene, g.camera);
      return { calls: g.renderer.info.render.calls, triangles: g.renderer.info.render.triangles };
    };
    const casters = [];
    g.scene.traverse((o) => {
      if (o.castShadow && (o.isInstancedMesh || o.isMesh)) {
        if (o.isInstancedMesh && o.boundingSphere === null) o.computeBoundingSphere();
        const c = o.isInstancedMesh && o.boundingSphere ? o.boundingSphere.center : o.position;
        casters.push({ o, d: Math.hypot(c.x - g.player.pos.x, c.z - g.player.pos.z) });
      }
    });
    for (const c of casters) c.o.castShadow = false;
    const noShadowAtAll = measure();
    for (const c of casters) c.o.castShadow = c.d <= 128;
    const shadowNear128 = measure();
    for (const c of casters) c.o.castShadow = c.d <= 192;
    const shadowNear192 = measure();
    for (const c of casters) c.o.castShadow = true;

    const calls = sweep.map((s) => s.calls);
    return {
      sweep, sky, noCull,
      shadows: { noShadowAtAll, shadowNear128, shadowNear192, casterCount: casters.length },
      culling: {
        minCalls: Math.min(...calls),
        maxCalls: Math.max(...calls),
        spreadPct: Math.round((1 - Math.min(...calls) / Math.max(...calls)) * 100),
        noCullCalls: noCull.calls,
        savedVsNoCull: noCull.calls - Math.max(...calls),
      },
    };
  });

  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('WROTE ' + OUT);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
