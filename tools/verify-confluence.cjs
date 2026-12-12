// GRIT human-flow confluence battery - headless puppeteer.
//
// Pins the cross-system chains docs/CONFLUENCE-AUDIT.md found broken, each
// replayed with real keys, clicks and raycasts on a fresh seed-123 survivor:
//   - inventory panel: click-to-swap moves a backpack item to the hotbar and
//     the Wear button equips armour in a solo world
//   - shelter: a placed hut (foundation, wall, door, roof) can be entered
//     through its open door, the shut door blocks, and the player can stand
//     inside a closed hut; the last wall can be placed from inside
//   - shelter vs fauna: a wolf hunting the player outside the open door
//     neither follows into the shut hut nor strikes through it, but still
//     bites a player outside (control)
//   - sleeping bag: crafted, placed with right-click, and a death wakes the
//     player at the bag, also after a save and reload; no bag = world spawn
//   - campfire: the cook receipt names the meal once and matches the bag
//   - online (loopback server): the Q panel affords recipes from the server's
//     counts; the inventory panel shows the bag's own layout, and click-swap
//     and drag both move on the server receipt even when Q was closed just
//     before Tab (a late pointer lock must not capture the panel)
//
// Usage: node tools/verify-confluence.cjs
// Requires: a preview server (verify-all starts one and sets GRIT_URL).

const puppeteer = require('./puppeteer.cjs');
const preview = require('./preview-url.cjs');

