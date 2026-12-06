// GRIT production build smoke test — headless puppeteer.
//
// Runs against the built dist served by vite preview (GRIT_URL) and checks
// that the production bundle actually boots, not just the source tree:
//   - no page errors and no 404s (every referenced asset exists in dist)
//   - the start menu loads, enables Play, and Play builds the game
//   - direct start (?menu=0) builds the game too
//   - WebGL renderer draws (calls + triangles > 0), the scene is populated,
//     the GLB asset set loaded, and one update + render runs clean
//   - the HUD DOM is present and the dev readout renders
//
// Usage: node tools/verify-build.cjs
// Requires: npm run build && a preview server for dist (GRIT_URL or :4173).

const fs = require('fs');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const url = require('./preview-url.cjs');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 220));
  };

  const errors = [];
  const missing = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() === 404 && !r.url().includes('favicon')) missing.push(r.url()); });

  // ------------------------------------------------------- start menu path
  await page.goto(url('?seed=123&time=12'), { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!document.getElementById("play-btn").disabled', { timeout: 120000, polling: 100 });
  const menu = await page.evaluate(() => ({
    playEnabled: !document.getElementById('play-btn').disabled,
    modeButtons: !!document.getElementById('mode-survival') && !!document.getElementById('mode-sandbox'),
    canvas: !!document.querySelector('canvas'),
  }));
  check('menu: production bundle reaches the start menu', menu.playEnabled && menu.modeButtons && menu.canvas, menu);

  await page.click('#play-btn');
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
  const booted = await page.evaluate(() => {
    const g = window.__game;
    g.input.locked = true;
    for (let i = 0; i < 60; i++) g.update(1 / 60);
    // three resets renderer.info at the end of render(); keep the counters.
    g.renderer.info.autoReset = false;
    g.renderer.info.reset();
    g.render();
    const info = g.renderer.info.render;
    return {
      calls: info.calls,
      triangles: info.triangles,
      sceneChildren: g.scene.children.length,
      glbs: Object.keys(g.assets.glbs).length,
      canvas: [g.renderer.domElement.width, g.renderer.domElement.height],
      hud: !!document.getElementById('stats') && document.getElementById('stats').textContent.includes('seed 123'),
      chunkCount: [...g.world.entries()].length,
    };
  });
  check('boot: WebGL draws, scene/assets/HUD populated',
    booted.calls > 0 && booted.triangles > 0 && booted.sceneChildren > 0 && booted.glbs > 0 &&
    booted.canvas[0] > 0 && booted.hud && booted.chunkCount > 0,
    booted);

  // ---------------------------------------------------------- direct start
  const page2 = await browser.newPage();
  let displayRequests = 0;
  page2.on('request', r => { if (new URL(r.url()).pathname.endsWith('/models/pistol.glb')) displayRequests++; });
  await page2.setViewport({ width: 1280, height: 720 });
  page2.on('pageerror', (e) => errors.push(e.message));
  page2.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('console: ' + m.text()); });
  page2.on('response', (r) => { if (r.status() === 404 && !r.url().includes('favicon')) missing.push(r.url()); });
  await page2.goto(url('?menu=0&fresh=1&seed=123&time=12'), { waitUntil: 'load', timeout: 60000 });
  await page2.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
  const direct = await page2.evaluate(() => {
    const g = window.__game;
    g.input.locked = true;
    for (let i = 0; i < 120; i++) g.update(1 / 60);
    g.renderer.info.autoReset = false;
    g.renderer.info.reset();
    g.render();
    return { calls: g.renderer.info.render.calls, chunks: [...g.world.entries()].length, seed: g.seed };
  });
  check('direct start: ?menu=0 builds and streams the world', direct.calls > 0 && direct.chunks >= 2 && direct.seed === 123, direct);

  const demand = await page2.evaluate(async () => {
    const a = window.__game.assets;
    const emptyAtSpawn = Object.keys(a.displayProtos).length === 0;
    const [icon] = await Promise.all([window.__renderIcon('pistol', 64), a.loadDisplay('pistol')]);
    return { emptyAtSpawn, fp: !!a.fp.models.pistol, loaded: !!a.displayProtos.pistol,
      icon: icon.startsWith('data:image/png;') };
  });
  check('survival: first-person gear ready; icon bake loads one display GLB',
    demand.emptyAtSpawn && demand.fp && demand.loaded && demand.icon && displayRequests === 1, { ...demand, displayRequests });

  check('network: no page errors', errors.length === 0, errors.slice(0, 5));
  check('network: no 404s (all dist assets referenced exist)', missing.length === 0, missing.slice(0, 5));

  // Local dist sanity when run from the repo root.
  if (fs.existsSync('dist/index.html')) {
    const html = fs.readFileSync('dist/index.html', 'utf8');
    const hashed = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
    const present = hashed ? fs.existsSync('dist/' + hashed[0]) : false;
    check('dist: index.html references an existing hashed bundle', !!hashed && present, { hashed: hashed && hashed[0], present });
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
