// Streaming cost probe for decoration work: rebuilds the same 7x7 chunk ring
// from scratch and reports chunk build times + decoration instance counts.
// Usage: node tools/meadow-cost.cjs [outJson]
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/meadow-cost.json';

(async () => {
  const browser = await pp.launch({ executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
    const result = await page.evaluate(() => {
      const g = window.__game;
      g.creatures.setEnabled(false);
      for (const c of [...g.world.entries()]) g.world.removeChunk(c.cx, c.cz, g.scene);
      const builds = [];
      let decor = 0;
      const pcx = Math.floor(g.player.pos.x / 64), pcz = Math.floor(g.player.pos.z / 64);
      for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        const t = performance.now();
        const c = g.world.ensureChunk(pcx + dx, pcz + dz, g.scene);
        builds.push(performance.now() - t);
        for (const im of c.detail) decor += im.count;
      }
      builds.sort((a, b) => a - b);
      return {
        chunks: builds.length,
        medianMs: +builds[Math.floor(builds.length / 2)].toFixed(2),
        p95Ms: +builds[Math.floor(builds.length * 0.95)].toFixed(2),
        maxMs: +builds[builds.length - 1].toFixed(2),
        totalMs: +builds.reduce((a, b) => a + b, 0).toFixed(1),
        decorInstances: decor,
      };
    });
    fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
