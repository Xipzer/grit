// Matched monument captures: the nearest monument with tents on seed 123,
// framed on one tent and one fence segment, so before/after images differ
// only by the models.
// Usage: node tools/monument-shots.cjs <outDir>
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/monument-shots';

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
    await page.waitForFunction('!!window.__game && !!window.__monuments', { polling: 100, timeout: 90000 });
    // view: which struct to frame; dist: camera distance; side: offset angle.
    for (const view of [{ model: 'tent', dist: 4.2, side: 0.55, dy: 0.9 }, { model: 'fence', dist: 3.2, side: 0.35, dy: 0.9 }]) {
      const info = await page.evaluate((view) => {
        const g = window.__game, M = window.__monuments;
        g.input.locked = true;
        g.creatures.setEnabled(false);
        for (const el of document.querySelectorAll('#hud,#overlay')) el.style.display = 'none';
        const sites = M.sites(g.seed).slice().sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
        for (const site of sites) {
          const props = M.layout(site, g.seed).filter((p) => p.kind === 'struct' && p.model === view.model);
          if (!props.length) continue;
          const p = props[0];
          // Camera on the plaza side of the prop, slightly off-axis.
          const toCentre = Math.atan2(site.x - p.x, site.z - p.z);
          const a = toCentre + view.side;
          const cx = p.x + Math.sin(a) * view.dist, cz = p.z + Math.cos(a) * view.dist;
          g.player.spawn(cx, g.world.heightAt(cx, cz) + 0.02, cz);
          for (let i = 0; i < 240; i++) g.update(1 / 60);
          g.player.pos.set(cx, g.world.heightAt(cx, cz), cz);
          g.player.vel.set(0, 0, 0);
          // Yaw 0 looks toward -z (see creature/structure shots).
          g.input.yaw = Math.atan2(-(p.x - cx), -(p.z - cz));
          const ty = g.world.heightAt(p.x, p.z) + view.dy;
          g.input.pitch = Math.atan2(ty - (g.player.pos.y + g.player.eyeHeight), view.dist);
          for (let i = 0; i < 20; i++) g.update(1 / 60);
          g.render();
          return { site: site.type, x: p.x.toFixed(1), z: p.z.toFixed(1) };
        }
        return null;
      }, view);
      if (!info) throw new Error(`no monument with a ${view.model}`);
      const canvas = await page.$('canvas');
      await canvas.screenshot({ path: `${OUT}/${view.model}.png` });
      console.log(`${view.model}: ${info.site} ${info.x},${info.z} -> ${OUT}/${view.model}.png`);
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
