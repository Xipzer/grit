// GRIT UI screenshot harness - headless puppeteer.
// Captures every player-facing screen: in-game HUD, main menu, pause,
// crafting, inventory and the build placement ghost.
//
// Usage: GRIT_PORT=4191 node tools/ui-shots.cjs [outPrefix]
// Requires: npm run build && npx vite preview --port <port> running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const OUT = process.argv[2] || '/tmp/opencode/grit-ui';
const PORT = process.env.GRIT_PORT || '4173';
const BASE = `http://localhost:${PORT}`;
const CHROME = process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome';

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const draw = () => g.render();
const lock = () => {
  g.input.lock = () => { g.input.locked = true; g.input.onLockChange(true); return Promise.resolve(true); };
  g.input.lock();
};
const releaseLock = () => {
  Object.defineProperty(document, 'pointerLockElement', { value: null, configurable: true });
  document.dispatchEvent(new Event('pointerlockchange'));
};
const stock = () => {
  for (const [id, n] of [['wood', 300], ['stone', 160], ['metal', 80], ['scrap', 30], ['cloth', 12], ['campfire', 2], ['wall', 8], ['bow', 1], ['arrow', 24]]) g.inventory.add(id, n);
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  const boot = async (query) => {
    await page.goto(BASE + '/' + query, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { timeout: 60000, polling: 100 });
  };
  const shot = async (name) => {
    await page.screenshot({ path: `${OUT}-${name}.png` });
    console.log('WROTE ' + OUT + '-' + name + '.png');
  };
  const run = (body) => page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})()'));

  // ---------------------------------------------------------------- HUD
  await boot('?menu=0&fresh=1&seed=123&time=12');
  await run(`
    lock(); steps(600);
    g.input.yaw = 0.6; g.input.pitch = -0.05; steps(10); draw();
  `);
  await shot('hud');

  // ---------------------------------------------------------------- main menu
  await page.goto(BASE + '/?fresh=1&seed=123', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!document.querySelector(".menu-shell")', { timeout: 30000, polling: 100 });
  try {
    await page.waitForFunction('!document.getElementById("play-btn").disabled', { timeout: 45000, polling: 200 });
  } catch { console.error('play button still loading'); }
  await shot('menu');

  // ---------------------------------------------------------------- pause
  await boot('?menu=0&fresh=1&seed=123&time=12');
  await run(`lock(); steps(120); releaseLock(); steps(5); draw();`);
  await shot('pause');

  // ---------------------------------------------------------------- crafting
  await boot('?menu=0&fresh=1&seed=123&time=12');
  await run(`
    lock(); steps(60); stock();
    g.menus.toggle('craft');
    document.getElementById('overlay').classList.add('hidden');
    g.menus.refresh(); steps(3); draw();
  `);
  await shot('craft');

  // ---------------------------------------------------------------- inventory
  await boot('?menu=0&fresh=1&seed=123&time=12');
  await run(`
    lock(); steps(60); stock();
    g.menus.toggle('inv');
    document.getElementById('overlay').classList.add('hidden');
    g.menus.refresh(); steps(3); draw();
  `);
  await shot('inv');

  // ---------------------------------------------------------------- build ghost
  await boot('?menu=0&fresh=1&seed=123&time=12');
  await run(`
    lock(); steps(60);
    g.inventory.add('wall', 10);
    const i = g.inventory.slots.indexOf('wall');
    g.inventory.setSelected(i); steps(2);
    g.input.pitch = -0.55; steps(30); draw();
  `);
  await shot('ghost');

  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
