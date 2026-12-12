// Human-flow confluence probe (diagnostic, not a battery). Plays the solo
// loop with real keys, clicks and raycasts, renders a frame per step and
// records the secondary effects of each action. Findings feed
// docs/CONFLUENCE-AUDIT.md; broken chains are pinned in verify-confluence.
//
//   GRIT_URL=http://127.0.0.1:4199 node tools/confluence-probe.cjs [outDir] [--only a,b]
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const preview = require('./preview-url.cjs');

const args = process.argv.slice(2);
const OUT = args.find((a) => !a.startsWith('--')) || '/tmp/opencode/grit-confluence';
const onlyArg = args.indexOf('--only');
const ONLY = onlyArg >= 0 ? args[onlyArg + 1].split(',') : null;

const H = `
const g = window.__game, w = g.world, inv = g.inventory, T = window.__THREE;
const p = g.player.pos;
const canvas = document.querySelector('canvas');
const tick = (n = 1, dt = 1 / 30) => { for (let i = 0; i < n; i++) g.update(dt); };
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
const lastToast = () => { const t = toasts(); return t[t.length - 1] || ''; };
// Backpack items reach the hotbar the human way: Tab, click the item, click slot 6.
const equip = (id) => {
  let i = inv.slots.indexOf(id); if (i < 0) return false;
  if (i >= inv.hotbar) {
    tap('Tab'); tick(1);
    for (const s of [i, 5]) document.querySelector('.inv-slot[data-slot="' + s + '"]').click();
    tap('Tab'); tick(1); i = 5;
  }
  tap('Digit' + (i + 1)); tick(1);
  return inv.selectedId() === id;
};
const give = (id, n) => inv.add(id, n);
const clearBag = () => { inv.slots.fill(null); inv.counts.fill(0); inv.selected = 0; };
const bag = () => Object.fromEntries(inv.slots.map((s, i) => s && [s, 0]).filter(Boolean).map(([s]) => [s, inv.count(s)]));
const clearCell = (r0 = 2, r1 = 4) => {
  for (let r = r0; r <= r1; r++) for (let i = 0; i < 32; i++) {
    const a = i * Math.PI / 16, x = Math.floor(p.x + Math.sin(a) * r), z = Math.floor(p.z + Math.cos(a) * r);
    if (ground(x + .5, z + .5) < 13.5 || w.slopeAt(x + .5, z + .5) > .2) continue;
    if (w.objectsNear(x + .5, z + .5, 1.6).some((o) => o.hp > 0)) continue;
    if (w.hasAny(x, z, 0)) continue;
    return { x, z };
  }
  return null;
};
const rmbAt = (x, y, z) => { aim(x, y, z); tick(1); mouse(2, true); tick(1); mouse(2, false); tick(1); };
const pressE = (x, y, z) => { if (x !== undefined) { aim(x, y, z); tick(1); } tap('KeyE'); tick(1); };
const draw = () => g.render();
`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    headless: true, // never a visible window
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const findings = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
  });
  const boot = async (query = '?menu=0&fresh=1&seed=123&time=12') => {
    await page.goto(preview(query), { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    await page.evaluate(() => { const g = window.__game; g.input.locked = true; for (let i = 0; i < 90; i++) g.update(1 / 30); });
  };
  const ev = (body, arg) => page.evaluate(new Function('arg', 'return (function () {' + H + '\n' + body + '\n})();'), arg);
  const shot = async (name) => {
    await ev('draw();');
    await page.screenshot({ path: path.join(OUT, name + '.png') });
  };
  const step = async (name, body, arg) => {
    if (ONLY && !ONLY.some((o) => name.startsWith(o))) return null;
    let r;
    try { r = await ev(body, arg); } catch (e) { r = { error: String(e).slice(0, 400) }; }
    console.log(`== ${name}\n${JSON.stringify(r)}`);
    findings.push({ name, r });
    try { await shot(name.replace(/[^a-z0-9]+/gi, '-')); } catch { /* render failure is a finding of its own */ }
    return r;
  };

  await boot();
  await step('01-spawn', `
    return { pos: [p.x, p.y, p.z].map((v) => +v.toFixed(2)), bag: bag(), hp: g.survival.stats.health,
      sandbox: g.sandbox, time: +g.timeOfDay?.toFixed?.(3), creatures: g.creatures.list().length };
  `);

  await step('02-gather', `
    g.creatures.setEnabled(false);
    equip('rock');
    const tree = w.objectsNear(p.x, p.z, 60).filter((o) => o.hp > 0 && /tree/.test(o.type)).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
    if (!tree) return { error: 'no tree' };
    g.player.spawn(tree.x + 2.2, ground(tree.x + 2.2, tree.z), tree.z); tick(5);
    const wood0 = inv.count('wood'), hp0 = tree.hp;
    mouse(0, true);
    for (let i = 0; i < 300 && tree.hp > 0; i++) { aim(tree.x, tree.y + tree.radius * .8 * tree.scale, tree.z); tick(1); }
    mouse(0, false); tick(2);
    return { tree: tree.type, hp0, hp: tree.hp, wood: inv.count('wood') - wood0, hitKind: g.interact.hit?.kind };
  `);

  await step('03-craft-receipts', `
    give('wood', 2000); give('stone', 600); give('cloth', 60); give('metal_ore', 30);
    const before = bag();
    tap('KeyQ'); tick(1);
    const out = {};
    for (const id of ['foundation', 'wall', 'roof', 'door', 'campfire', 'furnace', 'sleeping_bag']) {
      const b = document.querySelector('button[data-recipe="' + id + '"]');
      const c0 = inv.count(id);
      if (b && !b.disabled) b.click();
      tick(1);
      out[id] = { button: !!b, disabled: b ? b.disabled : null, got: inv.count(id) - c0, toast: lastToast() };
    }
    tap('KeyQ'); tick(1);
    const after = bag();
    const spentWood = before.wood - after.wood;
    return { out, spentWood, expectWood: 100 + 100 + 100 + 300 + 100 + 100, spentStone: before.stone - after.stone,
      spentCloth: before.cloth - after.cloth };
  `);

  await step('04-build-shell', `
    const c = clearCell(3, 6);
    if (!c) return { error: 'no cell' };
    equip('foundation');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const f = w.placedList().find((q) => q.type === 'foundation');
    if (!f) return { error: 'foundation not placed', toast: lastToast(), hit: g.interact.hit?.kind };
    equip('wall');
    rmbAt(f.x + .5, f.y + .2, f.z + .5);
    const wall = w.placedList().find((q) => q.type === 'wall');
    equip('door');
    // A door is a wall-edge piece: aim at the same slab again, another edge
    // nearest the player is used.
    rmbAt(f.x + .5, f.y + .2, f.z + .5);
    const door = w.placedList().find((q) => q.type === 'door');
    equip('roof');
    rmbAt(f.x + .5, f.y + 1.6, f.z + .5);
    const roof = w.placedList().find((q) => q.type === 'roof');
    return { f: !!f, wall: wall && { edge: wall.edge, level: wall.level }, door: door && { edge: door.edge }, roof: roof && { level: roof.level },
      toasts: toasts().slice(-4), left: { foundation: inv.count('foundation'), wall: inv.count('wall'), door: inv.count('door'), roof: inv.count('roof') } };
  `);

  await step('05-door-toggle', `
    const door = w.placedList().find((q) => q.type === 'door');
    if (!door) return { error: 'no door' };
    const h = w.placedHeight('door', door.id);
    const DX = [0, 1, 0, -1], DZ = [-1, 0, 1, 0];
    // Door face centre and a spot 2.5 m outside it.
    const fx = door.x + .5 + DX[door.edge] * .5, fz = door.z + .5 + DZ[door.edge] * .5;
    const ox = fx + DX[door.edge] * 2.5, oz = fz + DZ[door.edge] * 2.5;
    g.player.spawn(ox, Math.max(ground(ox, oz), door.y), oz); tick(5);
    pressE(fx, door.y + 1, fz);
    const open1 = w.doorOpen(door), toast1 = lastToast(), hit1 = g.interact.hit?.placed?.type;
    // Walk in through the open doorway, then try again with it shut.
    const walkIn = () => {
      g.player.spawn(ox, Math.max(ground(ox, oz), door.y), oz); tick(3);
      aim(door.x + .5, door.y + 1.4, door.z + .5);
      g.input.pitch = 0; key('KeyW', true); tick(60); key('KeyW', false); tick(2);
      return +Math.hypot(p.x - (door.x + .5), p.z - (door.z + .5)).toFixed(2);
    };
    const inOpen = walkIn();
    g.player.spawn(ox, Math.max(ground(ox, oz), door.y), oz); tick(3);
    pressE(fx, door.y + 1, fz);
    const open2 = w.doorOpen(door);
    const inShut = walkIn();
    return { edge: door.edge, open1, open2, toast1, hit1, h, inOpen, inShut };
  `);

  await step('06-campfire-cook-warmth', `
    const c = clearCell(2, 3);
    equip('campfire');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const fire = w.placedAt(c.x, c.z);
    if (!fire || fire.type !== 'campfire') return { error: 'no fire', toast: lastToast() };
    give('meat', 3);
    pressE(fire.x + .5, fire.y + .25, fire.z + .5);
    const panel = g.menus.open;
    const btn = document.querySelector('button[data-cook="cooked_meat"]');
    const m0 = inv.count('meat'), c0 = inv.count('cooked_meat');
    if (btn && !btn.disabled) btn.click();
    tick(1);
    const cooked = inv.count('cooked_meat') - c0, spent = m0 - inv.count('meat'), toast = lastToast();
    g.menus.close(); tick(1);
    // Warmth: night, standing by the fire versus away from it.
    const s = g.survival.stats;
    s.temp = 12; tick(30);
    const nearTemp = s.temp;
    const near = w.nearLitFire(p.x, p.z);
    return { panel, cooked, spent, toast, lit: fire.extra.lit, near, nearTemp: +nearTemp.toFixed(1),
      dist: +Math.hypot(p.x - fire.x - .5, p.z - fire.z - .5).toFixed(2) };
  `);

  await step('07-furnace-smelt', `
    const c = clearCell(2, 4);
    equip('furnace');
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const fur = w.placedAt(c.x, c.z);
    if (!fur || fur.type !== 'furnace') return { error: 'no furnace', toast: lastToast() };
    pressE(fur.x + .5, fur.y + .6, fur.z + .5);
    const panel = g.menus.open;
    const sub = document.querySelector('#menu-craft .menu-sub')?.textContent;
    const ore0 = inv.count('metal_ore'), frag0 = inv.count('metal_fragment'), wood0 = inv.count('wood');
    const b = document.querySelector('button[data-smelt-batch="metal_fragment"]');
    if (b && !b.disabled) b.click();
    tick(1);
    const res = { ore: ore0 - inv.count('metal_ore'), frag: inv.count('metal_fragment') - frag0, woodFuel: wood0 - inv.count('wood'), toast: lastToast() };
    g.menus.close(); tick(1);
    return { panel, sub, ...res, furnaceExtra: fur.extra };
  `);

  await step('08-storage-box', `
    // Is there any item a player can store things in?
    return { storageItems: window.__iconList.filter((k) => /box|chest|stash|storage|locker/.test(k)) };
  `);

  await step('09-sleeping-bag', `
    const has = inv.count('sleeping_bag');
    equip('sleeping_bag');
    const c = clearCell(2, 4);
    const n0 = w.placedList().length;
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const placed = w.placedList().length - n0;
    return { has, placed, left: inv.count('sleeping_bag'), toast: lastToast() };
  `);

  await step('10-tier-gate', `
    give('metal_fragment', 800); give('wood', 800);
    tap('KeyQ'); tick(1);
    const wb = document.querySelector('button[data-recipe="workbench1"]');
    const w0 = inv.count('workbench1'); if (wb && !wb.disabled) wb.click(); tick(1);
    tap('KeyQ'); tick(1);
    const crafted = inv.count('workbench1') - w0;
    equip('workbench1');
    const c = clearCell(2, 4);
    rmbAt(c.x + .5, ground(c.x + .5, c.z + .5) + .02, c.z + .5);
    const bench = w.placedAt(c.x, c.z);
    pressE(bench.x + .5, bench.y + .6, bench.z + .5);
    const sub = document.querySelector('#menu-craft .menu-sub')?.textContent;
    const hb = document.querySelector('button[data-recipe="metal_hatchet"]');
    const gateDisabled = hb ? hb.disabled : null;
    g.menus.close(); tick(1);
    // Loot skip-ahead: a book item in the bag, used how a player would.
    give('book_1', 1);
    tap('KeyQ'); tick(1);
    const hb2 = document.querySelector('button[data-recipe="metal_hatchet"]');
    const withBookItem = hb2 ? hb2.disabled : null;
    tap('KeyQ'); tick(1);
    return { crafted, bench: bench && bench.type, sub, gateDisabled, withBookItem, books: g.research.bookList() };
  `);

  await step('11-animals', `
    g.creatures.setEnabled(true);
    const out = {};
    for (const sp of ['pig', 'wolf']) {
      const x = p.x + 8, z = p.z;
      const id = g.creatures.spawnAt(sp, x, z);
      tick(2);
      const c0 = g.creatures.list().find((c) => c.id === id);
      // Sprint toward it for 2 s and watch how it reacts.
      out[sp] = { id, state0: c0 && c0.state };
      equip('rock');
      key('ShiftLeft', true); key('KeyW', true);
      for (let i = 0; i < 60; i++) { const c = g.creatures.live.get(id)?.c; if (c) aim(c.group.position.x, c.group.position.y + .5, c.group.position.z); g.input.pitch = 0; tick(1); }
      key('KeyW', false); key('ShiftLeft', false);
      const c1 = g.creatures.list().find((c) => c.id === id);
      out[sp].stateNear = c1 && c1.state;
      out[sp].hp0 = g.survival.stats.health;
      tick(90);
      const c2 = g.creatures.list().find((c) => c.id === id);
      out[sp].state3s = c2 && c2.state;
      out[sp].hpAfter = g.survival.stats.health;
      g.survival.stats.health = 100;
    }
    return out;
  `);

  await step('12-combat-kill-drops', `
    const id = g.creatures.spawnAt('pig', p.x + 2.2, p.z);
    tick(1);
    const L = () => g.creatures.live.get(id)?.c;
    equip('rock');
    const bag0 = bag();
    let swings = 0;
    // Sprint after the fleeing pig and swing whenever it is in reach.
    for (let i = 0; i < 1800 && L() && L().state !== 'dead'; i++) {
      const c = L(); const gp = c.group.position;
      const d = Math.hypot(gp.x - p.x, gp.z - p.z);
      aim(gp.x, gp.y + .4, gp.z);
      if (d > 1.6) { key('KeyW', true); key('ShiftLeft', true); } else { key('KeyW', false); key('ShiftLeft', false); }
      if (d < 2.2 && i % 10 === 0) { mouse(0, true); swings++; }
      if (i % 10 === 3) mouse(0, false);
      tick(1);
    }
    mouse(0, false); key('KeyW', false); key('ShiftLeft', false); tick(5);
    const bag1 = bag();
    const gained = Object.fromEntries(Object.keys(bag1).map((k) => [k, bag1[k] - (bag0[k] || 0)]).filter(([, n]) => n > 0));
    return { dead: !L() || L().state === 'dead', hp: L() && L().hp, ticks: swings, gained, stamina: +g.survival.stats.stamina.toFixed(1) };
  `);

  await step('12b-shelter-vs-wolf', `
    // Close the hut: walls on the two open edges, then stand inside it.
    const f = w.placedList().find((q) => q.type === 'foundation');
    const door = w.placedList().find((q) => q.type === 'door');
    if (w.doorOpen(door)) w.toggleDoor(door);
    give('wall', 2);
    for (const e of [1, 3]) {
      const DX = [0, 1, 0, -1], DZ = [-1, 0, 1, 0];
      const sx = f.x + .5 + DX[e] * 2.2, sz = f.z + .5 + DZ[e] * 2.2;
      g.player.spawn(sx, Math.max(ground(sx, sz), f.y), sz); tick(2);
      equip('wall');
      rmbAt(f.x + .5, f.y + .16, f.z + .5);
    }
    const walls = w.placedInCell(f.x, f.z, 0).filter((q) => q.type === 'wall' || q.type === 'door').map((q) => q.edge).sort();
    g.player.spawn(f.x + .5, f.y + .15, f.z + .5); tick(5);
    const inside = +Math.hypot(p.x - f.x - .5, p.z - f.z - .5).toFixed(2);
    g.survival.stats.health = 100;
    g.creatures.setEnabled(true);
    let hits = 0; const prevHit = g.creatures.onPlayerHit;
    g.creatures.onPlayerHit = (...a) => { hits++; prevHit(...a); };
    const id = g.creatures.spawnAt('wolf', f.x + .5 + 7, f.z + .5);
    let minD = 99;
    for (let i = 0; i < 300; i++) { tick(1); const c = g.creatures.live.get(id)?.c; if (c) minD = Math.min(minD, Math.hypot(c.group.position.x - p.x, c.group.position.z - p.z)); }
    const c = g.creatures.live.get(id)?.c;
    g.creatures.onPlayerHit = prevHit;
    return { walls, inside, wolfMinDist: +minD.toFixed(2), wolfState: c && c.state, hits, hp: +g.survival.stats.health.toFixed(1), id };
  `);

  await step('13-death-respawn-bag', `
    const bagP = w.placedList().find((q) => q.type === 'sleeping_bag');
    const before = { pos: [p.x, p.z], items: inv.slots.filter(Boolean).length };
    g.player.spawn(p.x + 30, ground(p.x + 30, p.z), p.z); tick(2);
    g.survival.stats.health = 0.01; g.survival.stats.thirst = 0; tick(3);
    const after = { pos: [+p.x.toFixed(2), +p.z.toFixed(2)], hp: g.survival.stats.health, items: inv.slots.filter(Boolean).length };
    return { bag: bagP && [bagP.x + .5, bagP.z + .5], after, toast: toasts().filter((t) => /died/i.test(t)).pop() };
  `);

  await step('14-day-night', `
    const out = [];
    g.creatures.setEnabled(false);
    const fire = w.placedList().find((q) => q.type === 'campfire');
    if (fire) { const x = fire.x + 40, z = fire.z; g.player.spawn(x, ground(x, z), z); }
    for (const hours of [6, 4]) {
      // Advance real game time by stepping the clock (2 game hours per chunk).
      const t0 = g.timeOfDay;
      tick(30 * 60, 1 / 30);
      out.push({ from: +t0.toFixed(3), to: +g.timeOfDay.toFixed(3), temp: +g.survival.stats.temp.toFixed(1), hp: +g.survival.stats.health.toFixed(1) });
    }
    return { out };
  `);

  await step('15-decay', `
    const list = w.placedList().filter((q) => ['foundation', 'wall', 'roof', 'door', 'furnace', 'workbench1'].includes(q.type));
    const hp0 = list.map((q) => [q.type, +(q.extra?.hp ?? w.placedMaxHp(q)).toFixed(3)]);
    g.upkeep.update(600);
    const hp1 = list.map((q) => [q.type, +(q.extra?.hp ?? w.placedMaxHp(q)).toFixed(3)]);
    const rates = list.map((q, i) => +((hp0[i][1] - hp1[i][1]) / 600 * 3600).toFixed(2));
    return { n: list.length, hp0, hp1, hpPerHour: rates };
  `);

  await step('16-save-reload-setup', `
    const door = w.placedList().find((q) => q.type === 'door');
    if (door && !w.doorOpen(door)) w.toggleDoor(door);
    const fire = w.placedList().find((q) => q.type === 'campfire');
    give('scrap', 7);
    g.save();
    const raw = JSON.parse(localStorage.getItem(g.saveKey));
    return { saveKey: g.saveKey, placed: raw.placed.length, types: [...new Set(raw.placed.map((q) => q.type))],
      fireLit: fire && fire.extra.lit, doorOpen: door && w.doorOpen(door), scrap: inv.count('scrap'),
      time: +g.timeOfDay.toFixed(3), keys: Object.keys(raw) };
  `);
  if (!ONLY || ONLY.some((o) => '17'.startsWith(o) || o === '17')) {
    const url = new URL(preview('?menu=0&seed=123'));
    await page.goto(url.href, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    await page.evaluate(() => { window.__game.input.locked = true; for (let i = 0; i < 30; i++) window.__game.update(1 / 30); });
  }
  await step('17-after-reload', `
    const door = w.placedList().find((q) => q.type === 'door');
    const fire = w.placedList().find((q) => q.type === 'campfire');
    return { placed: w.placedList().length, types: [...new Set(w.placedList().map((q) => q.type))],
      doorOpen: door && w.doorOpen(door), fireLit: fire && fire.extra.lit, scrap: inv.count('scrap'),
      time: +g.timeOfDay.toFixed(3), hp: g.survival.stats.health };
  `);

  await step('18-loot-container', `
    const o = w.objectsNear(p.x, p.z, 400).filter((q) => q.hp > 0 && ['barrel', 'crate'].includes(q.type))
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
    if (!o) return { error: 'no container' };
    g.player.spawn(o.x + 1.8, ground(o.x + 1.8, o.z), o.z); tick(3);
    const b0 = bag();
    pressE(o.x, o.y + .5, o.z);
    const b1 = bag();
    const gained = Object.fromEntries(Object.keys(b1).map((k) => [k, b1[k] - (b0[k] || 0)]).filter(([, n]) => n > 0));
    return { type: o.type, hit: g.interact.hit?.obj?.type, gained, toast: toasts().slice(-3), hpAfter: o.hp };
  `);

  await step('19-buggy', `
    give('buggy_kit', 1);
    equip('buggy_kit');
    // Find level ground ahead.
    g.input.pitch = -0.2;
    mouse(2, true); tick(1); mouse(2, false); tick(2);
    const placed = inv.count('buggy_kit') === 0;
    const v = g.vehicles.list.find((q) => q.kind === 'buggy');
    if (!v) return { placed, toast: lastToast() };
    g.player.spawn(v.state.x + 1.5, ground(v.state.x + 1.5, v.state.z), v.state.z); tick(2);
    pressE(v.state.x, ground(v.state.x, v.state.z) + .6, v.state.z);
    const boarded = g.vehicles.boarded === v;
    const x0 = v.state.x, z0 = v.state.z;
    key('KeyW', true); tick(90); key('KeyW', false); tick(10);
    const moved = +Math.hypot(v.state.x - x0, v.state.z - z0).toFixed(2);
    tap('KeyE'); tick(2);
    return { placed, boarded, moved, exited: !g.vehicles.boarded, fuel: v.state.fuel };
  `);

  await step('20-raft-sail', `
    const v = g.vehicles.list.find((q) => q.kind === 'raft');
    if (!v) return { error: 'no raft' };
    const s = v.state;
    g.player.pos.set(s.x + 2.5 * Math.cos(s.heading), window.__vehicles.WATER_LEVEL - .3, s.z - 2.5 * Math.sin(s.heading));
    g.player.vel.set(0, 0, 0); tick(1); tap('KeyE'); tick(1);
    const boarded = g.vehicles.boarded === v;
    const x0 = s.x, z0 = s.z;
    key('KeyS', true); tick(300); key('KeyS', false);
    const moved = +Math.hypot(s.x - x0, s.z - z0).toFixed(2);
    tap('KeyE'); tick(2);
    return { boarded, moved, exited: !g.vehicles.boarded, inWater: g.player.inWater };
  `);

  findings.push({ errors: errors.slice() });
  fs.writeFileSync(path.join(OUT, 'findings.json'), JSON.stringify(findings, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(2); });
