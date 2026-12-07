// H to take/park with a stack selected; measure physical hand contact
// against the rendered handle meshes while walking and turning on each rig.
const p = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');
(async () => {
  const browser = await p.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    for (const gender of ['m', 'f']) {
      const page = await browser.newPage();
      await page.setViewport({width:960,height:540});
      await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
      await page.goto(url('?menu=0&fresh=1&seed=123&time=12&gender=' + gender));
      await page.waitForFunction('window.__game', {polling:100,timeout:120000});
      const result = await page.evaluate(() => {
        const g = window.__game, T = window.__THREE;
        const tick = () => g.update(1/60), check = (ok,s) => { if (!ok) throw Error(s); };
        const key = (code,down) => window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
        const tap = () => { key('KeyH',true); key('KeyH',false); };
        g.input.locked = true; g.creatures.setEnabled(false);
        g.inventory.add('stone',13); g.inventory.setSelected(g.inventory.slots.indexOf('stone'));
        g.input.yaw = -Math.PI/2; g.input.pitch = -0.38;
        for (let i=0;i<60;i++) tick();
        let placed = false;
        for (let z=-15; z<15 && !placed; z+=3) for (let x=2160;x<2180 && !placed;x+=3) {
          g.player.pos.set(x,g.world.heightAt(x,z),z); tick();
          placed=g.carts.deploy(g.player,g.input.yaw);
        }
        check(placed,'no clear cart site');
        // Count real item draw calls, not just the hotbar or visible flag.
        let draws=0;
        g.character.held?.traverse(o=>{if(o.isMesh)o.onAfterRender=()=>draws++;});
        tap(); tick(); g.render();
        const cart=g.carts.pushing?.model; check(cart,'did not take handles');
        const rig=g.cartPose?.rig; check(rig,'missing push rig');
        const start=cart.position.clone(), yaw=cart.rotation.y;
        key('KeyW', true); let peak=0;
        for(let i=0;i<50;i++) {
          if(i>=20) g.input.yaw+=0.011;
          tick(); if (i%10===0 || i===49) g.render(); cart.updateWorldMatrix(true,true);
          for(const side of ['l','r']) peak=Math.max(peak,rig.gripWorld(side,new T.Vector3()).distanceTo(cart.getObjectByName('grip_'+side).getWorldPosition(new T.Vector3())));
        }
        key('KeyW',false); g.render();
        const distance=start.distanceTo(cart.position), turn=Math.abs(cart.rotation.y-yaw);
        check(distance>0.5 && turn>0.18,'no push or turn: '+[distance,turn]);
        check(peak<0.008,'missed handle: '+peak); check(draws===0,'stack rendered during push');
        window.parkCart=()=>{tap();tick();g.render();check(!rig.root.parent && draws>0 && g.character.heldId==='stone' && g.inventory.count('stone')===13,'did not restore stack');};
        return {distance,turn,peak};
      });
      if(process.argv[2]) await page.screenshot({path:process.argv[2]+'-'+gender+'-push.png'});
      await page.evaluate(()=>window.parkCart());
      if(process.argv[2]) await page.screenshot({path:process.argv[2]+'-'+gender+'-park.png'});
      console.log('PASS take/walk/turn/park',gender,result); await page.close();
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
