// GRIT damage model verification — headless puppeteer.
//
// Freezes the rAF game loop (shimmed requestAnimationFrame), drives
// g.update(1/60) manually, and validates the projectile damage layer:
//   - distance falloff (creatures only): full damage out to the weapon's
//     fullRange, then linear down to a 40% floor at max range (bullets and
//     arrows alike); objects/placed keep full damage at any distance
//   - headshots: a hit above the creature's shoulder line deals 2x
//   - sprint-to-fire: the first shot after starting a sprint is delayed
//     (~0.12 s; the semi-auto trigger edge is held back, not lost) and
//     shots while sprinting carry 1.5x spread (statistical cone test)
// and captures first-person screenshots (long-range shot, headshot blood).
//
// Damage is measured as the creature's HP delta around a single shot. The
// target is frozen every frame (a fast flee would carry it off the aim line
// during the bullet's flight), and spread is zeroed for the falloff tests so
// the bullet always hits the small distant target — the falloff math, not
// the cone, is under test there.
//
// Usage: node tools/damage-test.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-damage';

// Shared page-side helpers, prepended to every test body.
const H = `
window.__diag = window.__diag || [];
const SX = ctx.SX, SZ = ctx.SZ;
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
// The viewmodel sway is a damped spring pushed by the look delta (dYaw/dPitch).
// aimAtMuzzle aims from the CURRENT muzzle, which includes the sway offset, so
// the aim changes as the muzzle sways -> a new look delta -> the spring is
// re-pushed. That feedback loop keeps the muzzle from settling, and at long
// range a few cm of muzzle drift displaces the impact by metres (2 cm at 180 m
// is ~3.6 m, far beyond the 0.63 m hit sphere). The sway is a viewmodel effect,
// not part of the damage, so pin it to rest every frame: the muzzle stays put,
// the aim is stable, and the confirming/measured shots land where aimed.
const zeroSway = () => {
  const c = g.character;
  c.swayX = 0; c.swayY = 0; c.swayVX = 0; c.swayVY = 0;
};
const steps = (n) => { for (let i = 0; i < n; i++) { zeroSway(); g.update(DT); } };
const ground = (x, z) => g.world.heightAt(x, z);
const walkable = (x, z) => ground(x, z) > 12.5 && g.world.slopeAt(x, z) < 0.5;
const playerChunkKey = () => Math.floor(g.player.pos.x / 64) + ',' + Math.floor(g.player.pos.z / 64);
/** Test targets are synthetic scene props, not world fauna: pin their stream
 *  chunk to the player's so a standoff teleport cannot despawn them mid-search.
 *  (Leaving the target in its own chunk skipped 77 of 96 flats after steps(2)
 *  streamed it out, which left too few candidates for the 180 m line and
 *  poisoned the later 90 m and 12 m searches.) */
const pinTargets = () => {
  for (const [tid, l] of g.creatures.live) if (tid.startsWith('test_t_')) l.chunk = playerChunkKey();
};
const teleport = (x, z, off = 0) => {
  g.player.pos.set(x, ground(x, z) + off, z);
  g.player.vel.set(0, 0, 0);
  pinTargets(); // the target stays loaded at the new stand
};
const eyePos = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const muzzlePos = () => { const v = new T.Vector3(); g.character.muzzleWorld(v); return v; };
const aimAt = (tx, ty, tz) => {
  const eye = eyePos();
  const dx = tx - eye.x, dy = ty - eye.y, dz = tz - eye.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
/** Aim so the ray from the MUZZLE passes through (tx,ty,tz). The muzzle
 *  sits below and in front of the eye (more so for long barrels), so
 *  aiming the eye at the target would make the shot pass under it. */
const aimAtMuzzle = (tx, ty, tz) => {
  const o = muzzlePos();
  const e = eyePos();
  const dx = tx - o.x, dy = ty - o.y, dz = tz - o.z;
  const l = Math.hypot(dx, dy, dz) || 1;
  aimAt(e.x + (dx / l) * 500, e.y + (dy / l) * 500, e.z + (dz / l) * 500);
};
const clearKeys = () => { g.input.keys.clear(); g.input.harvestHeld = false; };
const canvas = document.querySelector('canvas');
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
// Flyers orbit the player's position (teleport re-centers them at orbit
// radius) and swimmers circle at depth — neither holds a standoff distance.
// Falloff/headshot tests need a target that stays where it is, so exclude
// the non-ground species (mirror src/game/creatures.ts — keep in sync).
const NO_GROUND = new Set(['bat', 'eagle', 'dragon', 'fish', 'piranha', 'whale']);
/** Reset the inventory to just the given items and select the weapon. */
const arm = (id, ammo) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  if (ammo) g.inventory.add(ammo[0], ammo[1]);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
/** Zero the held weapon's spread (save/restore) so distant shots are
 *  deterministic — the falloff math is what's under test, not the cone. */
const zeroSpread = () => { const s = g.weapon.stats; if (s) { s.__sp0 = s.spread; s.spread = 0; } };
const restoreSpread = () => { const s = g.weapon.stats; if (s && s.__sp0 !== undefined) { s.spread = s.__sp0; delete s.__sp0; } };
/** The kick is applied to the input BEFORE the shot dir is read, so a single
 *  shot lands ~0.4 m high at 90 m. Zero it for damage tests (the kick is a
 *  viewmodel effect, not part of the damage). */
const zeroKick = () => { if (!window.__kick0) window.__kick0 = g.weapon.onKick; g.weapon.onKick = () => {}; };
const restoreKick = () => { if (window.__kick0) g.weapon.onKick = window.__kick0; };
/** Wrap onImpact to record the last shot's { dist, range, damage, headshot geometry }. */
const lastShot = { dist: undefined, range: undefined, fullRange: undefined, damage: undefined, creature: false, cid: null, hy: undefined, cy: undefined, cr: undefined, ch: undefined, gun: undefined };
let impactCount = 0;
const origImpact = g.projectiles.onImpact;
g.projectiles.onImpact = (hit, shot, stick) => {
  impactCount++;
  lastShot.dist = shot.dist;
  lastShot.range = shot.range;
  lastShot.fullRange = shot.fullRange;
  lastShot.damage = shot.damage;
  lastShot.creature = !!(hit && hit.creature);
  lastShot.cid = hit && hit.creature ? hit.creature.id : null;
  lastShot.hy = hit ? hit.y : undefined;
  lastShot.cy = hit && hit.creature ? hit.creature.y : undefined;
  lastShot.cr = hit && hit.creature ? hit.creature.radius : undefined;
  lastShot.ch = hit && hit.creature ? hit.creature.height : undefined;
  lastShot.gun = shot.gun;
  origImpact(hit, shot, stick);
};
/** Park the target creature at a fixed point (frozen for the shot) and turn
 *  it to face the player, matching the live AI (the headshot region for
 *  front-headed species requires the hit to be forward of centre). */
const park = (id, home) => {
  const lv = g.creatures.live.get(id);
  if (lv && home) {
    lv.c.group.position.x = home.x;
    lv.c.group.position.z = home.z;
    lv.c.group.rotation.y = Math.atan2(g.player.pos.x - home.x, g.player.pos.z - home.z);
  }
};
/** Park every creature except targetId far away so a neighbor can't sit on
 *  the aim line. Call before each g.update in a shot loop. */
const parkOthers = (targetId) => {
  for (const l of g.creatures.live.values()) {
    if (l.c.id !== targetId) { const p = l.c.group.position; p.x = -9999; p.z = -9999; }
  }
};
/** The target's current frozen home (x, z). */
const freeze = (id) => {
  const lv = g.creatures.live.get(id);
  if (!lv) return null;
  const p = lv.c.group.position;
  return { x: p.x, z: p.z };
};
/** Fire one shot at the (frozen) target, wait for the impact, return the
 *  HP delta. The target and the other creatures are re-parked every frame
 *  during the bullet's flight. dy = vertical offset from the body centre to
 *  aim at (the aim's x/z are re-read from the CURRENT ref right before
 *  firing, so a creature that drifted off the verified clear line is re-aimed
 *  onto it instead of the bullet clipping terrain). */
const shootFrozen = (id, home, dy, aimFwd = 0) => {
  const ref0 = g.world.creatures.get(id);
  const hp0 = ref0 ? ref0.hp : 0;
  const c0 = impactCount;
  park(id, home); parkOthers(id);
  steps(1); // settle the ref at the parked position
  // aimFwd biases the aim point toward the creature's front, so a high shot
  // still enters the front of the sphere (the front-headshot region needs
  // the hit forward of centre, not a graze over the top).
  const aim = () => {
    const r = g.world.creatures.get(id);
    if (r) aimAtMuzzle(r.x + (r.fwdX ?? 0) * aimFwd, r.y + dy, r.z + (r.fwdZ ?? 0) * aimFwd);
  };
  // Semi-auto guns fire on the trigger EDGE, and the edge is lost if the fire
  // cooldown (fireT) is still active on that frame — holding the trigger does
  // NOT re-trigger. So re-press a fresh edge every frame (mdown/steps/mup).
  // The muzzle sways (a damped spring pushed by the aim's look-delta); re-aiming
  // every frame re-pushes the spring, so the muzzle never settles and the impact
  // drifts a few metres at long range. Instead: aim, let the spring settle,
  // re-aim from the settled muzzle, settle again, then fire WITHOUT re-aiming
  // (the muzzle is at rest, so the fixed aim is correct). The cooldown from
  // targetAt's confirming shot (up to the sniper's 1.1 s) is waited out here.
  aim();
  for (let i = 0; i < 30; i++) { park(id, home); parkOthers(id); steps(1); } // sway settles
  aim(); // re-aim from the settled muzzle (this re-pushes the spring)
  for (let i = 0; i < 30; i++) { park(id, home); parkOthers(id); steps(1); } // settle again
  const mag0 = g.weapon.mag;
  let fired = 0;
  while (g.weapon.mag === mag0 && fired++ < 120) {
    mdown(0);
    park(id, home); parkOthers(id);
    steps(1);
    mup(0);
  }
  let guard = 0;
  while (impactCount === c0 && guard++ < 120) { park(id, home); parkOthers(id); steps(1); }
  const ref1 = g.world.creatures.get(id);
  const hp1 = ref1 ? ref1.hp : 0;
  // A hit only counts if THIS shot produced a new impact on the target: a
  // stale lastShot from the confirming test shot used to read as "hit" while
  // the measured shot never fired (delta 0).
  const hitTarget = impactCount > c0 && lastShot.cid === id;
  return { hp0, hp1, delta: hp0 - hp1, dead: !ref1, hitCreature: hitTarget, dist: lastShot.dist, fired: fired <= 120 };
};
/** Find up to n flat, walkable spots. Terrain-only (height + slope are pure
 *  functions of coords+seed), so the result is deterministic and independent
 *  of chunk-streaming state. The old version also required the spot (and 10 m
 *  ahead / 15 m behind) to be object-free via objectsNear, but objectsNear only
 *  sees LOADED chunks: as the test teleports the player around, chunks around
 *  the spawn load/unload, so the object-free filter flaked (a spot that was
 *  clear at setup could be "occupied" later, and vice versa). The caller's
 *  raycast already verifies the aim line, so the object-free pre-filter was
 *  redundant and only rejected the spots that actually had clear long lines. */
const findFlats = (n) => {
  // Dense grid (2 m radial step, 24 angles) over the whole 300 m radius, then
  // a STRIDED sample of n spots. Filling the quota in grid order used to
  // return only the innermost rings (the first n spots sit within ~16 m of
  // spawn), which starved the long-standoff searches of varied target
  // positions. Striding spreads the n candidates across the full radius.
  const all = [];
  for (let r = 2; r <= 300; r += 2) {
    for (let a = 0; a < 24; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15) all.push({ x, z });
    }
  }
  if (all.length <= n) return all;
  const step = all.length / n;
  const out = [];
  for (let i = 0; i < n; i++) out.push(all[Math.floor(i * step)]);
  return out;
};
/** Spawn a grounded creature at a known (x, z) and return its id, or null.
 *  A live creature donates the constructor + species + proto. Its chunk is
 *  pinned to the player's (see pinTargets), so creature streaming never
 *  despawns it while the search or the shot moves the player away. */
const spawnTarget = (x, z, speciesId) => {
  let donor = null;
  for (const l of g.creatures.live.values()) {
    if (!NO_GROUND.has(l.c.species.id) && (!speciesId || l.c.species.id === speciesId)) { donor = l.c; break; }
  }
  let species = donor ? donor.species : null;
  let proto = donor ? g.creatures.protos.get(donor.species.id) : null;
  if (!donor && speciesId) {
    // No live creature of the requested species: build one from its species
    // def + proto (the constructor is the same Creature class for all).
    species = window.__species.find((s) => s.id === speciesId);
    proto = g.creatures.protos.get(speciesId);
    if (!species || !proto) return null;
    for (const l of g.creatures.live.values()) if (!NO_GROUND.has(l.c.species.id)) { donor = l.c; break; }
    if (!donor) return null;
  }
  if (!donor || !proto) return null;
  const id = 'test_t_' + Math.floor(Math.random() * 1e9);
  const c = new donor.constructor(id, species, proto, x, z, 123, () => {});
  c.hp = 999; // survive any number of test shots (delta = full damage)
  g.creatures.scene.add(c.group);
  g.creatures.live.set(id, { c, chunk: playerChunkKey() });
  return id;
};
/** Spawn a grounded creature on flat ground and find a clear standoff point
 *  at the given distance(s). Natural spawns rarely have a 110-180 m clear
 *  line (terrain blocks it), so the falloff tests place their own target.
 *  A candidate is accepted only when the BULLET path is proven: the world
 *  raycast from the muzzle (the exact collision the bullet flies) must have
 *  the target as its closest hit at the ACTUAL aim point, and a real test
 *  shot fired at that aim must land on the target. aimFrac is the aim point
 *  as a fraction of the target radius above/below centre: the falloff tests
 *  aim at -0.5 (shootFrozen's dy), the headshot/screenshot tests verify the
 *  centre line and then aim at or above it (higher = safer vs terrain).
 *  Returns { id, species, x, z, standoff } or null. maxShots bounds the
 *  confirming-shot budget (the sniper's slow 1.1 s cadence + reloads makes
 *  long-standoff searches burn shots, so the 180 m test passes a higher cap). */
const targetAt = (standoff, speciesId, aimFrac = -0.5, maxShots = 80) => {
  const standoffs = Array.isArray(standoff) ? standoff : [standoff];
  despawnTestTargets(); // stale targets could block the new line
  let testShots = 0; // bound the expensive phase (a fired test shot)
  const diag = { flats: 0, prefilter: 0, raycast: 0, testshot: 0, hit: 0, rayKinds: {} };
  for (const flat of findFlats(96)) {
    diag.flats++;
    const id = spawnTarget(flat.x, flat.z, speciesId);
    if (!id) continue;
    const home = { x: flat.x, z: flat.z };
    steps(2); // let the raycast ref populate
    const ref = g.world.creatures.get(id);
    if (!ref) { despawnTestTargets(); continue; }
    // Hold the test target at home and park every natural creature far away
    // for the whole search: as the test runs, neighbors wander into the aim
    // line (and the target's own AI drifts it), which made the raycast hit a
    // neighbor instead of the target and the candidate get rejected.
    park(id, home); parkOthers(id);
    for (const so of standoffs) {
      for (let k = 0; k < 24 && testShots < maxShots; k++) {
        const ang = (k / 24) * Math.PI * 2;
        const x = home.x + Math.cos(ang) * so, z = home.z + Math.sin(ang) * so;
        if (!walkable(x, z)) continue;
        if (g.world.objectsNear(x, z, 2).length !== 0) continue; // don't stand in a tree
        if (Math.abs(ground(x, z) - ground(home.x, home.z)) > 25) continue;
        // Cheap terrain pre-filter (1 m march, no objects): reject lines that
        // dip under a hill before paying for a teleport + full raycast. March
        // from the ACTUAL muzzle height (not the eye): the muzzle sits below
        // the eye for long barrels, so an eye-height line can clear a hill that
        // the lower muzzle line clips — that mismatch made the pre-filter pass
        // candidates the raycast gate then rejected (run18: 52 prefilter / 0
        // raycast). The muzzle height is the eye height minus the muzzle's
        // vertical offset below the eye (a few cm for hip-fire guns).
        const r0 = g.world.creatures.get(id);
        if (!r0) break;
        const eyeH = ground(x, z) + 1.6;
        const sx = x, sy = eyeH, sz = z;
        const dx0 = r0.x - sx, dy0 = r0.y + aimFrac * r0.radius - sy, dz0 = r0.z - sz;
        const l0 = Math.hypot(dx0, dy0, dz0) || 1;
        let blocked = false;
        for (let d = 1; d < l0 - 1; d += 1) {
          if (sy + (dy0 / l0) * d < g.world.heightAt(sx + (dx0 / l0) * d, sz + (dz0 / l0) * d)) { blocked = true; break; }
        }
        if (blocked) continue;
        diag.prefilter++;
        teleport(x, z);
        steps(1);
        park(id, home); parkOthers(id);
        const r2 = g.world.creatures.get(id);
        if (!r2) break;
        // Aim at the ACTUAL aim point (centre + aimFrac*radius) and verify
        // the muzzle line with the world raycast — the same collision the
        // bullet flies, so a pass means the bullet reaches the target.
        aimAtMuzzle(r2.x, r2.y + aimFrac * r2.radius, r2.z);
        steps(1);
        park(id, home); parkOthers(id);
        const o = muzzlePos();
        const d = new T.Vector3();
        g.input.viewDirection(d);
        const h = g.world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, so + 6);
        { const key = h ? (h.kind + (h.creature ? (h.creature.id === id ? ':target' : ':other') : '')) : 'null'; diag.rayKinds[key] = (diag.rayKinds[key] || 0) + 1; }
        if (!(h && h.kind === 'creature' && h.creature && h.creature.id === id)) continue;
        diag.raycast++;
        // Fire a real test shot at the same aim: the muzzle drifts a few cm
        // between the check frame and the firing frame, and only a landed
        // shot proves the path. The target's hp is 999, so the hit is free.
        const r3 = g.world.creatures.get(id);
        if (!r3) continue;
        testShots++;
        diag.testshot++;
        const c0 = impactCount;
        const mag0 = g.weapon.mag;
        // The muzzle sways (a damped spring pushed by the aim's look-delta).
        // Re-aiming every frame re-pushes the spring, so the muzzle never
        // settles and the impact drifts a few metres at long range. Instead:
        // aim once, let the spring settle (the muzzle returns to rest), re-aim
        // from the settled muzzle, then fire. Re-press a fresh trigger edge
        // each frame (semi-auto fires on the edge, lost if the cooldown is
        // active) until the shot fires.
        const aimPt = () => { const rr = g.world.creatures.get(id); if (rr) aimAtMuzzle(rr.x, rr.y + aimFrac * rr.radius, rr.z); };
        aimPt();
        for (let i = 0; i < 30; i++) { park(id, home); parkOthers(id); steps(1); } // sway settles
        aimPt(); // re-aim from the settled muzzle (this re-pushes the spring)
        for (let i = 0; i < 30; i++) { park(id, home); parkOthers(id); steps(1); } // settle again
        // Fire WITHOUT re-aiming: the muzzle is at rest, so the fixed aim
        // (from the settled muzzle) is correct, and no look-delta re-pushes
        // the spring mid-flight.
        let fired = 0;
        while (g.weapon.mag === mag0 && fired++ < 120) {
          mdown(0);
          park(id, home); parkOthers(id);
          steps(1);
          mup(0);
        }
        let guard = 0;
        while (impactCount === c0 && guard++ < 120) { park(id, home); parkOthers(id); steps(1); }
        if (impactCount > c0 && lastShot.cid === id) {
          diag.hit++;
          // Let the fireT cooldown expire so the caller's first shot fires on
          // its trigger frame instead of being held (and lost) behind it.
          for (let i = 0; i < 14; i++) steps(1);
          return { id, species: g.creatures.live.get(id).c.species.id, x, z, standoff: so };
        }
      }
    }
    despawnTestTargets();
  }
  if (window.__diag) window.__diag.push({ standoffs, aimFrac, maxShots, ...diag });
  return null;
};
/** Remove every spawned test target so it can't fill MAX_ACTIVE and starve
 *  later tests of natural creatures. */
const despawnTestTargets = () => {
  for (const [id, l] of g.creatures.live) {
    if (id.startsWith('test_t_')) { g.creatures.scene.remove(l.c.group); g.creatures.live.delete(id); }
  }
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
      detail = { ok: false, error: String(e).slice(0, 200), stack: (e.stack || '').split('\n').slice(0, 4).join(' | ') };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok, ...detail });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  // ---------------------------------------------------------------- setup
  const setup = await run('setup: lock + build 49 chunks', `
    g.input.locked = true;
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

  // ------------------------------------------------------------- protos
  await run('protos: all 21 species protos load', `
    return (async () => {
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= 21) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return { ok: n === 21, protos: n };
    })();
  `);

  // ------------------------------------------------------- distance falloff
  // Each test: full damage out to the weapon's fullRange, then linear to a
  // 40% floor at max range (creatures only). expected is computed from the
  // projectile reports, so the test checks both the dist plumbing and the
  // falloff math. On a pre-falloff build (no dist field) it falls back to
  // "delta equals base damage" — which is exactly what the old code did.
  // aimBelow: aim this fraction of the radius below the body center. The
  // pistol's muzzle sits close to the eye, so aiming below center keeps the
  // sphere entry point in the body region (no 2x headshot confound). The
  // sniper's long barrel puts the muzzle ~0.3 m below the eye line, so it
  // must aim at the center or the ray passes under the sphere.
  const falloff = async (name, weapon, ammo, standoff, minRadius, minHp, aimBelow, maxShots) => {
    const so = JSON.stringify(standoff);
    const ab = aimBelow === undefined ? 0.5 : aimBelow;
    const ms = maxShots ?? 80;
    return await run(name, `
      arm('${weapon}', ['${ammo}', 90]);
      zeroSpread(); zeroKick();
      // Verify the line to the SAME point shootFrozen aims at (-ab*radius):
      // the sniper aims at center (ab=0), so verifying the lower -0.5 line
      // (the old hardcode) rejected stands whose center line was clear.
      const r = targetAt(${so}, undefined, -${ab}, ${ms});
      if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear line at ${so} m' }; }
      const home = freeze(r.id);
      const refNow = g.world.creatures.get(r.id);
      if (!refNow) { restoreSpread(); restoreKick(); return { ok: false, detail: 'target despawned' }; }
      const res = shootFrozen(r.id, home, -refNow.radius * ${ab});
      restoreSpread(); restoreKick();
      const hasFalloff = typeof lastShot.dist === 'number';
      // Mirror the game's falloff (creatures only): full out to fullRange,
      // linear to a 40% floor at range. expected is computed from the ACTUAL
      // muzzle-to-impact distance the projectile reports.
      const full = hasFalloff ? (typeof lastShot.fullRange === 'number' && lastShot.fullRange > 0 ? lastShot.fullRange : lastShot.range * 0.4) : 0;
      const f = hasFalloff ? Math.min(1, (lastShot.dist - full) / (lastShot.range - full)) : 0;
      const expected = hasFalloff && typeof lastShot.damage === 'number' ? lastShot.damage * (lastShot.dist > full ? 1.0 - f * 0.6 : 1) : lastShot.damage;
      const num = (v, p) => (typeof v === 'number' && isFinite(v) ? +v.toFixed(p) : null);
      return {
        ok: res.hitCreature && typeof expected === 'number' && Math.abs(res.delta - expected) < 0.05,
        species: r.species, falloff: hasFalloff,
        dist: num(lastShot.dist, 1), range: lastShot.range, fullRange: num(full, 1),
        f: num(f, 3), base: lastShot.damage,
        expected: num(expected, 2), delta: num(res.delta, 2),
        hit: res.hitCreature,
        lastShot: { dist: lastShot.dist, range: lastShot.range, fullRange: lastShot.fullRange, damage: lastShot.damage, creature: lastShot.creature, hy: lastShot.hy, cy: lastShot.cy, cr: lastShot.cr },
        headshot: (typeof lastShot.hy === 'number' && typeof lastShot.cy === 'number' && typeof lastShot.ch === 'number') ? lastShot.hy > lastShot.cy + lastShot.ch * 0.25 : null,
        hy: num(lastShot.hy, 3), cy: num(lastShot.cy, 3), ch: lastShot.ch,
        hp: res.hp0 + '->' + res.hp1,
      };
    `);
  };

  await falloff('falloff: close range (20 m, pistol) deals full damage', 'pistol', 'ammo_9', 20, 0.3, 20);
  await falloff('falloff: mid range (90 m, pistol) scales damage linearly', 'pistol', 'ammo_9', [90, 95, 85, 100, 80], 0.3, 20);
  await falloff('falloff: near max range (110 m, pistol) floors near 40%', 'pistol', 'ammo_9', [110, 100, 115, 105, 95, 118], 0.3, 20, 0.5);
  // The 180 m line is the strictest: the muzzle sway (a damped spring pushed
  // by the aim's look-delta) displaces the impact a few metres at this range,
  // so most confirming shots miss and the search burns its budget. Give it a
  // higher shot cap so it can find a landing shot.
  await falloff('falloff: long range (180 m, sniper) scales damage linearly', 'sniper', 'ammo_556', [180, 170, 160], 0.3, 20, 0, 300);
  // Diagnostic: log the search counts for any targetAt that failed (so we can
  // see where the search is losing candidates: pre-filter, raycast gate, or
  // confirming shot).
  const diag = await page.evaluate(() => window.__diag || []);
  for (const d of diag) console.log('DIAG targetAt failed:', JSON.stringify(d));
  // Despawn the falloff test targets so they can't fill MAX_ACTIVE and
  // starve the later tests of natural creatures.
  await run('cleanup: despawn long-range test targets', `
    despawnTestTargets();
    steps(2);
    return { ok: true };
  `);

  // ------------------------------------------------------------- headshot
  // The head region is the top 25% of the creature's height (measured from
  // the body centre); a hit there deals the weapon's per-class multiplier
  // (pistol 1.3, SMG 1.4, rifle 1.5, shotgun 1.2, sniper 2.0). The aim
  // points are chosen so the ray-sphere entry point lands on the right side
  // of the head line: body at y - height*0.2, head at y + height*0.3. The
  // test asserts the ACTUAL entry point (lastShot.hy) is on the correct
  // side of the head line (cy + ch*0.25), so a regression that moves the
  // line back to the chest fails here.
  await run('headshot: pistol head is 1.3x (not flat 2x), body 1x, line in the head', `
    arm('pistol', ['ammo_9', 24]);
    zeroSpread(); zeroKick();
    // Skeleton: a 'top' head kind (top 25% of the silhouette), so the aim
    // points below are meaningful. Random species could be 'front' (head =
    // forward of centre + above the mid-line), which a +0.1*height "body"
    // shot already lands in.
    const r = targetAt(20, 'skeleton');
    if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear line at 20 m' }; }
    const home = freeze(r.id);
    // Set a known hp so the body shot (14) can't kill and the headshot (18.2)
    // is measurable regardless of damage the target took in earlier tests.
    const lv0 = g.creatures.live.get(r.id);
    if (lv0) lv0.c.hp = 60;
    steps(1);
    // Body shot first (keeps the target alive for the headshot). Aim just
    // above the body centre (still well below the head line at +0.25*height)
    // so the ray follows the centre line targetAt verified as clear.
    const refB = g.world.creatures.get(r.id);
    const body = shootFrozen(r.id, home, refB.height * 0.1);
    const bodyLine = lastShot.cy + lastShot.ch * 0.25;
    const bodyBelow = lastShot.hy < bodyLine;
    // Hold the target at home through the cooldown (passives flee when hit).
    for (let i = 0; i < 14; i++) { park(r.id, home); parkOthers(r.id); steps(1); }
    const ref1 = g.world.creatures.get(r.id);
    if (!ref1) { restoreSpread(); restoreKick(); return { ok: false, detail: 'body shot killed the target', body }; }
    const head = shootFrozen(r.id, home, ref1.height * 0.3);
    const headLine = lastShot.cy + lastShot.ch * 0.25;
    const headAbove = lastShot.hy > headLine;
    restoreSpread(); restoreKick();
    const bodyOk = body.hitCreature && bodyBelow && Math.abs(body.delta - 14) < 0.05;
    const headOk = head.hitCreature && headAbove && Math.abs(head.delta - 14 * 1.3) < 0.05;
    return {
      ok: bodyOk && headOk, species: r.species,
      bodyDelta: +body.delta.toFixed(2), headDelta: +head.delta.toFixed(2),
      bodyHp: body.hp0 + '->' + body.hp1, headHp: head.hp0 + '->' + head.hp1,
      headHy: lastShot.hy, headLine: +headLine.toFixed(3),
      bodyBelow, headAbove,
    };
  `);

  await run('headshot: sniper head is 2.0x (per-class multiplier, not the pistol 1.3)', `
    arm('sniper', ['ammo_556', 30]);
    zeroSpread(); zeroKick();
    // Aim at +0.3*height with NO forward bias: the skeleton is a 'top' head
    // kind (head = top 25% of the silhouette), so a forward bias is not just
    // unnecessary — at 0.6*radius it pushes the aim point OUTSIDE the hit
    // sphere (sqrt((0.6r)^2 + (0.3h)^2) > r), and the ray clips past it. The
    // bare +0.3*height point sits inside the sphere and above the +0.25*height
    // head line, so the entry point reads as a headshot.
    //
    // The muzzle sits ABOVE the head aim (the ray is shallow-downward), so a
    // terrain bump a few metres out can sit on the head line while the lower
    // confirming-shot line (aimFrac -0.5) passes under it. Verify the line to
    // the ACTUAL head aim: pass its radius fraction to targetAt so the search
    // only accepts a standoff whose head line is clear.
    const sp = window.__species.find((s) => s.id === 'skeleton');
    const headAimFrac = (sp.size * 0.3) / Math.max(0.25, sp.size * 0.35);
    const r = targetAt(20, 'skeleton', headAimFrac);
    if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear head line at 20 m' }; }
    const home = freeze(r.id);
    const lv0 = g.creatures.live.get(r.id);
    if (lv0) lv0.c.hp = 200;
    steps(1);
    const ref = g.world.creatures.get(r.id);
    const head = shootFrozen(r.id, home, ref.height * 0.3);
    const headLine = lastShot.cy + lastShot.ch * 0.25;
    const headAbove = lastShot.hy > headLine;
    restoreSpread(); restoreKick();
    const headOk = head.hitCreature && headAbove && Math.abs(head.delta - 40 * 2.0) < 0.05;
    return {
      ok: headOk, species: r.species,
      headDelta: +head.delta.toFixed(2), headHp: head.hp0 + '->' + head.hp1,
      headHy: lastShot.hy, headLine: +headLine.toFixed(3), headAbove,
    };
  `);

  // -------------------------------------------------------- sprint stagger
  await run('sprint stagger: first shot after sprinting is delayed ~0.12 s', `
    arm('pistol', ['ammo_9', 24]);
    const flat = findFlats(1)[0];
    if (!flat) return { ok: false, detail: 'no flat spot' };
    teleport(flat.x, flat.z);
    aimAt(flat.x + 20, ground(flat.x + 20, flat.z) + 1.5, flat.z);
    steps(2);
    const mag0 = g.weapon.mag;
    // Baseline: a standing shot fires on the trigger frame.
    mdown(0); steps(1); mup(0);
    const baseline = g.weapon.mag;
    steps(14); // wait out fireT (0.18 s)
    // Start sprinting: the stagger arms on this frame (0.12 s).
    clearKeys();
    key('KeyW', true); key('ShiftLeft', true);
    steps(1);
    // Pull the trigger during the stagger: the shot must be held back.
    mdown(0); steps(1); mup(0);
    const heldMag = g.weapon.mag;
    steps(2);
    const stillHeld = g.weapon.mag;
    // The stagger holds while the sprint continues (the gun is down);
    // stopping the sprint lets it decay, then the held shot fires.
    clearKeys();
    let firedFrame = -1;
    for (let f = 0; f < 12; f++) {
      steps(1);
      if (g.weapon.mag < stillHeld) { firedFrame = f + 1; break; }
    }
    const firedMag = g.weapon.mag;
    return {
      ok: baseline === mag0 - 1 && heldMag === mag0 - 1 && stillHeld === mag0 - 1 &&
          firedMag === mag0 - 2 && firedFrame >= 3 && firedFrame <= 9,
      mag0, baseline, heldMag, stillHeld, firedMag, firedFrame,
    };
  `);

  // -------------------------------------------------------- moving spread
  await run('moving spread: shots while walking carry 1.35x the cone', `
    arm('rifle', ['ammo_556', 60]);
    const flat = findFlats(1)[0];
    if (!flat) return { ok: false, detail: 'no flat spot' };
    teleport(flat.x, flat.z);
    // Face +Z: the spread is added in world x/y, and the pinned random
    // (a = PI) puts the whole perturbation along -X. Facing +X would make
    // it anti-parallel to the aim line and the measured angle ~0; facing
    // +-Z makes it perpendicular, so the angle equals the cone radius.
    aimAt(flat.x, ground(flat.x, flat.z + 30) + 2, flat.z + 30);
    steps(2);
    const dirs = [];
    const origShot = g.weapon.onShot;
    g.weapon.onShot = (shots) => {
      for (const s of shots) dirs.push(s.dir.clone());
      origShot(shots);
    };
    // Pin Math.random so both bursts draw the identical random sequence
    // (spread angle, radial draw, kick drift): the ratio then isolates the
    // 1.35x moving multiplier exactly instead of averaging cone noise.
    // (The 1.5x sprint multiplier is unreachable for guns: the sprint
    // stagger holds the trigger while the sprint is on, and the trigger
    // itself cancels the sprint - only the bow still fires while sprinting.)
    const origRandom = Math.random;
    Math.random = () => 0.5;
    // Fire 15 shots (mag 30, so no mid-burst auto-reload); record the angle
    // between each shot's dir and the post-kick view dir (the kick is applied
    // to the input before the shot dir is read, so the current viewDirection
    // IS the shot's base dir) — that angle is the spread. The walking burst
    // pins the player so the aim line stays put; vel still reads walk
    // speed, so moving stays true.
    const burst = (walk) => {
      const n0 = dirs.length;
      const out = [];
      clearKeys();
      g.weapon.bloom = 0; // normalize bloom so both bursts share a trajectory
      const px = g.player.pos.x, pz = g.player.pos.z;
      if (walk) {
        key('KeyW', true);
        for (let i = 0; i < 10; i++) { steps(1); g.player.pos.set(px, ground(px, pz), pz); }
      }
      mdown(0);
      while (dirs.length - n0 < 15) {
        const before = dirs.length;
        steps(1);
        if (dirs.length > before) {
          const d = new T.Vector3();
          g.input.viewDirection(d);
          out.push(dirs[dirs.length - 1].angleTo(d));
        }
        if (walk) g.player.pos.set(px, ground(px, pz), pz); // pin the player
      }
      mup(0);
      if (walk) key('KeyW', false);
      return out;
    };
    const stand = burst(false);
    steps(70); // let the bloom decay between bursts
    const walk = burst(true);
    Math.random = origRandom;
    g.weapon.onShot = origShot;
    clearKeys();
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    const mStand = mean(stand), mWalk = mean(walk);
    const ratio = mStand > 0 ? mWalk / mStand : 0;
    return {
      ok: ratio > 1.25 && ratio < 1.45,
      n: 15, stand: +mStand.toFixed(5), walk: +mWalk.toFixed(5), ratio: +ratio.toFixed(3),
    };
  `);

  // ---------------------------------------------------------- screenshots
  await run('shot: long-range shot at 90 m (screenshot)', `
    arm('pistol', ['ammo_9', 90]);
    zeroSpread(); zeroKick();
    const r = targetAt([90, 95, 85, 100, 80]);
    if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear line at ~90 m' }; }
    const home = freeze(r.id);
    parkOthers(r.id);
    const ref = g.world.creatures.get(r.id);
    aimAtMuzzle(ref.x, ref.y, ref.z);
    park(r.id, home);
    mdown(0); steps(1); mup(0);
    steps(2); // tracer mid-flight
    restoreSpread(); restoreKick();
    return { ok: true, species: r.species };
  `);
  await page.screenshot({ path: OUT + '-far.png' });

  await run('shot: headshot with blood (screenshot)', `
    arm('pistol', ['ammo_9', 90]);
    zeroSpread(); zeroKick();
    const r = targetAt(12);
    if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear line at 12 m' }; }
    const home = freeze(r.id);
    const res = shootFrozen(r.id, home, g.world.creatures.get(r.id).height * 0.3);
    restoreSpread(); restoreKick();
    steps(3); // blood burst still visible
    return { ok: res.hitCreature, species: r.species, delta: +res.delta.toFixed(1) };
  `);
  await page.screenshot({ path: OUT + '-headshot.png' });

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  const passed = results.filter((r) => r.ok).length;
  console.log('\n' + passed + '/' + results.length + ' passed');
  await browser.close();
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
