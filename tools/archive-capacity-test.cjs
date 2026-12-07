// Seed-123 archive: compare the SAME real E pickup in three fresh profiles.
// Use an ample-space control as the payout oracle, not the loot implementation.
const assert = require('node:assert/strict');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

async function trial(browser, free) {
  const ctx = await browser.createBrowserContext();
  try {
    const page = await ctx.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game',{polling:100,timeout:90000});
    await page.goto(url); await ready();
    // Omit fresh=1 on every subsequent navigation, including older builds.
    await page.evaluate(() => { const u=new URL(location.href);u.searchParams.delete('fresh'); history.replaceState(null,'',u); });
    await page.evaluate(free => {
      const inv=window.__game.inventory; inv.remove('rock',inv.size); inv.add('rock',inv.size-free);
      if(inv.slots.filter(id=>id===null).length!==free)throw Error('bad capacity fixture');
    },free);
    let id;
    async function visit(act) {
      return page.evaluate(({id,act})=>{
        const g=window.__game, w=g.world, inv=g.inventory;
        const x=-3346.957676598947, z=3479.248428361575;
        g.input.locked=true; g.creatures.setEnabled(false);
        const stand=(sx,sz)=>{g.player.pos.set(sx,w.heightAt(sx,sz),sz);g.player.vel.set(0,0,0);};
        stand(x,z+2); for(let i=0;i<40;i++)g.update(1/60);
        const o=w.objectsNear(x,z,.2).find(o=>o.type==='milcrate' && o.hp>0);
        if(!id && !o)throw Error('fresh archive crate missing');
        if(o && id && o.id!==id)throw Error('different container');
        id ??= o.id;
        if(act && o){
          let aimed=false;
          for(let i=0;i<16 && !aimed;i++){
            const a=i*Math.PI/8; stand(x+2*Math.cos(a),z+2*Math.sin(a));
            const eye=g.player.eyePosition(new window.__THREE.Vector3());
            const dx=x-eye.x,dz=z-eye.z;
            g.input.yaw=Math.atan2(-dx,-dz);g.input.pitch=Math.atan2(o.y+o.radius*.8*o.scale-eye.y,Math.hypot(dx,dz));
            g.update(1/60);aimed=g.interact.hit?.obj?.id===id;
          }
          if(!aimed)throw Error(`could not target archive ${id}`);
          const random=Math.random; Math.random=()=>.5;
          try { for(const type of ['keydown','keyup']) window.dispatchEvent(new KeyboardEvent(type,{code:'KeyE'})); }
          finally {Math.random=random;}
        }
        const paid={}; for(const it of new Set(inv.slots.filter(Boolean))) if(it!=='rock') paid[it]=inv.count(it);
        return {id,paid,rocks:inv.count('rock'),live:(w.objectById(id)?.hp??0)>0,
          depleted:w.objHp[id]===0};
      },{id,act});
    }
    async function reload(previous){
      await page.evaluate(()=>window.__game.save());await page.reload();await ready();
      const next=await visit(false);assert.deepEqual(next,previous,'reload changed payout or container state');return next;
    }
    const first=await visit(true); id=first.id;await reload(first);
    let retry;
    if(free===0){
      await page.evaluate(()=>window.__game.inventory.remove('rock',1));
      retry=await visit(true);await reload(retry);
    }
    await page.evaluate(()=>{const inv=window.__game.inventory;inv.remove('rock',inv.count('rock')-1);});
    const final=await visit(true);await reload(final);
    assert.deepEqual(await visit(true),final,'already collected archive paid twice');
    console.log(JSON.stringify({free,first,retry,final})); return {first,final};
  } finally {await ctx.close();}
}
(async()=>{
  const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const control=await trial(b,23), full=await trial(b,0), one=await trial(b,1);
    assert.ok(control.first.paid.fragment>=8 && !control.first.live && control.first.depleted,'invalid ample-space control');
    for(const result of [full,one]){
      assert.deepEqual(result.final.paid,control.first.paid,'loot lost or duplicated after making room');
      assert.ok(!result.final.live && result.final.depleted,'fully collected container not depleted');
    }
    console.log('PASS archive salvage conserved through retries and reloads');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
