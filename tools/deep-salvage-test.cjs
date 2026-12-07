// Seed only the expedition kit and departure position. Drive, dive, use the
// cache, swim back and reboard through the real game input/simulation paths.
const assert = require('node:assert/strict');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&seed=123&time=12');

(async () => {
  const browser = await pp.launch({ executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args:['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.captureFrame = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game',{polling:100,timeout:90000});
    await page.goto(url); await ready();
    const tick = n => page.evaluate(n => { for(let i=0;i<n;i++) window.__game.update(1/60); },n);
    const note = () => page.$eval('#survey-note',el=>el.textContent);
    const aid = () => page.$eval('#dive-aid',el=>el.textContent);
    // Optional review frames of this trip, taken before the next input.
    const shot = async phase => {
      const dir = process.env.SALVAGE_SHOTS;
      if (!dir) return;
      require('node:fs').mkdirSync(dir,{recursive:true});
      for (const [width,height] of [[480,640],[1440,810]]) {
        await page.setViewport({width,height});
        await page.evaluate(()=>new Promise(resolve=>window.captureFrame(()=>{window.__game.render(); resolve();})));
        await page.screenshot({path:`${dir}/${width}-${phase}.png`});
      }
    };
    const site = await page.evaluate(() => {
      const g=window.__game, s=g.world.diveSite, r=Math.hypot(s.x,s.z), dx=s.x/r, dz=s.z/r;
      g.input.locked=true;
      g.player.spawn(s.x-39*dx,12,s.z-39*dz); g.input.yaw=Math.atan2(-dx,-dz);
      g.inventory.add('wood',1); g.inventory.add('skiff_kit',1); g.inventory.setSelected(2);
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
      window.dispatchEvent(new MouseEvent('mouseup',{button:2}));
      return s;
    });
    assert(site.y<=0,'cache must require a dive'); await tick(1);
    await page.keyboard.press('e'); await tick(25); await page.keyboard.press('g');
    await page.keyboard.down('w'); await tick(530); await page.keyboard.up('w'); await tick(5);
    const approach=await page.evaluate(()=>{
      const g=window.__game,s=g.world.diveSite,v=g.vehicles.boarded;
      return { kind:v?.state.kind, distance:v && Math.hypot(v.state.x-s.x,v.state.z-s.z), marker:!!g.world.getChunk(s.cx,s.cz)?.group.getObjectByName('salvage-spar') };
    });
    assert(approach.kind==='skiff' && approach.marker && approach.distance>=2.9 && approach.distance<=4,JSON.stringify(approach));
    assert.match(await note(), /Survey buoy.*line down/); await shot('helm');
    assert.equal(await aid(), '');
    const helmText = await page.$eval('#raft-helm', el => el.textContent);
    assert.match(helmText, /Drive/); assert.match(helmText, /Steer/); assert.match(helmText, /Exit/);
    await page.keyboard.press('e');
    await tick(1); assert.match(await note(), /line down/); await shot('water');
    // Swim towards the descent line. Stop alongside the cache, not inside it.
    await page.evaluate(()=>{
      const g=window.__game,s=g.world.diveSite;
      for(let i=0;i<560;i++) {
        const p=g.player.pos, dx=s.x-p.x,dz=s.z-p.z;
        g.input.yaw=Math.atan2(-dx,-dz); g.input.pitch=Math.atan2(s.y+0.6-p.y-g.player.eyeHeight,Math.hypot(dx,dz));
        if(Math.hypot(dx,dz)>1.7) g.input.keys.add('KeyW'); else g.input.keys.delete('KeyW');
        g.update(1/60);
      }
      g.input.keys.delete('KeyW');
    });
    assert.deepEqual(await page.evaluate(()=>[window.__game.player.inWater,window.__game.interact.target?.name]),[true,'Sunken survey cache']);
    assert.match(await aid(), /DEPTH \d+\.\d M · CACHE \d+ M [▲◤◀◣▼◢▶◥] · BED \d+ M/);
    // Combat dive: the cache is guarded. Let the piranha engage, then beat it
    // with the real semi-auto weapon path (mouse events + g.update).
    await page.waitForFunction(()=>window.__game.creatures.protos.has('piranha'),{timeout:60000});
    const fight=await page.evaluate(()=>{
      const g=window.__game,s=g.world.diveSite,DT=1/60,canvas=document.querySelector('canvas');
      const live=()=>[...g.creatures.live.values()].find(l=>l.c.species.id==='piranha'&&l.c.state!=='dead'&&Math.hypot(l.c.group.position.x-s.x,l.c.group.position.z-s.z)<20);
      let guard=null; for(let i=0;i<600&&!guard;i++){g.update(DT);guard=live();}
      if(!guard) return {ok:false,why:'no guard'};
      g.inventory.add('pistol',1); g.inventory.add('ammo_9',20);
      g.inventory.setSelected(g.inventory.slots.indexOf('pistol')); g.weapon.set('pistol');
      g.survival.stats.health=100;
      const stand=()=>{const l=live();if(!l)return null;const p=l.c.group.position;
        g.player.pos.set(p.x+1.5,p.y-0.6,p.z);g.player.vel.set(0,0,0);
        const ex=g.player.pos.x,ey=g.player.pos.y+g.player.eyeHeight,ez=g.player.pos.z;
        const dx=p.x-ex,dy=p.y-ey,dz=p.z-ez,d=Math.hypot(dx,dy,dz);
        g.input.yaw=Math.atan2(-dx,-dz);g.input.pitch=Math.asin(dy/d);return l;};
      let attacked=false;
      for(let i=0;i<240&&!attacked;i++){if(!stand())break;g.update(DT);if(g.survival.stats.health<100)attacked=true;}
      let shots=0;
      for(let i=0;i<8&&live();i++){
        if(!stand())break;
        canvas.dispatchEvent(new MouseEvent('mousedown',{button:0}));g.update(DT);shots++;
        window.dispatchEvent(new MouseEvent('mouseup',{button:0}));
        for(let k=0;k<14;k++)g.update(DT);
      }
      return {ok:attacked&&!live()&&g.survival.stats.health>0,attacked,killed:!live(),shots,hp:g.survival.stats.health};
    });
    assert(fight.ok,JSON.stringify(fight));
    await shot('combat');
    // Back alongside the cache for the loot phases (the fight moved us).
    await page.evaluate(()=>{const g=window.__game,s=g.world.diveSite;
      g.player.pos.set(s.x-1.7,s.y+0.4,s.z);g.player.vel.set(0,0,0);
      g.input.yaw=-Math.PI/2;
      g.input.pitch=Math.atan2(s.y+0.6-(g.player.pos.y+g.player.eyeHeight),1.7);
      for(let i=0;i<3;i++)g.update(1/60);});
    assert.equal(await page.evaluate(()=>window.__game.interact.target?.name),'Sunken survey cache');
    await shot('cache');
    // Leave exactly one unit of scrap capacity; E cannot lose the rest.
    await page.evaluate(()=>{ const g=window.__game,i=g.inventory;i.add('scrap',499);i.add('rock',i.size); });
    await page.keyboard.press('e'); await tick(1);
    assert.deepEqual(await page.evaluate(()=>[window.__game.inventory.count('scrap'), window.__game.interact.target?.hint]),[500,'Loot remains · E to collect']);
    assert.equal(await note(),''); await shot('partial');
    await page.evaluate(()=>window.__game.inventory.remove('rock',12)); await page.keyboard.press('e'); await tick(1);
    const readLoot=()=>page.evaluate(()=>{const i=window.__game.inventory;return [i.count('fragment'),i.count('scrap'),i.serialize()];});
    const bag=await readLoot(); assert(bag[0]>=8 && bag[1]>=104);
    assert.match(await note(),/Cache emptied/); await shot('emptied');
    await page.keyboard.down(' ');
    const surfaced=await page.evaluate(()=>{
      const g=window.__game,v=g.vehicles.list.find(v=>v.state.kind==='skiff');
      for (let i=0;i<600;i++) {
        const dx=v.state.x-g.player.pos.x,dz=v.state.z-g.player.pos.z;
        g.input.yaw=Math.atan2(-dx,-dz); g.input.pitch=0;
        if(Math.hypot(dx,dz)>2.25) g.input.keys.add('KeyW'); else g.input.keys.delete('KeyW');
        g.update(1/60);
        if(g.player.pos.y>11.8) break;
      }
      g.input.keys.delete('KeyW');return g.player.pos.y;
    });
    assert(surfaced>11.8); await page.keyboard.up(' '); await page.keyboard.press('e'); await tick(30);
    assert.equal(await page.evaluate(()=>window.__game.vehicles.boarded?.state.kind),'skiff');
    await page.reload(); await ready(); await tick(30);
    assert.deepEqual(await readLoot(),bag);
    const loaded=await page.evaluate(()=>{const g=window.__game,s=g.world.diveSite;return [g.vehicles.boarded?.state.kind,s.id,g.world.objHp[s.id],!!g.world.objectById(s.id),!!g.world.getChunk(s.cx,s.cz)];});
    assert.deepEqual(loaded,['skiff',site.id,0,false,true]);
    await page.evaluate(()=>{window.__game.input.locked=true;}); await tick(1);
    assert.match(await note(),/Cache emptied/); await shot('return');
    await page.evaluate(()=>{const g=window.__game,d=JSON.parse(localStorage.getItem(g.saveKey));d.generationVersion=1;localStorage.setItem(g.saveKey,JSON.stringify(d));});
    // Use a fresh page so the previous game's unload save cannot overwrite the fixture.
    const legacy=await browser.newPage(); await legacy.goto(url); await legacy.waitForFunction('!!window.__game');
    assert.equal(await legacy.evaluate(()=>window.__game.world.diveSite),null);
    assert.equal(await legacy.evaluate(()=>window.__dive.guard(window.__game.seed)),null);
    console.log(`PASS: skiff stopped ${approach.distance.toFixed(1)}m from survey spar, dived ${(12-site.y).toFixed(1)}m, guard engaged and was killed with the pistol (${fight.shots} shots, ${fight.hp.toFixed(0)} HP left), cleared cache, resurfaced and reboarded. Reload: same hull, same bag, empty site. Generation 1 clear.`);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
