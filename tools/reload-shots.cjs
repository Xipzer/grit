// GRIT reload inspection — headless puppeteer.
//
// Arms each gun class, starts a reload, and captures the first-person
// viewmodel as the reload plays (at fixed reloadPhase values). Shows what the
// current reload looks like (baked template clip via the handR bone, or the
// procedural dip fallback) so the hand-authored per-class poses can be
// designed against it.
//
// Usage: node tools/reload-shots.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-reload';

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const findFlat = () => {
  for (let r = 4; r <= 200; r += 5) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = g.player.pos.x + Math.cos(ang) * r, z = g.player.pos.z + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) return { x, z };
    }
  }
  return null;
};
`;

// [gunId, ammoId, magSize]
const GUNS = [
  ['pistol', 'ammo_9', 8],
  ['rifle', 'ammo_556', 30],
  ['shotgun', 'ammo_12', 2],
  ['sniper', 'ammo_556', 5],
  ['suomi', 'ammo_9', 71],
];
const PHASES = [0.15, 0.35, 0.55, 0.75, 0.9];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    const flat = findFlat();
    if (flat) { g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    g.input.yaw = 0.0; g.input.pitch = -0.08;
    steps(3);
    return { ok: !!flat, chunks: n, armsVisible: !!(g.character.armsRoot && g.character.armsRoot.visible) };
  `);

  for (const [gun, ammo, magSize] of GUNS) {
    // Arm the gun with a partial mag + reserve so startReload() is a normal
    // (non-empty) reload.
    const arm = await run('arm-' + gun, `
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set('');
      g.inventory.add(${JSON.stringify(gun)}, 1);
      g.inventory.add(${JSON.stringify(ammo)}, 100);
      g.inventory.setSelected(g.inventory.slots.indexOf(${JSON.stringify(gun)}));
      steps(2);
      g.weapon.mag = Math.max(1, ${magSize} >> 1);
      g.weapon.recoil = 0;
      g.weapon.startReload();
      return { ok: g.weapon.reloading, mag: g.weapon.mag, dur: +g.weapon.reloadDur.toFixed(2) };
    `);
    console.log('arm ' + gun + '  ' + JSON.stringify(arm));
    if (!arm.ok) continue;

    // Play the reload frame-by-frame; capture as reloadPhase crosses targets.
    const targets = PHASES.slice();
    let lastPhase = 0;
    for (let f = 0; f < 220 && targets.length; f++) {
      const r = await run('step-' + gun, `
        g.update(DT);
        const p = g.weapon.reloadPhase;
        return { ok: true, p: +p.toFixed(3), reloading: g.weapon.reloading };
      `);
      if (!r.ok) break;
      const crossed = targets.filter((t) => lastPhase < t && r.p >= t);
      for (const t of crossed) {
        await page.screenshot({ path: OUT + '-' + gun + '-p' + String(t).replace('0.', '') + '.png' });
      }
      if (crossed.length) console.log('  ' + gun + ' captured phase ' + crossed.join(', ') + ' (p=' + r.p + ')');
      lastPhase = r.p;
      if (!r.reloading) { console.log('  ' + gun + ' reload ended at p=' + r.p); break; }
    }
  }

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
