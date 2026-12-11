// Release gate for selecting the island generation *before* world creation.
// See fixtures/README.md for independent measurements and fixture provenance.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const preview = require('./preview-url.cjs');
const legacy = require('./fixtures/fa00bd2-coast.json');
const foundation = legacy.placed[0], key = 'grit-save-v1';
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: got ${actual}, expected ${expected}`);
const ready = page => page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
// The wire bytes stay hand-crafted (independent of the encoder), but the
// version follows the real protocol so a bump cannot silently stall this.
const V = Number(/PROTOCOL_VERSION = (\d+)/.exec(
  require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'net', 'protocol.ts'), 'utf8'))[1]);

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
        assert.deepEqual(state.inventory,{ ...legacy.inventory, equippedArmour: null },
          'legacy bag must restore its items and selection with no armour equipped');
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
    for (const gen of [1,2]) {
      if (gen === 2) await fs.unlink(save); // same seed, explicitly fresh disk
      await joinAndShutdown(browser, save, gen, 'boot');
      await joinAndShutdown(browser, save, gen, 'restart');
    }
    const future = JSON.parse(await fs.readFile(save));
    future.world.generationVersion = 99;
    const bytes = JSON.stringify(future);
    await fs.writeFile(save,bytes);
    const bad = start(save,987);
    try {
      const [code] = await once(bad,'exit',{signal:AbortSignal.timeout(10000)});
      assert.ok(Number.isInteger(code) && code !== 0,'unsupported generation should refuse startup');
      assert.equal(await fs.readFile(save,'utf8'),bytes,'unsupported generation rewrote the file');
    } finally { bad.kill(); }
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}

function start(save, seed) {
  return fork(path.join(__dirname,'island-save-server-probe.mjs'),[], {
    cwd:process.env.GRIT_SERVER_ROOT || path.resolve(__dirname,'..'),
    env:{...process.env,GRIT_SAVE:save,GRIT_HOST:'127.0.0.1',GRIT_PORT:'0',GRIT_SEED:String(seed),GRIT_SAVE_MS:'0',GRIT_STATS_MS:'0'},
    stdio:['ignore','ignore','inherit','ipc'],
  });
}

// Check the v5 discovery reply and the valid-but-stale join on a local test
// server, independently of the production encoder and decoder.
async function checkDiscovery(wsUrl, gen, stats) {
  const connect = async () => {
    const ws = new WebSocket(wsUrl); ws.binaryType = 'arraybuffer';
    await once(ws,'open',{signal:AbortSignal.timeout(5000)}); return ws;
  };
  const describe = await connect();
  try {
    const reply = once(describe,'message',{signal:AbortSignal.timeout(5000)});
    describe.send(Uint8Array.of(0x05,V,0));
    const [event] = await reply;
    assert.deepEqual([...new Uint8Array(event.data)],[0x85,V,0,123,0,0,0,gen]);
    assert.equal((await stats()).allocations,0,'discovery allocated a player');
  } finally { describe.close(); }
  const stale = await connect();
  try {
    const closed = once(stale,'close',{signal:AbortSignal.timeout(5000)});
    // HELLO v5, name "qa", empty token, correct seed but stale generation.
    stale.send(Uint8Array.of(1,V,0,2,0,113,97,0,0,123,0,0,0,3-gen));
    assert.equal((await closed)[0].code,1008);
    assert.equal((await stats()).allocations,0,'stale join allocated a player');
  } finally { stale.close(); }
}

async function joinAndShutdown(browser, save, gen, phase) {
  const ctx = await browser.createBrowserContext();
  const child = start(save, gen === 2 && phase === 'boot' ? 123 : 987);
  const exited = once(child,'exit');
  try {
    const [{port}] = await Promise.race([once(child,'message',{signal:AbortSignal.timeout(15000)}),
      exited.then(([code]) => { throw Error(`server exited before listen (${code})`); })]);
    const stats = async () => (await fetch(`http://127.0.0.1:${port}/stats`)).json();
    const auth = await stats(), wsUrl = `ws://127.0.0.1:${port}`;
    assert.equal(auth.seed,123); assert.equal(auth.generationVersion,gen);
    if (gen === 1) near(auth.foundation.y,foundation.y,'server restored placement');
    else assert.equal(auth.foundation,undefined);
    near(auth.ground,gen === 1 ? foundation.y : 8.556481337708759,'server foundation support');
    near(auth.bed,gen === 1 ? 8.4 : 12.8,'server harbour bed');
    await checkDiscovery(wsUrl,gen,stats);
    const p = await ctx.newPage();
    const cdp = await p.createCDPSession(); await cdp.send('Network.enable');
    let welcome;
    cdp.on('Network.webSocketFrameReceived', ({response:r}) => {
      if (r.opcode !== 2) return;
      const b = Buffer.from(r.payloadData,'base64');
      if (b[0] === 0x81) welcome = [b.readUInt16LE(1),b.readUInt16LE(3),b.readInt32LE(5),b[9]];
    });
    const u = new URL(preview('?menu=0&seed=987&name=qa'));
    u.searchParams.set('server',wsUrl);
    await p.goto(u.href);
    await p.waitForFunction('window.__game?.multiplayer?.net?.lastSnapshot?.tick > 0', {polling:100,timeout:90000});
    const joined = await p.evaluate(() => {
      const g = window.__game;
      return { seed:g.world.seed, welcomeSeed:g.multiplayer.net.seed, id:g.multiplayer.net.playerId,
        bridges:window.__worldgen.worldFor(g.world.seed).bridges.length,
        ground:g.world.heightAt(2224.5,.5), bed:g.world.heightAt(2136.5,.5) };
    });
    console.log(`${phase} / joined client:`, JSON.stringify({authoritative:[auth.seed,auth.ground,auth.bed],joined}));
    assert.equal(joined.seed,auth.seed); assert.equal(joined.welcomeSeed,auth.seed);
    assert.deepEqual(welcome,[V,joined.id,123,gen]);
    assert.equal(joined.bridges,gen === 1 ? 0 : 4);
    near(joined.ground,auth.ground,'joined client foundation support'); near(joined.bed,auth.bed,'joined client harbour bed');
    child.kill('SIGTERM'); await exited;
    const upgraded = JSON.parse(await fs.readFile(save,'utf8'));
    assert.equal(upgraded.world.generationVersion,gen,'server resave marker');
    assert.equal(upgraded.world.seed,123);
    if (gen === 1) {
      // Decay is server-owned now, so hp ticks down while the server runs:
      // compare every other field exactly and keep hp within one point of max.
      const expected = require('./fixtures/pre-island-server.json').world.placed;
      const actual = upgraded.world.placed;
      assert.equal(actual.length, expected.length, 'server placed count');
      const strip = ({ hp, ...rest }) => rest;
      assert.deepEqual(actual.map(strip), expected.map(strip));
      for (const a of actual) assert.ok(a.hp > a.maxHp - 1 && a.hp <= a.maxHp, `decayed but alive: ${a.type} ${a.hp}/${a.maxHp}`);
    }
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
