// GRIT finite island world verification — headless puppeteer.
//
// Checks (Part A):
//   - deterministic generation (same seed -> identical WorldDef)
//   - one main island ~3.8 km across plus 2-4 satellite islands
//   - main island coastline is natural (varies by direction, not a circle)
//   - world extent: every island fits inside ±extent
//   - spawn is on land (and above water)
//   - every monument sits on land, above water, one per satellite
//   - beyond the extent is open ocean in every direction
//
// Usage: node tools/worldgen-test.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = process.env.GRIT_URL || 'http://localhost:4173/?menu=0&fresh=1&seed=123&time=12';

const H = `
const g = window.__game;
const W = window.__worldgen;
const def = W.worldFor(g.seed);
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
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  await run('determinism: same seed -> identical world', `
    const a = W.generateWorld(g.seed);
    const b = W.generateWorld(g.seed);
    return { ok: JSON.stringify(a) === JSON.stringify(b), islands: a.islands.length, monuments: a.monuments.length };
  `);

  await run('shape: main island + 2-4 satellites', `
    const main = def.islands.filter((i) => i.kind === 'main');
    const sat = def.islands.filter((i) => i.kind === 'satellite');
    return {
      ok: main.length === 1 && sat.length >= 2 && sat.length <= 4 && Math.abs(main[0].radius - W.mainRadius) < 1,
      main: main.length, satellites: sat.length, radius: main[0] && main[0].radius,
    };
  `);

  await run('main island: large enough (~4.6 km parent)', `
    // Walk east from the centre until the land mask drops below 0.5.
    let edge = 0;
    for (let d = 500; d <= 3200; d += 10) {
      if (W.landMaskAt(d, 0, def) < 0.5) { edge = d; break; }
    }
    const span = edge * 2;
    return { ok: edge > 1500 && edge < 3000, edge, spanKm: +(span / 1000).toFixed(2) };
  `);

  await run('coastline: natural, not circular', `
    // The coastline radius must vary by direction (fBm perturbation).
    const radii = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      let r = 0;
      for (let d = 1200; d <= 3200; d += 10) {
        if (W.landMaskAt(Math.cos(a) * d, Math.sin(a) * d, def) < 0.5) { r = d; break; }
      }
      radii.push(r);
    }
    const min = Math.min(...radii), max = Math.max(...radii);
    return { ok: max - min > 80, min, max, variation: max - min };
  `);

  await run('inland water: rivers and large lakes on land', `
    let wetLand = 0, land = 0, riverMax = 0, lakeMax = 0;
    for (let x = -2000; x <= 2000; x += 40) {
      for (let z = -2000; z <= 2000; z += 40) {
        if (W.landMaskAt(x, z, def) < 0.9) continue;
        land++;
        const r = W.riverStrength(x, z, g.seed);
        const l = W.lakeMask(x, z, g.seed);
        if (Math.max(r, l) > 0.5) wetLand++;
        if (r > riverMax) riverMax = r;
        if (l > lakeMax) lakeMax = l;
      }
    }
    const frac = land ? wetLand / land : 0;
    return { ok: riverMax > 0.9 && lakeMax > 0.9 && frac > 0.03, landSamples: land, wetFraction: +frac.toFixed(3), riverMax: +riverMax.toFixed(2), lakeMax: +lakeMax.toFixed(2) };
  `);

  await run('inland water: actually below the waterline on land', `
    let land = 0, wet = 0, maxWetRun = 0, run = 0;
    for (let x = -2200; x <= 2200; x += 30) {
      for (let z = -2200; z <= 2200; z += 30) {
        if (W.landMaskAt(x, z, def) < 0.9) { run = 0; continue; }
        land++;
        const h = g.world.heightAt(x, z);
        if (h < 12) { wet++; run++; if (run > maxWetRun) maxWetRun = run; }
        else run = 0;
      }
    }
    const frac = land ? wet / land : 0;
    return { ok: frac > 0.03 && frac < 0.3 && maxWetRun >= 8, landSamples: land, wetFraction: +frac.toFixed(3), longestRun: maxWetRun };
  `);

  await run('biomes: diverse across the island', `
    const counts = { grass: 0, forest: 0, desert: 0, snow: 0, rock: 0 };
    let total = 0;
    for (let x = -2200; x <= 2200; x += 60) {
      for (let z = -2200; z <= 2200; z += 60) {
        if (W.landMaskAt(x, z, def) < 0.6) continue;
        if (g.world.heightAt(x, z) < 12) continue;
        counts[W.biomeAt(x, z, g.seed)]++;
        total++;
      }
    }
    const kinds = Object.values(counts).filter((n) => n > 0).length;
    return { ok: kinds >= 4 && counts.grass > 0 && counts.forest > 0, kinds, total, counts };
  `);

  await run('biomes: themed islands + blended bay', `
    const map = { desert: 'desert', snow: 'snow', forest: 'forest' };
    const themed = def.islands.filter((i) => i.theme && i.theme !== 'temperate');
    const bad = [];
    for (const i of themed) {
      const x = i.x + (i.bx || 0), z = i.z + (i.bz || 0);
      const b = W.biomeAt(x, z, g.seed);
      if (b !== map[i.theme]) bad.push({ theme: i.theme, got: b });
    }
    const s = themed.find((i) => i.theme === 'desert') || themed[0];
    let bayTheme = 0, baySamples = 0;
    if (s) {
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        const x = (s.bx || 0) + Math.cos(a) * (s.br || 0) * 1.2;
        const z = (s.bz || 0) + Math.sin(a) * (s.br || 0) * 1.2;
        if (W.landMaskAt(x, z, def) < 0.5) continue;
        baySamples++;
        if (W.biomeAt(x, z, g.seed) === map[s.theme]) bayTheme++;
      }
    }
    return { ok: themed.length >= 2 && bad.length === 0 && bayTheme > 0, themed: themed.map((i) => i.theme), bad, bayTheme, baySamples };
  `);

  await run('coast: wide beaches, not cliffs', `
    let beach = 0;
    for (let d = 1500; d <= 3000; d += 5) {
      const h = g.world.heightAt(d, 0);
      if (h >= 12 && h <= 14.5) beach += 5;
    }
    return { ok: beach > 40, beachWidth: beach };
  `);

  await run('connectivity: sandbars reach every fragment', `
    let bad = 0, samples = 0;
    for (const b of def.bridges) {
      for (let t = 0; t <= 1; t += 0.1) {
        const x = b.ax + (b.bx - b.ax) * t;
        const z = b.az + (b.bz - b.az) * t;
        samples++;
        if (g.world.heightAt(x, z) < 12) bad++;
      }
    }
    return { ok: def.bridges.length === def.islands.length - 1 && bad === 0, bridges: def.bridges.length, samples, bad };
  `);

  await run('extent: every island fits inside ±extent', `
    const bad = def.islands.filter((i) =>
      Math.abs(i.x) + Math.abs(i.bx || 0) + i.radius > def.extent ||
      Math.abs(i.z) + Math.abs(i.bz || 0) + i.radius > def.extent);
    return { ok: bad.length === 0, extent: def.extent, bad: bad.length };
  `);

  await run('fragments: variable, some almost main-island size', `
    const sat = def.islands.filter((i) => i.kind === 'satellite');
    const radii = sat.map((i) => i.radius);
    const min = Math.min(...radii), max = Math.max(...radii);
    const main = def.islands.find((i) => i.kind === 'main').radius;
    return {
      ok: radii.length >= 2 && max - min > 150 && max > main * 0.5,
      radii: radii.map((r) => Math.round(r)), mainRadius: main, min: Math.round(min), max: Math.round(max),
    };
  `);

  await run('spawn: on land, above water, walkable slope', `
    const sp = def.spawn;
    const h = g.world.heightAt(sp.x, sp.z);
    const slope = g.world.slopeAt(sp.x, sp.z);
    return {
      ok: W.landMaskAt(sp.x, sp.z, def) >= 0.5 && h > 12 && slope < 0.8,
      x: Math.round(sp.x), z: Math.round(sp.z), h: +h.toFixed(1), slope: +slope.toFixed(2),
      mask: +W.landMaskAt(sp.x, sp.z, def).toFixed(2),
    };
  `);

  await run('monuments: on land, above water', `
    const bad = [];
    for (const m of def.monuments) {
      const mask = W.landMaskAt(m.x, m.z, def);
      const h = g.world.heightAt(m.x, m.z);
      if (mask < 0.9 || h < 12.5) bad.push({ kind: m.kind, mask: +mask.toFixed(2), h: +h.toFixed(1) });
    }
    return { ok: bad.length === 0, count: def.monuments.length, bad };
  `);

  await run('monuments: one per satellite island', `
    const sat = def.islands.map((i, idx) => ({ i, idx })).filter((o) => o.i.kind === 'satellite');
    const missing = sat.filter((o) => !def.monuments.some((m) => m.island === o.idx));
    return { ok: missing.length === 0, satellites: sat.length, missing: missing.length };
  `);

  await run('ocean: open sea beyond the extent', `
    const e = def.extent + 250;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
    const masks = dirs.map(([dx, dz]) => W.landMaskAt(dx * e, dz * e, def));
    return { ok: masks.every((m) => m === 0), masks };
  `);

  await run('ocean: floor is well below water', `
    const h = g.world.heightAt(def.extent + 250, 0);
    return { ok: h < 10, h: +h.toFixed(1) };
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
