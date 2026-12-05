// GRIT melee arm-rotation probe — headless puppeteer.
//
// Maps the rightArm rotation space: for the fireaxe, capture the viewmodel at
// a grid of (rotation.x, rotation.z) values so the per-weapon swing arcs can be
// designed against the actual on-screen motion.
//
// Usage: node tools/melee-probe.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-melee-probe';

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
const arm = (id) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
// Set the rightArm rotation directly (bypass the swing) and render without
// stepping (a step would run the decay branch and shrink the rotation).
const pose = (x, z) => {
  const arm = g.character.rightArm;
  arm.rotation.set(x, 0, z);
  g.render();
  return { ok: true, x: +arm.rotation.x.toFixed(2), z: +arm.rotation.z.toFixed(2) };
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
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 160));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    const flat = findFlat();
    if (flat) { g.player.pos.set(flat.x, ground(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    g.input.yaw = 0.7; g.input.pitch = -0.05;
    steps(3);
    return { ok: !!flat, chunks: n };
  `);

  // Map the x axis (pitch) at z=0, and the z axis (lateral) at x=0.
  for (const x of [-1.4, -0.8, -0.4, 0, 0.4, 0.8]) {
    await run('probe-x' + x, `arm('fireaxe'); steps(2); return pose(${x}, 0);`);
    await page.screenshot({ path: OUT + '-x' + x + '.png' });
  }
  for (const z of [-0.6, -0.3, 0.3, 0.6]) {
    await run('probe-z' + z, `arm('fireaxe'); steps(2); return pose(0, ${z});`);
    await page.screenshot({ path: OUT + '-z' + z + '.png' });
  }

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
