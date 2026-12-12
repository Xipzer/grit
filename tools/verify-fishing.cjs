// GRIT fishing verification - headless puppeteer.
//
// Freezes the rAF loop and validates the early-game fishing loop:
//   - the rod is hand-crafted from 6 wood + 2 cloth
//   - E on open water starts a cast; E on land refuses with a hint
//   - the bite window opens after the countdown and E inside it catches meat
//   - reeling early or letting the window lapse catches nothing
//   - switching the held item drops the line
//
// Usage: node tools/verify-fishing.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const toasts = () => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);
const lastToast = () => { const t = toasts(); return t.length ? t[t.length - 1] : ''; };
const clearBag = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.inventory.selected = 0; };
const arm = (id, n = 1) => { clearBag(); g.inventory.add(id, n); g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1); };
const pressE = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
/** A shore point where a 6 m ray actually lands on the water bed. */
const shore = () => {
  const eye = new window.__THREE.Vector3();
  for (let r = 8; r < 1200; r += 8) for (let a = 0; a < 32; a++) {
    const t = (a / 32) * Math.PI * 2;
    const x = Math.cos(t) * r, z = Math.sin(t) * r;
    const h = g.world.heightAt(x, z);
    if (h < 12.4 || h > 14.5) continue;
    g.player.pos.set(x, h, z);
    g.player.eyePosition(eye);
    for (let k = 0; k < 16; k++) {
      const t2 = (k / 16) * Math.PI * 2;
      const tx = x + Math.cos(t2) * 4, tz = z + Math.sin(t2) * 4;
      const dx = tx - eye.x, dy = 11.5 - eye.y, dz = tz - eye.z;
      const l = Math.hypot(dx, dy, dz);
      const hit = g.world.raycast(eye.x, eye.y, eye.z, dx / l, dy / l, dz / l, 6);
      if (hit && hit.kind === 'terrain' && hit.y < 11.6) return { x, z, wx: hit.x, wz: hit.z };
    }
  }
  return null;
};
const aimAt = (tx, ty, tz) => {
  const e = new window.__THREE.Vector3(); g.player.eyePosition(e);
  const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
/** Aim at the nearest direction whose 6 m ray lands on the water bed.
 *  This is the real player action (face water, then E), and it re-checks
 *  from the current position so a settled player still casts cleanly. */
const aimWater = () => {
  const eye = new window.__THREE.Vector3(); g.player.eyePosition(eye);
  for (let k = 0; k < 32; k++) {
    const t = (k / 32) * Math.PI * 2;
    const tx = g.player.pos.x + Math.cos(t) * 4, tz = g.player.pos.z + Math.sin(t) * 4;
    const dx = tx - eye.x, dy = 11.5 - eye.y, dz = tz - eye.z;
    const l = Math.hypot(dx, dy, dz);
    const hit = g.world.raycast(eye.x, eye.y, eye.z, dx / l, dy / l, dz / l, 6);
    if (hit && hit.kind === 'terrain' && hit.y < 11.6) {
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.asin(dy / l);
      return { x: hit.x, y: hit.y, z: hit.z };
    }
  }
  return null;
};
const SPOT = () => ctx.SPOT;
`;

(async () => {
  const browser = await puppeteer.launch({
    headless: true, // never open a window (house rule)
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
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const CTX = {};
  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(
        new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'),
        CTX,
      );
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  const setup = await run('setup: lock, find a shore, hand-craft the rod', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(60);
    const spot = shore();
    if (!spot) return { ok: false, reason: 'no shore' };
    g.player.pos.set(spot.x, g.world.heightAt(spot.x, spot.z), spot.z);
    g.player.vel.set(0, 0, 0);
    steps(5);
    clearBag();
    g.inventory.add('wood', 6); g.inventory.add('cloth', 2);
    g.menus.toggle('craft');
    const button = document.querySelector('button[data-recipe="fishing_rod"]');
    const disabled = !button || button.disabled;
    if (button) button.click();
    g.menus.close();
    const crafted = g.inventory.count('fishing_rod') === 1;
    return { ok: !disabled && crafted, spot, crafted, wood: g.inventory.count('wood'), cloth: g.inventory.count('cloth') };
  `);
  CTX.SPOT = setup.spot;

  await run('cast: E at open water starts a cast, E on land refuses', `
    arm('fishing_rod');
    const w = aimWater(); steps(1);
    pressE(); steps(1);
    const cast = !!w && !!g.interact.fishing;
    pressE(); steps(1); // reel in early, clears the cast
    const cleared = !g.interact.fishing;
    aimAt(SPOT().x, g.world.heightAt(SPOT().x, SPOT().z) + 0.1, SPOT().z); steps(1);
    pressE(); steps(1);
    const refused = !g.interact.fishing && /open water/i.test(lastToast());
    return { ok: cast && cleared && refused, cast, cleared, refused, toast: lastToast(), water: w };
  `);

  await run('bite: E inside the window catches meat', `
    arm('fishing_rod');
    aimWater(); steps(1);
    pressE(); steps(1);
    let waited = 0;
    while (g.interact.fishing && g.interact.fishing.biteIn > 0 && waited < 60 * 12) { steps(1); waited++; }
    const f = g.interact.fishing;
    const biting = !!f && f.biteIn === 0 && f.biteLeft > 0;
    const before = g.inventory.count('meat');
    pressE(); steps(1);
    const after = g.inventory.count('meat');
    return { ok: biting && after > before && !g.interact.fishing, biting, before, after, waited };
  `);

  await run('miss: early reel or a lapsed window catches nothing', `
    arm('fishing_rod');
    const meat0 = g.inventory.count('meat');
    aimWater(); steps(1);
    pressE(); steps(1);
    pressE(); steps(1); // early
    const early = g.inventory.count('meat') === meat0 && /too early/i.test(lastToast());
    aimWater(); steps(1);
    pressE(); steps(1);
    let waited = 0;
    while (g.interact.fishing && waited < 60 * 12) { steps(1); waited++; }
    const lapsed = !g.interact.fishing && g.inventory.count('meat') === meat0 && /got away/i.test(lastToast());
    return { ok: early && lapsed, early, lapsed, meat0, toast: lastToast() };
  `);

  await run('switch: changing the held item drops the line', `
    arm('fishing_rod');
    aimWater(); steps(1);
    pressE(); steps(1);
    const cast = !!g.interact.fishing;
    g.inventory.add('wood', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('wood'));
    steps(1);
    return { ok: cast && !g.interact.fishing, cast, after: !!g.interact.fishing };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
