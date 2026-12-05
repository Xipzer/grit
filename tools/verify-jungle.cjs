// GRIT jungle biome verification (roadmap 1.7) — headless puppeteer.
//
// Checks:
//   - the jungle biome is deterministic and appears on the map
//   - jungle chunks are denser than grass (trees, undergrowth, ferns)
//   - jungle canopy dims the light and closes the fog in
//   - jungle species join the fauna roster
//   - boomerang/blowpipe exist with the intended weapon behaviour and the
//     blowpipe does not spook creatures
//
// Usage: node tools/verify-jungle.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = process.env.GRIT_URL || 'http://localhost:4177/?menu=0&fresh=1&seed=123&time=12';

const H = `
const g = window.__game;
const T = window.__terrain;
const DT = 1 / 60;
const findBiome = (target, step = 8, max = 900) => {
  for (let r = 0; r <= max; r += step) {
    for (let dx = -r; dx <= r; dx += step) for (let dz = -r; dz <= r; dz += step) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const x = 8 + dx, z = 8 + dz;
      if (g.world.heightAt(x, z) < 13) continue;
      if (T.biomeAt(x, z, g.seed) === target) return { x, z };
    }
    if (r === 0) continue;
  }
  return null;
};
const chunkVeg = (cx, cz) => {
  const objs = g.world.generateObjects(cx, cz);
  const trees = objs.filter((o) => o.type.startsWith('tree')).length;
  const under = objs.filter((o) => o.type === 'hemp' || o.type === 'bush').length;
  const grass = g.world.generateGrass(cx, cz).reduce((n, e) => n + e[1].length, 0);
  const decor = g.world.generateDecoration(cx, cz).reduce((n, e) => n + e[1].length, 0);
  const variants = [...new Set(objs.filter((o) => o.type.startsWith('tree')).map((o) => o.variant))];
  return { trees, under, grass, decor, variants };
};
/** First chunk whose sampled cells are mostly \`target\` biome. */
const findChunk = (target, share = 0.7) => {
  for (let r = 0; r <= 16; r++) {
    for (let cx = -r; cx <= r; cx++) for (let cz = -r; cz <= r; cz++) {
      if (Math.max(Math.abs(cx), Math.abs(cz)) !== r) continue;
      let hit = 0, total = 0;
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
        const x = cx * 64 + i * 8 + 4, z = cz * 64 + j * 8 + 4;
        total++;
        if (T.biomeAt(x, z, g.seed) === target) hit++;
      }
      if (hit / total >= share) return { cx, cz, share: hit / total };
    }
  }
  return null;
};
const clearInv = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); };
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
    for (let i = 0; i < 30; i++) g.update(DT);
    return { ok: true };
  `);

  await run('biome: deterministic and present', `
    let same = true, n = 0, total = 0;
    for (let x = -400; x <= 400; x += 16) for (let z = -400; z <= 400; z += 16) {
      const a = T.biomeAt(x, z, g.seed), b = T.biomeAt(x, z, g.seed);
      if (a !== b) same = false;
      total++; if (a === 'jungle') n++;
    }
    const spot = findBiome('jungle');
    return { ok: same && n > 0 && !!spot, same, jungleCells: n, sampled: total,
      share: +(n / total).toFixed(3), spot };
  `);

  await run('vegetation: jungle is denser than grass', `
    const jc = findChunk('jungle');
    const gc = findChunk('grass');
    if (!jc || !gc) return { ok: false, err: 'dominant biome chunk not found' };
    const j = chunkVeg(jc.cx, jc.cz);
    const g2 = chunkVeg(gc.cx, gc.cz);
    const willow = j.variants.some((v) => v && v.startsWith('willow'));
    return { ok: j.trees > g2.trees && j.grass > g2.grass && j.decor > g2.decor && willow,
      jungle: j, grass: g2, willow, jShare: +jc.share.toFixed(2), gShare: +gc.share.toFixed(2) };
  `);

  await run('land: jungle decoration stays on land', `
    // The ocean is explicit in the finite-island world (docs/WORLD.md):
    // no vegetation instance may sit below the water line (12 m).
    const jc = findChunk('jungle');
    if (!jc) return { ok: false, err: 'no jungle chunk' };
    const objs = g.world.generateObjects(jc.cx, jc.cz)
      .filter((o) => o.type.startsWith('tree') || o.type === 'hemp' || o.type === 'bush');
    const grass = g.world.generateGrass(jc.cx, jc.cz).flatMap((e) => e[1]);
    const decor = g.world.generateDecoration(jc.cx, jc.cz).flatMap((e) => e[1]);
    const all = [...objs, ...grass, ...decor];
    const minY = all.reduce((m, o) => Math.min(m, o.y), Infinity);
    return { ok: all.length > 0 && minY >= 12, count: all.length, minY: +minY.toFixed(2) };
  `);

  await run('lighting: canopy dims the sun and closes fog', `
    const jungle = findBiome('jungle');
    const grass = findBiome('grass');
    const old = g.player.pos.clone();
    g.player.pos.set(jungle.x, g.world.heightAt(jungle.x, jungle.z), jungle.z);
    g.updateDayNight();
    const jSun = g.sun.intensity, jNear = g.scene.fog.near, jFar = g.scene.fog.far;
    g.player.pos.set(grass.x, g.world.heightAt(grass.x, grass.z), grass.z);
    g.updateDayNight();
    const gSun = g.sun.intensity, gNear = g.scene.fog.near, gFar = g.scene.fog.far;
    g.player.pos.copy(old);
    g.updateDayNight();
    return { ok: jSun < gSun && jNear < gNear && jFar < gFar,
      jungleSun: +jSun.toFixed(3), grassSun: +gSun.toFixed(3),
      jungleFog: [jNear, jFar], grassFog: [gNear, gFar] };
  `);

  await run('fauna: jungle species are in the roster', `
    const list = window.__species.filter((s) => s.biome.includes('jungle')).map((s) => s.id);
    return { ok: list.length >= 5, species: list };
  `);

  await run('tools: boomerang + blowpipe stats', `
    clearInv();
    g.inventory.slots[0] = 'boomerang'; g.inventory.counts[0] = 1; g.inventory.selected = 0;
    g.inventory.setSelected(0);
    const boom = { kind: g.weapon.kind, reach: g.weapon.reach };
    g.inventory.slots[0] = 'blowpipe'; g.inventory.counts[0] = 1;
    g.inventory.setSelected(0);
    const pipe = { kind: g.weapon.kind, ammo: g.weapon.ammoId() };
    clearInv();
    const ids = ['dart', 'boomerang', 'blowpipe'];
    const missing = ids.filter((id) => g.inventory.add(id, 1) !== 0);
    return { ok: boom.kind === 'melee' && boom.reach >= 2.5 && pipe.kind === 'bow' && pipe.ammo === 'dart' && missing.length === 0,
      boom, pipe, missing };
  `);

  await run('blowpipe: silent shot, bow still spooks', `
    clearInv();
    const calls = [];
    const orig = g.creatures.noise.bind(g.creatures);
    g.creatures.noise = (...a) => { calls.push(a); orig(...a); };
    // Blowpipe: draw then release.
    g.inventory.add('blowpipe', 1); g.inventory.add('dart', 5);
    g.inventory.slots[0] = 'blowpipe'; g.inventory.counts[0] = 1; g.inventory.selected = 0;
    g.inventory.setSelected(0);
    g.weapon.set('blowpipe');
    g.weapon.update(DT, { triggerHeld: true, triggerEdge: true, aiming: false, moving: false });
    for (let i = 0; i < 20; i++) g.weapon.update(DT, { triggerHeld: true, triggerEdge: false, aiming: false, moving: false });
    g.weapon.update(DT, { triggerHeld: false, triggerEdge: false, aiming: false, moving: false });
    const pipeCalls = calls.length;
    calls.length = 0;
    // Bow: same sequence.
    g.inventory.slots[0] = 'bow'; g.inventory.counts[0] = 1; g.inventory.selected = 0;
    g.inventory.add('arrow', 5);
    g.inventory.setSelected(0);
    g.weapon.set('bow');
    g.weapon.update(DT, { triggerHeld: true, triggerEdge: true, aiming: false, moving: false });
    for (let i = 0; i < 60; i++) g.weapon.update(DT, { triggerHeld: true, triggerEdge: false, aiming: false, moving: false });
    g.weapon.update(DT, { triggerHeld: false, triggerEdge: false, aiming: false, moving: false });
    const bowCalls = calls.length;
    g.creatures.noise = orig;
    return { ok: pipeCalls === 0 && bowCalls >= 1, pipeCalls, bowCalls };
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
