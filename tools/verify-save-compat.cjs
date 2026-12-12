// GRIT save-compatibility matrix — headless puppeteer.
//
// Loads fixture saves produced by older formats through the real boot path
// (localStorage -> generation selection -> Game.load) and asserts the state
// survives. Fixture provenance is in fixtures/README.md.
//
//   - old world format: a save with no generationVersion boots the generation
//     it was made in (1), keeps its placed structures, bag and selection, and
//     material-less structures behave as wood
//   - pre-blueprints: a save from before research existed loads with empty
//     research (no bogus books), keeps inventory and placed extras, and is
//     upgraded to the current shape on the next save
//   - no material bits: every placed structure loads, defaults to wood
//     durability/resistance (not stone or metal), keeps its extra state, and
//     blueprint progress (books + active page) is preserved
//   - door open state + foundation mounts: a swung-open door stays open (and
//     stops colliding), a closed one stays closed, deployables mounted on
//     level-0 and level-1 foundation floors load flush on the slab, both are
//     re-saved unchanged, and removing a foundation removes its mount
//   - new persisted data: motorcycle and motorboat hulls, a cart with cargo
//     and container remainders load with their ids and contents, keep the
//     bag, and are re-saved unchanged
//
// A case fails if the page throws, if the fixture is silently discarded
// (Game.load catches errors and starts fresh), or if any restored value is
// wrong. FIXTURE_DIR overrides the fixture folder (used to prove the battery
// goes red on a broken fixture).
//
// Usage: node tools/verify-save-compat.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const preview = require('./preview-url.cjs');

const KEY = 'grit-save-v1';
const DIR = process.env.FIXTURE_DIR || path.join(__dirname, 'fixtures');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
// Independently measured support height of the pre-island coastline at
// (2224.5, 0.5) in the seed-123 generation-1 world (fixtures/README.md).
const LEGACY_COAST = 12.542672253;

const results = [];
const record = (name, detail) => {
  const ok = detail && detail.ok === true;
  results.push({ name, ok });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 400));
};

