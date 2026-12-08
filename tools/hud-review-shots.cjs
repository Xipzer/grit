// GRIT_URL=<preview> node tools/hud-review-shots.cjs <local output dir>
// Matched survival and handcart HUD frames at narrow and wide sizes.
const puppeteer = require('./puppeteer.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const dir = process.argv[2] || '/tmp/opencode/grit-hud-review';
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
      const frame = (body) => page.evaluate(new Function(`const g=window.__game; g.creatures.setEnabled(false); g.input.locked=true;
        const steps=n=>{while(n--)g.update(1/60);}; ${body}; g.render();`));
      await frame(`g.input.yaw=0.6; g.input.pitch=-0.05; steps(8)`);
      await page.screenshot({ path: `${dir}/${width}-survival.png` });
      const cart = await frame(`
        g.player.spawn(2148.5,g.world.heightAt(2148.5,.5),.5); g.input.yaw=0; g.input.pitch=-0.32;
        g.inventory.add('handcart_kit',1); g.inventory.setSelected(g.inventory.slots.indexOf('handcart_kit')); steps(45);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:2}));
        window.dispatchEvent(new MouseEvent('mouseup',{button:2})); steps(4);
        g.input.yaw=0; steps(2); return document.querySelector('#target').textContent;`);
      assert.match(cart, /Handcart/i);
      await page.screenshot({ path: `${dir}/${width}-cart.png` });
      // Start menu, then the pause overlay it turns into after Play.
      await page.goto(require('./preview-url.cjs')('?fresh=1&seed=123'));
      await page.waitForFunction('!!document.querySelector(".menu-shell")', { polling: 100, timeout: 30000 });
      await page.waitForFunction('!document.getElementById("play-btn").disabled', { polling: 200, timeout: 60000 }).catch(() => {});
      await page.screenshot({ path: `${dir}/${width}-menu.png` });
      await page.click('#play-btn');
      await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
      await page.evaluate(() => {
        const g = window.__game;
        g.input.locked = true;
        document.getElementById('overlay').classList.add('hidden');
        for (let i = 0; i < 5; i++) g.update(1 / 60);
        Object.defineProperty(document, 'pointerLockElement', { value: null, configurable: true });
        document.dispatchEvent(new Event('pointerlockchange'));
        g.render();
      });
      await page.screenshot({ path: `${dir}/${width}-pause.png` });
      console.log(`${width}x${height}: survival + cart (${cart.trim()}) + menu + pause`);
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
