// Two real game tabs + real WS. Drive the clocks explicitly so both clients
// are compared on the same snapshot, independent of software-renderer FPS.
// Build first. GRIT_DIST, CHROME_PATH, PUPPETEER_PATH override local paths.
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { listen } = require('./raft-test-server.cjs');
const until = async (f) => {
  const end = Date.now() + 10000;
  while (!f()) {
    if (Date.now() >= end) throw Error('timeout waiting for server input');
    await new Promise(r => setTimeout(r, 5));
  }
};

(async () => {
  const root = path.resolve(__dirname, '..');
  const { preview } = await import('vite');
  const web = await preview({ root, build: { outDir: process.env.GRIT_DIST || 'dist' },
    preview: { host: '127.0.0.1', port: 0 } });
  let browser, server;
  try {
    const fixture = await listen(); server = fixture.server;
    const game = fixture.game;
    const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
    browser = await pp.launch({ executablePath: process.env.CHROME_PATH || path.join(os.homedir(),
      '.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome'),
      args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio'] });
    const errors = [], tabs = [];
    for (const name of ['one', 'two']) {
      const tab = await browser.newPage(); tabs.push(tab);
      tab.on('pageerror', e => errors.push(e.message));
      await tab.setViewport({ width: 480, height: 300 });
      await tab.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
      const addr = `ws://127.0.0.1:${server.address().port}`;
      await tab.goto(`http://127.0.0.1:${web.httpServer.address().port}/?menu=0&seed=12345&name=${name}&server=${addr}`);
      await tab.waitForFunction(() => window.__game?.multiplayer?.net.playerId, { polling: 50, timeout: 120000 });
      await tab.evaluate(() => { window.__game.input.locked = true; });
    }
    const view = tab => tab.evaluate(() => {
      const g = window.__game, mp = g.multiplayer, n = mp.net;
      const r = n.lastSnapshot.rafts.find(r => r.id === 1), hull = mp.hulls.get(1);
      // Inspect the actual presentation state as well as wire state.
      return { id: n.playerId, seat: n.raftId, self: n.lastSnapshot.self, r,
        visible: hull.group.parent === mp.group, occupants: hull.state.occupants,
        localCount: g.vehicles.list.length, flying: g.player.flying };
    });
    const sync = async () => {
      fixture.tick();
      await Promise.all(tabs.map(t => t.waitForFunction(tick => window.__game.multiplayer.net.lastSnapshot?.tick === tick,
        { polling: 10, timeout: 10000 }, game.sim.tick)));
      const views = await Promise.all(tabs.map(view));
      for (const v of views) {
        assert.deepEqual(v.r, views[0].r);
        assert.equal(v.visible, true);
        assert.equal(v.localCount, 0);
        assert.deepEqual(v.occupants, v.r.driver ? [String(v.r.driver)] : []);
      }
      return views;
    };
    const key = (tab, code) => tab.evaluate(c => window.dispatchEvent(new KeyboardEvent('keydown', { code: c })), code);
    const controls = tab => tab.evaluate(() => {
      const g = window.__game; g.update(0);
      const t = document.querySelector('#target');
      return { helm: !document.querySelector('#raft-helm').hidden, paddle: g.character.paddle.root.visible,
        board: !!(t.getClientRects().length && t.textContent.includes('E · Board')) };
    });
    const initial = (await sync())[0].r;
    assert.deepEqual(await controls(tabs[0]), { helm: false, paddle: false, board: true });
    // Same simulation tick: both request the single seat before either sees a grant.
    await Promise.all(tabs.map(t => key(t, 'KeyE')));
    await until(() => [...game.sim.players.values()].every(p => p.ackedAction === 1));
    const seated = await sync();
    const driver = tabs[seated.findIndex(v => v.seat === 1)];
    const other = tabs.find(t => t !== driver);
    assert(driver && other);
    assert.equal(seated.filter(v => v.seat === 1).length, 1);
    const id = seated.find(v => v.seat === 1).id;
    assert.equal(seated[0].r.driver, id);
    assert.deepEqual(await controls(driver), { helm: true, paddle: true, board: false });
    assert.deepEqual(await controls(other), { helm: false, paddle: false, board: false });
    await key(driver, 'KeyF'); assert.equal((await view(driver)).flying, false);
    // Keyboard -> Game.update -> NetClient -> WebSocket. Aim away from the shore.
    await driver.evaluate(() => {
      const g = window.__game; g.input.keys.add('KeyS'); g.input.keys.add('KeyD'); g.update(0.05);
    });
    await until(() => game.sim.players.get(id).inputQueue.length > 0);
    for (let i = 0; i < 22; i++) {
      await driver.evaluate(() => window.__game.multiplayer.net.update(0.05));
      await until(() => game.sim.players.get(id).inputQueue.length > 0);
      fixture.tick();
    }
    const moved = await sync();
    const dist = Math.hypot(moved[0].r.x - initial.x, moved[0].r.z - initial.z);
    assert(dist > 0.4 && Math.abs(moved[0].r.heading - initial.heading) > 0.02);
    const rider = moved.find(v => v.id === id);
    assert.equal(rider.self.x, rider.r.x); assert.equal(rider.self.z, rider.r.z);
    await key(driver, 'KeyE');
    await until(() => !game.sim.players.get(id).raftId);
    const exited = (await sync()).find(v => v.id === id);
    assert.equal(exited.r.driver, 0);
    assert(Math.hypot(exited.self.x - exited.r.x, exited.self.z - exited.r.z) > 1.8);
    assert.deepEqual(await controls(driver), { helm: false, paddle: false, board: true });
    await key(driver, 'KeyE'); await until(() => game.sim.players.get(id).raftId === 1);
    await sync(); await driver.close(); tabs.splice(tabs.indexOf(driver), 1);
    await until(() => !game.sim.players.has(id));
    assert.equal((await sync())[0].r.driver, 0);
    await key(other, 'KeyE');
    await until(() => [...game.sim.players.values()][0].raftId === 1);
    const takeover = (await sync())[0]; assert.equal(takeover.r.driver, takeover.id);
    assert.deepEqual(errors, []);
    console.log(`PASS two Chrome clients: driver #${id}, ${dist.toFixed(2)} m paddled, ` +
      `matching hull pose/occupant; exit, disconnect release, takeover #${takeover.id}; survival F blocked`);
  } finally {
    await browser?.close(); server?.close(); await web.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
