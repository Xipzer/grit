// v0.10 audio layer verification (headless puppeteer):
//   - AudioContext starts (autoplay flag), all 24 buffers decode
//   - ambient beds track day/night (gains settle at expected targets)
//   - campfire bed engages when a lit campfire is placed nearby
//   - harvest SFX produces measurable output energy (AnalyserNode)
//   - every one-shot API call runs without throwing
//
// Usage: node tools/verify-audio.cjs
// Requires: npm run build && preview on port 4173.

const puppeteer = require('./puppeteer.cjs');

const BASE = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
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
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
`;

/** Evaluate game-context code, then wait real time for audio to settle. */
async function run(page, body, ctx, settleMs = 0) {
  const detail = await page.evaluate(
    new Function('ctx', 'return (async function () { ' + H + '\n' + body + '\n})();'),
    ctx,
  );
  if (settleMs > 0) await sleep(settleMs);
  return detail;
}

// Measure the wind envelope through Game.updateDayNight at real biome
// coordinates. A unit signal isolates the wind gain from random loop offsets;
// OfflineAudioContext renders the scheduled fades on its sample clock.
async function windTransition(page) {
  return page.evaluate(async () => {
    const g = window.__game, loc = {};
    for (let x = -1024; x <= 1024 && !(loc.grass && loc.jungle); x += 16) {
      for (let z = -1024; z <= 1024; z += 16) {
        if (g.world.heightAt(x,z) < 14) continue;
        const biome = window.__terrain.biomeAt(x,z,g.seed);
        if (!loc[biome]) loc[biome] = {x,z};
      }
    }
    if (!loc.grass || !loc.jungle) throw Error('no exposed/sheltered fixture');
    const sr = 16000, section = 6;
    const route = [['grass',0.25], ['grass',1], ['jungle',1], ['jungle',0.25], ['grass',0.25]];
    const ctx = new OfflineAudioContext(1, sr * section * route.length, sr);
    const unit = ctx.createConstantSource(), gain = ctx.createGain();
    gain.gain.value = 0;
    unit.connect(gain).connect(ctx.destination); unit.start();
    const original = g.audio, pos = g.player.pos.clone(), wind = g.weather.profile.wind;
    try {
      g.audio = new original.constructor();
      g.audio.loops.amb_wind = {gain};
      for (const [i,[biome,strength]] of route.entries()) {
        // Only the scheduling clock is synthetic. The game chooses the
        // target and the browser renders the actual AudioParam automation.
        g.audio.ctx = { currentTime: i * section };
        g.player.pos.x = loc[biome].x; g.player.pos.z = loc[biome].z;
        g.weather.profile.wind = strength;
        g.updateDayNight();
      }
    } finally {
      g.audio = original; g.player.pos.copy(pos); g.weather.profile.wind = wind;
      g.updateDayNight();
    }
    const data = (await ctx.startRendering()).getChannelData(0);
    const levels = route.map((_,i) => +data[(i+1)*sr*section-1].toFixed(4));
    const [clear, gust, canopy, quiet, back] = levels;
    const first = 2*sr*section;
    const halfway = data[first + sr/2];
    let maxStep = 0;
    for (let i = first; i < first + sr*section; i++) maxStep = Math.max(maxStep, Math.abs(data[i]-data[i-1]));
    return { levels, maxStep, halfway,
      ok: gust > 1.5*clear && canopy < 0.8*gust && canopy > 1.5*quiet &&
        halfway < gust && halfway > canopy && maxStep < 0.001 && Math.abs(back-clear) < 0.005 };
  });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });

  const pageErrors = [];
  const notFound = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url()); });

  await page.goto(BASE + '&time=12', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const wind = await windTransition(page);
  console.log('WIND_TRANSITION', JSON.stringify(wind));
  if (process.argv.includes('--wind-only')) {
    await browser.close();
    process.exit(wind.ok ? 0 : 1);
  }

  // ------------------------------------------------ init + decode all
  const init = await run(page, `
    g.input.locked = true;
    steps(3);
    await g.audio.init();
    if (g.audio.context.state === 'suspended') await g.audio.context.resume();
    // Tap an analyser onto the master bus for energy measurements.
    const an = g.audio.context.createAnalyser();
    an.fftSize = 2048;
    g.audio.master.connect(an);
    // A tap alone is not always pulled in headless Chrome; the analyser
    // passes its input through, so connecting it to the destination makes
    // the measurement reliable (doubled audio is irrelevant headless).
    an.connect(g.audio.context.destination);
    window.__an = an;
    return {
      ready: g.audio.ready,
      buffers: g.audio.bufferCount,
      state: g.audio.context.state,
      loops: Object.keys(g.audio.loops).length,
    };
  `);
  console.log('INIT  ' + JSON.stringify(init));

  const readGains = () => page.evaluate(() => {
    const l = window.__game.audio.loops;
    return {
      day: l.amb_day.gain.gain.value,
      night: l.amb_night.gain.gain.value,
      wind: l.amb_wind.gain.gain.value,
      water: l.amb_water.gain.gain.value,
      fire: l.fire.gain.gain.value,
    };
  });

  // ------------------------------------------- bus routing + mute
  // Early in the session: the headless audio clock stays reliable here.
  const buses = await run(page, `
    const a = g.audio, an = window.__an;
    const data = new Float32Array(an.fftSize);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const peak = async (ms) => {
      let p = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        await wait(40);
        an.getFloatTimeDomainData(data);
        for (let i = 0; i < data.length; i++) p = Math.max(p, Math.abs(data[i]));
      }
      return +p.toFixed(4);
    };
    const base = { ...a.volumeSettings };
    const out = {};
    // Routing: each slider schedules its target on exactly its own bus.
    const spy = (node) => {
      const param = node.gain, orig = param.setTargetAtTime.bind(param), seen = [];
      param.setTargetAtTime = (v, t, c) => { seen.push(v); return orig(v, t, c); };
      return { seen, restore: () => { param.setTargetAtTime = orig; } };
    };
    const sm = spy(a.master), ss = spy(a.sfxBus), su = spy(a.musicBus);
    a.applyVolumes({ master: 0.3, sfx: 0.2, music: 0.1 });
    sm.restore(); ss.restore(); su.restore();
    out.routed = { master: sm.seen.slice(-1)[0], sfx: ss.seen.slice(-1)[0], music: su.seen.slice(-1)[0] };
    a.applyVolumes(base);
    await wait(500);
    // Mute behaviour on energy for the beds (loops render headless) and on
    // the bus gain for one-shots (see below).
    out.bedOn = await peak(400);
    a.applyVolumes({ ...base, music: 0 });
    await wait(500);
    out.bedMuted = await peak(400);
    a.applyVolumes({ ...base, music: 0, master: 0 });
    await wait(500);
    out.bedMasterMuted = await peak(400);
    a.applyVolumes(base);
    await wait(500);
    out.bedBack = await peak(400);
    // One-shot buffer energy is not rendered in headless Chrome (only loops
    // and oscillators are), so the sfx mute is checked on the real bus gain:
    // the slider must drive it to 0 and back.
    a.applyVolumes({ ...base, sfx: 0 });
    await wait(600);
    out.sfxMutedGain = +a.sfxBus.gain.value.toFixed(3);
    a.applyVolumes({ ...base, sfx: 0.4 });
    await wait(600);
    out.sfxRestoredGain = +a.sfxBus.gain.value.toFixed(3);
    a.applyVolumes(base);
    await wait(600);
    out.gainsBack = { master: a.master.gain.value, sfx: a.sfxBus.gain.value, music: a.musicBus.gain.value };
    out.base = base;
    out.chained = a.sfxBus.context === a.master.context && a.ambBus.context === a.musicBus.context
      && a.musicBus.context === a.master.context;
    const buffers = a.bufferCount;
    try { a.meleeImpact(false); a.meleeImpact(true); out.impact = 'ok'; } catch (e) { out.impact = 'ERR ' + e.message; }
    out.buffersStable = a.bufferCount === buffers;
    return out;
  `);
  console.log('BUSES  ' + JSON.stringify(buses));

  // ------------------------------------------- ambient: noon targets
  await run(page, `
    g.time = 600 * 0.25; // noon
    steps(5);
    return null;
  `);
  await sleep(2600); // let the setTargetAtTime smoothing settle
  const noon = await readGains();
  console.log('NOON  ' + JSON.stringify(noon));

  // ------------------------------------------- ambient: midnight targets
  await run(page, `
    g.time = 600 * 0.75; // midnight
    steps(5);
    return null;
  `);
  await sleep(2600);
  const midnight = await readGains();
  console.log('MIDNIGHT  ' + JSON.stringify(midnight));

  // ------------------------------------------- campfire bed engages
  const fire = await run(page, `
    g.time = 600 * 0.25;
    const cx = Math.floor(g.player.pos.x) + 2, cz = Math.floor(g.player.pos.z);
    g.world.setPlaced({
      id: g.world.placedKey(cx, cz), type: 'campfire',
      x: cx, y: ground(cx, cz), z: cz, extra: { lit: 1 },
    });
    steps(5);
    return { near: g.world.nearLitFire(g.player.pos.x, g.player.pos.z, 20) };
  `);
  await sleep(2600);
  const fireGain = await page.evaluate(() => window.__game.audio.loops.fire.gain.gain.value);
  console.log('FIRE  ' + JSON.stringify({ ...fire, gain: fireGain }));

  // ------------------------------------------- harvest SFX energy
  const harvest = await run(page, `
    const objs = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, g.player.pos.x, g.player.pos.z) - dist(b.x, b.z, g.player.pos.x, g.player.pos.z));
    const t = trees[0];
    if (!t) return { ok: false, detail: 'no tree' };
    const ang = Math.atan2(t.z - g.player.pos.z, t.x - g.player.pos.x);
    teleport(t.x - Math.cos(ang) * 3, t.z - Math.sin(ang) * 3);
    aimAt(t.x, t.y + t.radius * 0.8 * t.scale, t.z);
    steps(2);
    g.inventory.add('stone_hatchet', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
    const hp0 = t.hp;
    g.input.harvestHeld = true;
    let hits = 0;
    for (let i = 0; i < 120 && hits < 3; i++) {
      g.update(DT);
      if (t.hp < hp0 - hits) hits++;
    }
    g.input.harvestHeld = false;
    // Sample the analyser over the next 600 ms and keep the max peak: the
    // last wood hit is still ringing, but headless audio output latency can
    // delay the rendered samples by tens of ms.
    const an = window.__an;
    const data = new Float32Array(an.fftSize);
    let peak = 0;
    for (let s = 0; s < 6; s++) {
      await new Promise((r) => setTimeout(r, 100));
      an.getFloatTimeDomainData(data);
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    }
    return { ok: hits > 0, hits, peak: +peak.toFixed(4), wood: g.inventory.count('wood') };
  `);
  console.log('HARVEST  ' + JSON.stringify(harvest));

  // ------------------------------------------- one-shot API smoke test
  const smoke = await run(page, `
    const calls = {};
    const tryCall = (name, fn) => { try { fn(); calls[name] = true; } catch (e) { calls[name] = 'ERR ' + e.message; } };
    tryCall('pickup', () => g.audio.pickup());
    tryCall('placeWood', () => g.audio.place('wood'));
    tryCall('placeMetal', () => g.audio.place('metal'));
    tryCall('placeDust', () => g.audio.place('dust'));
    tryCall('splash', () => g.audio.splash());
    tryCall('uiOpen', () => g.audio.uiOpen());
    tryCall('uiClick', () => g.audio.uiClick());
    tryCall('stepGrass', () => g.audio.footstep('grass'));
    tryCall('stepDirt', () => g.audio.footstep('dirt', 1.3));
    tryCall('stepStone', () => g.audio.footstep('stone'));
    for (const k of ['wood', 'stone', 'metal', 'sulfur', 'cloth', 'berry', 'dust']) {
      tryCall('harvest:' + k, () => g.audio.harvest(k));
    }
    // Footstep driver: walk in place for 5 s of game time and count steps.
    g.input.keys.clear();
    g.input.keys.add('KeyW');
    const p0 = { x: g.player.pos.x, z: g.player.pos.z };
    steps(300);
    const walked = dist(p0.x, p0.z, g.player.pos.x, g.player.pos.z);
    g.input.keys.clear();
    return { ...calls, walked: +walked.toFixed(2) };
  `);
  console.log('SMOKE  ' + JSON.stringify(smoke));

  // ------------------------------------------- night ambience audible
  await run(page, `
    g.time = 600 * 0.75;
    steps(5);
    return null;
  `);
  await sleep(2600);
  const energy = await page.evaluate(() => {
    const an = window.__an;
    const data = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    return +peak.toFixed(4);
  });
  console.log('NIGHT_ENERGY  ' + JSON.stringify({ peak: energy }));

  // ------------------------------------------- biome beds follow position
  const beds = await run(page, `
    const loc = {};
    for (let x = -1024; x <= 1024 && !(loc.forest && loc.jungle && loc.shore); x += 16) {
      for (let z = -1024; z <= 1024; z += 16) {
        const h = ground(x, z);
        const biome = window.__terrain.biomeAt(x, z, g.seed);
        if (!loc[biome] && h > 14) loc[biome] = { x, z };
        if (!loc.shore && h >= g.water.position.y && h < g.water.position.y + 1.4) loc.shore = { x, z };
      }
    }
    if (!loc.forest || !loc.jungle || !loc.shore) throw Error('no forest/jungle/shore fixture');
    const read = () => ({
      forest: +g.audio.loops.amb_forest.gain.gain.value.toFixed(3),
      jungle: +g.audio.loops.amb_jungle.gain.gain.value.toFixed(3),
      coast: +g.audio.loops.amb_coast.gain.gain.value.toFixed(3),
    });
    const settle = (ms) => new Promise((r) => setTimeout(r, ms));
    const go = async (p) => {
      teleport(p.x, p.z, 0.2);
      g.time = 600 * 0.25;
      steps(5);
      await settle(2600);
      return read();
    };
    const pos = g.player.pos.clone();
    try {
      return { loc, forest: await go(loc.forest), jungle: await go(loc.jungle), shore: await go(loc.shore) };
    } finally {
      g.player.pos.copy(pos);
      steps(5);
    }
  `);
  console.log('BEDS  ' + JSON.stringify(beds));

  // ------------------------------------------- wind timbre follows strength
  const windTimbre = await run(page, `
    const filter = g.audio.loops.amb_wind.filter;
    if (!filter) return { hasFilter: false };
    // The live loop keeps re-targeting the cutoff, so record the scheduled
    // targets synchronously instead of reading the settled value.
    const param = filter.frequency;
    const orig = param.setTargetAtTime.bind(param);
    const seen = [];
    param.setTargetAtTime = (v, t, c) => { seen.push(Math.round(v)); return orig(v, t, c); };
    const saved = g.weather.profile.wind;
    try {
      g.weather.profile.wind = 0.1; g.updateDayNight();
      g.weather.profile.wind = 1.0; g.updateDayNight();
    } finally {
      param.setTargetAtTime = orig;
      g.weather.profile.wind = saved;
      g.updateDayNight();
    }
    const calm = seen[seen.length - 2], gale = seen[seen.length - 1];
    return { calm, gale, hasFilter: true };
  `);
  console.log('WIND_TIMBRE  ' + JSON.stringify(windTimbre));

  const real404 = notFound.filter((u) => !u.includes('favicon'));
  const errs = pageErrors.filter((m) => {
    if (m.includes('favicon')) return false;
    if (/status of 404/.test(m) && real404.length === 0) return false; // favicon-only 404s
    return true;
  });
  console.log('page errors: ' + (errs.length ? JSON.stringify(errs) : 'none'));
  console.log('404s: ' + (notFound.length ? JSON.stringify(notFound) : 'none'));

  const checks = [
    ['wind: weather and canopy change gain smoothly, return to clear', wind.ok],
    // Buffer/loop counts mirror Audio.ts (SFX_NAMES + LOOP_NAMES + the
    // synthesized rain/thunder/bow_draw buffers) — keep in sync.
    ['init: 36 buffers decoded', init.buffers === 36 && init.ready && init.state === 'running'],
    ['init: 12 loops started', init.loops === 12],
    ['noon: day bed ~0.5', noon.day > 0.35 && noon.day < 0.65],
    ['noon: night bed ~0', noon.night < 0.08],
    ['noon: wind bed audible within weather mix range', noon.wind > 0.1 && noon.wind < 0.42],
    ['noon: water bed off', noon.water < 0.08],
    ['noon: fire bed off', noon.fire < 0.08],
    ['midnight: night bed ~0.55', midnight.night > 0.4 && midnight.night < 0.7],
    ['midnight: day bed ~0', midnight.day < 0.08],
    ['fire: lit campfire detected', fire.near === true],
    ['fire: bed engaged ~0.55', fireGain > 0.4 && fireGain < 0.7],
    ['harvest: hits landed', harvest.ok === true],
    ['harvest: SFX energy measured', harvest.peak > 0.005],
    ['smoke: all one-shots clean', Object.entries(smoke).every(([k, v]) => k === 'walked' || v === true)],
    ['smoke: footstep driver walked', smoke.walked > 5],
    // Biome beds: only the current biome is up; the shore raises the coast bed.
    ['beds: forest bed up in forest, others down',
      beds.forest.forest > 0.25 && beds.forest.jungle < 0.08 && beds.forest.coast < 0.08],
    ['beds: jungle bed up in jungle, forest down',
      beds.jungle.jungle > 0.25 && beds.jungle.forest < 0.08],
    ['beds: coast bed up at the shore',
      beds.shore.coast > 0.2 && beds.shore.forest < 0.08 && beds.shore.jungle < 0.08],
    // Wind timbre follows weather strength (brightness, not only gain).
    ['wind: lowpass opens with a gale and closes in calm',
      windTimbre.hasFilter && windTimbre.gale > windTimbre.calm + 500],
    // Bus routing: every sound goes through master, sfx through its slider,
    // beds through the music slider.
    ['bus: context chained sfx/amb/music/master', buses.chained === true],
    ['bus: each slider routes to its own bus',
      buses.routed.master === 0.3 && buses.routed.sfx === 0.2 && buses.routed.music === 0.1],
    ['bus: bed audible', buses.bedOn > 0.002],
    ['bus: music slider mutes the beds', buses.bedMuted < 0.001],
    ['bus: music slider restores them', buses.bedBack > 0.002],
    ['bus: sfx slider drives the bus to 0 and back',
      buses.sfxMutedGain < 0.01 && Math.abs(buses.sfxRestoredGain - 0.4) < 0.01],
    ['bus: master slider mutes everything', buses.bedMasterMuted < 0.001],
    ['bus: gains restored to the saved settings',
      Math.abs(buses.gainsBack.master - buses.base.master) < 0.01
      && Math.abs(buses.gainsBack.sfx - buses.base.sfx) < 0.01
      && Math.abs(buses.gainsBack.music - buses.base.music) < 0.01],
    ['impact: melee impact runs clean, no new buffers', buses.impact === 'ok' && buses.buffersStable === true],
    ['night: ambience audible', energy > 0.001],
    ['no page errors', errs.length === 0 && real404.length === 0],
  ];
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name);
    if (!ok) failed++;
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
