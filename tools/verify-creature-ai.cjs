// GRIT creature behaviour verification (AI state machine) — headless puppeteer.
//
// creature-test pins spawns, materials, the raycast target, damage and one
// noise alert; verify-flyers pins flyer/swimmer geometry. This battery pins
// the behaviour layer (src/game/creatureBrain.ts driven by Creature.ts):
// what a creature does when it notices, hunts, loses, or gives up on the
// player, and what the player is told about it.
//
// Freezes the rAF loop, drives g.update(1/60) by hand, and validates on a
// real production page with real spawned creatures:
//   - suspicion: the meter fills over 0.5-1.5 s, faster up close; a still
//     player beyond a wolf's sight is never noticed; a wall hides the
//     player; a sprint (real Shift+W) is seen further than a walk
//   - sight is not aggro: a wolf that sees the player beyond its aggro
//     range barks, growls and holds; walking in (real input) makes it commit
//   - a predator noticing the player goes alert (its reaction time, one
//     caption cue) -> pursue and closes the distance
//   - a dog barks when it notices the player and runs straight at it
//   - a pack wolf stalks (circles, growling) before it charges, and the
//     charge is a straight line faster than a sprinting player
//   - one wolf committing calls its pack: two mates that never saw the
//     player join (no more), and the caller howls
//   - a passive species seeing the player flees instead of pursuing
//   - escape: breaking line of sight (it growls while it runs) -> search the last known spot ->
//     return home -> idle; 40 m away ends the hunt, and a wolf that gave up
//     forgives the player for a while unless provoked; a leash ends a chase
//     dragged too far from home
//   - a gunshot alerts a creature that cannot see the player, and it goes
//     to look; a shot from behind turns an idle wolf; a badly hurt one runs
//   - fire: no hunt on a player by a lit campfire, wolves back off from the
//     flame, a held torch drives them off
//   - walls: no walking or biting through a ring of walls; it gives up
//   - night: wolves still hunt in the dark, prey sees less, and a calm pack
//     out in the dark howls
//   - a nocturnal species has a shorter day sight radius and hunts at night
//   - the attack reads: idle stance (not the walk cycle), a coil, a lunge
//     at the strike and no drift; the hit lands at the midpoint
//   - HUD: the detection indicator shows the creature at its bearing while
//     it decides, turns to "?" when alerted and "!" when hunting, the
//     DETECTED call-out fires once, and the indicator clears when it is over
//   - audio: alerts, growls, howls and windups voice the creature at its
//     position, and the positional chain places a voice to the right in
//     the right ear and makes a far voice quieter than a near one
//
// Natural fauna is cleared for every scenario (a second creature would fight
// over the same player), prototypes are awaited, and the player is frozen
// unless a scenario drives real input.
//
// Usage: node tools/verify-creature-ai.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const cm = g.creatures;
const live = () => [...cm.live.values()].map((l) => l.c);
const clear = () => {
  for (const c of live()) { cm.live.delete(c.id); g.scene.remove(c.group); }
  g.world.creatures.clear(); // the raycast refs are rebuilt on the next update
  cm.noiseQ.length = 0; // a leftover gunshot would alert the next scenario's creature
  for (const k of ['KeyW', 'ShiftLeft']) window.dispatchEvent(new KeyboardEvent('keyup', { code: k }));
  g.survival.stats.health = 100;
  g.survival.stats.bleeding = 0;
};
// timeOfDay = (time / DAY_LENGTH) % 1 (Game.updateDayNight, DAY_LENGTH 600 s).
const DAY_LENGTH = 600;
const setClock = (frac) => { g.time = frac * DAY_LENGTH; };
const ground = (x, z) => g.world.heightAt(x, z);
const home = () => {
  g.player.pos.set(0, ground(0, 0), 0);
  g.player.vel.set(0, 0, 0);
  g.input.yaw = 0;
};
// Head of a wolf-sized creature at (x, z) -> the player's chest.
const clearLine = (x, z, eye = 0.72) => cm.lineOfSight(x, ground(x, z) + eye, z,
  g.player.pos.x, g.player.pos.y + 1.2, g.player.pos.z);
