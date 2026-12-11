// GRIT creature behaviour verification (AI state machine) — headless puppeteer.
//
// creature-test pins spawns, materials, the raycast target, damage and one
// noise alert; verify-flyers pins flyer/swimmer geometry. Neither exercises
// the behaviour machine in Creature.update: what a creature does when it
// sees, loses, or cannot reach the player.
//
// Freezes the rAF loop, drives g.update(1/60) by hand, and validates on a
// real production page with real spawned creatures:
//   - a predator seeing the player goes idle -> alert (0.35 s face) ->
//     pursue and closes the distance
//   - a passive species seeing the player flees instead of pursuing
//   - prey that loses sight gives up pursue -> idle after ~3 s
//   - a gunshot noise event alerts a creature that cannot see the player
//   - a nocturnal species has a shorter day sight radius and hunts at night
//   - the attack hit lands at the midpoint of the attack interval, not before
//
// Natural fauna is cleared for every scenario (a second creature would fight
// over the same player), prototypes are awaited, and the player is frozen.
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
  cm.noiseEv = null; // a leftover gunshot would alert the next scenario's creature
};
const isolate = clear; // only qa creatures may react to the player
// Player frozen at (0, ground, 0); spawn species at (x, z) facing the player.
const place = (species, x, z, face = 'player') => {
  g.player.pos.set(0, g.world.heightAt(0, 0), 0);
  g.player.vel.set(0, 0, 0);
  const id = cm.spawnAt(species, x, z);
  const c = id && cm.live.get(id).c;
  if (!c) return null;
  c.qaKeep = true;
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
const HUNTING = new Set(['alert', 'pursue', 'attack']);
// timeOfDay = (time / DAY_LENGTH) % 1 (Game.updateDayNight, DAY_LENGTH 600 s).
const DAY_LENGTH = 600;
const setClock = (frac) => { g.time = frac * DAY_LENGTH; };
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
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('setup: lock, stream, every species proto loaded', `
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
      clear();
      return { ok: n === want, protos: n, want };
    })();
  `);

  await run('predator: sees the player -> alert 0.35 s -> pursue, closes the distance', `
    clear();
    const c = place('wolf', 8, 0);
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
    const cue = alerts.length === 1 && alerts[0].name === c.species.name && Math.abs(alerts[0].x - 8) < 1;
    return { ok: seen[0] === 'alert' && seen.includes('pursue') && dist(c) < d0 - 5 &&
        Math.abs(alertFrames / 60 - 0.35) < 0.1 && cue,
      order: seen, alertSeconds: +(alertFrames / 60).toFixed(2), d0: +d0.toFixed(1), d1: +dist(c).toFixed(1), final: state(c), alerts };
  `);

  await run('passive: a zebra seeing the player flees instead of pursuing', `
    clear();
    const c = place('zebra', 6, 0);
    if (!c) return { ok: false, error: 'no zebra proto' };
    const d0 = dist(c);
    const seen = new Set();
    for (let i = 0; i < 600; i++) { g.update(DT); seen.add(state(c)); }
    return { ok: seen.has('flee') && !seen.has('pursue') && dist(c) > d0 + 2,
      states: [...seen], d0: +d0.toFixed(1), d1: +dist(c).toFixed(1) };
  `);

  await run('give-up: prey that loses sight returns to idle after ~3 s', `
    clear();
    setClock(0.4); // day: wolf sight 22 m
    const c = place('wolf', 10, 0);
    if (!c) return { ok: false, error: 'no wolf proto' };
    for (let i = 0; i < 900 && state(c) !== 'pursue'; i++) g.update(DT);
    const pursuing = state(c) === 'pursue';
    // Night (sight 22 -> ~10 m) and the player 40 m off: blind, but inside
    // the aggro*2.5 give-up radius, so only the 3 s pursue timer can end it.
    setClock(0.9);
    g.player.pos.set(c.group.position.x + 40, g.world.heightAt(c.group.position.x + 40, c.group.position.z), c.group.position.z);
    let t = 0;
    for (; t < 600 && state(c) !== 'idle'; t++) g.update(DT);
    return { ok: pursuing && state(c) === 'idle' && t / 60 > 2.5 && t / 60 < 4.5,
      pursuing, final: state(c), seconds: +(t / 60).toFixed(2), dist: +dist(c).toFixed(1) };
  `);

  await run('noise: a gunshot alerts a creature that cannot see the player', `
    clear();
    setClock(0.4);
    const c = place('wolf', 14, 0, 'away');
    if (!c) return { ok: false, error: 'no wolf proto' };
    // Facing away and 14 m out: prove the player is unseen for a full second.
    let quietFrames = 0;
    for (let i = 0; i < 60; i++) { faceAway(c); g.update(DT); if (state(c) === 'idle') quietFrames++; }
    const quiet = quietFrames === 60 && state(c) === 'idle';
    // Gunshot noise carries a 40 m radius (Game.onShot -> creatures.noise).
    g.creatures.noise(g.player.pos.x, 0, g.player.pos.z, 40);
    let alerted = 0;
    for (; alerted < 120; alerted++) { faceAway(c); g.update(DT); if (state(c) === 'alert') break; }
    return { ok: quiet && state(c) === 'alert', quiet, after: state(c), frames: alerted + 1 };
  `);

  await run('nocturnal: shorter day sight, hunts at night', `
    clear();
    const probe = (night) => {
      setClock(night ? 0.9 : 0.4);
      const c = place('bat', 12, 0); // bat aggro 14: day sight 5.6, night 21
      if (!c) return null;
      let t = 0;
      for (; t < 240 && !HUNTING.has(state(c)); t++) g.update(DT);
      const r = { hunting: HUNTING.has(state(c)), state: state(c), seconds: +(t / 60).toFixed(2) };
      clear();
      return r;
    };
    const day = probe(false), night = probe(true);
    return { ok: !!day && !!night && !day.hunting && night.hunting, day, night };
  `);

  await run('attack: the hit lands at the midpoint of the attack interval, not before', `
    clear();
    setClock(0.4);
    g.survival.stats.health = 100;
    const c = place('wolf', 1.2, 0);
    if (!c) return { ok: false, error: 'no wolf proto' };
    const interval = c.species.attackInterval;
    let t = 0;
    for (; t < 900 && state(c) !== 'attack'; t++) g.update(DT);
    const entered = t;
    let hitAt = -1;
    for (; t < 900 && hitAt < 0; t++) {
      const before = g.survival.stats.health;
      g.update(DT);
      if (g.survival.stats.health < before) hitAt = t - entered;
    }
    const expected = interval * 0.5;
    return { ok: entered < 900 && hitAt >= 0 && Math.abs(hitAt / 60 - expected) < 0.12,
      interval, expected: +expected.toFixed(2), hitAfter: +(hitAt / 60).toFixed(2),
      health: g.survival.stats.health };
  `);

  console.log('\n=== SUMMARY ===');
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length === 0 ? 'all checks passed (' + results.length + ')' : 'FAILED: ' + JSON.stringify(bad));
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(bad.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
