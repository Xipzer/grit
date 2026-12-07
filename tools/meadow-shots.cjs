// Matched seed-123 meadow captures: same biome spots, yaw and pitch every run,
// so before/after images differ only by the decoration change.
// Usage: node tools/meadow-shots.cjs <outDir>
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/meadow-shots';

(async () => {
  const browser = await pp.launch({ executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    fs.mkdirSync(OUT, { recursive: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
    const views = await page.evaluate(() => {
      const g = window.__game, T = window.__terrain;
      const find = (target, nearWater = false) => {
        for (let r = 16; r < 1400; r += 8) {
          for (let a = 0; a < 48; a++) {
            const t = (a / 48) * Math.PI * 2;
            const x = Math.cos(t) * r, z = Math.sin(t) * r;
            const h = g.world.heightAt(x, z);
            if (h < 13) continue;
            if (nearWater && Math.abs(h - 12.35) > 1.2) continue;
            if (T.biomeAt(x, z, g.seed) === target) return { x, z, yaw: nearWater ? Math.atan2(-x, -z) : 0.7, pitch: -0.08 };
          }
        }
        return null;
      };
      return {
        grass: find('grass'), forest: find('forest'), jungle: find('jungle'),
        snow: find('snow'), desert: find('desert'), rock: find('rock'),
        shore: find('grass', true),
      };
    });
    for (const [name, v] of Object.entries(views)) {
      if (!v) throw new Error(`no ${name} spot`);
      await page.evaluate(v => {
        const g = window.__game;
        g.creatures.setEnabled(false);
        g.player.spawn(v.x, g.world.heightAt(v.x, v.z) + 0.02, v.z);
        g.input.yaw = v.yaw; g.input.pitch = v.pitch;
        for (let i = 0; i < 90; i++) g.update(1 / 60);
        g.render();
      }, v);
      const canvas = await page.$('canvas');
      await canvas.screenshot({ path: `${OUT}/${name}.png` });
      console.log(`${name}: ${v.x.toFixed(1)},${v.z.toFixed(1)} -> ${OUT}/${name}.png`);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
