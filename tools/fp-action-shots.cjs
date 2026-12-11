// Focused first-person state captures: ADS mid/full, reload mid, door reach,
// damage flinch. Usage: node tools/fp-action-shots.cjs [outDir]
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-fp-actions';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game;
      g.creatures.setEnabled(false);
      g.input.locked = true; g.input.yaw = 0; g.input.pitch = -0.08;
      for (let i = 0; i < 400; i++) { g.update(1 / 60); let n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
      let flat = null;
      for (let r = 4; r <= 200 && !flat; r += 5) for (let a = 0; a < 16 && !flat; a++) {
        const ang = a / 16 * Math.PI * 2, x = g.player.pos.x + Math.cos(ang) * r, z = g.player.pos.z + Math.sin(ang) * r;
        if (g.world.heightAt(x, z) >= 13 && g.world.slopeAt(x, z) < 0.15 && !g.world.objectsNear(x, z, 3).length) flat = { x, z };
      }
      g.player.pos.set(flat.x, g.world.heightAt(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0);
      window.__arm = (id, ammo) => {
        g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
        if (ammo) g.inventory.add(ammo, 60);
        g.inventory.add(id, 1); g.inventory.setSelected(g.inventory.slots.indexOf(id));
        for (let i = 0; i < 40; i++) g.update(1 / 60);
      };
      window.__step = n => { for (let i = 0; i < n; i++) g.update(1 / 60); };
    });
    const shot = async name => {
      await page.evaluate(() => window.__game.render());
      await page.screenshot({ path: path.join(OUT, name + '.png') });
      console.log('SHOT ' + name);
    };
    await page.evaluate(() => { window.__arm('rifle', 'ammo_556'); window.__game.input.aimHeld = true; window.__step(5); });
    await shot('ads-mid');
    await page.evaluate(() => { window.__step(20); });
    await shot('ads-full');
    await page.evaluate(() => { window.__game.input.aimHeld = false; window.__step(30); window.__game.weapon.mag = 15; window.__game.weapon.startReload(); window.__step(1); while (window.__game.weapon.reloading && window.__game.weapon.reloadPhase < 0.55) window.__step(1); });
    await shot('reload-mid');
    await page.evaluate(() => { window.__step(180); window.__arm('pistol', 'ammo_9'); window.__game.character.playDoor(); window.__step(6); });
    await shot('door-reach');
    await page.evaluate(() => { window.__step(40); window.__game.character.playHurt(-1); window.__step(5); });
    await shot('hurt-flinch');
    await page.evaluate(() => { window.__step(40); });
    await shot('hurt-settled');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
