// Solo save journey: exercise production autosave and beforeunload, then quit
// Chromium and reopen the same profile. No calls to Game.save/load or Research.update.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&seed=123&time=12');

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'grit-resume-'));
  let browser, page;
  async function boot() {
    browser = await pp.launch({ userDataDir: profile, executablePath: process.env.CHROME_BIN || process.env.CHROME_PATH || `${os.homedir()}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
      args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
    page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    await page.goto(url);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 90000 });
  }
  const tick = seconds => page.evaluate(s => {
    for (let n = 0; n < s * 4; n++) window.__game.update(0.25);
  }, seconds);
  const atBench = () => page.evaluate(() => {
    const g = window.__game, bench = g.world.placedList().find(p => p.type === 'workbench1');
    g.player.pos.set(bench.x + 2, g.world.heightAt(bench.x + 2, bench.z), bench.z);
  });
  const click = async selector => {
    await page.evaluate(() => window.__game.menus.toggle('craft'));
    await page.click(selector + ':enabled');
    await page.evaluate(() => window.__game.menus.close());
  };
  const state = () => page.evaluate(() => {
    const { research:r, inventory:i } = window.__game;
    return [r.active, r.progress, i.count('wood'), i.count('fragment'), i.count('page_1'), i.count('book_1'), r.hasBook('bp1')];
  });
  try {
    await boot();
    await page.evaluate(() => {
      const g = window.__game;
      // Seed only the bench and raw inputs, not pages, timers or unlocks.
      const x = Math.floor(g.player.pos.x) + 24, z = Math.floor(g.player.pos.z);
      g.world.setPlaced({ id:`${x}:${z}`, type:'workbench1', x, z, y:g.world.heightAt(x,z) });
      g.inventory.add('wood', 500); g.inventory.add('fragment', 20);
    });
    await atBench();
    await click('[data-research="bp1"]'); await tick(45);
    assert.deepEqual(await state(), [null, 0, 300, 12, 1, 0, false]);
    await click('[data-research="bp1"]'); await tick(22.5);
    const paid = ['bp1', 22.5, 100, 4, 1, 0, false];
    assert.deepEqual(await state(), paid);
    const auto = await page.evaluate(() => JSON.parse(localStorage.getItem(window.__game.saveKey)).research);
    assert.equal(auto.active, 'bp1'); assert.ok(auto.progress > 0 && auto.progress < 22.5);
    await page.goto('about:blank'); // real unload writes progress beyond the last autosave
    await browser.close(); browser = null;
    await boot();
    assert.deepEqual(await state(), paid, 'cold load preserves both the completed page and paid work');
    await tick(60); // respawn is outside the saved bench radius
    assert.deepEqual(await state(), paid, 'a minute away neither advances nor refunds');
    await atBench(); await tick(22.25);
    assert.deepEqual(await state(), ['bp1', 44.75, 100, 4, 1, 0, false]);
    await tick(0.25);
    assert.deepEqual(await state(), [null, 0, 100, 4, 2, 0, false]);
    await click('[data-recipe="book_1"]');
    assert.deepEqual(await state(), [null, 0, 100, 4, 0, 1, true]);
    console.log(`PASS: autosave ${auto.progress}s; cold resume 22.5s; 60s away unchanged; completed at 45s. Two debits, two pages, one tier-1 book.`);
  } finally {
    if (browser) await browser.close();
    fs.rmSync(profile, { recursive:true, force:true });
  }
})().catch(e => { console.error(e); process.exitCode=1; });
