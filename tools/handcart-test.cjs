// Production-page transaction: only the initial materials, shoreline spawn,
// wall and inventory congestion are fixtures. Drive the cart with real keys.
const assert = require('node:assert/strict');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await p.launch({executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{window.requestAnimationFrame=()=>1;});
    await page.goto(url('?menu=0&fresh=1&seed=123&time=12'));
    const ready=()=>page.waitForFunction('!!window.__game',{polling:100,timeout:120000});
    await ready();
    const step=n=>page.evaluate(n=>{const g=window.__game;for(let i=0;i<n;i++)g.update(1/60);g.render();},n);
    const read=()=>page.evaluate(()=>{const g=window.__game;return {rows:g.carts.serialize(), pushing:!!g.carts.pushing,
      kit:g.inventory.count('handcart_kit'),wood:g.inventory.count('wood'),metal:g.inventory.count('metal_fragment'),
      stone:g.inventory.count('stone'),slots:g.inventory.serialize()};});
    const key=code=>page.keyboard.press(code);
    await page.evaluate(()=>{const g=window.__game;g.creatures.setEnabled(false);g.input.locked=true;
      g.inventory.add('wood',60);g.inventory.add('metal_fragment',10);g.inventory.add('stone',37);
      g.player.pos.set(2190,g.world.heightAt(2190,0),0);g.input.yaw=-Math.PI/2;g.input.pitch=-0.4;
    });
    await step(65);
    // Find an unwooded transect on the natural eastern shore, looking seaward.
    await page.evaluate(()=>{const g=window.__game;for(let z=-45;z<=45;z++)for(let x=2150;x<2250;x++){
      if(g.world.heightAt(x+15,z)>12.5 || g.world.heightAt(x+14,z)<12.6)continue;
      let ok=true;for(let i=0;i<15 && ok;i+=0.5){if(g.world.heightAt(x+i,z)<12.6 || g.world.objectsNear(x+i,z,3).some(o=>Math.hypot(o.x-x-i,o.z-z)<1.5+o.radius*o.scale))ok=false;}
      if(ok){g.player.pos.set(x,g.world.heightAt(x,z),z);g.player.vel.set(0,0,0);return;}
    }throw Error('no clear beach transect');});
    await step(2);
    await key('q'); await page.click('[data-recipe="handcart_kit"]'); await key('q');
    const paid=await read();assert.equal(paid.kit,1);assert.equal(paid.wood,0);assert.equal(paid.metal,0);
    try { await page.waitForFunction('document.pointerLockElement', { polling: 100, timeout: 1500 }); }
    catch { await page.evaluate(() => document.querySelector('#overlay').classList.remove('hidden')); await page.click('#overlay'); }
    await page.waitForFunction('document.pointerLockElement',{polling:100});
    await page.evaluate(()=>{const g=window.__game;g.input.yaw=-Math.PI/2;g.inventory.setSelected(g.inventory.slots.indexOf('handcart_kit'));});
    await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});await step(2);
    const empty=await read();assert.equal(empty.kit,0);assert.equal(empty.rows.length,1);
    await page.evaluate(()=>{const g=window.__game;g.inventory.setSelected(g.inventory.slots.indexOf('stone'));});
    await key('g'); const loaded=await read();assert.equal(loaded.stone,0);assert.deepEqual(loaded.rows[0].cargo,{id:'stone',count:37});
    await key('h'); assert((await read()).pushing);
    // Put a wall squarely across the cart's path.
    const wallX=await page.evaluate(()=>{const g=window.__game,c=g.carts.serialize()[0],x=Math.floor(c.x)+4,z=Math.floor(c.z);
      g.world.setPlaced({id:'cart-test-wall',type:'wall',x,z,y:g.world.heightAt(x,z)});return x;});
    await page.keyboard.down('w'); await step(120);const wall=(await read()).rows[0];
    assert(wall.x>empty.rows[0].x+1 && wall.x+1.3<=wallX,JSON.stringify({start:empty.rows[0],wall,wallX}));
    await page.evaluate(()=>window.__game.world.removePlaced('cart-test-wall'));
    await step(180); const shore=(await read()).rows[0];await step(60);
    assert.deepEqual((await read()).rows[0],shore);assert(shore.x>wall.x+3);
    const minBed=await page.evaluate(()=>{const g=window.__game,c=g.carts.serialize()[0];return Math.min(...[-1.32,0,1.32].flatMap(dx=>[-1.32,0,1.32].map(dz=>g.world.heightAt(c.x+dx,c.z+dz)-window.__vehicles.WATER_LEVEL)));});
    assert(minBed>=0.65 && minBed<0.8);await page.keyboard.up('w');await key('h');assert(!(await read()).pushing);
    if(process.argv[2]){await step(1);await page.screenshot({path:process.argv[2]});}
    await page.evaluate(()=>window.__game.save());await page.reload();await ready();
    const parked=await read();assert.deepEqual(parked.rows,[shore]);assert.equal(parked.stone,0);assert(!parked.pushing);
    await page.evaluate(()=>{const g=window.__game,c=g.carts.serialize()[0];g.player.pos.set(c.x-2,g.world.heightAt(c.x-2,c.z),c.z);
      g.input.yaw=-Math.PI/2;g.input.locked=true;g.inventory.add('stone',80);g.inventory.add('wood',g.inventory.size*500);});await step(3);
    const full=await read();await key('g');assert.deepEqual(await read(),full,'partial fit mutated cart or bag');
    await page.evaluate(()=>window.__game.inventory.remove('wood',500));await key('g');
    const unpacked=await read();assert.equal(unpacked.stone-full.stone,37);assert.equal(unpacked.rows[0].cargo,null);
    assert.deepEqual(errors,[]);
    console.log(`PASS 60 wood + 10 metal -> one cart; 37 stone loaded, ${(shore.x-empty.rows[0].x).toFixed(2)} m pushed, wall clearance ${(wallX-wall.x).toFixed(2)} m, shore clearance ${minBed.toFixed(2)} m; parked reload, partial fit refused, 37 unloaded`);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
