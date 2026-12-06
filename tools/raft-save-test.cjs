// Production-page persistence contract. Freeze rAF so reload has no time to
// advance the simulation. Compare the actual localStorage document to live
// state on BOTH sides of navigation, not serialize() to itself.
const assert = require('node:assert/strict');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    const reload = async () => { await page.reload(); await ready(); };
    await page.goto(url('?menu=0&fresh=1&seed=123'));
    await ready();

    const before = await page.evaluate(() => {
      const g = window.__game;
      const [v, lost] = g.vehicles.list;
      const start = { ...v.state };
      g.vehicles.tryBoard(start.x, start.z, start.y);
      for (let i = 0; i < 120; i++) g.vehicles.update(1 / 60, { throttle: 1, steer: 0.5 });
      g.world.objectById(v.id).hp -= 7;
      g.world.deplete(g.world.objectById(lost.id)); // before next vehicle tick
      g.save();
      return { id: v.id, lost: lost.id, hp: g.world.objectById(v.id).hp, state: v.state,
        distance: Math.hypot(v.state.x - start.x, v.state.z - start.z), turn: v.state.heading - start.heading,
        saved: JSON.parse(localStorage.getItem('grit-save-v1')) };
    });
    const fleet = before.saved.vehicles;
    assert(before.distance > 1 && Math.abs(before.turn) > 0.1);
    assert.deepEqual(fleet.hulls.find(h => h.id === before.id), { id: before.id, hp: before.hp, state: before.state });
    assert(!fleet.hulls.some(h => h.id === before.lost));
    await reload();
    const after = await page.evaluate(({ id, lost }) => {
      const g = window.__game, v = g.vehicles.boarded;
      return { id: v?.id, state: v?.state, hp: g.world.objectById(id)?.hp,
        seatError: v && g.player.pos.distanceTo(v.seatPosition(new window.__THREE.Vector3())),
        ignored: g.world.raycastIgnore, lost: !!g.world.objectById(lost) || g.world.vehicles.has(lost),
        ids: g.vehicles.list.map(h => h.id) };
    }, { id: before.id, lost: before.lost });
    assert.deepEqual(after, { id: before.id, state: before.state, hp: before.hp, seatError: 0,
      ignored: before.id, lost: false, ids: fleet.hulls.map(h => h.id) });
    console.log(`PASS saved and reloaded aboard: ${before.distance.toFixed(2)} m, ${before.turn.toFixed(2)} rad, ${before.hp} HP; lost hull absent`);

    await page.evaluate(() => {
      const g = window.__game;
      for (const v of g.vehicles.list) g.world.deplete(g.world.objectById(v.id));
      g.save();
    });
    await reload();
    assert.deepEqual(await page.evaluate(() => {
      const g = window.__game;
      return [g.vehicles.list.length, g.vehicles.boarded, g.world.raycastIgnore, g.vehicles.spawnRaft(4000, 4000).id];
    }), [0, null, null, `raft:${fleet.nextId}`]);
    console.log('PASS destroyed fleet stays empty; retired IDs are not reused');

    // Model an old-format save using the actual payload, injected on next
    // navigation after beforeunload has finished writing the outgoing save.
    const legacy = before.saved;
    delete legacy.vehicles;
    legacy.objHp[before.lost] = 0;
    await page.evaluateOnNewDocument(data => localStorage.setItem('grit-save-v1', JSON.stringify(data)), legacy);
    await reload();
    assert.deepEqual(await page.evaluate(() => {
      const g = window.__game;
      return [g.vehicles.list.map(v => v.id), g.vehicles.boarded, g.inventory.count('rock')];
    }), [fleet.hulls.map(h => h.id), null, 1]);
    console.log('PASS legacy save restores seed fleet, honours old destruction marks, retains inventory');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
