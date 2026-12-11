// GRIT survival stats verification — headless puppeteer.
//
// Freezes the rAF loop and validates the Rust-style survival model:
//   - hunger drains 1/30 s (2x sprinting), thirst 1/20 s
//   - temperature drifts to the ambient target (day 30 / night 10, fire 40,
//     water 18) at the authored rates
//   - stamina drains 12/s sprinting, regenerates 6/s moving, 12/s idle
//   - starvation / dehydration / cold damage, and regen when fed + watered
//   - eat/drink caps, damage, respawn reset, dead getter
//   - integration: a starving player loses health through g.update, and a
//     lethal frame respawns at spawn with full stats
//
// Usage: node tools/verify-survival.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const s = g.survival;
const ctxBase = { inWater: false, nearFire: false, sprinting: false, moving: false, timeOfDay: 0.25, tempMod: 0 };
/** Run the survival model for N seconds with a context, stepping dt. */
const tick = (seconds, ctx = {}) => {
  const c = { ...ctxBase, ...ctx };
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) s.update(DT, c);
};
const reset = () => { s.respawn(); };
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

  await run('setup: real survival game with full stats', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    reset();
    return { ok: g.sandbox === false && s.stats.hunger === 100 && s.stats.thirst === 100, sandbox: g.sandbox };
  `);

  await run('hunger: 1 per 30 s walking, 2x sprinting', `
    reset(); const h0 = s.stats.hunger;
    tick(30, { moving: true });
    const walk = h0 - s.stats.hunger;
    reset(); const h1 = s.stats.hunger;
    tick(30, { moving: true, sprinting: true });
    const sprint = h1 - s.stats.hunger;
    return { ok: Math.abs(walk - 1) < 0.02 && Math.abs(sprint - 2) < 0.04, walk: +walk.toFixed(3), sprint: +sprint.toFixed(3) };
  `);

  await run('thirst: 1 per 20 s', `
    reset(); const t0 = s.stats.thirst;
    tick(20);
    const d = t0 - s.stats.thirst;
    return { ok: Math.abs(d - 1) < 0.02, thirst: +d.toFixed(3) };
  `);

  await run('temperature: drifts to day 30 / night 10 / fire 40 / water 18', `
    const settle = (ctx, seconds = 120) => { s.stats.temp = 28; tick(seconds, ctx); return +s.stats.temp.toFixed(2); };
    const day = settle({ timeOfDay: 0.25 });
    const night = settle({ timeOfDay: 0.75 });
    const fire = settle({ nearFire: true, timeOfDay: 0.75 }, 30);
    const water = settle({ inWater: true, timeOfDay: 0.25 }, 120);
    return { ok: Math.abs(day - 30) < 0.5 && Math.abs(night - 10) < 0.5 && Math.abs(fire - 40) < 0.5 && Math.abs(water - 18) < 0.5,
      day, night, fire, water };
  `);

  await run('temperature: weather tempMod shifts the ambient target', `
    s.stats.temp = 28; tick(120, { timeOfDay: 0.25, tempMod: -8 });
    const cold = s.stats.temp;
    return { ok: Math.abs(cold - 22) < 0.6, temp: +cold.toFixed(2) };
  `);

  await run('stamina: -12/s sprinting, +6/s moving, +12/s idle', `
    s.stats.stamina = 50; tick(2, { moving: true, sprinting: true });
    const sprint = s.stats.stamina;
    s.stats.stamina = 50; tick(2, { moving: true });
    const walk = s.stats.stamina;
    s.stats.stamina = 50; tick(2);
    const idle = s.stats.stamina;
    return { ok: Math.abs(sprint - 26) < 0.3 && Math.abs(walk - 62) < 0.3 && Math.abs(idle - 74) < 0.3,
      sprint: +sprint.toFixed(1), walk: +walk.toFixed(1), idle: +idle.toFixed(1) };
  `);

  await run('damage: starvation + dehydration + cold, no regen while empty', `
    s.stats = { health: 100, hunger: 0, thirst: 0, temp: 10, stamina: 100 };
    tick(10);
    const h = s.stats.health;
    // 10 s * (1 + 1.5 + 0.5 * (1 - temp/20)) with temp drifting upward.
    return { ok: h < 100 && h > 60, health: +h.toFixed(2) };
  `);

  await run('regen: fed + watered recovers 1 hp/s', `
    s.stats = { health: 50, hunger: 80, thirst: 80, temp: 28, stamina: 100 };
    tick(5);
    return { ok: Math.abs(s.stats.health - 55) < 0.2, health: +s.stats.health.toFixed(2) };
  `);

  await run('eat/drink: caps, gains, and refusal at full', `
    s.stats = { health: 50, hunger: 40, thirst: 40, temp: 28, stamina: 100 };
    const ate = s.eat(40, 5), afterEat = { hunger: s.stats.hunger, health: s.stats.health };
    const drank = s.drink(), afterDrink = s.stats.thirst;
    s.stats.hunger = 100; s.stats.thirst = 100;
    const ateFull = s.eat(), drankFull = s.drink();
    return { ok: ate && afterEat.hunger === 80 && afterEat.health === 55 && drank && afterDrink === 100 && !ateFull && !drankFull,
      ate, afterEat, drank, afterDrink, ateFull, drankFull };
  `);

  await run('damage/respawn/dead: reset clears everything', `
    s.stats.health = 100;
    s.damage(30);
    const hurt = s.stats.health;
    s.stats.health = 0;
    const dead = s.dead;
    s.respawn();
    return { ok: hurt === 70 && dead && s.stats.health === 100 && !s.dead, hurt, dead, after: s.stats.health };
  `);

  await run('wound: hard creature hit bleeds without stacking or passive regen', `
    reset();
    const hit = n => g.creatures.onPlayerHit(n, 0, 0, 0);
    hit(9);
    const minor = !s.stats.bleeding;
    hit(10); hit(10);
    tick(6);
    return { ok: minor && s.stats.bleeding && Math.abs(s.stats.health - 68) < 0.001, hp: s.stats.health };
  `);

  await run('bandage: hand-craft spends exactly 4 cloth; no output space refunds inputs', `
    const inv = g.inventory;
    inv.slots.fill('rock'); inv.counts.fill(1);
    inv.slots[0] = 'cloth'; inv.counts[0] = 5;
    g.menus.toggle('craft');
    const craft = () => document.querySelector('button[data-recipe="bandage"]');
    craft().click();
    const refunded = inv.count('cloth') === 5 && inv.count('bandage') === 0;
    inv.remove('cloth', 2);
    const short = craft().disabled;
    craft().click();
    const untouched = inv.count('cloth') === 3 && inv.count('bandage') === 0;
    inv.add('cloth', 1);
    craft().click();
    g.menus.close();
    return { ok: refunded && short && untouched && inv.count('cloth') === 0 && inv.count('bandage') === 1 };
  `);

  await run('treatment: E spends one bandage, clears HUD signal, no free healing or waste', `
    const inv = g.inventory;
    inv.setSelected(inv.slots.indexOf('bandage'));
    inv.add('bandage', 1);
    steps(1);
    const badge = document.querySelector('#ci-bleeding');
    const visible = !badge.hidden && badge.textContent.includes('BLEEDING');
    const hp = s.stats.health;
    const use = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
    use(); use();
    const treated = !s.stats.bleeding && s.stats.health === hp && inv.count('bandage') === 1;
    steps(1);
    return { ok: visible && treated && badge.hidden && s.stats.health > hp, treated, visible };
  `);

  await run('wound: a big hit leaves heavy bleeding that drains 3x and refuses a bandage', `
    reset();
    const inv = g.inventory;
    inv.slots.fill(null); inv.counts.fill(0); inv.setSelected(0);
    const hit = n => g.creatures.onPlayerHit(n, 0, 0, 0);
    hit(22);
    const heavy = s.stats.bleeding === 2;
    const hp0 = s.stats.health;
    tick(4);
    const drained = hp0 - s.stats.health;
    inv.add('bandage', 2); inv.add('medical_kit', 1);
    inv.setSelected(inv.slots.indexOf('bandage'));
    steps(1);
    const badge = document.querySelector('#ci-bleeding').textContent;
    const use = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
    use();
    const refused = s.stats.bleeding === 2 && inv.count('bandage') === 2;
    inv.setSelected(inv.slots.indexOf('medical_kit'));
    steps(1);
    const hp1 = s.stats.health;
    use();
    const treated = s.stats.bleeding === 0 && inv.count('medical_kit') === 0 && s.stats.health === Math.min(100, hp1 + 40);
    return { ok: heavy && Math.abs(drained - 6) < 0.1 && badge.includes('HEAVY') && refused && treated,
      heavy, drained: +drained.toFixed(2), badge, refused, treated, hp: +s.stats.health.toFixed(1) };
  `);

  await run('save: active wound persists, legacy stats and respawn clear it', `
    s.damage(10);
    const saved = JSON.parse(JSON.stringify(s.serialize()));
    reset();
    const clean = !s.stats.bleeding;
    s.load(saved);
    const restored = s.stats.bleeding && s.stats.health === saved.health;
    delete saved.bleeding;
    s.load(saved);
    return { ok: clean && restored && !s.stats.bleeding && s.stats.health === saved.health };
  `);

  await run('save: heavy wound persists and a legacy boolean loads as light', `
    reset(); s.damage(30);
    const saved = JSON.parse(JSON.stringify(s.serialize()));
    reset(); s.load(saved);
    const heavy = s.stats.bleeding === 2;
    s.load({ ...saved, bleeding: true });
    const legacy = s.stats.bleeding === 1;
    return { ok: heavy && legacy, saved: saved.bleeding, heavy, legacy };
  `);

  await run('armour: craft with hide and cloth, equip, compare identical creature hits', `
    reset();
    const inv = g.inventory;
    inv.slots.fill(null); inv.counts.fill(0); inv.setSelected(0);
    inv.add('hide', 3); inv.add('cloth', 8);
    g.menus.toggle('craft');
    const craft = () => document.querySelector('button[data-recipe="hide_vest"]');
    const short = craft().disabled;
    inv.add('hide', 1); craft().click(); g.menus.close();
    const paid = inv.count('hide') === 0 && inv.count('cloth') === 0 && inv.count('hide_vest') === 1;
    const hit = n => g.creatures.onPlayerHit(n, 0, 0, 0);
    const use = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
    hit(12);
    const bare = s.stats.health === 88 && s.stats.bleeding;
    use();
    const existingWound = s.stats.bleeding;
    reset(); inv.setSelected(1); hit(12);
    const worn = s.stats.health === 91 && !s.stats.bleeding;
    hit(13);
    const threshold = s.stats.health === 81 && s.stats.bleeding;
    inv.setSelected(0); use(); reset(); hit(12);
    return { ok: short && paid && bare && existingWound && worn && threshold && s.stats.health === 88 && !inv.equippedArmour,
      short, paid, bare, existingWound, worn, threshold };
  `);

  await run('armour sets: hide 1/4, bone 1/3, metal 1/2, one worn at a time', `
    reset();
    const inv = g.inventory;
    inv.slots.fill(null); inv.counts.fill(0); inv.setSelected(0);
    const hit = (n) => { reset(); g.creatures.onPlayerHit(n, 0, 0, 0); return 100 - s.stats.health; };
    const bare = hit(12);
    inv.add('hide_vest', 1); inv.add('bone_armour', 1); inv.add('metal_armour', 1);
    const wear = (id) => { inv.setSelected(inv.slots.indexOf(id)); g.interact.useArmour(); };
    wear('hide_vest'); const hide = hit(12);
    wear('bone_armour'); const bone = hit(12); const swapped = inv.equippedArmour;
    wear('metal_armour'); const metal = hit(12);
    const saved = JSON.parse(JSON.stringify(inv.serialize()));
    inv.load(saved); const restored = inv.equippedArmour === 'metal_armour';
    inv.remove('metal_armour', 1); const lost = !inv.equippedArmour;
    return { ok: bare === 12 && hide === 9 && bone === 8 && metal === 6 && swapped === 'bone_armour' && restored && lost,
      bare, hide, bone, metal, swapped, restored, lost };
  `);

  await run('armour: save round trip, legacy default, no protection without item', `
    const inv = g.inventory;
    inv.setSelected(inv.slots.indexOf('hide_vest'));
    inv.toggleArmour();
    const saved = JSON.parse(JSON.stringify(inv.serialize()));
    inv.remove('hide_vest', 1);
    const lost = !inv.equippedArmour;
    const empty = inv.serialize(); inv.load({ ...empty, equippedArmour: 'hide_vest' });
    const noGhost = !inv.equippedArmour;
    inv.load(saved); const restored = inv.equippedArmour === 'hide_vest';
    delete saved.equippedArmour; inv.load(saved);
    return { ok: lost && noGhost && restored && !inv.equippedArmour && inv.count('hide_vest') === 1 };
  `);

  await run('integration: starving player loses health through g.update', `
    reset();
    s.stats.hunger = 0; s.stats.thirst = 0; s.stats.health = 100;
    steps(120);
    const h = s.stats.health;
    return { ok: h < 100, health: +h.toFixed(2) };
  `);

  await run('radiation: space centre 2/s and oil rig 4/s, leaving restores stamina', `
    reset();
    const sites = window.__monuments.sites(g.seed);
    const centre = sites.find(p => p.type === 'space_center');
    const rig = sites.find(p => p.type === 'oil_rig');
    const go = (p, dx=0, dy=0) => {
      g.player.spawn(p.x + dx, g.world.heightAt(p.x + dx, p.z) + dy + 0.02, p.z);
      steps(1);
    };
    // Every monument without a hot zone stays clean.
    for (const site of sites.filter(p => p !== centre && p !== rig)) go(site);
    const safe = s.stats.radiation === 0;
    go(centre, 0, 25);
    const high = s.stats.radiation === 0;
    const label = () => document.querySelector('#ci-stamina .ci-label').textContent;
    go(centre);
    const warned = s.stats.radiation > 0 && label().includes('RADIATION');
    s.stats.radiation = 0; steps(60);
    const centreRate = +s.stats.radiation.toFixed(2);
    go(rig);
    s.stats.radiation = 0; steps(60);
    const rigRate = +s.stats.radiation.toFixed(2);
    tick(60, { irradiated: true });
    const bounded = s.stats.radiation === 40 && s.stats.stamina === 60 && s.stats.health === 100 && !s.stats.bleeding;
    go(centre, centre.radius + 2);
    const recovering = s.stats.radiation < 40 && label().includes('RECOVERING');
    go(centre); const reentered = label().includes('RADIATION');
    go(centre, centre.radius + 2);
    tick(11); steps(1);
    const recovered = s.stats.radiation === 0 && s.stats.stamina === 100 && label() === 'STAMINA';
    return { ok: safe && high && warned && Math.abs(centreRate - 2) < 0.05 && Math.abs(rigRate - 4) < 0.05 && bounded && recovering && reentered && recovered,
      safe, high, warned, centreRate, rigRate, bounded, recovering, reentered, recovered };
  `);

  await run('radiation: save dose, reset on respawn, accept legacy saves', `
    reset(); tick(5, { irradiated: true });
    const data = JSON.parse(JSON.stringify(s.serialize()));
    reset(); const clean = s.stats.radiation === 0;
    s.load(data); const kept = Math.abs(s.stats.radiation - 10) < 0.0001;
    delete data.radiation; s.load(data);
    return { ok: clean && kept && s.stats.radiation === 0 && s.stats.stamina === data.stamina };
  `);

  await run('integration: lethal frame respawns at spawn with full stats', `
    reset();
    g.input.locked = true;
    const spawn = g.spawnPoint;
    s.stats.health = 0.01; s.stats.hunger = 0; s.stats.thirst = 0;
    steps(1);
    const near = Math.hypot(g.player.pos.x - spawn.x, g.player.pos.z - spawn.z) < 1;
    return { ok: s.stats.health === 100 && near, health: s.stats.health, near,
      player: [+g.player.pos.x.toFixed(1), +g.player.pos.z.toFixed(1)], spawn: [spawn.x, spawn.z] };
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
