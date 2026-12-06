// GRIT save / load verification — headless puppeteer.
//
// Freezes the rAF loop and validates the localStorage save round-trip:
//   - g.save() serializes seed, inventory, stats, time, placed structures,
//     object HP, extra objects and research unlocks
//   - reloading the same seed restores every one of them
//   - a save from another seed is ignored (no cross-world leakage)
//   - sandbox uses its own save key and never touches the survival save
//   - a corrupted save is discarded without a page error
//
// Usage: node tools/verify-save-load.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const BASE = '?menu=0&seed=123&time=12';
const FRESH = '?menu=0&fresh=1&seed=123&time=12';

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const KEY = 'grit-save-v1';
const SANDBOX_KEY = 'grit-save-v1-sandbox';
const readSave = () => JSON.parse(localStorage.getItem(KEY) || 'null');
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
  const open = async (query) => {
    await page.goto(require('./preview-url.cjs')(query), { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
  };

  // ------------------------------------------------------------ write state
  await open(FRESH);
  const saved = await run('save: write a distinctive state and serialize it', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    for (let i = 0; i < 200; i++) g.update(DT);
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('pistol', 1); g.inventory.add('ammo_9', 37); g.inventory.add('wood', 120);
    g.inventory.setSelected(2);
    g.survival.stats = { health: 42, hunger: 33, thirst: 22, temp: 18, stamina: 55 };
    g.time = 123.456;
    g.world.setPlaced({ id: g.world.placedKey(30, 30), type: 'foundation', x: 30, y: 30, z: 30, extra: { hp: 5 } });
    g.world.setPlaced({ id: g.world.placedKey(31, 30), type: 'campfire', x: 31, y: 30, z: 30, extra: { lit: 0.7 } });
    const near = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 30);
    const obj = near[0];
    g.world.objHp[obj.id] = 1;
    g.world.loadExtra([{ x: 12.5, y: 20.25, z: -4.5, scale: 1.2, rot: 0.5 }]);
    const bp = window.__blueprints[0];
    g.research.grantBook(bp, g.inventory);
    g.save();
    const data = readSave();
    return { ok: !!data && data.seed === 123 && data.inventory.counts.includes(37) && data.stats.health === 42 &&
      data.placed.length === 2 && data.extra.length === 1 && data.research.books.includes(bp.id) && Math.abs(data.time - 123.456) < 1e-6,
      seed: data && data.seed, placed: data && data.placed.length, extra: data && data.extra.length,
      books: data && data.research.books, time: data && data.time, objId: obj.id };
  `);

  // ------------------------------------------------------------- read state
  await open(BASE);
  await run('load: same seed restores inventory, stats, time, placed, objHp, extra, research', `
    const objId = ${JSON.stringify(saved.objId)};
    const p30 = g.world.placedAt(30, 30);
    const p31 = g.world.placedAt(31, 30);
    const extra = g.world.saveExtra();
    const bp = window.__blueprints[0];
    return {
      ok: g.inventory.count('pistol') === 1 && g.inventory.count('ammo_9') === 37 && g.inventory.count('wood') === 120 &&
        g.inventory.selected === 2 && g.survival.stats.health === 42 && g.survival.stats.hunger === 33 &&
        Math.abs(g.time - 123.456) < 2 &&
        !!p30 && p30.type === 'foundation' && p30.extra.hp === 5 &&
        !!p31 && p31.type === 'campfire' && Math.abs(p31.extra.lit - 0.7) < 1e-3 &&
        g.world.objHp[objId] === 1 && extra.length >= 1 && g.research.hasBook(bp.id),
      inv: [g.inventory.count('pistol'), g.inventory.count('ammo_9'), g.inventory.count('wood')],
      stats: g.survival.stats, time: +g.time.toFixed(3),
      placed: [p30 && p30.type, p31 && p31.type], extra: extra.length, book: g.research.hasBook(bp.id),
      selected: g.inventory.selected, lit: p31 && p31.extra.lit, hp: p30 && p30.extra.hp,
      objHp: g.world.objHp[objId], objId,
    };
  `);

  // -------------------------------------------------------- seed mismatch
  await open('?menu=0&seed=124&time=12');
  await run('load: a save from another seed is ignored', `
    return { ok: g.inventory.count('pistol') === 0 && g.inventory.count('ammo_9') === 0 && g.world.placedList().length === 0,
      pistol: g.inventory.count('pistol'), placed: g.world.placedList().length };
  `);

  // ----------------------------------------------------------- sandbox key
  await open('?sandbox=1&menu=0&seed=123');
  await run('sandbox: separate save key, survival save untouched', `
    const survivalBefore = localStorage.getItem(KEY);
    g.input.locked = true;
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('katana', 1);
    g.save();
    const sandbox = JSON.parse(localStorage.getItem(SANDBOX_KEY) || 'null');
    const survivalAfter = localStorage.getItem(KEY);
    return { ok: g.inventory.size === 64 && !!sandbox && sandbox.inventory.slots.includes('katana') &&
      survivalAfter === survivalBefore && !sandbox.inventory.slots.includes('pistol'),
      sandboxHasKatana: !!sandbox && sandbox.inventory.slots.includes('katana'),
      survivalUnchanged: survivalAfter === survivalBefore };
  `);

  // ------------------------------------------------------------- corrupted
  await page.evaluate(() => localStorage.setItem('grit-save-v1', '{not json'));
  await open(BASE);
  await run('load: a corrupted save is discarded, not thrown', `
    return { ok: g.inventory.count('pistol') === 0 && g.world.placedList().length === 0,
      pistol: g.inventory.count('pistol'), placed: g.world.placedList().length };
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
