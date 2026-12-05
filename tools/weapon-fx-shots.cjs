// GRIT weapon FX screenshots — headless puppeteer.
//
// Captures the muzzle flash on the first frame after a shot, mid-reload, and
// the hip->ADS transition midpoint for each gun, so viewmodel/feedback work
// can be eyeballed without playing.
//
// Usage: node tools/weapon-fx-shots.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-fx';

const H = `
const g = window.__game;
const T = window.__THREE;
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
const horizon = () => {
  const flat = findFlat();
  if (!flat) return false;
  g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z);
  g.player.vel.set(0, 0, 0);
  const eye = new T.Vector3();
  g.player.eyePosition(eye);
  const dx = flat.x + 80 - eye.x, dy = 0.6, dz = flat.z - eye.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.asin(dy / l);
  steps(3);
  return true;
};
const canvas = document.querySelector('canvas');
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const arm = (id, ammo, n) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set('');
  if (ammo) g.inventory.add(ammo, n ?? 60);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(2);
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
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 200));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    if (!horizon()) return { ok: false, detail: 'no flat spot' };
    return { ok: true, chunks: n };
  `);

  const GUNS = [
    ['pistol', 'ammo_9'],
    ['rifle', 'ammo_556'],
    ['shotgun', 'ammo_12'],
    ['ak47', 'ammo_762'],
    ['suomi', 'ammo_9'],
    ['luger', 'ammo_9'],
  ];

  for (const [gun, ammo] of GUNS) {
    // Muzzle flash: fire, advance ONE frame, render.
    await run('flash-' + gun, `
      arm(${JSON.stringify(gun)}, ${JSON.stringify(ammo)});
      if (!horizon()) return { ok: false, detail: 'no flat spot' };
      mdown(0); steps(1); mup(0);
      g.render();
      const s = g.character.flashSprite;
      return { ok: !!s && s.visible, flashT: +g.character.flashT.toFixed(3), light: +g.character.flashLight.intensity.toFixed(1) };
    `);
    await page.screenshot({ path: OUT + '-flash-' + gun + '.png' });

    // Reload midpoint.
    await run('reload-' + gun, `
      arm(${JSON.stringify(gun)}, ${JSON.stringify(ammo)});
      if (!horizon()) return { ok: false, detail: 'no flat spot' };
      mdown(0); steps(1); mup(0); steps(3);
      g.weapon.startReload();
      steps(18);
      g.render();
      return { ok: g.weapon.reloading, phase: +g.weapon.reloadPhase.toFixed(2) };
    `);
    await page.screenshot({ path: OUT + '-reload-' + gun + '.png' });
  }

  // ADS transition midpoint (rifle): hold RMB for ~7 frames, capture.
  await run('ads-mid-rifle', `
    arm('rifle', 'ammo_556');
    if (!horizon()) return { ok: false, detail: 'no flat spot' };
    mdown(2);
    steps(7);
    g.render();
    return { ok: true, ads: +g.weapon.ads.toFixed(2), fov: +g.camera.fov.toFixed(1) };
  `);
  await page.screenshot({ path: OUT + '-ads-mid-rifle.png' });
  await run('ads-release', `mup(2); steps(40); return { ok: g.weapon.ads < 0.01 };`);

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
