// Load the original save produced by fa00bd2, then repeat in an isolated
// empty browser profile at the same seed. Never mutate the fixture on disk.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const P = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&seed=123');
const raw = fs.readFileSync(require.resolve('./fixtures/fa00bd2-coast.json'), 'utf8');

(async () => {
  const browser = await P.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    for (const version of [1, 2]) {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.evaluateOnNewDocument((fixture) => {
        window.requestAnimationFrame = () => 1;
        if (fixture && !sessionStorage.initialized) {
          localStorage.setItem('grit-save-v1', fixture);
          sessionStorage.initialized = '1';
        }
      }, version === 1 ? raw : null);
      for (let launch = 0; launch < 2; launch++) {
        await page.goto(url);
        await page.waitForFunction('window.__game', {timeout:120000, polling:100});
        const result = await page.evaluate(({version,launch}) => {
          const g = window.__game, w = g.world;
          const x = version === 1 ? 2224 : 2154, rx = version === 1 ? 2136.5 : 2240.5;
          const y = w.heightAt(x+.5,.5);
          if (version === 2 && !launch) {
            g.input.locked = true;
            g.player.pos.set(x-2,y,0);
            g.inventory.add('foundation',1);
            g.inventory.selected = g.inventory.slots.indexOf('foundation');
            g.interact.hit = {kind:'terrain', x:x+.5, y, z:.5, nx:0, ny:1, nz:0, dist:3};
            g.interact.place();
            g.vehicles.spawnRaft(rx,.5,0);
          }
          g.vehicles.update(1/60,{steer:0,throttle:0});
          const hull = g.vehicles.serialize().hulls.find(h => h.state.x === rx && h.state.z === .5);
          const incoming = localStorage.getItem('grit-save-v1');
          g.save();
          return { incoming, stored:JSON.parse(localStorage.getItem('grit-save-v1')).generationVersion,
            ground:y, base:w.placedAt(x,0,0,-1)?.y, depth:12-w.heightAt(rx,.5), grounded:hull?.state.grounded,
            oldCell:w.heightAt(2224.5,.5), bridges:window.__worldgen.worldFor(123).bridges.length };
        }, {version,launch});
        const {incoming,...metrics} = result;
        if (!launch) assert.equal(incoming,version === 1 ? raw : null);
        assert.equal(metrics.stored,version);
        assert.equal(metrics.ground,metrics.base);
        assert.equal(metrics.grounded,false);
        assert.ok(metrics.depth > 0.6);
        assert.equal(metrics.bridges,version === 1 ? 0 : 4);
        assert.ok(Math.abs(metrics.oldCell-(version === 1 ? 12.542672253 : 8.556481338)) < 1e-8);
        console.log({version,launch,...metrics});
      }
      await ctx.close();
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
