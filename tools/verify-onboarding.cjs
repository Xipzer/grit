// GRIT first-hour onboarding verification - headless puppeteer.
//
// Freezes the rAF loop and drives g.update(1/60) manually. Every objective is
// completed by replaying the real interaction, never by calling event():
//   - harvest: hold LMB on a real tree until a wood drop lands
//   - craft: the Q-menu craft path (Game.craft via the menu hook)
//   - build: RMB places a campfire on the aimed ground cell
//   - eat: E with food selected while hungry
//   - drink: R while standing in water and thirsty
// and checks the HUD contract around them:
//   - the tracker lists five goals, ticks each one exactly when it happens
//   - the empty-state hint above the hotbar shows until the first harvest
//   - tips appear one at a time, only when their trigger is true, use the
//     live key binding, never repeat, and pause while a menu is open
//   - progress persists per save and is not shown in the sandbox
//   - the tracker recedes once every goal is done
//
// Usage: node tools/verify-onboarding.cjs
// Requires: npm run build && npm run preview running (GRIT_URL or port 4173).

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const ob = g.hud.onboarding;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const teleport = (x, z, off = 0) => {
  g.player.pos.set(x, ground(x, z) + off, z);
  g.player.vel.set(0, 0, 0);
};
const aimAt = (tx, ty, tz) => {
  const eye = new T.Vector3();
  g.player.eyePosition(eye);
  const dx = tx - eye.x, dy = ty - eye.y, dz = tz - eye.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const canvas = document.querySelector('canvas');
const $ = (s) => document.querySelector(s);
const rowDone = (id) => $('#objectives .obj-row[data-obj="' + id + '"]').classList.contains('done');
const tip = () => ({ on: $('#starter-tips').classList.contains('on'), text: $('#starter-tips').textContent });
// Let the current tip run out so the next one can show.
const drainTip = () => { for (let i = 0; i < 60 * 8 && tip().on; i++) g.update(DT); };
const select = (id) => g.inventory.setSelected(g.inventory.slots.indexOf(id));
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
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('fresh save: five goals open, empty-state hint on, no tip yet', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(2);
    const rows = [...document.querySelectorAll('#objectives .obj-row')].map((r) => r.dataset.obj);
    const open = rows.every((id) => !rowDone(id));
    const hint = $('#hotbar-hint');
    return { ok: rows.join() === 'harvest,craft,build,eat,drink' && open && hint.classList.contains('on')
        && /gather/i.test(hint.textContent) && !tip().on && ob.isEnabled && !$('#objectives').classList.contains('done'),
      rows, hint: hint.textContent, tip: tip() };
  `);

  await run('tip: harvest tip appears after a few seconds of play, alone', `
    steps(60 * 4);
    const t = tip();
    return { ok: t.on && /LMB/.test(t.text) && /gather/i.test(t.text), tip: t, seen: ob.tipsSeen };
  `);

  await run('tip: craft tip waits for the first harvest (not shown yet)', `
    drainTip();
    steps(30);
    return { ok: !tip().on && !ob.tipsSeen.includes('tip-craft'), tip: tip(), seen: ob.tipsSeen };
  `);

  await run('harvest: holding LMB on a real tree completes the goal and clears the hint', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 150);
    const t = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => Math.hypot(a.x - g.player.pos.x, a.z - g.player.pos.z) - Math.hypot(b.x - g.player.pos.x, b.z - g.player.pos.z))[0];
    if (!t) return { ok: false, detail: 'no tree' };
    const ang = Math.atan2(t.z - g.player.pos.z, t.x - g.player.pos.x);
    // The starting rock, aimed at the canopy-scaled trunk (same geometry as
    // verify-audio's harvest check).
    select('rock');
    teleport(t.x - Math.cos(ang) * 3, t.z - Math.sin(ang) * 3);
    aimAt(t.x, t.y + t.radius * 0.8 * t.scale, t.z);
    steps(2);
    const aimed = g.interact.hit?.obj?.id === t.id;
    const before = rowDone('harvest');
    g.input.harvestHeld = true;
    let i = 0;
    for (; i < 600 && !rowDone('harvest'); i++) g.update(DT);
    g.input.harvestHeld = false;
    steps(2);
    const hint = $('#hotbar-hint');
    return { ok: aimed && !before && rowDone('harvest') && g.inventory.count('wood') > 0 && !hint.classList.contains('on'),
      aimed, frames: i, wood: g.inventory.count('wood'), hint: hint.textContent };
  `);

  await run('tip: craft tip follows the harvest and names Q', `
    let i = 0;
    for (; i < 60 * 3 && !(tip().on && /craft/i.test(tip().text)); i++) g.update(DT);
    const t = tip();
    return { ok: t.on && /Q/.test(t.text) && /craft/i.test(t.text), tip: t, frames: i };
  `);

  await run('tip: tips pause while a menu is open', `
    drainTip();
    // Queue the build tip's precondition is still false; force a known
    // eligible tip instead: thirst low queues the drink tip.
    g.survival.stats.thirst = 50;
    g.toggleMenu('craft');
    const open = !!g.menus.open;
    steps(60);
    const whileOpen = tip();
    g.toggleMenu('craft');
    g.input.locked = true;
    steps(2);
    const after = tip();
    return { ok: open && !whileOpen.on && after.on && /water/i.test(after.text), whileOpen, after };
  `);

  await run('craft: clicking Craft in the Q menu completes the goal', `
    drainTip();
    g.survival.stats.thirst = 100;
    g.inventory.add('wood', 200);
    const before = rowDone('craft');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }));
    const open = g.menus.open;
    const btn = document.querySelector('#menu-craft button[data-recipe="campfire"]');
    if (!btn) return { ok: false, open, detail: 'no campfire Craft button' };
    const disabled = btn.disabled;
    btn.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }));
    g.input.locked = true;
    steps(1);
    return { ok: !before && open === 'craft' && !disabled && rowDone('craft') && g.inventory.count('campfire') >= 1,
      open, disabled, campfires: g.inventory.count('campfire'), closed: g.menus.open };
  `);

  await run('tip: build tip follows the first craft and names the live build key', `
    let i = 0;
    for (; i < 60 * 9 && !(tip().on && /build mode/i.test(tip().text)); i++) g.update(DT);
    const first = tip();
    const keyEl = document.querySelector('#starter-tips kbd');
    return { ok: first.on && /build mode/i.test(first.text) && keyEl && keyEl.textContent === 'V', tip: first, key: keyEl?.textContent };
  `);

  await run('build: RMB places the campfire on the aimed cell and completes the goal', `
    drainTip();
    const p = g.player.pos;
    let spot = null;
    for (let r = 3; r < 40 && !spot; r += 2) {
      for (let a = 0; a < 12 && !spot; a++) {
        const x = p.x + Math.cos(a / 12 * Math.PI * 2) * r, z = p.z + Math.sin(a / 12 * Math.PI * 2) * r;
        const tx = x + 2.5;
        if (g.world.slopeAt(x, z) < 0.2 && g.world.slopeAt(tx, z) < 0.2 && ground(x, z) > 13
          && g.world.objectsNear(x, z, 3).length === 0 && g.world.objectsNear(tx, z, 3).length === 0
          && !g.world.placedAt(Math.floor(tx), Math.floor(z))) spot = { x, z };
      }
    }
    if (!spot) return { ok: false, detail: 'no flat spot' };
    teleport(spot.x, spot.z);
    select('campfire');
    const tx = spot.x + 2.5, tz = spot.z;
    aimAt(tx, ground(tx, tz), tz);
    steps(2);
    const before = rowDone('build');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    steps(2);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    const placed = g.world.placedList().some((q) => q.type === 'campfire');
    return { ok: !before && placed && rowDone('build'), placed, hit: g.interact.hit?.kind };
  `);

  await run('eat: E with food while hungry completes the goal; a full belly does not', `
    g.inventory.add('food', 2);
    select('food');
    g.survival.stats.hunger = 100;
    g.interact.eat();
    const fullNoCount = !rowDone('eat');
    g.survival.stats.hunger = 40;
    // The eat tip fires on its own trigger (hunger < 60 with food in the bag).
    drainTip();
    let i = 0;
    for (; i < 60 * 9 && !(tip().on && /eat/i.test(tip().text)); i++) g.update(DT);
    const eatTip = tip();
    // The campfire placed by the build check is still under the crosshair:
    // E would service it instead of eating. Step back and look at the sky.
    teleport(g.player.pos.x, g.player.pos.z + 3);
    g.input.pitch = 1.4;
    steps(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true }));
    steps(1);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE', bubbles: true }));
    return { ok: fullNoCount && eatTip.on && eatTip.text.includes('E') && rowDone('eat'), eatTip, hunger: g.survival.stats.hunger };
  `);

  await run('drink: R in water while thirsty completes the goal; dry land does not', `
    g.player.inWater = false;
    g.survival.stats.thirst = 40;
    g.interact.drink();
    const dryNoCount = !rowDone('drink');
    // Find shallow water and stand in it. The water surface includes the
    // swell, so a candidate is only accepted once the body actually reports
    // inWater - the goal is about drinking in water, not about a spot that
    // merely looks wet from its height.
    let w = null;
    for (let r = 4; r < 900 && !w; r += 8) {
      for (let a = 0; a < 24 && !w; a++) {
        const x = Math.cos(a / 24 * Math.PI * 2) * r, z = Math.sin(a / 24 * Math.PI * 2) * r;
        const h = ground(x, z);
        if (!(h < g.water.position.y - 0.4 && h > g.water.position.y - 1.2)) continue;
        g.player.pos.set(x, g.water.position.y - 0.3, z);
        g.player.vel.set(0, 0, 0);
        steps(10);
        if (g.player.inWater) w = { x, z };
      }
    }
    const inWater = g.player.inWater;
    g.survival.stats.thirst = 40;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
    steps(2);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
    return { ok: dryNoCount && inWater && rowDone('drink'), inWater, thirst: g.survival.stats.thirst };
  `);

  await run('tracker: holds on completion, then recedes', `
    const all = ['harvest', 'craft', 'build', 'eat', 'drink'].every(rowDone);
    steps(60);
    const shownAtFirst = !$('#objectives').classList.contains('done');
    steps(60 * 6);
    const hidden = $('#objectives').classList.contains('done');
    return { ok: all && shownAtFirst && hidden, all, shownAtFirst, hidden, done: ob.objectivesDone };
  `);

  await run('tips: each tip shown at most once per save', `
    const seen = ob.tipsSeen;
    const unique = new Set(seen).size === seen.length;
    // Re-trigger every condition and confirm nothing new queues.
    g.survival.stats.hunger = 20; g.survival.stats.thirst = 20;
    steps(60 * 10);
    const again = ob.tipsSeen;
    return { ok: unique && again.length === seen.length && seen.length === 5, seen, again };
  `);

  await run('persistence: progress survives a reload of the same save', `
    const key = Object.keys(localStorage).find((k) => k.startsWith('grit-onboarding-v1:'));
    const data = key ? JSON.parse(localStorage.getItem(key)) : null;
    const fresh = new ob.constructor();
    fresh.configure(key.slice('grit-onboarding-v1:'.length));
    return { ok: !!data && data.done.length === 5 && data.seen.length === 5
        && ['harvest', 'craft', 'build', 'eat', 'drink'].every((e) => fresh.isDone(e)), key, done: data?.done };
  `);


  await run('perf: onboarding update costs microseconds per frame', `
    const ctx = { hunger: 90, thirst: 90, inWater: false, hasFood: true };
    const n = 20000;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ob.update(DT, ctx);
    const us = (performance.now() - t0) / n * 1000;
    return { ok: us < 5, usPerFrame: +us.toFixed(3) };
  `);

  // Sandbox: launched through the real ?sandbox=1 path on a second page.
  {
    const sb = await browser.newPage();
    await sb.setViewport({ width: 1280, height: 720 });
    await sb.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    await sb.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12&sandbox=1'), { waitUntil: 'load', timeout: 60000 });
    await sb.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    const d = await sb.evaluate(() => {
      const g = window.__game, $ = (s) => document.querySelector(s);
      g.input.locked = true;
      for (let i = 0; i < 60 * 5; i++) g.update(1 / 60);
      return { sandbox: g.sandbox, enabled: g.hud.onboarding.isEnabled,
        hidden: $('#objectives').hidden && $('#starter-tips').hidden && $('#hotbar-hint').hidden,
        tipOn: $('#starter-tips').classList.contains('on') };
    });
    const ok = d.sandbox === true && d.enabled === false && d.hidden && !d.tipOn;
    results.push({ name: 'sandbox: launched with ?sandbox=1, onboarding is off and hidden', ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  sandbox: launched with ?sandbox=1, onboarding is off and hidden  ' + JSON.stringify(d));
    await sb.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' tests, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length || pageErrors.length ? 1 : 0);
})().catch((e) => {
  console.error('VERIFY ERROR:', e);
  process.exit(2);
});
