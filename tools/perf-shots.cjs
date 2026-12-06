// GRIT detail-LOD visual check — headless puppeteer.
//
// Captures the same view twice: once with the detail LOD active (grass and
// decoration only near the camera) and once with every instanced detail mesh
// forced visible. The pair is eyeballed to confirm the LOD cut is not a
// visible pop.
//
// Usage: node tools/perf-shots.cjs [port] [outPrefix]
// Requires: npm run build && npm run preview (default port 4174).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const PORT = process.argv[2] || '4174';
const OUT = process.argv[3] || '/tmp/opencode/grit-lod';
const URL = `http://localhost:${PORT}/?menu=0&fresh=1&seed=123&time=12`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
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

  await page.evaluate(() => {
    const g = window.__game;
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    g.input.yaw = 0.6; g.input.pitch = -0.08;
    for (let i = 0; i < 900; i++) g.update(1 / 60);
    g.render();
  });
  await page.screenshot({ path: OUT + '-lod-on.png' });

  await page.evaluate(() => {
    const g = window.__game;
    // Ask the production batcher for the full detail ring. Forcing source
    // meshes visible would draw them on top of their batched copies.
    g.world.updateBatches(Math.floor(g.player.pos.x / 64), Math.floor(g.player.pos.z / 64),
      Infinity, Math.min(2, g.renderDistance), g.frustum);
    g.render();
  });
  await page.screenshot({ path: OUT + '-lod-off.png' });

  console.log('WROTE ' + OUT + '-lod-on.png, ' + OUT + '-lod-off.png');
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
