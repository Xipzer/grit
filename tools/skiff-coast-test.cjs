// Beach a fuelled skiff on the seed-123 east shelf, save it against the
// bank and reverse out with the real helm controls, with and without a dock.
const assert = require('node:assert/strict');
const p = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    const step = n => page.evaluate(n => { for (let i=0;i<n;i++) window.__game.update(1/60); }, n);
    const read = () => page.evaluate(() => {
      const g=window.__game, v=g.vehicles.boarded;
      return {id:v.id, ...v.state, depth:window.__vehicles.WATER_LEVEL-g.world.heightAt(v.state.x,v.state.z)};
    });
    for (const dock of [false,true]) {
      await page.goto(url('?menu=0&fresh=1&seed=123')); await ready();
      await page.evaluate(() => {
        const g=window.__game; g.creatures.setEnabled(false); g.input.locked=true;
        g.inventory.add('wood',1); g.inventory.add('skiff_kit',1);
        g.inventory.setSelected(g.inventory.slots.indexOf('skiff_kit'));
        g.player.pos.set(2230,11.9,0); g.player.vel.set(0,0,0); g.input.yaw=Math.PI/2;
        document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
        window.dispatchEvent(new MouseEvent('mouseup',{button:2}));
      });
      await step(1); await page.keyboard.press('e'); await step(30); await page.keyboard.press('g');
      assert.equal((await read()).fuel,60);
      await page.keyboard.down('w'); await step(480); await page.keyboard.up('w');
      const landed=await read(); assert(landed.grounded && landed.depth > 0 && landed.depth < .18);
      if (dock) await page.evaluate(x => window.__game.world.setPlaced({id:'dock-test', type:'foundation', x:Math.ceil(x+3.5), y:12,z:0}), landed.x);
      await page.evaluate(() => window.__game.save()); await page.reload(); await ready();
      assert.deepEqual(await read(),landed);
      await page.evaluate(() => { window.__game.input.locked=true; window.__game.creatures.setEnabled(false); });
      await page.keyboard.down('s'); await step(360); await page.keyboard.up('s');
      const out=await read(), delta=out.x-landed.x;
      console.log(JSON.stringify({dock,landX:landed.x,landingDepth:landed.depth,reverseMetres:delta,depth:out.depth,fuelSpent:landed.fuel-out.fuel}));
      assert(Math.abs(landed.fuel-out.fuel-6)<1e-6);
      if (!dock) assert(delta>10 && out.depth>1);
      else {
        assert(out.x+2.35<=Math.ceil(landed.x+3.5),'stern went through dock');
        await page.evaluate(() => window.__game.world.removePlaced('dock-test'));
        await page.keyboard.down('s'); await step(360); await page.keyboard.up('s');
        assert((await read()).depth>1,'did not recover when dock was cleared');
      }
    }
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