// opts.hold: a URL regex whose requests are held back (a slow model) while
// opts.before runs; they are released before body runs.
async function withSave(browser, data, body, opts = {}) {
  const ctx = await browser.createBrowserContext();
  const errors = [];
  try {
    const page = await ctx.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    const held = [];
    let holding = !!opts.hold;
    if (opts.hold) {
      await page.setRequestInterception(true);
      page.on('request', (r) => {
        if (holding && opts.hold.test(r.url())) held.push(r);
        else r.continue();
      });
    }
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      const url = r.url();
      if (r.status() >= 400 && !url.endsWith('/favicon.ico')) errors.push(`http ${r.status()} ${url}`);
    });
    await page.evaluateOnNewDocument(() => {
      window.__rafCbs = [];
      window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
      window.cancelAnimationFrame = () => {};
    });
    // Install the fixture on a plain asset page: booting a game first would
    // let its beforeunload save overwrite the fixture.
    await page.goto(preview('') + 'assets/icons/rock.png', { waitUntil: 'load', timeout: 60000 });
    await page.evaluate((k, raw) => localStorage.setItem(k, raw), KEY, JSON.stringify(data));
    await page.goto(preview(`?menu=0&seed=${data.seed}&time=12`), { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    let before = null;
    if (opts.hold) {
      before = await page.evaluate(opts.before, data);
      holding = false;
      for (const r of held.splice(0)) r.continue();
    }
    const detail = await page.evaluate(body, data, before);
    detail.pageErrors = errors;
    if (errors.length) detail.ok = false;
    return detail;
  } catch (e) {
    // A broken fixture fails its own case; the rest of the matrix still runs.
    return { ok: false, error: String(e).slice(0, 300), pageErrors: errors };
  } finally {
    await ctx.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    // ------------------------------------------------- old world-format save
    const legacy = fixture('fa00bd2-coast.json');
    const foundation = legacy.placed[0];
    record('old world format: no generationVersion boots generation 1 and restores the legacy base', await withSave(browser, legacy, (legacy) => {
      const g = window.__game;
      const p = g.world.placedAt(2224, 0, 0, -1);
      const loadedCount = g.world.placedList().length;
      const twin = (type, material, x) => {
        g.world.setPlaced({ id: g.world.placedKey(x, 40), type, x, y: 30, z: 40, extra: { material } });
        return g.world.placedAt(x, 40);
      };
      const wood = twin('foundation', 'wood', 100);
      const stone = twin('foundation', 'stone', 101);
      const inv = g.inventory.serialize();
      const support = g.world.heightAt(2224.5, 0.5);
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1') || 'null');
      const checks = {
        loaded: !!p && p.type === 'foundation',
        noExtra: !!p && (p.extra?.material === undefined),
        terrain: !!p && Math.abs(support - p.y) < 1e-5,
        woodDefault: g.world.placedMaxHp(p) === g.world.placedMaxHp(wood),
        notStone: g.world.placedMaxHp(p) < g.world.placedMaxHp(stone),
        onlyFixturePlaced: loadedCount === 1,
        bagSlots: inv.slots.length === legacy.inventory.slots.length &&
          inv.slots.every((s, i) => s === legacy.inventory.slots[i]),
        bagCounts: inv.counts.every((n, i) => n === legacy.inventory.counts[i]),
        bagSelected: inv.selected === legacy.inventory.selected,
        research: g.research.bookList().length === 0 && g.research.active === null,
        resaved: !!saved && saved.generationVersion === 1 && !!saved.research,
      };
      return {
        ok: Object.values(checks).every(Boolean), checks,
        support, savedY: p && p.y, range: [g.world.placedMaxHp(p), g.world.placedMaxHp(wood), g.world.placedMaxHp(stone)],
        placed: loadedCount, bag: [inv.slots.find(Boolean), inv.selected],
        extra: p && JSON.stringify(p.extra),
        books: g.research.bookList().length, resaved: saved && { generationVersion: saved.generationVersion, research: !!saved.research },
      };
    }));

    // --------------------------------------------------- pre-blueprints save
    const prebp = fixture('pre-blueprints-b3f0eda.json');
    record('pre-blueprints: loads without research, keeps bag and placed extras', await withSave(browser, prebp, (d) => {
      const g = window.__game;
      const p30 = g.world.placedAt(30, 30), p31 = g.world.placedAt(31, 30), p32 = g.world.placedAt(32, 30);
      const loadedCount = g.world.placedList().length;
      const wood = (type) => {
        g.world.setPlaced({ id: g.world.placedKey(100, 40), type, x: 100, y: 30, z: 40, extra: { material: 'wood' } });
        return g.world.placedAt(100, 40);
      };
      const woodFor = Object.fromEntries(['foundation', 'campfire', 'wall'].map((t) => [t, g.world.placedMaxHp(wood(t))]));
      const inv = g.inventory.serialize();
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1') || 'null');
      const checks = {
        placed: !!p30 && p30.extra.hp === 5 && !!p31 && Math.abs(p31.extra.lit - 0.7) < 1e-9 && !!p32 && p32.extra.hp === 71,
        count: loadedCount === 3,
        woodDefault: [p30, p31, p32].every((p) => g.world.placedMaxHp(p) === woodFor[p.type]),
        bagSlots: d.inventory.slots.every((id, i) => id === null || g.inventory.count(id) ===
          d.inventory.counts.reduce((n, c, j) => n + (d.inventory.slots[j] === id ? c : 0), 0)),
        bagItems: g.inventory.count('pistol') === 1 && g.inventory.count('ammo_9') === 37 &&
          g.inventory.count('wood') === 120 && g.inventory.count('stone') === 40,
        bagSelected: inv.selected === 2,
        research: g.research.bookList().length === 0 && g.research.active === null && g.research.progress === 0,
        resaved: !!saved && Array.isArray(saved.research.books) && saved.research.books.length === 0,
      };
      return {
        ok: Object.values(checks).every(Boolean), checks,
        placed: loadedCount, hp: [p30 && p30.extra.hp, p32 && p32.extra.hp],
        lit: p31 && p31.extra.lit, woodMax: woodFor,
        bag: [g.inventory.count('pistol'), g.inventory.count('ammo_9'), g.inventory.count('wood'), g.inventory.count('stone')],
        selected: inv.selected, slots: inv.slots.filter(Boolean),
        research: { books: g.research.bookList(), active: g.research.active, progress: g.research.progress },
        resavedResearch: saved && saved.research,
      };
    }));

    // ------------------------------------------- placed without material bits
    const nomat = fixture('no-material-extra-state.json');
    record('no material bits: every structure defaults to wood and blueprint progress survives', await withSave(browser, nomat, (d) => {
      const g = window.__game;
      const loaded = g.world.placedList();
      const twins = [];
      let x = 100;
      for (const p of loaded) {
        const pair = {};
        for (const material of ['wood', 'stone']) {
          g.world.setPlaced({ id: g.world.placedKey(x, 40), type: p.type, x, y: 30, z: 40, extra: { material } });
          pair[material] = g.world.placedMaxHp(g.world.placedAt(x, 40));
          x++;
        }
        twins.push({ type: p.type, loaded: g.world.placedMaxHp(p), ...pair });
      }
      const byType = (t) => loaded.find((p) => p.type === t);
      const wall = byType('wall');
      const hp0 = wall.extra.hp;
      g.world.damagePlaced(wall, 10, 'melee');
      const meleeDelta = hp0 - wall.extra.hp;
      const inv = g.inventory.serialize();
      const books = g.research.bookList().sort();
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1') || 'null');
      const hpTypes = twins.filter((t) => t.wood > 0);
      const checks = {
        placed: loaded.length === 8,
        woodDefault: twins.every((t) => t.wood === 0 || (t.loaded === t.wood && t.loaded < t.stone)),
        someHpTypes: hpTypes.length >= 2,
        meleeResist: Math.abs(meleeDelta - 6) < 1e-9,
        campfire: Math.abs(byType('campfire').extra.lit - 0.7) < 1e-9,
        power: byType('generator').extra.fuel === 120 && byType('battery').extra.charge === 50,
        crop: byType('crop_plot').extra.seed === 'wheat' && byType('crop_plot').extra.harvests === 2,
        sapling: Math.abs(byType('sapling').extra.grow - 0.5) < 1e-9,
        research: books.join(',') === 'bp1,bp2' && g.research.active === 'bp3' && g.research.progress === 12.5,
        bagSlots: inv.slots.filter(Boolean).length === 9 && inv.selected === 2,
        bagItems: g.inventory.count('pistol') === 1 && g.inventory.count('ammo_9') === 37 &&
          g.inventory.count('wood') === 120 && g.inventory.count('metal_fragment') === 12,
        resaved: !!saved && !!saved.research && saved.research.active === 'bp3' && saved.research.progress === 12.5 &&
          saved.research.books.length === 2 && loaded.every((p) => !p.extra || p.extra.material === undefined),
      };
      return {
        ok: Object.values(checks).every(Boolean), checks,
        placed: loaded.length, twins: hpTypes.map((t) => `${t.type}:${t.loaded}/${t.wood}/${t.stone}`),
        meleeDelta, extras: loaded.map((p) => p.type + (p.extra ? '+' : '')),
        books, active: g.research.active, progress: g.research.progress,
        bag: [inv.slots.filter(Boolean).length, inv.selected],
        resaved: saved && saved.research,
      };
    }));

    // ------------------------------------- door open state + foundation mounts
    const mounts = fixture('door-mounts-71ffbaf.json');
    record('door open + foundation mounts: state, floor snap, collision and re-save survive', await withSave(browser, mounts, () => {
      const g = window.__game;
      const w = g.world;
      const all = w.placedList();
      const f0 = all.find((p) => p.type === 'foundation' && (p.level ?? 0) === 0);
      const f1 = all.find((p) => p.type === 'foundation' && (p.level ?? 0) === 1);
      const doorOpen = all.find((p) => p.type === 'door' && p.extra?.open === true);
      const doorShut = all.find((p) => p.type === 'door' && p.extra?.open === undefined);
      if (!f0 || !f1 || !doorOpen || !doorShut) {
        return { ok: false, error: 'fixture pieces missing', types: all.map((p) => p.type + '/' + p.id) };
      }
      const FOUNDATION_H = w.placedHeight('foundation');
      const fire = w.mountAt(f0.x, f0.z, 0, 'campfire');
      const bench = w.mountAt(f1.x, f1.z, 1, 'workbench1');
      const checks = {
        count: all.length === 6,
        openDoor: doorOpen.extra.open === true && doorShut.extra.open === undefined,
        openHp: doorOpen.extra.hp === 8 && doorShut.extra.hp === 8,
        doorCollision: w.placedHeight('door', doorOpen.id) === 0 && w.placedHeight('door', doorShut.id) === 1.8,
        fireMount: !!fire && fire.type === 'campfire' && Math.abs(fire.y - (f0.y + FOUNDATION_H)) < 1e-9 &&
          Math.abs(fire.extra.lit - 0.6) < 1e-9,
        benchMount: !!bench && bench.type === 'workbench1' && Math.abs(bench.y - (f1.y + FOUNDATION_H)) < 1e-9,
        floorSnap: Math.abs(f1.y - (f0.y + window.__building.storey)) < 1e-9,
      };
      // Re-save: the open state and both mounts must be written back as-is.
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1') || 'null');
      const savedById = Object.fromEntries((saved?.placed ?? []).map((p) => [p.id, p]));
      checks.resaved = !!savedById[doorOpen.id] && savedById[doorOpen.id].extra.open === true &&
        !!savedById[doorShut.id] && savedById[doorShut.id].extra.open === undefined &&
        !!savedById[fire.id] && !!savedById[bench.id];
      // A foundation takes its mount with it (the pair's contract).
      w.removePlaced(f0.id);
      checks.unmount = w.mountAt(f0.x, f0.z, 0, 'campfire') === undefined;
      return { ok: Object.values(checks).every(Boolean), checks,
        f0: { x: f0.x, y: +f0.y.toFixed(3) }, f1: { x: f1.x, y: +f1.y.toFixed(3) },
        fire: fire && { y: +fire.y.toFixed(3), lit: fire.extra.lit },
        bench: bench && { y: +bench.y.toFixed(3) },
        doors: { open: w.placedHeight('door', doorOpen.id), shut: w.placedHeight('door', doorShut.id) } };
    }));

    // ------------------------------- new persisted data: hulls, carts, remainders
    const fleet = fixture('new-persisted-076578a.json');
    record('new persisted data: motorcycle/motorboat hulls, cart cargo and container remainders survive', await withSave(browser, fleet, (d) => {
      const g = window.__game;
      const hulls = g.vehicles.serialize().hulls;
      const kind = (k) => hulls.find((h) => h.state.kind === k);
      const moto = kind('motorcycle'), boat = kind('motorboat');
      const carts = g.carts.serialize();
      const cart = carts.find((c) => c.cargo && c.cargo.id === 'wood');
      const remainder = g.world.containerRemainders['qa:compat:container'];
      const inv = g.inventory.serialize();
      const savedBefore = JSON.stringify({ hulls: hulls.map((h) => h.id), carts, remainder });
      g.save();
      const again = JSON.parse(localStorage.getItem('grit-save-v1') || 'null');
      const savedAfter = JSON.stringify({
        hulls: (again?.vehicles?.hulls ?? []).map((h) => h.id), carts: again?.carts,
        remainder: again?.containerRemainders?.['qa:compat:container'],
      });
      const checks = {
        motorcycle: !!moto && moto.hp === 40 && Number.isFinite(moto.state.x),
        motorboat: !!boat && boat.hp === 40 && Number.isFinite(boat.state.x),
        cart: !!cart && cart.cargo.count === 5 && Math.abs(cart.yaw - 0.5) < 1e-9,
        remainder: JSON.stringify(remainder) === JSON.stringify([['wood', 3], ['stone', 2]]),
        bag: g.inventory.count('pistol') === 1 && g.inventory.count('ammo_9') === 37 && inv.selected === 1,
        resaved: savedBefore === savedAfter,
      };
      // The fleet keeps its ids across the load (no duplicates, no renumber).
      const ids = hulls.map((h) => h.id);
      checks.ids = new Set(ids).size === ids.length && ids.includes('motorcycle:4') && ids.includes('motorboat:5');
      return { ok: Object.values(checks).every(Boolean), checks,
        hulls: ids, cart, remainder };
    }));

    // ----------------- newest persisted data: mounts, ground bags, box, hull states
    const newest = fixture('new-persisted-1b45bf3.json');
    record('mounts, ground bags, a storage box and hull damage states load and re-save', await withSave(browser, newest, async (d) => {
      const g = window.__game;
      // Mount models stream in after boot; restored mounts spawn with them
      // on the next fauna update (which runs only in play).
      for (let i = 0; i < 1200 && !(g.creatures.protos.has('horse') && g.creatures.protos.has('goat')); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      g.input.locked = true;
      for (let i = 0; i < 5; i++) g.update(1 / 60);
      const tamed = g.creatures.tamedList();
      const horse = tamed.find((t) => t.species === 'horse'), goat = tamed.find((t) => t.species === 'goat');
      const savedHorse = d.mounts.find((m) => m.species === 'horse');
      const bags = g.groundBags.bags.map((b) => b.items);
      const boxSaved = d.placed.find((q) => q.type === 'storage_box');
      const box = g.world.placedList().find((q) => q.id === boxSaved.id);
      const cond = (kind) => g.vehicles.list.find((v) => v.kind === kind);
      const buggy = cond('buggy'), moto = cond('motorcycle');
      g.save();
      const again = JSON.parse(localStorage.getItem(g.saveKey));
      const checks = {
        mounts: tamed.length === 2 && !!horse && !!goat,
        horse: !!horse && horse.breed === 'chestnut' && horse.saddle === true && Math.hypot(horse.x - savedHorse.x, horse.z - savedHorse.z) < 0.5,
        hpWithinMax: tamed.every((t) => t.hp <= t.maxHp),
        goat: !!goat && goat.saddle === false,
        bags: bags.length === 2 && bags.some((i) => i.wood === 40) && bags.some((i) => i.scrap === 7),
        box: !!box && box.extra?.label === 'QA stash' && box.extra.box.slots[0] === 'stone' && box.extra.box.counts[0] === 90 &&
          box.extra.box.slots[3] === 'metal_fragment' && box.extra.box.counts[3] === 25,
        worn: !!buggy && buggy.condition === 'worn',
        critical: !!moto && moto.condition === 'critical',
        resavedMounts: (again.mounts ?? []).length === 2 && again.mounts.some((m) => m.species === 'horse' && m.saddle === true),
        resavedBags: (again.groundBags ?? []).length === 2,
        resavedBox: JSON.stringify(again.placed.find((q) => q.id === boxSaved.id)?.extra) === JSON.stringify(boxSaved.extra),
        resavedHulls: JSON.stringify(again.vehicles.hulls.map((h) => [h.id, h.hp])) === JSON.stringify(d.vehicles.hulls.map((h) => [h.id, h.hp])),
      };
      return { ok: Object.values(checks).every(Boolean), checks,
        tamed: tamed.map((t) => `${t.species}/${t.breed || '-'} hp${t.hp}/${t.maxHp}${t.saddle ? ' saddle' : ''}`),
        hulls: [buggy && buggy.condition, moto && moto.condition] };
    }));

    // The mount models stream in after the save is read: an autosave in that
    // window must not drop the tamed mounts it has not spawned yet.
    record('mounts survive an autosave written before their models load', await withSave(browser, newest, async (d, before) => {
      const g = window.__game;
      // Mount models stream in after boot; restored mounts spawn with them.
      for (let i = 0; i < 1200 && !(g.creatures.protos.has('horse') && g.creatures.protos.has('goat')); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      for (let i = 0; i < 5; i++) g.update(1 / 60);
      g.save();
      const after = JSON.parse(localStorage.getItem(g.saveKey)).mounts ?? [];
      const checks = {
        modelsWereHeld: before.held,
        autosaveKept: before.autosaved === 2,
        unloadSaveKept: before.unloadSaved === 2,
        spawnedAfter: g.creatures.tamedList().length === 2,
        finalSave: after.length === 2,
      };
      return { ok: Object.values(checks).every(Boolean), checks, before, after: after.length };
    }, {
      hold: /assets\/models\/creatures\/(horse|sheep)\.glb/,
      before: () => {
        const g = window.__game;
        const held = !g.creatures.protos.has('horse') && !g.creatures.protos.has('goat');
        g.input.locked = true;
        // Six seconds of play: the 5 s autosave fires.
        for (let i = 0; i < 360; i++) g.update(1 / 60);
        const autosaved = (JSON.parse(localStorage.getItem(g.saveKey)).mounts ?? []).length;
        // Closing the tab now saves too (beforeunload).
        window.dispatchEvent(new Event('beforeunload'));
        const unloadSaved = (JSON.parse(localStorage.getItem(g.saveKey)).mounts ?? []).length;
        return { held, autosaved, unloadSaved };
      },
    }));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
