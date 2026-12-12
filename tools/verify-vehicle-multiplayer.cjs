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

    // Minicopter: the shooter (on foot) deploys one by right-click on a pad,
    // boards with E, fuels with G and takes off with Space; both clients see
    // it climb; a dry tank then drops it into a wreck on both.
    const pilot = shooter, pilotTab = shooterTab;
    let pad = null;
    for (let r = 10; r <= 300 && !pad; r += 4) for (let k = 0; k < 24 && !pad; k++) {
      const x = hull.state.x + Math.cos(k / 24 * Math.PI * 2) * r, z = hull.state.z + Math.sin(k / 24 * Math.PI * 2) * r;
      const yaw = k / 24 * Math.PI * 2;
      const site = V.landParkSite('minicopter', { x, z }, yaw, sw);
      if (typeof site !== 'object') continue;
      // The shared landing pad rule, with the server's blade-strike set.
      const strike = (px, pz, r) => sim.world.objectsNear(px, pz, r + 4).some((o) => {
        const tree = o.type === 'tree_oak' || o.type === 'tree_pine';
        const or = tree ? o.radius * o.scale : V.vehicleObstacleRadius(o);
        return or !== null && Math.hypot(o.x - px, o.z - pz) < r + or;
      }) || sim.rafts.list.some((h) => Math.hypot(h.state.x - px, h.state.z - pz) < r + V.hullRadius(h.state.kind));
      const clear = V.heliPadProblem(site.x, site.z, sw, strike) === null;
      if (clear) pad = { x, z, yaw };
    }
    assert(pad, 'no minicopter pad');
    Object.assign(pilot.ms, { x: pad.x, y: sim.world.heightAt(pad.x, pad.z), z: pad.z, vx: 0, vy: 0, vz: 0, inWater: false, onGround: true });
    pilot.inputQueue.length = 0;
    pilot.inventory.minicopter_kit = 1; pilot.inventory.wood = 3;
    await sync(); await sync();
    const fleetBefore = sim.rafts.list.length;
    await pilotTab.evaluate((yaw) => {
      const g = window.__game;
      g.inventory.add('minicopter_kit', 1); g.inventory.add('wood', 3);
      g.inventory.setSelected(g.inventory.slots.indexOf('minicopter_kit'));
      g.input.yaw = yaw;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      g.update(0.016);
      g.inventory.setSelected(0);
    }, pad.yaw);
    await until(() => sim.rafts.list.length === fleetBefore + 1, 'minicopter deploy');
    const heli = sim.rafts.list.at(-1);
    assert.equal(heli.state.kind, 'minicopter');
    Object.assign(pilot.ms, { x: heli.state.x + 2, y: heli.state.y, z: heli.state.z });
    await sync();
    await key(pilotTab, 'KeyE');
    await until(() => pilot.raftId === heli.id, 'board minicopter');
    await sync();
    for (let i = 0; i < 3; i++) {
      const acked = pilot.ackedAction;
      await key(pilotTab, 'KeyG');
      await until(() => pilot.ackedAction > acked, 'refuel');
    }
    assert.equal(heli.state.fuel, V.HELI_TANK);
    // The other client leaves the buggy and takes the passenger seat with E.
    const flyer = sim.players.get(otherId);
    await key(riderTab, 'KeyE');
    await until(() => !flyer.raftId, 'leave buggy');
    Object.assign(flyer.ms, { x: heli.state.x - 2, y: heli.state.y, z: heli.state.z });
    await sync();
    const seatHint = await riderTab.evaluate(() => { const g = window.__game; g.update(0);
      const t = document.querySelector('#target'); return t.getClientRects().length ? t.textContent : ''; });
    assert.match(seatHint, /Passenger seat/);
    await key(riderTab, 'KeyE');
    await until(() => flyer.raftId === heli.id, 'passenger seat');
    await sync();
    assert.equal(heli.state.passenger, String(otherId));
    // Hold Space through Game.update -> NetClient (JUMP) -> WebSocket.
    const y0 = heli.state.y;
    await pilotTab.evaluate(() => { const g = window.__game; g.input.keys.add('Space'); g.update(0.05); });
    await until(() => pilot.inputQueue.length > 0, 'pilot input');
    for (let i = 0; i < 80; i++) {
      await pilotTab.evaluate(() => window.__game.multiplayer.net.update(0.05));
      await until(() => pilot.inputQueue.length > 0, 'pilot input');
      fixture.tick();
    }
    await pilotTab.evaluate(() => window.__game.input.keys.delete('Space'));
    await sync();
    const airView = (tab) => tab.evaluate((id) => {
      const g = window.__game; g.update(0);
      const mp = g.multiplayer, r = mp.net.lastSnapshot.rafts.find(h => h.id === id), v = mp.hulls.get(id);
      return { r, kind: v.kind, modelY: v.group.position.y, wrecked: v.wrecked, seat: mp.net.raftId,
        helm: !document.querySelector('#raft-helm').hidden ? document.querySelector('#raft-helm').textContent : null };
    }, heli.id);
    const air = await Promise.all(tabs.map(airView));
    const climbed = heli.state.y - y0;
    assert(climbed > 12, `climbed only ${climbed}`);
    assert.deepEqual(air[0].r, air[1].r);
    for (const v of air) assert(v.kind === 'minicopter' && Math.abs(v.modelY - heli.state.y) < 0.02);
    const pilotHelm = air[tabs.indexOf(pilotTab)].helm ?? '';
    const passHelm = air[tabs.indexOf(riderTab)].helm ?? '';
    assert.match(pilotHelm, /^Minicopter.*Alt \d+ m/);
    assert.match(passHelm, /^Minicopter · Passenger.*E Exit/);
    for (const v of air) assert.equal(v.r.passenger, otherId);
    assert.equal(air[tabs.indexOf(riderTab)].seat, heli.id);
    assert(Math.abs(flyer.ms.y - (heli.state.y + V.HELI_SEAT)) < 1e-9, 'the passenger rides along');
    console.log(`PASS minicopter: right-click deploy #${heli.id}, E + G x3; #${otherId} takes the passenger seat ("${seatHint.trim()}"); Space climbs ${climbed.toFixed(1)} m with both aboard; both clients agree; pilot helm "${pilotHelm.slice(0, 40)}...", passenger helm "${passHelm}"`);

    // The shooter seat, through the real trigger (Input.harvestHeld ->
    // Game.update -> NetClient FIRE -> WebSocket): the pilot's trigger sends
    // no fire and spends nothing; the passenger's fires the held pistol.
    for (const w of [pilot, flyer]) { w.inventory.pistol = 1; w.inventory.ammo_9 = 10; w.fireCooldown = 0; }
    const pull = async (tab, who) => {
      let fired = 0;
      await tab.evaluate(() => { const g = window.__game; g.input.harvestHeld = true; g.update(0.05); });
      for (let i = 0; i < 6; i++) {
        await tab.evaluate(() => window.__game.multiplayer.net.update(0.05));
        await until(() => who.inputQueue.length > 0, 'trigger input');
        if (who.inputQueue.some((c) => c.buttons & 4)) fired++;
        sim.events.length = 0;
        fixture.tick();
      }
      await tab.evaluate(() => { const g = window.__game; g.input.harvestHeld = false; g.update(0.05); });
      return fired;
    };
    const pilotFire = await pull(pilotTab, pilot);
    assert.equal(pilotFire, 0, 'the pilot client sent FIRE');
    assert.equal(pilot.inventory.ammo_9, 10);
    const passFire = await pull(riderTab, flyer);
    assert(passFire >= 4 && flyer.inventory.ammo_9 < 10, `passenger fire ${passFire}, ammo ${flyer.inventory.ammo_9}`);
    console.log(`PASS shooter seat: the pilot's held trigger sends no FIRE (ammo 10/10); the passenger's sends ${passFire}/6 FIRE inputs and the server fires the held pistol (ammo ${flyer.inventory.ammo_9}/10)`);

    // Crash: the pilot bails out (E) at altitude; with no pilot the rotor
    // has no control and it falls with the passenger into a wreck.
    // Climb higher first (a fall from ~15 m only scuffs it).
    await pilotTab.evaluate(() => { const g = window.__game; g.input.keys.add('Space'); g.update(0.05); });
    for (let i = 0; i < 80; i++) {
      await pilotTab.evaluate(() => window.__game.multiplayer.net.update(0.05));
      await until(() => pilot.inputQueue.length > 0, 'pilot input');
      fixture.tick();
    }
    await pilotTab.evaluate(() => window.__game.input.keys.delete('Space'));
    const bailHeight = heli.state.y - sim.world.heightAt(heli.state.x, heli.state.z);
    await key(pilotTab, 'KeyE');
    await until(() => !pilot.raftId, 'bail out');
    for (let i = 0; i < 160 && heli.hp > 0; i++) fixture.tick();
    await sync();
    const after2 = await Promise.all(tabs.map(airView));
    assert.equal(heli.hp, 0);
    assert.equal(flyer.raftId, 0, 'the passenger is thrown out');
    for (const v of after2) assert.deepEqual([v.r.hp, v.r.driver, v.r.passenger, v.wrecked, v.seat === heli.id], [0, 0, 0, true, false]);
    console.log(`PASS minicopter crash: pilot bails out at ${bailHeight.toFixed(1)} m -> falls -> wreck on both clients, passenger thrown out`);

    // Parking indicator on the world map: in view, the pilot's map draws
    // the parked buggy and the minicopter wreck at their server poses.
    const markers = (tab) => tab.evaluate(() => { const g = window.__game; g.update(0); g.worldMap.draw();
      return g.worldMap.drawnVehicles.map((m) => ({ id: m.id, kind: m.kind, state: m.state, x: m.x, z: m.z, label: m.label })); });
    const buggy = sim.rafts.list.find((h) => h.state.kind === 'buggy' && h.id > 4);
    const near = await markers(pilotTab);
    const mHeli = near.find((m) => m.id === `net:${heli.id}`), mBuggy = near.find((m) => m.id === `net:${buggy.id}`);
    assert(mHeli && mHeli.state === 'wreck' && /WRECK$/.test(mHeli.label), JSON.stringify(near));
    assert(mBuggy && mBuggy.state === 'parked' && Math.hypot(mBuggy.x - buggy.state.x, mBuggy.z - buggy.state.z) < 0.1, JSON.stringify(near));
    // Out of view: the passenger walks (is moved) 700 m away; the hulls
    // leave his snapshots but the map keeps the ones he rode, dimmed.
    const dir = Math.hypot(heli.state.x, heli.state.z) > 700 ? -1 : 1;
    const len = Math.hypot(heli.state.x, heli.state.z) || 1;
    const far = { x: heli.state.x + dir * (heli.state.x || 1) / len * 700, z: heli.state.z + dir * (heli.state.z || 0) / len * 700 };
    Object.assign(flyer.ms, { x: far.x, y: sim.world.heightAt(far.x, far.z) + 1, z: far.z, vx: 0, vy: 0, vz: 0 });
    flyer.inputQueue.length = 0;
    await sync(); await sync(); await sync();
    const away = await markers(riderTab);
    const gone = await riderTab.evaluate((ids) => ids.every((id) => !window.__game.multiplayer.hulls.has(id)), [heli.id, buggy.id]);
    const rBuggy = away.find((m) => m.id === `net:${buggy.id}`), rHeli = away.find((m) => m.id === `net:${heli.id}`);
    assert(gone, 'the hulls are still in the far snapshot');
    // Every owned vehicle, live: both players stand 700 m off, the parked
    // buggy is moved 30 m on the server, and after the 2 s owner update each
    // map shows exactly that player's deployed hulls, YOURS, at the server
    // pose (the wreck as a wreck); a hull rode but not owned stays LAST SEEN.
    Object.assign(buggy.state, { x: buggy.state.x + 30, z: buggy.state.z + 4 });
    buggy.state.y = sim.world.heightAt(buggy.state.x, buggy.state.z);
    for (const pl of players) {
      Object.assign(pl.ms, { x: far.x, y: sim.world.heightAt(far.x, far.z) + 1, z: far.z, vx: 0, vy: 0, vz: 0 });
      pl.inputQueue.length = 0;
    }
    for (let i = 0; i < 41; i++) fixture.tick();
    await sync();
    const owners = [];
    for (const [i, tab] of tabs.entries()) {
      const pl = players[i], owned = sim.rafts.ownedBy(pl.name);
      const view = await markers(tab);
      for (const h of owned) {
        const m = view.find((q) => q.id === `net:${h.id}`), live = sim.rafts.list.find((q) => q.id === h.id);
        assert(m && /YOURS/.test(m.label) && Math.hypot(m.x - live.state.x, m.z - live.state.z) < 1 && // the last 2 s update
          (live.hp > 0 || m.state === 'wreck'), JSON.stringify({ h, m }));
      }
      for (const m of view) if (/YOURS/.test(m.label)) assert(owned.some((h) => `net:${h.id}` === m.id), JSON.stringify(m));
      owners.push(`#${pl.id}: ${view.filter((m) => /YOURS/.test(m.label)).map((m) => `"${m.label}"`).join(', ') || 'none'}`);
    }
    assert(rBuggy && rHeli, JSON.stringify(away));
    assert.deepEqual(errors, []);
    console.log(`PASS map parking: in view "${mBuggy.label}" and "${mHeli.label}"; 700 m away "${rBuggy.label}" / "${rHeli.label}"; owned vehicles live after the buggy moved 30 m: ${owners.join('; ')}; no page errors`);

    // Upkeep on the owner's map: the buggy idle past the grace shows
    // DECAYING from the owner list (the wire hp shows the loss to all).
    sim.rafts.hulls.get(buggy.id).upkeep.idle = V.VEHICLE_DECAY_GRACE + 5;
    for (let i = 0; i < 41; i++) fixture.tick();
    await sync();
    const ownerIx = players.findIndex((pl) => sim.rafts.ownedBy(pl.name).some((h) => h.id === buggy.id));
    const decayMark = (await markers(tabs[ownerIx])).find((m) => m.id === `net:${buggy.id}`);
    assert(decayMark && /YOURS · PARKED · (WORN|DAMAGED) · DECAYING$/.test(decayMark.label), JSON.stringify(decayMark));
    console.log(`PASS upkeep on the map: "${decayMark.label}"`);

    // Ditching seen by both clients: the minicopter, patched, sits on open
    // sea beside both players. Each client derives "ditched" from the pose
    // (no wire field); flooded to zero it sinks and leaves both views.
    let sea = null;
    for (let r = 20; r < 1500 && !sea; r += 10) for (let k = 0; k < 24 && !sea; k++) {
      const x = site.x + Math.cos(k / 24 * Math.PI * 2) * r, z = site.z + Math.sin(k / 24 * Math.PI * 2) * r;
      if (sim.world.heightAt(x, z) < WATER_LEVEL - 2 && (!sim.world.bounds || (x > sim.world.bounds.minX + 12 && x < sim.world.bounds.maxX - 12 && z > sim.world.bounds.minZ + 12 && z < sim.world.bounds.maxZ - 12))) sea = { x, z };
    }
    assert(sea, 'no open sea');
    heli.hp = 40;
    Object.assign(heli.state, { x: sea.x, y: WATER_LEVEL, z: sea.z, vx: 0, vy: 0, vz: 0, grounded: true, ditched: true, sunk: false, rpm: 0 });
    for (const [i, pl] of players.entries()) Object.assign(pl.ms, { x: sea.x + 6 + i, y: WATER_LEVEL, z: sea.z, vx: 0, vy: 0, vz: 0, inWater: true });
    await sync(); await sync();
    const ditchedView = await Promise.all(tabs.map((t) => t.evaluate((id) => { const h = window.__game.multiplayer.hulls.get(id);
      return h ? { ditched: !!h.state.ditched, hp: h.netHp } : null; }, heli.id)));
    for (const v of ditchedView) assert(v && v.ditched && v.hp === 40, JSON.stringify(ditchedView));
    const hp0 = heli.hp;
    for (let i = 0; i < 40; i++) fixture.tick();
    const flooded = hp0 - heli.hp;
    assert(Math.abs(flooded - 2 * V.HELI_FLOOD_DPS) < 0.01, `flooded ${flooded}`);
    let ticks = 0;
    while (sim.rafts.list.some((h) => h.id === heli.id) && ticks < 1200) { fixture.tick(); ticks++; }
    await sync();
    const goneView = await Promise.all(tabs.map((t) => t.evaluate((id) => !window.__game.multiplayer.hulls.has(id), heli.id)));
    assert(goneView.every(Boolean) && !sim.rafts.list.some((h) => h.id === heli.id), JSON.stringify(goneView));
    assert.deepEqual(errors, []);
    console.log(`PASS ditching: both clients derive "ditched" for minicopter #${heli.id} on the sea; it floods ${flooded.toFixed(1)} hull in 2 s, then sinks and leaves both views after ${(ticks / 20 + 2).toFixed(1)} s; no page errors`);
  } finally {
    await browser?.close(); server?.close(); await web.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
