// v0.9 atmosphere & feel verification (headless puppeteer):
//   - sky (three.js Sky addon + night patch) at 4 times of day
//   - night: stars + moon disc
//   - harvest: particle burst mid-flight + crosshair pickup label
//
// Usage: node tools/verify-atmosphere.cjs [outDir]
// Requires: npm run build && preview on port 4173.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123';
const OUT = process.argv[2] || '/tmp/opencode/grit-atmo';

const H = `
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
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
`;

async function shoot(page, name, body, ctx) {
  const detail = await page.evaluate(
    new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'),
    ctx,
  );
  await page.screenshot({ path: path.join(OUT, name) });
  console.log('SHOT  ' + name + '  ' + JSON.stringify(detail).slice(0, 200));
  return detail;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });

  const pageErrors = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  // rAF shim: drive the game loop manually for deterministic frames.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  // ---------------------------------------------------------- sky: noon
  await page.goto(BASE + '&time=12', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  const setup = await page.evaluate(new Function('ctx', 'return (function () { ' + H + `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 500; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    return { chunks: n, sx: g.player.pos.x, sz: g.player.pos.z };
  ` + '})();'), {});
  const CTX = { SX: setup.sx, SZ: setup.sz };

  await shoot(page, 'sky-noon.png', `
    g.input.keys.clear();
    g.input.pitch = 0.45;
    steps(4);
    return { ok: true, chunks: ${setup.chunks} };
  `, CTX);

  // -------------------------------------------------- harvest particles
  const harvest = await page.evaluate(new Function('ctx', 'return (function () { ' + H + `
    const objs = g.world.objectsNear(ctx.SX, ctx.SZ, 150);
    const trees = objs.filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
      .sort((a, b) => dist(a.x, a.z, ctx.SX, ctx.SZ) - dist(b.x, b.z, ctx.SX, ctx.SZ));
    const t = trees[0];
    if (!t) return { ok: false, detail: 'no tree' };
    const ang = Math.atan2(t.z - ctx.SZ, t.x - ctx.SX);
    teleport(t.x - Math.cos(ang) * 3, t.z - Math.sin(ang) * 3);
    aimAt(t.x, t.y + 1.2, t.z);
    steps(2);
    g.inventory.add('stone_hatchet', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
    const hp0 = t.hp;
    g.input.harvestHeld = true;
    // run until the first hit lands (progress >= 1), then a few more frames
    // so the burst is mid-flight when we screenshot.
    let hit = false;
    for (let i = 0; i < 80 && !hit; i++) { g.update(DT); hit = t.hp < hp0; }
    steps(6);
    g.input.harvestHeld = false;
    const pickup = document.getElementById('pickup');
    return {
      ok: hit,
      hp: t.hp,
      wood: g.inventory.count('wood'),
      pickupVisible: pickup && pickup.classList.contains('in') && pickup.textContent.length > 0,
      pickupText: pickup && pickup.textContent,
      particleCount: (function () {
        const p = g.particles.points.geometry.getAttribute('position');
        let n = 0;
        for (let i = 0; i < p.count; i++) if (p.getY(i) > -100) n++;
        return n;
      })(),
    };
  ` + '})();'), CTX);
  await page.screenshot({ path: path.join(OUT, 'particles-harvest.png') });
  console.log('SHOT  particles-harvest.png  ' + JSON.stringify(harvest).slice(0, 250));

  // ---------------------------------------------------------- sky: night
  await page.goto(BASE + '&time=0', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  await page.evaluate(new Function('ctx', 'return (function () { ' + H + `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 500; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    return n;
  ` + '})();'), CTX);

  await shoot(page, 'sky-midnight.png', `
    g.input.keys.clear();
    g.input.pitch = 0.9;
    steps(4);
    const su = g.sky.material.uniforms;
    return {
      ok: true,
      nightMix: su.uNightMix.value,
      starOpacity: g.stars.material.opacity,
      moonI: su.uMoonI.value,
    };
  `, CTX);

  // --------------------------------------------------------- sky: sunset
  await page.goto(BASE + '&time=18', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  await page.evaluate(new Function('ctx', 'return (function () { ' + H + `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 500; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    return n;
  ` + '})();'), CTX);

  await shoot(page, 'sky-sunset.png', `
    g.input.keys.clear();
    g.input.pitch = 0.15;
    steps(4);
    const su = g.sky.material.uniforms;
    return { ok: true, nightMix: su.uNightMix.value };
  `, CTX);

  // --------------------------------------------------------- sky: sunrise
  await page.goto(BASE + '&time=6', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  await page.evaluate(new Function('ctx', 'return (function () { ' + H + `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 500; i++) {
      g.update(DT);
      n = 0;
      for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    return n;
  ` + '})();'), CTX);

  await shoot(page, 'sky-sunrise.png', `
    g.input.keys.clear();
    g.input.pitch = 0.15;
    steps(4);
    const su = g.sky.material.uniforms;
    return { ok: true, nightMix: su.uNightMix.value };
  `, CTX);

  // ------------------------------------------------------------- report
  const realErrors = pageErrors.filter(
    (e) => !e.includes('favicon') && !e.includes('Failed to load resource'),
  );
  console.log('\npage errors: ' + (realErrors.length ? JSON.stringify(realErrors) : 'none'));
  await browser.close();
  process.exit(realErrors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
