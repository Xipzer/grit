// GRIT crosshair-state shots — headless puppeteer.
//
// Captures the crosshair idle, over a harvestable tree, and over a placed
// workbench, so the target-aware states (colour + gap) can be eyeballed.
//
// Usage: node tools/crosshair-shots.cjs [port] [outPrefix]
// Requires: npm run build && npm run preview (default port 4174).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const PORT = process.argv[2] || '4174';
const OUT = process.argv[3] || '/tmp/opencode/grit-crosshair';
const URL = `http://localhost:${PORT}/?menu=0&fresh=1&seed=123&time=12&sandbox=1`;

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
  await page.waitForFunction('!!window.__game', { timeout: 90000, polling: 100 });

  const setup = `
    const g = window.__game;
    const DT = 1 / 60;
    const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    steps(600);
    const aimAt = (tx, ty, tz) => {
      const e = new window.__THREE.Vector3();
      g.player.eyePosition(e);
      const dx = tx - e.x, dy = ty - e.y, dz = tz - e.z;
      const l = Math.hypot(dx, dy, dz);
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
      steps(4);
    };
  `;

  // Idle: look at the sky.
  await page.evaluate(new Function('return (function () {' + setup + `
    g.input.yaw = 0.6; g.input.pitch = 0.5; steps(4); g.render(); return true; })()`));
  await page.screenshot({ path: OUT + '-idle.png' });

  // Harvestable: stand back from the nearest oak and aim at its trunk.
  await page.evaluate(new Function('return (function () {' + setup + `
    const p = g.player.pos;
    const trees = g.world.objectsNear(p.x, p.z, 60).filter((o) => o.type === 'tree_oak');
    if (!trees.length) return null;
    const t = trees[0];
    const d = 4;
    g.player.pos.set(t.x + d, g.world.heightAt(t.x + d, t.z) + 0.5, t.z);
    g.player.vel.set(0, 0, 0);
    steps(6);
    aimAt(t.x, t.y + 1.2, t.z);
    g.render();
    return g.interact.target?.name ?? null;
  })()`));
  await page.screenshot({ path: OUT + '-object.png' });

  // Station: place a workbench in front of the player and aim at it.
  await page.evaluate(new Function('return (function () {' + setup + `
    const p = g.player.pos;
    const gx = Math.round(p.x) + 2, gz = Math.round(p.z);
    const by = g.world.heightAt(gx, gz);
    g.world.setPlaced({ id: g.world.placedKey(gx, gz), type: 'workbench1', x: gx, y: by, z: gz });
    steps(6);
    g.player.pos.set(gx - 2, by + 0.5, gz);
    g.player.vel.set(0, 0, 0);
    steps(6);
    aimAt(gx, by + 0.8, gz);
    g.render();
    return g.interact.target?.name ?? null;
  })()`));
  await page.screenshot({ path: OUT + '-station.png' });

  console.log('WROTE ' + OUT + '-idle.png, -object.png, -station.png');
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
