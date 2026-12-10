// GRIT weapon feel verification - headless puppeteer.
//
// Freezes the rAF loop and drives g.update(1/60) manually, then checks the
// feedback layer around a shot rather than the ballistics (verify-weapons):
//   - muzzle flash appears on the shot frame and fully fades
//   - the flash light reaches the world (layer 0) and the viewmodel (layer 1)
//   - the flash is pooled: no new sprites/lights, no new shot records
//   - the gunshot call fires with the actual weapon id, per weapon
//   - every gun has its own voice, and a missing sample still resolves
//   - spread and recoil differ between pistol, rifle and shotgun
//
// Usage: node tools/verify-weapon-feel.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const canvas = document.querySelector('canvas');
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const arm = (id, ammo) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  if (ammo) g.inventory.add(ammo[0], ammo[1]);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
const AMMO = { pistol: ['ammo_9', 60], rifle: ['ammo_556', 90], shotgun: ['ammo_12', 60] };
const count = (pick) => { let n = 0; g.scene.traverse((o) => { if (pick(o)) n++; }); return n; };
const fireOnce = () => { mdown(0); steps(1); mup(0); };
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
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('setup: lock + build the chunk ring', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = [...g.world.chunks.values()].filter((c) => c.mesh).length; if (n >= 49) break; }
    return { ok: n >= 49, chunks: n };
  `);

  await run('flash: appears on the shot frame, fades completely, per gun', `
    const out = {};
    let ok = true;
    for (const id of ['pistol', 'rifle', 'shotgun']) {
      arm(id, AMMO[id]);
      steps(30);
      const ch = g.character;
      fireOnce();
      const peak = { t: ch.flashT, light: ch.flashLight.intensity, visible: ch.flashSprite.visible };
      steps(20);
      const after = { t: ch.flashT, light: ch.flashLight.intensity, visible: ch.flashSprite.visible };
      out[id] = { peak, after };
      if (!(peak.t > 0 && peak.light > 0 && peak.visible)) ok = false;
      if (!(after.t === 0 && after.light === 0 && after.visible === false)) ok = false;
      steps(30);
    }
    return { ok, out };
  `);

  await run('flash: light reaches the world layer and the viewmodel layer', `
    arm('rifle', AMMO.rifle);
    steps(5);
    const light = g.character.flashLight;
    const worldMesh = [...g.world.chunks.values()].find((c) => c.mesh)?.mesh;
    let gunMesh = null;
    g.character.held?.traverse((o) => { if (!gunMesh && o.isMesh) gunMesh = o; });
    const world = worldMesh ? light.layers.test(worldMesh.layers) : false;
    const vm = gunMesh ? light.layers.test(gunMesh.layers) : false;
    return { ok: world && vm, world, vm, lightMask: light.layers.mask, worldMask: worldMesh?.layers.mask, vmMask: gunMesh?.layers.mask };
  `);

  await run('flash: pooled - no new sprites/lights and no new shot records over a spray', `
    arm('shotgun', AMMO.shotgun);
    steps(30);
    const sprites0 = count((o) => o.isSprite);
    const lights0 = count((o) => o.isLight);
    const pool0 = g.weapon.shotPool.length;
    const list0 = g.weapon.shotList;
    fireOnce();
    const first = g.weapon.shotPool[0];
    steps(60);
    fireOnce();
    const reused = g.weapon.shotPool[0] === first;
    const listReused = g.weapon.shotList === list0;
    const sprites1 = count((o) => o.isSprite);
    const lights1 = count((o) => o.isLight);
    return { ok: sprites1 === sprites0 && lights1 === lights0 && reused && listReused && g.weapon.shotPool.length === pool0,
      sprites: [sprites0, sprites1], lights: [lights0, lights1], reused, listReused, pool: [pool0, g.weapon.shotPool.length] };
  `);

  await run('sound: the gunshot call fires with the real weapon id, per weapon', `
    const calls = [];
    const orig = g.audio.gunshot;
    g.audio.gunshot = (id) => calls.push(id);
    for (const id of ['pistol', 'rifle', 'shotgun', 'sniper']) {
      arm(id, AMMO[id] || ['ammo_556', 60]);
      steps(30);
      fireOnce();
      steps(90);
    }
    g.audio.gunshot = orig;
    const want = ['pistol', 'rifle', 'shotgun', 'sniper'];
    return { ok: JSON.stringify(calls) === JSON.stringify(want), calls };
  `);

  await run('sound: pistol/rifle/shotgun have distinct voices; missing samples fall back', `
    const v = (id) => g.audio.gunVoice(id);
    const samples = ['pistol', 'rifle', 'shotgun'].map((id) => v(id).sample);
    const distinct = new Set(samples).size === 3;
    const rateDistinct = new Set(['pistol', 'rifle', 'shotgun'].map((id) => v(id).rate)).size === 3;
    const cutoffDistinct = new Set(['pistol', 'rifle', 'shotgun'].map((id) => v(id).cutoff)).size === 3;
    const saved = g.audio.buffers;
    g.audio.buffers = {};
    const noSamples = g.audio.gunSample('pistol');
    g.audio.buffers = { gun_shotgun: { duration: 1 } };
    const onlyShotgun = g.audio.gunSample('pistol');
    g.audio.buffers = saved;
    return { ok: distinct && rateDistinct && cutoffDistinct && noSamples === 'synth' && onlyShotgun === 'gun_shotgun',
      samples, noSamples, onlyShotgun };
  `);

  await run('spread: shotgun cone much wider than rifle/pistol; pellet counts differ', `
    const out = {};
    for (const id of ['pistol', 'rifle', 'shotgun']) {
      arm(id, AMMO[id]);
      steps(30);
      const s = g.weapon.stats.spread;
      let dev = 0, pellets = 0;
      const orig = g.weapon.onShot;
      g.weapon.onShot = (shots) => {
        const fwd = new T.Vector3();
        g.camera.getWorldDirection(fwd);
        for (const sh of shots) dev = Math.max(dev, fwd.angleTo(sh.dir));
        pellets = Math.max(pellets, shots.length);
        orig(shots);
      };
      // Bloom is reset between shots so each sample is the base cone.
      for (let i = 0; i < 5 && g.weapon.mag > 0 || i === 0; i++) { g.weapon.bloom = 0; fireOnce(); steps(60); }
      g.weapon.onShot = orig;
      out[id] = { base: s, measured: +dev.toFixed(4), pellets };
    }
    const { pistol: p, rifle: r, shotgun: sh } = out;
    const ok = sh.measured > 2 * Math.max(p.measured, r.measured)
      && new Set([p.base, r.base, sh.base]).size === 3
      && sh.pellets === 9 && p.pellets === 1 && r.pellets === 1;
    return { ok, out };
  `);

  await run('recoil: per-weapon kick differs, shotgun strongest, pistol recovers', `
    const out = {};
    for (const id of ['pistol', 'rifle', 'shotgun']) {
      arm(id, AMMO[id]);
      steps(30);
      let kick = 0;
      const orig = g.weapon.onKick;
      g.weapon.onKick = (pitch, yaw) => { kick += pitch; orig(pitch, yaw); };
      const pitch0 = g.input.pitch;
      fireOnce();
      const peak = g.input.pitch - pitch0;
      g.weapon.onKick = orig;
      steps(120);
      out[id] = { kick: +kick.toFixed(4), peak: +peak.toFixed(4), settled: +(g.input.pitch - pitch0).toFixed(4) };
    }
    const { pistol: p, rifle: r, shotgun: sh } = out;
    const distinct = new Set([p.kick, r.kick, sh.kick]).size === 3;
    return { ok: distinct && sh.kick > p.kick && p.kick > r.kick && p.settled < p.peak && p.settled >= -1e-4, out };
  `);

  await run('hitmarker: one pooled element, white body vs orange headshot, kill ring', `
    const node = () => document.getElementById('hitmarker');
    g.hud.hitmarker('body');
    const el = node();
    const ticks = el.querySelectorAll('.hm-tick').length;
    const body = { cls: el.className, color: getComputedStyle(el).color,
      anim: getComputedStyle(el).animationName,
      ring: getComputedStyle(el.querySelector('.hm-ring')).display };
    g.hud.hitmarker('head');
    const head = { cls: el.className, color: getComputedStyle(el).color,
      ring: getComputedStyle(el.querySelector('.hm-ring')).display };
    g.hud.hitmarker('kill');
    const kill = { cls: el.className, ring: getComputedStyle(el.querySelector('.hm-ring')).display,
      dot: getComputedStyle(el.querySelector('.hm-dot')).display };
    g.hud.hitmarker('head-kill');
    const hk = { cls: el.className, color: getComputedStyle(el).color,
      ring: getComputedStyle(el.querySelector('.hm-ring')).display };
    const same = node() === el;
    const nodes = document.querySelectorAll('#hitmarker').length;
    const ok = same && nodes === 1 && ticks === 4 && el.childElementCount === 6
      && body.color !== head.color && body.color !== hk.color
      && body.anim === 'hm-pop' && head.ring === 'none' && kill.ring !== 'none'
      && kill.dot !== 'none' && hk.ring !== 'none' && hk.color === head.color;
    return { ok, same, nodes, ticks, children: el.childElementCount, body, head, kill, hk };
  `);

  await run('hitmarker: impact wiring picks the variant and calls the sound', `
    const sounds = [], markers = [];
    const a0 = g.audio.hitmarker, h0 = g.hud.hitmarker, d0 = g.creatures.damage;
    g.audio.hitmarker = (k) => sounds.push(k);
    g.hud.hitmarker = (k) => markers.push(k);
    let ret = 'hit';
    g.creatures.damage = () => ret;
    const c = { id: 't', head: 'top', x: 0, z: 0, y: 0, height: 2, radius: 0.5 };
    const shot = { gun: 'rifle', damage: 10, range: 100, fullRange: 40, dist: 5 };
    g.projectiles.onImpact({ creature: c, x: 0, y: 1.4, z: 0 }, shot); // headshot
    g.projectiles.onImpact({ creature: c, x: 0, y: 0.2, z: 0 }, shot); // body
    ret = 'kill';
    g.projectiles.onImpact({ creature: c, x: 0, y: 1.4, z: 0 }, shot); // head kill
    g.projectiles.onImpact({ creature: c, x: 0, y: 0.2, z: 0 }, shot); // body kill
    g.audio.hitmarker = a0; g.hud.hitmarker = h0; g.creatures.damage = d0;
    const want = ['head', 'body', 'head-kill', 'kill'];
    return { ok: JSON.stringify(sounds) === JSON.stringify(want) && JSON.stringify(markers) === JSON.stringify(want), sounds, markers };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' tests, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('VERIFY ERROR:', e);
  process.exit(2);
});
