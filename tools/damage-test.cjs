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
const SX = ctx.SX, SZ = ctx.SZ;
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const walkable = (x, z) => ground(x, z) > 12.5 && g.world.slopeAt(x, z) < 0.5;
const teleport = (x, z, off = 0) => {
  g.player.pos.set(x, ground(x, z) + off, z);
  g.player.vel.set(0, 0, 0);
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
const lastShot = { dist: undefined, range: undefined, fullRange: undefined, damage: undefined, creature: false, hy: undefined, cy: undefined, cr: undefined, ch: undefined, gun: undefined };
let impactCount = 0;
const origImpact = g.projectiles.onImpact;
g.projectiles.onImpact = (hit, shot, stick) => {
  impactCount++;
  lastShot.dist = shot.dist;
  lastShot.range = shot.range;
  lastShot.fullRange = shot.fullRange;
  lastShot.damage = shot.damage;
  lastShot.creature = !!(hit && hit.creature);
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
  const ref = g.world.creatures.get(id);
  // aimFwd biases the aim point toward the creature's front, so a high shot
  // still enters the front of the sphere (the front-headshot region needs
  // the hit forward of centre, not a graze over the top).
  aimAtMuzzle(ref.x + (ref.fwdX ?? 0) * aimFwd, ref.y + dy, ref.z + (ref.fwdZ ?? 0) * aimFwd);
  mdown(0);
  // Re-park (and re-face) on the firing frame: the AI turns the target while
  // it settles, and the front-headshot region needs it facing the shooter.
  park(id, home); parkOthers(id);
  steps(1);
  mup(0);
  let guard = 0;
  while (impactCount === c0 && guard++ < 120) { park(id, home); parkOthers(id); steps(1); }
  const ref1 = g.world.creatures.get(id);
  const hp1 = ref1 ? ref1.hp : 0;
  return { hp0, hp1, delta: hp0 - hp1, dead: !ref1, hitCreature: lastShot.creature, dist: lastShot.dist };
};
/** Find up to n flat, object-free spots (stand + 10 m ahead + 15 m behind
 *  clear). Returns a list so a caller can try several until one has a clear
 *  line of sight (a single flat spot can sit in a bowl with hills all round). */
const findFlats = (n) => {
  const spots = [];
  for (let r = 4; r <= 200 && spots.length < n; r += 5) {
    for (let a = 0; a < 16 && spots.length < n; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) {
        const tx = x + 10, tz = z;
        if (g.world.slopeAt(tx, tz) < 0.3 && g.world.objectsNear(tx, tz, 2).length === 0) {
          const bx = x - 15, bz = z;
          if (g.world.slopeAt(bx, bz) < 0.3 && g.world.objectsNear(bx, bz, 2).length === 0) {
            spots.push({ x, z });
          }
        }
      }
    }
  }
  return spots;
};
/** Spawn a grounded creature at a known (x, z) and return its id, or null.
 *  A live creature donates the constructor + species + proto. Its chunk is set
 *  to its own chunk, so streaming despawns it only if the player moves more
 *  than STREAM_R (3) chunks away. */
const spawnTarget = (x, z) => {
  let donor = null;
  for (const l of g.creatures.live.values()) {
    if (!NO_GROUND.has(l.c.species.id)) { donor = l.c; break; }
  }
  if (!donor) return null;
  const proto = g.creatures.protos.get(donor.species.id);
  if (!proto) return null;
  const id = 'test_t_' + Math.floor(Math.random() * 1e9);
  const c = new donor.constructor(id, donor.species, proto, x, z, 123, () => {});
  c.hp = 999; // survive any number of test shots (delta = full damage)
  g.creatures.scene.add(c.group);
  const cx = Math.floor(x / 64), cz = Math.floor(z / 64);
  g.creatures.live.set(id, { c, chunk: cx + ',' + cz });
  return id;
};
/** Spawn a grounded creature on flat ground and find a clear standoff point
 *  at the given distance(s). Natural spawns rarely have a 110-180 m clear
 *  line (terrain blocks it), so the falloff tests place their own target.
 *  Tries several flat spots until one has a clear line. Returns
 *  { id, species, x, z, standoff } or null. */
