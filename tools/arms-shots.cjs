// GRIT animated-arms viewmodel screenshots — headless puppeteer.
//
// Arms each of the 4 guns, aims level at the horizon, and captures the
// first-person viewmodel at hip and ADS (plus one mid-fire rifle shot).
// Verifies the GodotFPS-Template arms + CC0 guns read BF6/CoD-style:
// muzzle near the crosshair (slightly below-right at hip), stock low-right,
// barrel reading forward, both hands visibly on the gun.
//
// Usage: node tools/arms-shots.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-arms';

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

  // Sanity: the animated arms rig is live.
  const rig = await run('arms rig: armsRoot present + visible when armed', `
    const armIt = (id) => {
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set(''); g.inventory.add(id, 1);
      g.inventory.setSelected(g.inventory.slots.indexOf(id)); steps(1);
    };
    // Weapons-lane viewmodel: the rigged FP body (armsRoot) stays visible for
    // every held item (guns, tools, bow), and the held gun is the character's
    // own object, not a child of a handR bone. Check that contract.
    armIt('pistol');
    const r1 = g.character.armsRoot;
    const vis1 = !!r1 && r1.visible;
    armIt('spear');
    const vis2 = !!r1 && r1.visible;
    armIt('pistol');
    const gun = g.character.heldId === 'pistol' && !!g.character.held;
    return { ok: vis1 && vis2 && gun, vis1, vis2, gun };
  `);

  const GUNS = [
    ['pistol', ['ammo_9', 32]],
    ['rifle', ['ammo_556', 60]],
    ['sniper', ['ammo_556', 10]],
    ['shotgun', ['ammo_12', 8]],
    ['ak47', ['ammo_762', 60]],
    ['suomi', ['ammo_9', 80]],
    ['luger', ['ammo_9', 16]],
  ];

  for (const [gun, ammo] of GUNS) {
    // hip: ready frame, no ADS
    await shot('arms-' + gun + '-hip', `
      arm(${JSON.stringify(gun)}, ${JSON.stringify(ammo)});
      if (!horizon()) return { ok: false, detail: 'no flat spot' };
      steps(30); // let the equip raise (EQUIP_DUR 0.32 s) finish before capture
      g.render();
      return { ok: true, ads: +g.weapon.ads.toFixed(3), fov: +g.camera.fov.toFixed(1) };
    `);
    // ADS: RMB must be HELD across the screenshot (the ads lerp + FOV zoom
    // only persist while aimHeld is true), so hold in one evaluate, shoot,
    // then release in a second one.
    const adsPos = await run('arms-' + gun + '-ads', `
      mdown(2);
      steps(70);
      g.render();
      return { ok: true, ads: +g.weapon.ads.toFixed(3), fov: +g.camera.fov.toFixed(1) };
    `);
    await page.screenshot({ path: OUT + '-arms-' + gun + '-ads.png' });
    await run('arms-' + gun + '-ads-release', `
      mup(2);
      steps(40);
      return { ok: g.weapon.ads < 0.01, ads: +g.weapon.ads.toFixed(3) };
    `);
    if (!adsPos || !adsPos.ok) console.log('  (ads shot captured in released state!)');
  }

  // mid-fire rifle: fire clip running + recoil kick on the arms root
  await shot('arms-rifle-firing', `
    arm('rifle', ['ammo_556', 60]);
    if (!horizon()) return { ok: false, detail: 'no flat spot' };
    const root = g.character.armsRoot;
    const z0 = root.position.z;
    mdown(0);
    steps(1);
    mup(0);
    steps(4); // ~66 ms — mid-clip (rifle_fire is 0.33 s)
    const running = g.character.fireAction && g.character.fireAction.isRunning();
    g.render();
    return { ok: true, running, kick: +(root.position.z - z0).toFixed(4) };
  `);

  console.log('\n=== SUMMARY ===');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
