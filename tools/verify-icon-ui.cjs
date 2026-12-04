// GRIT icon UI verification — headless puppeteer screenshots.
//
// Fills the hotbar + inventory with a spread of items, then captures:
//   1. the live HUD (hotbar with 3D-rendered icons, compass, charinfo)
//   2. the inventory menu (Tab)
//   3. the crafting menu (Q)
//
// Usage: node tools/verify-icon-ui.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = 'http://localhost:4173/?menu=0&fresh=1&seed=123&time=12';
const OUT = '/tmp/opencode/grit-icons-ui';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // Freeze the rAF loop before the app loads: callbacks are collected, never fired.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('!!window.__game && !!window.__renderIcon', { polling: 100, timeout: 120000 });

  const r = await page.evaluate(() => {
    const g = window.__game;
    const DT = 1 / 60;
    g.input.locked = true;
    // Hotbar (first 6 slots): guns, rock, resources, food.
    g.inventory.add('pistol', 1);
    g.inventory.add('rifle', 1);
    g.inventory.add('rock', 1);
    g.inventory.add('wood', 25);
    g.inventory.add('stone', 12);
    g.inventory.add('food', 3);
    // Rest of the inventory for the menu shots.
    g.inventory.add('metal_ore', 8);
    g.inventory.add('sulfur_ore', 5);
    g.inventory.add('cloth', 6);
    g.inventory.add('scrap', 4);
    g.inventory.add('ammo_9', 30);
    g.inventory.add('spear', 1);
    g.inventory.add('campfire', 1);
    g.inventory.add('workbench1', 1);
    g.inventory.add('foundation', 10);
    g.inventory.add('wall', 8);
    g.inventory.add('torch', 4);
    for (let i = 0; i < 60; i++) g.update(DT);
    g.renderer.render(g.scene, g.camera);
    return {
      ok: true,
      hotbar: g.inventory.slots.slice(0, 6),
      counts: g.inventory.counts.slice(0, 6),
      hotbarImgs: document.querySelectorAll('#hotbar .icon img').length,
    };
  });
  console.log(JSON.stringify(r));
  await new Promise((res) => setTimeout(res, 400));
  await page.screenshot({ path: `${OUT}-hotbar.png` });

  // Inventory menu.
  await page.evaluate(() => {
    const g = window.__game;
    g.menus.toggle('inv');
    g.renderer.render(g.scene, g.camera);
    return {
      invImgs: document.querySelectorAll('.inv-slot .icon img').length,
      invSlots: document.querySelectorAll('.inv-slot').length,
    };
  }).then((d) => console.log('inv:', JSON.stringify(d)));
  await new Promise((res) => setTimeout(res, 300));
  await page.screenshot({ path: `${OUT}-inv.png` });

  // Crafting menu.
  await page.evaluate(() => {
    const g = window.__game;
    g.menus.toggle('inv');
    g.menus.toggle('craft');
    g.renderer.render(g.scene, g.camera);
    return {
      recipeImgs: document.querySelectorAll('.r-icon img').length,
      costImgs: document.querySelectorAll('.cost img').length,
      recipes: document.querySelectorAll('.recipe').length,
    };
  }).then((d) => console.log('craft:', JSON.stringify(d)));
  await new Promise((res) => setTimeout(res, 300));
  await page.screenshot({ path: `${OUT}-craft.png` });

  if (pageErrors.length) console.error('PAGE ERRORS:\n' + pageErrors.slice(0, 5).join('\n'));
  await browser.close();
  console.log('done -> ' + OUT + '-{hotbar,inv,craft}.png');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
