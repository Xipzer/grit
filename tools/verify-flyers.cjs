// GRIT flyer / swimmer invariants and creature material audit.
//
// Regression battery for the v0.61 PvE fix (flyers spawned underground and
// stuck to the player; the bat GLB is alpha-0 and rendered invisible):
//   - every flyer (eagle, bat, DRAGON) spawns at a terrain-RELATIVE altitude,
//     including on high ground where the old absolute band was underground
//   - idle/wander flyers circle their HOME point, not the player
//   - the attack stoop lunges, then pulls AWAY: it never parks on the player,
//     and the pull-away stays inside the streaming radius of its home
//   - attackOnce species (bat, dragon) resume their flight clip after the
//     one-shot attack instead of staying paused on the held idle frame
//   - water species (fish, piranha, whale) keep their body centre above the
//     river/lake bed (the "no creature underground" invariant)
//   - ALL protos are opaque: no material is left transparent or MASK-alpha
//     (the alpha-0 GLBs are bat, slime and dragon; no creature is meant to be
//     translucent, so the opacity<0.5 fix must not be hiding a real one)
//
// Usage: node tools/verify-flyers.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const ground = (x, z) => g.world.heightAt(x, z);
const waterLevel = () => g.water.position.y - 0.35;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const playerAt = (x, y, z) => ({ pos: { x, y, z }, sprinting: false, inWater: false, motion: 1 });
// Daylight, no noises, open sky: what Creature.update needs from the world.
const ENV = { night: false, noises: [], los: () => true, fire: () => null, targetFire: false, solid: () => false };
const donor = () => { for (const l of g.creatures.live.values()) return l.c; return null; };
const make = (speciesId, x, z) => {
  const sp = window.__species.find((s) => s.id === speciesId);
  const proto = g.creatures.protos.get(speciesId);
  const d = donor();
  if (!sp || !proto || !d) return null;
  const c = new d.constructor('qa_' + speciesId + '_' + Math.floor(Math.random() * 1e9), sp, proto, x, z, 123, () => {});
  g.creatures.scene.add(c.group);
  return c;
};
const bodyY = (c) => c.group.position.y + c.proto.centerOff;
const run = (c, player, n) => { for (let i = 0; i < n; i++) c.update(DT, player, ENV); };
const findGround = (minH) => {
  for (let r = 0; r <= 3000; r += 16) {
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
      if (ground(x, z) > minH) return { x, z };
    }
  }
  return null;
};
const findWater = (depth) => {
  const wl = waterLevel();
  for (let r = 0; r <= 600; r += 8) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
      if (ground(x, z) < wl - depth) return { x, z };
    }
  }
  return null;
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
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 280));
    return detail;
  };

  // ---------------------------------------------------------------- setup
  await run('setup: lock, settle the world, wait for all protos', `
    g.input.locked = true;
    for (let i = 0; i < 400; i++) { g.update(DT); let n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    return (async () => {
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) { n = g.creatures.protoCount(); if (n >= want) break; await new Promise((r) => setTimeout(r, 500)); }
      // Fauna must exist as a constructor donor.
      let live = 0;
      for (let i = 0; i < 600 && live === 0; i++) { g.update(DT); live = g.creatures.live.size; }
      return { ok: n === want && live > 0 && g.creatures.protoCount() === want, protos: n, want, live };
    })();
  `);

  // ------------------------------------------------- flyer spawn altitude
  await run('flyers: eagle, bat and DRAGON spawn terrain-relative on high ground', `
    const spot = findGround(38);
    if (!spot) return { ok: false, detail: 'no high ground found' };
    const g0 = ground(spot.x, spot.z);
    const out = {};
    let ok = true;
    for (const id of ['eagle', 'bat', 'dragon']) {
      const c = make(id, spot.x, spot.z);
      if (!c) { out[id] = 'no proto/donor'; ok = false; continue; }
      const [lo, hi] = c.species.altitude;
      const above = bodyY(c) - g0;
      const inBand = above >= lo - 0.01 && above <= hi + 0.01;
      out[id] = { above: +above.toFixed(2), band: [lo, hi], inBand };
      if (!inBand) ok = false;
    }
    return { ok, ground: +g0.toFixed(2), out };
  `);

  // --------------------------------------------------------- home orbit
  await run('flyers: idle/wander orbit HOME, not the player', `
    const home = { x: 5000, z: 5000 };
    const player = playerAt(home.x + 500, ground(home.x + 500, home.z) + 1, home.z);
    const out = {};
    let ok = true;
    for (const id of ['eagle', 'bat', 'dragon']) {
      const c = make(id, home.x, home.z);
      if (!c) { out[id] = 'no proto'; ok = false; continue; }
      c.setState('wander');
      run(c, player, 300);
      const dHome = Math.hypot(c.group.position.x - home.x, c.group.position.z - home.z);
      const dPlayer = Math.hypot(c.group.position.x - player.pos.x, c.group.position.z - player.pos.z);
      out[id] = { dHome: +dHome.toFixed(1), dPlayer: +dPlayer.toFixed(1) };
      if (!(dHome < c.orbitR + 2 && dPlayer > 400)) ok = false;
    }
    return { ok, out };
  `);

  // ------------------------------------------------------ stoop pull-away
  await run('flyers: attack stoops then pulls away (never parks on the player)', `
    const spot = findGround(25);
    if (!spot) return { ok: false, detail: 'no ground' };
    const player = playerAt(spot.x, ground(spot.x, spot.z) + 1.7, spot.z);
    const c = make('eagle', spot.x + 1, spot.z);
    if (!c) return { ok: false, detail: 'no eagle proto' };
    c.setState('attack');
    let minD = 1e9, maxD = 0, maxHome = 0, attackFrames = 0;
    for (let i = 0; i < 600; i++) {
      c.update(DT, player, ENV);
      const d = Math.hypot(c.group.position.x - player.pos.x, c.group.position.z - player.pos.z);
      minD = Math.min(minD, d); maxD = Math.max(maxD, d);
      maxHome = Math.max(maxHome, Math.hypot(c.group.position.x - c.homeX, c.group.position.z - c.homeZ));
      if (c.state === 'attack') attackFrames++;
    }
    // With the player far away it must settle out of the stoop cycle (it
    // may still be searching or heading home, but no longer hunting).
    const far = playerAt(spot.x + 400, ground(spot.x + 400, spot.z) + 1.7, spot.z);
    for (let i = 0; i < 1200; i++) {
      run(c, far, 1);
      maxHome = Math.max(maxHome, Math.hypot(c.group.position.x - c.homeX, c.group.position.z - c.homeZ));
    }
    const settled = !['attack', 'pursue', 'stalk'].includes(c.state);
    // It may re-engage after the pull-away (home is next to the player), but it
    // must never sit on top of the player and must stay inside streaming range.
    return { ok: minD > 0.5 && maxD > 5 && maxHome < 150 && attackFrames > 0 && settled,
      minD: +minD.toFixed(2), maxD: +maxD.toFixed(2), maxHome: +maxHome.toFixed(2), attackFrames, state: c.state, settled };
  `);

  // ------------------------------------------- attackOnce mixer pause bug
  await run('attackOnce: bat/dragon resume the flight clip after the attack', `
    const spot = findGround(25);
    if (!spot) return { ok: false, detail: 'no ground' };
    const player = playerAt(spot.x, ground(spot.x, spot.z) + 1.7, spot.z);
    const out = {};
    let ok = true;
    for (const id of ['bat', 'dragon']) {
      const c = make(id, spot.x + 2, spot.z);
      if (!c) { out[id] = 'no proto'; ok = false; continue; }
      c.setState('attack');
      const a = c.actions[c.current];
      if (!a) { out[id] = { current: c.current, actions: Object.keys(c.actions) }; ok = false; continue; }
      a.time = Math.max(0, a.getClip().duration - 0.001);
      c.mixer.update(0.002); // fire the finished listener -> held idle frame
      const held = { current: c.current, paused: c.actions[c.current].paused, loop: c.actions[c.current].loop, state: c.state };
      c.setState('pursue');
      const after = { current: c.current, paused: c.actions[c.current].paused, loop: c.actions[c.current].loop };
      out[id] = { held, after };
      if (!(held.state === 'attack' && held.loop === T.LoopOnce &&
            after.paused === false && after.loop === T.LoopRepeat)) ok = false;
    }
    return { ok, out };
  `);

  // -------------------------------------------------- water species depth
  await run('water: fish, piranha and whale keep their body above the bed', `
    const w = findWater(1.5);
    if (!w) return { ok: false, detail: 'no water found' };
    const bed = ground(w.x, w.z);
    const out = {};
    let ok = true;
    for (const id of ['fish', 'piranha', 'whale']) {
      const c = make(id, w.x, w.z);
      if (!c) { out[id] = 'no proto'; ok = false; continue; }
      const below = bed - bodyY(c);
      out[id] = { bodyY: +bodyY(c).toFixed(2), belowBed: +below.toFixed(2) };
      // Swimmers sit above the bed: allow a small burying margin only.
      if (below > 0.25) ok = false;
    }
    return { ok, bed: +bed.toFixed(2), waterLevel: +waterLevel().toFixed(2), out };
  `);

  // ---------------------------------------------- clip name resolution
  await run('protos: every declared species clip resolves to an action', `
    const missing = [];
    for (const sp of window.__species) {
      const p = g.creatures.protos.get(sp.id);
      if (!p) continue;
      for (const [state, name] of Object.entries(sp.clips)) {
        if (!name) continue;
        if (!p.clips[name]) missing.push({ species: sp.id, state, name, have: Object.keys(p.clips).slice(0, 4) });
      }
    }
    return { ok: missing.length === 0, missing: missing.slice(0, 8) };
  `);

  // ------------------------------------------------- material audit
  await run('protos: all creature materials are opaque (no hidden alpha)', `
    const bad = [];
    let species = 0, mats = 0;
    for (const [id, p] of g.creatures.protos) {
      species++;
      p.group.traverse((o) => {
        if (!o.isMesh) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) {
          mats++;
          if (m.transparent || m.opacity < 0.9 || m.alphaTest > 0) {
            bad.push({ species: id, name: m.name, opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest });
          }
        }
      });
    }
    return { ok: species === window.__species.length && bad.length === 0, species, mats, bad: bad.slice(0, 10) };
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
