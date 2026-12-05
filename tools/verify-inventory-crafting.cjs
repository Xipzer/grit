// GRIT inventory + crafting verification — headless puppeteer.
//
// Freezes the rAF loop and validates:
//   - Inventory: stack fill across slots, overflow returns the leftover,
//     partial remove, atomic pay, swap, hotbar selection bounds, and
//     serialize/load with clamping (unknown ids, over-max counts, selection)
//   - Crafting through the real Q menu: hands recipes consume and produce,
//     workbench-tier gating, furnace-only smelting, the blueprint book gate,
//     and book assembly routing through Research (permanent unlock)
//   - Menu rendering: every recipe row has a Craft button whose disabled
//     state tracks level + furnace + book + materials
//
// Usage: node tools/verify-inventory-crafting.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const Inv = g.inventory.constructor;
const fresh = (size = 24) => new Inv(size);
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const clearPlaced = () => { for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id); };
const put = (id, n, x = Math.floor(g.player.pos.x) + 1, z = Math.floor(g.player.pos.z)) =>
  g.world.setPlaced({ id: g.world.placedKey(x, z), type: id, x, z, y: g.world.heightAt(x + 0.5, z + 0.5), extra: id === 'campfire' ? { lit: 1 } : undefined });
const openCraft = () => { g.menus.open = null; g.menus.toggle('craft'); };
const btn = (id) => document.querySelector('button[data-recipe="' + id + '"]');
const clickCraft = (id) => { const b = btn(id); if (!b) return 'missing'; if (b.disabled) return 'disabled'; b.click(); return 'clicked'; };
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

  await run('setup: real survival game, clean bag and base', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    clearBag(); clearPlaced();
    g.menus.close();
    return { ok: g.inventory.size === 24 && g.inventory.hotbar === 6 && g.world.placedList().length === 0,
      size: g.inventory.size, placed: g.world.placedList().length };
  `);

  // ------------------------------------------------------------- inventory
  await run('inventory: stacks fill across slots, count is exact', `
    const inv = fresh(4);
    const left = inv.add('wood', 250);
    const slots = inv.slots.map((s, i) => s ? s + 'x' + inv.counts[i] : null).filter(Boolean);
    return { ok: left === 0 && inv.count('wood') === 250 && slots.length === 3 && slots[0] === 'woodx100' && slots[2] === 'woodx50', left, slots };
  `);

  await run('inventory: overflow returns the leftover', `
    const inv = fresh(2);
    const left = inv.add('wood', 350);
    return { ok: left === 150 && inv.count('wood') === 200, left, count: inv.count('wood') };
  `);

  await run('inventory: partial remove + atomic pay', `
    const inv = fresh(4);
    inv.add('wood', 150); inv.add('stone', 10);
    const removed = inv.remove('wood', 120);
    const paid = inv.pay({ wood: 30, stone: 10 });
    const failed = inv.pay({ wood: 1, stone: 1 });
    return { ok: removed === 120 && paid && !failed && inv.count('wood') === 0 && inv.count('stone') === 0,
      removed, paid, failed, wood: inv.count('wood'), stone: inv.count('stone') };
  `);

  await run('inventory: swap + hotbar selection bounds', `
    const inv = fresh(6);
    inv.add('wood', 1); inv.add('stone', 1);
    inv.swap(0, 1);
    const swapped = inv.slots[0] === 'stone' && inv.slots[1] === 'wood';
    inv.setSelected(3); const sel3 = inv.selected;
    inv.setSelected(6); const sel6 = inv.selected;
    inv.setSelected(-1); const selNeg = inv.selected;
    return { ok: swapped && sel3 === 3 && sel6 === 3 && selNeg === 3, swapped, sel3, sel6, selNeg };
  `);

  await run('inventory: serialize/load clamps unknown ids, counts and selection', `
    const inv = fresh(6);
    inv.add('wood', 100);
    const data = inv.serialize();
    data.slots[1] = 'not_an_item'; data.counts[1] = 5;
    data.slots[0] = 'wood'; data.counts[0] = 999;
    data.selected = 99;
    inv.load(data);
    return { ok: inv.slots[1] === null && inv.counts[1] === 0 && inv.counts[0] === 100 && inv.selected === 5,
      slot1: inv.slots[1], count0: inv.counts[0], selected: inv.selected };
  `);

  // -------------------------------------------------------------- crafting
  await run('craft: hands recipe consumes and produces through the Q menu', `
    clearBag();
    g.inventory.add('wood', 100);
    openCraft();
    const rows = document.querySelectorAll('button[data-recipe]').length;
    const r = clickCraft('campfire');
    const fire = g.inventory.count('campfire');
    const wood = g.inventory.count('wood');
    return { ok: rows > 25 && r === 'clicked' && fire === 1 && wood === 0, rows, result: r, fire, wood };
  `);

  await run('craft: tier recipe is locked without a workbench', `
    clearBag(); clearPlaced();
    // Tier-1 machete: cheap enough to hold in the 24-slot survival bag.
    g.inventory.add('wood', 200); g.inventory.add('metal_fragment', 100);
    openCraft();
    const state = btn('machete') ? btn('machete').disabled : 'missing';
    const r = clickCraft('machete');
    const made = g.inventory.count('machete');
    return { ok: state === true && r === 'disabled' && made === 0, disabled: state, result: r, made };
  `);

  await run('craft: workbench 1 unlocks the tier, but the book still gates it', `
    put('workbench1');
    g.menus.refresh();
    const beforeBook = btn('machete') ? btn('machete').disabled : 'missing';
    const r0 = clickCraft('machete');
    const made0 = g.inventory.count('machete');
    const bp = window.__blueprints.find((b) => b.id === 'bp1');
    g.research.grantBook(bp, g.inventory);
    g.menus.refresh();
    const afterBook = btn('machete') ? btn('machete').disabled : 'missing';
    const r1 = clickCraft('machete');
    const made1 = g.inventory.count('machete');
    return { ok: beforeBook === true && r0 === 'disabled' && made0 === 0 && afterBook === false && r1 === 'clicked' && made1 === 1,
      beforeBook, r0, made0, afterBook, r1, made1 };
  `);

  await run('craft: smelting needs a furnace in reach', `
    clearBag(); clearPlaced();
    g.inventory.add('metal_ore', 2);
    openCraft();
    const noFurnace = btn('metal_fragment') ? btn('metal_fragment').disabled : 'missing';
    const r0 = clickCraft('metal_fragment');
    const made0 = g.inventory.count('metal_fragment');
    put('furnace');
    g.menus.refresh();
    const withFurnace = btn('metal_fragment') ? btn('metal_fragment').disabled : 'missing';
    const r1 = clickCraft('metal_fragment');
    const made1 = g.inventory.count('metal_fragment');
    return { ok: noFurnace === true && r0 === 'disabled' && made0 === 0 && withFurnace === false && r1 === 'clicked' && made1 === 1,
      noFurnace, r0, made0, withFurnace, r1, made1 };
  `);

  await run('craft: assembling a book grants the permanent unlock', `
    clearBag(); clearPlaced(); put('workbench2');
    g.inventory.add('page_2', 3);
    const bp = window.__blueprints.find((b) => b.id === 'bp2');
    const had0 = g.research.hasBook(bp.id);
    openCraft();
    const r = clickCraft('book_2');
    const had1 = g.research.hasBook(bp.id);
    const pages = g.inventory.count('page_2');
    return { ok: !had0 && r === 'clicked' && had1 && pages === 0, had0, result: r, had1, pages };
  `);

  await run('craft: not enough materials leaves the bag untouched', `
    clearBag(); clearPlaced();
    g.inventory.add('wood', 5);
    openCraft();
    const r = clickCraft('campfire');
    return { ok: r === 'disabled' && g.inventory.count('wood') === 5 && g.inventory.count('campfire') === 0,
      result: r, wood: g.inventory.count('wood'), fire: g.inventory.count('campfire') };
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
