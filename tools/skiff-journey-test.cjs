// Production solo craft -> deploy -> service -> drive -> reload journey.
// Optional output directory for local screenshots of each helm state.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.setViewport({ width: 1000, height: 640 });
    const ready = () => page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    const tick = n => page.evaluate(n => { const g = window.__game; for (let i=0;i<n;i++) g.update(1/60); g.render(); }, n);
    const snap = async name => {
      if (!process.argv[2]) return;
      fs.mkdirSync(process.argv[2], {recursive:true});
      await page.screenshot({path: `${process.argv[2]}/${name}.png`});
    };
    const read = () => page.evaluate(() => {
      const g = window.__game, v = g.vehicles.boarded;
      return { state: v?.state, wood: g.inventory.count('wood'), label: document.querySelector('#raft-helm').textContent,
        kits: g.inventory.count('skiff_kit'), fleet: g.vehicles.list.map(v => v.id) };
    });
    await page.goto(url('?menu=0&seed=123&fresh=1&time=12')); await ready();
    await page.evaluate(() => {
      const g = window.__game; g.creatures.setEnabled(false); g.input.locked = true;
      // Fund generously: the recipe cost is rebalanced independently.
      g.inventory.add('wood',200); g.inventory.add('metal_fragment',100); g.inventory.add('scrap',20);
    });
    await page.keyboard.press('q'); await page.click('[data-recipe="skiff_kit"]'); await page.keyboard.press('q');
    assert.equal((await read()).kits,1); assert((await read()).wood < 200);
    try { await page.waitForFunction('document.pointerLockElement', { polling: 100, timeout: 1500 }); }
    catch { await page.evaluate(() => document.querySelector('#overlay').classList.remove('hidden')); await page.click('#overlay'); }
    await page.waitForFunction('document.pointerLockElement && document.querySelector("#overlay").classList.contains("hidden")', { polling: 100 });
    await page.evaluate(() => { const g=window.__game; g.inventory.setSelected(g.inventory.slots.indexOf('skiff_kit')); });
    const deploy = async () => { await page.evaluate(() => {
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
      window.dispatchEvent(new MouseEvent('mouseup',{button:2}));
    }); await tick(1); };
    await deploy(); assert.equal((await read()).kits,1,'dry launch spent kit');
    // Start at the east shelf and follow the cue into the shallows. Do not
    // ask the placement algorithm for a test site: read the player's HUD.
    await page.evaluate(() => { const g=window.__game; g.player.pos.set(2207,g.world.heightAt(2207,0),0); g.player.vel.set(0,0,0); g.input.yaw=-Math.PI/2; });
    await tick(1);
    const cue = () => page.$eval('#build-tag', el => el.style.display === 'none' ? '' : el.querySelector('.bt-state').textContent);
    assert.equal(await cue(),'Aim towards deeper water');
    await deploy(); assert.equal((await read()).kits,1);
    await page.keyboard.down('w');
    for (let i=0; i<20 && await cue() !== 'Launch'; i++) await tick(10);
    await page.keyboard.up('w'); assert.equal(await cue(),'Launch');
    // Keep the kit for the dock obstruction check below.
    await page.evaluate(() => { const g=window.__game; g.player.pos.set(4000,11.9,4000); g.player.vel.set(0,0,0); g.input.yaw=0; g.input.pitch=-0.3; });
    await page.evaluate(() => window.__game.world.setPlaced({id:'fixture:dock', type:'foundation', x:4001, z:3996, y:12}));
    await tick(1); assert.equal(await cue(),'Move clear of structures');
    await deploy(); assert.equal((await read()).kits,1,'dock clipping the gunwale spent kit');
    await page.evaluate(() => window.__game.world.removePlaced('fixture:dock'));
    await tick(1); assert.equal(await cue(),'Launch');
    await deploy(); assert.equal((await read()).kits,0); await snap('launch');
    await page.keyboard.press('e'); await tick(30); const empty = await read(); assert.equal(empty.state.kind,'skiff');
    assert.match(empty.label,/Tank empty/); await snap('empty');
    await page.keyboard.down('w'); await tick(120); await page.keyboard.up('w'); assert.deepEqual((await read()).state,empty.state);
    await page.keyboard.press('g'); await tick(1); assert.equal((await read()).state.fuel,60);
    await page.keyboard.down('w'); await tick(300); await page.keyboard.up('w'); const cruise=await read();
    const distance=empty.state.z-cruise.state.z; assert(distance>25); assert(Math.abs(cruise.state.fuel-55)<1e-6); await snap('underway');
    const woodUnderway=(await read()).wood;
    await page.keyboard.press('g'); assert.equal((await read()).wood,woodUnderway,'refuelling under way');
    await tick(420); const stopped=await read(); assert(Math.abs(stopped.state.vz)<0.4); assert.equal(stopped.state.fuel,cruise.state.fuel);
    await page.keyboard.press('g'); await tick(1); const serviced=await read(); assert.equal(serviced.wood,woodUnderway-1); assert(Math.abs(serviced.state.fuel-115)<1e-6); await snap('refuelled');
    const payload=await page.evaluate(() => { const g=window.__game; g.save(); return JSON.parse(localStorage.getItem('grit-save-v1')).vehicles; });
    assert.deepEqual(payload.hulls.find(h => h.state.kind==='skiff').state,serviced.state);
    await page.reload(); await ready(); const restored=await read(); assert.deepEqual(restored.state,serviced.state); assert.equal(restored.wood,serviced.wood);
    assert.deepEqual(restored.fleet,serviced.fleet); assert.deepEqual(errors,[]);
    console.log(`PASS craft/launch/empty/drive/coast/refuel/reload: ${distance.toFixed(2)} m in 5s, ${(-cruise.state.vz).toFixed(2)} m/s, ${serviced.state.fuel.toFixed(1)}s restored`);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
