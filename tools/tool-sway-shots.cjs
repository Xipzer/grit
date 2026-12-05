// GRIT tool sway visual capture — headless puppeteer.
// Captures a held melee tool (fireaxe) at rest and after a sharp head turn,
// so the sway magnitude can be reviewed on-screen. Also captures a walking
// frame to show the bob.
//
// Usage: node tools/tool-sway-shots.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-tool-sway';
fs.mkdirSync(OUT, { recursive: true });

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const walkable = (x, z) => ground(x, z) > 12.5 && g.world.slopeAt(x, z) < 0.5;
const teleport = (x, z, off = 0) => { g.player.pos.set(x, ground(x, z) + off, z); g.player.vel.set(0, 0, 0); };
const arm = (id) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(2);
};
const render = () => { g.render(); };
`;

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
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 200));
    return detail;
  };
  const shot = async (name) => {
    const p = OUT + '/' + name + '.png';
    await page.screenshot({ path: p });
    console.log('SHOT ' + name + '  ' + p);
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    let spot = null;
    for (let r = 0; r < 60 && !spot; r += 2) {
      for (let a = 0; a < 16 && !spot; a++) {
        const x = g.player.pos.x + Math.cos(a / 16 * Math.PI * 2) * r;
        const z = g.player.pos.z + Math.sin(a / 16 * Math.PI * 2) * r;
        if (walkable(x, z)) { spot = { x, z }; break; }
      }
    }
    if (!spot) spot = { x: g.player.pos.x, z: g.player.pos.z };
    teleport(spot.x, spot.z);
    g.input.yaw = 0; g.input.pitch = -0.05;
    steps(30);
    return { ok: n >= 49, chunks: n };
  `);

  await run('arm', `arm('fireaxe'); steps(30); return { ok: !!g.character.held };`);

  // 1: at rest (sway settled)
  await run('rest', `g.input.keys.clear(); steps(60); render(); return { ok: true };`);
  await shot('sway-rest');

  // 2: mid head-turn (sway active) — turn sharply and capture at the peak
  await run('turn', `
    const y0 = g.input.yaw;
    for (let i = 0; i < 6; i++) { g.input.yaw = y0 + (0.6 * (i + 1)) / 6; steps(1); }
    steps(3); // a few frames into the spring response
    render();
    return { ok: true, yaw: g.input.yaw - y0 };
  `);
  await shot('sway-turn');

  // 3: walking (bob active) — capture a frame mid-stride
  await run('walk', `
    g.input.yaw = 0; g.input.pitch = -0.05;
    steps(20);
    g.input.keys.add('KeyW');
    steps(8); // mid-stride
    render();
    g.input.keys.delete('KeyW');
    return { ok: true };
  `);
  await shot('sway-walk');

  await browser.close();
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
