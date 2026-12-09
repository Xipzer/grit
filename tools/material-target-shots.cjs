// GRIT_URL=<preview> node tools/material-target-shots.cjs <local output dir>
// Aims at damaged wood, stone and metal structures and captures the target
// readout at 480x640 and 1440x810.
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const dir = process.argv[2] || '/tmp/opencode/grit-material-target';
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    for (const [width, height] of [[480, 640], [1440, 810]]) {
      await page.setViewport({ width, height });
      await page.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'));
      await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
      for (const [name, type, material] of [['wood', 'wall', 'wood'], ['stone', 'wall', 'stone'], ['metal', 'door', 'metal']]) {
        const read = await page.evaluate(({ type, material }) => {
          const g = window.__game;
          g.input.locked = true;
          g.world.removePlaced('mat-shot');
          const x = Math.floor(g.player.pos.x), z = Math.floor(g.player.pos.z) - 2;
          g.world.setPlaced({ id: 'mat-shot', type, x, z, y: g.world.heightAt(x + 0.5, z + 0.5), extra: { material, hp: 1 } });
          g.input.yaw = 0; g.input.pitch = -0.3;
          for (let i = 0; i < 6; i++) g.update(1 / 60);
          g.render();
          const el = document.querySelector('#target');
          return { shown: el.style.display === 'block', text: el.textContent };
        }, { type, material });
        assert(read.shown, `${material} structure readout missing`);
        if (!process.argv.includes('--baseline')) {
          assert(read.text.toLowerCase().includes(material), `${material} missing from "${read.text}"`);
          assert.match(read.text, /\d+\/\d+/);
          assert.match(read.text, /repair \(/i);
        }
        await new Promise((r) => setTimeout(r, 200));
        await page.screenshot({ path: `${dir}/${width}-${name}.png` });
        console.log(width, name, read.text);
      }
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