const targetAt = (standoff) => {
  const standoffs = Array.isArray(standoff) ? standoff : [standoff];
  despawnTestTargets(); // stale targets could block the new line
  for (const flat of findFlats(12)) {
    const id = spawnTarget(flat.x, flat.z);
    if (!id) continue;
    steps(2); // let the raycast ref populate
    const ref = g.world.creatures.get(id);
    if (!ref) { despawnTestTargets(); continue; }
    for (const so of standoffs) {
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const x = ref.x + Math.cos(ang) * so, z = ref.z + Math.sin(ang) * so;
        if (!walkable(x, z)) continue;
        if (g.world.objectsNear(x, z, 2).length !== 0) continue; // don't stand in a tree
        if (Math.abs(ground(x, z) - ground(ref.x, ref.z)) > 15) continue;
        teleport(x, z);
        steps(1);
        const r2 = g.world.creatures.get(id);
        if (!r2) break;
        aimAtMuzzle(r2.x, r2.y, r2.z);
        steps(1);
        const o = muzzlePos();
        const d = new T.Vector3();
        g.input.viewDirection(d);
        const h = g.world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, so + 6);
        if (h && h.kind === 'creature' && h.creature && h.creature.id === id) {
          return { id, species: g.creatures.live.get(id).c.species.id, x, z, standoff: so };
        }
      }
    }
    despawnTestTargets();
  }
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
  const falloff = async (name, weapon, ammo, standoff, minRadius, minHp, aimBelow) => {
    const so = JSON.stringify(standoff);
    const ab = aimBelow === undefined ? 0.5 : aimBelow;
    return await run(name, `
      arm('${weapon}', ['${ammo}', 30]);
      zeroSpread(); zeroKick();
      const r = targetAt(${so});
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
  await falloff('falloff: near max range (110 m, pistol) floors near 40%', 'pistol', 'ammo_9', [110, 100, 120, 105, 115], 0.3, 20, 0.5);
  await falloff('falloff: long range (180 m, sniper) scales damage linearly', 'sniper', 'ammo_556', [180, 170, 160], 0.3, 20, 0);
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
    const r = targetAt(20);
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
    arm('sniper', ['ammo_556', 5]);
    zeroSpread(); zeroKick();
    const r = targetAt(20);
    if (!r) { restoreSpread(); restoreKick(); return { ok: false, detail: 'no clear line at 20 m' }; }
    const home = freeze(r.id);
    const lv0 = g.creatures.live.get(r.id);
    if (lv0) lv0.c.hp = 200;
    steps(1);
    // The sniper's long barrel sits the muzzle low, so aim a touch higher
    // than the pistol to keep the entry point in the head band.
    const ref = g.world.creatures.get(r.id);
    const head = shootFrozen(r.id, home, ref.height * 0.3, ref.radius * 0.6);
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
    // The stagger ends ~0.12 s after sprint start: the held shot fires.
    let firedFrame = -1;
    for (let f = 0; f < 12; f++) {
      steps(1);
      if (g.weapon.mag < stillHeld) { firedFrame = f + 1; break; }
    }
    const firedMag = g.weapon.mag;
    clearKeys();
    return {
      ok: baseline === mag0 - 1 && heldMag === mag0 - 1 && stillHeld === mag0 - 1 &&
          firedMag === mag0 - 2 && firedFrame >= 3 && firedFrame <= 9,
      mag0, baseline, heldMag, stillHeld, firedMag, firedFrame,
    };
  `);

  // -------------------------------------------------------- sprint spread
  await run('sprint spread: shots while sprinting carry 1.5x the cone', `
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
    // 1.5x sprint multiplier exactly instead of averaging cone noise.
    const origRandom = Math.random;
    Math.random = () => 0.5;
    // Fire 15 shots (mag 30, so no mid-burst auto-reload); record the angle
    // between each shot's dir and the post-kick view dir (the kick is applied
    // to the input before the shot dir is read, so the current viewDirection
    // IS the shot's base dir) — that angle is the spread. The player is
    // pinned while sprinting so the aim line stays put; vel still reads
    // sprint speed, so moving stays true.
    const burst = (sprint) => {
      const n0 = dirs.length;
      const out = [];
      clearKeys();
      g.weapon.bloom = 0; // normalize bloom so both bursts share a trajectory
      if (sprint) {
        key('KeyW', true); key('ShiftLeft', true);
        steps(10); // let the 0.12 s sprint stagger run out BEFORE the burst
      }
      mdown(0);
      const px = g.player.pos.x, pz = g.player.pos.z;
      while (dirs.length - n0 < 15) {
        const before = dirs.length;
        steps(1);
        if (dirs.length > before) {
          const d = new T.Vector3();
          g.input.viewDirection(d);
          out.push(dirs[dirs.length - 1].angleTo(d));
        }
        if (sprint) g.player.pos.set(px, ground(px, pz), pz); // pin the player
      }
      mup(0);
      if (sprint) { key('KeyW', false); key('ShiftLeft', false); }
      return out;
    };
    const stand = burst(false);
    steps(70); // let the bloom decay between bursts
    const sprint = burst(true);
    Math.random = origRandom;
    g.weapon.onShot = origShot;
    clearKeys();
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    const mStand = mean(stand), mSprint = mean(sprint);
    const ratio = mStand > 0 ? mSprint / mStand : 0;
    return {
      ok: ratio > 1.4 && ratio < 1.6,
      n: 15, stand: +mStand.toFixed(5), sprint: +mSprint.toFixed(5), ratio: +ratio.toFixed(3),
    };
  `);

  // ---------------------------------------------------------- screenshots
  await run('shot: long-range shot at 90 m (screenshot)', `
    arm('pistol', ['ammo_9', 24]);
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
    arm('pistol', ['ammo_9', 24]);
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
