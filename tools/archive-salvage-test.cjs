// Seeded solo archive trip. Compare a crowded bag against a roomy control
// opening the same real crate with the same rolls. The second visit goes
// through a browser reload; no calls to save/load or the loot handler.
const assert = require('node:assert/strict');
const os = require('node:os');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&seed=123&time=12');

(async () => {
  const browser = await pp.launch({ executablePath: process.env.CHROME_PATH || process.env.CHROME_BIN || `${os.homedir()}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const newPage = async () => {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
      await page.goto(url);
      return page;
    };
    const visit = async page => {
      await page.waitForFunction('window.__game', { polling: 100 });
      return page.evaluate(() => {
        const g = window.__game;
        g.creatures.setEnabled(false); g.input.locked = true;
        const site = window.__monuments.sites(g.seed).find(s => s.type === 'space_center');
        // Only the archive annex has a military crate beyond the old plaza.
        const p = window.__monuments.layout(site,g.seed).find(p => p.type === 'milcrate' && Math.hypot(p.x-site.x,p.z-site.z)>20);
        const yaw = Math.atan2(p.x-site.x,p.z-site.z);
        g.player.spawn(p.x-1.8*Math.sin(yaw), p.y+0.01, p.z-1.8*Math.cos(yaw));
        g.input.yaw = yaw + Math.PI;
        g.input.pitch = Math.atan2(0.55-g.player.eyeHeight,1.8);
        for (let i=0;i<30;i++) g.update(1/60);
        const o = g.interact.hit?.obj;
        return { archive: o?.x===p.x && o?.z===p.z, id:o?.id, hint:g.interact.target?.hint };
      });
    };
    const open = page => page.evaluate(() => {
      const rng = Math.random;
      try { Math.random = () => 0.8; window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyE'})); }
      finally { Math.random = rng; }
    });
    const loot = page => page.evaluate(() => {
      const inv = window.__game.inventory;
      return Object.fromEntries([...new Set(inv.slots)].filter(id => id && id !== 'rock' && id !== 'wood').map(id => [id,inv.count(id)]));
    });
    const control = await newPage();
    assert((await visit(control)).archive); await open(control);
    const expected = await loot(control); assert(expected.fragment >= 4);
    await control.close();

    const page = await newPage();
    const spot = await visit(page); assert(spot.archive);
    await page.evaluate(() => {
      const inv = window.__game.inventory;
      inv.add('fragment',499); inv.add('wood',(inv.size-1)*500);
    });
    await open(page); assert.deepEqual(await loot(page),{fragment:500});
    await open(page); assert.deepEqual(await loot(page),{fragment:500});
    await page.reload();
    const revisit = await visit(page);
    assert(revisit.archive && revisit.id === spot.id, 'archive disappeared after crediting only one fragment');
    assert.match(revisit.hint,/remain/i);
    assert.deepEqual(await loot(page),{fragment:500});
    await page.evaluate(() => window.__game.inventory.remove('wood',2000));
    await open(page); await open(page);
    expected.fragment += 499;
    assert.deepEqual(await loot(page),expected,'recovered inventory must equal a single full opening');
    await page.reload(); assert.equal((await visit(page)).archive,false);
    assert.deepEqual(await loot(page),expected);
    console.log(`PASS archive ${spot.id}: 1 fragment accepted, ${expected.fragment-500} recovered after reload; all items match control after second reload.`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
