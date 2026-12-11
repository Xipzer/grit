// GRIT keybind + audio settings verification — headless puppeteer.
//
// The P settings panel now has Keys and Audio tabs backed by per-device
// localStorage maps (src/game/keybinds.ts, src/game/audioSettings.ts). This
// battery drives the real UI and the real keyboard path:
//   - the Keys tab lists every action with its default label
//   - clicking a key then pressing a replacement rebinds it live: the new key
//     moves the player and the old one does not
//   - a key already in use is swapped with its old owner (one code, one action)
//   - modifier keys are refused, Esc cancels a pending rebind
//   - Reset defaults restores the default map
//   - the choice persists across a reload (same browser profile)
//   - the Audio tab sliders change the mixer targets and persist; values are
//     clamped to 0..1
//
// Usage: node tools/verify-keybinds.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const key = (code, type = 'keydown') => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
// Flat dry strip for exact movement measurements.
const flat = (() => {
  for (let x = 200; x < 700; x++) {
    const h = g.world.heightAt(x + 0.5, 0.5);
    if (h < window.__vehicles.WATER_LEVEL + 1) continue;
    if (Math.abs(g.world.heightAt(x + 1.5, 0.5) - h) < 0.1 && Math.abs(g.world.heightAt(x + 2.5, 0.5) - h) < 0.1) return { x, y: h };
  }
  return null;
})();
// Hold one physical key for n frames from a fixed spot; returns the offset.
const hold = (code, n = 30) => {
  g.player.pos.set(flat.x + 0.5, flat.y, 0.5);
  g.player.vel.set(0, 0, 0);
  g.input.yaw = 0; g.input.pitch = 0; // forward = -z
  g.input.keys.clear();
  steps(2);
  const z0 = g.player.pos.z;
  key(code, 'keydown');
  steps(n);
  key(code, 'keyup');
  const dz = g.player.pos.z - z0;
  g.player.vel.set(0, 0, 0);
  return +dz.toFixed(3);
};
const openSettings = () => { key('KeyP'); document.querySelector('[data-set-tab="keys"]').click(); };
const row = (action) => document.querySelector('button[data-keybind="' + action + '"]');
const rebind = (action, code) => { row(action).click(); key(code); };
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  // One persistent profile so a reload keeps localStorage settings.
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  const open = async () => {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  };
  await open();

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

  await run('setup: lock, settle, flat strip, default keybinds active', `
    g.input.locked = true;
    steps(120);
    return { ok: !!flat && g.keybinds.forward === 'KeyW' && g.keybinds.jump === 'Space',
      flat: flat && { x: flat.x, y: +flat.y.toFixed(2) }, binds: { ...g.keybinds } };
  `);

  await run('panel: the Keys tab lists every action with its default label', `
    openSettings();
    const labels = {};
    for (const b of document.querySelectorAll('button[data-keybind]')) labels[b.dataset.keybind] = b.textContent.trim();
    const rows = Object.keys(labels).length;
    key('KeyP'); // close
    return { ok: rows === 7 && labels.forward === 'W' && labels.jump === 'Space' && labels.interact === 'E' && labels.build === 'V',
      rows, labels };
  `);

  await run('rebind: clicking Forward then pressing I moves with I, not W', `
    openSettings();
    rebind('forward', 'KeyI');
    const bound = g.keybinds.forward;
    key('KeyP');
    const withI = hold('KeyI'), withW = hold('KeyW');
    return { ok: bound === 'KeyI' && withI < -2 && Math.abs(withW) < 0.2,
      bound, withI, withW };
  `);

  await run('swap: binding Back to a key Forward owns swaps the two', `
    openSettings();
    rebind('back', g.keybinds.forward); // Back takes I; Forward must take Back's old key
    const after = { forward: g.keybinds.forward, back: g.keybinds.back };
    key('KeyP');
    const forwardMoves = hold(g.keybinds.forward), backMoves = hold(g.keybinds.back);
    return { ok: after.back === 'KeyI' && after.forward === 'KeyS' && forwardMoves < -2 && backMoves > 2,
      after, forwardMoves, backMoves };
  `);

  await run('guard: modifiers are refused and Esc cancels a pending rebind', `
    openSettings();
    const before = g.keybinds.forward;
    rebind('forward', 'ShiftLeft');
    const afterModifier = g.keybinds.forward;
    row('forward').click();
    key('Escape');
    const afterEsc = g.keybinds.forward;
    key('KeyP');
    return { ok: afterModifier === before && afterEsc === before,
      before, afterModifier, afterEsc };
  `);

  await run('persist: the map is in localStorage and survives a reload', `
    openSettings();
    const stored = JSON.parse(localStorage.getItem('grit-keybinds-v1') || 'null');
    key('KeyP');
    return { ok: !!stored && stored.back === 'KeyI' && stored.forward === 'KeyS',
      stored };
  `);

  await open(); // reload with the same profile

  await run('reload: the rebound map is active after boot', `
    g.input.locked = true;
    steps(60);
    const map = { ...g.keybinds };
    const withI = hold('KeyI'), withS = hold('KeyS');
    return { ok: map.back === 'KeyI' && map.forward === 'KeyS' && withI > 2 && withS < -2,
      map: { forward: map.forward, back: map.back }, withI, withS };
  `);

  await run('reset: Reset defaults restores W/A/S/D', `
    openSettings();
    document.querySelector('button[data-keybind-reset]').click();
    const after = { ...g.keybinds };
    key('KeyP');
    const withW = hold('KeyW');
    return { ok: after.forward === 'KeyW' && after.back === 'KeyS' && withW < -2,
      after: { forward: after.forward, back: after.back }, withW };
  `);

  await run('audio: sliders move the mixer targets and are clamped', `
    openSettings();
    document.querySelector('[data-set-tab="audio"]').click();
    const slider = document.getElementById('aud-music');
    slider.value = '25';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    const live = { ...g.audio.volumeSettings };
    const stored = JSON.parse(localStorage.getItem('grit-audio-v1') || 'null');
    g.applyAudio({ master: 5, sfx: -2 }); // out of range: clamps
    const clamped = { ...g.audio.volumeSettings };
    g.applyAudio({ master: 0.8, sfx: 0.9 });
    key('KeyP');
    return { ok: live.music === 0.25 && stored && stored.music === 0.25 &&
        clamped.master === 1 && clamped.sfx === 0,
      live, stored, clamped };
  `);

  await open(); // reload again

  await run('reload: the music volume persists', `
    steps(30);
    const v = g.audio.volumeSettings;
    return { ok: v.music === 0.25 && v.master === 0.8 && v.sfx === 0.9, v };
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
