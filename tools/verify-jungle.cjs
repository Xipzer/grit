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
// Requires: npm run build && npm run preview (see GRIT_URL). SEED=<n> picks the world.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')(`?menu=0&fresh=1&seed=${process.env.SEED || 123}&time=12`);

const H = `
const g = window.__game;
const T = window.__terrain;
const DT = 1 / 60;
/** A land point inside the jungle zone (walk out along its bearing). */
const findBiome = (target) => {
  if (target === 'jungle') {
    const t = T.jungleZoneAngle(g.seed);
    for (let f = 0.45; f <= 1.05; f += 0.01) for (const da of [0, 0.15, -0.15, 0.3, -0.3]) {
      const x = Math.cos(t + da) * T.mainRadius * f, z = Math.sin(t + da) * T.mainRadius * f;
      if (T.biomeAt(x, z, g.seed) === 'jungle') return { x, z };
    }
    return null;
  }
  for (let r = 0; r <= 900; r += 8) {
    for (let dx = -r; dx <= r; dx += 8) for (let dz = -r; dz <= r; dz += 8) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const x = 8 + dx, z = 8 + dz;
      if (g.world.heightAt(x, z) < 13) continue;
      if (T.biomeAt(x, z, g.seed) === target) return { x, z };
    }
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
const chunkShare = (cx, cz, target) => {
  let hit = 0, total = 0;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    total++;
    if (T.biomeAt(cx * 64 + i * 8 + 4, cz * 64 + j * 8 + 4, g.seed) === target) hit++;
  }
  return hit / total;
};
/** First chunk whose sampled cells are mostly \`target\` biome. Jungle
 *  chunks are searched along the zone bearing; others spiral from spawn. */
const findChunk = (target, share = 0.7) => {
  if (target === 'jungle') {
    const t = T.jungleZoneAngle(g.seed);
    for (let f = 0.45; f <= 1.05; f += 0.02) for (const da of [0, 0.2, -0.2, 0.4, -0.4]) {
      const cx = Math.floor(Math.cos(t + da) * T.mainRadius * f / 64);
      const cz = Math.floor(Math.sin(t + da) * T.mainRadius * f / 64);
      const s = chunkShare(cx, cz, target);
      if (s >= share) return { cx, cz, share: s };
    }
    return null;
  }
  for (let r = 0; r <= 16; r++) {
    for (let cx = -r; cx <= r; cx++) for (let cz = -r; cz <= r; cz++) {
      if (Math.max(Math.abs(cx), Math.abs(cz)) !== r) continue;
      const s = chunkShare(cx, cz, target);
      if (s >= share) return { cx, cz, share: s };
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

  await run('zone: deterministic bearing, clear of the fragment bays', `
    const t = T.jungleZoneAngle(g.seed);
    const same = t === T.jungleZoneAngle(g.seed);
    const def = window.__worldgen ? window.__worldgen.worldFor(g.seed) : null;
    const bays = (def ? def.islands : []).filter((i) => i.kind === 'satellite')
      .map((i) => Math.atan2(i.bz || 0, i.bx || 0));
    let gap = Math.PI;
    for (const b of bays) gap = Math.min(gap, Math.abs(Math.atan2(Math.sin(t - b), Math.cos(t - b))));
    return { ok: same && bays.length >= 2 && gap >= Math.PI / bays.length - Math.PI / 36, // pigeonhole bound minus one 5° search step
      angleDeg: Math.round(t * 180 / Math.PI), bays: bays.length, gapDeg: Math.round(gap * 180 / Math.PI) };
  `);

  await run('zone: jungle is one contiguous sector of the main island', `
    // Polar sample of the main island: jungle only where the zone weight
    // is set, and the zone core is mostly jungle (a zone, not patches).
    const R = T.mainRadius;
    let stray = 0, core = 0, coreJ = 0, jungle = 0, land = 0;
    for (let f = 0.05; f <= 1.15; f += 0.025) for (let k = 0; k < 144; k++) {
      const a = (k / 144) * Math.PI * 2;
      const x = Math.cos(a) * R * f, z = Math.sin(a) * R * f;
      const h = g.world.heightAt(x, z);
      if (h <= 12) continue;
      land++;
      const w = T.jungleZoneAt(x, z, g.seed);
      const b = T.biomeAt(x, z, g.seed);
      if (b === 'jungle') { jungle++; if (w < 0.2) stray++; }
      if (w > 0.9 && h < 34) { core++; if (b === 'jungle') coreJ++; }
    }
    const coreShare = core ? coreJ / core : 0;
    return { ok: stray === 0 && jungle > 0 && coreShare > 0.6,
      stray, jungle, land, share: +(jungle / land).toFixed(3), coreShare: +coreShare.toFixed(2) };
  `);

  await run('zone: no jungle on the fragments or the ocean', `
    const def = window.__worldgen.worldFor(g.seed);
    let onFrag = 0, wet = 0, n = 0;
    for (const isl of def.islands) {
      if (isl.kind !== 'satellite') continue;
      const fr = isl.fr || isl.radius;
      for (let f = 0; f <= 1; f += 0.1) for (let k = 0; k < 36; k++) {
        const a = (k / 36) * Math.PI * 2;
        const x = isl.x + (isl.bx || 0) + Math.cos(a) * fr * f;
        const z = isl.z + (isl.bz || 0) + Math.sin(a) * fr * f;
        n++;
        const b = T.biomeAt(x, z, g.seed);
        if (b === 'jungle') { if (g.world.heightAt(x, z) <= 12) wet++; else onFrag++; }
      }
    }
    return { ok: n > 0 && onFrag === 0 && wet === 0, sampled: n, onFrag, wet };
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
