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
//   - detection: sight is a range with a cone and a line of sight; a wall
//     hides the player, an open field does not; 30 m is out of a wolf's
//     sight; nearer is noticed sooner; a sprinting player is seen further
//     than a walking one (real Shift+W input)
//   - a predator noticing the player goes idle -> alert (its reaction time,
//     one caption cue) -> pursue and closes the distance
//   - a dog barks when it notices the player and runs straight at it
//   - a pack wolf further out stalks (circles) before it charges, and the
//     charge is a straight line faster than a sprinting player
//   - one wolf committing calls its pack: mates that never saw the player
//     join the hunt, and the caller howls
//   - a passive species seeing the player flees instead of pursuing
//   - losing the player: pursue -> search the last known spot -> return
//     home -> idle; a leash ends a chase dragged too far from home
//   - a gunshot alerts a creature that cannot see the player, and it walks
//     over to investigate
//   - a shot from behind turns an idle wolf on the shooter; a badly hurt
//     wolf runs
//   - a nocturnal species has a shorter day sight radius and hunts at night
//   - the attack is telegraphed (windup) and the hit lands at the midpoint
//   - HUD: the detection indicator shows the creature at its bearing while
//     it decides, turns to "?" when alerted and "!" when hunting, the
//     DETECTED call-out fires once, and the indicator clears when it is over
//   - audio: alerts, howls and windups voice the creature at its position,
//     and the positional chain places a voice to the right in the right ear
//     and makes a far voice quieter than a near one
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
  await run('sight: 30 m is beyond a wolf in daylight; 12 m in the open is seen', `
    clear(); home(); setClock(0.4);
    const far = spot(30);
    if (!far) return { ok: false, error: 'no open spot at 30 m' };
    const c = place('wolf', far.x, far.z);
    let t = 0;
    for (; t < 300 && c.brain.awareness < 0.05; t++) g.update(DT);
    const farNoticed = c.brain.awareness >= 0.05 || state(c) !== 'idle' && state(c) !== 'wander';
    clear(); home();
    const near = spot(12);
    if (!near) return { ok: false, error: 'no open spot at 12 m' };
    const c2 = place('wolf', near.x, near.z);
    let t2 = 0;
    for (; t2 < 300 && state(c2) !== 'alert'; t2++) g.update(DT);
    return { ok: !farNoticed && state(c2) === 'alert', farNoticed, farAwareness: r2(c.brain.awareness),
      nearSeconds: r2(t2 / 60), nearState: state(c2) };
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
      blocked, hidden, maxAware: r2(maxAware), withoutWall: state(c2), seconds: r2(t / 60),
      spot: { x: r2(s.x), z: r2(s.z) }, wall: { x: wall.x, z: wall.z, y: r2(wall.y) } };
  `);

  await run('sight: nearer is noticed sooner (5 m < 9 m < 13 m); a still player is not seen at 17 m', `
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
    const t5 = time(5), t9 = time(9), t13 = time(13), t17 = time(17, true);
    return { ok: t5 !== null && t9 !== null && t13 !== null && t5 < 0.3 && t5 < t9 && t9 < t13 && t13 < 4 && t17 >= 10,
      t5: t5 && r2(t5), t9: t9 && r2(t9), t13: t13 && r2(t13), t17: t17 && r2(t17) };
  `);

  await run('sight: a sprinting player is seen further than a walking one (real Shift+W)', `
    clear(); setClock(0.4);
    // The player runs north (-z) past a wolf standing 23 m to the east: in
    // a 20 m daylight sight range walking, 26 m sprinting.
    const runPast = (sprint) => {
      clear(); home();
      // Ahead of the run, to whichever side has a clear line.
      let wx = null;
      for (const side of [23, -23]) {
        const x = g.player.pos.x + side, z = g.player.pos.z - 6;
        if (dry(x, z) && clearLine(x, z)) { wx = x; break; }
      }
      if (wx === null) return null;
      const c = place('wolf', wx, g.player.pos.z - 6);
      if (!c) return null;
      if (sprint) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      let seen = false, maxSpeed = 0, minD = 99;
      for (let i = 0; i < 100; i++) {
        g.update(DT);
        maxSpeed = Math.max(maxSpeed, Math.hypot(g.player.vel.x, g.player.vel.z));
        minD = Math.min(minD, dist(c));
        if (c.brain.awareness >= 0.3) seen = true;
      }
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ShiftLeft' }));
      return { seen, maxSpeed: r2(maxSpeed), minD: r2(minD) };
    };
    const walk = runPast(false), sprint = runPast(true);
    return { ok: !!walk && !!sprint && !walk.seen && sprint.seen && sprint.maxSpeed > 7.5 && walk.maxSpeed < 6,
      walk, sprint };
  `);

  // ------------------------------------------------------------ hunting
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
    return { ok: committed === 'stalk' && Math.abs(swept) > 0.5 && dStalkEnd < d0 - 4 &&
        minAlign > 0.95 && speed > 8.4,
      committed, sweptDeg: Math.round(Math.abs(swept) * 57.3), stalkSeconds: r2(stalkT / 60),
      d0: r2(d0), dStalkEnd: r2(dStalkEnd), minAlign: r2(minAlign), chaseSpeed: r2(speed), sprint: 8.4 };
  `);

  await run('pack: one wolf commits, mates that never saw the player join, the caller howls', `
    clear(); home(); setClock(0.4);
    const s = spot(13);
    if (!s) return { ok: false, error: 'no open spot' };
    const seer = place('wolf', s.x, s.z);
    // Mates 24-26 m out behind the seer, facing away: beyond sight, touch
    // and the footstep radius of a still player.
    const ux = s.x / 13, uz = s.z / 13;
    const mates = [place('wolf', ux * 25 + uz * 4, uz * 25 - ux * 4, 'away'), place('wolf', ux * 24 - uz * 5, uz * 24 + ux * 5, 'away')];
    if (mates.some((m) => !m)) return { ok: false, error: 'spawn failed' };
    g.audio.voiceLog.length = 0;
    let firstHostile = -1, matesHostile = -1, mateSaw = false;
    for (let i = 0; i < 300; i++) {
      for (const m of mates) if (!HUNTING.has(state(m))) faceAway(m);
      g.update(DT);
      for (const m of mates) if (m.brain.sees) mateSaw = true;
      if (firstHostile < 0 && HUNTING.has(state(seer))) firstHostile = i;
      if (matesHostile < 0 && mates.every((m) => HUNTING.has(state(m)))) { matesHostile = i; break; }
    }
    const howl = g.audio.voiceLog.find((v) => v.cue === 'howl' && v.species === 'wolf');
    const lag = matesHostile - firstHostile;
    return { ok: firstHostile >= 0 && matesHostile >= 0 && !mateSaw && lag >= 0 && lag < 60 && !!howl &&
        Math.abs(howl.x - seer.group.position.x) < 2,
      firstHostile: r2(firstHostile / 60), matesJoinedAfter: r2(lag / 60), mateSaw,
      howl: howl && { sound: howl.sound, x: r2(howl.x), z: r2(howl.z) }, mates: mates.map(state) };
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

  await run('lose the player: pursue -> search the last known spot -> return home -> idle', `
    clear(); home(); setClock(0.4);
    const s = spot(8);
    const c = place('wolf', s.x, s.z);
    if (!c) return { ok: false, error: 'no wolf proto' };
    for (let i = 0; i < 900 && state(c) !== 'pursue'; i++) g.update(DT);
    const pursuing = state(c) === 'pursue';
    const lastX = g.player.pos.x, lastZ = g.player.pos.z;
    // The player vanishes 45 m behind the wolf at night (sight 20 -> 9 m).
    setClock(0.9);
    const bx = c.group.position.x - lastX, bz = c.group.position.z - lastZ, bl = Math.hypot(bx, bz) || 1;
    const px = c.group.position.x + bx / bl * 45, pz = c.group.position.z + bz / bl * 45;
    g.player.pos.set(px, ground(px, pz) + 40, pz); // out of reach: in the air, frozen
    const hold = () => { g.player.pos.set(px, ground(px, pz) + 40, pz); g.player.vel.set(0, 0, 0); };
    const order = [state(c)];
    let t = 0, searchAt = -1, nearLast = 99;
    for (; t < 60 * 40 && !(state(c) === 'idle' && order.includes('return')); t++) {
      hold();
      g.update(DT);
      if (order[order.length - 1] !== state(c)) order.push(state(c));
      if (state(c) === 'search' && searchAt < 0) searchAt = t;
      if (state(c) === 'search') nearLast = Math.min(nearLast, Math.hypot(c.group.position.x - lastX, c.group.position.z - lastZ));
    }
    const fromHome = Math.hypot(c.group.position.x - s.x, c.group.position.z - s.z);
    const want = ['pursue', 'search', 'return', 'idle'];
    const memory = c.senses.memory;
    return { ok: pursuing && want.every((m, i) => order[i] === m) && Math.abs(searchAt / 60 - memory) < 0.6 &&
        nearLast < 4 && fromHome < 3.5,
      order, searchAfter: r2(searchAt / 60), memory, nearLastKnown: r2(nearLast), fromHome: r2(fromHome),
      seconds: r2(t / 60) };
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
      for (let i = 0; i < 120 && state(c) !== 'alert'; i++) g.update(DT);
      const v = g.audio.voiceLog.find((e) => e.cue === 'alert');
      const at = { x: 0, y: 0, z: 0 }, fwd = { x: 0, y: 0, z: -1 };
      const right = await g.audio.measureVoice('growl', { x: 5, y: 0, z: 0 }, at, fwd);
      const left = await g.audio.measureVoice('growl', { x: -5, y: 0, z: 0 }, at, fwd);
      const far = await g.audio.measureVoice('growl', { x: 40, y: 0, z: 0 }, at, fwd);
      const pos = v && Math.hypot(v.x - c.group.position.x, v.z - c.group.position.z);
      return {
        ok: !!v && v.sound === 'growl' && pos < 0.5 &&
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