const dry = (x, z) => ground(x, z) > 13;
/** A spot d m from the player with dry ground and a clear sight line. */
const spot = (d, from = 0) => {
  for (let i = 0; i < 48; i++) {
    const a = from + i * (Math.PI * 2 / 48);
    const x = g.player.pos.x + Math.cos(a) * d, z = g.player.pos.z + Math.sin(a) * d;
    if (!dry(x, z)) continue;
    let ok = clearLine(x, z);
    for (let k = 1; ok && k < 6; k++) ok = dry(x - Math.cos(a) * d * k / 6, z - Math.sin(a) * d * k / 6);
    if (ok) return { x, z, a };
  }
  return null;
};
const place = (species, x, z, face = 'player') => {
  const id = cm.spawnAt(species, x, z);
  const c = id && cm.live.get(id).c;
  if (!c) return null;
  const dx = g.player.pos.x - c.group.position.x, dz = g.player.pos.z - c.group.position.z;
  c.group.rotation.y = Math.atan2(face === 'player' ? dx : -dx, face === 'player' ? dz : -dz);
  return c;
};
// Keep a creature facing away so it cannot see the player at any frame.
const faceAway = (c) => {
  const dx = g.player.pos.x - c.group.position.x, dz = g.player.pos.z - c.group.position.z;
  c.group.rotation.y = Math.atan2(-dx, -dz);
};
const state = (c) => c.state;
const dist = (c) => Math.hypot(c.group.position.x - g.player.pos.x, c.group.position.z - g.player.pos.z);
const HUNTING = new Set(['stalk', 'pursue', 'attack']);
const r2 = (v) => +v.toFixed(2);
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
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 400));
    return detail;
  };

  await run('setup: lock, stream, every species proto loaded, audio running', `
    return (async () => {
      g.input.locked = true;
      steps(120);
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = cm.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      await g.audio.init();
      clear();
      return { ok: n === want && g.audio.ready, protos: n, want, audio: g.audio.ready };
    })();
  `);

  // ------------------------------------------------------------ detection
  await run('suspicion: fills over 0.5-1.5 s, faster up close; a still player 26 m out is not seen', `
    clear(); home(); setClock(0.4);
    // pin: hold the wolf on its spot facing the player (no patrol drift).
    const time = (d, pin = false) => {
      clear(); home();
      const s = spot(d);
      if (!s) return null;
      const c = place('wolf', s.x, s.z);
      const yaw = c.group.rotation.y;
      let t = 0;
      for (; t < 600 && state(c) !== 'alert'; t++) {
        if (pin) { c.group.position.x = s.x; c.group.position.z = s.z; c.group.rotation.y = yaw; }
        g.update(DT);
      }
      return t / 60;
    };
    const t6 = time(6, true), t12 = time(12, true), t20 = time(20, true), t26 = time(26, true);
    return { ok: t6 !== null && t12 !== null && t20 !== null &&
        t6 >= 0.45 && t6 <= 0.9 && t6 < t12 && t12 < t20 && t20 <= 1.6 && t26 >= 10,
      t6: t6 && r2(t6), t12: t12 && r2(t12), t20: t20 && r2(t20), t26: t26 && r2(t26) };
  `);

  await run('sight: a wall between hides the player; the same spot without it does not', `
    clear(); home(); setClock(0.4);
    const s = spot(10);
    if (!s) return { ok: false, error: 'no open spot at 10 m' };
    // A wall cell across the sight line, halfway, straddling the line's
    // height there (the ground can dip under it).
    const mx = s.x * 0.5, mz = s.z * 0.5;
    const lineY = ((ground(s.x, s.z) + 0.72) + (g.player.pos.y + 1.2)) / 2;
    const wall = { id: g.world.placedKey(Math.floor(mx), Math.floor(mz)), type: 'wall',
      x: Math.floor(mx), y: lineY - 0.9, z: Math.floor(mz) };
    g.world.setPlaced(wall);
    const blocked = !clearLine(s.x, s.z);
    const c = place('wolf', s.x, s.z);
    let maxAware = 0;
    for (let i = 0; i < 240; i++) { g.update(DT); maxAware = Math.max(maxAware, c.brain.awareness); }
    const hidden = state(c) === 'idle' || state(c) === 'wander';
    clear();
    g.world.removePlaced(wall.id);
    const c2 = place('wolf', s.x, s.z);
    let t = 0;
    for (; t < 240 && state(c2) !== 'alert'; t++) g.update(DT);
    return { ok: blocked && hidden && maxAware < 0.05 && state(c2) === 'alert',
      blocked, hidden, maxAware: r2(maxAware), withoutWall: state(c2), seconds: r2(t / 60) };
  `);

  await run('sight: a sprinting player is seen further than a walking one (real Shift+W)', `
    clear(); setClock(0.4);
    // The player runs north (-z) past a wolf 34 m out: outside a 30 m
    // daylight sight walking, inside 39 m sprinting.
    const runPast = (sprint) => {
      clear(); home();
      let w = null;
      for (const side of [34, -34]) for (const dz of [-6, -3, -9]) {
        const x = g.player.pos.x + side, z = g.player.pos.z + dz;
        if (!w && dry(x, z) && clearLine(x, z)) w = { x, z };
      }
      if (!w) return null;
      const c = place('wolf', w.x, w.z);
      if (!c) return null;
      if (sprint) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      let maxAware = 0, maxSpeed = 0, minD = 99;
      for (let i = 0; i < 100; i++) {
        g.update(DT);
        maxSpeed = Math.max(maxSpeed, Math.hypot(g.player.vel.x, g.player.vel.z));
        minD = Math.min(minD, dist(c));
        maxAware = Math.max(maxAware, c.brain.awareness);
      }
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ShiftLeft' }));
      return { maxAware: r2(maxAware), maxSpeed: r2(maxSpeed), minD: r2(minD) };
    };
    const walk = runPast(false), sprint = runPast(true);
    return { ok: !!walk && !!sprint && walk.maxAware < 0.05 && sprint.maxAware >= 0.3 && sprint.maxSpeed > 7.5 && walk.maxSpeed < 6,
      walk, sprint };
  `);

  await run('sight vs aggro: a wolf 22 m out watches, barks and growls but holds; walk closer and it commits inside 16 m', `
    clear(); home(); setClock(0.4);
    const s = spot(22);
    if (!s) return { ok: false, error: 'no open spot at 22 m' };
    const c = place('wolf', s.x, s.z);
    g.audio.voiceLog.length = 0;
    const yaw = c.group.rotation.y;
    let held = true;
    for (let i = 0; i < 360; i++) {
      c.group.position.x = s.x; c.group.position.z = s.z; // hold its post while watching
      if (state(c) !== 'alert') c.group.rotation.y = yaw;
      g.update(DT);
      if (HUNTING.has(state(c))) held = false;
    }
    const watching = state(c) === 'alert';
    const bark = g.audio.voiceLog.find((v) => v.cue === 'alert');
    const growls = g.audio.voiceLog.filter((v) => v.cue === 'growl').length;
    // Walk at it for real.
    g.input.yaw = Math.atan2(-(s.x - g.player.pos.x), -(s.z - g.player.pos.z));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    let commitAt = -1;
    for (let i = 0; i < 300 && commitAt < 0; i++) {
      g.update(DT);
      if (HUNTING.has(state(c))) commitAt = dist(c);
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    return { ok: held && watching && !!bark && bark.sound === 'woof' && growls >= 1 && commitAt > 0 && commitAt <= 16.5,
      held, watching, bark: bark && bark.sound, growls, commitAt: r2(commitAt), aggro: c.senses.aggro };
  `);

  await run('predator: notices -> alert (reaction) -> pursue, closes the distance, one cue', `
    clear(); home(); setClock(0.4);
    const s = spot(8);
    const c = place('wolf', s.x, s.z);
    if (!c) return { ok: false, error: 'no wolf proto' };
    // The caption cue fires exactly once, on the alert edge, with the
    // creature's name and position.
    const alerts = [];
    const realAlert = cm.onAlert;
    cm.onAlert = (name, x, z) => { alerts.push({ name, x: +x.toFixed(1), z: +z.toFixed(1) }); realAlert(name, x, z); };
    const d0 = dist(c);
    const seen = [];
    let alertFrames = 0;
    for (let i = 0; i < 900 && state(c) !== 'attack'; i++) {
      g.update(DT);
      if (state(c) === 'alert') alertFrames++;
      if (!seen.length || seen[seen.length - 1] !== state(c)) seen.push(state(c));
    }
    cm.onAlert = realAlert;
    const order = seen.filter((m) => m !== 'idle' && m !== 'wander');
    const cue = alerts.length === 1 && alerts[0].name === c.species.name && Math.abs(alerts[0].x - s.x) < 1;
    const reaction = c.senses.reaction;
    return { ok: order[0] === 'alert' && order[1] === 'pursue' && dist(c) < d0 - 5 &&
        Math.abs(alertFrames / 60 - reaction) < 0.1 && cue,
      order: seen, alertSeconds: r2(alertFrames / 60), reaction, d0: r2(d0), d1: r2(dist(c)), final: state(c), alerts };
  `);

  await run('dog: barks when it notices, then runs straight at the player faster than a walk', `
    clear(); home(); setClock(0.4);
    const s = spot(9);
    const c = place('dog', s.x, s.z);
    if (!c) return { ok: false, error: 'no dog proto' };
    g.audio.voiceLog.length = 0;
    for (let i = 0; i < 300 && state(c) !== 'pursue'; i++) g.update(DT);
    const bark = g.audio.voiceLog.find((v) => v.species === 'dog' && v.cue === 'alert');
    steps(6);
    const p0 = { x: c.group.position.x, z: c.group.position.z }, d0 = dist(c);
    let frames = 0, minAlign = 1;
    while (state(c) === 'pursue' && frames < 120) {
      g.update(DT); frames++;
      const dx = g.player.pos.x - c.group.position.x, dz = g.player.pos.z - c.group.position.z;
      const d = Math.hypot(dx, dz) || 1;
      if (d > 2) minAlign = Math.min(minAlign, (dx * Math.sin(c.group.rotation.y) + dz * Math.cos(c.group.rotation.y)) / d);
    }
    const speed = Math.hypot(c.group.position.x - p0.x, c.group.position.z - p0.z) / Math.max(1, frames) * 60;
    return { ok: !!bark && bark.sound.startsWith('bark') && speed > 5.2 && minAlign > 0.95 && dist(c) < d0 - 3,
      bark: bark && bark.sound, chaseSpeed: r2(speed), walk: 5.2, minAlign: r2(minAlign), d0: r2(d0), d1: r2(dist(c)) };
  `);

  await run('stalk: a wolf at 13 m circles in before it charges, then runs a straight line at > sprint speed', `
    clear(); home(); setClock(0.4);
    const s = spot(13);
    if (!s) return { ok: false, error: 'no open spot at 13 m' };
    const c = place('wolf', s.x, s.z);
    g.audio.voiceLog.length = 0;
    let t = 0;
    for (; t < 600 && state(c) !== 'stalk' && state(c) !== 'pursue'; t++) g.update(DT);
    const committed = state(c);
    const a0 = Math.atan2(c.group.position.z - g.player.pos.z, c.group.position.x - g.player.pos.x);
    const d0 = dist(c);
    let swept = 0, prevA = a0, stalkT = 0;
    while (state(c) === 'stalk' && stalkT < 600) {
      g.update(DT); stalkT++;
      const a = Math.atan2(c.group.position.z - g.player.pos.z, c.group.position.x - g.player.pos.x);
      let da = a - prevA; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      swept += da; prevA = a;
    }
    const dStalkEnd = dist(c);
    const growls = g.audio.voiceLog.filter((v) => v.cue === 'growl').length;
    // The charge: measured from a 12 m run-up so speed and line are clean.
    const ang = Math.atan2(c.group.position.z - g.player.pos.z, c.group.position.x - g.player.pos.x);
    c.group.position.x = g.player.pos.x + Math.cos(ang) * 12;
    c.group.position.z = g.player.pos.z + Math.sin(ang) * 12;
    c.setState('pursue');
    steps(12);
    let minAlign = 1, frames = 0;
    const p0 = { x: c.group.position.x, z: c.group.position.z };
    while (state(c) === 'pursue' && frames < 120) {
      g.update(DT); frames++;
      const dx = g.player.pos.x - c.group.position.x, dz = g.player.pos.z - c.group.position.z;
      const d = Math.hypot(dx, dz) || 1;
      const fx = Math.sin(c.group.rotation.y), fz = Math.cos(c.group.rotation.y);
      if (d > 2.5) minAlign = Math.min(minAlign, (dx * fx + dz * fz) / d);
    }
    const ran = Math.hypot(c.group.position.x - p0.x, c.group.position.z - p0.z);
    const speed = ran / Math.max(1, frames) * 60;
    return { ok: committed === 'stalk' && Math.abs(swept) > 0.5 && dStalkEnd < d0 - 4 && growls >= 1 &&
        minAlign > 0.95 && speed > 8.4,
      committed, growls, sweptDeg: Math.round(Math.abs(swept) * 57.3), stalkSeconds: r2(stalkT / 60),
      d0: r2(d0), dStalkEnd: r2(dStalkEnd), minAlign: r2(minAlign), chaseSpeed: r2(speed), sprint: 8.4 };
  `);

  await run('pack: one wolf commits, two mates that never saw the player join (no more), the caller howls', `
    clear(); home(); setClock(0.4);
    const s = spot(13);
    if (!s) return { ok: false, error: 'no open spot' };
    const seer = place('wolf', s.x, s.z);
    // Four mates 23-27 m out behind the seer, facing away: beyond sight,
    // touch and the footstep radius of a still player.
    const ux = s.x / 13, uz = s.z / 13;
    const offs = [[25, 4], [24, -5], [27, 1], [23, -1.5]];
    const mates = offs.map(([d, w]) => place('wolf', ux * d + uz * w, uz * d - ux * w, 'away'));
    if (mates.some((m) => !m)) return { ok: false, error: 'spawn failed' };
    g.audio.voiceLog.length = 0;
    let firstHostile = -1, joinedAt = -1, mateSaw = false, seerAt = null;
    for (let i = 0; i < 300; i++) {
      for (const m of mates) if (!HUNTING.has(state(m))) faceAway(m);
      g.update(DT);
      for (const m of mates) if (m.brain.sees && !HUNTING.has(state(m))) mateSaw = true;
      if (firstHostile < 0 && HUNTING.has(state(seer))) { firstHostile = i; seerAt = { x: seer.group.position.x, z: seer.group.position.z }; }
      if (joinedAt < 0 && mates.filter((m) => HUNTING.has(state(m))).length >= 2) joinedAt = i;
      if (joinedAt >= 0 && i > joinedAt + 60) break;
    }
    const joined = mates.filter((m) => HUNTING.has(state(m))).length;
    const howl = g.audio.voiceLog.find((v) => v.cue === 'howl' && v.species === 'wolf');
    const lag = joinedAt - firstHostile;
    return { ok: firstHostile >= 0 && joinedAt >= 0 && !mateSaw && lag >= 0 && lag < 60 && joined === 2 && !!howl &&
        Math.hypot(howl.x - seerAt.x, howl.z - seerAt.z) < 2,
      firstHostile: r2(firstHostile / 60), matesJoinedAfter: r2(lag / 60), joined, of: mates.length, mateSaw,
      howl: howl && { sound: howl.sound, x: r2(howl.x), z: r2(howl.z) } };
  `);

  await run('passive: a zebra seeing the player flees instead of pursuing', `
    clear(); home(); setClock(0.4);
    const s = spot(6);
    const c = place('zebra', s.x, s.z);
    if (!c) return { ok: false, error: 'no zebra proto' };
    const d0 = dist(c);
    const seen = new Set();
    for (let i = 0; i < 600; i++) { g.update(DT); seen.add(state(c)); }
    return { ok: seen.has('flee') && !seen.has('pursue') && dist(c) > d0 + 2,
      states: [...seen], d0: r2(d0), d1: r2(dist(c)) };
  `);

  await run('break line of sight: pursue -> search the last known spot -> return home -> idle', `
    clear(); home(); setClock(0.4);
    const s = spot(8);
    const c = place('wolf', s.x, s.z);
    if (!c) return { ok: false, error: 'no wolf proto' };
    for (let i = 0; i < 900 && state(c) !== 'pursue'; i++) g.update(DT);
    const pursuing = state(c) === 'pursue';
    g.audio.voiceLog.length = 0;
    const lastX = g.player.pos.x, lastZ = g.player.pos.z;
    // The player vanishes from sight 25 m behind the wolf (40 m up: out of
    // sight and reach, but inside the give-up range on the ground).
    const bx = c.group.position.x - lastX, bz = c.group.position.z - lastZ, bl = Math.hypot(bx, bz) || 1;
    const px = c.group.position.x + bx / bl * 25, pz = c.group.position.z + bz / bl * 25;
    const hold = () => { g.player.pos.set(px, ground(px, pz) + 40, pz); g.player.vel.set(0, 0, 0); };
    const order = [state(c)];
    let t = 0, searchAt = -1, nearLast = 99;
    for (; t < 60 * 30 && !(state(c) === 'idle' && order.includes('return')); t++) {
      hold();
      g.update(DT);
      if (order[order.length - 1] !== state(c)) order.push(state(c));
      if (state(c) === 'search' && searchAt < 0) searchAt = t;
      if (state(c) === 'search') nearLast = Math.min(nearLast, Math.hypot(c.group.position.x - lastX, c.group.position.z - lastZ));
    }
    const fromHome = Math.hypot(c.group.position.x - s.x, c.group.position.z - s.z);
    const want = ['pursue', 'search', 'return', 'idle'];
    const memory = c.senses.memory;
    // It growls while it runs the player down.
    const growls = g.audio.voiceLog.filter((v) => v.cue === 'growl').length;
    return { ok: pursuing && want.every((m, i) => order[i] === m) && Math.abs(searchAt / 60 - memory) < 0.6 &&
        nearLast < 4 && fromHome < 3.5 && growls >= 1,
      order, growls, searchAfter: r2(searchAt / 60), memory, nearLastKnown: r2(nearLast), fromHome: r2(fromHome),
      seconds: r2(t / 60) };
  `);

  await run('give up and forgive: 40 m away ends the hunt; seen again soon after, it watches but does not re-hunt until provoked', `
    clear(); home(); setClock(0.4);
    const s = spot(8);
    const c = place('wolf', s.x, s.z);
    for (let i = 0; i < 900 && state(c) !== 'pursue'; i++) g.update(DT);
    const pursuing = state(c) === 'pursue';
    // The player breaks away to 42 m, still on the ground.
    const ux = (g.player.pos.x - c.group.position.x), uz = (g.player.pos.z - c.group.position.z), ul = Math.hypot(ux, uz) || 1;
    let gx = c.group.position.x + ux / ul * 42, gz = c.group.position.z + uz / ul * 42;
    g.player.pos.set(gx, ground(gx, gz), gz); g.player.vel.set(0, 0, 0);
    let t = 0;
    for (; t < 30 && state(c) !== 'return'; t++) g.update(DT);
    const gaveUp = state(c) === 'return';
    const gaveUpAt = r2(dist(c));
    // Back home, the player steps into plain view 11 m away (inside aggro).
    for (let i = 0; i < 60 * 12 && state(c) !== 'idle'; i++) { g.player.pos.set(gx, ground(gx, gz), gz); g.update(DT); }
    const w = { x: c.group.position.x, z: c.group.position.z };
    // Put the player 11 m from the wolf on a clear line.
    let px = null, pz = null;
    for (let k = 0; k < 24 && px === null; k++) {
      const a = k * Math.PI / 12;
      const x = w.x + Math.cos(a) * 11, z = w.z + Math.sin(a) * 11;
      g.player.pos.set(x, ground(x, z), z);
      if (dry(x, z) && cm.lineOfSight(w.x, ground(w.x, w.z) + 0.72, w.z, x, ground(x, z) + 1.2, z)) { px = x; pz = z; }
    }
    if (px === null) return { ok: false, error: 'no clear line back to the wolf' };
    c.group.rotation.y = Math.atan2(px - w.x, pz - w.z);
    let rehunt = false, sawIt = false;
    for (let i = 0; i < 60 * 6; i++) {
      g.player.pos.set(px, ground(px, pz), pz); g.player.vel.set(0, 0, 0);
      g.update(DT);
      if (HUNTING.has(state(c))) rehunt = true;
      if (state(c) === 'alert') sawIt = true;
    }
    // Provoked: a hit ends the forgiveness.
    cm.damage(c.id, 5, c.group.position.x, c.group.position.y + 0.5, c.group.position.z);
    const provoked = state(c);
    return { ok: pursuing && gaveUp && gaveUpAt > 39 && sawIt && !rehunt && HUNTING.has(provoked),
      pursuing, gaveUp, gaveUpAt, giveUp: c.senses.giveUp, sawIt, rehunt, provoked, forgive: c.senses.forgive };
  `);

  await run('leash: a chase dragged past the territory ends and the wolf walks home', `
    clear(); home(); setClock(0.4);
    // A dry runway: 8 m behind the player for the wolf, 90 m ahead to run.
    let s = null, ux = 0, uz = 0;
    for (let i = 0; i < 48 && !s; i++) {
      const a = i * Math.PI * 2 / 48;
      ux = Math.cos(a); uz = Math.sin(a);
      let ok = true;
      for (let k = -8; ok && k <= 90; k += 2) ok = dry(g.player.pos.x + ux * k, g.player.pos.z + uz * k);
      if (ok && clearLine(g.player.pos.x - ux * 8, g.player.pos.z - uz * 8)) s = { x: g.player.pos.x - ux * 8, z: g.player.pos.z - uz * 8 };
    }
    if (!s) return { ok: false, error: 'no dry 100 m runway' };
    const c = place('wolf', s.x, s.z);
    for (let i = 0; i < 900 && state(c) !== 'pursue'; i++) g.update(DT);
    // Keep the player 9 m ahead of the wolf, running away from its home.
    let t = 0, gaveUp = false, maxHome = 0;
    for (; t < 60 * 30; t++) {
      const wx = c.group.position.x, wz = c.group.position.z;
      const px = wx + ux * 9, pz = wz + uz * 9;
      g.player.pos.set(px, ground(px, pz), pz); g.player.vel.set(0, 0, 0);
      g.update(DT);
      maxHome = Math.max(maxHome, Math.hypot(c.group.position.x - s.x, c.group.position.z - s.z));
      if (state(c) === 'return') { gaveUp = true; break; }
    }
    const leash = c.senses.leash;
    return { ok: gaveUp && maxHome > leash - 2 && maxHome < leash + 6,
      gaveUp, leash, maxFromHome: r2(maxHome), seconds: r2(t / 60), final: state(c) };
  `);

  await run('noise: a gunshot alerts a creature that cannot see it, which then goes to look', `
    clear(); home(); setClock(0.4);
    const s = spot(14);
    const c = place('wolf', s.x, s.z, 'away');
    if (!c) return { ok: false, error: 'no wolf proto' };
    // Facing away and 14 m out: prove the player is unseen for a full second.
    let quietFrames = 0;
    for (let i = 0; i < 60; i++) { faceAway(c); g.update(DT); if (state(c) === 'idle') quietFrames++; }
    const quiet = quietFrames === 60 && state(c) === 'idle';
    // The real gun path: a pistol shot fired into the sky.
    g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    g.inventory.add('ammo_9', 4); g.inventory.add('pistol', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('pistol'));
    steps(2);
    g.input.pitch = -1.2;
    const canvas = document.querySelector('canvas');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
    let alerted = 0;
    for (; alerted < 120; alerted++) { if (state(c) === 'idle' || state(c) === 'wander') faceAway(c); g.update(DT); if (state(c) === 'alert') break; }
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    g.input.pitch = 0;
    const d0 = dist(c);
    let t = 0;
    for (; t < 60 * 6 && state(c) !== 'search' && !HUNTING.has(state(c)); t++) g.update(DT);
    const after = state(c);
    steps(90);
    return { ok: quiet && alerted < 120 && (after === 'search' || HUNTING.has(after)) && dist(c) < d0 - 1,
      quiet, alertFrames: alerted + 1, then: after, d0: r2(d0), d1: r2(dist(c)) };
  `);

  await run('hurt: a shot from behind turns an idle wolf on the shooter; a badly hurt wolf runs', `
    clear(); home(); setClock(0.4);
    const s = spot(25);
    const c = place('wolf', s.x, s.z, 'away');
    for (let i = 0; i < 30; i++) { faceAway(c); g.update(DT); }
    const before = state(c);
    cm.damage(c.id, 10, c.group.position.x, c.group.position.y + 0.5, c.group.position.z);
    const turned = state(c);
    const d0 = dist(c);
    steps(60);
    const closing = dist(c) < d0 - 4;
    // Down to 15% hp: it breaks off.
    cm.damage(c.id, c.hp - c.hp0 * 0.15, c.group.position.x, c.group.position.y + 0.5, c.group.position.z);
    const hurtMode = state(c);
    const d1 = dist(c);
    steps(90);
    return { ok: (before === 'idle' || before === 'wander') && turned === 'pursue' && closing && hurtMode === 'flee' && dist(c) > d1 + 4,
      before, turned, closing, hurtMode, d1: r2(d1), d2: r2(dist(c)) };
  `);

  await run('fire: a wolf will not hunt a player by a lit campfire, backs off from the flame, and a held torch drives it off', `
    clear(); home(); setClock(0.4);
    // A lit campfire 2 m from the player.
    const fx = Math.floor(g.player.pos.x + 2), fz = Math.floor(g.player.pos.z);
    const fire = { id: g.world.placedKey(fx, fz), type: 'campfire', x: fx, y: ground(fx + 0.5, fz + 0.5), z: fz, extra: { lit: 1 } };
    g.world.setPlaced(fire);
    const s = spot(12);
    const c = place('wolf', s.x, s.z);
    g.survival.stats.health = 100;
    let hunted = false, minFire = 99, sawIt = false;
    for (let i = 0; i < 60 * 8; i++) {
      g.update(DT);
      if (HUNTING.has(state(c)) && state(c) !== 'stalk') hunted = true;
      if (state(c) === 'alert') sawIt = true;
      minFire = Math.min(minFire, Math.hypot(c.group.position.x - (fx + 0.5), c.group.position.z - (fz + 0.5)));
    }
    const health = g.survival.stats.health;
    // Put the wolf right by the flame: it backs off.
    clear();
    const c2 = place('wolf', fx + 0.5 + 3, fz + 0.5);
    g.update(DT);
    const fled = state(c2);
    for (let i = 0; i < 60; i++) g.update(DT);
    const away = Math.hypot(c2.group.position.x - (fx + 0.5), c2.group.position.z - (fz + 0.5));
    g.world.removePlaced(fire.id);
    // A torch in hand (the real hotbar path) does the same up close.
    clear(); home();
    g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    g.inventory.add('torch', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('torch'));
    steps(2);
    const t3 = spot(4);
    const c3 = place('wolf', t3.x, t3.z);
    let torchFled = false;
    for (let i = 0; i < 30 && !torchFled; i++) { g.update(DT); if (state(c3) === 'flee') torchFled = true; }
    // Put the torch away again (later scenarios must not carry a flame).
    g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    steps(1);
    return { ok: sawIt && !hunted && health >= 99 && minFire > 5.5 && fled === 'flee' && away > 6 && torchFled,
      sawIt, hunted, health: r2(health), minFireDist: r2(minFire), byFlame: fled, awayAfter1s: r2(away), torchFled };
  `);

  await run('walls: a wolf cannot walk or bite through a ring of walls, loses the player and gives up', `
    clear(); home(); setClock(0.4);
    // The wolf's spot is chosen on a clear line first, then the player's
    // cell is walled in on every side.
    const px = Math.floor(g.player.pos.x), pz = Math.floor(g.player.pos.z);
    g.player.pos.set(px + 0.5, ground(px + 0.5, pz + 0.5), pz + 0.5);
    const s = spot(7);
    if (!s) return { ok: false, error: 'no open spot at 7 m' };
    const ids = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue;
      const x = px + dx, z = pz + dz;
      const id = g.world.placedKey(x, z);
      g.world.setPlaced({ id, type: 'wall', x, y: ground(x + 0.5, z + 0.5) - 0.2, z });
      ids.push(id);
    }
    try {
    // The wolf is already hunting from 7 m.
    const c = place('wolf', s.x, s.z);
    c.brain.awareness = 1; c.brain.known = true; c.brain.sinceSeen = 0;
    c.brain.lastX = g.player.pos.x; c.brain.lastZ = g.player.pos.z;
    c.setState('pursue');
    g.survival.stats.health = 100;
    let minD = 99;
    const order = [state(c)];
    for (let i = 0; i < 60 * 14; i++) {
      g.player.pos.set(px + 0.5, ground(px + 0.5, pz + 0.5), pz + 0.5); g.player.vel.set(0, 0, 0);
      g.update(DT);
      minD = Math.min(minD, dist(c));
      if (order[order.length - 1] !== state(c)) order.push(state(c));
    }
    const health = g.survival.stats.health;
    return { ok: health >= 99 && minD > 1.2 && order.includes('search') && (state(c) === 'return' || state(c) === 'idle' || state(c) === 'wander'),
      health: r2(health), minDist: r2(minD), order, final: state(c) };
    } finally {
      for (const id of ids) g.world.removePlaced(id);
    }
  `);

  await run('night: wolves still hunt in the dark, prey sees less, and a calm pack 40 m out howls', `
    clear(); home(); setClock(0.9);
    // A wolf 12 m out notices and commits at night.
    const s = spot(12);
    const w = place('wolf', s.x, s.z);
    let hunted = false;
    for (let i = 0; i < 300 && !hunted; i++) { g.update(DT); if (HUNTING.has(state(w))) hunted = true; }
    // A zebra 6 m out by night does not even notice a still player.
    clear(); home();
    const z = place('zebra', spot(6).x, spot(6).z);
    let zebraMax = 0;
    for (let i = 0; i < 240; i++) { g.update(DT); zebraMax = Math.max(zebraMax, z.brain.awareness); }
    const preyCalm = (state(z) === 'idle' || state(z) === 'wander') && zebraMax < 0.3;
    // A calm wolf 40 m away (out of sight) howls within the next minute.
    clear(); home();
    const far = spot(40);
    if (!far) return { ok: false, error: 'no spot at 40 m' };
    const lone = place('wolf', far.x, far.z, 'away');
    g.audio.voiceLog.length = 0;
    let howl = null, t = 0;
    for (; t < 60 * 60 && !howl; t++) {
      if (state(lone) === 'idle' || state(lone) === 'wander') faceAway(lone);
      g.update(DT);
      howl = g.audio.voiceLog.find((v) => v.cue === 'howl');
    }
    const calm = state(lone) === 'idle' || state(lone) === 'wander';
    setClock(0.4);
    return { ok: hunted && preyCalm && !!howl && calm && Math.hypot(howl.x - lone.group.position.x, howl.z - lone.group.position.z) < 3,
      wolfHuntsAtNight: hunted, wolfNightSight: r2(w.senses.sight * w.senses.nightSight), zebraMax: r2(zebraMax), preyCalm,
      howlAfter: howl && r2(t / 60), wolfStayedCalm: calm };
  `);

  await run('attack reads: idle stance (not the walk cycle), coils back, lunges out at the strike, settles with no drift', `
    clear(); home(); setClock(0.4);
    const c = place('wolf', 1.2, 0);
    for (let t = 0; t < 900 && state(c) !== 'attack'; t++) g.update(DT);
    const clip = c.current;
    const fx = () => Math.sin(c.group.rotation.y), fz = () => Math.cos(c.group.rotation.y);
    const base = () => ({ x: c.group.position.x - c.lungeX, z: c.group.position.z - c.lungeZ });
    const b0 = base();
    let coil = 0, out = 0, maxDrift = 0;
    for (let i = 0; i < 58 && state(c) === 'attack'; i++) {
      g.update(DT);
      const along = c.lungeX * fx() + c.lungeZ * fz();
      if (!c.hitDealt) coil = Math.min(coil, along); else out = Math.max(out, along);
      const b = base();
      maxDrift = Math.max(maxDrift, Math.hypot(b.x - b0.x, b.z - b0.z));
    }
    const size = c.species.size;
    return { ok: clip === c.species.clips.idle && clip !== c.species.clips.move && coil < -0.1 * size && out > 0.35 * size && maxDrift < 0.05,
      clip, walkClip: c.species.clips.move, coil: r2(coil), lunge: r2(out), size, baseDrift: r2(maxDrift) };
  `);

  await run('nocturnal: shorter day sight, hunts at night', `
    clear(); home();
    const probe = (night) => {
      setClock(night ? 0.9 : 0.4);
      const c = place('bat', 12, 0); // bat aggro 14: day sight 5.6, night 21
      if (!c) return null;
      let t = 0;
      for (; t < 240 && !HUNTING.has(state(c)) && state(c) !== 'alert'; t++) g.update(DT);
      const r = { noticed: state(c) === 'alert' || HUNTING.has(state(c)), state: state(c), seconds: r2(t / 60) };
      clear(); home();
      return r;
    };
    const day = probe(false), night = probe(true);
    return { ok: !!day && !!night && !day.noticed && night.noticed, day, night };
  `);

  await run('attack: telegraphed windup, the hit lands at the midpoint of the interval', `
    clear(); home(); setClock(0.4);
    g.survival.stats.health = 100;
    const c = place('wolf', 1.2, 0);
    if (!c) return { ok: false, error: 'no wolf proto' };
    g.audio.voiceLog.length = 0;
    const interval = c.species.attackInterval;
    let t = 0;
    for (; t < 900 && state(c) !== 'attack'; t++) g.update(DT);
    const entered = t;
    const windup = g.audio.voiceLog.find((v) => v.cue === 'windup');
    let hitAt = -1, threatBefore = 0;
    for (; t < 900 && hitAt < 0; t++) {
      const before = g.survival.stats.health;
      threatBefore = Math.max(threatBefore, cm.threat(g.player.pos.x, g.player.pos.z, 0).k);
      g.update(DT);
      if (g.survival.stats.health < before - 1) hitAt = t - entered;
    }
    const expected = interval * 0.5;
    return { ok: entered < 900 && hitAt >= 0 && Math.abs(hitAt / 60 - expected) < 0.12 && !!windup && threatBefore > 0.8,
      interval, expected: r2(expected), hitAfter: r2(hitAt / 60), windupVoice: windup && windup.sound,
      telegraph: r2(threatBefore), health: r2(g.survival.stats.health) };
  `);

  // ------------------------------------------------------------ HUD + audio
  await run('hud: eye marker per level (noticing meter, alert, hostile) pointing at the wolf, DETECTED once, calms and clears', `
    clear(); home(); setClock(0.4);
    // Wolf due east (+x) of a player looking north (-z): bearing +90 deg.
    let s = null;
    for (const d of [12, 13, 11, 14]) {
      const x = g.player.pos.x + d, z = g.player.pos.z;
      if (dry(x, z) && clearLine(x, z)) { s = { x, z }; break; }
    }
    if (!s) return { ok: false, error: 'no clear spot east' };
    g.input.yaw = 0;
    // The HUD's threat layer draws while playing with Threat cues on.
    document.getElementById('overlay').classList.add('hidden');
    g.input.locked = true;
    g.applyAccessibility({ threatCues: true });
    const c = place('wolf', s.x, s.z);
    const levels = [];
    const real = cm.onAlertState;
    cm.onAlertState = (e) => { if (e.id === c.id) levels.push(e.level); real(e); };
    // ThreatOverlay: an eye over the creature, an edge ping when off-screen.
    const pip = () => {
      const el = document.querySelector('#threat-layer .aw-mark[data-id="' + c.id + '"]');
      const st = g.threats.state().markers.find((m) => m.id === c.id);
      return el && st && el.style.display !== 'none' && st.level !== 'calm' ? { el, st } : null;
    };
    const seen = {};
    let banner = 0;
    for (let i = 0; i < 400 && !(seen.hostile); i++) {
      g.input.yaw = 0;
      g.update(DT);
      const m = pip();
      if (m && !seen[m.st.level]) seen[m.st.level] = { bearing: Math.round(m.st.angle * 180 / Math.PI), mode: m.st.mode, meter: m.st.meter };
      const b = document.getElementById('detect-banner');
      if (b && b.classList.contains('on') && b.dataset.id === c.id) banner++;
    }
    const bannerOn = banner > 0;
    cm.onAlertState = real;
    // Kill it: the indicator must clear.
    cm.damage(c.id, 1e9, c.group.position.x, c.group.position.y, c.group.position.z);
    steps(5);
    const cleared = !pip();
    steps(90);
    const gone = !document.querySelector('#threat-layer .aw-mark[data-id="' + c.id + '"]');
    // Due east of a north-facing view is off-screen right: an edge ping at +90.
    const ok = !!seen.noticing && !!seen.alert && !!seen.hostile &&
      seen.alert.mode === 'edge' && Math.abs(seen.alert.bearing - 90) < 15 && seen.noticing.meter < 1 &&
      bannerOn && cleared && gone &&
      levels.join(',').startsWith('noticing,alert,hostile') && levels.filter((l) => l === 'hostile').length === 1;
    return { ok, seen, levels, bannerOn, cleared, gone };
  `);

  await run('audio: an alert voices the wolf where it stands; the chain pans right and fades with distance', `
    return (async () => {
      clear(); home(); setClock(0.4);
      const s = spot(10);
      const c = place('wolf', s.x, s.z);
      g.audio.voiceLog.length = 0;
      for (let i = 0; i < 240 && state(c) !== 'alert'; i++) g.update(DT);
      const v = g.audio.voiceLog.find((e) => e.cue === 'alert');
      const at = { x: 0, y: 0, z: 0 }, fwd = { x: 0, y: 0, z: -1 };
      const right = await g.audio.measureVoice('growl', { x: 5, y: 0, z: 0 }, at, fwd);
      const left = await g.audio.measureVoice('growl', { x: -5, y: 0, z: 0 }, at, fwd);
      const far = await g.audio.measureVoice('growl', { x: 40, y: 0, z: 0 }, at, fwd);
      const pos = v && Math.hypot(v.x - c.group.position.x, v.z - c.group.position.z);
      return {
        ok: !!v && v.sound === 'woof' && pos < 0.5 &&
          right.right > right.left * 1.5 && left.left > left.right * 1.5 &&
          (far.left + far.right) < (right.left + right.right) / 4 && right.peak > 0.01,
        voice: v && { sound: v.sound, offset: r2(pos) },
        right: { l: r2(right.left * 1000), r: r2(right.right * 1000) },
        left: { l: r2(left.left * 1000), r: r2(left.right * 1000) },
        far: r2((far.left + far.right) * 1000), near: r2((right.left + right.right) * 1000),
      };
    })();
  `);

  console.log('\n=== SUMMARY ===');
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length === 0 ? 'all checks passed (' + results.length + ')' : 'FAILED: ' + JSON.stringify(bad));
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(bad.length === 0 && pageErrors.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
