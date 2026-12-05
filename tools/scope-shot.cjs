// GRIT sniper PiP scope screenshots — headless puppeteer.
//
// Arms the sniper (the only scoped weapon, zoom 3.0) and captures the
// first-person view at hip, mid-ADS and full ADS. Verifies the picture-in-
// picture scope overlay: the viewmodel fades out as the circular lens +
// reticle + housing fade in, and the zoomed world shows through the lens.
//
// Usage: node tools/scope-shot.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-scope';

const H = `
const SX = ctx.SX, SZ = ctx.SZ;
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
const findFlat = () => {
  for (let r = 4; r <= 200; r += 5) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = SX + Math.cos(ang) * r, z = SZ + Math.sin(ang) * r;
      const h = ground(x, z);
      if (h < 13 || h > 40) continue;
      if (g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) {
        return { x, z };
      }
    }
  }
  return null;
};
/** Teleport to a flat spot and aim level at the horizon 80 m out. */
const horizon = () => {
  const flat = findFlat();
  if (!flat) return null;
  teleport(flat.x, flat.z);
  const eye = new T.Vector3();
  g.player.eyePosition(eye);
  aimAt(flat.x + 80, eye.y + 0.6, flat.z);
  steps(3);
  return true;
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

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const CTX = {};
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 200));
    return detail;
  };
  const shot = async (name, body) => {
    const pos = await run(name, body);
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    return pos;
  };

  // ---------------------------------------------------------------- setup
  const setup = await run('setup: lock + build chunks', `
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

  // Sanity: the sniper is the scoped weapon; no scope at hip.
  await run('scope: sniper is scoped, others are not', `
    const scoped = (id) => {
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set(''); g.inventory.add(id, 1);
      g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1);
      return g.weapon.scoped;
    };
    return { ok: scoped('sniper') && !scoped('rifle') && !scoped('pistol'),
      sniper: scoped('sniper'), rifle: scoped('rifle') };
  `);

  // hip: viewmodel visible, no scope overlay
  await shot('scope-hip', `
    arm('sniper', ['ammo_556', 10]);
    if (!horizon()) return { ok: false, detail: 'no flat spot' };
    g.render();
    return { ok: true, ads: +g.weapon.ads.toFixed(3), scope: +g.character.scopeAmount.toFixed(3), fov: +g.camera.fov.toFixed(1) };
  `);

  // mid-ADS: scope fading in, viewmodel fading out (ads ~0.7)
  await run('scope-mid-hold', `
    mdown(2);
    steps(30); // ads ~0.55 -> partial scope
    g.render();
    return { ok: true, ads: +g.weapon.ads.toFixed(3), scope: +g.character.scopeAmount.toFixed(3) };
  `);
  await page.screenshot({ path: OUT + '-scope-mid.png' });

  // full ADS: scope fully in, viewmodel hidden (ads ~1.0)
  const full = await run('scope-full-hold', `
    steps(80); // settle to ads ~1.0
    g.render();
    return { ok: true, ads: +g.weapon.ads.toFixed(3), scope: +g.character.scopeAmount.toFixed(3), fov: +g.camera.fov.toFixed(1) };
  `);
  await page.screenshot({ path: OUT + '-scope-full.png' });

  // release: scope fades out, viewmodel restored
  await run('scope-release', `
    mup(2);
    steps(60);
    g.render();
    return { ok: g.character.scopeAmount < 0.01 && g.weapon.ads < 0.01,
      ads: +g.weapon.ads.toFixed(3), scope: +g.character.scopeAmount.toFixed(3) };
  `);
  await page.screenshot({ path: OUT + '-scope-released.png' });

  console.log('\n=== SUMMARY ===');
  console.log('full-ads scope amount:', full && full.scope);
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
