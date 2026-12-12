// Fresh solo economy replay. The driver knows where streamed resources are;
// movement, raycasts, rock harvest time, drops, building and payment are real.
// Remove fauna to isolate progression from combat; leave survival/decay on.
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

async function replay(beachStart) {
  const g = window.__game, w = g.world, inv = g.inventory, p = g.player.pos;
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const nearby = (x,z,r) => w.objectsNear(x,z,r).filter(o => o.hp > 0);
  const dist = o => Math.hypot(p.x-o.x,p.z-o.z);
  const key = (code,down) => window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
  const tap = code => { key(code,true); key(code,false); };
  const mouse = (button,down) => (down ? document.querySelector('canvas') : window)
    .dispatchEvent(new MouseEvent(down?'mousedown':'mouseup',{button}));
  const progress = {nodes:{}, harvested:{}, milestones:{}, hits:0, steps:0, metres:0, crafts:0};
  const tick = () => {
    const x=p.x,z=p.z,hp=g.survival.stats.health; g.update(.05); progress.steps++;
    const moved = Math.hypot(p.x-x,p.z-z);
    if(moved>=1 && hp<1 && g.survival.stats.health===100 && dist(base)<.01){
      (progress.respawns??=[]).push({sec:+(progress.steps*.05).toFixed(2),x,z});
    } else {check(moved<1,`unexpected displacement ${moved.toFixed(1)}m`);progress.metres+=moved;}
    check(progress.steps<40000,'journey exceeded 2000 simulation seconds');
  };
  const mark = name => { progress.milestones[name] = {sec:+(progress.steps*.05).toFixed(2),metres:Math.round(progress.metres)}; };
  const eye = new window.__THREE.Vector3();
  const aim = (x,y,z) => {
    g.player.eyePosition(eye); g.input.yaw=Math.atan2(eye.x-x,eye.z-z);
    g.input.pitch=Math.atan2(y-eye.y,Math.hypot(x-eye.x,z-eye.z));
  };
  const ground = (x,z) => w.heightAt(x,z);
  check(!g.sandbox && !g.multiplayer && inv.slots.filter(Boolean).join(',')==='rock','not a fresh rock-only survivor');
  // The actual seed-123 start is inland. --beach separately exercises the
  // same survivor from the coastal sand shelf, with one initial placement.
  if(beachStart) g.player.spawn(2148.5,ground(2148.5,.5)+.01,.5);
  const base = {x:p.x,z:p.z};
  g.input.locked=true; g.creatures.setEnabled(false);
  // Fixed randomness for the real per-hit loot rolls, not a fixed yield.
  // Mesh UUIDs and hit particles also consume Math.random. Replay only the
  // harvest stream so changing the meadow cannot reroute an economy test.
  let rng=123; g.interact.harvestRandom=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
  for(let i=0;i<60;i++) tick();

  // Navigation uses W and mouse yaw only. Steer around colliders; abandon an
  // inaccessible node instead of moving the player/model to make a hit pass.
  function walk(to, range) {
    let last=dist(to), stalled=0;
    key('KeyW',true);
    try {
      for(let i=0;i<1500 && dist(to)>range;i++) {
        if (!(i%4)) {
          const yaw=Math.atan2(p.x-to.x,p.z-to.z), obstacles=nearby(p.x,p.z,5);
          let best=-Infinity;
          for(const angle of [0,.45,-.45,.9,-.9,1.4,-1.4]) {
            const a=yaw+angle, dx=-Math.sin(a), dz=-Math.cos(a);
            const nx=p.x+dx*2,nz=p.z+dz*2;
            const clearance=obstacles.filter(o=>o.id!==to.id).reduce((d,o)=>Math.min(d,
              Math.hypot(nx-o.x,nz-o.z)-o.radius*Math.min(1.6,o.scale)),3);
            const score=Math.cos(angle)*2 + Math.min(.5,clearance-.6)*3 - Math.max(0,ground(nx,nz)-p.y-1.1)*3;
            if(score>best){best=score;g.input.yaw=a;}
          }
        }
        tick();
        if(dist(to)<last-.18){last=dist(to);stalled=0;} else if(++stalled>36) return false;
      }
      return dist(to)<=range;
    } finally { key('KeyW',false); }
  }

  function harvest(item, kinds, need) {
    const skipped=new Set(); tap('Digit1');
    while(inv.count(item)<need) {
      const o=nearby(p.x,p.z,220).filter(o=>kinds.includes(o.type)&&!skipped.has(o.id))
        .sort((a,b)=>dist(a)-dist(b)||a.id.localeCompare(b.id))[0];
      check(o,`no reachable ${item}: have ${inv.count(item)}/${need}, skipped ${skipped.size}`);
      skipped.add(o.id);
      if(!walk(o,3.4)) continue;
      const count=inv.count(item),hp=o.hp;
      mouse(0,true);
      for(let i=0;i<220 && o.hp>0;i++) {
        aim(o.x,o.y+o.radius*.8*o.scale,o.z);tick();
        if(g.interact.hit?.obj?.id!==o.id) break;
      }
      mouse(0,false);
      if(o.hp<hp){progress.nodes[o.type]=(progress.nodes[o.type]||0)+1;progress.hits+=hp-o.hp;}
      progress.harvested[item]=(progress.harvested[item]||0)+inv.count(item)-count;
    }
  }
  function craft(id,n=1) {
    tap('KeyQ');
    for(let i=0;i<n;i++) {
      const b=document.querySelector(`button[data-recipe="${id}"]`), before=inv.count(id);
      check(b && !b.disabled,`${id} unavailable: ${inv.slots.map((s,i)=>s&&[s,inv.counts[i]]).filter(Boolean)}`);
      b.click();check(inv.count(id)>before,`${id} click did not deliver`);progress.crafts++;
    }
    tap('KeyQ');
  }
  function equip(id) {
    let i=inv.slots.indexOf(id);check(i>=0,`missing ${id}`);
    if(i>=inv.hotbar){tap('Tab');for(const slot of [i,5]) document.querySelector(`.inv-slot[data-slot="${slot}"]`).click();tap('Tab');i=5;}
    tap(`Digit${i+1}`);check(inv.selectedId()===id,`could not equip ${id}`);
  }
  function build(id,x,y,z) {
    equip(id);aim(x,y,z);mouse(2,true);tick();mouse(2,false);
    const piece=w.placedList().find(q=>q.type===id);
    check(piece,`failed to place ${id}: ${g.interact.hit?.kind} at ${g.interact.hit?.x},${g.interact.hit?.z}; ${document.querySelector('#toasts').textContent.slice(-150)}`);
    return piece;
  }
  harvest('wood',['tree_pine','tree_oak'],300);
  check(walk(base,1),'could not return to base with timber');
  for(const id of ['foundation','wall','roof']) craft(id);
  // Select a real unobstructed patch by the survivor (no synthetic hits).
  const clearCell=()=>{
    for(let i=0;i<32;i++){
      const a=i*Math.PI/16,x=Math.floor(p.x+Math.sin(a)*3)+.5,z=Math.floor(p.z+Math.cos(a)*3)+.5;
      aim(x,ground(x,z),z); tick();const h=g.interact.hit;
      if(h?.kind==='terrain'&&Math.floor(h.x)===Math.floor(x)&&Math.floor(h.z)===Math.floor(z)&&h.y>12.5&&!w.hasAny(Math.floor(x),Math.floor(z),0)) return {x,z};
    }
    throw Error('no buildable cell near camp');
  };
  const site=clearCell(), f=build('foundation',site.x,ground(site.x,site.z),site.z);
  build('wall',f.x+.5,f.y+.1,f.z+.5);
  const roof=build('roof',f.x+.5,f.y+1.5,f.z+.5);check(roof.level===1,'unsupported roof');mark('shelter');
  harvest('wood',['tree_pine','tree_oak'],200);harvest('stone',['stone','boulder'],200);
  check(walk(base,1.5),'could not return to camp with stone');craft('furnace');
  const fs=clearCell();build('furnace',fs.x,ground(fs.x,fs.z),fs.z);mark('furnace');
  craft('campfire');const fire=clearCell();build('campfire',fire.x,ground(fire.x,fire.z),fire.z);
  harvest('metal_ore',['metal'],1); check(walk(base,2),'could not return with first ore');
  craft('metal_fragment');mark('firstSmelt');
  // The roof is structural shelter, not heat. Wait at the player-built fire
  // until sunrise before setting off on the longer workbench run.
  if (!w.nearLitFire(p.x,p.z)) check(walk(fire,2),'could not reach the campfire');
  check(w.nearLitFire(p.x,p.z),'outside campfire warmth before night wait');
  let waited=0;
  while ((g.timeOfDay<.06 || g.timeOfDay>.45 || g.survival.stats.health<98) && waited<12000){tick();waited++;}
  check(g.survival.stats.health>=98 && w.nearLitFire(p.x,p.z),'camp did not restore health');
  progress.fireWaitSeconds=waited*.05;
  harvest('metal_ore',['metal'],99);harvest('wood',['tree_pine','tree_oak'],500);
  check(walk(base,2),'could not return with bench materials');
  // The first single smelt is above. Finish the bench order with the real
  // batch action; each click must credit exactly the ore it spent.
  tap('KeyQ'); progress.smeltClicks=1;
  while(inv.count('metal_fragment')<100) {
    const ore=inv.count('metal_ore'), fragments=inv.count('metal_fragment');
    const b=document.querySelector('button[data-smelt-batch="metal_fragment"]');
    // The per-press cap comes from the button label, never a literal.
    const limit=Number(/Smelt up to (\d+)/.exec(b?.textContent ?? '')?.[1] ?? 0), n=Math.min(limit,ore);
    check(n>0 && b && !b.disabled,'batch smelt unavailable at crafted furnace');
    b.click(); progress.smeltClicks++; progress.crafts++;
    check(inv.count('metal_ore')===ore-n && inv.count('metal_fragment')===fragments+n,'batch ore/fragment balance');
  }
  const benchLimit=Number(/Smelt up to (\d+)/.exec(document.querySelector('button[data-smelt-batch="metal_fragment"]')?.textContent ?? '')?.[1] ?? 0);
  tap('KeyQ'); check(progress.smeltClicks===1+Math.ceil(99/benchLimit),'unexpected click count for first bench');craft('workbench1');
  const ws=clearCell(), bench=build('workbench1',ws.x,ground(ws.x,ws.z),ws.z);mark('workbench');
  aim(bench.x+.5,bench.y+.6,bench.z+.5);tick();tap('KeyE');
  check(g.menus.open==='craft' && /Level 1.*at workbench/.test(document.querySelector('#menu-craft .menu-sub')?.textContent),'E on built bench did not expose tier 1');
  check(!progress.respawns?.length,`route needed a respawn: ${JSON.stringify(progress.respawns)}`);
  return {spawn:base,...progress};
}

(async()=>{
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROME_PATH||`${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    const page=await browser.newPage();
    await page.evaluateOnNewDocument(()=>{window.requestAnimationFrame=()=>1;});
    await page.goto(url);await page.waitForFunction('!!window.__game',{polling:100,timeout:120000});
    console.log('PASS starter journey',JSON.stringify(await page.evaluate(replay,process.argv.includes('--beach'))));
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
