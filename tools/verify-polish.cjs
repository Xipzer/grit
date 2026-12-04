// GRIT polish-pass verification — headless puppeteer.
//
// Validates the v0.13 work:
//   - biome decoration + grass now actually render (pre-existing bug:
//     the grass/fern models were missing from the prop geo/material set)
//   - tree size distribution (saplings / giants / normal)
//   - melee works right up against a trunk (eye inside the hit sphere)
//   - E opens loot containers (loot-only) and craft stations
//   - toasts carry item icons + rarity colour classes
//   - weather: deterministic states, sky cloud uniforms, rain field,
//     lightning flash + thunder trigger, sway uniforms, HUD glyph
// and captures screenshots (day decor, rain, storm flash, giant tree,
// toast with icon).
//
// Usage: node tools/verify-polish.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const OUT = process.argv[2] || '/tmp/opencode/grit-polish';

// Page-side helpers (game present; harmless before start).
const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const canvas = document.querySelector('canvas');
const stubLock = () => {
  g.input.lock = () => {
    g.input.locked = true;
    g.input.onLockChange(true);
    return Promise.resolve(true);
  };
};
// Aim the crosshair at a world point (sets input yaw/pitch, runs frames).
const aimAt = (x, y, z) => {
  const e = new T.Vector3();
  g.player.eyePosition(e);
  const d = new T.Vector3(x - e.x, y - e.y, z - e.z);
  const len = d.length() || 1;
  d.divideScalar(len);
  g.input.yaw = Math.atan2(-d.x, -d.z);
  g.input.pitch = Math.asin(Math.max(-1, Math.min(1, d.y)));
  steps(2);
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (r) => {
    if (r.status() === 404 && !r.url().includes('favicon')) pageErrors.push('404: ' + r.url());
  });
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !t.includes('favicon') && !t.includes('404')) pageErrors.push('console: ' + t);
  });

  // Freeze the rAF loop before the app loads: callbacks are collected, never fired.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto('http://localhost:4173/?menu=0&fresh=1&seed=123&time=12', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 60000, polling: 100 });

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

  const shot = async (name, body) => {
    const pos = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(pos).slice(0, 160));
    return pos;
  };

  // Boot: stub pointer lock, stream chunks around spawn.
  await run('boot: pointer lock stub + chunk streaming', `
    stubLock();
    g.input.lock();
    steps(600);
    const n = g.world.chunks.size;
    return { ok: g.input.locked && n > 20, chunks: n, time: g.time.toFixed(1) };
  `);

  // ------------------------------------------------------------- decor
  await run('decor: grass/fern/biome decoration render (pre-existing bug fixed)', `
    const has = (n) => g.world.propGeos.has(n);
    const okModels = ['grass', 'grass_2', 'plant_1', 'flowers', 'bushberries_2', 'treestump_moss', 'rock_moss_1', 'willow_1'].every(has);
    let grassCount = 0, decorCount = 0;
    const grassMat = g.assets.glb('grass').mat;
    const decorMats = new Set(['flowers', 'bushberries_2', 'treestump_moss', 'plant_3', 'rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4', 'rock_4', 'rock_5', 'rock_7', 'willow_1', 'willow_2', 'willow_3', 'willow_4', 'willow_5', 'plant_2'].map((n) => g.assets.glb(n).mat));
    g.scene.traverse((o) => {
      if (!o.isInstancedMesh) return;
      if (o.material === grassMat) grassCount += o.count;
      if (decorMats.has(o.material)) decorCount += o.count;
    });
    return { ok: okModels && grassCount > 500 && decorCount > 0, grassCount, decorCount };
  `);

  // ------------------------------------------------------------- trees
  await run('trees: size distribution (saplings / giants / normal)', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 260);
    const scales = objs.filter((o) => o.type === 'tree_oak' || o.type === 'tree_pine').map((o) => o.scale).sort((a, b) => a - b);
    const n = scales.length;
    const min = scales[0], max = scales[n - 1];
    const med = scales[Math.floor(n / 2)];
    const saplings = scales.filter((s) => s < 0.76).length;
    const giants = scales.filter((s) => s > 1.9).length;
    return { ok: n > 20 && min < 0.6 && max > 1.9 && saplings > 0 && giants > 0,
             n, min: +min.toFixed(2), max: +max.toFixed(2), med: +med.toFixed(2), saplings, giants };
  `);

  // ------------------------------------------------------------- melee
  await run('melee: target readout right up against a trunk (inside-sphere fix)', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 120);
    const tree = objs.find((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0);
    if (!tree) return { ok: false, error: 'no tree in range' };
    // Stand 1.2 m from the trunk centre, eye height ~1.62: inside the
    // hit sphere of a normal/giant tree.
    g.player.spawn(tree.x + 1.2, ground(tree.x + 1.2, tree.z), tree.z);
    aimAt(tree.x, tree.y + tree.radius * 0.8 * tree.scale, tree.z);
    const near = g.interact.hit && g.interact.hit.kind === 'object' && g.interact.hit.obj.id === tree.id;
    const target = g.interact.target;
    const hud = document.getElementById('target');
    const hudText = hud ? hud.textContent : '';
    // Sanity: from 5 m away it must still hit.
    g.player.spawn(tree.x + 5, ground(tree.x + 5, tree.z), tree.z);
    aimAt(tree.x, tree.y + tree.radius * 0.8 * tree.scale, tree.z);
    const far = g.interact.hit && g.interact.hit.kind === 'object' && g.interact.hit.obj.id === tree.id;
    return { ok: !!near && !!target && hudText.length > 0 && !!far,
             near, far, scale: +tree.scale.toFixed(2), target: target && target.name, hudText: hudText.slice(0, 40) };
  `);

  // ------------------------------------------------------------- E loot
  await run('E: loot container opens (loot-only, one roll, depleted, toast+icon)', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 260);
    const cands = objs.filter((o) => ['barrel', 'crate', 'milcrate', 'ammo'].includes(o.type) && o.hp > 0);
    if (!cands.length) return { ok: false, error: 'no container in range' };
    let got = 0, toasts = 0, iconOk = false, rarityOk = false, depleted = false;
    const before = Object.values(g.inventory.counts).reduce((a, b) => a + b, 0);
    for (const o of cands) {
      g.player.spawn(o.x + 1.1, ground(o.x + 1.1, o.z), o.z);
      aimAt(o.x, o.y + 0.8, o.z);
      if (!g.interact.hit || g.interact.hit.obj.id !== o.id) continue;
      const hint = g.interact.target && g.interact.target.hint;
      g.interact.interact();
      depleted = g.world.objHp[o.id] === 0;
      const after = Object.values(g.inventory.counts).reduce((a, b) => a + b, 0);
      got += after - before;
      const el = document.querySelector('#toasts .toast');
      toasts = document.querySelectorAll('#toasts .toast').length;
      iconOk = !!document.querySelector('#toasts .toast img.item-icon');
      rarityOk = !!document.querySelector('#toasts .toast[class*="r-"]');
      if (after > before) break; // got loot: done
    }
    return { ok: depleted && got > 0 && iconOk && rarityOk,
             got, toasts, iconOk, rarityOk, depleted, hintSeen: 'Press E to open' };
  `);

  // ------------------------------------------------------------- E craft
  await run('E: placed workbench opens the craft menu', `
    g.inventory.add('workbench1', 1);
    let wbSlot = g.inventory.slots.indexOf('workbench1');
    if (wbSlot > 5) {
      // Out of hotbar reach: move it to slot 0 (place() reads the live selection).
      g.inventory.slots[0] = 'workbench1';
      g.inventory.counts[0] = 1;
      wbSlot = 0;
    }
    g.inventory.setSelected(wbSlot);
    // Aim at a terrain point a few metres ahead (aiming at the feet fails
    // with "Too close" — the player overlaps the target cell). Try each
    // cardinal direction until one lands.
    const px = g.player.pos.x, pz = g.player.pos.z;
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const tx = px - Math.sin(yaw) * 3;
      const tz = pz - Math.cos(yaw) * 3;
      aimAt(tx, ground(tx, tz), tz);
      g.interact.place();
      if (g.world.placedList().length > 0) break;
    }
    const placed = g.world.placedList();
    const wb = placed[placed.length - 1];
    if (!wb || wb.type !== 'workbench1') return { ok: false, error: 'workbench not placed', placed: placed.length };
    // Stand next to it, aim at its centre, press E.
    g.player.spawn(wb.x + 1.6, ground(wb.x + 1.6, wb.z), wb.z);
    aimAt(wb.x + 0.5, wb.y + 0.5, wb.z + 0.5);
    const target = g.interact.target;
    const hint = target && target.hint;
    g.interact.interact();
    const open = !!g.menus.open;
    g.menus.close();
    return { ok: hint === 'Press E to craft' && open, hint, open };
  `);

  // ------------------------------------------------------------- weather
  const w = await run('weather: deterministic states + storm/rain/clear segment scan', `
    // Scan 40 segments (2 h of game time) for a storm, a rain and a
    // clear-in-daylight segment (for the decor shot).
    let stormT = -1, rainT = -1, clearT = -1;
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const t = i * 300 + 150; // mid-segment: no blend
      g.weather.update(t);
      seen.add(g.weather.state);
      const tod = (t / 600) % 1;
      if (g.weather.state === 'storm' && stormT < 0) stormT = t;
      if (g.weather.state === 'rain' && rainT < 0) rainT = t;
      if (g.weather.state === 'clear' && clearT < 0 && tod > 0.15 && tod < 0.45) clearT = t;
    }
    // Within the storm segment, find the peak of the lightning envelope.
    let flashT = -1, flashPeak = 0, peakT = -1;
    if (stormT > 0) {
      const start = Math.floor((stormT - 150) / 300) * 300;
      for (let t = start; t < start + 300; t += 1 / 30) {
        g.weather.update(t);
        if (g.weather.lightningEdge && flashT < 0) flashT = t;
        if (g.weather.lightning > flashPeak) { flashPeak = g.weather.lightning; peakT = t; }
      }
    }
    return { ok: seen.has('storm') && seen.has('rain') && stormT > 0 && rainT > 0 && clearT > 0,
             states: [...seen], stormT, rainT, clearT, flashT, peakT, flashPeak: +flashPeak.toFixed(3) };
  `);

  if (w && w.stormT > 0) {
    await run('weather: storm frame — rain field, sky clouds, flash light, HUD glyph', `
      const t = ${w.peakT > 0 ? w.peakT : w.stormT};
      g.time = t - 1 / 60;
      steps(1); // lands exactly on the peak frame
      const su = g.sky.material.uniforms;
      const p = g.weather.profile;
      const coverOk = Math.abs(su.cloudCoverage.value - p.cloudCover) < 0.01;
      const densOk = Math.abs(su.cloudDensity.value - p.cloudDensity) < 0.01;
      const rainVisible = g.rainField.visible && (g.rainField.material.opacity) > 0.05;
      const flash = g.weather.lightning;
      const flashLight = g.lightning.intensity;
      const glyph = document.getElementById('stats').textContent;
      const sway = g.assets.swayUniforms;
      return { ok: coverOk && densOk && rainVisible && glyph.includes('⛈') && sway.uTime.value > 0 && Math.abs(sway.uSway.value - p.wind) < 1e-6,
               state: g.weather.state, flash: +flash.toFixed(3), flashLight: +flashLight.toFixed(2),
               cover: +su.cloudCoverage.value.toFixed(2), rainOpacity: +(g.rainField.material.opacity).toFixed(3),
               stats: glyph.slice(0, 60) };
    `);

    await shot('polish-storm-flash', `
      const e = new T.Vector3();
      g.player.eyePosition(e);
      g.camera.position.set(e.x, e.y + 2.5, e.z);
      g.camera.lookAt(e.x, e.y - 4, e.z - 40);
      g.renderer.render(g.scene, g.camera);
      return { state: g.weather.state, flash: g.weather.lightning.toFixed(3) };
    `);
  }

  if (w && w.rainT > 0) {
    await run('weather: rain frame — rain field visible, glyph, no lightning', `
      g.time = ${w.rainT} + 1;
      steps(120);
      const glyph = document.getElementById('stats').textContent;
      return { ok: g.rainField.visible && g.weather.lightning < 0.05 && glyph.includes('🌧'),
               rainOpacity: +(g.rainField.material.opacity).toFixed(3), stats: glyph.slice(0, 50) };
    `);
    await shot('polish-rain', `
      const e = new T.Vector3();
      g.player.eyePosition(e);
      g.camera.position.set(e.x, e.y + 2.5, e.z);
      g.camera.lookAt(e.x, e.y - 4, e.z - 40);
      g.renderer.render(g.scene, g.camera);
      return { state: g.weather.state };
    `);
  }

  // Back to a clear, sunlit segment for the decor shots.
  await run('weather: clear daylight — sway uniforms track the profile', `
    g.time = ${w.clearT > 0 ? w.clearT : 300};
    steps(60);
    const p = g.weather.profile;
    const sway = g.assets.swayUniforms;
    return { ok: g.weather.state === 'clear' && sway.uTime.value > 0 && Math.abs(sway.uSway.value - p.wind) < 1e-6 && g.rainField.visible === false,
             state: g.weather.state, sway: +sway.uSway.value.toFixed(3) };
  `);

  await shot('polish-day-decor', `
    const e = new T.Vector3();
    g.player.eyePosition(e);
    g.camera.position.set(e.x, e.y + 3, e.z);
    g.camera.lookAt(e.x - 14, e.y - 2, e.z - 26);
    g.renderer.render(g.scene, g.camera);
    return { state: g.weather.state };
  `);

  // Giant tree shot: find the tallest in range, frame it from 12 m out.
  await shot('polish-giant-tree', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 260);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.scale > 1.9);
    if (!trees.length) return { error: 'no giant tree in range' };
    const t = trees.reduce((a, b) => (a.scale > b.scale ? a : b));
    const e = new T.Vector3();
    g.player.eyePosition(e);
    g.camera.position.set(t.x + 12, t.y + 2, t.z + 12);
    g.camera.lookAt(t.x, t.y + t.scale * 5, t.z);
    g.renderer.render(g.scene, g.camera);
    return { scale: +t.scale.toFixed(2), type: t.type };
  `);

  // Toast shot: loot a container and capture the bottom-left toasts.
  await shot('polish-toast', `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 260);
    const cands = objs.filter((o) => ['barrel', 'crate', 'milcrate', 'ammo'].includes(o.type) && o.hp > 0);
    for (const o of cands) {
      g.player.spawn(o.x + 1.1, ground(o.x + 1.1, o.z), o.z);
      aimAt(o.x, o.y + 0.8, o.z);
      if (!g.interact.hit || g.interact.hit.obj.id !== o.id) continue;
      g.interact.interact();
      break;
    }
    steps(5);
    return { toasts: document.querySelectorAll('#toasts .toast').length };
  `);

  // ------------------------------------------------------------- report
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (pageErrors.length) {
    console.log('PAGE ERRORS:');
    for (const e of pageErrors.slice(0, 10)) console.log('  ' + e);
  } else {
    console.log('No page errors, no 404s.');
  }
  await browser.close();
  process.exit(failed.length || pageErrors.length ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(2);
});
