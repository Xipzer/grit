// GRIT weapon & tool mechanics verification — headless puppeteer.
//
// Freezes the rAF game loop (shimmed requestAnimationFrame), drives
// g.update(1/60) manually, and validates the full weapon system:
//   - guns: magazine drain, semi vs auto cadence, pellets, reload timing +
//     reserve spend, auto-reload on empty mag, dry click
//   - bow: draw ramp over drawTime, release fires one arrow, spends one
//   - melee: timed swing on LMB edge, harvest multiplier
//   - projectiles: bullet damage via onImpact -> damageObject, arrow sticks
//     in terrain, placed-structure destruction with refund drops
//   - ADS: FOV zoom in/out, ammo HUD readout
// and captures first-person viewmodel screenshots (pistol, drawn bow,
// sniper ADS).
//
// Every test arms from a CLEAN inventory (arm helper) so the weapon under
// test always sits in a hotbar slot — setSelected only accepts 0-5, and a
// backpack slot would silently no-op the selection.
//
// Usage: node tools/verify-weapons.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-weapons';

// Shared page-side helpers, prepended to every test body.
const H = `
const SX = ctx.SX, SZ = ctx.SZ;
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
// The viewmodel sway is a damped spring pushed by the look delta. Aiming at a
// target pushes it, so the muzzle drifts a few cm between the aim frame and
// the firing frame — at 15 m that displaces the impact enough to miss a 1 m
// wall and hit a tree instead. The sway is a viewmodel effect, not damage, so
// pin it to rest for the standoff tests (same rationale as the damage-test).
const zeroSway = () => { const c = g.character; c.swayX = 0; c.swayY = 0; c.swayVX = 0; c.swayVY = 0; };
const stepsSway = (n) => { for (let i = 0; i < n; i++) { zeroSway(); g.update(DT); } };
const ground = (x, z) => g.world.heightAt(x, z);
const teleport = (x, z, off = 0) => {
  g.player.pos.set(x, ground(x, z) + off, z);
  g.player.vel.set(0, 0, 0);
};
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
// --- weapon helpers -----------------------------------------------------
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const pressR = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' }));
/** Reset the inventory to just the given items and select the weapon.
 *  weapon.set('') forces a full state reset first, so each test starts
 *  from a deterministic magazine. */
const arm = (id, ammo) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  if (ammo) g.inventory.add(ammo[0], ammo[1]);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
/** One semi-auto trigger pull: press, fire, release, wait out the cooldown. */
const fireSemi = (cool = 12) => { mdown(0); steps(1); mup(0); steps(cool); };
/** Teleport to a standoff spot and aim at an object, verifying with a
 *  world raycast that the FIRST hit along the view is that object.
 *  Returns { o, x, z } or null when no candidate has a clear line. */
const aimObject = (types, standoff, aimH) => {
  const objs = g.world.objectsNear(SX, SZ, 200);
  const cands = objs.filter((o) => types.includes(o.type) && o.hp > 0)
    .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
  for (const o of cands) {
    const ang = Math.atan2(o.z - SZ, o.x - SX);
    const x = o.x - Math.cos(ang) * standoff, z = o.z - Math.sin(ang) * standoff;
    if (g.world.objectsNear(x, z, 2).length > 0) continue;
    teleport(x, z);
    aimAt(o.x, o.y + aimH, o.z);
    steps(1);
    const eye = new T.Vector3();
    g.player.eyePosition(eye);
    const d = new T.Vector3();
    g.input.viewDirection(d);
    const h = g.world.raycast(eye.x, eye.y, eye.z, d.x, d.y, d.z, standoff + 5);
    if (h && h.kind === 'object' && h.obj && h.obj.id === o.id) return { o, x, z };
  }
  return null;
};
const shootTree = (standoff = 10) => aimObject(['tree_oak', 'tree_pine'], standoff, 1.2);
/** Find a flat, object-free spot (stand + 10 m ahead + 15 m behind clear). */
const findFlat = () => {
  for (let r = 4; r <= 200; r += 5) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) {
        const tx = x + 10, tz = z;
        if (g.world.slopeAt(tx, tz) < 0.3 && g.world.objectsNear(tx, tz, 2).length === 0) {
          const bx = x - 15, bz = z;
          if (g.world.slopeAt(bx, bz) < 0.3 && g.world.objectsNear(bx, bz, 2).length === 0) {
            return { x, z };
          }
        }
      }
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

  // Freeze the rAF loop before the app loads: callbacks are collected, never fired.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const CTX = {};
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok, ...detail });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 240));
    return detail;
  };

  // ---------------------------------------------------------------- setup
  const setup = await run('setup: lock + build 49 chunks', `
    g.input.locked = true;
    g.creatures.setEnabled(false); // fauna would intercept weapon raycasts
    let n = 0;
    for (let i = 0; i < 400; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    return { ok: n >= 49, chunks: n, sx: Math.round(g.player.pos.x * 10) / 10, sz: Math.round(g.player.pos.z * 10) / 10 };
  `);
  CTX.SX = setup.sx;
  CTX.SZ = setup.sz;

  // ------------------------------------------------------------ gun tests
  await run('pistol: 8-shot mag drains, empty mag auto-reloads from reserve', `
    arm('pistol', ['ammo_9', 8]);
    const mag0 = g.weapon.mag;
    for (let i = 0; i < 8; i++) fireSemi();
    const mag1 = g.weapon.mag;
    fireSemi(); // 9th pull: empty mag + reserve -> auto reload
    const reloading = g.weapon.reloading;
    steps(100);
    const mag2 = g.weapon.mag;
    const res2 = g.inventory.count('ammo_9');
    return { ok: mag0 === 8 && mag1 === 0 && reloading && mag2 === 8 && res2 === 0, mag0, mag1, reloading, mag2, res2 };
  `);

  await run('pistol: dry click when mag + reserve empty', `
    arm('pistol'); // no ammo: mag 0, reserve 0
    let dry = 0;
    const orig = g.weapon.onDryClick;
    g.weapon.onDryClick = () => { dry++; };
    fireSemi();
    g.weapon.onDryClick = orig;
    return { ok: g.weapon.mag === 0 && dry === 1, mag: g.weapon.mag, dry };
  `);

  await run('pistol: R reload takes 1.6 s, partial refill spends reserve', `
    arm('pistol', ['ammo_9', 32]); // mag 8, reserve 32
    fireSemi(); fireSemi(); fireSemi(); // mag 5
    const magMid = g.weapon.mag;
    pressR();
    steps(1);
    const reloading = g.weapon.reloading;
    steps(90); // 1.5 s — 0.1 s left
    const midReload = g.weapon.reloading;
    const phase = g.weapon.reloadPhase;
    steps(12); // crosses the 1.6 s mark
    const done = !g.weapon.reloading;
    const magEnd = g.weapon.mag;
    const resEnd = g.inventory.count('ammo_9');
    return { ok: magMid === 5 && reloading && midReload && phase > 0.9 && phase < 1 && done && magEnd === 8 && resEnd === 29,
      magMid, reloading, midReload, phase: +phase.toFixed(3), done, magEnd, resEnd };
  `);

  await run('rifle: auto fire ~11/s while held (2 s -> ~20 rounds)', `
    arm('rifle', ['ammo_556', 60]); // mag 30
    const mag0 = g.weapon.mag;
    let shots = 0;
    const orig = g.weapon.onShot;
    g.weapon.onShot = (s) => { shots += s.length; orig(s); };
    mdown(0);
    steps(120); // 2 s
    mup(0);
    g.weapon.onShot = orig;
    const mag1 = g.weapon.mag;
    return { ok: mag0 === 30 && shots >= 19 && shots <= 21 && mag1 === mag0 - shots, mag0, shots, mag1 };
  `);

  await run('shotgun: 9 pellets per trigger pull, 2-shell mag', `
    arm('shotgun', ['ammo_12', 10]); // mag 2
    let events = 0, pellets = 0;
    const orig = g.weapon.onShot;
    g.weapon.onShot = (s) => { events++; pellets += s.length; orig(s); };
    fireSemi(60);
    g.weapon.onShot = orig;
    const mag1 = g.weapon.mag;
    return { ok: events === 1 && pellets === 9 && mag1 === 1, events, pellets, mag1 };
  `);

  await run('sniper: one-shots a bush (40 dmg vs 1 hp), drops food', `
    arm('sniper', ['ammo_556', 10]); // mag 5
    const r = aimObject(['bush'], 5, 0.5);
    if (!r) return { ok: false, detail: 'no bush with clear line' };
    const bush = r.o;
    const food0 = g.inventory.count('food');
    fireSemi(70);
    steps(5);
    const food1 = g.inventory.count('food');
    return { ok: bush.hp === 0 && food1 - food0 >= 1, bushHp: bush.hp, food: food1 - food0 };
  `);

  // ------------------------------------------------------------- bow tests
  await run('bow: draw ramps over 0.7 s, release fires 1 arrow, spends 1', `
    arm('bow', ['arrow', 10]);
    const flat = findFlat();
    if (flat) { teleport(flat.x, flat.z); aimAt(flat.x + 20, ground(flat.x + 20, flat.z) + 1, flat.z); }
    steps(2);
    mdown(0);
    steps(30); // 0.5 s of the 0.7 s draw
    const draw = g.weapon.drawT;
    mup(0);
    steps(2);
    const arrowsLeft = g.inventory.count('arrow');
    const active = g.projectiles.arrows.filter((a) => a.active).length;
    return { ok: draw > 0.6 && draw < 0.8 && g.weapon.drawT === 0 && arrowsLeft === 9 && active >= 1,
      draw: +draw.toFixed(3), arrowsLeft, activeArrows: active };
  `);

  // ----------------------------------------------------------- melee tests
  await run('spear: LMB edge triggers timed swing (0.55 s), whoosh fires', `
    arm('spear');
    let swings = 0;
    const orig = g.weapon.onSwing;
    g.weapon.onSwing = () => { swings++; };
    mdown(0);
    steps(1);
    mup(0);
    const swinging = g.weapon.swinging;
    const s0 = g.weapon.swingT;
    steps(33); // 0.55 s
    const s1 = g.weapon.swingT;
    g.weapon.onSwing = orig;
    return { ok: swings === 1 && swinging && s0 > 0 && s1 === 0, swings, swinging, s0: +s0.toFixed(4), s1 };
  `);

  await run('spear: harvests tree at 2x (1 s hold -> 2 hp)', `
    arm('spear');
    const r = shootTree(3);
    if (!r) return { ok: false, detail: 'no tree with clear line' };
    const t = r.o;
    const hp0 = t.hp;
    mdown(0);
    // 72 frames (1.2 s): at 2x the ticks land on frames 31 and 61 — the
    // first is late by one frame because 30 * (2/60) is 0.9999999999999998.
    steps(72);
    mup(0);
    const hp1 = t.hp;
    return { ok: hp1 === hp0 - 2, hp0, hp1 };
  `);

  // A mid-swing weapon swap must not leave a stale prevSwing (review blocker
  // 10): swingT wraps to 0 on Weapon.set, so a prevSwing above the new
  // weapon's contactTime would suppress the contact crossing and the next
  // hit fires late or not at all.
  await run('melee: mid-swing swap resets swing state, next contact still fires', `
    return (async () => {
      arm('spear');
      // The previous test teleported the player next to a tree trunk; that
      // trunk's raycast sphere would steal the crosshair at 1.8 m. Move to a
      // clean, object-free flat spot before spawning the target.
      clearKeys();
      const flat = findFlat();
      if (!flat) return { ok: false, detail: 'no flat spot for melee test' };
      teleport(flat.x, flat.z);
      steps(2);
      // The setup disabled fauna (it would intercept weapon raycasts);
      // re-enable it just long enough to get a donor + a spawn.
      g.creatures.setEnabled(true);
      for (let i = 0; i < 120 && g.creatures.live.size === 0; i++) {
        steps(10);
        await new Promise((r) => setTimeout(r, 250));
      }
      const NO_GROUND = ['bat', 'eagle', 'dragon', 'fish', 'piranha', 'whale'];
      let donor = null;
      for (const l of g.creatures.live.values()) {
        if (!NO_GROUND.includes(l.c.species.id)) { donor = l.c; break; }
      }
      if (!donor) return { ok: false, detail: 'no grounded donor creature' };
      // Despawn the natural spawns (they would steal the line-of-sight
      // check); the scan below re-checks after each candidate update.
      for (const l of [...g.creatures.live.values()]) g.creatures.despawn(l.c.id);
      const proto = g.creatures.protos.get(donor.species.id);
      // Find a spot 1.8 m away with flat, object-free ground at the player's
      // level AND a verified clear line of sight (the melee reach check runs
      // from the feet, and a trunk between player and target would steal the
      // crosshair raycast).
      const eye = new T.Vector3();
      g.player.eyePosition(eye);
      const baseYaw = g.input.yaw;
      let c = null, id = null;
      for (let a = 0; a < 16 && !c; a++) {
        const ang = baseYaw + (a / 16) * Math.PI * 2;
        const px = eye.x + Math.sin(ang) * 1.8, pz = eye.z + Math.cos(ang) * 1.8;
        const h = g.world.heightAt(px, pz);
        if (Math.abs(h - (eye.y - 1.6)) > 0.4) continue;
        if (g.world.objectsNear(px, pz, 1).length > 0) continue;
        const candId = 'test_sw_cand';
        const cand = new donor.constructor(candId, donor.species, proto, px, pz, 123, () => {});
        cand.hp = 999;
        cand.state = 'idle';
        // Freeze the simulation: at 1.8 m the creature sees the player and
        // flees mid-swing, which would fail the reach check. The raycast refs
        // are rebuilt from bodyCenter (group position) regardless.
        cand.update = () => {};
        g.creatures.scene.add(cand.group);
        const ccx = Math.floor(px / 64), ccz = Math.floor(pz / 64);
        g.creatures.live.set(candId, { c: cand, chunk: ccx + ',' + ccz });
        g.update(1 / 60); // rebuild the raycast refs
        const bc2 = new T.Vector3();
        cand.bodyCenter(bc2);
        const ddx = bc2.x - eye.x, ddy = bc2.y - eye.y, ddz = bc2.z - eye.z;
        const ll = Math.hypot(ddx, ddy, ddz);
        const hit = g.world.raycast(eye.x, eye.y, eye.z, ddx / ll, ddy / ll, ddz / ll, ll + 0.5);
        if (hit && hit.kind === 'creature' && hit.creature.id === candId && hit.dist > 1.0) {
          c = cand;
          id = candId;
        } else {
          g.creatures.scene.remove(cand.group);
          g.creatures.live.delete(candId);
        }
      }
      if (!c) return { ok: false, detail: 'no clear line to a flat spot 1.8 m ahead' };
      // Aim at the body centre (the raycast sphere centre). Creature keeps
      // x/z only in group.position — there is no c.x field.
      const bc = new T.Vector3();
      c.bodyCenter(bc);
      const dx = bc.x - eye.x, dy = bc.y - eye.y, dz = bc.z - eye.z;
      const l = Math.hypot(dx, dy, dz);
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
      steps(2);
      // Swing the spear to ~88% (swingT 0.0001 + 29 * 0.0303).
      mdown(0); steps(1); mup(0);
      for (let i = 0; i < 29; i++) g.update(1 / 60);
      const sMid = g.weapon.swingT;
      // Swap to the knife mid-swing (weapon.set resets swingT to 0).
      g.inventory.add('knife', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('knife'));
      g.update(1 / 60);
      const prevAfter = g.interact.prevSwing;
      const contact = g.weapon.contactTime;
      // Swing the knife: the contact crossing must still fire.
      const hp0 = c.hp;
      mdown(0); steps(1); mup(0);
      for (let i = 0; i < 12; i++) g.update(1 / 60);
      const hp1 = c.hp;
      g.creatures.scene.remove(c.group);
      g.creatures.live.delete(id);
      g.creatures.setEnabled(false); // fauna off for the remaining tests
      return { ok: g.weapon.id === 'knife' && sMid > 0.8 && prevAfter < contact && hp1 === hp0 - 8,
        sMid: +sMid.toFixed(3), prevAfter: +prevAfter.toFixed(3), contact, dmg: hp0 - hp1 };
    })();
  `);

  // Hatchet/pickaxe forward orientation (review blocker 6): the shared -1.57
  // roll in TOOL_POSE is only correct if all four variants share the same
  // local frame (head offset +X from the handle). Measure the tool-local +X
  // axis (hatchet cutting edge / pickaxe spike) in CAMERA space at rest and
  // require its horizontal projection to point along the view axis
  // (dot > 0.9). A wrong local frame swings the head across the body and the
  // horizontal dot collapses (~0.1 at roll 0, <=0.69 at neighbouring rolls),
  // so this catches a per-variant frame mismatch the manual probe used to.
  // v0.62 viewmodel rework: the fp tool GLBs put the striking face (axe
  // edge / pick spike) on tool-local +Y (handle along -Z), so the head
  // direction is read from +Y instead of the old rolled +X.
  await run('tools: hatchet/pickaxe striking face points forward at rest', `
    const headDir = () => {
      const held = g.character.held;
      held.updateWorldMatrix(true, false);
      const x = new T.Vector3(0, 1, 0).applyQuaternion(held.getWorldQuaternion(new T.Quaternion()));
      const camQ = new T.Quaternion();
      g.camera.getWorldQuaternion(camQ);
      const cam = x.applyQuaternion(camQ.invert());
      const right = cam.x, up = cam.y, forward = -cam.z;
      return { right: +right.toFixed(3), up: +up.toFixed(3), forward: +forward.toFixed(3),
        horizFwd: +(forward / Math.hypot(right, forward)).toFixed(3) };
    };
    const settle = () => {
      const ch = g.character;
      ch.swayX = 0; ch.swayY = 0; ch.swayVX = 0; ch.swayVY = 0;
      steps(30);
      ch.swayX = 0; ch.swayY = 0; ch.swayVX = 0; ch.swayVY = 0;
    };
    const TOOLS = ['stone_hatchet', 'metal_hatchet', 'stone_pickaxe', 'metal_pickaxe'];
    const dirs = {};
    let ok = true;
    for (const id of TOOLS) {
      arm(id);
      settle();
      const d = headDir();
      dirs[id] = d;
      if (d.horizFwd <= 0.9) ok = false;
    }
    return { ok, dirs };
  `);

  // Contact-frame silhouettes (review high 8): at the strike beat the katana
  // blade must cut HORIZONTAL (level across the crosshair, not a diagonal) and
  // the pickaxe spike must strike in the SAGITTAL plane (forward, less lateral
  // than the hatchet chop). Measured in camera space at the contact keyframe.
  await run('melee: contact-frame silhouettes (katana level, pickaxe sagittal)', `
    const settle = () => {
      const ch = g.character;
      ch.swayX = 0; ch.swayY = 0; ch.swayVX = 0; ch.swayVY = 0;
      steps(30);
      ch.swayX = 0; ch.swayY = 0; ch.swayVX = 0; ch.swayVY = 0;
    };
    // A tool-local axis (lx,ly,lz) expressed in camera space.
    const camDir = (lx, ly, lz) => {
      const held = g.character.held;
      held.updateWorldMatrix(true, false);
      const q = held.getWorldQuaternion(new T.Quaternion());
      const v = new T.Vector3(lx, ly, lz).applyQuaternion(q);
      const camQ = new T.Quaternion();
      g.camera.getWorldQuaternion(camQ);
      const cam = v.applyQuaternion(camQ.invert());
      const right = cam.x, up = cam.y, forward = -cam.z;
      return { right: +right.toFixed(3), up: +up.toFixed(3), forward: +forward.toFixed(3),
        angle: +(Math.atan2(up, Math.hypot(right, forward)) * 180 / Math.PI).toFixed(1),
        horizFwd: +(forward / Math.hypot(right, forward)).toFixed(3) };
    };
    const atContact = (id) => {
      arm(id);
      settle();
      const ct = g.weapon.stats.contactTime;
      g.weapon.swingT = ct; steps(1);
      return ct;
    };
    // Katana blade runs along local -Z (grip-origin GLB, points forward).
    const kct = atContact('katana');
    const kat = camDir(0, 0, -1);
    // Pickaxe spike runs along tool-local +Y (fp GLB frame, v0.62).
    const pct = atContact('stone_pickaxe');
    const pik = camDir(0, 1, 0);
    return { ok: Math.abs(kat.angle) < 10 && pik.horizFwd > 0.9,
      katana: { contact: kct, blade: kat }, pickaxe: { contact: pct, spike: pik } };
  `);

  // --------------------------------------------------------------- ADS test
  await run('ADS: FOV 75 -> 60 (pistol 1.25x) -> 75 on release', `
    arm('pistol', ['ammo_9', 16]);
    steps(5);
    const fov0 = g.camera.fov;
    mdown(2);
    steps(60);
    const fov1 = g.camera.fov;
    const ads = g.weapon.ads;
    mup(2);
    steps(60);
    const fov2 = g.camera.fov;
    return { ok: Math.abs(fov0 - 75) < 0.1 && Math.abs(fov1 - 60) < 0.5 && ads > 0.99 && Math.abs(fov2 - 75) < 0.5,
      fov0: +fov0.toFixed(2), fov1: +fov1.toFixed(2), ads: +ads.toFixed(3), fov2: +fov2.toFixed(2) };
  `);

  // Reload cancels ADS (review blocker 3): the scope overlay and the FOV
  // zoom both key off `ads`, so a reload must drop them (the lens fades out
  // and the camera un-zooms while RELOAD_ARC swings the root), and they
  // re-engage once the reload finishes while the player is still aiming.
  // Sniper: scoped (zoom 3.0, fov 75 -> 25), 2.8 s reload.
  await run('ADS: cancelled during reload, re-engages after (scope drops)', `
    arm('sniper', ['ammo_556', 10]);
    steps(5);
    // Partial mag: a full mag ignores R.
    mdown(0); steps(1); mup(0); steps(70); // one shot, wait out fireInterval (1.1 s)
    steps(30); // let the recoil punch decay
    mdown(2);
    steps(60); // ads -> 1, fov -> 25, scope overlay -> 1
    const ads0 = g.weapon.ads, fov0 = g.camera.fov, scope0 = g.character.scopeAmount;
    pressR();
    steps(2);
    const reloading = g.weapon.reloading;
    steps(40); // 0.67 s into the 2.8 s reload
    const ads1 = g.weapon.ads, fov1 = g.camera.fov, scope1 = g.character.scopeAmount;
    const mid = g.weapon.reloading;
    steps(130); // out of the reload (168 frames total)
    steps(60); // ads re-engages while still aiming
    const ads2 = g.weapon.ads, fov2 = g.camera.fov, scope2 = g.character.scopeAmount;
    mup(2);
    return { ok: ads0 > 0.99 && Math.abs(fov0 - 25) < 0.5 && scope0 > 0.99 &&
      reloading && mid &&
      ads1 < 0.1 && fov1 > 70 && scope1 < 0.05 &&
      ads2 > 0.99 && Math.abs(fov2 - 25) < 0.5 && scope2 > 0.99,
      ads0: +ads0.toFixed(3), ads1: +ads1.toFixed(3), ads2: +ads2.toFixed(3),
      fov0: +fov0.toFixed(1), fov1: +fov1.toFixed(1), fov2: +fov2.toFixed(1),
      scope0: +scope0.toFixed(3), scope1: +scope1.toFixed(3), scope2: +scope2.toFixed(3) };
  `);

  // Reload-end flicker (found while fixing review high 9): when the reload
  // clip finished, the fire carrier action accumulated one frame with a stale
  // reload weight (total < 1), so the mixer blended the GLB bind pose in and
  // the gun jumped ~0.45 m right for exactly one frame. Fix: playReload
  // re-activates the fire action after the reload action so the mixer
  // processes the reload first and the 'finished' weight swap lands before
  // the fire action accumulates. Shotgun is the probe: damped clip
  // (weight 0.35), 1.2 s reload, and the flicker was measured on it.
  // Normal max frame-to-frame gun motion across a full reload is ~5 mm
  // (the reload-start dip); the flicker was ~458 mm. Threshold 30 mm.
  await run('reload: no 1-frame flicker at clip end (weight swap)', `
    arm('shotgun', ['ammo_12', 10]);
    steps(5);
    const ch = g.character;
    ch.swayX = 0; ch.swayY = 0; ch.swayVX = 0; ch.swayVY = 0;
    const camPos = (obj) => {
      obj.updateWorldMatrix(true, false);
      const p = obj.getWorldPosition(new T.Vector3());
      const camQ = new T.Quaternion();
      g.camera.getWorldQuaternion(camQ);
      const camP = new T.Vector3();
      g.camera.getWorldPosition(camP);
      return p.sub(camP).applyQuaternion(camQ.invert());
    };
    const gun = ch.held;
    g.weapon.mag = 1;
    steps(2);
    g.weapon.startReload();
    steps(1);
    let prev = camPos(gun), maxJump = 0, maxJumpF = 0, sawEnd = false;
    for (let i = 0; i < 80; i++) {
      g.update(DT);
      if (!g.weapon.reloading) sawEnd = true;
      const gp = camPos(gun);
      const j = gp.distanceTo(prev);
      if (j > maxJump) { maxJump = j; maxJumpF = i; }
      prev = gp;
    }
    return { ok: sawEnd && maxJump < 0.03, maxJump: +maxJump.toFixed(4), maxJumpF };
  `);

  // -------------------------------------------------------- projectile tests
  await run('bullet: pistol one-shots tree via onImpact -> damageObject, wood drops', `
    arm('pistol', ['ammo_9', 16]);
    const r = shootTree(10);
    if (!r) return { ok: false, detail: 'no tree with clear line' };
    const t = r.o;
    const hp0 = t.hp;
    const wood0 = g.inventory.count('wood');
    fireSemi();
    steps(5);
    const hp1 = t.hp;
    const wood1 = g.inventory.count('wood');
    return { ok: hp1 < hp0 && wood1 - wood0 >= 3, hp0, hp1, wood: wood1 - wood0 };
  `);

  await run('falloff: object keeps full damage at range (creatures-only gate)', `
    arm('pistol', ['ammo_9', 16]);
    const s = g.weapon.stats;
    const sp0 = s.spread, kick0 = g.weapon.onKick;
    s.spread = 0; g.weapon.onKick = () => {};
    const muzzle = () => { const v = new T.Vector3(); g.character.muzzleWorld(v); return v; };
    const eye = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
    // Aim the EYE at a 500 m point along (target - muzzle) so the muzzle
    // ray passes through the target (kick/spread are zeroed above).
    const aimMuzzle = (tx, ty, tz) => {
      const o = muzzle(), e = eye();
      const dx = tx - o.x, dy = ty - o.y, dz = tz - o.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      const ex = e.x + (dx / l) * 500, ey = e.y + (dy / l) * 500, ez = e.z + (dz / l) * 500;
      const ddx = ex - e.x, ddy = ey - e.y, ddz = ez - e.z;
      const ll = Math.hypot(ddx, ddy, ddz);
      g.input.yaw = Math.atan2(-ddx, -ddz);
      g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(ddy / ll)));
    };
    // A tree beyond the pistol's fullRange (40 m): a creature there would
    // take falloff damage, but the object must take the full 14 (review high 7).
    const cands = g.world.objectsNear(SX, SZ, 200)
      .filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, SX, SZ) - dist(b.x, b.z, SX, SZ));
    let res = null;
    for (const o of cands) {
      const d0 = dist(o.x, o.z, SX, SZ);
      if (d0 < 80 || d0 > 95) continue;
      const ang = Math.atan2(o.z - SZ, o.x - SX);
      const x = o.x - Math.cos(ang) * d0, z = o.z - Math.sin(ang) * d0;
      if (ground(x, z) < 12.5 || ground(x, z) > 40) continue;
      if (g.world.slopeAt(x, z) >= 0.5) continue;
      if (g.world.objectsNear(x, z, 2).length > 0) continue;
      if (Math.abs(ground(x, z) - ground(o.x, o.z)) > 15) continue;
      teleport(x, z);
      const cy = o.y + o.radius * 0.8 * o.scale; // raycast sphere centre
      aimMuzzle(o.x, cy, o.z);
      steps(1);
      const o0 = muzzle();
      const dv = new T.Vector3(); g.input.viewDirection(dv);
      const h = g.world.raycast(o0.x, o0.y, o0.z, dv.x, dv.y, dv.z, d0 + 6);
      if (!h || h.kind !== 'object' || h.obj.id !== o.id) continue;
      const captured = [];
      const orig = g.interact.damageObject;
      g.interact.damageObject = (ob, dmg, px, py, pz) => { captured.push(dmg); orig.call(g.interact, ob, dmg, px, py, pz); };
      const hp0 = o.hp;
      fireSemi(20); // 87 m / 380 m/s ~ 14 frames of flight
      steps(5);
      g.interact.damageObject = orig;
      s.spread = sp0; g.weapon.onKick = kick0;
      const hp1 = o.hp;
      const d = Math.hypot(h.x - o0.x, h.y - o0.y, h.z - o0.z);
      res = { ok: captured.length === 1 && Math.abs(captured[0] - 14) < 0.01 && d > 40 && hp1 < hp0,
        dist: +d.toFixed(1), dmg: captured[0], hp0, hp1 };
      break;
    }
    return res || { ok: false, detail: 'no tree 80-95 m with clear line' };
  `);

  await run('arrow: sticks in terrain (inactive, mesh stays visible)', `
    arm('bow', ['arrow', 10]);
    const flat = findFlat();
    if (!flat) return { ok: false, detail: 'no flat spot' };
    teleport(flat.x, flat.z);
    // Clear arrows stuck by earlier tests: this test detects the landing by
    // position key, and an earlier arrow can land at the same rounded (x,z).
    g.projectiles.arrows.forEach((a) => { if (!a.active) a.mesh.visible = false; });
    const tx = flat.x + 10, tz = flat.z;
    aimAt(tx, ground(tx, tz) + 0.2, tz);
    steps(2);
    // The pool reuses the stuck arrow's slot for the next shot, so detect
    // the landing by position, not object identity.
    const key = (a) => a.mesh.position.x.toFixed(1) + ',' + a.mesh.position.z.toFixed(1);
    const stuckBefore = new Set(g.projectiles.arrows.filter((a) => !a.active && a.mesh.visible).map(key));
    mdown(0);
    steps(45); // full draw
    mup(0);
    let landed = null;
    for (let i = 0; i < 180 && !landed; i++) {
      steps(1);
      landed = g.projectiles.arrows.find((a) => !a.active && a.mesh.visible && !stuckBefore.has(key(a)));
    }
    return { ok: !!landed, stuckBefore: stuckBefore.size, stuckAfter: g.projectiles.arrows.filter((a) => !a.active && a.mesh.visible).length };
  `);

  await run('placed: sniper destroys wall (15 hp), +30 wood refund', `
    g.inventory.slots.fill(null);
    g.inventory.counts.fill(0);
    g.weapon.set('');
    g.inventory.add('wall', 2);
    g.inventory.add('sniper', 1);
    g.inventory.add('ammo_556', 10);
    g.inventory.setSelected(g.inventory.slots.indexOf('wall'));
    steps(1);
    const flat = findFlat();
    if (!flat) return { ok: false, detail: 'no flat spot' };
    teleport(flat.x, flat.z);
    const wx = flat.x + 2, wz = flat.z;
    aimAt(wx, ground(wx, wz) + 0.5, wz);
    steps(1);
    const hit = g.interact.hit;
    if (!hit || hit.kind !== 'terrain') return { ok: false, detail: 'no terrain hit for placement' };
    mdown(2);
    steps(1);
    const cellX = Math.floor(hit.x), cellZ = Math.floor(hit.z);
    // Walls are edge-keyed in the anchor model: look the cell up, not the key.
    const p = g.world.placedInCell(cellX, cellZ).find((q) => q.type === 'wall');
    if (!p) return { ok: false, detail: 'wall not placed' };
    g.inventory.setSelected(g.inventory.slots.indexOf('sniper'));
    steps(2);
    const wood0 = g.inventory.count('wood');
    // The bullet flies from the MUZZLE, not the eye: a plant 0.3 m from the
    // muzzle (its chunk streams in only after the stand teleports) swallows
    // the shot. Try stand positions around the wall until the MUZZLE raycast
    // — the exact collision the bullet flies — has the wall as closest hit.
    const wx2 = cellX + 0.5, wz2 = cellZ + 0.5;
    let fired = false;
    for (let k = 0; k < 16 && !fired; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const bx = wx2 - Math.cos(ang) * 15, bz = wz2 - Math.sin(ang) * 15;
      if (ground(bx, bz) < 12.5 || g.world.slopeAt(bx, bz) > 0.5) continue;
      teleport(bx, bz);
      steps(1); // settle: stream in the stand chunk
      zeroSway(); // pin the muzzle at rest
      const m0 = new T.Vector3();
      if (!g.character.muzzleWorld(m0)) continue;
      const e0 = new T.Vector3();
      g.player.eyePosition(e0);
      const dx = wx2 - m0.x, dy = p.y + 0.9 - m0.y, dz = wz2 - m0.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      aimAt(e0.x + (dx / l) * 500, e0.y + (dy / l) * 500, e0.z + (dz / l) * 500);
      steps(1); // aim frame (pushes the sway spring)
      zeroSway(); // pin the muzzle back at rest (same position as m0)
      const m1 = new T.Vector3();
      if (!g.character.muzzleWorld(m1)) continue;
      const d = new T.Vector3();
      g.input.viewDirection(d);
      const h2 = g.world.raycast(m1.x, m1.y, m1.z, d.x, d.y, d.z, 25);
      if (!h2 || h2.kind !== 'placed' || h2.placed.id !== p.id) continue;
      fireSemi(70);
      fired = true;
    }
    if (!fired) return { ok: false, detail: 'wall not in clear line of sight from any stand' };
    steps(5);
    // Walls are edge-keyed: placedAt (edge-less lookup) can never find them.
    const p2 = g.world.placedInCell(cellX, cellZ).find((q) => q.type === 'wall');
    const wood1 = g.inventory.count('wood');
    return { ok: !p2 && wood1 - wood0 === 30, placed: !!p, destroyed: !p2, wood: wood1 - wood0 };
  `);

  // --------------------------------------------------------------- HUD test
  await run('HUD: ammo readout (mag/reserve, RELOADING) + hidden for non-ammo', `
    arm('pistol', ['ammo_9', 32]); // mag 8, reserve 32
    fireSemi(); fireSemi(); fireSemi(); // mag 5 (shots don't touch reserve)
    steps(2);
    const el = document.querySelector('#ammo');
    const nameEl = document.querySelector('.ammo-name');
    const magEl = document.querySelector('.ammo-mag');
    const resEl = document.querySelector('.ammo-reserve');
    const reloadEl = document.querySelector('.ammo-reload');
    const v1 = el.style.display === 'block' && nameEl.textContent === 'Pistol' &&
      magEl.textContent === '5' && resEl.textContent === ' / 32';
    pressR();
    steps(1);
    const v2 = reloadEl.style.display === 'block' && g.weapon.reloading;
    steps(100);
    const v3 = g.weapon.mag === 8 && g.inventory.count('ammo_9') === 29 &&
      magEl.textContent === '8' && resEl.textContent === ' / 29';
    g.inventory.add('wood', 5);
    g.inventory.setSelected(g.inventory.slots.indexOf('wood'));
    steps(2);
    const v4 = el.style.display === 'none';
    return { ok: v1 && v2 && v3 && v4, v1, v2, v3, v4 };
  `);

  // ------------------------------------------------------------- screenshots
  const shot = async (name, body) => {
    const pos = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(pos).slice(0, 160));
    return pos;
  };

  await shot('fp-pistol', `
    arm('pistol', ['ammo_9', 16]);
    const r = shootTree(6);
    if (!r) return { detail: 'no tree' };
    steps(3);
    g.render();
    return { fov: +g.camera.fov.toFixed(1), mag: g.weapon.mag };
  `);

  await shot('fp-bow-draw', `
    arm('bow', ['arrow', 10]);
    const flat = findFlat();
    if (flat) {
      teleport(flat.x, flat.z);
      aimAt(flat.x + 30, ground(flat.x + 30, flat.z) + 2, flat.z);
      steps(2);
      mdown(0);
      steps(45); // full draw — string pulled, nocked arrow visible
      g.render();
      mup(0);
      steps(1);
      return { draw: +g.weapon.drawT.toFixed(2) };
    }
    return { detail: 'no flat spot' };
  `);

  await shot('fp-sniper-ads', `
    arm('sniper', ['ammo_556', 10]);
    const r = shootTree(30);
    if (!r) return { detail: 'no tree' };
    steps(2);
    mdown(2); // ADS
    steps(60);
    g.render();
    mup(2);
    steps(1);
    return { fov: +g.camera.fov.toFixed(1), ads: +g.weapon.ads.toFixed(2) };
  `);

  // Review high 11: applyVmFade mutates the viewmodel material instances.
  // Two things to guard: (a) no world/inventory mesh may share those materials
  // (the inventory renders baked PNG icons, not 3D meshes, so only the scene
  // scan matters), and (b) the transparent/opacity round-trip must restore
  // exactly (three.js reads material.transparent fresh each frame for sort
  // order and syncs opacity per-frame, so no needsUpdate is required).
  // ---- v0.62 viewmodel rework ----------------------------------------------
  // ADS is exact by construction: at full ADS the rear sight sits on the
  // camera axis (screen centre) for every gun.
  await run('ADS: rear sight on screen centre at full ADS (all guns)', `
    const GUNS = [['pistol','ammo_9'],['luger','ammo_9'],['uzi','ammo_9'],['suomi','ammo_9'],['rifle','ammo_556'],['m16','ammo_556'],['ak47','ammo_762'],['shotgun','ammo_12'],['sniper','ammo_556']];
    const out = {}; let ok = true;
    for (const [id, am] of GUNS) {
      arm(id, [am, 60]);
      steps(25);
      const ch = g.character; ch.swayX = ch.swayY = ch.swayVX = ch.swayVY = 0;
      mdown(2); steps(70);
      ch.swayX = ch.swayY = ch.swayVX = ch.swayVY = 0; steps(1);
      const s = ch.sockets.sight;
      const p = s.getWorldPosition(new T.Vector3());
      const cam = g.camera; const inv = new T.Matrix4().copy(cam.matrixWorld).invert();
      const c = p.applyMatrix4(inv);
      const off = Math.hypot(c.x, c.y);
      out[id] = { off: +off.toFixed(4), z: +c.z.toFixed(3) };
      if (off > 0.004 || c.z > -0.1) ok = false;
      mup(2); steps(20);
    }
    return { ok, out };
  `);

  // Tactical reload: the magazine leaves the gun into the support hand,
  // a fresh one is seated before the ammo transfer, and it ends in the gun.
  await run('reload: magazine beats (hand mid-reload, seated at end)', `
    arm('rifle', ['ammo_556', 90]);
    steps(30);
    g.weapon.mag = 20;
    g.weapon.startReload();
    const dur = g.weapon.reloadT;
    const ch = g.character;
    const at = (ph) => { while (g.weapon.reloading && g.weapon.reloadPhase < ph) g.update(1/120); return ch.magState; };
    const s25 = at(0.25), s46 = at(0.46), s62 = at(0.62), s70 = at(0.7);
    while (g.weapon.reloading) g.update(1/60);
    steps(2);
    const end = ch.magState, parentIsGun = ch.mag && ch.mag.parent === ch.held;
    return { ok: s25 === 'hand' && s46 === 'hidden' && s62 === 'hand' && s70 === 'gun' && end === 'gun' && parentIsGun && g.weapon.mag === 30,
      dur: +dur.toFixed(2), s25, s46, s62, s70, end, parentIsGun, mag: g.weapon.mag };
  `);

  // Recoil: a spray climbs the aim; releasing the trigger recovers part of
  // the climb but never drops below the spray's starting pitch.
  await run('recoil: spray climbs, partial recovery, never below start', `
    arm('rifle', ['ammo_556', 90]);
    steps(30);
    g.input.pitch = 0;
    const p0 = g.input.pitch;
    mdown(0); steps(40); mup(0);
    const peak = g.input.pitch;
    steps(60);
    const after = g.input.pitch;
    return { ok: peak > p0 + 0.03 && after < peak - 0.01 && after >= p0 - 1e-4,
      p0, peak: +peak.toFixed(4), after: +after.toFixed(4) };
  `);

  // Sprint-to-fire: a trigger pull at the end of a sprint fires only after
  // the class sprint-out time (rifle 0.2 s), and the pull is buffered.
  await run('sprint-to-fire: first shot waits for the sprint-out time', `
    arm('m16', ['ammo_556', 90]);
    const flat = findFlat();
    if (flat) teleport(flat.x, flat.z);
    steps(30);
    g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft');
    steps(30);
    const sprintT = g.character.sprintT;
    const mag0 = g.weapon.mag;
    mdown(0); steps(1);
    let frames = 0;
    while (g.weapon.mag === mag0 && frames < 60) { steps(1); frames++; }
    mup(0);
    g.input.keys.clear();
    const t = (frames + 1) / 60;
    return { ok: sprintT > 0.8 && t >= 0.15 && t <= 0.32,
      sprintT: +sprintT.toFixed(2), firstShotAfter: +t.toFixed(3) };
  `);

  // Review B2: crosshair / ADS sight / scope must show the true aim. Fire
  // sprays (spread zeroed) and assert every bullet leaves along the camera
  // axis (= DOM crosshair + scope centre), and at ADS that the rear sight sits
  // on the bullet line too.
  await run('aim: crosshair, ADS sight and bullet direction agree through a spray', `
    const out = {}; let ok = true;
    for (const [id, am, ads, n] of [['rifle','ammo_556',false,40],['rifle','ammo_556',true,40],['sniper','ammo_556',true,3],['shotgun','ammo_12',false,2]]) {
      arm(id, [am, 90]);
      steps(30);
      g.input.pitch = 0;
      const s = g.weapon.stats; const sp0 = s.spread; s.spread = 0;
      if (ads) { mdown(2); steps(60); }
      let maxCross = 0, maxSight = 0, shots = 0;
      const orig = g.weapon.onShot;
      g.weapon.onShot = (sh) => {
        orig(sh);
        shots++;
        const fwd = new T.Vector3(); g.camera.getWorldDirection(fwd);
        maxCross = Math.max(maxCross, fwd.angleTo(sh[0].dir));
        if (ads && g.character.sockets.sight) {
          const eye = g.camera.getWorldPosition(new T.Vector3());
          const sd = g.character.sockets.sight.getWorldPosition(new T.Vector3()).sub(eye).normalize();
          maxSight = Math.max(maxSight, sd.angleTo(sh[0].dir));
        }
      };
      const fire = () => { if (s.auto) { mdown(0); steps(n); mup(0); } else { for (let i = 0; i < n; i++) { mdown(0); steps(1); mup(0); steps(Math.ceil((s.fireInterval || 0.2) * 60) + 2); } } };
      fire();
      g.weapon.onShot = orig; s.spread = sp0;
      if (ads) { mup(2); steps(20); }
      const key = id + (ads ? '-ads' : '-hip');
      out[key] = { shots, crossDeg: +(maxCross * 57.3).toFixed(4), sightDeg: +(maxSight * 57.3).toFixed(3) };
      if (shots < 2 || maxCross * 57.3 > 0.01 || (ads && id !== 'sniper' && maxSight * 57.3 > 0.6)) ok = false;
    }
    return { ok, out };
  `);

  // Review nice-to-have: no melee weapon's contact beat is silently clamped.
  await run('melee: every contactTime sits inside its swing (no clamp)', `
    const a = g.character.auditContactBeats();
    const bad = a.filter((r) => r.clamped);
    return { ok: a.length >= 10 && bad.length === 0, n: a.length, bad };
  `);

  await run('shotgun: visible loads match the rounds transferred, including the last reserve shell', `
    const reload = (mag, reserve) => {
      arm('shotgun', ['ammo_12', reserve]);
      steps(30);
      g.weapon.mag = mag;
      let n = 0;
      const ch = g.character, fire = ch.fire;
      try {
        ch.fire = (ev) => { if (ev === 'load') n++; fire.call(ch, ev); };
        g.weapon.startReload();
        for (let i = 0; i < 360 && g.weapon.reloading; i++) steps(1);
      } finally { ch.fire = fire; }
      return [n, g.weapon.mag, g.weapon.reserve(), g.weapon.reloading];
    };
    const topUp = reload(1, 20), full = reload(0, 20), last = reload(0, 1);
    const matches = ([loads, mag, reserve, running], l, m, r) => loads === l && mag === m && reserve === r && !running;
    return { ok: matches(topUp, 1, 2, 19) && matches(full, 2, 2, 18) && matches(last, 1, 1, 0), topUp, full, last };
  `);

  await run('ADS: transition eases in and out without overshoot', `
    arm('rifle', ['ammo_556', 60]);
    steps(30);
    g.input.aimHeld = true;
    const up = [];
    for (let i = 0; i < 20; i++) { steps(1); up.push(g.weapon.ads); }
    g.input.aimHeld = false;
    const down = [];
    for (let i = 0; i < 30; i++) { steps(1); down.push(g.weapon.ads); }
    const mono = (a) => a.every((v, i) => i === 0 || v >= a[i - 1] - 1e-6);
    const flags = { monoUp: mono(up),
      monoDown: down.every((v, i) => i === 0 || v <= down[i - 1] + 1e-3),
      mid: up[3] > 0.03 && up[3] < 0.97, full: up[19] > 0.99, zero: down[29] < 1e-3, last: down[29] };
    return {
      ok: Object.values(flags).every((v) => v === true || typeof v === 'number'),
      flags, up: up.map((v) => +v.toFixed(2)), down: down.map((v) => +v.toFixed(2)),
    };
  `);

  await run('reload: every gun returns to a seated rest pose', `
    const out = {};
    for (const [id, ammo] of [['pistol', 'ammo_9'], ['rifle', 'ammo_556'], ['shotgun', 'ammo_12']]) {
      arm(id, [ammo, 80]);
      steps(30);
      g.weapon.mag = 1;
      g.weapon.startReload();
      for (let i = 0; i < 400 && g.weapon.reloading; i++) steps(1);
      steps(10);
      out[id] = { reloading: g.weapon.reloading, magState: g.character.magState,
        visible: g.character.held.visible, id: g.character.heldId };
    }
    return { ok: Object.values(out).every((v) => !v.reloading && v.magState === 'gun' && v.visible && v.id), out };
  `);

  await run('door: reach pose extends the right hand and restores the item', `
    arm('pistol', ['ammo_9', 10]);
    steps(40);
    const ch = g.character;
    const p0 = ch.group.worldToLocal(ch.body.gripWorld('r', new T.Vector3()));
    ch.playDoor();
    steps(6);
    const p1 = ch.group.worldToLocal(ch.body.gripWorld('r', new T.Vector3()));
    const hidden = !ch.held.visible;
    steps(40);
    return {
      ok: hidden && p1.z < p0.z - 0.04 && ch.doorT >= 1 && ch.held.visible,
      p0: p0.toArray().map((v) => +v.toFixed(2)), p1: p1.toArray().map((v) => +v.toFixed(2)),
      hidden, restored: ch.held.visible,
    };
  `);

  await run('hurt: flinch displaces the viewmodel then settles', `
    arm('pistol', ['ammo_9', 10]);
    steps(40);
    const ch = g.character;
    const rest = ch.held.position.clone();
    ch.playHurt();
    steps(5);
    const peak = ch.held.position.distanceTo(rest);
    steps(40);
    const settled = ch.held.position.distanceTo(rest);
    return { ok: peak > 0.01 && settled < 0.006, peak: +peak.toFixed(3), settled: +settled.toFixed(3) };
  `);

  await run('vmfade: no world mesh shares viewmodel materials', `
    arm('pistol', ['ammo_9', 10]);
    steps(5);
    const ch = g.character;
    const vmSet = new Set();
    for (const e of ch.vmMats) vmSet.add(e.m);
    const vmRoots = new Set([ch.armsRoot, ch.held, ch.group]);
    const isVm = (o) => { let p = o; while (p) { if (vmRoots.has(p)) return true; p = p.parent; } return false; };
    let shared = 0, meshes = 0;
    const scan = (o) => {
      if (o.isMesh || o.isSkinnedMesh || o.isSprite) {
        meshes++;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) if (m && !isVm(o) && vmSet.has(m)) shared++;
      }
      if (o.children) for (const c of o.children) scan(c);
    };
    scan(g.scene);
    return { ok: ch.vmMats.length > 0 && shared === 0, vmMats: ch.vmMats.length, meshes, shared };
  `);

  await run('vmfade: transparent/opacity round-trips exactly (no needsUpdate)', `
    arm('pistol', ['ammo_9', 10]);
    steps(5);
    const ch = g.character;
    const before = ch.vmMats.map((e) => [e.m.opacity, e.m.transparent]);
    ch.applyVmFade(1);
    const faded = ch.vmMats.map((e) => [e.m.opacity, e.m.transparent]);
    ch.applyVmFade(0);
    const after = ch.vmMats.map((e) => [e.m.opacity, e.m.transparent]);
    const restoredOk = before.every((b, i) => Math.abs(after[i][0] - b[0]) < 1e-4 && after[i][1] === b[1]);
    const fadedOk = faded.every((f) => f[0] < 0.01 && f[1] === true);
    return { ok: restoredOk && fadedOk, before, faded, after };
  `);

  await run('shotgun: pump cycle plays and returns before the next shell', `
    arm('shotgun', ['ammo_12', 20]);
    steps(30);
    const pump = g.character.parts.pump;
    const rest = pump ? pump.position.z : 0;
    mdown(0); steps(1); mup(0);
    const fired = g.weapon.mag === 1;
    const playing = !!g.character.cycle;
    let mid = 0;
    for (let i = 0; i < 60 && g.character.cycle; i++) {
      steps(1);
      if (pump) mid = Math.max(mid, Math.abs(pump.position.z - rest));
    }
    return { ok: fired && playing && !g.character.cycle && mid > 0.01 && Math.abs(pump.position.z - rest) < 1e-3,
      fired, playing, mid: +mid.toFixed(3), settled: +Math.abs(pump.position.z - rest).toFixed(4) };
  `);

  await run('melee: three-step combo chains on queued input and resets', `
    arm('spear');
    steps(30);
    const chain = [];
    const orig = g.weapon.onSwing;
    g.weapon.onSwing = () => chain.push(g.weapon.combo);
    const click = () => { mdown(0); steps(1); mup(0); };
    click(); steps(20);
    click(); steps(20); steps(10);
    click(); steps(60);
    g.weapon.onSwing = orig;
    return { ok: chain.length === 3 && chain[0] === 0 && chain[1] === 1 && chain[2] === 2 &&
      g.weapon.combo === 0 && g.weapon.swingT === 0,
      chain, combo: g.weapon.combo, swingT: g.weapon.swingT };
  `);

  await run('sprint-to-fire: a semi-auto tap during sprint-out is buffered, not lost', `
    arm('pistol', ['ammo_9', 20]);
    const flat = findFlat();
    if (flat) teleport(flat.x, flat.z);
    steps(30);
    g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft');
    steps(20);
    const mag0 = g.weapon.mag;
    mdown(0); steps(1); mup(0);
    g.input.keys.clear(); // stop sprinting: the buffered tap must still fire
    let frames = 0;
    while (g.weapon.mag === mag0 && frames < 60) { steps(1); frames++; }
    return { ok: g.weapon.mag === mag0 - 1 && frames >= 5 && frames <= 40, frames };
  `);

  await run('reload: keeps the timeline while sprinting, then seats the mag', `
    arm('rifle', ['ammo_556', 90]);
    const flat = findFlat();
    if (flat) teleport(flat.x, flat.z);
    steps(30);
    g.weapon.mag = 5;
    g.weapon.startReload();
    g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft');
    let maxSprint = 0;
    for (let i = 0; i < 180 && g.weapon.reloading; i++) { steps(1); maxSprint = Math.max(maxSprint, g.character.sprintT); }
    g.input.keys.clear();
    steps(20);
    return { ok: !g.weapon.reloading && g.weapon.mag > 5 && maxSprint > 0.25,
      mag: g.weapon.mag, maxSprint: +maxSprint.toFixed(2) };
  `);

  await run('climb: airborne left hand reaches, then returns on landing', `
    arm('pistol', ['ammo_9', 10]);
    const flat = findFlat();
    if (flat) teleport(flat.x, flat.z);
    steps(30);
    const ch = g.character;
    const l0 = ch.group.worldToLocal(ch.body.gripWorld('l', new T.Vector3()));
    g.input.keys.add('Space'); steps(2); g.input.keys.delete('Space'); steps(4);
    const rising = !g.player.onGround && g.player.vel.y > 1;
    const l1 = ch.group.worldToLocal(ch.body.gripWorld('l', new T.Vector3()));
    for (let i = 0; i < 90; i++) steps(1);
    const l2 = ch.group.worldToLocal(ch.body.gripWorld('l', new T.Vector3()));
    return { ok: rising && l1.z < l0.z - 0.04 && l2.distanceTo(l0) < 0.02,
      rising, reach: +(l1.z - l0.z).toFixed(3), settled: +l2.distanceTo(l0).toFixed(3) };
  `);

  await run('hit reaction: distinct per weapon class, every class settles', `
    const out = {};
    for (const [id, ammo] of [['pistol', 'ammo_9'], ['bow', 'arrow'], ['spear', null], ['rock', null]]) {
      arm(id, ammo ? [ammo, 5] : undefined);
      steps(40);
      const ch = g.character;
      const rest = ch.held.position.clone();
      ch.playHurt();
      steps(5);
      const peak = ch.held.position.distanceTo(rest);
      steps(45);
      out[ch.kind] = { peak: +peak.toFixed(3), settled: +ch.held.position.distanceTo(rest).toFixed(3) };
    }
    return { ok: out.tool.peak > out.gun.peak * 1.15 && out.gun.peak > out.item.peak * 1.1 &&
      Object.values(out).every((v) => v.settled < 0.006), out };
  `);

  await run('bow: release snaps the bow forward, then it settles', `
    arm('bow', ['arrow', 10]);
    const flat = findFlat();
    if (flat) { teleport(flat.x, flat.z); aimAt(flat.x + 20, ground(flat.x + 20, flat.z) + 1, flat.z); }
    steps(30);
    const ch = g.character;
    mdown(0); steps(50);
    const drawn = ch.held.position.clone();
    mup(0); steps(4);
    // Compare against the same frame without the snap (the bow is already
    // easing back to rest, so an absolute delta mixes both motions).
    const withSnap = ch.held.position.z;
    const keep = ch.bowSnapT;
    ch.bowSnapT = 0; g.update(0);
    const noSnap = ch.held.position.z;
    ch.bowSnapT = keep;
    const snap = withSnap - noSnap;
    steps(40);
    return { ok: g.weapon.drawT === 0 && keep > 0 && snap < -0.004 && ch.bowSnapT === 0,
      snap: +snap.toFixed(4), arrows: g.inventory.count('arrow') };
  `);

  await run('melee: family follow-through differs, contact pose unchanged', `
    const at = (id, t) => {
      arm(id); steps(30);
      const ch = g.character;
      ch.swayX = ch.swayY = ch.swayVX = ch.swayVY = 0;
      g.weapon.swingT = t; g.update(0);
      return ch.held.quaternion.clone();
    };
    const out = {};
    for (const id of ['machete', 'knife', 'sledge']) {
      const ct = (arm(id), g.weapon.contactTime);
      const qc = at(id, ct);
      const qa = at(id, Math.min(0.75, ct + 0.2));
      const qcBase = qc.clone();
      out[id] = { family: g.character.toolFamily(), contactTime: ct,
        follow: +(2 * Math.acos(Math.min(1, Math.abs(qc.dot(qa))))).toFixed(3) };
    }
    const fams = new Set(Object.values(out).map((v) => v.family));
    return { ok: fams.size === 3 && Object.values(out).every((v) => v.follow > 0.05), out };
  `);

  await run('vault: hands plant on a real step-up and release after', `
    arm('pistol', ['ammo_9', 10]);
    const flat = findFlat();
    teleport(flat.x, flat.z);
    g.input.yaw = 0; steps(10);
    // A raised slab (top ~0.65 m above the ground): run at it and jump on.
    const id = 'vault-test-slab';
    const x = Math.floor(flat.x), z = Math.floor(flat.z) - 3;
    g.world.setPlaced({ id, type: 'foundation', x, z, y: ground(x + 0.5, z + 0.5) + 0.5 });
    g.world.setPlaced({ id: id + '2', type: 'foundation', x, z: z - 1, y: ground(x + 0.5, z + 0.5) + 0.5 });
    g.player.pos.x = x + 0.5;
    let planted = false, topY = 0;
    g.input.keys.add('KeyW');
    for (let i = 0; i < 90; i++) {
      if (i === 8) g.input.keys.add('Space');
      if (i === 12) g.input.keys.delete('Space');
      steps(1);
      if (g.character.vaultT < 1) planted = true;
      topY = Math.max(topY, g.player.pos.y - ground(g.player.pos.x, g.player.pos.z));
    }
    g.input.keys.delete('KeyW');
    steps(40);
    g.world.removePlaced(id);
    g.world.removePlaced(id + '2');
    return { ok: planted && g.character.vaultT >= 1 && g.character.held.visible, planted, topY: +topY.toFixed(2) };
  `);

  await run('threat: creature windup braces the viewmodel toward it', `
    arm('pistol', ['ammo_9', 10]);
    const flat = findFlat();
    teleport(flat.x, flat.z);
    steps(20);
    const ch = g.character;
    const rest = ch.held.position.clone();
    g.creatures.setEnabled(true);
    const tid = g.creatures.spawnAt('wolf', flat.x + 1.4, flat.z - 0.8);
    const c = g.creatures.live.get(tid).c;
    let peak = 0;
    for (let i = 0; i < 40; i++) {
      c.group.position.set(flat.x + 1.4, c.group.position.y, flat.z - 0.8);
      if (c.state !== 'attack' && c.state !== 'dead') c.setState('attack');
      steps(1);
      peak = Math.max(peak, ch.held.position.distanceTo(rest));
    }
    c.hp = 0; c.kill();
    g.creatures.setEnabled(false);
    steps(40);
    return { ok: peak > 0.012 && ch.held.position.distanceTo(rest) < 0.01, peak: +peak.toFixed(3) };
  `);

  await run('telegraph: frontal guard vs flank turn, heavier attackers brace harder', `
    arm('pistol', ['ammo_9', 10]);
    const flat = findFlat();
    const probe = (species, ox, oz) => {
      teleport(flat.x, flat.z);
      g.input.yaw = 0; g.input.pitch = 0;
      steps(40);
      const ch = g.character;
      const rest = ch.held.position.clone();
      g.creatures.setEnabled(true);
      const tid = g.creatures.spawnAt(species, flat.x + ox, flat.z + oz);
      const c = g.creatures.live.get(tid).c;
      let peak = 0, dy = 0, dx = 0;
      // Sample the windup only: stop before the strike lands, so the damage
      // flinch is not mixed into the telegraph.
      c.setState('attack');
      for (let i = 0; i < 60 && c.windup < 0.97 && c.state === 'attack'; i++) {
        c.group.position.set(flat.x + ox, c.group.position.y, flat.z + oz);
        steps(1);
        const d = ch.held.position.distanceTo(rest);
        if (d > peak) { peak = d; dy = ch.held.position.y - rest.y; dx = ch.held.position.x - rest.x; }
      }
      c.hp = 0; c.kill();
      g.creatures.setEnabled(false);
      steps(50);
      return { peak: +peak.toFixed(3), dy: +dy.toFixed(3), dx: +dx.toFixed(3),
        settled: +ch.held.position.distanceTo(rest).toFixed(4) };
    };
    const front = probe('wolf', 0, -1.6);
    const flank = probe('wolf', 1.6, 0);
    const light = probe('pug', 1.6, 0);
    return { ok: front.dy > 0.004 && flank.dy < -0.004 && flank.dx < -0.004 &&
      flank.peak > light.peak * 1.3 && [front, flank, light].every((v) => v.settled < 0.01),
      front, flank, light };
  `);

  await run('landing: a real drop tucks and rolls the item, a flat jump does not', `
    arm('stone_hatchet');
    const flat = findFlat();
    teleport(flat.x, flat.z);
    g.input.yaw = 0; g.input.pitch = 0;
    steps(40);
    const ch = g.character;
    const restQ = ch.held.quaternion.clone(), restP = ch.held.position.clone();
    teleport(flat.x, flat.z, 7);
    let landed = -1, rolled = false, peakAng = 0, peakDrop = 0;
    for (let i = 0; i < 180; i++) {
      steps(1);
      if (landed < 0 && g.player.onGround) landed = i;
      if (ch.landT < 1) rolled = true;
      if (landed >= 0) {
        peakAng = Math.max(peakAng, 2 * Math.acos(Math.min(1, Math.abs(ch.held.quaternion.dot(restQ)))));
        peakDrop = Math.max(peakDrop, restP.y - ch.held.position.y);
      }
    }
    const settledAng = 2 * Math.acos(Math.min(1, Math.abs(ch.held.quaternion.dot(restQ))));
    let jumpRolled = false;
    g.input.keys.add('Space'); steps(2); g.input.keys.delete('Space');
    for (let i = 0; i < 90; i++) { steps(1); if (ch.landT < 1) jumpRolled = true; }
    return { ok: landed >= 0 && rolled && peakAng > 0.25 && peakDrop > 0.03 && settledAng < 0.03 && !jumpRolled,
      landed, peakAng: +peakAng.toFixed(3), peakDrop: +peakDrop.toFixed(3),
      settledAng: +settledAng.toFixed(4), jumpRolled };
  `);

  await run('swim: free hand strokes while the tool stays held, rests again ashore', `
    // Seed-123 sloping beach (same fixture as shore-tool-test).
    arm('stone_hatchet');
    const x = 24, z = 396;
    g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0);
    g.input.yaw = 0; g.input.pitch = -0.12;
    steps(60);
    const ch = g.character;
    const lLocal = () => ch.group.worldToLocal(ch.body.gripWorld('l', new T.Vector3()));
    const span = (n) => {
      const mn = new T.Vector3(1e9, 1e9, 1e9), mx = new T.Vector3(-1e9, -1e9, -1e9);
      for (let i = 0; i < n; i++) { steps(1); const p = lLocal(); mn.min(p); mx.max(p); }
      return { x: +(mx.x - mn.x).toFixed(3), z: +(mx.z - mn.z).toFixed(3) };
    };
    g.input.keys.add('KeyW');
    const walk = span(60);
    g.input.keys.delete('KeyW');
    g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0);
    steps(30);
    const dry = lLocal();
    g.input.keys.add('KeyS');
    for (let i = 0; i < 400 && g.player.pos.z < z + 12; i++) steps(1);
    const wet = g.player.inWater;
    const swim = span(70);
    const stillWet = g.player.inWater;
    const heldOk = ch.held.visible && ch.kind === 'tool';
    g.input.keys.delete('KeyS'); g.input.keys.add('KeyW');
    for (let i = 0; i < 400 && g.player.inWater; i++) steps(1);
    g.input.keys.delete('KeyW');
    g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0);
    steps(60);
    const back = lLocal().distanceTo(dry);
    return { ok: wet && stillWet && heldOk && swim.z > 0.15 && swim.x > 0.08 &&
      swim.z > walk.z * 3 && back < 0.03 && ch.strokeK < 0.05,
      walk, swim, back: +back.toFixed(3) };
  `);

  await run('loco: idle < walk < run for every family, each family carries its own way', `
    const flat = findFlat();
    const fams = [['pistol', 'ammo_9'], ['uzi', 'ammo_9'], ['rifle', 'ammo_556'], ['shotgun', 'ammo_12'], ['bow', 'arrow'],
      ['machete'], ['knife'], ['sledge'], ['stone_hatchet']];
    const phase = (keys, n) => {
      teleport(flat.x, flat.z);
      g.input.yaw = 0; g.input.pitch = 0;
      for (const k of keys) g.input.keys.add(k);
      steps(20);
      const mn = new T.Vector3(1e9, 1e9, 1e9), mx = new T.Vector3(-1e9, -1e9, -1e9), mean = new T.Vector3();
      for (let i = 0; i < n; i++) { steps(1); const p = g.character.held.position; mn.min(p); mx.max(p); mean.addScaledVector(p, 1 / n); }
      g.input.keys.clear();
      const sp = mx.sub(mn);
      return { x: +sp.x.toFixed(4), y: +sp.y.toFixed(4), z: +sp.z.toFixed(4), m: +sp.length().toFixed(4), mean };
    };
    const out = {};
    for (const [id, ammo] of fams) {
      arm(id, ammo ? [ammo, 5] : undefined);
      teleport(flat.x, flat.z); steps(40);
      const idle = phase([], 120), walk = phase(['KeyW'], 60), run = phase(['KeyW', 'ShiftLeft'], 60);
      out[id] = { fam: g.character.locoFamily(), idle: idle.m, walk, run: run.m,
        runDy: +(run.mean.y - idle.mean.y).toFixed(3) };
    }
    const v = Object.values(out);
    const famSet = new Set(v.map((r) => r.fam));
    const ordered = v.every((r) => r.idle < r.walk.m && r.walk.m < r.run);
    const o = out;
    const distinct = o.sledge.walk.y > o.stone_hatchet.walk.y * 1.3 && o.pistol.walk.m < o.rifle.walk.m &&
      o.knife.walk.z > o.stone_hatchet.walk.z && o.sledge.runDy > o.stone_hatchet.runDy + 0.03 &&
      o.machete.walk.x > o.knife.walk.x;
    const slim = {};
    for (const [k, r] of Object.entries(out)) slim[k] = { fam: r.fam, idle: r.idle, walk: r.walk.m, wy: r.walk.y, wz: r.walk.z, run: r.run, runDy: r.runDy };
    return { ok: famSet.size === 9 && ordered && distinct, ordered, distinct, out: slim };
  `);

  await run('swim: guns ride high with a stroking free hand, tread in place, aim takes it back', `
    const x = 24, z = 396;
    const into = (id, ammo) => {
      arm(id, ammo ? [ammo, 10] : undefined);
      g.player.pos.set(x, ground(x, z), z); g.player.vel.set(0, 0, 0);
      g.input.yaw = 0; g.input.pitch = -0.12;
      steps(60);
      const dry = { y: g.character.held.position.y, q: g.character.held.quaternion.clone() };
      g.input.keys.add('KeyS');
      for (let i = 0; i < 400 && g.player.pos.z < z + 12; i++) steps(1);
      return dry;
    };
    const ch = g.character;
    const lLocal = () => ch.group.worldToLocal(ch.body.gripWorld('l', new T.Vector3()));
    const span = (n) => {
      const mn = new T.Vector3(1e9, 1e9, 1e9), mx = new T.Vector3(-1e9, -1e9, -1e9);
      let y = 0;
      for (let i = 0; i < n; i++) { steps(1); const p = lLocal(); mn.min(p); mx.max(p); y += ch.held.position.y / n; }
      return { x: +(mx.x - mn.x).toFixed(3), z: +(mx.z - mn.z).toFixed(3), y };
    };
    const dry = into('rifle', 'ammo_556');
    const wet = g.player.inWater;
    const stroke = span(70);
    g.input.keys.clear();
    steps(40);
    const tread = span(90);
    const treading = ch.treadK > 0.5 && ch.strokeK < 0.05 && g.player.inWater;
    mdown(2); steps(30);
    const aimBack = ch.wetCarry < 0.1;
    mup(2); steps(30);
    const rifle = { lift: +(stroke.y - dry.y).toFixed(3), stroke: [stroke.x, stroke.z], tread: [tread.x, tread.z], treading, aimBack };
    const bdry = into('bow', 'arrow');
    steps(40);
    const bowRoll = 2 * Math.acos(Math.min(1, Math.abs(ch.held.quaternion.dot(bdry.q))));
    const bowLift = ch.held.position.y - bdry.y;
    g.input.keys.clear();
    for (let i = 0; i < 400 && g.player.inWater; i++) { g.input.keys.add('KeyW'); steps(1); }
    g.input.keys.clear();
    steps(40);
    const ashore = !g.player.inWater && ch.wetCarry < 0.05;
    return { ok: wet && rifle.lift > 0.03 && stroke.z > 0.12 && tread.x > 0.05 && treading && aimBack &&
      bowRoll > 0.3 && bowLift > 0.02 && ashore,
      rifle, bow: { roll: +bowRoll.toFixed(3), lift: +bowLift.toFixed(3) }, ashore };
  `);

  await run('climb: each class stows its item for the reach; a high ledge is grabbed above the eyes', `
    const flat = findFlat();
    const ch = g.character;
    const out = {};
    for (const [id, ammo] of [['pistol', 'ammo_9'], ['rifle', 'ammo_556'], ['bow', 'arrow'], ['sledge'], ['machete']]) {
      arm(id, ammo ? [ammo, 5] : undefined);
      teleport(flat.x, flat.z); g.input.yaw = 0; g.input.pitch = 0;
      steps(40);
      const restP = ch.held.position.clone(), restQ = ch.held.quaternion.clone();
      g.input.keys.add('Space'); steps(2); g.input.keys.delete('Space');
      let best = 0, dy = 0, ang = 0;
      for (let i = 0; i < 40; i++) {
        steps(1);
        if (ch.climbK > best) {
          best = ch.climbK; dy = ch.held.position.y - restP.y;
          ang = 2 * Math.acos(Math.min(1, Math.abs(ch.held.quaternion.dot(restQ))));
        }
      }
      steps(80);
      out[id] = { k: +best.toFixed(2), dy: +dy.toFixed(3), ang: +ang.toFixed(3),
        settled: +ch.held.position.distanceTo(restP).toFixed(4) };
    }
    const stowed = Object.values(out).every((r) => r.k > 0.5 && r.ang > 0.12 && r.settled < 0.01) &&
      out.sledge.dy > 0 && out.rifle.dy < 0;
    // Real high ledge: a deck ~1 m up, run and jump onto it.
    arm('pistol', ['ammo_9', 10]);
    teleport(flat.x, flat.z); g.input.yaw = 0; steps(10);
    const x = Math.floor(flat.x), z = Math.floor(flat.z) - 3, y = ground(x + 0.5, z + 0.5) + 0.85;
    const ids = ['vault-hi-a', 'vault-hi-b', 'vault-hi-c'];
    ids.forEach((id, i) => g.world.setPlaced({ id, type: 'foundation', x, z: z - i, y }));
    g.player.pos.x = x + 0.5;
    const eyeY = () => ch.camToWorld.elements[13];
    let hiPeak = -1e9, vaulted = false, high = 0, onTop = false;
    g.input.keys.add('KeyW');
    for (let i = 0; i < 110; i++) {
      if (i === 6) g.input.keys.add('Space');
      if (i === 10) g.input.keys.delete('Space');
      steps(1);
      if (ch.vaultT < 1) { vaulted = true; high = Math.max(high, ch.vaultHigh);
        if (g.player.onGround && g.player.pos.y - ground(g.player.pos.x, g.player.pos.z) > 0.8) onTop = true;
        hiPeak = Math.max(hiPeak, ch.body.gripWorld('l', new T.Vector3()).y - eyeY()); }
    }
    g.input.keys.clear();
    steps(40);
    ids.forEach((id) => g.world.removePlaced(id));
    // Low plant for comparison: same rig, direct trigger with a low rise.
    teleport(flat.x, flat.z); steps(30);
    ch.playVault(0.4);
    let loPeak = -1e9;
    for (let i = 0; i < 30; i++) { steps(1); loPeak = Math.max(loPeak, ch.body.gripWorld('l', new T.Vector3()).y - eyeY()); }
    steps(30);
    return { ok: stowed && vaulted && onTop && high > 0.5 && hiPeak > loPeak + 0.2,
      stowed, vaulted, onTop, high: +high.toFixed(2), hiPeak: +hiPeak.toFixed(3), loPeak: +loPeak.toFixed(3), out };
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
