// GRIT cooking verification - headless puppeteer.
//
// Freezes the rAF loop and validates campfire cooking:
//   - craft and place a campfire, then E on it opens the cooking panel
//   - recipes are disabled without ingredients or with the fire out
//   - cooking pays the raw ingredients and adds the meal (all or nothing)
//   - the fire guard refuses a direct cook when the fire is out
//   - eating a meal restores hunger/health/thirst from the recipe table
//   - the old E-on-held-meat shortcut still roasts plain meat
//
// Usage: node tools/verify-cooking.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const canvas = document.querySelector('canvas');
const ground = (x, z) => g.world.heightAt(x, z);
const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aimAt = (tx, ty, tz) => {
  const e = eye();
  const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const aimGround = (x, z) => aimAt(x + 0.5, ground(x + 0.5, z + 0.5) + 0.05, z + 0.5);
const rmb = () => canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
const pressE = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const select = (id, n = 1) => { clearBag(); g.inventory.add(id, n); g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1); };
const cookBtn = (id) => document.querySelector('button[data-cook="' + id + '"]');
/** Flat, clear cell close enough to cook from (fire reach is 3 m). */
const flatCell = () => {
  for (let r = 1; r <= 2; r++) for (let a = 0; a < 24; a++) {
    const t = (a / 24) * Math.PI * 2;
    const x = Math.floor(g.player.pos.x + Math.cos(t) * (r + 0.5));
    const z = Math.floor(g.player.pos.z + Math.sin(t) * (r + 0.5));
    if (ground(x + 0.5, z + 0.5) < 13.5 || g.world.slopeAt(x + 0.5, z + 0.5) > 0.18) continue;
    if (g.world.objectsNear(x + 0.5, z + 0.5, 1.5).length) continue;
    if (g.world.placedAt(x, z)) continue;
    return { x, z };
  }
  return null;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    headless: true, // never open a window (house rule)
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

  const CTX = {};
  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(
        new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'),
        CTX,
      );
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  const setup = await run('setup: lock, craft and place a lit campfire', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(60);
    clearBag();
    g.inventory.add('wood', 100);
    g.menus.toggle('craft');
    const button = document.querySelector('button[data-recipe="campfire"]');
    const disabled = !button || button.disabled;
    if (button) button.click();
    g.menus.close();
    const crafted = g.inventory.count('campfire') === 1;
    const cell = flatCell();
    if (!cell) return { ok: false, reason: 'no cell', crafted, disabled };
    select('campfire');
    aimGround(cell.x, cell.z); steps(1);
    rmb(); steps(1);
    const fire = g.world.placedAt(cell.x, cell.z);
    return { ok: !disabled && crafted && !!fire && fire.type === 'campfire' && (fire.extra.lit ?? 0) > 0,
      crafted, disabled, cell, fire: fire && { type: fire.type, lit: fire.extra.lit, y: +fire.y.toFixed(2) } };
  `);
  CTX.CELL = setup.cell;

  await run('panel: E on the campfire opens the cooking panel', `
    const c = ctx.CELL;
    const fire = g.world.placedAt(c.x, c.z);
    aimAt(c.x + 0.5, fire.y + 0.25, c.z + 0.5); steps(1);
    pressE(); steps(1);
    const open = g.menus.open === 'cook';
    const rows = document.querySelectorAll('#menu-cook [data-cook-row]').length;
    const buttons = [...document.querySelectorAll('#menu-cook button[data-cook]')];
    const allDisabled = buttons.length > 0 && buttons.every((b) => b.disabled);
    const want = window.__cookRecipes.length;
    return { ok: open && rows === want && allDisabled, open, rows, want, buttons: buttons.length, allDisabled };
  `);

  await run('disabled: no ingredients leaves every recipe disabled', `
    const c = ctx.CELL;
    g.menus.close();
    clearBag();
    g.menus.toggle('cook');
    const buttons = [...document.querySelectorAll('#menu-cook button[data-cook]')];
    const allDisabled = buttons.length === window.__cookRecipes.length && buttons.every((b) => b.disabled);
    // Give the stew ingredients: only that row enables.
    g.inventory.add('meat', 2); g.inventory.add('food', 1); g.inventory.add('wheat', 2);
    const stew = cookBtn('hearty_stew');
    const others = buttons.filter((b) => b.dataset.cook !== 'hearty_stew');
    const onlyStew = !!stew && !stew.disabled && others.every((b) => b.disabled);
    return { ok: allDisabled && onlyStew, allDisabled, onlyStew, stewDisabled: stew && stew.disabled };
  `);

  await run('cook: the stew pays its ingredients and lands in the bag', `
    const before = { meat: g.inventory.count('meat'), food: g.inventory.count('food'), wheat: g.inventory.count('wheat') };
    cookBtn('hearty_stew').click();
    steps(1);
    const after = { meat: g.inventory.count('meat'), food: g.inventory.count('food'), wheat: g.inventory.count('wheat') };
    const stew = g.inventory.count('hearty_stew');
    return { ok: stew === 1 && after.meat === before.meat - 2 && after.food === before.food - 1 && after.wheat === before.wheat - 2,
      before, after, stew };
  `);

  await run('fire: an extinguished campfire disables cooking and the guard refuses', `
    const c = ctx.CELL;
    const fire = g.world.placedAt(c.x, c.z);
    fire.extra = { ...fire.extra, lit: 0 };
    g.menus.refresh();
    const buttons = [...document.querySelectorAll('#menu-cook button[data-cook]')];
    const allDisabled = buttons.length === window.__cookRecipes.length && buttons.every((b) => b.disabled);
    const refused = g.cook('cooked_meat') === false;
    const toasts = [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);
    const toast = toasts.length ? toasts[toasts.length - 1] : '';
    return { ok: allDisabled && refused && /lit campfire/i.test(toast), allDisabled, refused, toast };
  `);

  await run('eat: a meal restores the recipe values', `
    const c = ctx.CELL;
    const fire = g.world.placedAt(c.x, c.z);
    fire.extra = { ...fire.extra, lit: 1 };
    g.menus.close();
    g.survival.stats.hunger = 10; g.survival.stats.health = 40; g.survival.stats.thirst = 10;
    select('hearty_stew');
    // Aim away from the fire so E is the eat path.
    aimAt(g.player.pos.x, g.player.pos.y + 40, g.player.pos.z); steps(1);
    pressE(); steps(1);
    const s = g.survival.stats;
    // One survival tick runs between the eat and the read: allow its drain.
    const near = (v, want) => Math.abs(v - want) < 0.1;
    return { ok: near(s.hunger, 100) && near(s.health, 65) && near(s.thirst, 20) && g.inventory.count('hearty_stew') === 0,
      hunger: s.hunger, health: s.health, thirst: s.thirst, left: g.inventory.count('hearty_stew') };
  `);

  await run('fish and porridge: each recipe pays and produces its meal', `
    const c = ctx.CELL;
    const fire = g.world.placedAt(c.x, c.z);
    fire.extra = { ...fire.extra, lit: 1 };
    clearBag();
    g.inventory.add('meat', 1); g.inventory.add('scrap', 1);
    g.inventory.add('wheat', 3); g.inventory.add('milk', 1);
    g.menus.toggle('cook');
    cookBtn('grilled_fish').click();
    cookBtn('porridge').click();
    steps(1);
    const fish = g.inventory.count('grilled_fish');
    const porridge = g.inventory.count('porridge');
    const spent = g.inventory.count('meat') === 0 && g.inventory.count('scrap') === 0 && g.inventory.count('wheat') === 0 && g.inventory.count('milk') === 0;
    g.menus.close();
    return { ok: fish === 1 && porridge === 1 && spent, fish, porridge, spent };
  `);

  await run('shortcut: E with raw meat near the fire still roasts one', `
    const c = ctx.CELL;
    const fire = g.world.placedAt(c.x, c.z);
    fire.extra = { ...fire.extra, lit: 1 };
    select('meat', 3);
    const cooked0 = g.inventory.count('cooked_meat');
    aimAt(g.player.pos.x, g.player.pos.y + 40, g.player.pos.z); steps(1);
    pressE(); steps(1);
    return { ok: g.inventory.count('cooked_meat') === cooked0 + 1 && g.inventory.count('meat') === 2,
      cooked: g.inventory.count('cooked_meat'), meat: g.inventory.count('meat') };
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
