// GRIT creature layer (fauna, roadmap 1.6) verification — headless puppeteer.
//
// Freezes the rAF game loop (shimmed requestAnimationFrame), drives
// g.update(1/60) manually, and validates the creature system:
//   - all species protos load (GLB + clips)
//   - chunk-scoped spawns appear around the player and animate
//   - world raycast hits a creature sphere; HUD target readout shows
//     name + hp/maxHp
//   - a pistol shot damages a creature by exactly its damage value
//   - killing a creature rolls the drop table into the inventory
//   - a tool swing (melee) hits a creature for its damage
//   - a creature attack damages the player + fires the damage flash
//   - a gunshot noise event alerts a creature that cannot see the player
// and captures a first-person screenshot of a creature in the world.
//
// Creature refs in g.world.creatures are REWRITTEN every frame, so tests
// always re-fetch the live ref by id before aiming or asserting.
//
// Usage: node tools/creature-test.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-creature';

// Shared page-side helpers, prepended to every test body.
const H = `
const SX = ctx.SX, SZ = ctx.SZ;
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
// Species tables (mirror src/game/creatures.ts — keep in sync).
const GROUND = new Set(['chick','pug','bird','pig','sheep','cow','horse','dog','cat','redfox','slime','zebra','llama','wolf','skeleton']);
const AGGRESSIVE = new Set(['dog','cat','redfox','slime','wolf','skeleton']);
const PASSIVE = new Set(['chick','pug','bird','pig','sheep','cow','horse','zebra','llama']);
// Daytime sight radius per species (nocturnal = 0.4 * aggro).
const SIGHT = { chick: 6, pug: 6, bird: 5, fish: 0, pig: 8, sheep: 8, cow: 10, horse: 10,
  dog: 12, cat: 4, redfox: 12, bat: 5.6, slime: 10, piranha: 6, zebra: 10, llama: 10,
  wolf: 22, eagle: 25, skeleton: 20, whale: 18, dragon: 40 };
// Creature attack damage (player-hit test).
const CDMG = { chick: 2, pug: 3, bird: 2, pig: 4, sheep: 4, cow: 8, horse: 8, dog: 6,
  cat: 5, redfox: 5, slime: 7, zebra: 8, llama: 6, wolf: 12, skeleton: 14 };
// Minimum guaranteed drops per species (kill test).
const DROPS = {
  chick: { meat: 1, feather: 1 }, pug: { meat: 1, hide: 1 }, bird: { meat: 1, feather: 1 },
  cat: { meat: 1, hide: 1 }, redfox: { meat: 1, hide: 1 }, pig: { meat: 2, hide: 1 },
  sheep: { meat: 2, hide: 1 }, dog: { meat: 2, hide: 1, bone: 1 }, slime: { slime_gel: 2 },
  llama: { meat: 2, hide: 1 }, cow: { meat: 3, hide: 1, bone: 1 },
  horse: { meat: 3, hide: 1, bone: 1 }, zebra: { meat: 3, hide: 1, bone: 1 },
};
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
const canvas = document.querySelector('canvas');
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
/** Park every creature except targetId at a fixed far point (absolute, not a
 *  relative offset — a relative += can move a creature that is ~200 m away in
 *  the opposite direction back toward the player). Call before each g.update
 *  in a loop that aims at the target, so the crosshair ray can't hit a
 *  neighbor that happens to sit near the target. */
const parkOthers = (targetId) => {
  for (const l of g.creatures.live.values()) {
    if (l.c.id !== targetId) { const p = l.c.group.position; p.x = -9999; p.z = -9999; }
  }
};
/** Species with a guaranteed drop table (kill test). */
const DROPPABLE = new Set(Object.keys(DROPS));
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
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
/** One semi-auto trigger pull: press, fire, release, wait out the cooldown. */
const fireSemi = (cool = 12) => { mdown(0); steps(1); mup(0); steps(cool); };
/**
 * Pick a live creature matching opts, teleport the player to a standoff
 * point with a verified clear line of sight, aim at it.
 * opts: { species?: Set, minRadius, maxRadius, standoff, states?: Set, maxDist,
 *         muzzle?: boolean }  — muzzle: verify LOS from the gun muzzle
 *         (the bullet's origin), not the eye.
 * Returns { id, ref, species, state, x, z } or null.
 */
const findCreature = (opts) => {
  const cands = g.creatures.list()
    .filter((c) => c.hp > 0)
    .filter((c) => !opts.species || opts.species.has(c.species))
    .filter((c) => {
      const r = g.world.creatures.get(c.id);
      return r && r.radius >= (opts.minRadius ?? 0.3) &&
        (opts.maxRadius === undefined || r.radius <= opts.maxRadius);
    })
    .filter((c) => !opts.states || opts.states.has(c.state))
    .filter((c) => {
      const r = g.world.creatures.get(c.id);
      return dist(r.x, r.z, g.player.pos.x, g.player.pos.z) <= (opts.maxDist ?? 150);
    })
    .sort((a, b) => {
      const ra = g.world.creatures.get(a.id), rb = g.world.creatures.get(b.id);
      return dist(ra.x, ra.z, g.player.pos.x, g.player.pos.z) -
        dist(rb.x, rb.z, g.player.pos.x, g.player.pos.z);
    });
  for (const c of cands) {
    const r = g.world.creatures.get(c.id);
    // Stand off along the creature -> player line (stay on our side).
    const ang = Math.atan2(g.player.pos.z - r.z, g.player.pos.x - r.x);
    const x = r.x + Math.cos(ang) * opts.standoff, z = r.z + Math.sin(ang) * opts.standoff;
    if (!walkable(x, z)) continue;
    teleport(x, z);
    steps(1);
    const r2 = g.world.creatures.get(c.id);
    if (!r2) continue;
    aimAt(r2.x, r2.y, r2.z);
    steps(1);
    const o = opts.muzzle ? muzzlePos() : eyePos();
    const d = new T.Vector3();
    g.input.viewDirection(d);
    const h = g.world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, opts.standoff + 6);
    if (h && h.kind === 'creature' && h.creature && h.creature.id === c.id) {
      return { id: c.id, ref: r2, species: c.species, state: c.state, x, z };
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
  await run('protos: all species protos load', `
    return (async () => {
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return { ok: n === want, protos: n, want };
    })();
  `);

  // The bat GLB ships with baseColorFactor alpha 0 (alphaMode MASK); the loader
  // turns that into an invisible material. Regression: every bat mesh must be
  // opaque after the proto material fix.
  await run('protos: bat material is opaque (alpha-0 GLB fix)', `
    const p = g.creatures.protos.get('bat');
    if (!p) return { ok: false, detail: 'bat proto not loaded' };
    let n = 0, opaque = 0;
    const mats = [];
    p.group.traverse((o) => {
      if (o.isMesh) {
        n++;
        const m = o.material;
        mats.push({ name: m.name, opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest, colorA: m.color ? m.color.a : null });
        if (!m.transparent && m.opacity >= 0.9) opaque++;
      }
    });
    return { ok: n > 0 && opaque === n, meshes: n, opaque, mats: opaque === n ? undefined : mats };
  `);

  // -------------------------------------------------------------- spawn
  await run('spawn: creatures appear around the player and animate', `
    let n = 0;
    for (let i = 0; i < 600 && n === 0; i++) {
      g.update(DT);
      n = g.creatures.list().length;
    }
    if (n === 0) return { ok: false, detail: 'no creatures spawned in 10 s' };
    const pos0 = {};
    for (const c of g.creatures.list()) {
      const r = g.world.creatures.get(c.id);
      if (r) pos0[c.id] = { x: r.x, z: r.z };
    }
    steps(360); // 6 s: idle -> wander kicks in, flyers/water always move
    let moved = 0, alive = 0, maxD = 0;
    const states = {};
    for (const c of g.creatures.list()) {
      states[c.state] = (states[c.state] || 0) + 1;
      const r = g.world.creatures.get(c.id);
      if (!r) continue;
      alive++;
      maxD = Math.max(maxD, dist(r.x, r.z, g.player.pos.x, g.player.pos.z));
      const p0 = pos0[c.id];
      if (p0 && dist(p0.x, p0.z, r.x, r.z) > 0.05) moved++;
    }
    return { ok: alive > 0 && moved >= 1,
      spawned: n, alive, moved, maxDist: Math.round(maxD), states };
  `);

  // Flyers used to hover at an ABSOLUTE altitude band (eagle 15-25, bat 4-8)
  // regardless of terrain, so wherever the ground rose above the band they
  // spawned underground. Regression: no creature's body centre may sit more
  // than 1.5 m below the terrain at its own x/z (swimmers sit above the bed).
  await run('spawn: no creature is underground (flyers are terrain-relative)', `
    let worst = 0, worstName = null, checked = 0;
    for (const c of g.creatures.list()) {
      const r = g.world.creatures.get(c.id);
      if (!r) continue;
      checked++;
      const below = ground(r.x, r.z) - r.y;
      if (below > worst) { worst = below; worstName = r.name; }
    }
    return { ok: checked > 0 && worst < 1.5, checked, worstBelow: +worst.toFixed(2), worstName };
  `);

  // ----------------------------------------------------------- raycast
  await run('raycast: crosshair on a creature -> target readout (name + hp/maxHp)', `
    // Retry: under load the local fauna streams in late and wandering
    // creatures shift their line of sight, so a clear shot may take a beat.
    let r = null;
    for (let attempt = 0; attempt < 6 && !r; attempt++) {
      r = findCreature({ minRadius: 0.3, standoff: 4, maxDist: 60 });
      if (!r) steps(90);
    }
    if (!r) return { ok: false, detail: 'no creature with a clear line' };
    steps(1);
    const hit = g.interact.hit;
    const target = g.interact.target;
    const el = document.querySelector('#target');
    return {
      ok: !!hit && hit.kind === 'creature' && hit.creature.id === r.id &&
        !!target && !!target.name && target.maxHp > 0 && target.hp <= target.maxHp &&
        el.style.display === 'block' && el.textContent.includes(target.name),
      species: r.species, state: r.state,
      hitKind: hit && hit.kind,
      target: target && { name: target.name, hp: target.hp, maxHp: target.maxHp },
      hud: el.textContent,
    };
  `);

  // ---------------------------------------------------------- shooting
  await run('shooting: pistol shot damages a passive creature by exactly 14', `
    arm('pistol', ['ammo_9', 24]);
    // Prefer a passive (stays put), but fall back to any creature with a
    // clear muzzle line — the re-baseline below handles a moving target.
    let r = findCreature({ species: PASSIVE, minRadius: 0.3, standoff: 11, maxDist: 150, muzzle: true });
    if (!r) r = findCreature({ minRadius: 0.3, standoff: 11, maxDist: 150, muzzle: true });
    if (!r) return { ok: false, detail: 'no creature with a clear muzzle line at 11 m' };
    let hp0 = r.ref.hp;
    if (hp0 <= 14) return { ok: false, detail: 'creature already low hp ' + hp0 };
    let hp1 = 0, shots = 0;
    for (let i = 0; i < 3; i++) {
      const ref = g.world.creatures.get(r.id);
      if (!ref) break;
      aimAt(ref.x, ref.y, ref.z);
      steps(1);
      fireSemi(12);
      shots++;
      hp1 = g.world.creatures.get(r.id) ? g.world.creatures.get(r.id).hp : 0;
      if (hp1 === hp0 - 14) break;
      hp0 = hp1; // re-baseline if the spread missed
    }
    return { ok: hp1 === hp0 - 14, species: r.species, hp0, hp1, delta: hp0 - hp1, shots };
  `);

  // -------------------------------------------------------- kill + drops
  await run('kill: shooting a creature to death drops its loot into the inventory', `
    arm('pistol', ['ammo_9', 40]);
    // Prefer big passives (pig/sheep: radius >= 0.5, hp 30-35). The fallback
    // is restricted to species that have a guaranteed drop table — an eagle
    // or skeleton has no entry and the loot assertion can't run.
    let r = findCreature({ species: PASSIVE, minRadius: 0.5, standoff: 11, maxDist: 150, muzzle: true });
    if (!r) r = findCreature({ species: DROPPABLE, minRadius: 0.4, standoff: 11, maxDist: 150, muzzle: true });
    if (!r) return { ok: false, detail: 'no droppable creature with a clear muzzle line at 11 m' };
    const sp = r.species;
    const need = DROPS[sp];
    if (!need) return { ok: false, detail: 'no drop table for ' + sp };
    const before = {};
    for (const it of Object.keys(need)) before[it] = g.inventory.count(it);
    let ref = g.world.creatures.get(r.id);
    let shots = 0;
    // Freeze the target's position every frame (not just between shots):
    // passives run when hit, and a fast flee (zebra 5.5 m/s) carries it off
    // the aim line during the bullet's flight, so the pistol misses.
    const home = { x: ref.x, z: ref.z };
    const park = () => { const lv = g.creatures.live.get(r.id); if (lv) { lv.c.group.position.x = home.x; lv.c.group.position.z = home.z; } };
    while (ref && ref.hp > 0 && shots < 20) {
      if (g.weapon.reloading) { steps(100); continue; }
      aimAt(ref.x, ref.y, ref.z);
      park();
      mdown(0);
      steps(1); // the shot fires with the target held at home
      mup(0);
      for (let f = 0; f < 10 && ref && ref.hp > 0; f++) { park(); steps(1); ref = g.world.creatures.get(r.id); }
      shots++;
      park();
      ref = g.world.creatures.get(r.id);
    }
    const dead = !g.world.creatures.get(r.id);
    const got = {};
    for (const it of Object.keys(need)) got[it] = g.inventory.count(it) - before[it];
    const dropsOk = Object.keys(need).every((it) => got[it] >= need[it]);
    return { ok: dead && dropsOk, species: sp, shots, dead, need, got };
  `);

  // -------------------------------------------------------------- melee
  await run('melee: stone hatchet swing hits a creature for 8', `
    arm('stone_hatchet');
    let r = findCreature({ species: AGGRESSIVE, minRadius: 0.25, standoff: 1.8, maxDist: 150 });
    let forced = false;
    if (!r) {
      r = findCreature({ minRadius: 0.25, standoff: 1.8, maxDist: 150 });
      if (!r) return { ok: false, detail: 'no creature with a clear line at 1.8 m' };
      // Passive fallback: hold it in the attack lunge (slow, stays on aim line).
      const live = g.creatures.live.get(r.id);
      if (live && live.c.state !== 'attack') {
        live.c.state = 'attack';
        forced = true;
      }
    }
    // Re-park every OTHER creature at a fixed far point before each update:
    // the crosshair ray can hit a different creature that happens to sit near
    // the target (or that spawns during the settle), and the swing would then
    // damage that one instead (the target's HP stays full). A relative offset
    // is not enough — a creature ~200 m out in the opposite direction would be
    // moved back toward the player — so park at an absolute far point and do
    // it every frame, not once.
    parkOthers(r.id);
    for (let i = 0; i < 60; i++) { parkOthers(r.id); steps(1); } // settle into alert/pursue/attack
    const live = g.creatures.live.get(r.id);
    if (!live) return { ok: false, detail: 'creature despawned' };
    // If it cannot see the player (facing away at the teleport) it idles and
    // may wander out of reach mid-swing; force the lunge so the distance only
    // shrinks during the swing.
    if (!['alert', 'pursue', 'attack'].includes(live.c.state)) { live.c.state = 'attack'; forced = true; }
    // Wait for it to close into melee range: in alert/pursue/attack the
    // distance only shrinks (or holds), so once inside 1.5 m the swing
    // midpoint is guaranteed within reach (2.0 + 0.3).
    let ref = g.world.creatures.get(r.id);
    for (let i = 0; i < 300; i++) {
      parkOthers(r.id);
      steps(1);
      ref = g.world.creatures.get(r.id);
      if (!ref) return { ok: false, detail: 'creature despawned' };
      const d = Math.hypot(ref.x - g.player.pos.x, ref.z - g.player.pos.z);
      if (d < 1.5) break;
    }
    if (!ref) return { ok: false, detail: 'creature despawned' };
    aimAt(ref.x, ref.y, ref.z);
    parkOthers(r.id);
    steps(1);
    if (g.interact.hit.kind !== 'creature' || g.interact.hit.creature.id !== r.id) {
      return { ok: false, detail: 'crosshair not on target: ' + (g.interact.hit.kind) };
    }
    const hp0 = ref.hp;
    mdown(0);
    // 0.55 s swing; hit registers on the weapon's contact beat (swingT crossing
    // contactTime, 0.45 for the stone hatchet). The target lunges
    // toward the player's FEET (below the eye) during the swing, so freeze its
    // position and re-park neighbors every frame; keep the crosshair on it.
    const home = { x: ref.x, z: ref.z };
    let hits = 0, hitIds = [];
    const origHit = g.interact.onCreatureHit;
    g.interact.onCreatureHit = (id, ...a) => { hits++; hitIds.push(id === r.id ? 'TARGET' : 'other:' + id); return origHit && origHit.apply(g.interact, [id, ...a]); };
    for (let i = 0; i < 33; i++) {
      parkOthers(r.id);
      const ref3 = g.world.creatures.get(r.id);
      if (ref3) aimAt(ref3.x, ref3.y, ref3.z);
      steps(1);
      const lv = g.creatures.live.get(r.id);
      if (lv) { lv.c.group.position.x = home.x; lv.c.group.position.z = home.z; }
    }
    mup(0);
    steps(5);
    const ref2 = g.world.creatures.get(r.id);
    const hp1 = ref2 ? ref2.hp : 0;
    return { ok: ref2 && hp1 === hp0 - 8, species: r.species, forced, state: live && live.c.state, hp0, hp1, delta: hp0 - hp1, hits, hitIds };
  `);

  // --------------------------------------------------------- player hit
  await run('player hit: creature attack damages the player + damage flash', `
    g.survival.stats.health = 100;
    let r = findCreature({ species: AGGRESSIVE, minRadius: 0.25, standoff: 2, maxDist: 150 });
    if (!r) {
      // Any creature works, but only ones with a known damage value (the
      // fallback used to pick flyers like the eagle, which are not melee
      // attackers and have no entry in CDMG).
      r = findCreature({ species: new Set(Object.keys(CDMG)), minRadius: 0.25, standoff: 2, maxDist: 150 });
      if (!r) return { ok: false, detail: 'no creature with a clear line at 2 m' };
    }
    const sp = r.species;
    const dmg = CDMG[sp];
    if (!dmg) return { ok: false, detail: 'no damage table for ' + sp };
    steps(60); // settle into alert/pursue/attack
    const live = g.creatures.live.get(r.id);
    if (!live) return { ok: false, detail: 'creature despawned' };
    // If it is not closing in, force the attack lunge so the test is deterministic.
    if (!['alert', 'pursue', 'attack'].includes(live.c.state)) live.c.state = 'attack';
    if (live.c.state === 'attack') { live.c.attackT = 0; live.c.hitDealt = false; }
    // Re-aim (it may have moved during the settle) and reset health AFTER the
    // settle, so the drop we measure is the one from the forced lunge.
    const ref = g.world.creatures.get(r.id);
    aimAt(ref.x, ref.y, ref.z);
    // Park EVERY other creature at a fixed far point (re-parked each frame)
    // so only the chosen one can land a hit. The AGGRESSIVE set alone misses
    // dive-bombers (eagle 14, bat 6) that swoop to the player and would double
    // the measured drop; an absolute far point keeps them out of range for the
    // whole measurement, unlike a one-time relative offset.
    parkOthers(r.id);
    g.survival.stats.health = 100;
    // Measure the drop on the exact frame it lands. Survival regen (+dt) runs
    // in the same frame after the creature hit, so the observed drop is
    // dmg - dt ~= dmg.
    let prev = 100, drop = 0, flash = 0;
    for (let i = 0; i < 600; i++) {
      parkOthers(r.id);
      steps(1);
      const hp = g.survival.stats.health;
      if (hp < prev - 0.5) {
        drop = prev - hp;
        flash = parseFloat(getComputedStyle(document.querySelector('#dmg-flash')).opacity) || 0;
        break;
      }
      prev = hp;
    }
    return { ok: drop >= dmg - 0.1 && drop <= dmg && flash > 0.1,
      species: sp, dmg, drop: +drop.toFixed(2), flash: +flash.toFixed(2),
      hp: +g.survival.stats.health.toFixed(2) };
  `);

  // -------------------------------------------------------------- noise
  await run('noise: gunshot alerts a creature that cannot see the player', `
    // Stand beyond the creature's sight but inside the gunshot's hearing
    // radius (NOISE_R.shot, 50 m): the noise (not the bullet) must trigger
    // the reaction. Water species are skipped (their standoff spot is
    // usually the sea) and candidates are tried nearest-first. Earlier
    // shots leave fauna searching or walking home for a while; a creature
    // walking home is calm again, so it counts.
    const WATER = new Set(['fish', 'piranha', 'whale']);
    const CALM = new Set(['idle', 'wander', 'return']);
    let c = null;
    for (let attempt = 0; attempt < 12 && !c; attempt++) {
      const cands = g.creatures.list()
        .filter((e) => CALM.has(e.state) && e.awareness < 0.3 && !WATER.has(e.species))
        .map((e) => ({ e, r: g.world.creatures.get(e.id) }))
        .filter((x) => x.r)
        .sort((a, b) => dist(a.r.x, a.r.z, g.player.pos.x, g.player.pos.z) -
                        dist(b.r.x, b.r.z, g.player.pos.x, g.player.pos.z));
      for (const { e, r } of cands) {
        const sight = SIGHT[e.species] ?? 10;
        const standoff = Math.min(30, Math.max(8, sight + 4));
        const ang = Math.atan2(g.player.pos.z - r.z, g.player.pos.x - r.x);
        const x = r.x + Math.cos(ang) * standoff, z = r.z + Math.sin(ang) * standoff;
        if (!walkable(x, z)) continue;
        teleport(x, z);
        steps(30);
        const live = g.creatures.live.get(e.id);
        if (!live || !CALM.has(live.c.state) || live.c.brain.awareness >= 0.3) continue; // it noticed us
        c = { e, standoff, sight };
        break;
      }
      if (!c) steps(180);
    }
    if (!c) {
      const seen = g.creatures.list().map((e) => e.species + ':' + e.state + ':' + e.awareness + ':' +
        Math.round(dist(g.world.creatures.get(e.id)?.x ?? 0, g.world.creatures.get(e.id)?.z ?? 0, g.player.pos.x, g.player.pos.z)));
      return { ok: false, detail: 'no calm creature we can stand beyond its sight', seen };
    }
    const state0 = g.creatures.live.get(c.e.id).c.state;
    arm('pistol', ['ammo_9', 4]);
    g.input.pitch = -1.2; // shoot sky: the noise, not the bullet, does the work
    fireSemi(30);
    const after = g.creatures.list().find((e) => e.id === c.e.id);
    const state1 = after ? after.state : 'despawned';
    return { ok: ['alert', 'stalk', 'pursue', 'search', 'flee'].includes(state1),
      species: c.e.species, standoff: c.standoff, sight: c.sight, state0, state1 };
  `);

  // --------------------------------------------------------- screenshot
  const shot = async (name, body) => {
    const pos = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(pos).slice(0, 160));
    return pos;
  };

  await shot('fp-creature', `
    arm('pistol', ['ammo_9', 16]);
    // A big creature at 6 m so the HUD target readout shows its name + hp.
    // Eye-based LOS: the crosshair readout must match the creature shown.
    let r = findCreature({ minRadius: 0.5, standoff: 6, maxDist: 120 });
    if (!r) r = findCreature({ minRadius: 0.3, standoff: 6, maxDist: 120 });
    if (!r) return { detail: 'no creature with a clear line' };
    steps(120); // terrain streams in, creature reacts
    const ref = g.world.creatures.get(r.id);
    if (!ref) return { detail: 'creature gone' };
    aimAt(ref.x, ref.y, ref.z);
    steps(2);
    g.render();
    return { species: r.species, state: ref.state, target: document.querySelector('#target').textContent };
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
