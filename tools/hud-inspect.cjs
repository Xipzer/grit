// GRIT HUD inspection — headless puppeteer.
// Captures the full HUD at a known heading plus a 4x zoomed compass crop,
// so the compass/HUD polish pass can be eyeballed and iterated.
//
// Usage: node tools/hud-inspect.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const { execFileSync } = require('child_process');
const fs = require('fs');

const OUT = process.argv[2] || '/tmp/opencode/grit-hud';
const YAW_DEG = parseFloat(process.argv[3] || '0'); // heading to face (0 = north)

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
`;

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
  await page.goto('http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 60000, polling: 100 });

  await page.evaluate(new Function('return (function () { ' + H + `
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange(true); return Promise.resolve(true); };
    g.input.lock();
    steps(600);
    // Face a known heading: heading = -yaw (deg), so yaw = -heading.
    g.input.yaw = ${YAW_DEG} * Math.PI / 180 * -1;
    g.input.pitch = -0.05;
    steps(10);
    return { heading: ${YAW_DEG} };
  })()`));

  await page.screenshot({ path: OUT + '-full.png' });

  // Zoomed compass: screenshot the element, then upscale 4x with PIL.
  const el = await page.$('#compass');
  const raw = OUT + '-compass-raw.png';
  await el.screenshot({ path: raw });
  const zoom = OUT + '-compass.png';
  execFileSync('python3', ['-c', `
from PIL import Image
im = Image.open('${raw}').convert('RGBA')
im = im.resize((im.width * 4, im.height * 4), Image.NEAREST)
im.save('${zoom}')
`]);
  console.log('WROTE ' + OUT + '-full.png, ' + zoom);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
