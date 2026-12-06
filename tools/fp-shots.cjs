// GRIT first-person viewmodel shots — headless puppeteer.
// Captures held items in named states so the rig, hip/ADS framing, reload
// beats, melee contact and bow draw can be reviewed frame by frame.
//
// Usage: GRIT_PORT=4190 node tools/fp-shots.cjs <outPrefix> <shot> [<shot> ...]
//   shot = <item>:<state>[@<param>]
//   states: hip | ads | sprint | fire (3 frames after a shot) |
//           reload@<phase> | reloadEmpty@<phase> | swing@<swingT> | draw@<0..1> |
//           walk | look (mid yaw sway)
// Example: node tools/fp-shots.cjs /tmp/opencode/fp rifle:hip rifle:ads rifle:reload@0.3
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-fp';
const SHOTS = process.argv.slice(3);
const AMMO = {
  pistol: 'ammo_9', luger: 'ammo_9', uzi: 'ammo_9', suomi: 'ammo_9',
  rifle: 'ammo_556', m16: 'ammo_556', ak47: 'ammo_762', sniper: 'ammo_556',
  shotgun: 'ammo_12', bow: 'arrow',
};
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
const canvas = document.querySelector('canvas');
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const arm = (id, ammo) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set(''); g.character.setHeld(null);
  if (ammo) g.inventory.add(ammo, 200);
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(40);
  const ch = g.character; ch.swayX = ch.swayY = ch.swayVX = ch.swayVY = 0;
};
`;
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.text().slice(0, 200)); });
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
    catch (e) { return { ok: false, error: String(e).slice(0, 400) }; }
  };
  console.log('setup', JSON.stringify(await run(`
    g.input.locked = true;
    for (let i = 0; i < 400; i++) { g.update(DT); let n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    const flat = findFlat();
    if (flat) { g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    g.input.yaw = 0.0; g.input.pitch = -0.05;
    steps(3);
    return { ok: !!flat };
  `)));
  for (const spec of SHOTS) {
    const [item, stateFull] = spec.split(':');
    const [state, param] = (stateFull || 'hip').split('@');
    const p = param === undefined ? 'null' : Number(param);
    const r = await run(`
      const item = ${JSON.stringify(item)}, state = ${JSON.stringify(state)}, p = ${p};
      arm(item, ${JSON.stringify(AMMO[item] || null)});
      const w = g.weapon;
      if (state === 'ads') { mdown(2); steps(40); }
      else if (state === 'sprint') {
        g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft'); steps(40);
      } else if (state === 'walk') { g.input.keys.add('KeyW'); steps(23); }
      else if (state === 'look') { for (let i = 0; i < 8; i++) { g.input.yaw += 0.03; g.update(DT); } }
      else if (state === 'fire') { mdown(0); steps(1); mup(0); steps(p === null ? 3 : p); }
      else if (state === 'reload' || state === 'reloadEmpty') {
        if (state === 'reloadEmpty') { w.mag = 0; } else { w.mag = Math.max(1, w.mag - 3); }
        w.startReload();
        const dur = w.reloadT;
        const n = Math.round((dur * p) / DT);
        steps(Math.max(1, n));
      } else if (state === 'swing') {
        mdown(0); steps(1); mup(0);
        let guard = 0;
        while (w.swingT < p && w.swingT > 0 && guard++ < 200) g.update(1 / 240);
      } else if (state === 'draw') {
        mdown(0); steps(1);
        let guard = 0;
        while (w.drawT < p && guard++ < 400) g.update(1 / 240);
      }
      const zoom = ${JSON.stringify(process.env.ZOOM || '')};
      if (zoom) {
        const [x, y, w2, h2] = zoom.split(',').map(Number);
        g.vmCamera.setViewOffset(1280, 720, x, y, w2, h2);
        g.camera.setViewOffset(1280, 720, x, y, w2, h2);
      }
      g.render();
      if (zoom) { g.vmCamera.clearViewOffset(); g.camera.clearViewOffset(); }
      const res = { ok: true, ads: +w.ads.toFixed(2), mag: w.mag, reloading: w.reloading, swingT: +w.swingT.toFixed(2), drawT: +w.drawT.toFixed(2) };
      return res;
    `);
    const file = OUT + '-' + spec.replace(/[:@]/g, '_') + '.png';
    await page.screenshot({ path: file });
    console.log(spec.padEnd(24), JSON.stringify(r));
    await run(`mup(0); mup(2); g.input.keys.clear(); g.input.harvestHeld = false; g.input.aimHeld = false; steps(2); return {ok:true}`);
  }
  if (errs.length) console.log('PAGE ERRORS', JSON.stringify(errs.slice(0, 8)));
  await browser.close();
  process.exit(0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