const URL = preview('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game, w = g.world, inv = g.inventory, T = window.__THREE;
const p = g.player.pos;
const canvas = document.querySelector('canvas');
const tick = (n = 1) => { for (let i = 0; i < n; i++) g.update(1 / 30); };
const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
const tap = (code) => { key(code, true); key(code, false); };
const mouse = (button, down) => (down ? canvas : window).dispatchEvent(new MouseEvent(down ? 'mousedown' : 'mouseup', { button }));
const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aim = (x, y, z) => {
  const e = eye(), dx = x - e.x, dy = y - e.y, dz = z - e.z;
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.atan2(dy, Math.hypot(dx, dz))));
};
const ground = (x, z) => w.heightAt(x, z);
const toasts = () => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim());
const clearBag = () => { inv.slots.fill(null); inv.counts.fill(0); inv.selected = 0; inv.onChange?.(); };
const slotEl = (i) => document.querySelector('#menu-inv .inv-slot[data-slot="' + i + '"]');
// The human path to a backpack item: Tab, click it, click hotbar slot 6, Tab, 6.
const equip = (id) => {
  let i = inv.slots.indexOf(id); if (i < 0) return false;
  if (i >= inv.hotbar) {
    tap('Tab'); tick(1);
    slotEl(i).click(); slotEl(5).click();
    tap('Tab'); tick(1); i = 5;
  }
  tap('Digit' + (i + 1)); tick(1);
  return inv.selectedId() === id;
};
const rmbAt = (x, y, z) => { aim(x, y, z); tick(1); mouse(2, true); tick(1); mouse(2, false); tick(1); };
const craft = (id, n = 1) => {
  tap('KeyQ'); tick(1);
  let got = 0;
  for (let k = 0; k < n; k++) {
    const b = document.querySelector('button[data-recipe="' + id + '"]');
    const c0 = inv.count(id);
    if (b && !b.disabled) b.click();
    got += inv.count(id) - c0;
  }
  tap('KeyQ'); tick(1);
  return got;
};
const clearCell = (r0, r1) => {
  for (let r = r0; r <= r1; r++) for (let i = 0; i < 32; i++) {
    const a = i * Math.PI / 16, x = Math.floor(p.x + Math.sin(a) * r), z = Math.floor(p.z + Math.cos(a) * r);
    if (ground(x + .5, z + .5) < 13.5 || w.slopeAt(x + .5, z + .5) > .2) continue;
    if (w.objectsNear(x + .5, z + .5, 2.5).some((o) => o.hp > 0)) continue;
    let free = true;
    for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) if (w.hasAny(x + ox, z + oz, 0)) free = false;
    if (free) return { x, z };
  }
  return null;
};
const DX = [0, 1, 0, -1], DZ = [-1, 0, 1, 0];
// Chunk streaming is budgeted by wall-clock time, so a busy machine builds
// fewer chunks per tick. Tick until every chunk in range exists, so a check
// starts from the same world however fast the frames ran.
const settle = () => {
  const C = 64, R = g.renderDist, p0 = g.player.pos;
  const missing = () => {
    const pcx = Math.floor(p0.x / C), pcz = Math.floor(p0.z / C);
    for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++)
      if (dx * dx + dz * dz <= R * R && !w.getChunk(pcx + dx, pcz + dz)) return true;
    return false;
  };
  for (let i = 0; i < 900 && missing(); i++) tick(1);
};
const stand = (x, z, y) => { g.player.spawn(x, Math.max(ground(x, z), y ?? -Infinity), z); settle(); tick(3); };
const fromCentre = (f) => +Math.hypot(p.x - f.x - .5, p.z - f.z - .5).toFixed(2);
`;

(async () => {
  const browser = await puppeteer.launch({
    headless: true, // never a visible window
    executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.evaluateOnNewDocument(() => {
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
    // Creature brains roll Math.random (wander targets, idle holds, flee
    // distances). Seed it so the same ticks replay the same hunt on a quiet
    // or a busy machine (mulberry32).
    let s = 0x6a09e667;
    Math.random = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  });

  const boot = async (url) => {
    await page.goto(url, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction('!!window.__game', { timeout: 300000, polling: 100 });
    // Fauna stays on (the wolf checks need real AI) but nothing streams in:
    // only the creatures a check places exist.
    await page.evaluate(() => {
      const g = window.__game;
      g.input.locked = true;
      g.creatures.spawnPending = () => {};
      for (let i = 0; i < 60; i++) g.update(1 / 30);
      // Finish streaming the view (wall-clock budgeted, see settle in H).
      const R = g.renderDist, p = g.player.pos, cx = Math.floor(p.x / 64), cz = Math.floor(p.z / 64);
      const missing = () => {
        for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++)
          if (dx * dx + dz * dz <= R * R && !g.world.getChunk(cx + dx, cz + dz)) return true;
        return false;
      };
      for (let i = 0; i < 900 && missing(); i++) g.update(1 / 30);
    });
  };
  await boot(URL);
  await page.waitForFunction('window.__game.creatures.protos.has("wolf")', { timeout: 120000, polling: 200 });

  const CTX = {};
  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok === true);
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('inventory: click-to-swap moves a backpack item to the hotbar (solo)', `
    clearBag();
    inv.add('rock', 1);
    for (const id of ['wood', 'stone', 'cloth', 'scrap', 'metal_ore', 'sulfur_ore']) inv.add(id, 5);
    inv.add('bandage', 2);
    const from = inv.slots.indexOf('bandage');
    const before = inv.slots[5];
    tap('Tab'); tick(1);
    const open = g.menus.open;
    slotEl(from).click(); slotEl(5).click();
    const after5 = inv.slots[5], afterFrom = inv.slots[from];
    tap('Tab'); tick(1);
    tap('Digit6'); tick(1);
    return { ok: open === 'inv' && from >= inv.hotbar && after5 === 'bandage' && afterFrom === before && inv.selectedId() === 'bandage',
      open, from, after5, afterFrom, before, selected: inv.selectedId() };
  `);

  await run('inventory: the Wear button equips and removes armour (solo)', `
    clearBag();
    inv.add('rock', 1); inv.add('hide_vest', 1);
    tap('Tab'); tick(1);
    const i = inv.slots.indexOf('hide_vest');
    slotEl(i).click();
    const wear = document.querySelector('#menu-inv [data-equip="hide_vest"]');
    if (wear) wear.click();
    const worn = inv.equippedArmour;
    const again = document.querySelector('#menu-inv [data-equip="hide_vest"]');
    if (again) again.click();
    const off = inv.equippedArmour;
    tap('Tab'); tick(1);
    return { ok: !!wear && worn === 'hide_vest' && !!again && off === null, button: !!wear, worn, off };
  `);

  CTX.hut = await run('shelter: craft and place a foundation, wall, door and roof with real clicks', `
    clearBag();
    inv.add('rock', 1); inv.add('wood', 900);
    const made = ['foundation', 'wall', 'door', 'roof'].map((id) => craft(id));
    const c = clearCell(3, 8);
    if (!c) return { ok: false, reason: 'no clear cell' };
    equip('foundation');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const f = w.placedAt(c.x, c.z);
    if (!f || f.type !== 'foundation') return { ok: false, reason: 'foundation', toast: toasts().pop() };
    // Wall on the far edge, door on the near one: stand east, then south.
    stand(f.x + .5, f.z - 2, f.y); equip('wall'); rmbAt(f.x + .5, f.y + .16, f.z + .5);
    stand(f.x + .5, f.z + 3, f.y); equip('door'); rmbAt(f.x + .5, f.y + .16, f.z + .5);
    equip('roof'); rmbAt(f.x + .5, f.y + 1.6, f.z + .5);
    const cell = w.placedInCell(f.x, f.z);
    const wall = cell.find((q) => q.type === 'wall'), door = cell.find((q) => q.type === 'door'), roof = cell.find((q) => q.type === 'roof');
    return { ok: made.every((n) => n === 1) && !!wall && !!door && !!roof && wall.edge !== door.edge,
      made, f: { x: f.x, z: f.z, y: +f.y.toFixed(2) }, wallEdge: wall && wall.edge, doorEdge: door && door.edge, roofLevel: roof && roof.level };
  `);

  await run('shelter: walk in through the open door; the shut door blocks', `
    const f = w.placedAt(ctx.hut.f.x, ctx.hut.f.z);
    const door = w.placedInCell(f.x, f.z).find((q) => q.type === 'door');
    const fx = f.x + .5 + DX[door.edge] * .5, fz = f.z + .5 + DZ[door.edge] * .5;
    const ox = fx + DX[door.edge] * 2.5, oz = fz + DZ[door.edge] * 2.5;
    const walkIn = () => {
      stand(ox, oz, f.y);
      aim(f.x + .5, f.y + 1.5, f.z + .5); g.input.pitch = 0;
      key('KeyW', true); tick(60); key('KeyW', false); tick(2);
      return fromCentre(f);
    };
    stand(ox, oz, f.y); aim(fx, door.y + 1, fz); tick(1); tap('KeyE'); tick(1);
    const opened = w.doorOpen(door);
    const inOpen = walkIn();
    stand(ox, oz, f.y); aim(fx, door.y + 1, fz); tick(1); tap('KeyE'); tick(1);
    const shut = !w.doorOpen(door);
    const inShut = walkIn();
    return { ok: opened && inOpen < 0.35 && shut && inShut > 0.75, opened, inOpen, shut, inShut };
  `);

  await run('shelter: close the hut from inside and stand in it', `
    const f = w.placedAt(ctx.hut.f.x, ctx.hut.f.z);
    inv.add('wall', 2);
    const taken = w.placedInCell(f.x, f.z).filter((q) => q.edge >= 0).map((q) => q.edge);
    const open = [0, 1, 2, 3].filter((e) => !taken.includes(e));
    // The first open edge from outside, the last one from inside the hut.
    const e0 = open[0];
    stand(f.x + .5 + DX[e0] * 2.2, f.z + .5 + DZ[e0] * 2.2, f.y);
    equip('wall'); rmbAt(f.x + .5, f.y + .16, f.z + .5);
    stand(f.x + .5, f.z + .5, f.y + .15);
    equip('wall');
    rmbAt(f.x + .5 + DX[open[1]] * .35, f.y + .16, f.z + .5 + DZ[open[1]] * .35);
    const edges = w.placedInCell(f.x, f.z).filter((q) => q.edge >= 0).map((q) => q.edge).sort();
    stand(f.x + .5, f.z + .5, f.y + .15); tick(30);
    const inside = fromCentre(f);
    return { ok: edges.join() === '0,1,2,3' && inside < 0.05, edges, inside, open, toast: toasts().pop() };
  `);

  await run('shelter vs fauna: a wolf hunting the player cannot follow into the shut hut or bite through it', `
    const f = w.placedAt(ctx.hut.f.x, ctx.hut.f.z);
    const door = w.placedInCell(f.x, f.z).find((q) => q.type === 'door');
    const fx = f.x + .5 + DX[door.edge] * .5, fz = f.z + .5 + DZ[door.edge] * .5;
    const toggle = () => { aim(fx, door.y + 1, fz); tick(1); tap('KeyE'); tick(1); };
    // Open the door from inside and step out in front of it, in plain view
    // of a wolf 7 m further out.
    stand(f.x + .5, f.z + .5, f.y + .15); toggle();
    const opened = w.doorOpen(door);
    const ox = fx + DX[door.edge] * 2, oz = fz + DZ[door.edge] * 2;
    stand(ox, oz, f.y);
    const id = g.creatures.spawnAt('wolf', ox + DX[door.edge] * 7, oz + DZ[door.edge] * 7);
    const L = () => g.creatures.live.get(id)?.c;
    const HUNT = new Set(['stalk', 'pursue', 'attack']);
    let hunting = false;
    for (let i = 0; i < 1800 && !hunting; i++) { tick(1); hunting = HUNT.has(L()?.state); }
    // The player ducks inside and shuts the door.
    stand(f.x + .5, f.z + .5, f.y + .15); toggle();
    const shut = !w.doorOpen(door);
    g.survival.stats.health = 100;
    let hits = 0; const prev = g.creatures.onPlayerHit;
    g.creatures.onPlayerHit = (...a) => { hits++; prev(...a); };
    let minD = 99; const states = new Set();
    for (let i = 0; i < 300; i++) {
      tick(1);
      const c = L(); if (!c) break;
      states.add(c.state);
      minD = Math.min(minD, Math.hypot(c.group.position.x - p.x, c.group.position.z - p.z));
    }
    g.creatures.onPlayerHit = prev;
    // Keep the wolf for the control check.
    window.__wolf = id;
    return { ok: opened && hunting && shut && minD > 0.6 && hits === 0 && g.survival.stats.health > 99,
      opened, hunting, shut, states: [...states], minD: +minD.toFixed(2), hits };
  `);

  await run('shelter vs fauna (control): the same wolf bites a player outside', `
    const f = w.placedAt(ctx.hut.f.x, ctx.hut.f.z);
    const id = window.__wolf, c = g.creatures.live.get(id)?.c;
    if (!c) return { ok: false, reason: 'wolf gone' };
    // A wolf that gave up forgives the player for a while unless provoked:
    // stay in the hut until that has passed, then step out next to it.
    tick(Math.ceil(c.senses.forgive * 30) + 30);
    stand(c.group.position.x + 2, c.group.position.z + .5);
    g.survival.stats.health = 100;
    let hits = 0; const prev = g.creatures.onPlayerHit;
    g.creatures.onPlayerHit = (...a) => { hits++; prev(...a); };
    for (let i = 0; i < 150 && !hits; i++) tick(1);
    g.creatures.onPlayerHit = prev;
    g.creatures.damage(id, 9999, c.group.position.x, c.group.position.y, c.group.position.z);
    tick(90);
    g.survival.stats.health = 100;
    return { ok: hits > 0, hits };
  `);

  CTX.bag = await run('sleeping bag: crafted from cloth and placed with right-click', `
    inv.add('cloth', 30);
    const made = craft('sleeping_bag');
    stand(p.x + 12, p.z);
    const c = clearCell(2, 6);
    if (!c) return { ok: false, reason: 'no cell' };
    equip('sleeping_bag');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const bag = w.placedAt(c.x, c.z);
    return { ok: made === 1 && !!bag && bag.type === 'sleeping_bag' && inv.count('sleeping_bag') === 0,
      made, placed: bag && bag.type, x: bag && bag.x, z: bag && bag.z, toast: toasts().pop() };
  `);

  await run('sleeping bag: a death wakes the player at the bag', `
    const bag = w.placedAt(ctx.bag.x, ctx.bag.z);
    stand(p.x + 40, p.z);
    g.survival.stats.health = 0.01; g.survival.stats.thirst = 0;
    tick(3);
    const d = Math.hypot(p.x - bag.x - .5, p.z - bag.z - .5);
    const toast = toasts().filter((t) => /died/i.test(t)).pop();
    return { ok: d < 0.01 && g.survival.stats.health === 100 && /sleeping bag/i.test(toast || ''), d: +d.toFixed(3), toast };
  `);

  await run('sleeping bag: survives save and reload as the respawn point', `
    g.save();
    const saved = JSON.parse(localStorage.getItem(g.saveKey)).placed.filter((q) => q.type === 'sleeping_bag').length;
    return { ok: saved === 1, saved };
  `);
  await boot(preview('?menu=0&seed=123&time=12'));
  await run('sleeping bag: after reload a death still wakes at the bag', `
    const bag = w.placedAt(ctx.bag.x, ctx.bag.z);
    if (!bag || bag.type !== 'sleeping_bag') return { ok: false, reason: 'bag missing after reload' };
    stand(p.x + 40, p.z);
    g.survival.stats.health = 0.01; g.survival.stats.thirst = 0;
    tick(3);
    const d = Math.hypot(p.x - bag.x - .5, p.z - bag.z - .5);
    return { ok: d < 0.01, d: +d.toFixed(3) };
  `);

  await run('sleeping bag (control): with the bag gone a death wakes at the world spawn', `
    const bag = w.placedAt(ctx.bag.x, ctx.bag.z);
    w.damagePlaced(bag, 999, 'melee');
    const spawn = g.spawnPoint;
    stand(p.x + 40, p.z);
    g.survival.stats.health = 0.01; g.survival.stats.thirst = 0;
    tick(3);
    const d = Math.hypot(p.x - spawn.x, p.z - spawn.z);
    const toast = toasts().filter((t) => /died/i.test(t)).pop();
    return { ok: !w.placedAt(ctx.bag.x, ctx.bag.z) && d < 0.01 && /spawn/i.test(toast || ''), d: +d.toFixed(3), toast };
  `);

  await run('campfire: the cook receipt names the meal once and matches the bag', `
    clearBag();
    inv.add('rock', 1); inv.add('wood', 100); inv.add('meat', 1);
    craft('campfire');
    const c = clearCell(2, 3);
    equip('campfire');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const fire = w.placedAt(c.x, c.z);
    if (!fire) return { ok: false, reason: 'no fire' };
    aim(fire.x + .5, fire.y + .25, fire.z + .5); tick(1); tap('KeyE'); tick(1);
    const panel = g.menus.open;
    const b = document.querySelector('button[data-cook="cooked_meat"]');
    if (b && !b.disabled) b.click();
    tick(1);
    const toast = toasts().pop() || '';
    g.menus.close(); tick(1);
    return { ok: panel === 'cook' && inv.count('cooked_meat') === 1 && inv.count('meat') === 0 && toast === 'Cooked Meat ready',
      panel, toast, cooked: inv.count('cooked_meat') };
  `);

  // Online: the Q panel pays from the server's counts, and the inventory
  // panel's two gestures ask the server first and move on its receipt.
  {
    const { listen } = require('./raft-test-server.cjs');
    const { game, server, tick } = await listen(123);
    const { addItem } = await import('../src/net/sim/SimPlayer.ts');
    const clock = setInterval(tick, 50);
    const ctx = await browser.createBrowserContext();
    const record = (name, ok, detail) => {
      results.push({ name, ok });
      console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 400));
    };
    // Under a busy machine the page load and world boot are the slow part,
    // not the server: wait for each phase on its own budget (the same ones
    // the solo page uses) and name the phase that ran out instead of
    // throwing out of the battery.
    const phases = {};
    const phase = async (label, fn) => {
      const t0 = Date.now();
      try { return await fn(); } finally { phases[label] = Date.now() - t0; }
    };
    try {
      const mp = await ctx.newPage();
      await mp.setViewport({ width: 1280, height: 720 });
      mp.on('pageerror', (e) => pageErrors.push('online: ' + e.message));
      await phase('load', () => mp.goto(preview(`?menu=0&fresh=1&seed=123&name=Ann&server=ws://127.0.0.1:${server.address().port}`),
        { waitUntil: 'load', timeout: 120000 }));
      // Boot runs in real time and was measured at 26-39 s with every core
      // busy, one outlier at 129 s; how fast it boots is not asserted here.
      await phase('boot', () => mp.waitForFunction('!!window.__game', { timeout: 300000, polling: 100 }));
      await phase('snapshot', () => mp.waitForFunction('window.__game?.multiplayer?.net.lastSnapshot?.tick > 0', { polling: 100, timeout: 90000 }));
      console.log('online phases (ms): ' + JSON.stringify(phases));
      const id = await mp.evaluate(() => { window.__game.render = () => {}; return window.__game.multiplayer.net.playerId; });
      const sim = game.sim.players.get(id);
      // Server-side counts the local bag has not seen yet (no receipt so far).
      for (const [it, n] of [['wood', 20], ['stone', 20], ['cloth', 8], ['scrap', 5], ['metal_ore', 3]]) addItem(sim, it, n);
      await mp.keyboard.press('KeyQ');
      const afford = await mp.waitForFunction(() => {
        const b = document.querySelector('button[data-recipe="bandage"]');
        return b && !b.disabled;
      }, { polling: 100, timeout: 30000 }).then(() => true, () => false);
      record('craft online: the Q panel affords a recipe the server bag can pay', afford,
        { server: sim.inventory.cloth, local: await mp.evaluate(() => window.__game.inventory.count('cloth')) });

      const name = 'inventory online: the panel shows the bag layout; click-swap and drag move on the receipt';
      if (!afford) record(name, false, { skipped: 'no bandages: the craft panel stayed disabled' });
      else {
        for (let k = 0; k < 2; k++) {
          await mp.click('button[data-recipe="bandage"]');
          await mp.waitForFunction((n) => window.__game.inventory.count('bandage') === n, { polling: 50, timeout: 30000 }, k + 1);
        }
        await mp.keyboard.press('KeyQ');
        await mp.keyboard.press('Tab');
        await mp.waitForFunction(() => window.__game.menus.open === 'inv', { polling: 50, timeout: 30000 });
        // What the panel shows and what the bag holds, slot by slot.
        const layout = () => mp.evaluate(() => ({
          panel: [...document.querySelectorAll('#menu-inv .inv-slot')].slice(0, 12)
            .map((e) => e.querySelector('[data-item]')?.dataset.item ?? null),
          bag: window.__game.inventory.slots.slice(0, 12),
        }));
        const same = (l) => l.panel.every((it, i) => it === (l.bag[i] || null));
        const moved = (i) => mp.waitForFunction((i) => window.__game.inventory.slots[i] === 'bandage'
          && document.querySelector(`#menu-inv .inv-slot[data-slot="${i}"] [data-item]`)?.dataset.item === 'bandage',
        { polling: 50, timeout: 30000 }, i).then(() => true, () => false);
        const centre = async (i) => {
          const bb = await (await mp.$(`#menu-inv .inv-slot[data-slot="${i}"]`)).boundingBox();
          return { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
        };
        const before = await layout();
        const a = before.panel.indexOf('bandage'), b = 5;
        // Click-to-swap: two taps, the intent, then the receipt.
        await mp.evaluate((a, b) => {
          for (const i of [a, b]) document.querySelector(`#menu-inv .inv-slot[data-slot="${i}"]`).click();
        }, a, b);
        const clickedOk = await moved(b);
        const clicked = await layout();
        // Q closed just before Tab: a late pointer lock must not capture the panel.
        const freeCursor = await mp.evaluate(() => !document.pointerLockElement);
        // Drag it back with the pointer.
        const from = await centre(b), to = await centre(a);
        await mp.mouse.move(from.x, from.y);
        await mp.mouse.down();
        for (let k = 1; k <= 8; k++) await mp.mouse.move(from.x + (to.x - from.x) * k / 8, from.y + (to.y - from.y) * k / 8);
        await mp.mouse.up();
        const draggedOk = await moved(a);
        const dragged = await layout();
        record(name, same(before) && clickedOk && same(clicked) && freeCursor && draggedOk && same(dragged) && sim.inventory.bandage === 2,
          { a, layoutMatches: same(before), clickedOk, freeCursor, draggedOk, dragged: dragged.bag.slice(0, 9) });
      }
    } catch (e) {
      record('online: the loopback session ran to the end', false, { error: String(e && e.message || e).slice(0, 200), phases });
    } finally {
      clearInterval(clock);
      await ctx.close();
      server.close();
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length || pageErrors.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
