// Replay one dismounted seam-crossing autosave in two fresh documents. Only
// a legacy save without vehicles should regenerate rafts at their moorings.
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
      return { from, to, paddled, tree, data, id: boat.id, sites: window.__vehicles.raftSites(w.seed),
        mooring: { x: start.x, z: start.z }, moved: { x: boat.state.x, z: boat.state.z } };
    });
    const coords = o => ({ x: o.x, z: o.z });
    assert.deepEqual(trip.data.extra.map(coords), [trip.tree], 'serialized extras must contain precisely the grown oak');
    assert.equal(trip.data.vehicles?.version, 1, 'post-exit autosave missing v1 fleet');
    const saved = trip.data.vehicles.hulls.find(h => h.id === trip.id);
    assert.deepEqual(coords(saved.state), trip.moved, 'autosave lost the paddled position');
    assert.deepEqual(saved.state.occupants, [], 'autosave retained the dismounted rider');
    const resume = new URL(url); resume.searchParams.delete('fresh');
    await page.close();
    const inspect = clearSite => {
      const g = window.__game, w = g.world;
      g.input.locked = true; g.creatures.setEnabled(false);
      const pos = o => ({ x:o.x, z:o.z });
      const tick = () => g.update(1/30);
      const forward = n => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code:'KeyW' }));
        for (let i=0; i<n; i++) tick();
        window.dispatchEvent(new KeyboardEvent('keyup', { code:'KeyW' }));
      };
      const hulls = g.vehicles.list.map(v => {
        const ref = w.vehicles.get(v.id), obj = w.objectById(v.id);
        for (const other of [ref, obj, v.group.position]) {
          if (!other || Math.hypot(v.state.x-other.x, v.state.z-other.z) > 1e-6) throw Error(`stale hull registration: ${v.id}`);
        }
        return { id: v.id, ...pos(v.state) };
      });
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
      // Legacy: swim through the vacated travelled site. Current: swim through
      // the original mooring. An invisible stale hull must not block movement.
      g.player.pos.set(clearSite.x, window.__vehicles.WATER_LEVEL - 0.3, clearSite.z+3);
      g.player.vel.set(0,0,0); g.input.yaw = 0;
      forward(90);
      return { hulls, oaks: oaks.map(pos), scrap:g.inventory.count('scrap'), walked, onFoot,
        swimming:g.player.inWater && !g.vehicles.boarded, pastHull:clearSite.z-g.player.pos.z };
    };
    for (const format of ['current', 'legacy']) {
      const data = { ...trip.data };
      if (format === 'legacy') delete data.vehicles; // missing key, not an empty or invalid fleet
      const ctx = await browser.createBrowserContext();
      try {
        const reader = await ctx.newPage();
        reader.on('pageerror', e => errors.push(e.message));
        // Install the exact payload before the app starts. No previous game's
        // beforeunload save can replace the legacy fixture with a v1 fleet.
        await reader.evaluateOnNewDocument(raw => {
          window.requestAnimationFrame = () => 1;
          localStorage.setItem('grit-save-v1', raw);
        }, JSON.stringify(data));
        await reader.goto(resume.href);
        await reader.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
        const after = await reader.evaluate(inspect, format === 'current' ? trip.mooring : trip.moved);
        const expected = trip.sites.map((s,i) => ({ id:`raft:${i}`, ...coords(s) }));
        if (format === 'current') Object.assign(expected.find(h => h.id === trip.id), trip.moved);
        const byId = (a,b) => a.id.localeCompare(b.id);
        assert.deepEqual(after.hulls.sort(byId), expected.sort(byId), `${format}: missing, misplaced or duplicate hull`);
        assert.deepEqual(after.oaks, [trip.tree], `${format}: missing or phantom oak`);
        assert.equal(after.scrap, 37, `${format}: save discarded`);
        assert.ok(after.onFoot && after.walked > 1 && after.swimming && after.pastHull > 1, JSON.stringify(after));
        console.log(`PASS ${format}: ${trip.id} ${format === 'current' ? 'restored at saved position' : 'remoored'}, ${after.hulls.length} hulls, 1 oak, 37 scrap, swam ${after.pastHull.toFixed(2)} m beyond vacant site`);
      } finally { await ctx.close(); }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
