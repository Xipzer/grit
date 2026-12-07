// README captures from one production build. GRIT_URL=<preview> node tools/readme-shots.cjs <out dir>
const p = require('./puppeteer.cjs');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs');
const dir = process.argv[2] || 'docs/images';
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const b = await p.launch({ executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await b.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    const shot = (name) => page.screenshot({ path: path.join(dir, name + '.png') });
    const settle = () => page.evaluate(() => {
      const g = window.__game;
      g.creatures.setEnabled(false);
      g.input.locked = true;
      for (let i = 0; i < 900; i++) g.update(1 / 60);
      g.render();
    });

    await page.goto(url('?menu=0&fresh=1&seed=123&time=12'));
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => { const g = window.__game; g.input.yaw = 0.6; g.input.pitch = -0.08; });
    await settle();
    await shot('world-meadow');

    await page.goto(url('?menu=0&fresh=1&seed=123&time=6'));
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => { const g = window.__game; g.input.yaw = 0.6; g.input.pitch = -0.05; });
    await settle();
    await shot('world-dawn');

    await page.evaluate(() => { const g = window.__game; g.menus.toggle('craft'); g.render(); });
    await shot('crafting');
    await page.evaluate(() => { const g = window.__game; g.menus.close(); g.menus.toggle('inv'); g.render(); });
    await shot('inventory');
    console.log('wrote', fs.readdirSync(dir).join(', '));
  } finally { await b.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
