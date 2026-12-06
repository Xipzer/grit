// GRIT adaptive render distance test — headless puppeteer.
//
// Feeds synthetic frame times into update() and records how the chunk radius
// and the rendered cost respond. At 30 fps the radius must shrink; at 120 fps
// it must grow back. renderer.info is sampled at each radius.
//
// Usage: node tools/adaptive-test.cjs [port] [outJson]
// Requires: npm run build && npm run preview (default port 4174).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');

const PORT = process.argv[2] || '4174';
const OUT = process.argv[3] || '/tmp/opencode/grit-adaptive.json';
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

  const setup = `
    const g = window.__game;
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    g.input.yaw = 0; g.input.pitch = -0.08;
    // Freeze fauna: creatures spawn over simulated time and would swamp the
    // render-distance delta with unrelated draw calls.
    g.creatures.update = () => {};
    const sample = () => {
      g.renderer.render(g.scene, g.camera);
      const r = g.renderer.info.render;
      return { renderDist: g.renderDistance, chunks: [...g.world.entries()].length, calls: r.calls, triangles: r.triangles };
    };
  `;
  const run = (body) =>
    page.evaluate(new Function('return (function () {' + setup + body + '})()'));

  const warm = await run(`
    for (let i = 0; i < 900; i++) g.update(1 / 60);
    g.renderer.compile(g.scene, g.camera);
    for (let i = 0; i < 5; i++) g.renderer.render(g.scene, g.camera);
    return sample();
  `);
  await page.screenshot({ path: OUT + '-r4.png' });

  const atLowFps = await run(`
    for (let i = 0; i < 300; i++) g.update(1 / 30);
    for (let i = 0; i < 30; i++) g.update(1 / 60);
    return sample();
  `);
  await page.screenshot({ path: OUT + '-r2.png' });

  const atHighFps = await run(`
    for (let i = 0; i < 600; i++) g.update(1 / 120);
    for (let i = 0; i < 300; i++) g.update(1 / 60);
    return sample();
  `);

  const result = {
    start: warm, atLowFps, atHighFps,
    delta: {
      callsLowVsStart: atLowFps.calls - warm.calls,
      trianglesLowVsStart: atLowFps.triangles - warm.triangles,
      callsRecovered: atHighFps.calls - atLowFps.calls,
    },
  };

  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('WROTE ' + OUT);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
