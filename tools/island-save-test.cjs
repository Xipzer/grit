// Release gate for selecting the island generation *before* world creation.
// See fixtures/README.md for independent measurements and fixture provenance.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const preview = require('./preview-url.cjs');
const legacy = require('./fixtures/fa00bd2-coast.json');
const foundation = legacy.placed[0], key = 'grit-save-v1';
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: got ${actual}, expected ${expected}`);
const ready = page => page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });

async function solo(browser, old) {
  const ctx = await browser.createBrowserContext();
  try {
    const page = await ctx.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    if (old) {
      // Install the original bytes just once, without booting another game that
      // could overwrite the fixture on beforeunload. Reloads use real storage.
      await page.goto(preview('') + 'assets/icons/rock.png');
      await page.evaluate((k,raw) => localStorage.setItem(k,raw), key,
        await fs.readFile(path.join(__dirname,'fixtures/fa00bd2-coast.json'),'utf8'));
    }
    await page.goto(preview('?menu=0&seed=123&time=12'));
    let first;
    for (let i=0; i<=2; i++) {
      if (i) await page.reload();
      await ready(page);
      const state = await page.evaluate(k => {
        const g = window.__game, w = g.world;
        g.vehicles.update(1/60, { throttle:0, steer:0 }); // don't just inspect the saved grounded flag
        const f = w.placedAt(2224,0,0,-1);
        const hulls = g.vehicles.serialize().hulls.map(({id,state:s}) => ({id,x:s.x,z:s.z,
          depth: window.__vehicles.WATER_LEVEL - w.heightAt(s.x,s.z), grounded:s.grounded}));
        g.save(); const data = JSON.parse(localStorage.getItem(k));
        return { seed:w.seed, version:data.generationVersion, ground:w.heightAt(2224.5,.5),
          bed:w.heightAt(2136.5,.5), foundation:f && {id:f.id,type:f.type,x:f.x,y:f.y,z:f.z},
          inventory:g.inventory.serialize(), hulls };
      }, key);
      console.log(`${old ? 'legacy' : 'fresh'} load ${i}: seed=${state.seed} gen=${state.version} ground=${state.ground} bed=${state.bed}`);
      assert.equal(state.seed,123);
      assert.equal(state.version,old ? 1 : 2);
      if (old) {
        near(state.ground,foundation.y,'original foundation support');
        assert.deepEqual(state.foundation,{id:foundation.id,type:'foundation',x:2224,y:foundation.y,z:0});
        assert.deepEqual(state.inventory,legacy.inventory,'bag contents or selected slot changed');
        const depths = [3.6,3.6,2.983117941554184,2.967742938900658,3.6];
        assert.equal(state.hulls.length,depths.length);
        for (const [j,h] of legacy.vehicles.hulls.entries()) {
          const live = state.hulls.find(o => o.id === h.id);
          near(live.x,h.state.x,`${h.id} x`); near(live.z,h.state.z,`${h.id} z`);
          near(live.depth,depths[j],`${h.id} depth`); assert.equal(live.grounded,false);
        }
      } else {
        assert.ok(!state.foundation && !state.hulls.some(h => h.id === 'raft:4'),'fresh world restored old objects');
        // Independent physical discriminator, not just a version number.
        assert.ok(Math.abs(state.ground-foundation.y)>1 && Math.abs(state.bed-8.4)>1,'new world still has the legacy coastline');
      }
      if (i) assert.deepEqual(state,first,'second boot changed world, fleet or inventory'); else first = state;
    }
  } finally { await ctx.close(); }
}

async function network(browser) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'grit-island-qa-'));
  const save = path.join(dir,'world.json');
  try {
    await fs.copyFile(path.join(__dirname,'fixtures/pre-island-server.json'),save);
    await joinAndShutdown(browser, save, 'legacy boot');
    await joinAndShutdown(browser, save, 'restart'); // same migrated file, new process and client
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}

async function joinAndShutdown(browser, save, phase) {
  const ctx = await browser.createBrowserContext();
  const child = fork(path.join(__dirname,'island-save-server-probe.mjs'),[], {
    cwd:process.env.GRIT_SERVER_ROOT || path.resolve(__dirname,'..'),
    env:{...process.env,GRIT_SAVE:save,GRIT_PORT:'0',GRIT_SEED:'987',GRIT_SAVE_MS:'0',GRIT_STATS_MS:'0'},
    stdio:['ignore','ignore','inherit','ipc'],
  });
  const exited = once(child,'exit');
  try {
    const [auth] = await Promise.race([once(child,'message',{signal:AbortSignal.timeout(15000)}),
      exited.then(([code]) => { throw Error(`server exited before listen (${code})`); })]);
    assert.equal(auth.seed,123,'old server save must override configured seed');
    near(auth.foundation.y,foundation.y,'server restored placement');
    near(auth.ground,foundation.y,'server foundation support'); near(auth.bed,8.4,'server harbour bed');
    const p = await ctx.newPage();
    const u = new URL(preview('?menu=0&seed=987&name=qa'));
    u.searchParams.set('server',`ws://127.0.0.1:${auth.port}`);
    await p.goto(u.href);
    await p.waitForFunction('window.__game?.multiplayer?.net?.playerId > 0', {polling:100,timeout:90000});
    const joined = await p.evaluate(() => {
      const g = window.__game;
      return { seed:g.world.seed, welcomeSeed:g.multiplayer.net.seed,
        ground:g.world.heightAt(2224.5,.5), bed:g.world.heightAt(2136.5,.5) };
    });
    console.log(`${phase} / joined client:`, JSON.stringify({authoritative:[auth.seed,auth.ground,auth.bed],joined}));
    assert.equal(joined.seed,auth.seed); assert.equal(joined.welcomeSeed,auth.seed);
    near(joined.ground,auth.ground,'joined client foundation support'); near(joined.bed,auth.bed,'joined client harbour bed');
    child.kill('SIGTERM'); await exited;
    const upgraded = JSON.parse(await fs.readFile(save,'utf8'));
    assert.equal(upgraded.world.generationVersion,1,'server resave marker');
  } finally {
    await ctx.close(); child.kill('SIGTERM'); await exited;
  }
}

(async () => {
  const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH || `${os.homedir()}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,args:['--no-sandbox','--enable-unsafe-swiftshader']});
  try {
    for (const [name,test] of [['legacy',()=>solo(browser,true)],['fresh',()=>solo(browser,false)],['network',()=>network(browser)]]) {
      try { await test(); console.log(`PASS ${name}`); }
      catch(e) { console.error(`FAIL ${name}`, e); process.exitCode=1; }
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
