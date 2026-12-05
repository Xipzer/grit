// GRIT reload motion probe — headless puppeteer.
//
// Reports the held gun's CAMERA-SPACE position (x right, y up, z forward) at
// the idle pose and at each reload phase, so the hand-authored reload poses
// can be measured against the actual motion the baked clip produces.
// Usage: node tools/reload-probe.cjs
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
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
// Held gun centre in camera space (x right, y up, forward = -z).
const camPos = () => {
  const held = g.character.held;
  if (!held) return null;
  held.updateWorldMatrix(true, false);
  const p = new T.Vector3();
  new T.Box3().setFromObject(held).getCenter(p);
  const cw = new T.Vector3();
  g.camera.getWorldPosition(cw);
  const q = new T.Quaternion();
  g.camera.getWorldQuaternion(q).invert();
  const d = p.sub(cw).applyQuaternion(q);
  return { x: +d.x.toFixed(3), y: +d.y.toFixed(3), fwd: +(-d.z).toFixed(3) };
};
`;
const GUNS = [['pistol', 'ammo_9', 8], ['rifle', 'ammo_556', 30], ['shotgun', 'ammo_12', 2], ['sniper', 'ammo_556', 5], ['suomi', 'ammo_9', 71]];
const PHASES = [0, 0.15, 0.35, 0.55, 0.75, 0.9];
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  const run = async (body) => {
    try { return await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();')); }
    catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  };
  await run(`
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    const flat = findFlat();
    if (flat) { g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    g.input.yaw = 0.0; g.input.pitch = -0.08;
    steps(3);
    return { ok: true };
  `);
  for (const [gun, ammo, magSize] of GUNS) {
    await run(`
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set('');
      g.inventory.add(${JSON.stringify(gun)}, 1);
      g.inventory.add(${JSON.stringify(ammo)}, 100);
      g.inventory.setSelected(g.inventory.slots.indexOf(${JSON.stringify(gun)}));
      g.weapon.mag = Math.max(1, ${magSize} >> 1);
      g.weapon.recoil = 0;
      steps(30);
      return { ok: true };
    `);
    const idle = await run('return { ok: true, pos: camPos() };');
    console.log('\n=== ' + gun + ' ===  idle ' + JSON.stringify(idle.pos));
    await run(`g.weapon.startReload(); return { ok: true, dur: +g.weapon.reloadDur.toFixed(2) };`);
    const targets = PHASES.slice(1);
    let last = 0;
    for (let f = 0; f < 220 && targets.length; f++) {
      const r = await run('g.update(DT); return { ok: true, p: g.weapon.reloadPhase, reloading: g.weapon.reloading, pos: camPos() };');
      if (!r.ok) break;
      const crossed = targets.filter((t) => last < t && r.p >= t);
      for (const t of crossed) console.log('  p' + String(t).replace('0.', '') + '  ' + JSON.stringify(r.pos));
      last = r.p;
      if (!r.reloading) break;
    }
  }
  await browser.close();
  process.exit(0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
