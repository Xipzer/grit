// Fresh gen-2 east coast. Provision only the launch position, kit and fuel.
// From RMB onwards neither the avatar nor the hull is placed by the test.
const assert = require('node:assert/strict');
const p = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
(async () => {
  const b = await p.launch({executablePath:process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const page=await b.newPage();
    await page.evaluateOnNewDocument(()=>{window.requestAnimationFrame=()=>1;});
    await page.goto(url); await page.waitForFunction('window.__game',{timeout:120000,polling:100});
    const result=await page.evaluate(()=>{
      const g=window.__game, wl=window.__vehicles.WATER_LEVEL;
      const ticks=n=>{for(let i=0;i<n;i++)g.update(1/60);};
      const key=(code,down)=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
      const press=code=>{key(code,true);key(code,false);};
      const hold=(code,n)=>{key(code,true);ticks(n);key(code,false);};
      g.creatures.setEnabled(false);g.input.locked=true;
      g.inventory.add('skiff_kit',1);g.inventory.add('wood',1);
      g.inventory.setSelected(g.inventory.slots.indexOf('skiff_kit'));
      g.player.spawn(2240,wl-.2,0);g.input.yaw=Math.PI/2;g.input.pitch=-.2;
      ticks(1); document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
      window.dispatchEvent(new MouseEvent('mouseup',{button:2}));ticks(1);
      press('KeyE'); const v=g.vehicles.boarded;
      if(v?.kind!=='skiff')throw Error('could not launch and board');
      press('KeyG'); const fuel=v.state.fuel;
      const state=()=>({x:v.state.x,z:v.state.z,depth:wl-g.world.heightAt(v.state.x,v.state.z),fuel:v.state.fuel});
      const start=state(); key('KeyW',true);
      let frames=0;while(!v.state.grounded && frames++<1200)ticks(1);
      if(!v.state.grounded)throw Error('never touched the bank');
      const landed=state();ticks(120);key('KeyW',false);const stopped=state();
      press('KeyE');ticks(30);const dismounted=!g.vehicles.boarded && !v.state.occupants.length;
      press('KeyE');if(g.vehicles.boarded!==v)throw Error('could not reboard same hull');
      // A low dock in the stern's path separates terrain recovery from
      // reverse-through-structure. Same input with and without the dock.
      const id=g.world.placedKey(2213,0);
      g.world.setPlaced({id,type:'foundation',x:2213,y:wl,z:0});
      hold('KeyS',360);const blocked=state();
      g.world.removePlaced(id);
      hold('KeyS',360);
      return {start,landed,secondsToLand:frames/60,stopped,blocked,dismounted,loaded:fuel,after:state(),wood:g.inventory.count('wood')};
    });
    console.log(JSON.stringify(result));
    assert.equal(result.loaded,60);assert.ok(result.dismounted);assert.equal(result.wood,0);
    assert.ok(result.landed.depth>=0 && result.landed.depth<.3);
    assert.ok(Math.abs(result.stopped.x-result.landed.x)<.1,'continued uphill');
    assert.ok(result.blocked.x+2.35<2213,'reversed through dock');
    assert.ok(result.after.x-result.blocked.x>4 && result.after.depth>1,'reverse did not relaunch');
    for (const [a,b] of [[result.stopped,result.blocked],[result.blocked,result.after]])
      assert.ok(Math.abs(a.fuel-b.fuel-6)<.001,'wrong reverse cost');
    console.log('PASS east shelf: powered landing, dismount, blocked and clear reverse');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
