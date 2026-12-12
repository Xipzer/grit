// Two isolated Chromium profiles, real Q menus and real loopback GameServer.
// Only the fixture provisions inventory and moves players at the range boundary.
const assert = require('node:assert/strict');
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const { listen } = require('./raft-test-server.cjs');
const preview = require('./preview-url.cjs');
const until = (p, fn, ...args) => p.waitForFunction(fn, { polling:50, timeout:12000 }, ...args);

(async () => {
  const browser = await puppeteer.launch({headless:true,executablePath:process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  const {game,server,tick} = await listen(123);
  const {addItem} = await import('../src/net/sim/SimPlayer.ts');
  const {SMELT_BATCH_LIMIT} = await import('../src/game/recipes.ts');
  // One single press, one full batch press, then 2 ore for the 8 m boundary.
  const ORE=1+SMELT_BATCH_LIMIT+2;
  let clock = setInterval(tick,50);
  const row = '.recipe[data-item="metal_fragment"]';
  const problems=[];
  async function join(name) {
    const ctx=await browser.createBrowserContext(), p=await ctx.newPage();
    p.on('pageerror', e=>problems.push(e.message));
    await p.setViewport({width:960,height:640});
    await p.goto(preview(`?menu=0&fresh=1&seed=123&name=${name}&server=ws://127.0.0.1:${server.address().port}`));
    await p.waitForFunction('window.__game?.multiplayer?.net.lastSnapshot?.tick > 0',{polling:100,timeout:90000});
    const id=await p.evaluate(()=>{
      // Keep animation/update/network and DOM input live. Rendering two full
      // 3D scenes in software is unrelated to these menu assertions.
      window.__game.render=()=>{};
      const m=window.__game.multiplayer, old=m.onEvent.bind(m);
      window.receipts=[];
      m.onEvent=e=>{
        if(e.type==='action' && e.payload.action==='smelt') {
          const {ok,produced,reason}=e.payload; window.receipts.push({ok,produced,reason});
        }
        return old(e);
      };
      return m.net.playerId;
    });
    return {p,player:game.sim.players.get(id)};
  }
  const read = (p) => p.$eval(row, el=>({name:el.querySelector('.r-name').textContent,
    guide:el.querySelector('.r-guide')?.textContent || '', single:!el.querySelector('[data-recipe]').disabled,
    batch:!el.querySelector('[data-smelt-batch]').disabled}));
  const click = async(p,attr)=>{
    await p.bringToFront();await p.click(`${row} button[${attr}]`);
  };
  try {
    const a=await join('Alice'), b=await join('Bob');
    addItem(a.player,'furnace',1); addItem(a.player,'metal_ore',ORE);
    const x=Math.floor(a.player.ms.x)+2, z=Math.floor(a.player.ms.z);
    await a.p.evaluate(({x,z})=>window.__game.multiplayer.net.sendAction('place',{type:'furnace',x,z}),{x,z});
    for(const c of [a,b]) {
      await until(c.p,()=>window.__game.multiplayer.net.nearFurnace());
      // Local-only items contradict the real bag, so a mixed-source render fails.
      await c.p.evaluate(()=>{const inv=window.__game.inventory;inv.add('metal_ore',60);inv.add('metal_fragment',60);});
      await c.p.keyboard.press('KeyQ');
    }
    const bob=await read(b.p);
    assert.match(bob.name,/own 0/);assert.match(bob.guide,/Gather 1 Metal Ore/i);assert.ok(!bob.single&&!bob.batch);
    console.log('Bob authoritative shortage',bob);
    const act=async(attr,n)=>{
      await click(a.p,attr);
      await until(a.p,k=>window.receipts.length===k,n);
      return a.p.evaluate(()=>({receipt:window.receipts.at(-1),toasts:document.querySelector('#toasts').textContent}));
    };
    // One single press, then one full batch press at the shared per-press
    // limit; 2 ore stay for the boundary checks below.
    const batchYield=SMELT_BATCH_LIMIT;
    for(const [attr,n,yieldN,total] of [['data-recipe',1,1,1],['data-smelt-batch',2,batchYield,1+batchYield]]) {
      const evidence=await act(attr,n);assert.equal(evidence.receipt.produced,yieldN);
      await until(a.p,(s,k)=>document.querySelector(s+' .r-name').textContent.includes('own '+k),row,total);
      assert.equal(a.player.inventory.metal_ore ?? 0,ORE-total);assert.equal(a.player.inventory.metal_fragment,total);
      console.log('Alice', (await read(a.p)).name,evidence.toasts);
    }
    async function move(d,near) {
      Object.assign(a.player.ms,{x:x+d,z,vx:0,vz:0});
      await until(a.p,(xx,zz,d,want)=>{const net=window.__game.multiplayer.net,s=net.lastSnapshot.self;
        return Math.abs(s.x-xx-d)<.02 && Math.abs(s.z-zz)<.02 && net.nearFurnace()===want;},x,z,d,near);
      // Allow several later snapshots without inventory or menu interactions.
      const t=await a.p.evaluate(()=>window.__game.multiplayer.net.serverTick);
      await until(a.p,t=>window.__game.multiplayer.net.serverTick>=t+8,t);
      const ui=await read(a.p);console.log(`open Q at ${d} m`,ui);
      if(ui.single!==near || ui.batch!==near || /near a placed Furnace/.test(ui.guide)===near)
        problems.push(`Q did not refresh at ${d} m: ${JSON.stringify(ui)}`);
    }
    const reopen=async()=>{await a.p.keyboard.press('KeyQ');await a.p.keyboard.press('KeyQ');};
    await move(8.125,false);await reopen(); // establish the correct outside state for the reverse crossing
    const outside=await read(a.p);assert.ok(!outside.single&&!outside.batch);assert.match(outside.guide,/Stand near a placed Furnace/);
    await move(8,true);await reopen();
    const boundary=await act('data-recipe',3);assert.equal(boundary.receipt.produced,1);
    assert.equal(a.player.inventory.metal_ore,1);assert.equal(a.player.inventory.metal_fragment,ORE-1);
    // Last delivered snapshot says exactly 8 m; move the authority before
    // the next broadcast. This is a normal UI click racing a range change.
    clearInterval(clock);a.player.ms.x=x+8.125;
    const before={...a.player.inventory};
    await click(a.p,'data-recipe'); clock=setInterval(tick,50);
    await until(a.p,()=>window.receipts.length===4);
    const denied=await a.p.evaluate(()=>({receipt:window.receipts.at(-1),toasts:document.querySelector('#toasts').textContent}));
    assert.deepEqual(a.player.inventory,before);assert.equal(denied.receipt.ok,false);assert.equal(denied.receipt.produced,0);
    assert.match(denied.toasts,/Stand next to a furnace/i);console.log('denied',denied,'remaining ore',before.metal_ore);
    const t=await a.p.evaluate(()=>window.__game.multiplayer.net.serverTick);
    await until(b.p,t=>window.__game.multiplayer.net.serverTick>=t+8,t);
    assert.deepEqual(await b.p.evaluate(()=>window.receipts),[]);
    assert.deepEqual(await read(b.p),bob);
    assert.doesNotMatch(await b.p.$eval('#toasts',el=>el.textContent),/Smelted:|Stand next to a furnace/i);
    console.log('Bob: zero private smelt receipts; row unchanged');
    assert.deepEqual(problems,[]);
  } finally {clearInterval(clock);await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
