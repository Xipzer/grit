// GRIT first-person rig probe: arms an item and runs a page-side snippet
// (argv[3]) with `g`, `T`, `ch` (character), `body` available; prints JSON.
// Usage: GRIT_PORT=4190 node tools/fp-probe.cjs <item> '<js returning a value>'
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
const AMMO = { pistol: 'ammo_9', luger: 'ammo_9', uzi: 'ammo_9', suomi: 'ammo_9', rifle: 'ammo_556', m16: 'ammo_556', ak47: 'ammo_762', sniper: 'ammo_556', shotgun: 'ammo_12', bow: 'arrow' };
(async () => {
  const [item, code] = process.argv.slice(2);
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 300)));
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.requestAnimationFrame = () => 0;
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  const out = await page.evaluate(new Function(`
    const g = window.__game, T = window.__THREE, DT = 1/60;
    const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
    g.input.locked = true; steps(5);
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    ${AMMO[item] ? `g.inventory.add('${AMMO[item]}', 200);` : ''}
    g.inventory.add('${item}', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('${item}'));
    steps(40);
    const ch = g.character, body = ch.body;
    return (function () { ${code} })();
  `));
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(2); });
