// GRIT mechanics test battery — headless puppeteer.
//
// Freezes the rAF game loop (shimmed requestAnimationFrame), drives
// g.update(1/60) manually, and validates:
//   - input -> action mapping (keys, mouse, wheel, preventDefault, blur)
//   - movement (walk/sprint/jump/fall/terminal velocity/step-up/slope wall/
//     swimming/fly)
//   - collisions & clipping (tree trunks, placed walls/foundations, props,
//     random-walk feet-vs-terrain scan)
//   - raycast & interaction (REACH, harvest + drops, RMB placement rules)
// and captures 3 third-person debug screenshots with foot/eye markers.
//
// Usage: node tools/mechanics-test.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-mech';

// Shared page-side helpers, prepended to every test body.
// ctx carries Node-side constants (SX/SZ spawn, FX/FZ build spot).
const H = `
const SX = ctx.SX, SZ = ctx.SZ, FX = ctx.FX, FZ = ctx.FZ;
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const teleport = (x, z, off = 0) => {
  g.player.pos.set(x, ground(x, z) + off, z);
  g.player.vel.set(0, 0, 0);
};
// Aim the view (input is the source of truth; Player.update copies it).
const aimAt = (tx, ty, tz) => {
  const eye = new T.Vector3();
  g.player.eyePosition(eye);
  const dx = tx - eye.x, dy = ty - eye.y, dz = tz - eye.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const clearKeys = () => { g.input.keys.clear(); g.input.harvestHeld = false; };
const canvas = document.querySelector('canvas');
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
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

  // Freeze the rAF loop before the app loads: callbacks are collected, never fired.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  // polling: ms interval — the default 'raf' polling never fires under the rAF shim.
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  let CTX = {}; // Node-side constants passed into the page context
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok, ...detail });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 220));
    return detail;
  };

  // ---------------------------------------------------------------- setup
  const setup = await run('setup: lock + build 49 chunks', `
    g.input.locked = true;
    g.creatures.setEnabled(false); // fauna would intercept raycasts
    let n = 0;
    for (let i = 0; i < 400; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    const sx = g.player.pos.x, sz = g.player.pos.z;
    return { ok: n >= 49, chunks: n, sx: Math.round(sx * 10) / 10, sz: Math.round(sz * 10) / 10, sy: Math.round(g.player.pos.y * 10) / 10 };
  `);
  CTX.SX = setup.sx;
  CTX.SZ = setup.sz;
  const SX = setup.sx, SZ = setup.sz;

  // ------------------------------------------------------------ input tests
  await run('input: WASD maps to movement per yaw', `
    const out = {};
    const dirs = [
      ['KeyW', 0, 0, 0, -1], ['KeyS', 0, 0, 0, 1],
      ['KeyD', 0, 0, 1, 0], ['KeyA', 0, 0, -1, 0],
    ];
    for (const [key, , yaw, ex, ez] of dirs) {
      teleport(SX, SZ);
      g.input.yaw = yaw; g.input.pitch = 0;
      steps(2);
      const p0 = [g.player.pos.x, g.player.pos.z];
      g.input.keys.add(key);
      steps(60);
      clearKeys();
      const dx = g.player.pos.x - p0[0], dz = g.player.pos.z - p0[1];
      const along = dx * ex + dz * ez;
      const cross = Math.abs(dx * ez - dz * ex);
      out[key] = { along: +along.toFixed(2), cross: +cross.toFixed(2) };
    }
    return { ok: Object.values(out).every(v => v.along > 3.5 && v.cross < 0.8), out };
  `);

  await run('input: mousemove rotates yaw/pitch, pitch clamps', `
    const y0 = g.input.yaw, p0 = g.input.pitch;
    document.dispatchEvent(new MouseEvent('mousemove', { movementX: 100, movementY: 50 }));
    const dy = y0 - g.input.yaw, dp = p0 - g.input.pitch;
    const ok1 = Math.abs(dy - 0.22) < 1e-6 && Math.abs(dp - 0.11) < 1e-6;
    g.input.pitch = 1.0;
    document.dispatchEvent(new MouseEvent('mousemove', { movementX: 0, movementY: -1000 }));
    const lim = Math.PI / 2 - 0.01;
    const ok2 = Math.abs(g.input.pitch - lim) < 1e-6;
    g.input.yaw = 0; g.input.pitch = 0;
    return { ok: ok1 && ok2, dy: +dy.toFixed(4), dp: +dp.toFixed(4), pitchAfter: +g.input.pitch.toFixed(4) };
  `);

  await run('input: wheel advances hotbar selection', `
    g.inventory.add('wood', 5);
    const s0 = g.inventory.selected;
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    steps(1);
    const s1 = g.inventory.selected;
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    steps(1);
    const s2 = g.inventory.selected;
    return { ok: s1 === (s0 + 1) % 6 && s2 === s0, s0, s1, s2 };
  `);

  await run('input: Space preventDefault + blur clears keys', `
    const e = new KeyboardEvent('keydown', { code: 'Space', cancelable: true, bubbles: true });
    window.dispatchEvent(e);
    const prevented = e.defaultPrevented;
    g.input.keys.delete('Space');
    g.input.keys.add('KeyW');
    window.dispatchEvent(new Event('blur'));
    const cleared = g.input.keys.size === 0;
    return { ok: prevented && cleared, prevented, cleared };
  `);

  // --------------------------------------------------------- movement tests
  await run('movement: sprint ~8.4 m/s (walk was 5.2 in input test)', `
    teleport(SX, SZ);
    g.input.yaw = 0; g.input.pitch = 0;
    steps(2);
    const p0 = [g.player.pos.x, g.player.pos.z];
    g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft');
    steps(60);
    clearKeys();
    const speed = dist(p0[0], p0[1], g.player.pos.x, g.player.pos.z);
    return { ok: speed > 7 && speed < 10, speed: +speed.toFixed(2) };
  `);

  await run('movement: jump apex ~1.47 m', `
    teleport(SX, SZ);
    g.input.yaw = 0; g.input.pitch = 0;
    steps(2); // land so onGround is true
    const g0 = ground(SX, SZ);
    g.input.keys.add('Space');
    let maxY = 0;
    for (let i = 0; i < 180; i++) {
      g.update(DT);
      maxY = Math.max(maxY, g.player.pos.y);
      if (i > 10 && g.player.onGround) break;
    }
    g.input.keys.delete('Space');
    const apex = maxY - g0;
    return { ok: apex > 1.3 && apex < 1.65, apex: +apex.toFixed(3) };
  `);

  await run('movement: fall 10 m and land on terrain', `
    teleport(SX, SZ, 10);
    let minVel = 0, frames = 0;
    for (let i = 0; i < 300; i++) {
      g.update(DT); frames++;
      minVel = Math.min(minVel, g.player.vel.y);
      if (g.player.onGround) break;
    }
    const err = Math.abs(g.player.pos.y - ground(g.player.pos.x, g.player.pos.z));
    return { ok: g.player.onGround && err < 0.05, frames, minVel: +minVel.toFixed(1), err: +err.toFixed(4) };
  `);

  await run('movement: terminal velocity clamps at -40 m/s', `
    teleport(SX, SZ, 300);
    let minVel = 0, frames = 0;
    for (let i = 0; i < 2400; i++) {
      g.update(DT); frames++;
      minVel = Math.min(minVel, g.player.vel.y);
      if (g.player.onGround) break;
    }
    return { ok: g.player.onGround && minVel >= -40.5 && minVel < -30, minVel: +minVel.toFixed(2), frames };
  `);

  await run('movement: 0.4-0.5 m step-up climbs', `
    function findSpots(min, max, radius, need) {
      const out = [];
      for (let r = 6; r <= radius && out.length < need; r += 5) {
        for (let a = 0; a < 24; a++) {
          const ang = (a / 24) * Math.PI * 2;
          const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
          const h0 = ground(x, z);
          if (h0 < 13) continue;
          for (let d = 0; d < 12; d++) {
            const da = (d / 12) * Math.PI * 2;
            const rise = ground(x + Math.cos(da), z + Math.sin(da)) - h0;
            if (rise >= min && rise <= max && g.world.objectsNear(x, z, 2).length === 0) {
              out.push({ x, z, dx: Math.cos(da), dz: Math.sin(da), rise: +rise.toFixed(3) });
            }
          }
        }
      }
      return out;
    }
    const spots = findSpots(0.35, 0.5, 150, 4);
    if (!spots.length) return { ok: false, detail: 'no step-up spot found' };
    const s = spots[0];
    teleport(s.x, s.z);
    g.input.yaw = Math.atan2(-s.dx, -s.dz); g.input.pitch = 0;
    steps(2);
    const y0 = g.player.pos.y;
    g.input.keys.add('KeyW');
    steps(90);
    clearKeys();
    const climbed = g.player.pos.y - y0;
    return { ok: climbed > 0.15, spot: s, climbed: +climbed.toFixed(2) };
  `);

  await run('movement: steep slope (gradient > 1.3) blocks climbing', `
    // Real terrain never exceeds ~1.0 gradient (scanned), so test the
    // SLOPE_WALL mechanism on a synthetic ramp: monkey-patch heightAt.
    let x0 = 0, z0 = 0, H0 = 0, found = false;
    for (let r = 6; r <= 120 && !found; r += 6) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
        if (ground(x, z) > 13 && g.world.objectsNear(x, z, 4).length === 0) {
          x0 = x; z0 = z; H0 = ground(x, z); found = true; break;
        }
      }
    }
    if (!found) return { ok: false, detail: 'no anchor spot' };
    const orig = g.world.heightAt.bind(g.world);
    g.world.heightAt = (x, z) => H0 - 2 * (z - z0); // gradient 2.0 > SLOPE_WALL 1.3, rising toward -z
    teleport(x0, z0);
    g.input.yaw = 0; g.input.pitch = 0; // forward = -z = uphill
    steps(2);
    const y0 = g.player.pos.y, zStart = g.player.pos.z;
    g.input.keys.add('KeyW');
    steps(90);
    clearKeys();
    const climbedUp = g.player.pos.y - y0;
    const progressUp = zStart - g.player.pos.z; // uphill travel
    g.input.keys.add('KeyS'); // downhill must still be walkable
    steps(90);
    clearKeys();
    const progressDown = g.player.pos.z - zStart;
    g.world.heightAt = orig;
    return { ok: climbedUp < 0.3 && progressUp < 1.0 && progressDown > 3, climbedUp: +climbedUp.toFixed(2), progressUp: +progressUp.toFixed(2), progressDown: +progressDown.toFixed(2) };
  `);

  await run('movement: swimming (inWater, ~2.9 m/s, Space rises)', `
    let water = null;
    for (let r = 4; r <= 300 && !water; r += 4) {
      for (let a = 0; a < 36; a++) {
        const ang = (a / 36) * Math.PI * 2;
        const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
        if (ground(x, z) < 11) { water = { x: +x.toFixed(1), z: +z.toFixed(1), h: +ground(x, z).toFixed(1) }; break; }
      }
    }
    if (!water) return { ok: false, detail: 'no water within 300 m' };
    teleport(water.x, water.z, 1);
    g.input.yaw = 0; g.input.pitch = 0;
    steps(2);
    const inWater = g.player.inWater;
    const p0 = [g.player.pos.x, g.player.pos.z];
    g.input.keys.add('KeyW');
    steps(60);
    clearKeys();
    const hdist = dist(p0[0], p0[1], g.player.pos.x, g.player.pos.z);
    const y1 = g.player.pos.y;
    g.input.keys.add('Space');
    steps(15);
    g.input.keys.delete('Space');
    const rose = g.player.pos.y - y1;
    return { ok: inWater && hdist > 1.2 && hdist < 4.5 && rose > 0.2, water, inWater, hdist: +hdist.toFixed(2), rose: +rose.toFixed(2) };
  `);

  await run('movement: fly ~10 m/s, holds altitude', `
    g.player.flying = true;
    teleport(SX, SZ, 5);
    g.input.yaw = 0; g.input.pitch = 0;
    steps(2);
    const p0 = [g.player.pos.x, g.player.pos.z, g.player.pos.y];
    g.input.keys.add('KeyW');
    steps(60);
    clearKeys();
    const speed = dist(p0[0], p0[1], g.player.pos.x, g.player.pos.z);
    const dyAlt = Math.abs(g.player.pos.y - p0[2]);
    g.player.flying = false;
    return { ok: speed > 8.5 && speed < 11.5 && dyAlt < 0.5, speed: +speed.toFixed(2), dyAlt: +dyAlt.toFixed(3) };
  `);

  // -------------------------------------------------------- collision tests
  const flat = await run('collision: find flat build spot', `
    for (let r = 4; r <= 200; r += 5) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
        const h = ground(x, z);
        if (h < 13 || h > 40) continue;
        if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) {
          return { ok: true, x: +x.toFixed(1), z: +z.toFixed(1), h: +h.toFixed(1) };
        }
      }
    }
    return { ok: true, fallback: true, x: +SX.toFixed(1), z: +SZ.toFixed(1), h: +ground(SX, SZ).toFixed(1) };
  `);
  CTX.FX = flat.x;
  CTX.FZ = flat.z;

  const tree = await run('collision: tree trunk blocks, no clipping', `
    const objs = g.world.objectsNear(SX, SZ, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    const t = trees[0];
    if (!t) return { ok: false, detail: 'no tree within 150 m' };
    const ang = Math.atan2(t.z - SZ, t.x - SX);
    teleport(t.x - Math.cos(ang) * 2.5, t.z - Math.sin(ang) * 2.5);
    aimAt(t.x, t.y + 1, t.z);
    steps(2);
    g.input.keys.add('KeyW');
    let minDist = Infinity;
    for (let i = 0; i < 180; i++) {
      g.update(DT);
      minDist = Math.min(minDist, dist(g.player.pos.x, g.player.pos.z, t.x, t.z));
    }
    clearKeys();
    const rMin = 0.3 + 0.08 * t.scale + 0.3;
    return { ok: minDist >= rMin - 0.15, tree: { x: +t.x.toFixed(1), z: +t.z.toFixed(1), scale: +t.scale.toFixed(2) }, minDist: +minDist.toFixed(2), rMin: +rMin.toFixed(2) };
  `);

  const wall = await run('collision: placed wall stops player at face - 0.3', `
    const wx = Math.floor(FX), wz = Math.floor(FZ) - 3;
    // 3-cell row so the player cannot walk around the corner.
    const wallY = ground(wx + 0.5, wz + 0.5);
    for (const ox of [-1, 0, 1]) {
      const id = g.world.placedKey(wx + ox, wz);
      if (g.world.placedAt(wx + ox, wz)) g.world.removePlaced(id);
      g.world.setPlaced({ id, type: 'wall', x: wx + ox, y: ground(wx + ox + 0.5, wz + 0.5), z: wz });
    }
    teleport(wx + 0.5, wz + 3.2);
    aimAt(wx + 0.5, wallY + 0.9, wz + 0.5);
    steps(2);
    g.input.keys.add('KeyW');
    steps(240);
    clearKeys();
    const stopZ = g.player.pos.z;
    const expected = wz + 1 + 0.3;
    return { ok: Math.abs(stopZ - expected) < 0.25 && Math.abs(g.player.pos.x - (wx + 0.5)) < 0.3, wall: { x: wx, z: wz, y: +wallY.toFixed(2) }, stopZ: +stopZ.toFixed(2), expected: +expected.toFixed(2) };
  `);

  await run('collision: land on wall top when falling through', `
    const wx = Math.floor(FX), wz = Math.floor(FZ) - 3;
    const p = g.world.placedAt(wx, wz);
    if (!p) return { ok: false, detail: 'wall missing' };
    teleport(wx + 0.5, wz + 0.5);
    g.player.pos.y = p.y + 1.8 + 1.5; // 1.5 m above the wall top
    let frames = 0;
    for (let i = 0; i < 180; i++) { g.update(DT); frames++; if (g.player.onGround) break; }
    const top = g.player.pos.y;
    return { ok: Math.abs(top - (p.y + 1.8)) < 0.05, top: +top.toFixed(2), expected: +(p.y + 1.8).toFixed(2), frames };
  `);

  const found = await run('collision: step onto foundation slab (0.15 m)', `
    const fx = Math.floor(FX), fz = Math.floor(FZ) - 2;
    const foundY = ground(fx + 0.5, fz + 0.5);
    const foundId = g.world.placedKey(fx, fz);
    if (g.world.placedAt(fx, fz)) g.world.removePlaced(foundId);
    g.world.setPlaced({ id: foundId, type: 'foundation', x: fx, y: foundY, z: fz });
    // Approach from a point where the terrain matches the slab base, so the
    // 0.15 m step-up is deterministic (flat-spot terrain can differ by up to
    // 0.3 m over 2 cells, which would exceed the 0.25 m step threshold).
    let ax = fx + 0.5, az = fz + 1.5;
    for (let d = 1; d <= 3; d += 0.25) {
      const z = fz + 0.5 + d;
      if (Math.abs(ground(fx + 0.5, z) - foundY) < 0.05) { az = z; break; }
    }
    teleport(ax, az);
    aimAt(fx + 0.5, foundY + 0.1, fz + 0.5);
    steps(2);
    g.input.keys.add('KeyW');
    let overSlab = false, slabErr = 0;
    for (let i = 0; i < 180; i++) {
      g.update(DT);
      const px = g.player.pos.x, pz = g.player.pos.z;
      if (px >= fx && px < fx + 1 && pz >= fz && pz < fz + 1) {
        overSlab = true;
        slabErr = Math.max(slabErr, (foundY + 0.15) - g.player.pos.y);
      }
    }
    clearKeys();
    return { ok: overSlab && slabErr < 0.05, overSlab, slabErr: +slabErr.toFixed(3) };
  `);

  await run('collision: barrel/crate props block (push-out)', `
    const objs = g.world.objectsNear(SX, SZ, 250);
    const props = objs.filter((o) => ['barrel', 'crate', 'milcrate', 'ammo'].includes(o.type) && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    const p = props[0];
    if (!p) return { ok: true, skipped: true, detail: 'no barrel/crate within 250 m' };
    const ang = Math.atan2(p.z - SZ, p.x - SX);
    teleport(p.x - Math.cos(ang) * 2, p.z - Math.sin(ang) * 2);
    aimAt(p.x, p.y + 0.8, p.z);
    steps(2);
    g.input.keys.add('KeyW');
    let minDist = Infinity;
    for (let i = 0; i < 180; i++) {
      g.update(DT);
      minDist = Math.min(minDist, dist(g.player.pos.x, g.player.pos.z, p.x, p.z));
    }
    clearKeys();
    const rMin = p.radius * p.scale + 0.3;
    return { ok: minDist >= rMin - 0.15, prop: { type: p.type, scale: +p.scale.toFixed(2) }, minDist: +minDist.toFixed(2), rMin: +rMin.toFixed(2) };
  `);

  await run('collision: 4 s random walk, feet never clip below terrain', `
    teleport(FX, FZ);
    g.input.yaw = 0; g.input.pitch = 0;
    let worst = 0;
    const keys = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
    for (let i = 0; i < 240; i++) {
      if (i % 40 === 0) {
        g.input.keys.clear();
        const n = 1 + Math.floor(Math.random() * 2);
        for (let k = 0; k < n; k++) g.input.keys.add(keys[Math.floor(Math.random() * 4)]);
        g.input.yaw += (Math.random() - 0.5) * 2;
      }
      g.update(DT);
      const h = ground(g.player.pos.x, g.player.pos.z);
      worst = Math.max(worst, h - g.player.pos.y);
    }
    g.input.keys.clear();
    return { ok: worst < 0.25, worstBelowTerrain: +worst.toFixed(3) };
  `);

  await run('collision: base on slope scan (foundation + wall, corner poke-through)', `
    let spot = null;
    for (let r = 10; r <= 200 && !spot; r += 6) {
      for (let a = 0; a < 20; a++) {
        const ang = (a / 20) * Math.PI * 2;
        const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
        const s = g.world.slopeAt(x, z);
        if (s >= 0.3 && s <= 0.8 && ground(x, z) > 13 && g.world.objectsNear(x, z, 2).length === 0) {
          spot = { x, z, s: +s.toFixed(2) };
          break;
        }
      }
    }
    if (!spot) return { ok: false, detail: 'no mid-slope spot found' };
    const fx = Math.floor(spot.x), fz = Math.floor(spot.z);
    const foundY = ground(fx + 0.5, fz + 0.5);
    const slabTop = foundY + 0.15;
    if (g.world.placedAt(fx, fz)) g.world.removePlaced(g.world.placedKey(fx, fz));
    g.world.setPlaced({ id: g.world.placedKey(fx, fz), type: 'foundation', x: fx, y: foundY, z: fz });
    // Terrain at the 4 slab corners vs the flat slab top (visual poke-through).
    const corners = [[fx, fz], [fx + 1, fz], [fx, fz + 1], [fx + 1, fz + 1]]
      .map(([cx, cz]) => +(ground(cx, cz) - slabTop).toFixed(2));
    // Walk over the slab from the downhill side; feet must not clip into it.
    let dx = 0, dz = 0, br = -Infinity;
    for (let d = 0; d < 16; d++) {
      const da = (d / 16) * Math.PI * 2;
      const rise = ground(spot.x + Math.cos(da), spot.z + Math.sin(da)) - ground(spot.x, spot.z);
      if (rise > br) { br = rise; dx = Math.cos(da); dz = Math.sin(da); }
    }
    teleport(spot.x - dx * 2, spot.z - dz * 2);
    g.input.yaw = Math.atan2(-dx, -dz); g.input.pitch = 0;
    steps(2);
    const sx = g.player.pos.x, sz = g.player.pos.z;
    g.input.keys.add('KeyW');
    let maxClip = 0;
    for (let i = 0; i < 120; i++) {
      g.update(DT);
      const px = g.player.pos.x, pz = g.player.pos.z;
      if (px >= fx && px < fx + 1 && pz >= fz && pz < fz + 1) {
        // Feet strictly inside the slab volume, only where the slab is
        // actually above the terrain (visible). Feet on the top face or on
        // terrain below the base are not clipping; a buried slab is a
        // cosmetic poke-through, not player clipping.
        const py = g.player.pos.y;
        if (py > foundY && py < slabTop && foundY > ground(px, pz)) {
          maxClip = Math.max(maxClip, slabTop - py);
        }
      }
    }
    clearKeys();
    const progress = (g.player.pos.x - sx) * dx + (g.player.pos.z - sz) * dz;
    return { ok: maxClip < 0.02 && progress > 7, spot, corners, maxClip: +maxClip.toFixed(3), progress: +progress.toFixed(1) };
  `);

  // ------------------------------------------------- raycast / interact tests
  await run('raycast: tree in range is the hit target', `
    const objs = g.world.objectsNear(SX, SZ, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    const t = trees[0];
    if (!t) return { ok: false, detail: 'no tree' };
    const ang = Math.atan2(t.z - SZ, t.x - SX);
    teleport(t.x - Math.cos(ang) * 3, t.z - Math.sin(ang) * 3);
    aimAt(t.x, t.y + t.radius * 0.8 * t.scale, t.z);
    steps(1);
    const hit = g.interact.hit;
    return { ok: hit && hit.kind === 'object' && hit.obj.id === t.id, hitKind: hit && hit.kind, hitId: hit && hit.obj && hit.obj.id, treeId: t.id };
  `);

  await run('raycast: target 10 m away is beyond REACH (6 m)', `
    // Find a horizontal direction whose 6 m ray corridor is clear of
    // objects and placed cells (exact ray-vs-sphere/AABB distance).
    teleport(FX, FZ);
    const eye = new T.Vector3();
    g.player.eyePosition(eye);
    let dir = null;
    for (let d = 0; d < 24 && !dir; d++) {
      const da = (d / 24) * Math.PI * 2;
      const dx = -Math.sin(da), dz = -Math.cos(da);
      let clean = true;
      for (const o of g.world.objectsNear(eye.x, eye.z, 12)) {
        if (o.hp <= 0) continue;
        // Same scale-aware sphere-ray quadratic as World.raycast (pitch 0).
        const r = o.radius * Math.min(1.6, Math.max(0.6, o.scale));
        const cx = o.x - eye.x, cy = o.y + o.radius * 0.8 * o.scale - eye.y, cz = o.z - eye.z;
        const b = cx * dx + cz * dz;
        const c = cx * cx + cy * cy + cz * cz - r * r;
        const disc = b * b - c;
        if (disc < 0) continue;
        const tHit = c < 0 ? 0.3 : Math.max(0.3, -b - Math.sqrt(disc));
        if (tHit <= 6) { clean = false; break; }
      }
      if (clean) for (const p of g.world.placedList()) {
        const cx = p.x + 0.5 - eye.x, cz = p.z + 0.5 - eye.z;
        const t = cx * dx + cz * dz;
        if (t < 0.3 || t > 6) continue;
        if (Math.hypot(cx - dx * t, cz - dz * t) < 0.8) { clean = false; break; }
      }
      if (clean) dir = { da, dx, dz };
    }
    if (!dir) return { ok: false, detail: 'no clean 6 m direction' };
    g.input.yaw = dir.da; g.input.pitch = 0;
    steps(1);
    return { ok: g.interact.hit === null, hit: g.interact.hit && g.interact.hit.kind, dir: { da: +dir.da.toFixed(2) } };
  `);

  await run('raycast: placed wall is hit as kind=placed', `
    const wx = Math.floor(FX), wz = Math.floor(FZ) - 3;
    const p = g.world.placedAt(wx, wz);
    if (!p) return { ok: false, detail: 'wall missing' };
    teleport(FX, FZ);
    aimAt(wx + 0.5, p.y + 0.9, wz + 0.5);
    steps(1);
    const hit = g.interact.hit;
    return { ok: hit && hit.kind === 'placed' && hit.placed.id === p.id, hitKind: hit && hit.kind };
  `);

  await run('interact: hold-LMB harvests tree, drops wood, depletes', `
    const objs = g.world.objectsNear(SX, SZ, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    const t = trees[0];
    if (!t) return { ok: false, detail: 'no tree' };
    const ang = Math.atan2(t.z - SZ, t.x - SX);
    teleport(t.x - Math.cos(ang) * 3, t.z - Math.sin(ang) * 3);
    aimAt(t.x, t.y + t.radius * 0.8 * t.scale, t.z);
    steps(1);
    g.inventory.add('stone_hatchet', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
    const wood0 = g.inventory.count('wood'), hp0 = t.hp;
    g.input.harvestHeld = true;
    steps(90); // 1.5 s at 3x multiplier -> 4 damage, tree (3 hp) depletes
    g.input.harvestHeld = false;
    const wood1 = g.inventory.count('wood'), hp1 = t.hp;
    return { ok: hp1 === 0 && wood1 - wood0 >= 9 && g.interact.target === null, hp0, hp1, woodGained: wood1 - wood0 };
  `);

  await run('interact: RMB places wall at aimed cell, spends item', `
    g.inventory.add('wall', 2);
    g.inventory.setSelected(g.inventory.slots.indexOf('wall'));
    const count0 = g.inventory.count('wall');
    teleport(FX, FZ);
    const tx = FX + 3, tz = FZ;
    aimAt(tx, ground(tx, tz), tz);
    steps(1);
    const hit = g.interact.hit;
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    steps(1);
    const cellX = Math.floor(hit.x), cellZ = Math.floor(hit.z);
    // Walls are edge-keyed in the anchor model: look the cell up, not the cell key.
    const placed = g.world.placedInCell(cellX, cellZ).find((p) => p.type === 'wall');
    return { ok: hit.kind === 'terrain' && placed && placed.type === 'wall' && g.inventory.count('wall') === count0 - 1, cell: [cellX, cellZ], count: g.inventory.count('wall') };
  `);

  await run('interact: placement into occupied cell rejected', `
    const wx = Math.floor(FX), wz = Math.floor(FZ) - 3;
    const p = g.world.placedAt(wx, wz);
    if (!p) return { ok: false, detail: 'wall missing' };
    // Stand above the wall, aim down at its top face -> cell = wall's own cell.
    teleport(wx + 0.5, wz + 0.5, p.y + 1.8 + 2);
    aimAt(wx + 0.5, p.y + 1.8, wz + 0.5);
    steps(1);
    const count0 = g.inventory.count('wall');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    steps(1);
    const count1 = g.inventory.count('wall');
    return { ok: count1 === count0 && g.world.placedAt(wx, wz).id === p.id, count0, count1 };
  `);

  await run('interact: placement into own cell rejected (Too close)', `
    // Walls are a slab on the nearest cell edge: stand on that edge so the
    // wall would close over the player's body.
    teleport(FX, FZ - 0.4);
    steps(1);
    g.input.yaw = 0;
    g.input.pitch = -(Math.PI / 2 - 0.01);
    steps(1);
    const hit = g.interact.hit;
    const count0 = g.inventory.count('wall');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    steps(1);
    const count1 = g.inventory.count('wall');
    const myCell = [Math.floor(g.player.pos.x), Math.floor(g.player.pos.z)];
    const hitCell = hit ? [Math.floor(hit.x), Math.floor(hit.z)] : null;
    return { ok: hit && hit.kind === 'terrain' && JSON.stringify(hitCell) === JSON.stringify(myCell) && count1 === count0, hitCell, myCell, count0, count1 };
  `);

  // ------------------------------------------------------------- screenshots
  const shot = async (name, body, camBody) => {
    const pos = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n' + CAM + '\n' + camBody + '\n})();'), CTX);
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(pos).slice(0, 160));
    return pos;
  };

  const CAM = `
const markers = [];
function addMarker(color, x, y, z, r) {
  const m = new T.Mesh(new T.SphereGeometry(r || 0.14, 12, 8), new T.MeshBasicMaterial({ color }));
  m.position.set(x, y, z);
  g.scene.add(m);
  markers.push(m);
}
const px = g.player.pos.x, py = g.player.pos.y, pz = g.player.pos.z;
addMarker(0xff4444, px, py + 0.06, pz);   // feet
addMarker(0x44ff44, px, py + g.player.eyeHeight, pz); // eye
g.character.group.visible = false;
g.update(DT); // sync camera to eye, then override for third-person
const cam = g.camera;
`;

  await shot('tree-clip', `
    const objs = g.world.objectsNear(SX, SZ, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    const t = trees[0];
    const ang = Math.atan2(t.z - SZ, t.x - SX);
    teleport(t.x - Math.cos(ang) * 2.5, t.z - Math.sin(ang) * 2.5);
    aimAt(t.x, t.y + 1, t.z);
    g.input.keys.add('KeyW');
    steps(90);
    clearKeys();
  `, `
cam.position.set(px + 2.2, py + 1.8, pz + 3.2);
cam.lookAt(px, py + 1.0, pz);
g.renderer.render(g.scene, cam);
return { px: +px.toFixed(1), py: +py.toFixed(1), pz: +pz.toFixed(1) };
`);

  await shot('foundation-clip', `
    const fx = Math.floor(FX), fz = Math.floor(FZ) - 2;
    const p = g.world.placedAt(fx, fz);
    if (!p) throw new Error('foundation missing');
    teleport(fx + 0.5, fz + 0.5);
    g.player.pos.y = p.y + 0.15; // standing on the slab top
    steps(3);
  `, `
cam.position.set(px + 3, py + 1.6, pz + 3);
cam.lookAt(px, py + 0.9, pz);
g.renderer.render(g.scene, cam);
return { px: +px.toFixed(1), py: +py.toFixed(1), pz: +pz.toFixed(1) };
`);

  await shot('wall-slope', `
    let spot = null;
    for (let r = 10; r <= 200 && !spot; r += 6) {
      for (let a = 0; a < 20; a++) {
        const ang = (a / 20) * Math.PI * 2;
        const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
        const s = g.world.slopeAt(x, z);
        if (s >= 0.3 && s <= 0.8 && ground(x, z) > 13 && g.world.objectsNear(x, z, 2).length === 0) {
          spot = { x, z };
          break;
        }
      }
    }
    if (!spot) spot = { x: FX, z: FZ };
    const wx = Math.floor(spot.x), wz = Math.floor(spot.z);
    const wallY = ground(wx + 0.5, wz + 0.5);
    if (g.world.placedAt(wx, wz)) g.world.removePlaced(g.world.placedKey(wx, wz));
    g.world.setPlaced({ id: g.world.placedKey(wx, wz), type: 'wall', x: wx, y: wallY, z: wz });
    teleport(wx + 0.5, wz + 0.5 + 1.5);
    steps(3);
  `, `
cam.position.set(px + 3.5, py + 2.2, pz + 1.5);
cam.lookAt(px, py + 0.9, pz);
g.renderer.render(g.scene, cam);
return { px: +px.toFixed(1), py: +py.toFixed(1), pz: +pz.toFixed(1) };
`);

  // ------------------------------------------------------------------ report
  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' tests, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
