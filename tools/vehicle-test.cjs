// GRIT vehicles (Naval Update, increment 1) verification — headless puppeteer.
//
// Freezes the rAF game loop (shimmed requestAnimationFrame), drives
// g.update(1/60) manually, and validates the raft vehicle layer:
//   - the raft GLB is in the catalog at paddleable scale (~4.7 m)
//   - deterministic world raft sites float in open water
//   - spawning a raft in the sea; the HUD shows "Press E to board"
//   - E boards: the body eases onto the deck (no teleport pop) and the
//     camera follows the boat
//   - W paddles: the raft moves and stays on the water surface
//     (y == WATER_LEVEL within tolerance) every frame
//   - weight: slow spin-up, long coast, no instant stop
//   - A/D steer (right/left), S reverses
//   - the hull never drives onto land; reverse paddles it off
//   - E exits into the swim state beside the hull
//   - the sim is pure + serializable (deterministic replay, JSON round-trip)
//   - rafts are not saved as phantom trees (saveExtra)
//
// Usage: node tools/vehicle-test.cjs
// Requires: npm run build && a preview (GRIT_URL or :4173).

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

// Shared page-side helpers, prepended to every test body.
const H = `
const g = window.__game;
const V = window.__vehicles;
const T = window.__THREE;
const DT = 1 / 60;
const WL = V.WATER_LEVEL;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const depth = (x, z) => WL - ground(x, z);
const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
const press = (code) => { key(code, true); steps(1); key(code, false); };
const hold = (code) => g.input.keys.add(code);
const release = (code) => g.input.keys.delete(code);
const releaseAll = () => { for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) release(k); };
const r3 = (v) => Math.round(v * 1000) / 1000;
/** A raft site in deep open water with a long clear run straight ahead
 *  (outward, away from the island). Returns { x, z, heading }. */
const openSea = () => {
  const sp = g.world.findSpawn();
  for (const s of V.raftSites(g.world.seed)) {
    const dx = s.x - sp.x, dz = s.z - sp.z;
    const l = Math.hypot(dx, dz);
    const ux = dx / l, uz = dz / l;
    // 40 m further out, then require 120 m of deep water ahead.
    const x = s.x + ux * 40, z = s.z + uz * 40;
    let ok = true;
    for (let d = 0; d <= 120; d += 4) if (depth(x + ux * d, z + uz * d) < 2) { ok = false; break; }
    if (ok) return { x, z, heading: Math.atan2(-ux, -uz), ux, uz };
  }
  return null;
};
/** Put the player swimming next to a raft and aim at it. */
const swimTo = (v, off = 2.6) => {
  const s = v.state;
  // Off the starboard side (right of the heading).
  const rx = Math.cos(s.heading), rz = -Math.sin(s.heading);
  g.player.pos.set(s.x + rx * off, WL - 0.3, s.z + rz * off);
  g.player.vel.set(0, 0, 0);
  const eye = new T.Vector3(); g.player.eyePosition(eye);
  const dx = s.x - eye.x, dy = (s.y + 0.4) - eye.y, dz = s.z - eye.z;
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.asin(dy / Math.hypot(dx, dy, dz));
};
const speedOf = (v) => Math.hypot(v.state.vx, v.state.vz);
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
  await page.waitForFunction('window.__game && window.__vehicles', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok, ...detail });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('setup: lock + first frames', `
    g.input.locked = true;
    steps(30);
    return { ok: !!g.vehicles, rafts: g.vehicles.list.length };
  `);

  await run('asset: raft GLB normalised to paddleable size (~4.7 x 2.4 m)', `
    const s = g.assets.glb('raft').size;
    const ok = s.z > 4.2 && s.z < 5.2 && s.x > 2.0 && s.x < 2.8 && s.y > 0.6 && s.y < 1.2;
    return { ok, size: { x: r3(s.x), y: r3(s.y), z: r3(s.z) } };
  `);

  await run('world rafts: deterministic sites, all floating in open water', `
    const a = V.raftSites(g.world.seed), b = V.raftSites(g.world.seed);
    const same = JSON.stringify(a) === JSON.stringify(b);
    const depths = a.map((s) => r3(depth(s.x, s.z)));
    const spawned = g.vehicles.list.length;
    return { ok: same && a.length === V.RAFT_COUNT && spawned >= a.length && depths.every((d) => d >= 1.2),
      sites: a.length, spawned, depths };
  `);

  await run('spawn: raft in the sea sits on the surface; HUD hints "Press E to board"', `
    const site = openSea();
    if (!site) return { ok: false, detail: 'no open sea site' };
    window.__site = site;
    const v = g.vehicles.spawnRaft(site.x, site.z, site.heading);
    window.__raftId = v.id;
    swimTo(v);
    steps(20);
    swimTo(v);
    steps(2);
    const el = document.querySelector('#target');
    const t = g.interact.target;
    return {
      ok: Math.abs(v.state.y - WL) < 0.02 && !!t && t.kind === 'vehicle' && /board/i.test(el.textContent) && el.style.display === 'block',
      y: r3(v.state.y), WL, swimming: g.player.inWater, target: t, hud: el.textContent, depth: r3(depth(site.x, site.z)),
    };
  `);

  await run('board: E boards; the body eases onto the deck (no pop); camera follows', `
    const v = g.vehicles.list.find((r) => r.id === window.__raftId);
    swimTo(v);
    steps(1);
    const before = g.player.pos.clone();
    key('KeyE', true);
    // The Game keydown handler boards synchronously; the ease runs on update.
    key('KeyE', false);
    const boarded = g.vehicles.boarded === v;
    let maxStep = 0, prev = before.clone();
    for (let i = 0; i < 30; i++) {
      steps(1);
      maxStep = Math.max(maxStep, g.player.pos.distanceTo(prev));
      prev.copy(g.player.pos);
    }
    const seat = new T.Vector3(); v.seatPosition(seat);
    const eye = new T.Vector3(); g.player.eyePosition(eye);
    const cam = g.camera.position;
    return {
      ok: boarded && maxStep < 0.4 && g.player.pos.distanceTo(seat) < 1e-6 && cam.distanceTo(eye) < 1e-6 && !g.player.inWater,
      boarded, maxStepPerFrame: r3(maxStep), travelled: r3(before.distanceTo(g.player.pos)),
      seatAboveWater: r3(seat.y - WL), eyeAboveWater: r3(eye.y - WL), inWater: g.player.inWater,
    };
  `);

  await run('paddle: W for 600 frames moves the raft and keeps it on the water surface', `
    const v = g.vehicles.boarded;
    if (!v) return { ok: false, detail: 'not aboard' };
    const x0 = v.state.x, z0 = v.state.z;
    let maxDy = 0, maxCam = 0, maxSeat = 0;
    const eye = new T.Vector3(), seat = new T.Vector3();
    const speeds = [];
    hold('KeyW');
    for (let i = 0; i < 600; i++) {
      steps(1);
      maxDy = Math.max(maxDy, Math.abs(v.state.y - WL));
      g.player.eyePosition(eye);
      maxCam = Math.max(maxCam, g.camera.position.distanceTo(eye));
      v.seatPosition(seat);
      maxSeat = Math.max(maxSeat, g.player.pos.distanceTo(seat));
      if (i % 60 === 59) speeds.push(r3(speedOf(v)));
    }
    release('KeyW');
    const moved = Math.hypot(v.state.x - x0, v.state.z - z0);
    // Straight-line along the heading we launched with.
    const s = window.__site;
    const along = (v.state.x - x0) * s.ux + (v.state.z - z0) * s.uz;
    // Hull visual stays on the rendered sea (within the swell amplitude).
    const hullY = v.group.position.y;
    return {
      ok: moved > 20 && along > 20 && maxDy < 0.05 && maxCam < 1e-6 && maxSeat < 1e-6,
      moved: r3(moved), along: r3(along), maxAbsYminusWATER_LEVEL: r3(maxDy),
      speedsPerSecond: speeds, hullAboveWL: r3(hullY - WL),
      camFollowErr: r3(maxCam),
    };
  `);

  await run('aboard: own hull is not a raycast target (no "board" hint, shots pass out)', `
    const v = g.vehicles.boarded;
    const fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
    // Look down over the bow: the eye sits inside the hull's hit sphere.
    g.input.yaw = v.state.heading;
    g.input.pitch = -0.5;
    steps(2);
    const t = g.interact.target;
    const eye = new T.Vector3(); g.player.eyePosition(eye);
    const d = new T.Vector3(); g.input.viewDirection(d);
    const hit = g.world.raycast(eye.x, eye.y, eye.z, d.x, d.y, d.z, 6);
    const selfHit = !!(hit && hit.obj && hit.obj.id === v.id);
    g.input.pitch = 0;
    return { ok: !selfHit && !(t && t.kind === 'vehicle'), selfHit, target: t, hitKind: hit && hit.kind };
  `);

  await run('weight: slow spin-up (>1.5 s to 90%), coasts > 1 hull length (analytic v/drag), no instant stop', `
    const v = g.vehicles.boarded;
    // Stop dead, then measure spin-up from rest.
    v.state.vx = 0; v.state.vz = 0; v.state.yawRate = 0;
    const top = V.RAFT_ACCEL / V.RAFT_DRAG;
    hold('KeyW');
    let t90 = -1;
    for (let i = 0; i < 900 && t90 < 0; i++) {
      steps(1);
      if (speedOf(v) >= top * 0.9) t90 = (i + 1) / 60;
    }
    steps(120);
    const cruise = speedOf(v);
    release('KeyW');
    const x0 = v.state.x, z0 = v.state.z;
    const after1s = (() => { steps(60); return speedOf(v); })();
    steps(540);
    const coast = Math.hypot(v.state.x - x0, v.state.z - z0);
    // Exponential drag: an unpowered hull coasts v0 / drag metres.
    const analytic = cruise / V.RAFT_DRAG;
    const hull = g.assets.glb('raft').size.z;
    return {
      ok: t90 > 1.5 && coast >= analytic * 0.9 && coast > hull && after1s > cruise * 0.4 && cruise > 3.5 && cruise < 5,
      topSpeed: r3(top), cruise: r3(cruise), secondsTo90pct: r3(t90),
      speed1sAfterRelease: r3(after1s), coastMetres10s: r3(coast), analyticCoast: r3(analytic), hullLength: r3(hull),
    };
  `);

  await run('steer: D turns right, A turns left; reverse (S) moves backward', `
    const v = g.vehicles.boarded;
    // Get under way first.
    hold('KeyW'); steps(180);
    const h0 = v.state.heading;
    hold('KeyD'); steps(120); release('KeyD');
    const right = v.state.heading - h0; // right turn = yaw decreases
    steps(60);
    const h1 = v.state.heading;
    hold('KeyA'); steps(120); release('KeyA');
    const left = v.state.heading - h1;
    release('KeyW');
    // Turning radius at cruise: v / yawRate.
    // Reverse: stop, then S.
    steps(600);
    v.state.vx = 0; v.state.vz = 0; v.state.yawRate = 0;
    const fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
    const x0 = v.state.x, z0 = v.state.z;
    hold('KeyS'); steps(180); release('KeyS');
    const back = (v.state.x - x0) * fx + (v.state.z - z0) * fz;
    steps(300);
    return { ok: right < -0.6 && left > 0.6 && back < -1,
      rightTurnRad: r3(right), leftTurnRad: r3(left), reverseMetres: r3(back) };
  `);

  await run('hull: damage is visible, a Repair Kit patches it with E and is consumed', `
    const v = g.vehicles.boarded;
    const o = g.world.objectById(v.id);
    g.interact.damageObject(o, 15, v.state.x, v.state.y + 0.5, v.state.z);
    const damaged = o.hp;
    steps(2);
    const helmDamaged = document.querySelector('#raft-helm').textContent;
    g.inventory.add('repair_kit', 2);
    g.inventory.setSelected(g.inventory.slots.indexOf('repair_kit'));
    steps(1);
    press('KeyE');
    steps(2);
    const after = o.hp;
    // A second press with a full hull falls through to the normal E (exit).
    press('KeyE');
    steps(2);
    return { ok: damaged === 25 && after === 40 && g.inventory.count('repair_kit') === 1 &&
      /Hull 25\\/40/.test(helmDamaged) && !g.vehicles.boarded,
      damaged, repaired: after, helmDamaged, exitedOnFullHull: !g.vehicles.boarded,
      kits: g.inventory.count('repair_kit') };
  `);

  await run('bank: the hull leans into a turn and levels out when straight', `
    // Board a free raft and put it in open water so it can get under way.
    const sea = openSea();
    const v = g.vehicles.list.find((h) => !h.state.occupants.length);
    const home = { x: v.state.x, z: v.state.z, y: v.state.y, heading: v.state.heading };
    v.state.x = sea.x; v.state.z = sea.z; v.state.y = WL; v.state.heading = sea.heading;
    v.state.vx = v.state.vz = v.state.yawRate = 0;
    g.player.pos.set(sea.x + 2.6, WL - 0.3, sea.z);
    g.player.vel.set(0, 0, 0);
    steps(2);
    const boarded = g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
    hold('KeyW'); steps(150);
    const level = v.bank;
    hold('KeyD'); steps(90);
    const right = v.bank;
    release('KeyD'); hold('KeyA'); steps(90);
    const left = v.bank;
    release('KeyA'); steps(180);
    const settled = v.bank;
    release('KeyW');
    // Back to where the shore run expects us.
    v.state.x = home.x; v.state.z = home.z; v.state.y = home.y; v.state.heading = home.heading;
    v.state.vx = v.state.vz = v.state.yawRate = 0;
    steps(2);
    return { ok: boarded && Math.abs(level) < 0.01 && right < -0.02 && left > 0.02 && Math.abs(settled) < 0.005,
      level: r3(level), rightTurn: r3(right), leftTurn: r3(left), settled: r3(settled) };
  `);

  await run('shore: the hull never drives onto land; reverse paddles it off', `
    const v = g.vehicles.boarded;
    // Point the nose at the island (back the way we came) and paddle.
    const sp = g.world.findSpawn();
    const toLand = Math.atan2(-(sp.x - v.state.x), -(sp.z - v.state.z));
    v.state.heading = toLand; v.state.vx = 0; v.state.vz = 0; v.state.yawRate = 0;
    // The hull must stay clear of the bed across its whole footprint (bow
    // included), not just at its centre. Sample the hull's own extents.
    const box = new T.Box3();
    const hp = v.group.children[0].geometry.boundingBox;
    const hx = Math.max(-hp.min.x, hp.max.x), hz = Math.max(-hp.min.z, hp.max.z);
    const bedUnder = () => {
      box.setFromObject(v.group);
      const s = v.state, fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
      let m = -1e9;
      for (const a of [-hz, 0, hz]) for (const c of [-hx, 0, hx])
        m = Math.max(m, ground(s.x + fx * a - fz * c, s.z + fz * a + fx * c));
      return m;
    };
    hold('KeyW');
    let minDepth = 99, grounded = false, frames = 0, minClear = 1e9;
    for (let i = 0; i < 60 * 120 && !grounded; i++) {
      steps(1);
      frames++;
      minDepth = Math.min(minDepth, depth(v.state.x, v.state.z));
      if (i % 10 === 0) { const b = bedUnder(); minClear = Math.min(minClear, box.min.y - b); }
      if (v.state.grounded) grounded = true;
    }
    // Keep pushing for 3 s: it must not climb the beach.
    const gx = v.state.x, gz = v.state.z;
    for (let i = 0; i < 180; i++) { steps(1); if (i % 5 === 0) { const b = bedUnder(); minClear = Math.min(minClear, box.min.y - b); } }
    const creep = Math.hypot(v.state.x - gx, v.state.z - gz);
    release('KeyW');
    minDepth = Math.min(minDepth, depth(v.state.x, v.state.z));
    // Reverse off.
    hold('KeyS'); steps(240); release('KeyS');
    const offDepth = depth(v.state.x, v.state.z);
    return { ok: grounded && minDepth >= 0 && creep < 0.5 && offDepth > minDepth + 0.05 && minClear > -0.01,
      grounded, secondsToShore: r3(frames / 60), minDepth: r3(minDepth), creepAfterGrounding: r3(creep),
      depthAfterReverse: r3(offDepth), stillOnWaterY: r3(v.state.y - WL), minHullToSeabed: r3(minClear) };
  `);

  await run('deep sea: 1.5 km from shore the hull floats free and never grounds', `
    const v = g.vehicles.boarded;
    const sp = g.world.findSpawn();
    // A far point with at least 12 m of water 240 m around it.
    let site = null;
    for (let k = 0; k < 32 && !site; k++) {
      const a = k / 32 * Math.PI * 2;
      const x = sp.x + Math.cos(a) * 1500, z = sp.z + Math.sin(a) * 1500;
      let ok = true;
      for (let d = 0; d <= 240 && ok; d += 30) for (let e = -240; e <= 240 && ok; e += 30)
        if (depth(x + Math.cos(a) * d - Math.sin(a) * e, z + Math.sin(a) * d + Math.cos(a) * e) < 12) ok = false;
      if (ok) site = { x, z, heading: Math.atan2(-Math.cos(a), -Math.sin(a)) };
    }
    if (!site) return { ok: false, detail: 'no deep open sea found' };
    const before = { x: v.state.x, z: v.state.z, y: v.state.y, heading: v.state.heading };
    v.state.x = site.x; v.state.z = site.z; v.state.y = WL; v.state.heading = site.heading;
    v.state.vx = v.state.vz = v.state.yawRate = 0;
    steps(2);
    hold('KeyW');
    let minClear = 1e9, maxYErr = 0, grounded = 0, top = 0, minDepth = 1e9;
    const box = new T.Box3();
    for (let i = 0; i < 900; i++) {
      steps(1);
      if (i % 5 !== 0) continue;
      box.setFromObject(v.group);
      minClear = Math.min(minClear, box.min.y - ground(v.state.x, v.state.z));
      maxYErr = Math.max(maxYErr, Math.abs(v.state.y - WL));
      minDepth = Math.min(minDepth, depth(v.state.x, v.state.z));
      if (v.state.grounded) grounded++;
      top = Math.max(top, speedOf(v));
    }
    release('KeyW');
    const travelled = Math.hypot(v.state.x - site.x, v.state.z - site.z);
    // Put the hull back for the following shore test.
    Object.assign(v.state, before);
    steps(2);
    return { ok: grounded === 0 && maxYErr < 1e-6 && minClear > 5 && top > 4.2 && travelled > 50 && minDepth > 10,
      travelled: r3(travelled), minWaterDepth: r3(minDepth), hullToSeabedMin: r3(minClear),
      groundedFrames: grounded, topSpeed: r3(top), waterlineErr: r3(maxYErr) };
  `);

  await run('exit: E drops the player into the swim state beside the hull', `
    const v = g.vehicles.boarded;
    // Back out to open water so the swim check is not on the beach.
    const site = window.__site;
    v.state.x = site.x; v.state.z = site.z; v.state.vx = 0; v.state.vz = 0;
    steps(10);
    press('KeyE');
    const off = g.vehicles.boarded === null;
    const d = Math.hypot(g.player.pos.x - v.state.x, g.player.pos.z - v.state.z);
    const feet0 = g.player.pos.y - WL;
    // The next 0.5 s with no input: the player stays in the swim state and
    // clear of the hull. (The existing swim model sinks slowly without
    // Space and pops above the swim line with it; that is movement.ts.)
    let alwaysSwimming = true;
    for (let i = 0; i < 30; i++) { steps(1); if (!g.player.inWater) alwaysSwimming = false; }
    const d2 = Math.hypot(g.player.pos.x - v.state.x, g.player.pos.z - v.state.z);
    return { ok: off && alwaysSwimming && d > 1.6 && d2 > 1.6 && feet0 < 0.4 && feet0 > -1 && v.state.occupants.length === 0,
      exited: off, alwaysSwimming, distFromHull: r3(d), afterSwimDist: r3(d2),
      feetMinusWLOnExit: r3(feet0), feetMinusWLAfter: r3(g.player.pos.y - WL) };
  `);

  await run('selected vest yields E to nearby boarding and exit', `
    const v = g.vehicles.list.find((r) => r.id === window.__raftId);
    const inv = g.inventory;
    inv.slots[0] = 'hide_vest'; inv.counts[0] = 1; inv.setSelected(0);
    swimTo(v); steps(2);
    g.interact.hit = null; // exercise the proximity cue without targeting the hull
    press('KeyE');
    const on = g.vehicles.boarded === v && !inv.equippedArmour;
    steps(30);
    press('KeyE');
    const off = g.vehicles.boarded === null && g.player.inWater && !inv.equippedArmour;
    return { ok: on && off, on, off };
  `);

  await run('quiet exits: bounded rendered step at 60 Hz, including held ADS', `
    const v = g.vehicles.list.find((r) => r.id === window.__raftId);
    const canvas = document.querySelector('canvas');
    g.inventory.add('rifle', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('rifle'));
    const peaks = [];
    let instantSwim = true, minClearance = Infinity, lastOffset = 0, zoomFov = 75;
    for (let n = 0; n < 4; n++) {
      swimTo(v); steps(1); press('KeyE');
      if (n === 0) canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      steps(60);
      if (g.vehicles.boarded !== v) throw Error('setup: not seated');
      if (n === 0) zoomFov = g.camera.fov;
      const prev = g.camera.position.clone();
      key('KeyE', true); key('KeyE', false);
      instantSwim &&= !g.vehicles.boarded && g.player.inWater;
      minClearance = Math.min(minClearance, Math.hypot(g.player.pos.x-v.state.x,g.player.pos.z-v.state.z));
      let peak = 0;
      for (let i = 0; i < 30; i++) {
        const logical = g.player.eyePosition(new T.Vector3());
        steps(1);
        peak = Math.max(peak, prev.distanceTo(g.camera.position));
        prev.copy(g.camera.position);
        if (i === 29) lastOffset = Math.max(lastOffset, logical.distanceTo(prev));
      }
      peaks.push(peak);
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    }
    return { ok: instantSwim && minClearance > 1.9 && Math.max(...peaks) < 0.2 && lastOffset < 1e-6 && zoomFov < 60,
      peaks: peaks.map(r3), instantSwim, minClearance: r3(minClearance), lastOffset, zoomFov: r3(zoomFov) };
  `);

  await run('sim: pure + serializable (deterministic replay, JSON round-trip)', `
    const world = { heightAt: (x, z) => g.world.heightAt(x, z) };
    const site = window.__site;
    const make = () => V.createVehicleState('raft', site.x, site.z, site.heading);
    const script = (i) => ({ throttle: i < 200 ? 1 : i < 300 ? 0 : -1, steer: i % 120 < 60 ? 1 : -1 });
    const a = make(), b = make();
    for (let i = 0; i < 400; i++) V.stepVehicle(a, script(i), world, DT);
    // b: serialize/deserialize every 50 steps (the network lane's shape).
    let bs = b;
    for (let i = 0; i < 400; i++) {
      if (i % 50 === 0) bs = JSON.parse(JSON.stringify(bs));
      V.stepVehicle(bs, script(i), world, DT);
    }
    const same = JSON.stringify(a) === JSON.stringify(bs);
    const keys = Object.keys(a).sort();
    return { ok: same && ['heading', 'occupants', 'vx', 'vz', 'x', 'y', 'z'].every((k) => keys.includes(k)),
      same, keys, final: { x: r3(a.x), z: r3(a.z), heading: r3(a.heading) } };
  `);

  await run('save: rafts are not persisted as phantom trees', `
    const extra = g.world.saveExtra();
    const rafts = g.vehicles.list.map((v) => v.state);
    const phantom = extra.filter((e) => rafts.some((s) => Math.hypot(e.x - s.x, e.z - s.z) < 3));
    return { ok: phantom.length === 0, extra: extra.length, phantom: phantom.length };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' tests, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length || pageErrors.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
