// A two-handed push must own both the rendered hands and the harvest input.
// Same standing tree, one held LMB interval pushing and one after parking.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');
(async () => {
  const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const failures=[];
    for(const gender of ['m','f']) {
      const page=await b.newPage(); await page.setViewport({width:900,height:600});
      await page.evaluateOnNewDocument(()=>{window.requestAnimationFrame=()=>1;});
      await page.goto(url(`?menu=0&seed=123&fresh=1&time=12&gender=${gender}`));
      await page.waitForFunction('window.__game',{polling:100,timeout:120000});
      const shot=async phase=>{if(process.env.CART_SHOTS){await fs.mkdir(process.env.CART_SHOTS,{recursive:true});await page.screenshot({path:`${process.env.CART_SHOTS}/${gender}-${phase}.png`});}};
      const turn=await page.evaluate(()=>{
        const g=window.__game;g.creatures.setEnabled(false);g.input.locked=true;
        const ticks=n=>{while(n--)g.update(1/60);};
        const key=(code,down)=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
        const tap=code=>{key(code,true);key(code,false);};
        g.player.spawn(2148.5,g.world.heightAt(2148.5,.5),.5);g.input.yaw=0;g.input.pitch=-.32;
        g.inventory.add('handcart_kit',1);g.inventory.add('stone_hatchet',1);
        const equip=id=>tap('Digit'+(g.inventory.slots.indexOf(id)+1));
        equip('handcart_kit');ticks(45);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
        window.dispatchEvent(new MouseEvent('mouseup',{button:2})); ticks(1);
        equip('stone_hatchet');ticks(30);tap('KeyH');ticks(15);
        if(!g.carts.pushing)throw Error('H failed to take handles');
        const start=g.carts.serialize()[0];key('KeyW',true);
        for(let i=0;i<60;i++){g.input.yaw=.55*i/59;ticks(1);}key('KeyW',false);ticks(2);g.render();
        const end=g.carts.serialize()[0];return {distance:Math.hypot(start.x-end.x,start.z-end.z),yaw:end.yaw-start.yaw,
          toolVisible:g.character.held?.visible??false,hud:document.querySelector('#target').textContent};
      });
      await shot('push');
      const result=await page.evaluate(()=>{
        const g=window.__game,w=g.world,p=g.player.pos;
        // Grow a real, damageable tree within reach. Never manufacture a hit.
        const x=Math.floor(p.x-4*Math.sin(g.input.yaw)),z=Math.floor(p.z-4*Math.cos(g.input.yaw));
        const id=w.placedKey(x,z);w.setPlaced({id,type:'sapling',x,z,y:w.heightAt(x+.5,z+.5),extra:{grow:1}});
        w.updatePlaced(1/60);const tree=w.objectById('extra:'+id),eye=g.player.eyePosition(new window.__THREE.Vector3());
        g.input.yaw=Math.atan2(eye.x-tree.x,eye.z-tree.z);
        g.input.pitch=Math.atan2(tree.y+.8*tree.radius-eye.y,Math.hypot(tree.x-eye.x,tree.z-eye.z));
        const hold=()=>{
          const hp=tree.hp, wood=g.inventory.count('wood');let swung=false;
          document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:0}));
          for(let i=0;i<28;i++){g.update(1/60);swung ||= g.weapon.swingT>0;}
          window.dispatchEvent(new MouseEvent('mouseup',{button:0}));g.update(1/60);
          return {damage:hp-tree.hp,wood:g.inventory.count('wood')-wood,swung};
        };
        const during=hold();if(!g.carts.pushing)throw Error('click released handles');
        window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyH'}));window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyH'}));
        for(let i=0;i<40;i++)g.update(1/60);const parked=!g.carts.pushing;
        if(g.interact.hit?.obj?.id!==tree.id)throw Error('parked aim missed control tree');
        const after=hold();g.render();return {during,after,parked,selected:g.inventory.selectedId(),toolVisible:g.character.held?.visible??false};
      });await shot('park');await page.close();
      console.log(gender,JSON.stringify({turn,...result}));
      if(!(turn.distance>1 && Math.abs(turn.yaw)>.1 && !turn.toolVisible && result.during.wood===0 && result.during.damage===0 && !result.during.swung && result.parked && result.selected==='stone_hatchet' && result.toolVisible && result.after.damage>0 && result.after.wood>0))failures.push(gender);
    }
    assert.deepEqual(failures,[],'handcart tool ownership');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
