// Matched structure captures: same spot, camera and state for placed props,
// so before/after images differ only by the model.
// Usage: node tools/structure-shots.cjs <outDir> [campfire workbench]
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/structure-shots';
const WANT = process.argv.slice(3).length ? process.argv.slice(3) : ['campfire', 'workbench'];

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
    for (const kind of WANT) {
      const ok = await page.evaluate((kind) => {
        const g = window.__game;
        g.input.locked = true;
        g.creatures.setEnabled(false);
        for (const el of document.querySelectorAll('#hud,#overlay')) el.style.display = 'none';
        for (let i = 0; i < 90; i++) g.update(1 / 60);
        // Flat ground a few metres ahead of the spawn.
        const x = Math.round(g.player.pos.x), z = Math.round(g.player.pos.z) + 5;
        const y = g.world.heightAt(x, z);
        g.world.placedGroup.clear();
        g.world.placed.clear();
        const type = kind === 'campfire' ? 'campfire' : 'workbench1';
        g.world.setPlaced({ id: `shot:${kind}`, type, x, y, z, extra: kind === 'campfire' ? { lit: 1 } : {} });
        const d = kind === 'campfire' ? 2.0 : 2.2;
        g.player.pos.set(x, g.world.heightAt(x, z + d), z + d);
        g.player.vel.set(0, 0, 0);
        g.input.yaw = 0;
        const target = y + (kind === 'campfire' ? 0.25 : 0.55);
        g.input.pitch = Math.atan2(target - (g.player.pos.y + g.player.eyeHeight), d);
        for (let i = 0; i < 30; i++) g.update(1 / 60);
        g.render();
        return true;
      }, kind);
      if (!ok) throw new Error(`could not stage ${kind}`);
      const canvas = await page.$('canvas');
      await canvas.screenshot({ path: `${OUT}/${kind}.png` });
      console.log(`${kind} -> ${OUT}/${kind}.png`);
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
