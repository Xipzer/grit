// Foliage-shading prototype capture: same loaded frame, toggled uniforms.
// Modes: off, back (sun backlight through thin leaves), ao (contact AO),
// both, and a2c (alpha-to-coverage material flag, recompiled).
// GRIT_URL=<built preview> node tools/foliage-shots.cjs OUT_PREFIX
const p = require('./puppeteer.cjs');
const fs = require('fs');
const OUT = process.argv[2] || '/tmp/opencode/grit-foliage';
const SWIFT = process.argv.includes('--swift');
(async () => {
  const b = await p.launch({headless: true, executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args:['--no-sandbox', ...(SWIFT ? ['--enable-unsafe-swiftshader'] : ['--use-angle=gl','--ozone-platform=x11','--ignore-gpu-blocklist','--disable-software-rasterizer','--window-position=-3200,-200','--window-size=1280,800','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'])], protocolTimeout:600000});
  try {
    const page = await b.newPage(); await page.setViewport({width:1280,height:720});
    await page.evaluateOnNewDocument((swift) => { window.requestAnimationFrame = () => 0; window.__swift = swift; }, SWIFT);
    await page.goto(process.env.GRIT_URL + '/?menu=0&fresh=1&seed=123&time=12');
    await page.waitForFunction('window.__game', {polling:100, timeout:120000});
    await page.evaluate(() => {
      const g = window.__game; g.creatures.update = () => {};
      g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      g.input.lock();
      const T = window.__THREE;
      // Stand 4 m behind the nearest tree, on the far side from the sun, so
      // the tree is backlit and close enough for contact AO to read.
      const trees = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 80)
        .filter((o) => o.type.startsWith('tree') && o.hp > 0);
      const t = trees.sort((a, b) => g.player.pos.distanceToSquared(a) - g.player.pos.distanceToSquared(b))[0];
      const sunDir = new T.Vector3().subVectors(g.sun.position, g.player.pos).setY(0).normalize();
      const px = t.x - sunDir.x * 4, pz = t.z - sunDir.z * 4;
      g.player.pos.set(px, g.world.heightAt(px, pz) + 0.5, pz);
      const eye = new T.Vector3(); g.player.eyePosition(eye);
      const dx = t.x - eye.x, dy = t.y + t.scale * 1.4 - eye.y, dz = t.z - eye.z;
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.max(-1.2, Math.min(1.2, Math.asin(dy / Math.hypot(dx, dy, dz))));
      for (let i = 0; i < (window.__swift ? 300 : 900); i++) g.update(1/60);
      g.renderer.compile(g.scene, g.camera);
      for (let i = 0; i < (window.__swift ? 2 : 10); i++) g.render();
    });
    const modes = {
      off: [0, 0, false], back: [1, 0, false], ao: [0, 1, false],
      both: [1, 1, false], a2c: [0, 0, true],
    };
    const results = {};
    for (const [name, [back, ao, a2c]] of Object.entries(modes)) {
      results[name] = await page.evaluate(async (back, ao, a2c, swift) => {
        const g = window.__game, u = g.assets.foliageUniforms;
        u.uBacklight.value = back; u.uContactAO.value = ao;
        const mat = g.assets.glb('commontree_1').mat;
        if (mat.alphaToCoverage !== a2c) { mat.alphaToCoverage = a2c; mat.needsUpdate = true; }
        for (let i = 0; i < (swift ? 1 : 5); i++) g.render();
        if (swift) return { medianMs: null, p95Ms: null };
        const gl = g.renderer.getContext(), times = [];
        for (let i = 0; i < 40; i++) {
          const t = performance.now(); g.render(); gl.finish(); times.push(performance.now() - t);
        }
        times.sort((a, b) => a - b);
        return { medianMs: +times[20].toFixed(2), p95Ms: +times[38].toFixed(2) };
      }, back, ao, a2c, SWIFT);
      await page.screenshot({path: `${OUT}-${name}.png`});
    }
    fs.writeFileSync(OUT + '.json', JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results));
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
