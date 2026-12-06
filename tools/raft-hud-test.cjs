// GRIT_URL=<local preview> node tools/raft-hud-test.cjs <local capture directory> [--before]
// Freeze the clock and stage a swimmer just outside a world raft. From then
// on, use browser keyboard events for approach, board, propulsion and exit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');
const dir = process.argv[2] || '/tmp/opencode/grit-raft-hud';
const before = process.argv.includes('--before');
fs.mkdirSync(dir, {recursive:true});

(async () => {
  const browser = await p.launch({executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const boot = async (extra = '') => {
      await page.goto(url('?menu=0&fresh=1&seed=123&time=12' + extra));
      await page.waitForFunction('!!window.__game', {polling:100, timeout:120000});
      await page.evaluate(() => {
        const g = window.__game;
        g.input.locked = true; // deterministic substitute for browser pointer capture only
        const s = window.__vehicles.raftSites(g.world.seed)[0];
        g.player.pos.set(s.x, window.__vehicles.WATER_LEVEL - 0.25, s.z + 5.4);
        g.player.vel.set(0,0,0);
        g.input.pitch = -0.12; g.input.yaw = 0;
      });
    };
    const step = (n) => page.evaluate(n => {const g = window.__game; for(let i=0;i<n;i++) g.update(1/60); g.render();}, n);
    const board = () => page.evaluate(() => {const el = document.querySelector('#target'); return el.style.display === 'block' && /board/i.test(el.textContent);});
    const helm = () => page.evaluate(() => !!document.querySelector('#raft-helm')?.getClientRects().length);
    const mounted = () => page.evaluate(() => !!window.__game.vehicles.boarded);
    for(const [width,height] of [[1440,810],[640,480]]) {
      await page.setViewport({width,height}); await boot(); await step(2);
      if (!before) assert.equal(await board(),false,'outside boarding radius');
      await page.keyboard.down('w'); await step(30); await page.keyboard.up('w');
      assert(await board(),'board prompt within reach');
      if (!before) {
        await page.evaluate(() => {
          const g = window.__game;
          g.survival.damage(10); g.inventory.add('bandage', 1);
          g.inventory.setSelected(g.inventory.slots.indexOf('bandage'));
        });
        await step(1); assert.equal(await board(), false, 'E treats before boarding');
        await page.keyboard.press('e'); await step(1);
        assert.equal(await mounted(), false);
        assert(await page.evaluate(() => !window.__game.survival.stats.bleeding));
        assert(await board(), 'board cue returns after using last bandage');
      }
      const snap = name => page.screenshot({path:path.join(dir,`${width}-${name}.png`)});
      await snap('board'); await page.keyboard.press('e'); await step(24); assert(await mounted());
      if (!before) { assert(await helm()); assert.equal(await board(),false); }
      const pos = () => page.evaluate(() => {const {x,z,heading}=window.__game.vehicles.boarded.state;return [x,z,heading];});
      const from = await pos(); await page.keyboard.down('w'); await page.keyboard.down('d'); await step(80);
      await page.keyboard.up('d'); await page.keyboard.up('w'); const to = await pos();
      assert(Math.hypot(to[0]-from[0],to[1]-from[1]) > 0.3 && Math.abs(to[2]-from[2]) > 0.05,'paddled and steered');
      await snap('helm'); await page.keyboard.press('e'); await step(1); assert.equal(await mounted(),false); assert.equal(await helm(),false);
      await snap('exit'); await page.keyboard.press('e'); await step(1); assert(await mounted());
      await page.evaluate(() => {const s=window.__game.survival; s.stats.hunger=0; s.damage(999);}); await step(2);
      assert.equal(await mounted(),false); assert.equal(await helm(),false); assert.equal(await board(),false);
      console.log(`PASS ${width}x${height}: approach, board, paddle, steer, exit, reboard, death`);
    }
    if (!before) {
      // A v5 client must discover the server's generator before creating a
      // world. A failed join must show its error, not a local raft or controls.
      await page.goto(url('?menu=0&seed=123&server=ws://127.0.0.1:1'));
      await page.waitForFunction(() => document.querySelector('#load-text')?.textContent.startsWith('Cannot join:'),
        {polling:100, timeout:30000});
      assert(await page.evaluate(() => !window.__game));
      assert.equal(await board(),false); assert.equal(await helm(),false);
      console.log('PASS unsupported network session: neither cue visible');
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
