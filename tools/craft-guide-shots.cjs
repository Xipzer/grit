// GRIT_URL=<preview> node tools/craft-guide-shots.cjs <local output dir>
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const dir = process.argv[2] || '/tmp/opencode/grit-craft-guide';
(async () => {
  fs.mkdirSync(dir,{recursive:true});
  const browser = await puppeteer.launch({executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    for (const [width,height] of [[1440,810],[480,640]]) {
      await page.setViewport({width,height});
      await page.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'));
      await page.waitForFunction('!!window.__game',{polling:100, timeout:120000});
      await page.evaluate(() => {const g=window.__game; g.inventory.add('cloth', 2); g.update(1/60); g.render();});
      await page.keyboard.down('q'); await page.keyboard.down('q'); await page.keyboard.up('q');
      assert(await page.evaluate(()=>window.__game.menus.open === 'craft'),'held Q closed crafting');
      const menu = await page.$('#menu-craft .menu-body');
      await menu.evaluate(el => Promise.all(el.getAnimations().map(a=>a.finished)));
      await page.screenshot({path:path.join(dir,`${width}-research.png`)});
      for (const owned of [0,14]) {
        if (owned) await page.evaluate(n=>window.__game.inventory.add('wood',n),owned);
        const hatchet = await page.$('.recipe[data-item="stone_hatchet"]');
        await hatchet.evaluate(el=>el.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})));
        assert((await hatchet.$eval('.r-cost',el=>el.textContent)).includes(`${owned}/200`));
        assert((await menu.$eval('.id-meta',el=>el.textContent)).includes(`Wood ${owned}/200`));
      }
      for (const id of ['bandage','bow','metal_fragment']) {
        const row = await page.$(`.recipe[data-item="${id}"]`);
        await row.evaluate(el => el.scrollIntoView({block:'center'}));
        assert(await row.$eval('[data-recipe]',b=>b.disabled));
        await page.screenshot({path:path.join(dir,`${width}-${id}.png`)});
      }
      assert(await menu.evaluate(el=>el.scrollWidth <= el.clientWidth+1),'craft panel overflows horizontally');
      const list = await menu.$('.craft-list');
      if (list) {
        assert(await list.evaluate(el => el.getBoundingClientRect().bottom <= el.nextElementSibling.getBoundingClientRect().top + 1),'field notes cover recipes');
        const saved = await list.evaluate(el => el.scrollTop);
        await page.evaluate(() => window.__game.menus.refresh());
        assert.equal(await menu.$eval('.craft-list',el=>el.scrollTop),saved,'lost scroll position on inventory refresh');
      }
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
