// GRIT icon generator — headless puppeteer.
//
// Loads the built game (assets included, so GLB guns/campfire/workbench are
// available), then renders every item's 3D model at the fixed studio angle
// (see src/game/icons.ts) and bakes PNGs to public/assets/icons/<id>.png.
// The HUD/menus reference those static files with an emoji fallback.
//
// Usage: node tools/gen-icons.cjs [id ...]
// Requires: npm run build && npm run preview (see GRIT_URL).

const fs = require('fs');
const path = require('path');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = process.env.GRIT_URL || 'http://localhost:4173/?menu=0&fresh=1&seed=123&time=12';
const ONLY = process.argv.slice(2);
const OUT = path.join(__dirname, '..', 'public', 'assets', 'icons');
const SIZE = 512;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 600 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('!!window.__game && !!window.__renderIcon', { polling: 100, timeout: 120000 });

  const ids = await page.evaluate(() => window.__iconList);
  const wanted = ONLY.length ? ids.filter((id) => ONLY.includes(id)) : ids;
  console.log(`rendering ${wanted.length} icons at ${SIZE}px...`);

  const missing = [];
  for (const id of wanted) {
    const dataUrl = await page.evaluate((id, size) => window.__renderIcon(id, size), id, SIZE);
    if (!dataUrl) {
      missing.push(id);
      console.log(`  ${id}: NO MESH`);
      continue;
    }
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    fs.writeFileSync(path.join(OUT, `${id}.png`), Buffer.from(b64, 'base64'));
    console.log(`  ${id}: ok`);
  }

  if (pageErrors.length) console.error('PAGE ERRORS:\n' + pageErrors.slice(0, 5).join('\n'));
  await browser.close();

  if (missing.length) {
    console.error(`missing meshes: ${missing.join(', ')}`);
    process.exit(1);
  }
  console.log(`done -> ${OUT}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
