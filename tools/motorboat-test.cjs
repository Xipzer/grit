// Motorboat: craft-free kit launch from the seed-123 east shore with the real
// right-click, board with E, fuel with G, drive with W, then save and reload
// aboard and check the whole hull (pose, fuel, hp) comes back unchanged.
const assert = require('node:assert/strict');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    const step = n => page.evaluate(n => { for (let i = 0; i < n; i++) window.__game.update(1 / 60); }, n);
    const read = () => page.evaluate(() => {
      const g = window.__game, v = g.vehicles.boarded;
      return v && { id: v.id, kind: v.kind, hp: g.world.objectById(v.id)?.hp, state: { ...v.state, occupants: [...v.state.occupants] },
        depth: window.__vehicles.WATER_LEVEL - g.world.heightAt(v.state.x, v.state.z),
        helm: document.querySelector('#raft-helm').textContent };
    });
    await page.goto(url('?menu=0&fresh=1&seed=123')); await ready();

    // Launch: the kit is consumed and a motorboat floats 4 m out.
    const launched = await page.evaluate(() => {
      const g = window.__game; g.creatures.setEnabled(false); g.input.locked = true;
      g.inventory.add('wood', 3); g.inventory.add('motorboat_kit', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('motorboat_kit'));
      g.player.pos.set(2230, 11.9, 0); g.player.vel.set(0, 0, 0); g.input.yaw = -Math.PI / 2;
      g.update(1 / 60);
      const before = g.vehicles.list.length;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      g.update(1 / 60);
      const v = g.vehicles.list[g.vehicles.list.length - 1];
      return { added: g.vehicles.list.length - before, kind: v.kind, id: v.id, kits: g.inventory.count('motorboat_kit'),
        fuel: v.state.fuel, hp: g.world.objectById(v.id)?.hp };
    });
    assert.deepEqual({ added: launched.added, kind: launched.kind, kits: launched.kits, fuel: launched.fuel, hp: launched.hp },
      { added: 1, kind: 'motorboat', kits: 0, fuel: 0, hp: 40 });
    assert.match(launched.id, /^motorboat:\d+$/);
    console.log(`PASS launch: ${launched.id} afloat, kit consumed, empty tank, 40 hull`);

    // Board (E), refuel (G) at rest, read the helm.
    await page.keyboard.press('e'); await step(30);
    await page.keyboard.press('g'); await step(2);
    const fuelled = await read();
    assert(fuelled && fuelled.id === launched.id && fuelled.state.fuel === 60, JSON.stringify(fuelled));
    assert.match(fuelled.helm, /^Motorboat.*Fuel 60s.*G Wood.*E Exit/);
    assert(!/Stow/.test(fuelled.helm), 'motorboat has no hold');
    console.log(`PASS board + G: ${fuelled.helm}`);

    // Drive out to sea: fast, thirsty, never grounds.
    await page.keyboard.down('w');
    const run = await page.evaluate(() => {
      const g = window.__game, v = g.vehicles.boarded, x0 = v.state.x, z0 = v.state.z;
      let top = 0, grounded = 0;
      for (let i = 0; i < 300; i++) { g.input.yaw = v.state.heading; g.update(1 / 60); top = Math.max(top, Math.hypot(v.state.vx, v.state.vz)); if (v.state.grounded) grounded++; }
      return { metres: Math.hypot(v.state.x - x0, v.state.z - z0), top, grounded, fuel: v.state.fuel };
    });
    await page.keyboard.up('w'); await step(60);
    assert(run.metres > 35 && run.top > 10 && run.grounded === 0 && Math.abs(60 - run.fuel - 5 * 1.5) < 0.1, JSON.stringify(run));
    console.log(`PASS drive: ${run.metres.toFixed(1)} m in 5 s, top ${run.top.toFixed(2)} m/s, fuel 60 -> ${run.fuel.toFixed(2)}`);

    // Damage it, save aboard, reload: identical hull, seat and fuel.
    await page.evaluate(() => { const g = window.__game; g.world.objectById(g.vehicles.boarded.id).hp -= 9; g.save(); });
    const saved = await read();
    const payload = await page.evaluate(id => JSON.parse(localStorage.getItem('grit-save-v1')).vehicles.hulls.find(h => h.id === id), saved.id);
    assert.deepEqual(payload, { id: saved.id, hp: 31, state: saved.state });
    await page.reload(); await ready();
    const back = await read();
    const seatErr = await page.evaluate(() => { const g = window.__game, v = g.vehicles.boarded;
      return g.player.pos.distanceTo(v.seatPosition(new window.__THREE.Vector3())); });
    assert.deepEqual({ id: back.id, kind: back.kind, hp: back.hp, state: back.state }, { id: saved.id, kind: 'motorboat', hp: 31, state: saved.state });
    assert.equal(seatErr, 0);
    console.log(`PASS save/reload aboard: ${back.id} hp ${back.hp}, fuel ${back.state.fuel.toFixed(2)}, seat error 0`);

    // A corrupt fuel value (over the smaller tank) rejects the fleet.
    const bad = await page.evaluate(() => {
      const doc = JSON.parse(localStorage.getItem('grit-save-v1'));
      const h = doc.vehicles.hulls.find(x => x.state.kind === 'motorboat');
      h.state.fuel = window.__vehicles.SKIFF_TANK; // legal for a skiff, not for a motorboat
      return doc;
    });
    await page.evaluateOnNewDocument(d => localStorage.setItem('grit-save-v1', JSON.stringify(d)), bad);
    await page.reload(); await ready();
    const kinds = await page.evaluate(() => window.__game.vehicles.list.map(v => v.kind));
    assert(!kinds.includes('motorboat') && kinds.every(k => k === 'raft'), JSON.stringify(kinds));
    console.log('PASS over-tank motorboat save is rejected (fresh seed fleet)');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
