// Salvage round trip: overflow loot into the skiff hold, reload aboard and
// unload at base. Fixtures: launch site, an overfull bag and a full hold.
// Loading, refusals, save/reload and unloading all use the helm key path.
const assert = require('node:assert/strict');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');

// Stack caps of the fixture resources (src/game/items.ts).
const MAX = { wood: 500, stone: 100, metal_fragment: 500, cloth: 500, hide: 50, bone: 50 };

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    await page.goto(url('?menu=0&fresh=1&seed=123')); await ready();
    const step = n => page.evaluate(n => { const g = window.__game; for (let i=0;i<n;i++) g.update(1/60); }, n);
    const read = () => page.evaluate(() => {
      const g = window.__game, v = g.vehicles.boarded;
      const totals = {};
      for (let i=0;i<g.inventory.size;i++) if (g.inventory.slots[i]) totals[g.inventory.slots[i]] = (totals[g.inventory.slots[i]] ?? 0) + g.inventory.counts[i];
      for (const c of v?.cargo ?? []) totals[c.id] = (totals[c.id] ?? 0) + c.count;
      return { cargo: v?.cargo, totals, helm: document.querySelector('#raft-helm').textContent };
    });
    await page.evaluate(() => {
      const g = window.__game; g.creatures.setEnabled(false); g.input.locked = true;
      // Fund generously: the recipe cost is rebalanced independently.
      g.inventory.add('wood', 200); g.inventory.add('metal_fragment', 100); g.inventory.add('scrap', 20);
    });
    await page.keyboard.press('q');
    // Long craft list: bring the row fully into view like a player would.
    await page.evaluate(() => document.querySelector('[data-recipe="skiff_kit"]').scrollIntoView({ block: 'center' }));
    await page.click('[data-recipe="skiff_kit"]'); await page.keyboard.press('q');
    assert.equal(await page.evaluate(() => window.__game.inventory.count('skiff_kit')), 1);
    try { await page.waitForFunction('document.pointerLockElement', { polling: 100, timeout: 1500 }); }
    catch { await page.evaluate(() => document.querySelector('#overlay').classList.remove('hidden')); await page.click('#overlay'); }
    await page.waitForFunction('document.pointerLockElement', { polling: 100 });
    await page.evaluate(() => {
      const g = window.__game;
      g.player.pos.set(4000, 11.9, 4000); g.player.vel.set(0,0,0); g.input.yaw = 0; g.input.pitch = -0.3;
      g.inventory.setSelected(g.inventory.slots.indexOf('skiff_kit'));
      g.inventory.add('wood', 1);
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    });
    await step(1); await page.keyboard.press('e'); await step(30);

    // Overflow the bag: every slot full, then stow four stacks in the hold.
    await page.evaluate(MAX => {
      const g = window.__game;
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      for (const [id, n] of Object.entries(MAX)) for (let i = 0; i < 4; i++) g.inventory.add(id, n);
    }, MAX);
    const stow = async id => {
      // Only the hotbar is selectable: bring the stack there first, like a
      // player arranging the quick slots.
      await page.evaluate(id => {
        const g = window.__game;
        let i = g.inventory.slots.indexOf(id);
        if (i >= g.inventory.hotbar) { g.inventory.swap(i, 0); i = 0; }
        g.inventory.setSelected(i);
      }, id);
      await page.keyboard.press('t'); await step(1);
    };
    for (const id of ['wood','stone','metal_fragment','cloth']) await stow(id);
    const stowed = await read();
    assert.deepEqual(stowed.cargo.map(c => c.id), ['wood','stone','metal_fragment','cloth']);
    assert.match(stowed.helm, /Hold 4\/4/);

    // Freed bag slots take fresh salvage; the hold refuses a partial fit and
    // a fifth stack, leaving both sides untouched.
    await page.evaluate(() => { const g=window.__game; g.inventory.add('hide', 50); g.inventory.add('bone', 50); });
    await page.evaluate(() => { const g=window.__game; g.inventory.add('stone', 50); g.inventory.setSelected(g.inventory.slots.lastIndexOf('stone')); });
    const beforeRefusals = await read();
    await page.keyboard.press('t'); await step(1);
    assert.deepEqual((await read()).cargo, beforeRefusals.cargo);
    assert.deepEqual((await read()).totals, beforeRefusals.totals);
    await page.evaluate(() => { const g=window.__game; g.inventory.setSelected(g.inventory.slots.indexOf('hide')); });
    await page.keyboard.press('t'); await step(1);
    assert.deepEqual((await read()).cargo, beforeRefusals.cargo);

    // Bag full again: taking a hold stack must refuse and change neither side.
    await page.evaluate(() => { const g=window.__game; g.inventory.add('wood', 200); });
    const beforeTake = await read();
    await page.keyboard.down('Shift'); await page.keyboard.press('t'); await page.keyboard.up('Shift'); await step(1);
    const refusedTake = await read();
    assert.deepEqual(refusedTake.cargo, beforeTake.cargo);
    assert.deepEqual(refusedTake.totals, beforeTake.totals);
    await page.evaluate(() => window.__game.inventory.remove('wood', 500));
    await page.keyboard.down('Shift'); await page.keyboard.press('t'); await page.keyboard.up('Shift'); await step(1);
    assert.deepEqual((await read()).cargo.map(c => c.id), ['stone','metal_fragment','cloth']);

    // Save, reload: the hold and the seat come back and nothing is
    // duplicated or lost.
    const beforeSave = await read();
    await page.evaluate(() => { const g=window.__game; g.save(); });
    const payload = await page.evaluate(() => JSON.parse(localStorage.getItem('grit-save-v1')).vehicles);
    const skiff = payload.hulls.find(h => h.state.kind === 'skiff');
    assert.deepEqual(skiff.cargo, beforeSave.cargo);
    assert.equal(skiff.state.occupants[0], 'local');
    await page.reload(); await ready();
    const restored = await read();
    assert.deepEqual(restored.cargo, beforeSave.cargo);
    assert.deepEqual(restored.totals, beforeSave.totals);

    // Unload at base: empty pack, take every hold stack back.
    await page.evaluate(() => { const g=window.__game; g.input.locked = true; g.creatures.setEnabled(false); g.inventory.slots.fill(null); g.inventory.counts.fill(0); });
    for (let i = 0; i < 3; i++) { await page.keyboard.down('Shift'); await page.keyboard.press('t'); await page.keyboard.up('Shift'); await step(1); }
    const unloaded = await read();
    const expected = {};
    for (const c of beforeSave.cargo) expected[c.id] = c.count;
    assert.deepEqual(unloaded.cargo, []);
    assert.deepEqual(unloaded.totals, expected);
    assert.deepEqual(errors, []);
    console.log(`PASS overflow salvage round trip: hold ${beforeSave.cargo.map(c => c.id + ' ' + c.count).join(', ')} reloaded aboard and conserved into the bag`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
