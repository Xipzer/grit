// Real dedicated restarts and Chrome joins, using a private save and loopback
// ports. Build first. Seed 123's coastal cell has different beds in v1/v2.
require('../server/resolve-ts.cjs');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

async function server(save, envSeed) {
  const child = spawn(process.execPath, ['server/server.mjs'], {cwd:root,
    env:{...process.env, GRIT_PORT:'0', GRIT_HOST:'127.0.0.1', GRIT_SEED:String(envSeed),
      GRIT_SAVE:save, GRIT_STATS_MS:'0'}, stdio:['ignore','pipe','pipe']});
  const exit = new Promise(resolve => child.once('exit', resolve));
  const ready = new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', data => {
      log += data;
      const match = log.match(/multiplayer server on :(\d+)/);
      if (match) resolve(`127.0.0.1:${match[1]}`);
    });
    child.stderr.on('data', data => { log += data; });
    child.once('error', reject);
    exit.then(() => reject(new Error(log)));
  });
  return { ready, async stop() { child.kill('SIGTERM'); await exit; } };
}

(async () => {
  const {discoverServerWorld} = await import('../src/net/worldIdentity.ts');
  const P = await import('../src/net/protocol.ts');
  const {preview} = await import('vite');
  const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grit-net-generation-'));
  const save = path.join(dir, 'save.json');
  let browser, web, proc;
  try {
    web = await preview({root, preview:{host:'127.0.0.1',port:0}});
    browser = await pp.launch({executablePath:process.env.CHROME_PATH || path.join(os.homedir(),
      '.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome'), args:['--no-sandbox','--enable-unsafe-swiftshader']});
    for (const version of [1, 2]) {
      if (version === 1) {
        await fs.writeFile(save, JSON.stringify({version:1, world:{version:1, seed:123, nextPlacedId:1001,
          placed:[{id:1000,type:'foundation',x:2224,y:12.542672253,z:0,hp:15,maxHp:15,ownerId:1}],depleted:[]}}));
      } else await fs.unlink(save);
      for (const restart of [false, true]) {
        proc = await server(save, restart || version === 1 ? -555 : 123);
        const addr = await proc.ready, url = `ws://${addr}`;
        const expected = {seed:123,generationVersion:version};
        assert.deepEqual(await discoverServerWorld(url), expected);
        const stats = await (await fetch(`http://${addr}/stats`)).json();
        assert.equal(stats.players, 0); assert.equal(stats.placed, version === 1 ? 1 : 0);
        // Simulate a client that selected stale terrain between DESCRIBE and HELLO.
        const denied = await new Promise(resolve => {
          const ws = new WebSocket(url);
          ws.onopen = () => ws.send(P.encodeHello('stale', {...expected,generationVersion:3-version}));
          ws.onclose = e => resolve(e.code);
        });
        assert.equal(denied, 1008);
        if (!restart) {
          const tab = await browser.newPage();
          await tab.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
          const menu = version === 2;
          await tab.goto(`http://127.0.0.1:${web.httpServer.address().port}/?menu=${+menu}&seed=-999&server=${url}`);
          if (menu) {
            await tab.waitForFunction(() => !document.querySelector('#play-btn').disabled, {polling:100,timeout:120000});
            await tab.click('#play-btn');
          }
          await tab.waitForFunction(() => window.__game?.multiplayer?.net.lastSnapshot, {polling:100,timeout:120000});
          const actual = await tab.evaluate(() => { const g = window.__game;
            return {seed:g.world.seed, version:g.multiplayer.net.options.identity.generationVersion,
              bed:g.world.heightAt(2224.5,0.5), bridges:window.__worldgen.worldFor(g.world.seed).bridges.length}; });
          assert.equal(actual.seed, 123); assert.equal(actual.version, version);
          assert.equal(actual.bridges, version === 1 ? 0 : 4);
          assert(Math.abs(actual.bed - (version === 1 ? 12.542672253 : 8.556481338)) < 1e-8);
          console.log('Joined', actual);
          await tab.close();
        }
        await proc.stop(); proc = null;
        assert.equal(JSON.parse(await fs.readFile(save)).world.generationVersion, version);
      }
    }
    const bad = JSON.parse(await fs.readFile(save)); bad.world.generationVersion = 3;
    const original = JSON.stringify(bad); await fs.writeFile(save, original);
    proc = await server(save, 123);
    await assert.rejects(proc.ready, /Unsupported world generation/);
    assert.equal(await fs.readFile(save, 'utf8'), original);
    console.log('PASS: legacy + fresh, both restarts, stale joins and unknown save rejection');
  } finally {
    if (proc) await proc.stop();
    await browser?.close(); await web?.close(); await fs.rm(dir,{recursive:true,force:true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
