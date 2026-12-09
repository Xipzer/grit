// GRIT building / placement verification — headless puppeteer.
//
// Freezes the rAF loop, drives g.update(1/60), and validates:
//   - real right-click placement: aim at the ground, place a foundation,
//     the item leaves the bag and the cell is occupied
//   - placement rules: "Too close" when the cell overlaps the player and
//     right-click on an occupied cell never stacks a structure
//   - structure HP: damage survives below max, destroys at 0, and the mesh
//     is removed (foundation/wall/roof/door differ)
//   - campfire: lit -> burns down over its 10 min -> relight with wood
//   - sapling: grows over 3 min into a real tree (extra object)
//   - placedHeight: walls are tall, foundations/roofs are not
//   - build mode: V toggles the bar, digits pick the piece, placement pays
//     raw materials (or spends a carried crafted piece first), and a short
//     bag is refused with a NEED reason and a dimmed slot
//   - structure materials: stone/metal scale HP, wood resists least to melee,
//     metal shrugs off hand tools but still takes bullets and explosives
//
// Usage: node tools/verify-building.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const canvas = document.querySelector('canvas');
const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aimAt = (tx, ty, tz) => {
  const e = eye();
  const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const aimGround = (x, z) => aimAt(x, ground(x, z) + 0.05, z);
const rmb = () => canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
const clearPlaced = () => { for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id); };
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const select = (id, n = 5) => { clearBag(); g.inventory.add(id, n); g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1); };
const toastText = () => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | ');
const placedCount = () => g.world.placedList().length;
const placeAt = (x, z) => { aimGround(x, z); steps(1); rmb(); steps(1); };
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  await run('setup: lock, settle chunks, clean base and bag', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    for (let i = 0; i < 300; i++) g.update(DT);
    clearPlaced(); clearBag();
    return { ok: placedCount() === 0, placed: placedCount() };
  `);

  await run('placement: right-click places a foundation and spends the item', `
    select('foundation', 3);
    const px = g.player.pos.x, pz = g.player.pos.z;
    // Face +X so the target ground is clear of the player cell.
    g.input.yaw = -Math.PI / 2;
    placeAt(px + 3, pz);
    const list = g.world.placedList();
    const p = list[0];
    const inv = g.inventory.count('foundation');
    return { ok: list.length === 1 && p.type === 'foundation' && inv === 2 && !!g.world.placedAt(p.x, p.z),
      placed: list.length, type: p ? p.type : null, inv, cell: p ? [p.x, p.z] : null };
  `);

  await run('placement: "Too close" when the cell overlaps the player', `
    const before = placedCount();
    select('wall', 3);
    // Straight down at the feet: the cell is the player's own cell.
    g.input.pitch = -1.55; g.input.yaw = 0;
    steps(1); rmb(); steps(1);
    const after = placedCount();
    return { ok: after === before && g.inventory.count('wall') === 3 && toastText().includes('Too close'),
      before, after, wall: g.inventory.count('wall'), toast: toastText() };
  `);

  await run('placement: "Cell occupied" on an existing structure', `
    // Anchor model: a wall snaps to the edge of the aimed cell. Occupy the
    // edge nearest the player, then aim the same edge again -> rejected.
    const p = g.world.placedList()[0];
    select('wall', 3);
    const topHit = { kind: 'placed', x: p.x + 0.5, y: p.y + 0.6, z: p.z + 0.5, nx: 0, ny: 1, nz: 0, dist: 2, placed: p };
    g.interact.hit = topHit;
    g.interact.place();
    const w1 = g.world.placedInCell(p.x, p.z, 0).find((q) => q.type === 'wall');
    g.interact.hit = topHit; // same edge: nearest to the (unmoved) player
    g.interact.place();
    const walls = g.world.placedInCell(p.x, p.z, 0).filter((q) => q.type === 'wall').length;
    return { ok: !!w1 && walls === 1 && g.inventory.count('wall') === 2 && /Cell occupied/i.test(toastText()),
      walls, wall: g.inventory.count('wall'), toast: toastText() };
  `);

  await run('structures: HP per type, damage survives then destroys + removes mesh', `
    clearPlaced();
    const meshes = () => g.world.placedGroup.children.length;
    const result = {};
    let ok = true;
    for (const [type, max] of [['foundation', 15], ['wall', 15], ['roof', 15], ['door', 10]]) {
      const p = { id: 'qa:' + type, type, x: 100, y: 30, z: 100 + Object.keys(result).length, extra: {} };
      g.world.setPlaced(p);
      const m0 = meshes();
      const survived = g.world.damagePlaced(p, max - 1) === false;
      const hp = p.extra.hp;
      const destroyed = g.world.damagePlaced(p, 1) === true;
      const gone = !g.world.placedAt(p.x, p.z) && meshes() === m0 - 1;
      result[type] = { survived, hp, destroyed, gone };
      if (!survived || hp !== 1 || !destroyed || !gone) ok = false;
    }
    return { ok, result };
  `);

  await run('campfire: lit, burns down over 10 min, relights with 5 wood', `
    clearPlaced();
    g.world.setPlaced({ id: g.world.placedKey(10, 10), type: 'campfire', x: 10, y: 30, z: 10, extra: { lit: 1 } });
    const near0 = g.world.nearLitFire(10.5, 10.5);
    g.world.updatePlaced(300);
    const p = g.world.placedAt(10, 10);
    const half = p.extra.lit;
    const nearHalf = g.world.nearLitFire(10.5, 10.5);
    g.world.updatePlaced(400);
    const out = p.extra.lit;
    const nearOut = g.world.nearLitFire(10.5, 10.5);
    g.world.relightCampfire(p.id);
    const relit = p.extra.lit;
    return { ok: near0 && Math.abs(half - 0.5) < 0.02 && nearHalf && out === 0 && !nearOut && relit === 1,
      near0, half: +half.toFixed(3), nearHalf, out, nearOut, relit };
  `);

  await run('sapling: grows into a real tree after 3 min', `
    clearPlaced();
    const extras0 = g.world.extraObjects.length;
    g.world.setPlaced({ id: g.world.placedKey(20, 20), type: 'sapling', x: 20, y: 30, z: 20, extra: {} });
    g.world.updatePlaced(90);
    const grow = g.world.placedAt(20, 20).extra.grow;
    g.world.updatePlaced(95);
    const gone = !g.world.placedAt(20, 20);
    const extras1 = g.world.extraObjects.length;
    return { ok: Math.abs(grow - 0.5) < 0.01 && gone && extras1 === extras0 + 1, grow: +grow.toFixed(2), gone, extras0, extras1 };
  `);

  await run('placedHeight: walls are tall, foundations and roofs are not', `
    const h = { wall: g.world.placedHeight('wall'), foundation: g.world.placedHeight('foundation'), roof: g.world.placedHeight('roof'), door: g.world.placedHeight('door') };
    return { ok: h.wall >= 1.5 && h.foundation < 0.5 && h.roof < 0.5 && h.door >= 1.5, h };
  `);

  await run('build mode: V shows the build bar, digits pick the piece', `
    clearPlaced(); clearBag();
    g.inventory.add('wood', 500);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    const on = g.interact.buildMode;
    const visible = !document.getElementById('buildbar').classList.contains('hidden')
      && document.getElementById('hotbar').classList.contains('hidden');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4' }));
    const kind = g.interact.buildKind;
    const sel = g.inventory.selected;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    return { ok: on && visible && kind === 'door' && sel === 0 && !g.interact.buildMode,
      on, visible, kind, sel, off: !g.interact.buildMode };
  `);

  await run('build mode: places from raw materials, refuses when short', `
    clearPlaced(); clearBag();
    g.inventory.add('wood', 120);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    g.interact.setBuildKind('foundation');
    const px = g.player.pos.x, pz = g.player.pos.z;
    g.input.yaw = -Math.PI / 2;
    placeAt(px + 3, pz);
    const placed = placedCount();
    const woodAfter = g.inventory.count('wood');
    clearPlaced();
    placeAt(px + 3, pz + 3);
    const placed2 = placedCount();
    const wood2 = g.inventory.count('wood');
    const short = document.querySelector('#buildbar .bslot.sel')?.classList.contains('short');
    const toast = toastText();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    return { ok: placed === 1 && woodAfter === 20 && placed2 === 0 && wood2 === 20 && short === true && /NEED/i.test(toast),
      placed, woodAfter, placed2, wood2, short, toast };
  `);

  await run('build mode: a carried crafted piece is spent before materials', `
    clearPlaced(); clearBag();
    g.inventory.add('foundation', 1);
    g.inventory.add('wood', 500);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    g.interact.setBuildKind('foundation');
    const px = g.player.pos.x, pz = g.player.pos.z;
    g.input.yaw = -Math.PI / 2;
    placeAt(px + 3, pz);
    const placed = placedCount();
    const crafted = g.inventory.count('foundation');
    const wood = g.inventory.count('wood');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    return { ok: placed === 1 && crafted === 0 && wood === 500, placed, crafted, wood };
  `);

  await run('build mode: material selection pays the material and scales HP', `
    clearPlaced(); clearBag();
    g.inventory.add('stone', 120);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit6' }));
    const material = g.interact.buildMaterial;
    const px = g.player.pos.x, pz = g.player.pos.z;
    g.input.yaw = -Math.PI / 2;
    placeAt(px + 3, pz);
    const p = g.world.placedList()[0];
    const stone = g.inventory.count('stone');
    const max = p ? g.world.placedMaxHp(p) : 0;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    return { ok: material === 'stone' && !!p && p.extra?.material === 'stone' && stone === 20 && max === 45,
      material, placed: !!p, extra: p ? p.extra : null, stone, max };
  `);

  await run('materials: HP scale and damage-kind resistance', `
    clearPlaced();
    const mk = (material, x) => {
      const p = { id: 'qa:' + material, type: 'wall', x, y: 30, z: 140, extra: material === 'wood' ? {} : { material } };
      g.world.setPlaced(p);
      return p;
    };
    const wood = mk('wood', 100);
    const stone = mk('stone', 101);
    const metal = mk('metal', 102);
    const maxes = [wood, stone, metal].map((p) => g.world.placedMaxHp(p));
    const hit = (p, dmg, kind) => {
      const before = p.extra.hp ?? g.world.placedMaxHp(p);
      g.world.damagePlaced(p, dmg, kind);
      return before - (p.extra.hp ?? g.world.placedMaxHp(p));
    };
    const melee = [wood, stone, metal].map((p) => hit(p, 10, 'melee'));
    const stoneBullet = hit(stone, 10, 'bullet');
    const metalBullet = hit(metal, 10, 'bullet');
    const metalExplosive = hit(metal, 10, 'explosive');
    clearPlaced();
    return { ok: maxes[1] > maxes[0] && maxes[2] > maxes[1]
        && melee[0] > melee[1] && melee[1] > melee[2]
        && stoneBullet > melee[1] && metalExplosive > metalBullet,
      maxes, melee, stoneBullet, metalBullet, metalExplosive };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
