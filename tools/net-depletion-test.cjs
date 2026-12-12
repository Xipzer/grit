// Two isolated Chromium profiles and a real loopback GameServer. Alice empties
// a loot container; Bob's world must hide it, a stale local depletion must be
// drawn again on reconnect, and a server refill must redraw the same instance.
// Only the fixture moves players and shortens the refill timer.
const assert = require('node:assert/strict');
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const { listen } = require('./raft-test-server.cjs');
const preview = require('./preview-url.cjs');
const until = (p, fn, ...args) => p.waitForFunction(fn, { polling:50, timeout:20000 }, ...args);

(async () => {
  const browser = await puppeteer.launch({headless:true,executablePath:process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  const {game,server,tick} = await listen(123);
  const {containerTypeOf,CONTAINER_RESPAWN_CLEARANCE} = await import('../src/net/sim/SimWorld.ts');
  const clock = setInterval(tick,50);
  const problems=[];
  async function join(name) {
    const ctx=await browser.createBrowserContext(), p=await ctx.newPage();
    p.on('pageerror', e=>problems.push(e.message));
    await p.setViewport({width:800,height:600});
    await p.goto(preview(`?menu=0&fresh=1&seed=123&name=${name}&server=ws://127.0.0.1:${server.address().port}`));
    await p.waitForFunction('window.__game?.multiplayer?.net.lastSnapshot?.tick > 0',{polling:100,timeout:90000});
    const id=await p.evaluate(()=>{
      window.__game.render=()=>{};
      const m=window.__game.multiplayer, old=m.onEvent.bind(m);
      window.syncs=0;
      m.onEvent=e=>{ if(e.type==='depletedSync') window.syncs++; return old(e); };
      return m.net.playerId;
    });
    return {p,player:game.sim.players.get(id)};
  }
  // The drawn transform of one object, or null when it is not loaded.
  const drawn = (p,id) => p.evaluate(id=>{
    const o=window.__game.world.objectById(id);
    if(!o||!o.hide||o.inst<0) return null;
    return {hp:o.hp,saved:window.__game.world.objHp[id],
      m:o.hide.map(im=>Array.from(im.instanceMatrix.array.slice(o.inst*16,o.inst*16+16)))};
  },id);
  const place = (pl,x,z) => Object.assign(pl.ms,{x,z,vx:0,vz:0});
  // A hidden instance is a zero-scale matrix (only the w row stays 1).
  const zero = (m) => m.slice(0,12).every(v=>v===0);
  try {
    const a=await join('Alice'), b=await join('Bob');
    // Two loot containers near spawn: one to empty, one to fake a stale save.
    const sx=a.player.ms.x, sz=a.player.ms.z, boxes=[];
    for(let r=0;r<=3 && boxes.length<2;r++) for(let i=-r;i<=r;i++) for(let j=-r;j<=r;j++) {
      if(Math.max(Math.abs(i),Math.abs(j))!==r) continue;
      for(const o of game.sim.world.chunkObjects(Math.floor(sx/64)+i,Math.floor(sz/64)+j))
        if(containerTypeOf(o.id) && o.id.split(':')[2]!=='milcrate' && boxes.length<2) boxes.push(o);
    }
    assert.equal(boxes.length,2,'two loot containers near spawn');
    const [box,other]=boxes;
    console.log('containers',box.id,other.id);
    place(a.player,box.x+1,box.z); place(b.player,box.x-2,box.z);
    for(const c of [a,b]) await until(c.p,(id,o)=>{const w=window.__game.world;
      return w.objectById(id)?.hp>0 && w.objectById(o)?.hp>0;},box.id,other.id);
    const shown=await drawn(b.p,box.id);
    assert.ok(shown.m[0].some(v=>v!==0),'Bob draws the full container');

    // Alice's client sends the same action its E key sends.
    await a.p.evaluate(id=>window.__game.multiplayer.net.sendAction('openContainer',{id,openedWithE:true}),box.id);
    await until(b.p,id=>window.__game.world.objectById(id)?.hp===0,box.id);
    const gone=await drawn(b.p,box.id);
    assert.equal(gone.saved,0);
    assert.ok(gone.m.every(zero),'Bob no longer draws it '+JSON.stringify(gone));
    // hp 0 is what the shared movement collider and solo use for "gone".
    console.log('Bob: emptied container hidden, hp 0');

    // A stale local save hides a container the server still has. Reconnect:
    // the join sync draws it again and keeps the emptied one hidden.
    const before=await drawn(b.p,other.id);
    await b.p.evaluate(id=>window.__game.world.depleteById(id),other.id);
    assert.equal((await drawn(b.p,other.id)).hp,0);
    const syncs=await b.p.evaluate(()=>{const n=window.__game.multiplayer.net;n.close();n.connect();return window.syncs;});
    await until(b.p,k=>window.syncs>k,syncs);
    // A resumed session may get a new server player; keep it beside the boxes.
    const bp=game.sim.players.get(await b.p.evaluate(()=>window.__game.multiplayer.net.playerId));
    place(bp,box.x-2,box.z);
    await until(b.p,o=>window.__game.world.objectById(o)?.hp>0,other.id);
    const back=await drawn(b.p,other.id), still=await drawn(b.p,box.id);
    assert.equal(back.saved,undefined);
    assert.deepEqual(back.m,before.m,'stale container redrawn with its own transform');
    assert.ok(still.m.every(zero) && still.saved===0,'emptied container stays hidden after the sync');
    console.log('Bob reconnect: stale depletion redrawn, server depletion kept');

    // Refill: both walk clear of the 24 m rule, the timer comes due, and Bob
    // draws the same instance as before it was emptied.
    place(a.player,box.x+CONTAINER_RESPAWN_CLEARANCE+4,box.z); place(bp,box.x+CONTAINER_RESPAWN_CLEARANCE+4,box.z+1);
    game.sim.world.containerRespawns.set(box.id,0.1);
    await until(b.p,id=>window.__game.world.objectById(id)?.hp>0,box.id);
    const refilled=await drawn(b.p,box.id);
    assert.equal(refilled.saved,undefined);
    assert.deepEqual(refilled.m,shown.m,'refilled container redrawn with its own transform');
    console.log('Bob: refilled container redrawn');
    assert.deepEqual(problems,[]);
    console.log('PASS: depletion reaches other clients, the join sync corrects a stale save, refills redraw');
  } finally {clearInterval(clock);await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
