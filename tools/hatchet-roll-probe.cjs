// GRIT pickaxe/hatchet roll probe — headless puppeteer.
//
// At the contact keyframe, sweeps the tool's roll (rotation.z, the handle
// axis) at runtime and reports the head's striking direction in CAMERA space
// (so +forward = pointing at the impact / centre of screen). Also captures
// a screenshot per roll for visual review.
//
// The spike/blade direction is measured as the tool-local +X axis (the head
// is offset +X from the handle) expressed in camera space. For the pickaxe
// the spike is along local X; for the hatchet the cutting edge is the +X side.
//
// Usage: node tools/hatchet-roll-probe.cjs [out-prefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/opencode/grit-hatchet-probe';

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
const arm = (id) => {
  g.inventory.slots.fill(null); g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
// Head striking direction in camera space: the tool-local +X axis (head is
// offset +X from the handle) transformed to camera space. forward = -Z,
// right = +X, up = +Y.
const headDir = () => {
  const held = g.character.held;
  held.updateWorldMatrix(true, false);
  const x = new T.Vector3(1, 0, 0).applyQuaternion(held.getWorldQuaternion(new T.Quaternion()));
  // to camera space
  const camQ = new T.Quaternion();
  g.camera.getWorldQuaternion(camQ);
  const cam = x.applyQuaternion(camQ.invert());
  return { right: +cam.x.toFixed(3), up: +cam.y.toFixed(3), forward: +(-cam.z).toFixed(3) };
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

  // For each tool, at the contact keyframe, sweep the roll and report the
  // head direction in camera space.
  const TOOLS = [
    ['stone_pickaxe', 0.48],
    ['stone_hatchet', 0.45],
  ];
  const ROLLS = [-1.57, -1.0, -0.55, -0.2, 0.2, 0.6, 1.0, 1.57];

  for (const [m, contact] of TOOLS) {
    console.log('\n=== ' + m + ' (contact keyframe) ===');
    // arm and drive to contact once to let the arm settle at the keyframe
    await run('arm', `arm(${JSON.stringify(m)}); steps(2); g.weapon.swingT = ${contact}; steps(1); return { ok: true };`);
    for (const roll of ROLLS) {
      const d = await run('probe-' + m + '-' + roll, `
        const held = g.character.held;
        held.rotation.z = ${roll};
        g.weapon.swingT = ${contact};
        steps(1);
        g.render();
        return { ok: true, dir: headDir() };
      `);
      const deg = (roll * 180 / Math.PI).toFixed(0);
      console.log('roll ' + deg.padStart(4) + ' deg  ' + JSON.stringify(d.dir));
      await page.screenshot({ path: OUT + '-' + m + '-r' + deg + '.png' });
    }
  }

  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
