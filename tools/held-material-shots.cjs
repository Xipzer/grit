// Matched first-person held-tool captures: same flat spot, aim and step
// counts for rock, hatchet and spear, idle and swing contact, so before/after
// images differ only by the material pass.
// Usage: node tools/held-material-shots.cjs [outDir]
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-held-material';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game;
      g.creatures.setEnabled(false);
      g.input.locked = true;
      for (let i = 0; i < 400; i++) {
        g.update(1 / 60);
        let n = 0; for (const c of g.world.entries()) n++;
        if (n >= 49) break;
      }
      let flat = null;
      for (let r = 4; r <= 200 && !flat; r += 5) for (let a = 0; a < 16 && !flat; a++) {
        const ang = a / 16 * Math.PI * 2;
        const x = g.player.pos.x + Math.cos(ang) * r, z = g.player.pos.z + Math.sin(ang) * r;
        if (g.world.heightAt(x, z) < 13 || g.world.slopeAt(x, z) >= 0.15 || g.world.objectsNear(x, z, 3).length) continue;
        flat = { x, z };
      }
      g.player.pos.set(flat.x, g.world.heightAt(flat.x, flat.z), flat.z);
      g.player.vel.set(0, 0, 0);
      g.input.yaw = 0; g.input.pitch = -0.08;
      window.__arm = (id) => {
        g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
        g.inventory.add(id, 1);
        g.inventory.setSelected(g.inventory.slots.indexOf(id));
        for (let i = 0; i < 50; i++) g.update(1 / 60);
      };
    });
    const shot = async (name) => {
      await page.evaluate(() => window.__game.render());
      const file = path.join(OUT, `${name}.png`);
      await page.screenshot({ path: file });
      console.log('SHOT ' + path.basename(file));
    };
    for (const id of ['rock', 'stone_hatchet', 'spear']) {
      await page.evaluate((id) => window.__arm(id), id);
      await shot(`${id}-idle`);
      await page.evaluate(() => {
        const g = window.__game;
        g.weapon.swingT = 0.45;
        g.update(1 / 60);
      });
      await shot(`${id}-swing`);
    }
    if (errors.length) throw Error(errors.join('; '));
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
