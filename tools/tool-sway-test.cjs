// GRIT tool-side sway/bob verification — headless puppeteer.
//
// Confirms that non-gun held tools (melee/bow) sway with head turns and bob
// with walking, like guns do (item 4). The character group is a child of the
// camera, so the tool's position in CHARACTER-LOCAL space isolates the
// viewmodel offsets (the sway spring + stride bob applied to the rig/arms)
// from the camera's own motion. For a held melee tool we:
//   - sway: turn the head sharply, then measure the max tool displacement in
//     character-local space over a settle window. Must exceed a threshold.
//   - bob: walk forward for a stride cycle and measure the vertical (Y)
//     oscillation of the tool in character-local space. Must exceed a
//     threshold.
// A gun (rifle) is measured the same way as a consistency check.
//
// Usage: node tools/tool-sway-test.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-tool-sway';

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const walkable = (x, z) => ground(x, z) > 12.5 && g.world.slopeAt(x, z) < 0.5;
const teleport = (x, z, off = 0) => { g.player.pos.set(x, ground(x, z) + off, z); g.player.vel.set(0, 0, 0); };
// Tool position in CHARACTER-LOCAL space: isolates the viewmodel sway/bob
// offsets from the camera's own motion, since the character group is a child
// of the camera. The new viewmodel rig sways the held root by position only
// (~2 mm); the visible motion is the tool rotating about the grip, so measure
// a rigid point 0.3 m out the tool frame (a blade proxy) instead of the root.
const toolLocal = () => {
  const h = g.character.held;
  if (!h) return null;
  const tw = new T.Vector3();
  h.getWorldPosition(tw);
  const q = new T.Quaternion();
  h.getWorldQuaternion(q);
  tw.add(new T.Vector3(0.3, 0, 0).applyQuaternion(q));
  const inv = new T.Matrix4().copy(g.character.group.matrixWorld).invert();
  const cl = tw.applyMatrix4(inv);
  return { x: cl.x, y: cl.y, z: cl.z };
};
const arm = (id) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(2);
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

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 220));
    return detail;
  };

  // setup: lock + build chunks + settle to a flat spot
  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    // find a flat spot to stand and walk
    let spot = null;
    for (let r = 0; r < 60 && !spot; r += 2) {
      for (let a = 0; a < 16 && !spot; a++) {
        const x = g.player.pos.x + Math.cos(a / 16 * Math.PI * 2) * r;
        const z = g.player.pos.z + Math.sin(a / 16 * Math.PI * 2) * r;
        if (walkable(x, z)) { spot = { x, z }; break; }
      }
    }
    if (!spot) spot = { x: g.player.pos.x, z: g.player.pos.z };
    teleport(spot.x, spot.z);
    steps(30);
    return { ok: n >= 49, chunks: n, spot };
  `);

  const results = [];

  // ---- sway test per weapon ---------------------------------------------
  for (const id of ['fireaxe', 'rifle']) {
    const detail = await run('sway-' + id, `
      arm(${JSON.stringify(id)});
      if (!g.character.held) return { ok: false, detail: 'no held mesh' };
      g.input.keys.clear();
      steps(40); // settle: sway spring at rest
      const base = toolLocal();
      if (!base) return { ok: false, detail: 'toolLocal null' };
      // Sharp head turn: 0.5 rad over 6 frames (high dYaw pushes the spring).
      const y0 = g.input.yaw;
      for (let i = 0; i < 6; i++) { g.input.yaw = y0 + (0.5 * (i + 1)) / 6; steps(1); }
      // Measure max displacement over a 40-frame settle window.
      let maxD = 0;
      for (let i = 0; i < 40; i++) {
        const p = toolLocal();
        if (p) maxD = Math.max(maxD, Math.hypot(p.x - base.x, p.y - base.y, p.z - base.z));
        steps(1);
      }
      // restore yaw so the next test starts clean
      g.input.yaw = y0;
      steps(20);
      return { ok: true, swayDisp: +maxD.toFixed(4) };
    `);
    results.push({ id, kind: 'sway', ...detail });
  }

  // ---- bob test (melee tool) --------------------------------------------
  const bob = await run('bob-fireaxe', `
    arm('fireaxe');
    if (!g.character.held) return { ok: false, detail: 'no held mesh' };
    // face a clear direction and walk forward for a stride cycle
    g.input.yaw = 0; g.input.pitch = -0.05;
    steps(10);
    g.input.keys.add('KeyW');
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 120; i++) {
      const p = toolLocal();
      if (p) { minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
      steps(1);
    }
    g.input.keys.delete('KeyW');
    steps(20);
    const osc = maxY - minY;
    return { ok: true, bobOsc: +osc.toFixed(4), minY: +minY.toFixed(4), maxY: +maxY.toFixed(4) };
  `);
  results.push({ id: 'fireaxe', kind: 'bob', ...bob });

  // ---- per-family walk bob: heavy heads ride lower and swing more ------
  for (const id of ['sledge', 'knife', 'machete']) {
    const fb = await run('bob-' + id, `
      arm('${id}');
      g.input.yaw = 0; g.input.pitch = -0.05;
      steps(30);
      const ch = g.character;
      let idleMin = Infinity, idleMax = -Infinity;
      for (let i = 0; i < 60; i++) { steps(1); const y = ch.held.position.y; idleMin = Math.min(idleMin, y); idleMax = Math.max(idleMax, y); }
      g.input.keys.add('KeyW');
      let minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < 90; i++) { steps(1); const y = ch.held.position.y; minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      g.input.keys.delete('KeyW');
      steps(20);
      // Local held bob (not world), so terrain does not count as bob.
      return { ok: maxY - minY > (idleMax - idleMin) * 2, bobOsc: +(maxY - minY).toFixed(4), idle: +(idleMax - idleMin).toFixed(4) };
    `);
    results.push({ id, kind: 'bob', ...fb });
  }

  const hurt = await run('hurt-fireaxe', `
    arm('fireaxe');
    steps(40);
    const base = toolLocal();
    g.character.playHurt();
    let maxD = 0;
    for (let i = 0; i < 35; i++) {
      const p = toolLocal();
      if (p) maxD = Math.max(maxD, Math.hypot(p.x - base.x, p.y - base.y, p.z - base.z));
      steps(1);
    }
    steps(40);
    const end = toolLocal();
    return { ok: true, hurtDisp: +maxD.toFixed(4),
      settled: +Math.hypot(end.x - base.x, end.y - base.y, end.z - base.z).toFixed(4) };
  `);
  results.push({ id: 'fireaxe', kind: 'hurt', ...hurt });

  const hurtRifle = await run('hurt-rifle', `
    arm('rifle');
    steps(40);
    const base = toolLocal();
    g.character.playHurt();
    let maxD = 0;
    for (let i = 0; i < 35; i++) {
      const p = toolLocal();
      if (p) maxD = Math.max(maxD, Math.hypot(p.x - base.x, p.y - base.y, p.z - base.z));
      steps(1);
    }
    steps(40);
    const end = toolLocal();
    return { ok: true, hurtDisp: +maxD.toFixed(4),
      settled: +Math.hypot(end.x - base.x, end.y - base.y, end.z - base.z).toFixed(4) };
  `);
  results.push({ id: 'rifle', kind: 'hurt', ...hurtRifle });

  const bowSnap = await run('snap-bow', `
    arm('bow');
    steps(40);
    const base = toolLocal();
    g.character.playBowRelease();
    let maxD = 0;
    for (let i = 0; i < 20; i++) {
      const p = toolLocal();
      if (p) maxD = Math.max(maxD, Math.hypot(p.x - base.x, p.y - base.y, p.z - base.z));
      steps(1);
    }
    steps(30);
    const end = toolLocal();
    return { ok: true, hurtDisp: +maxD.toFixed(4),
      settled: +Math.hypot(end.x - base.x, end.y - base.y, end.z - base.z).toFixed(4) };
  `);
  results.push({ id: 'bow', kind: 'hurt', ...bowSnap });

  const land = await run('land-fireaxe', `
    arm('fireaxe');
    steps(40);
    const base = toolLocal();
    g.character.playLand(1);
    let maxD = 0;
    for (let i = 0; i < 40; i++) {
      const p = toolLocal();
      if (p) maxD = Math.max(maxD, Math.hypot(p.x - base.x, p.y - base.y, p.z - base.z));
      steps(1);
    }
    steps(30);
    const end = toolLocal();
    return { ok: true, hurtDisp: +maxD.toFixed(4),
      settled: +Math.hypot(end.x - base.x, end.y - base.y, end.z - base.z).toFixed(4) };
  `);
  results.push({ id: 'fireaxe-land', kind: 'hurt', ...land });

  const combo = await run('combo-spear', `
    arm('spear');
    steps(40);
    const at = (n) => {
      g.weapon.swingT = 0.3; g.weapon.combo = n;
      g.update(0);
      return toolLocal();
    };
    const a = at(0), b = at(1);
    return { ok: true, comboDelta: +Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z).toFixed(4) };
  `);
  results.push({ id: 'spear', kind: 'combo', ...combo });

  // ---- report + assert ---------------------------------------------------
  console.log('\n=== TOOL SWAY/BOB ===');
  let failed = 0;
  for (const r of results) {
    if (!r.ok) { console.log('FAIL ' + r.id + ' (' + r.kind + ')  ' + JSON.stringify(r).slice(0, 160)); failed++; continue; }
    let ok, thr;
    if (r.kind === 'sway') { thr = 0.004; ok = r.swayDisp >= thr; }
    else if (r.kind === 'hurt') { thr = 0.01; ok = r.hurtDisp >= thr && r.settled < 0.004; }
    else if (r.kind === 'combo') { thr = 0.005; ok = r.comboDelta >= thr; }
    else { thr = 0.002; ok = r.bobOsc >= thr; }
    const val = r.kind === 'sway' ? 'disp=' + r.swayDisp
      : r.kind === 'hurt' ? 'disp=' + r.hurtDisp + ' settled=' + r.settled
      : r.kind === 'combo' ? 'delta=' + r.comboDelta : 'osc=' + r.bobOsc;
    console.log((ok ? 'PASS' : 'FAIL') + ' ' + r.id + ' ' + r.kind + '  ' + val + '  (threshold ' + thr + ')');
    if (!ok) failed++;
  }
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
