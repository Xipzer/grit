// Matched prop captures: same seed-123 world spot, camera and framing every
// run, so before/after images differ only by prop presentation.
// Captures oak, boulder, bush, road barrel and the shore tree line.
// Usage: node tools/prop-shots.cjs <outDir>
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/prop-shots';

(async () => {
  const browser = await pp.launch({
    headless: true, // never open a window (house rule)
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio'],
  });
  try {
    fs.mkdirSync(OUT, { recursive: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
    // dist: camera distance, dy: look target above the object's base.
    const FRAME = {
      oak: { dist: 10, dy: 4 }, rock: { dist: 6, dy: 0.6 },
      bush: { dist: 3, dy: 0.6 }, barrel: { dist: 3.5, dy: 0.5 },
      shore: { dist: 0, dy: 0 },
    };
    const views = await page.evaluate((FRAME) => {
      const g = window.__game, T = window.__terrain;
      g.input.locked = true;
      g.creatures.setEnabled(false);
      const spot = (target, nearWater = false, offset = 0) => {
        for (let r = 16; r < 1400; r += 8) {
          for (let a = 0; a < 48; a++) {
            const t = ((a + offset) / 48) * Math.PI * 2;
            const x = Math.cos(t) * r, z = Math.sin(t) * r;
            const h = g.world.heightAt(x, z);
            if (h < 13) continue;
            if (nearWater && Math.abs(h - 12.35) > 1.2) continue;
            if (T.biomeAt(x, z, g.seed) === target) return { x, z };
          }
        }
        return null;
      };
      // A camera spot at distance d with ground level with the prop, so the
      // prop is not buried in a cliff.
      const camSpot = (o, d) => {
        const ho = g.world.heightAt(o.x, o.z);
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4;
          const cx = o.x + Math.sin(a) * d, cz = o.z + Math.cos(a) * d;
          if (Math.abs(g.world.heightAt(cx, cz) - ho) > 1.0) continue;
          if (g.world.slopeAt(cx, cz) > 0.35) continue;
          return { cx, cz };
        }
        return null;
      };
      const findObj = (type, biome, frame, maxScale = Infinity) => {
        for (let attempt = 0; attempt < 8; attempt++) {
          const s = spot(biome, false, attempt * 6);
          if (!s) continue;
          g.player.spawn(s.x, g.world.heightAt(s.x, s.z) + 0.02, s.z);
          for (let i = 0; i < 150; i++) g.update(1 / 60);
          const near = g.world.objectsNear(s.x, s.z, 110)
            .filter(o => o.type === type && o.hp > 0 && o.scale <= maxScale && g.world.slopeAt(o.x, o.z) < 0.3)
            .sort((a, b) => Math.hypot(a.x - s.x, a.z - s.z) - Math.hypot(b.x - s.x, b.z - s.z));
          for (const o of near) {
            const cam = camSpot(o, frame.dist);
            if (cam) return { x: o.x, y: o.y, z: o.z, cx: cam.cx, cz: cam.cz, dy: frame.dy, dist: frame.dist };
          }
        }
        return null;
      };
      return {
        spawn: { ...g.world.findSpawn(), dy: 0, dist: 0, yaw: 0.7 },
        oak: findObj('tree_oak', 'forest', FRAME.oak, 6),
        rock: findObj('boulder', 'rock', FRAME.rock),
        bush: findObj('bush', 'jungle', FRAME.bush),
        barrel: findObj('barrel', 'grass', FRAME.barrel),
        shore: { ...spot('grass', true), dy: FRAME.shore.dy, dist: 0 },
      };
    }, FRAME);
    for (const [name, v] of Object.entries(views)) {
      if (!v) throw new Error(`no ${name} spot`);
      await page.evaluate(({ v, name }) => {
        const g = window.__game;
        const x = v.dist ? v.cx : v.x;
        const z = v.dist ? v.cz : v.z;
        g.player.spawn(x, g.world.heightAt(x, z) + 0.02, z);
        if (v.dist) {
          const dx = v.x - x, dz = v.z - z;
          g.input.yaw = Math.atan2(-dx, -dz);
          const eye = g.world.heightAt(x, z) + g.player.eyeHeight;
          g.input.pitch = Math.atan2(v.y + v.dy - eye, Math.hypot(dx, dz));
        } else {
          g.input.yaw = v.yaw ?? Math.atan2(-v.x, -v.z);
          g.input.pitch = -0.08;
        }
        for (let i = 0; i < 12; i++) g.update(1 / 60);
        g.render();
      }, { v, name });
      const canvas = await page.$('canvas');
      await canvas.screenshot({ path: `${OUT}/${name}.png` });
      console.log(`${name}: ${v.x.toFixed(1)},${v.z.toFixed(1)} -> ${OUT}/${name}.png`);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
