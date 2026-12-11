// Two real game tabs + real WS: a server-owned dune buggy. One client
// deploys it from a kit with the real right-click, both clients render the
// same hull kind and pose, both press E on the same tick and exactly one
// gets the seat, the driver drives it through Game.update -> NetClient ->
// WebSocket, and the other client sees it move. Build first.
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { listen } = require('./raft-test-server.cjs');
const until = async (f, what = 'server') => {
  const end = Date.now() + 10000;
  while (!f()) {
    if (Date.now() >= end) throw Error('timeout waiting for ' + what);
    await new Promise(r => setTimeout(r, 5));
  }
};

(async () => {
  const root = path.resolve(__dirname, '..');
  const V = await import('../src/game/vehicles.ts');
  const { WATER_LEVEL } = await import('../src/world/terrain.ts');
  const { preview } = await import('vite');
  const web = await preview({ root, build: { outDir: process.env.GRIT_DIST || 'dist' },
    preview: { host: '127.0.0.1', port: 0 } });
  let browser, server;
  try {
    const fixture = await listen(); server = fixture.server;
    const game = fixture.game, sim = game.sim;
    const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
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
    const ids = await Promise.all(tabs.map(t => t.evaluate(() => window.__game.multiplayer.net.playerId)));
    const players = ids.map(id => sim.players.get(id));
    const sync = async () => {
      fixture.tick();
      await Promise.all(tabs.map(t => t.waitForFunction(tick => window.__game.multiplayer.net.lastSnapshot?.tick === tick,
        { polling: 10, timeout: 10000 }, sim.tick)));
    };
    // A dry, level spot near the seed raft for the deploy (server-side
    // teleport: the fixture only; production clients cannot request one).
    const [site] = V.raftSites(sim.seed);
    const sw = { heightAt: (x, z) => sim.world.heightAt(x, z), inBounds: () => true };
    let spot = null;
    for (let r = 4; r <= 200 && !spot; r += 3) for (let k = 0; k < 24 && !spot; k++) {
      const x = site.x + Math.cos(k / 24 * Math.PI * 2) * r, z = site.z + Math.sin(k / 24 * Math.PI * 2) * r;
      if (sim.world.heightAt(x, z) < WATER_LEVEL + 1) continue;
      const yaw = k / 24 * Math.PI * 2;
      if (typeof V.landParkSite('buggy', { x, z }, yaw, sw) === 'object') spot = { x, z, yaw };
    }
    assert(spot, 'no dry deploy spot near the raft site');
    for (const [i, p] of players.entries()) {
      Object.assign(p.ms, { x: spot.x + i * 0.8, y: sim.world.heightAt(spot.x + i * 0.8, spot.z), z: spot.z, vx: 0, vy: 0, vz: 0, inWater: false, onGround: true });
      p.inputQueue.length = 0;
    }
    await sync(); await sync();

    // Client one: select the kit and right-click (Game -> NetClient -> WS).
    players[0].inventory.buggy_kit = 1;
    const before = sim.rafts.list.length;
    await tabs[0].evaluate((yaw) => {
      const g = window.__game;
      g.inventory.add('buggy_kit', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('buggy_kit'));
      g.input.yaw = yaw;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      g.update(0.016);
    }, spot.yaw);
    await until(() => sim.rafts.list.length === before + 1, 'deploy');
    const hull = sim.rafts.list.at(-1);
    assert.equal(hull.state.kind, 'buggy');
    assert.equal(players[0].inventory.buggy_kit ?? 0, 0);
    await sync();
    const view = (tab, id) => tab.evaluate((id) => {
      window.__game.update(0); // apply the latest pose to the models
      const mp = window.__game.multiplayer, r = mp.net.lastSnapshot.rafts.find(h => h.id === id), v = mp.hulls.get(id);
      return { r, kind: v?.kind, name: v?.name, onScreen: v?.group.parent === mp.group,
        modelX: v?.group.position.x, seat: mp.net.raftId, local: window.__game.vehicles.list.length,
        kits: window.__game.inventory.count('buggy_kit') };
    }, id);
    const seen = await Promise.all(tabs.map(t => view(t, hull.id)));
    for (const v of seen) {
      assert.deepEqual(v.r, seen[0].r);
      assert.deepEqual([v.kind, v.name, v.onScreen, v.local], ['buggy', 'Dune Buggy', true, 0]);
    }
    assert.equal(seen[0].kits, 0, 'the deploy receipt mirrors the bag');
    console.log(`PASS deploy: client #${ids[0]} right-click -> server buggy #${hull.id}; both clients render the same Dune Buggy`);

    // Both press E on the same tick: one seat.
    for (const [i, p] of players.entries()) {
      Object.assign(p.ms, { x: hull.state.x + (i ? -2 : 2), y: hull.state.y, z: hull.state.z });
    }
    await sync();
    const key = (tab, code) => tab.evaluate(c => window.dispatchEvent(new KeyboardEvent('keydown', { code: c })), code);
    const acked = players.map(p => p.ackedAction);
    await Promise.all(tabs.map(t => key(t, 'KeyE')));
    await until(() => players.every((p, i) => p.ackedAction > acked[i]), 'both E presses');
    await sync();
    const seats = await Promise.all(tabs.map(t => view(t, hull.id)));
    const driverIdx = seats.findIndex(v => v.seat === hull.id);
    assert.equal(seats.filter(v => v.seat === hull.id).length, 1, 'exactly one driver');
    assert.equal(hull.state.occupants.length, 1);
    const driver = tabs[driverIdx], other = tabs[1 - driverIdx], driverId = ids[driverIdx];
    for (const v of seats) assert.equal(v.r.driver, driverId);
    const helm = (tab) => tab.evaluate(() => { const g = window.__game; g.update(0);
      const h = document.querySelector('#raft-helm'), t = document.querySelector('#target');
      return { helm: !h.hidden ? h.textContent : null, paddle: g.character.paddle.root.visible,
        target: t.getClientRects().length ? t.textContent : '' }; });
    const dh = await helm(driver), oh = await helm(other);
    assert.match(dh.helm ?? '', /^Dune Buggy/);
    assert.equal(dh.paddle, false, 'no paddle on a buggy');
    assert.equal(oh.helm, null);
    assert.match(oh.target, /Dune Buggy.*Occupied/);
    console.log(`PASS seat: same-tick E from both, #${driverId} drives; helm "${dh.helm}"; other sees "${oh.target.trim()}"`);

    // Drive with the real keyboard path for 1.5 s of server ticks.
    const x0 = hull.state.x, z0 = hull.state.z;
    await driver.evaluate(() => { const g = window.__game; g.input.keys.add('KeyW'); g.update(0.05); });
    await until(() => sim.players.get(driverId).inputQueue.length > 0, 'driver input');
    for (let i = 0; i < 30; i++) {
      await driver.evaluate(() => window.__game.multiplayer.net.update(0.05));
      await until(() => sim.players.get(driverId).inputQueue.length > 0, 'driver input');
      fixture.tick();
    }
    await driver.evaluate(() => window.__game.input.keys.delete('KeyW'));
    await sync();
    const after = await Promise.all(tabs.map(t => view(t, hull.id)));
    const dist = Math.hypot(hull.state.x - x0, hull.state.z - z0);
    assert(dist > 3, `buggy moved only ${dist}`);
    assert.deepEqual(after[0].r, after[1].r);
    assert(Math.abs(after[0].r.x - hull.state.x) < 0.02 && Math.abs(after[1].modelX - hull.state.x) < 0.02,
      JSON.stringify({ wire: after[0].r.x, model: after[1].modelX, server: hull.state.x }));
    assert(Math.abs(hull.state.y - sim.world.heightAt(hull.state.x, hull.state.z)) < 1e-9, 'on the ground');
    const rider = sim.players.get(driverId);
    assert(Math.hypot(rider.ms.x - hull.state.x, rider.ms.z - hull.state.z) < 1e-9);
    console.log(`PASS drive: ${dist.toFixed(2)} m on the server; both clients show the same pose and model position`);

    // Exit, then the other client takes the seat.
    await key(driver, 'KeyE');
    await until(() => !sim.players.get(driverId).raftId, 'exit');
    const otherId = ids[1 - driverIdx];
    Object.assign(sim.players.get(otherId).ms, { x: hull.state.x + 2, y: hull.state.y, z: hull.state.z });
    await sync();
    await key(other, 'KeyE');
    await until(() => sim.players.get(otherId).raftId === hull.id, 'takeover');
    await sync();
    assert.equal((await view(driver, hull.id)).r.driver, otherId);
    console.log(`PASS exit and takeover: #${otherId} now drives #${hull.id}`);

    // Wreck: the first driver (now on foot) fires at the occupied buggy.
    // The fixture aims for them (server yaw/pitch); the shots are real
    // client actions over the socket.
    const shooterId = driverId, shooter = sim.players.get(shooterId), shooterTab = driver;
    const riderTab = other;
    Object.assign(shooter.ms, { x: hull.state.x + 9, y: sim.world.heightAt(hull.state.x + 9, hull.state.z), z: hull.state.z });
    shooter.inventory.pistol = 1; shooter.inventory.ammo_9 = 20;
    await sync();
    const hits = [];
    for (let i = 0; i < 3; i++) {
      shooter.yaw = Math.atan2(-(hull.state.x - shooter.ms.x), -(hull.state.z - shooter.ms.z));
      shooter.pitch = Math.atan2(hull.state.y + 0.6 - (shooter.ms.y + 1.62), Math.hypot(hull.state.x - shooter.ms.x, hull.state.z - shooter.ms.z));
      shooter.fireCooldown = 0;
      const before = hull.hp;
      const acked = shooter.ackedAction;
      await shooterTab.evaluate(() => window.__game.multiplayer.net.sendAction('shoot', {}));
      await until(() => shooter.ackedAction > acked, 'shot');
      hits.push(before - hull.hp);
    }
    await sync();
    assert.deepEqual(hits, [14, 14, 12], `hull losses per shot ${hits}`);
    assert.equal(hull.hp, 0);
    assert.equal(sim.players.get(otherId).raftId, 0, 'the rider is thrown out');
    const wreckView = (tab) => tab.evaluate((id) => {
      const g = window.__game; g.update(0);
      const v = g.multiplayer.hulls.get(id), t = document.querySelector('#target');
      return { hp: g.multiplayer.net.lastSnapshot.rafts.find(h => h.id === id).hp, wrecked: v.wrecked,
        seat: g.multiplayer.net.raftId, helm: !document.querySelector('#raft-helm').hidden,
        target: t.getClientRects().length ? t.textContent : '' };
    }, hull.id);
    const wrecks = await Promise.all(tabs.map(wreckView));
    for (const w of wrecks) assert.deepEqual([w.hp, w.wrecked, w.seat, w.helm], [0, true, 0, false]);
    assert.match(wrecks[tabs.indexOf(riderTab)].target, /Wrecked/);
    console.log(`PASS wreck: 3 client shots ${hits.join('/')} -> hull 0; both clients draw the wreck, rider #${otherId} thrown out, target "${wrecks[tabs.indexOf(riderTab)].target.trim()}"`);

    // Repair with the real E key and a selected kit; both clients see it.
    const fixer = sim.players.get(otherId);
    Object.assign(fixer.ms, { x: hull.state.x + 2, y: hull.state.y, z: hull.state.z });
    fixer.inventory.repair_kit = 2;
    await sync();
    await riderTab.evaluate(() => {
      const g = window.__game;
      g.inventory.add('repair_kit', 2);
      g.inventory.setSelected(g.inventory.slots.indexOf('repair_kit'));
      g.update(0);
    });
    const hint = (await wreckView(riderTab)).target;
    assert.match(hint, /Repair/);
    const ackedFix = fixer.ackedAction;
    await key(riderTab, 'KeyE');
    await until(() => fixer.ackedAction > ackedFix, 'repair');
    await sync();
    assert.equal(hull.hp, 20);
    const fixed = await Promise.all(tabs.map(wreckView));
    for (const w of fixed) assert.deepEqual([w.hp, w.wrecked], [20, false]);
    assert.equal(await riderTab.evaluate(() => window.__game.inventory.count('repair_kit')), 1, 'receipt mirrors the bag');
    // Patched: it can be boarded again.
    await riderTab.evaluate(() => { const g = window.__game; g.inventory.setSelected(0); });
    await key(riderTab, 'KeyE');
    await until(() => fixer.raftId === hull.id, 'reboard');
    assert.deepEqual(errors, []);
    console.log(`PASS repair: E with a kit ("${hint.trim()}") -> hull 20 on both clients, kit spent, reboarded; no page errors`);
  } finally {
    await browser?.close(); server?.close(); await web.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
