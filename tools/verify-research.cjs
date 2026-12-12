// GRIT blueprint research verification (roadmap 1.1) — headless puppeteer.
//
// Checks the fragment -> page -> book research tree end to end:
//   - Research class: start (materials), progress, pause off-workbench,
//     completion grants the page item, book assembly, permanent unlock,
//     and the linear prereq chain (bp2 needs the bp1 book).
//   - Integration: placing a workbench + g.researchPage drives the update
//     loop tick, and the HUD research indicator shows while active.
//
// Usage: node tools/verify-research.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const BPS = window.__blueprints;          // [bp1, bp2, bp3]
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const teleport = (x, z) => { g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0); };
const clearInv = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); };
const placeWb = (type) => {
  const cx = Math.round(g.player.pos.x) + 1, cz = Math.round(g.player.pos.z) + 1;
  g.world.setPlaced({ id: 'wb-' + type, type, x: cx, y: ground(cx, cz), z: cz });
};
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
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 240));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    for (let i = 0; i < 400; i++) g.update(DT);
    placeWb('workbench1'); // at the player's start position for the loop tests
    return { ok: true, bps: BPS.length };
  `);

  // ---- Research class: start requires materials ----
  await run('start: needs materials', `
    clearInv();
    g.research.cancel();
    const c = g.research.canResearch(BPS[0], g.inventory);
    return { ok: !c.ok, reason: c.reason };
  `);

  await run('start: pays cost + sets active', `
    clearInv();
    g.inventory.add('fragment', 8); g.inventory.add('wood', 199);
    if (g.research.startResearch(BPS[0], g.inventory) || g.inventory.count('fragment') !== 8 || g.inventory.count('wood') !== 199)
      return { ok: false, detail: 'one wood short must not start or debit the page' };
    g.inventory.add('wood', 1);
    const started = g.research.startResearch(BPS[0], g.inventory);
    return { ok: started && g.research.active === 'bp1' && g.inventory.count('fragment') === 0 && g.inventory.count('wood') === 0,
      active: g.research.active, frag: g.inventory.count('fragment'), wood: g.inventory.count('wood') };
  `);

  await run('progress: advances at workbench', `
    const p0 = g.research.progress;
    steps(30); // 0.5 s at 60 fps
    const p1 = g.research.progress;
    return { ok: p1 > p0, p0: +p0.toFixed(3), p1: +p1.toFixed(3) };
  `);

  await run('progress: pauses off workbench', `
    g.player.pos.x += 50; g.player.pos.z += 50;
    g.player.pos.y = ground(g.player.pos.x, g.player.pos.z);
    const p0 = g.research.progress;
    steps(30);
    const p1 = g.research.progress;
    return { ok: p1 === p0, p0: +p0.toFixed(3), p1: +p1.toFixed(3) };
  `);

  await run('complete: grants the page item', `
    g.player.pos.x -= 50; g.player.pos.z -= 50;
    g.player.pos.y = ground(g.player.pos.x, g.player.pos.z);
    const before = g.inventory.count('page_1');
    steps(BPS[0].pageTime * 60 + 10); // cover the 45 s page time + margin
    const after = g.inventory.count('page_1');
    return { ok: after === before + 1 && g.research.active === null, before, after, active: g.research.active };
  `);

  await run('book: assembles from pages + permanent unlock', `
    clearInv();
    g.research.cancel();
    g.inventory.add('page_1', 2);
    const granted = g.research.craftBook(BPS[0], g.inventory);
    return { ok: granted && g.research.hasBook('bp1') && g.inventory.count('book_1') === 1 && g.inventory.count('page_1') === 0,
      hasBook: g.research.hasBook('bp1'), book: g.inventory.count('book_1'), pages: g.inventory.count('page_1') };
  `);

  await run('complete: full inventory holds the page until there is room', `
    const fresh = new (Object.getPrototypeOf(g.research).constructor)();
    clearInv();
    g.inventory.add('wood', 1e6); // fill every slot
    fresh.active = 'bp1';
    const r0 = fresh.update(BPS[0].pageTime + 1, true, g.inventory);
    const held = fresh.active === 'bp1' && g.inventory.count('page_1') === 0;
    clearInv();
    const r1 = fresh.update(0.016, true, g.inventory);
    return { ok: r0 === null && held && r1 && fresh.active === null && g.inventory.count('page_1') === 1,
      held, pages: g.inventory.count('page_1'), active: fresh.active };
  `);

  await run('book: short page set keeps the pages', `
    const fresh = new (Object.getPrototypeOf(g.research).constructor)();
    clearInv();
    g.inventory.add('page_1', 1);
    const granted = fresh.craftBook(BPS[0], g.inventory);
    return { ok: !granted && g.inventory.count('page_1') === 1 && !fresh.hasBook('bp1'),
      granted, pages: g.inventory.count('page_1') };
  `);

  await run('prereq: bp2 blocked without bp1 book', `
    const fresh = new (Object.getPrototypeOf(g.research).constructor)();
    clearInv();
    g.inventory.add('fragment', 20); g.inventory.add('metal_fragment', 150); g.inventory.add('scrap', 8);
    const c = fresh.canResearch(BPS[1], g.inventory);
    return { ok: !c.ok, reason: c.reason };
  `);

  await run('prereq: bp2 allowed with bp1 book', `
    const fresh = new (Object.getPrototypeOf(g.research).constructor)();
    fresh.grantBook(BPS[0], g.inventory);
    clearInv();
    g.inventory.add('fragment', 20); g.inventory.add('metal_fragment', 150); g.inventory.add('scrap', 8);
    const c = fresh.canResearch(BPS[1], g.inventory);
    return { ok: c.ok, reason: c.reason };
  `);

  // ---- Integration: workbench + researchPage drives the loop ----
  await run('integration: researchPage at a workbench', `
    clearInv();
    g.research.books.clear(); // the book test granted bp1 to the live instance
    g.research.cancel();
    // The setup workbench is still at the player's start position.
    g.inventory.add('fragment', 8); g.inventory.add('wood', 400);
    g.researchPage('bp1');
    const active0 = g.research.active;
    const p0 = g.research.progress;
    steps(30);
    const p1 = g.research.progress;
    const hudVisible = document.getElementById('research').style.display !== 'none';
    return { ok: active0 === 'bp1' && p1 > p0 && hudVisible, active0, p0: +p0.toFixed(3), p1: +p1.toFixed(3), hudVisible };
  `);

  await run('integration: researchPage away from workbench no-ops', `
    clearInv();
    g.research.cancel();
    g.player.pos.x += 60; g.player.pos.z += 60;
    g.player.pos.y = ground(g.player.pos.x, g.player.pos.z);
    g.inventory.add('fragment', 8); g.inventory.add('wood', 400);
    g.researchPage('bp1');
    return { ok: g.research.active === null, active: g.research.active };
  `);

  // ---- Book gate (roadmap 1.1): tier-N recipes require the tier-N book ----
  // Back at the start workbench for the craft tests.
  await run('gate: setup (back at workbench)', `
    g.player.pos.x -= 60; g.player.pos.z -= 60;
    g.player.pos.y = ground(g.player.pos.x, g.player.pos.z);
    return { ok: true };
  `);

  await run('gate: tier-1 item blocked without the book', `
    clearInv();
    g.research.books.clear();
    // Metal hatchet: level 1, small cost (fits the 24-slot inventory).
    g.inventory.add('wood', 100); g.inventory.add('metal_fragment', 40);
    const r = { id: 'metal_hatchet', level: 1, cost: { wood: 100, metal_fragment: 40 } };
    g.craft(r);
    return { ok: g.inventory.count('metal_hatchet') === 0 && g.inventory.count('wood') === 100,
      hatchet: g.inventory.count('metal_hatchet'), wood: g.inventory.count('wood') };
  `);

  await run('gate: tier-1 item allowed with the book', `
    clearInv();
    g.research.books.clear();
    g.research.grantBook(BPS[0], g.inventory); // bp1 book
    g.inventory.add('wood', 100); g.inventory.add('metal_fragment', 40);
    const r = { id: 'metal_hatchet', level: 1, cost: { wood: 100, metal_fragment: 40 } };
    g.craft(r);
    return { ok: g.inventory.count('metal_hatchet') === 1 && g.inventory.count('wood') === 0,
      hatchet: g.inventory.count('metal_hatchet'), wood: g.inventory.count('wood') };
  `);

  await run('gate: tier-2 item blocked without the book', `
    clearInv();
    g.research.books.clear();
    g.research.grantBook(BPS[0], g.inventory); // bp1 only, not bp2
    g.inventory.add('wood', 400); g.inventory.add('metal_fragment', 250);
    const r = { id: 'fireaxe', level: 2, cost: { wood: 400, metal_fragment: 250 } };
    g.craft(r);
    return { ok: g.inventory.count('fireaxe') === 0, fireaxe: g.inventory.count('fireaxe') };
  `);

  await run('gate: hands (level 0) item not gated', `
    clearInv();
    g.research.books.clear();
    g.inventory.add('wood', 300);
    const r = { id: 'spear', level: 0, cost: { wood: 300 } };
    g.craft(r);
    return { ok: g.inventory.count('spear') === 1, spear: g.inventory.count('spear') };
  `);

  await run('gate: book recipe exempt (assemble without owning it)', `
    clearInv();
    g.research.books.clear();
    g.inventory.add('page_1', 2);
    const r = { id: 'book_1', level: 1, cost: { page_1: 2 } };
    g.craft(r);
    return { ok: g.research.hasBook('bp1') && g.inventory.count('book_1') === 1,
      hasBook: g.research.hasBook('bp1'), book: g.inventory.count('book_1') };
  `);

  // ---- Loot drops (roadmap 1.1): fragments, pages, books, skip-ahead ----
  await run('loot: tables expose fragment + page/book entries', `
    const { LOOT, RARE } = window.__lootTables;
    const has = (table, type, item) => (table[type] ?? []).some((e) => e[1] === item);
    const frag = ['barrel', 'crate', 'milcrate', 'ammo'].every((t) => has(LOOT, t, 'fragment'));
    const page1 = has(RARE, 'crate', 'page_1') && has(RARE, 'barrel', 'page_1');
    const page2 = has(RARE, 'milcrate', 'page_2') && has(RARE, 'ammo', 'page_2');
    const books = has(RARE, 'milcrate', 'book_1') && has(RARE, 'milcrate', 'book_2') && has(RARE, 'milcrate', 'book_3');
    return { ok: frag && page1 && page2 && books, frag, page1, page2, books };
  `);

  await run('loot: creatures drop fragments', `
    const sp = window.__species;
    const hasFrag = (id) => (sp.find((s) => s.id === id)?.drops ?? []).some((d) => d.id === 'fragment');
    return { ok: hasFrag('wolf') && hasFrag('skeleton') && hasFrag('dragon'),
      wolf: hasFrag('wolf'), skeleton: hasFrag('skeleton'), dragon: hasFrag('dragon') };
  `);

  await run('loot: looting a book grants the unlock (skip-ahead)', `
    clearInv();
    g.research.books.clear();
    g.interact.onBlueprintLoot('book_2');
    return { ok: g.research.hasBook('bp2') && g.inventory.count('book_2') === 1,
      hasBook: g.research.hasBook('bp2'), book: g.inventory.count('book_2') };
  `);

  await run('loot: looting an already-owned book does not double-add', `
    clearInv();
    g.research.books.clear();
    g.research.grantBook(BPS[2], g.inventory); // own book_3 -> 1 item
    // Loot it again: the hook's grantBook no-ops (already owned), so no 2nd item.
    g.interact.onBlueprintLoot('book_3');
    return { ok: g.inventory.count('book_3') === 1, book: g.inventory.count('book_3') };
  `);

  await run('menu: complete looted pages assemble only at the correct bench', `
    clearInv(); g.research.books.clear(); g.research.cancel();
    g.inventory.add('page_2', 3);
    g.menus.toggle('craft');
    const button = () => [...document.querySelectorAll('button[data-recipe="book_2"]')]
      .find(b => b.textContent === 'Assemble book');
    const denied = button()?.disabled && g.inventory.count('page_2') === 3;
    placeWb('workbench2'); g.menus.refresh();
    const b = button(); if (b && !b.disabled) b.click();
    g.menus.close();
    return { ok: denied && !g.research.hasBook('bp1') && g.research.hasBook('bp2') &&
      g.inventory.count('page_2') === 0 && g.inventory.count('book_2') === 1 };
  `);

  await run('menu: tier-3 page shortfall names the DNA source', `
    clearInv(); g.research.books.clear(); g.research.cancel();
    g.research.books.add('bp1'); g.research.books.add('bp2');
    g.inventory.add('fragment', 40); g.inventory.add('metal_fragment', 400); g.inventory.add('scrap', 25);
    g.menus.toggle('craft');
    const row = document.querySelector('button[data-research="bp3"]')?.closest('.recipe');
    const guide = row?.querySelector('.r-guide')?.textContent || '';
    const disabled = row?.querySelector('button[data-research]')?.disabled;
    g.menus.close();
    return { ok: disabled === true && /2 DNA Sample \\(hunt creatures\\)/.test(guide) && !/Fragment|Scrap|Metal/.test(guide), guide };
  `);

  console.log('\n=== SUMMARY ===');
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length === 0 ? 'all checks passed (' + results.length + ')' : 'FAILED: ' + JSON.stringify(bad));
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(bad.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
