// Seeded survival journey, two documents in one browser profile. Rafts are
// regenerated at their moorings. Only grown saplings belong in save.extra.
const assert = require('node:assert/strict');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
    await page.goto(url); await ready();
    const trip = await page.evaluate(() => {
      const g = window.__game, w = g.world, wl = window.__vehicles.WATER_LEVEL;
      g.input.locked = true; g.creatures.setEnabled(false);
      const tick = () => g.update(1 / 30);
      const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
      const interact = () => { key('KeyE', true); key('KeyE', false); };
      const cell = p => `${Math.floor(p.x / 64)},${Math.floor(p.z / 64)}`;
      // A legitimate grown tree is a positive control against dropping *all*
      // extras as a way to avoid phantom oaks. Grow it on dry land at spawn.
      const x = Math.floor(g.player.pos.x) + 6, z = Math.floor(g.player.pos.z);
      const tree = { x: x + 0.5, z: z + 0.5 };
      w.setPlaced({ id: w.placedKey(x,z), type: 'sapling', x, z, y: w.heightAt(tree.x, tree.z), extra: { grow: 0.99999 } });
      tick();
      if (w.placedAt(x,z) || !w.objectById(`extra:${w.placedKey(x,z)}`)) throw Error('control sapling did not grow');

      // Seed 123's third world raft has a clear reverse-paddle route out to sea.
      const boat = g.vehicles.list[2], start = { ...boat.state }, from = cell(start);
      g.player.pos.set(start.x + 2.5 * Math.cos(start.heading), wl - 0.3, start.z - 2.5 * Math.sin(start.heading));
      g.player.vel.set(0,0,0); tick(); interact();
      if (g.vehicles.boarded !== boat) throw Error('natural raft did not board');
      key('KeyS', true);
      for (let i = 0; i < 600 && Math.hypot(boat.state.x-start.x, boat.state.z-start.z) < 12; i++) tick();
      key('KeyS', false);
      const to = cell(boat.state), paddled = Math.hypot(boat.state.x-start.x, boat.state.z-start.z);
      if (to === from || to !== cell(g.player.pos) || paddled < 12) throw Error(`no boarded seam crossing: ${from} -> ${to}, ${paddled} m`);
      interact();
      if (g.vehicles.boarded || !g.player.inWater || boat.state.occupants.length) throw Error('failed water exit');
      // Require an actual post-exit autosave, distinguished from any save made
      // en route. The second document is loaded normally without fresh=1.
      g.inventory.add('scrap', 37);
      let data;
      for (let i = 0; i < 155; i++) {
        tick(); data = JSON.parse(localStorage.getItem('grit-save-v1'));
        if (data && data.inventory.slots.some((s,j) => s === 'scrap' && data.inventory.counts[j] === 37)) break;
      }
      if (!data || !data.inventory.slots.some((s,j) => s === 'scrap' && data.inventory.counts[j] === 37)) throw Error('missing post-exit autosave');
      return { from, to, paddled, tree, savedExtras: data.extra, sites: window.__vehicles.raftSites(w.seed),
        oldHull: { x: boat.state.x, z: boat.state.z } };
    });
    const coords = o => ({ x: o.x, z: o.z });
    assert.deepEqual(trip.savedExtras.map(coords), [trip.tree], 'serialized extras must contain precisely the grown oak');
    const resume = new URL(url); resume.searchParams.delete('fresh');
    await page.goto(resume.href); await ready();
    const after = await page.evaluate(({oldHull, tree}) => {
      const g = window.__game, w = g.world;
      g.input.locked = true; g.creatures.setEnabled(false);
      const pos = o => ({ x:o.x, z:o.z });
      const tick = () => g.update(1/30);
      const forward = n => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code:'KeyW' }));
        for (let i=0; i<n; i++) tick();
        window.dispatchEvent(new KeyboardEvent('keyup', { code:'KeyW' }));
      };
      const hulls = g.vehicles.list.map(v => pos(v.state));
      const expectedIds = g.vehicles.list.map(v => v.id).sort();
      const objects = w.extraObjects;
      const oaks = objects.filter(o => o.type === 'tree_oak');
      const ids = xs => xs.slice().sort().join('|');
      if (ids([...w.vehicles.keys()]) !== ids(expectedIds) || ids(objects.filter(o => o.type === 'raft').map(o => o.id)) !== ids(expectedIds) ||
          ids(w.extraGroup.children.map(o => o.userData.objId)) !== ids([...expectedIds, ...oaks.map(o => o.id)])) throw Error('orphan or duplicate hull/tree registration');
      if (g.vehicles.boarded || g.vehicles.list.some(v => v.state.occupants.length) || w.raycastIgnore != null) throw Error('stale occupant/ignored collider');
      const start = pos(g.player.pos);
      g.input.yaw = 0; forward(30);
      const walked = Math.hypot(start.x-g.player.pos.x,start.z-g.player.pos.z);
      const onFoot = g.player.onGround && !g.player.inWater && !g.player.flying;
      // Revisit the travelled site. Cross its former centre using normal swim
      // physics, so an invisible collider there cannot pass a visual-only test.
      g.player.pos.set(oldHull.x, window.__vehicles.WATER_LEVEL - 0.3, oldHull.z+3);
      g.player.vel.set(0,0,0); g.input.yaw = 0;
      forward(90);
      return { hulls, oaks: oaks.map(pos), scrap:g.inventory.count('scrap'), walked, onFoot,
        swimming:g.player.inWater && !g.vehicles.boarded, pastHull:oldHull.z-g.player.pos.z };
    }, trip);
    assert.deepEqual(after.hulls, trip.sites.map(coords), 'seeded hulls should remoor once per site');
    assert.deepEqual(after.oaks, [trip.tree], 'legitimate tree missing or phantom tree restored');
    assert.equal(after.scrap, 37, 'save was discarded');
    assert.ok(after.onFoot && after.walked > 1 && after.swimming && after.pastHull > 1, JSON.stringify(after));
    assert.deepEqual(errors, []);
    console.log(`PASS ${trip.from} -> ${trip.to}, paddled ${trip.paddled.toFixed(2)} m; restored ${after.hulls.length} moorings, ${after.oaks.length} oak; walked ${after.walked.toFixed(2)} m, swam ${after.pastHull.toFixed(2)} m beyond former hull`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
