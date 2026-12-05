// GRIT gun idle-pose capture — headless puppeteer.
// Arms a gun (no reload) and captures the first-person viewmodel at the ready
// (hip) pose, so the reload poses can be designed relative to where the gun
// normally sits.
// Usage: node tools/gun-idle-shots.cjs [out-prefix]
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-gun-idle';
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
const GUNS = [['pistol', 'ammo_9'], ['rifle', 'ammo_556'], ['shotgun', 'ammo_12']];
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
  const run = async (name, body) => {
    let detail;
    try { detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();')); }
    catch (e) { detail = { ok: false, error: String(e).slice(0, 300) }; }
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
    return { ok: !!flat, arms: !!(g.character.armsRoot && g.character.armsRoot.visible) };
  `);
  for (const [gun, ammo] of GUNS) {
    const r = await run('idle-' + gun, `
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set('');
      g.inventory.add(${JSON.stringify(gun)}, 1);
      g.inventory.add(${JSON.stringify(ammo)}, 100);
      g.inventory.setSelected(g.inventory.slots.indexOf(${JSON.stringify(gun)}));
      g.weapon.recoil = 0;
      steps(30);
      return { ok: true, ads: +g.weapon.ads.toFixed(2) };
    `);
    console.log('idle ' + gun + '  ' + JSON.stringify(r));
    await page.screenshot({ path: OUT + '-' + gun + '.png' });
  }
  await browser.close();
  process.exit(0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
