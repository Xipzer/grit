// GRIT_URL=<preview> node tools/menu-panels-shots.cjs <local output dir>
// Matched crafting, research and inventory panel frames at 480x640/1440x810.
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('node:fs');
const dir = process.argv[2] || '/tmp/opencode/grit-menu-panels';
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    for (const [width, height] of [[480, 640], [1440, 810]]) {
      await page.setViewport({ width, height });
      await page.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'));
      await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
      await page.evaluate(() => {
        const g = window.__game;
        g.input.locked = true;
        for (const [id, n] of [['wood', 300], ['stone', 160], ['metal_fragment', 80], ['scrap', 30], ['cloth', 12], ['campfire', 2], ['wall', 8], ['bow', 1], ['arrow', 24]]) g.inventory.add(id, n);
        g.menus.toggle('craft');
        document.getElementById('overlay').classList.add('hidden');
        g.menus.refresh();
        for (let i = 0; i < 3; i++) g.update(1 / 60);
        g.render();
      });
      const body = await page.$('#menu-craft .menu-body');
      await body.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      await new Promise(r => setTimeout(r, 260));
      await page.screenshot({ path: `${dir}/${width}-craft.png` });
      await page.$eval('.recipe[data-item="stone_hatchet"]', el => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      await new Promise(r => setTimeout(r, 260));
      await page.screenshot({ path: `${dir}/${width}-research.png` });
      await page.evaluate(() => { const g = window.__game; g.menus.close(); g.menus.toggle('inv'); g.menus.refresh(); });
      await new Promise(r => setTimeout(r, 300));
      await page.screenshot({ path: `${dir}/${width}-inv.png` });
      console.log(`${width}x${height}: craft + research + inventory`);
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
