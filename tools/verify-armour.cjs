// GRIT armour verification (hide vest) — headless puppeteer.
//
// verify-survival checks one vest threshold (12 -> 9) and the save round
// trip. This battery pins the whole protection contract end to end:
//   - the vest mitigates a quarter of every hit, rounded down: 12 -> 9,
//     9 -> 7, 4 -> 3, 3 -> 3 (min 1), 1 -> 1; never negative
//   - a real creature attack that lands on the player is mitigated the same
//     way with the vest worn, and unmitigated without it
//   - mitigation never stacks: wearing it twice (E toggles) is one layer
//   - a vest not in the bag cannot be worn; a worn vest survives save/load
//
// Damage is measured as the health delta around one hit, so a change in the
// stats drain or regen would also show up here.
//
// Usage: node tools/verify-armour.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const s = g.survival;
const inv = g.inventory;
const clearInv = () => { inv.slots.fill(null); inv.counts.fill(0); };
// One hit with a known armour state; returns the health actually lost.
const hit = (n, armour) => { s.stats.health = 100; s.damage(n, armour); return 100 - s.stats.health; };
const clean = () => {
  clearInv();
  inv.add('hide_vest', 1);
  inv.setSelected(0); // the vest only toggles when it is the selected item
  while (inv.equippedArmour) inv.toggleArmour();
  s.stats.health = 100;
  s.stats.bleeding = 0;
  s.stats.hunger = 100;
  s.stats.thirst = 100;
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
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('setup: lock, settle, clean bag, every species proto loaded', `
    return (async () => {
      g.input.locked = true;
      steps(60);
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      clean();
      return { ok: n === want, protos: n, want };
    })();
  `);

  await run('mitigation: hide 1/4, bone 1/3, metal 1/2 of every hit, rounded down', `
    clean();
    const table = [[12, 9], [9, 7], [4, 3], [3, 3], [1, 1]];
    const wrapped = (armour, n) => hit(n, armour);
    const hide = table.map(([n]) => wrapped('hide_vest', n));
    const expect = table.map(([, e]) => e);
    const bone = [12, 9, 4, 3, 1].map((n) => wrapped('bone_armour', n));
    const boneExpect = [12, 9, 4, 3, 1].map((n) => n - Math.floor(n / 3));
    const metal = [12, 9, 4, 3, 1].map((n) => wrapped('metal_armour', n));
    const metalExpect = [12, 9, 4, 3, 1].map((n) => n - Math.floor(n / 2));
    s.stats.health = 100; s.damage(0, 'metal_armour');
    const zero = 100 - s.stats.health;
    return {
      ok: hide.every((v, i) => v === expect[i]) && bone.every((v, i) => v === boneExpect[i])
        && metal.every((v, i) => v === metalExpect[i]) && zero === 0,
      hide, expect, bone, boneExpect, metal, metalExpect, zero,
    };
  `);

  await run('real creature attack: mitigated with the vest, not without', `
    clean();
    // A spawned wolf at the player's feet attacks through the real update loop.
    let waited = 0;
    while (!g.creatures.spawnAt('wolf', 0, 0) && waited < 2400) { steps(1); waited++; }
    const wolf = [...g.creatures.live.values()].map((l) => l.c).find((c) => c.species.id === 'wolf');
    if (!wolf) return { ok: false, error: 'no wolf' };
    wolf.qaKeep = true;
    wolf.hp = 1e6;
    const trial = (worn) => {
      clean();
      if (worn) inv.toggleArmour();
      g.player.pos.set(0, g.world.heightAt(0, 0), 0);
      wolf.group.position.set(0.6, g.world.heightAt(0, 0), 0);
      wolf.setState('attack');
      wolf.attackT = wolf.species.attackInterval * 0.5;
      wolf.hitDealt = false;
      s.stats.health = 100;
      for (let i = 0; i < 10 && s.stats.health === 100; i++) g.update(DT);
      return 100 - s.stats.health;
    };
    const bare = trial(false), clad = trial(true);
    // The health delta spans a few frames of stat regen, so compare within
    // a tenth of a point: the vest must shave a quarter, rounded down.
    const expect = bare - Math.floor(bare / 4);
    return { ok: bare > 11 && clad < 10 && Math.abs(clad - expect) < 0.1,
      bare: +bare.toFixed(3), clad: +clad.toFixed(3), expect: +expect.toFixed(3), species: wolf.species.id };
  `);

  await run('no stacking: toggling the vest twice is one layer, sets swap', `
    clean();
    inv.toggleArmour();
    const once = hit(12, inv.equippedArmour);
    inv.toggleArmour(); // off
    inv.toggleArmour(); // on again
    const twice = hit(12, inv.equippedArmour);
    inv.add('metal_armour', 1);
    inv.setSelected(inv.slots.indexOf('metal_armour'));
    inv.toggleArmour();
    const swapped = inv.equippedArmour === 'metal_armour' && hit(12, inv.equippedArmour) === 6;
    return { ok: once === twice && once === 9 && swapped, once, twice, swapped, worn: inv.equippedArmour };
  `);

  await run('ownership: no vest in the bag means no protection, worn vest survives save/load', `
    clean();
    inv.toggleArmour();
    const worn = inv.equippedArmour === 'hide_vest';
    const saved = inv.serialize(); // serialized while worn
    inv.remove('hide_vest', 1);
    inv.toggleArmour();
    const lost = inv.equippedArmour === null;
    const ghostHit = hit(12, inv.equippedArmour);
    inv.load(saved);
    const restored = inv.equippedArmour === 'hide_vest';
    return { ok: worn && lost && ghostHit === 12 && restored, worn, lost, ghostHit, restored };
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
