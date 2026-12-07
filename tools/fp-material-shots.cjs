// Matched first-person material review: same flat spot, aim and step counts
// at portrait 480x640 and desktop 1440x810 for idle, swing contact and reload.
// Usage: node tools/fp-material-shots.cjs [outDir]
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-fp-material';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    for (const [width, height] of [[480, 640], [1440, 810]]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setViewport({ width, height });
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
        window.__arm = id => {
          g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
          g.inventory.add(id, 1);
          g.inventory.setSelected(g.inventory.slots.indexOf(id));
          for (let i = 0; i < 50; i++) g.update(1 / 60);
        };
      });
      const shot = async state => {
        await page.evaluate(() => window.__game.render());
        const file = path.join(OUT, `${width}x${height}-${state}.png`);
        await page.screenshot({ path: file });
        console.log('SHOT ' + path.basename(file));
      };
      await page.evaluate(() => window.__arm('stone_hatchet'));
      await shot('idle');
      const framing = await page.evaluate(() => {
        const g = window.__game, T = window.__THREE, c = g.character;
        const grip = c.body.gripWorld('r', new T.Vector3());
        const ndc = c.group.worldToLocal(grip).applyMatrix4(g.vmCamera.projectionMatrix);
        return { zoom: c.presentation.scale.x, x: ndc.x, y: ndc.y };
      });
      console.log('CHECK framing ' + JSON.stringify(framing));
      if (Math.abs(framing.x) > 1 || Math.abs(framing.y) > 1) throw Error('hand grip outside viewport');
      if (width < height ? framing.zoom > 0.9 : framing.zoom !== 1) throw Error('wrong aspect framing');
      await page.evaluate(() => {
        const g = window.__game;
        g.weapon.swingT = 0.45;
        g.update(1 / 60);
      });
      await shot('swing');
      await page.evaluate(() => {
        const g = window.__game;
        g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
        g.inventory.add('rifle', 1); g.inventory.add('ammo_556', 60);
        g.inventory.setSelected(g.inventory.slots.indexOf('rifle'));
        for (let i = 0; i < 30; i++) g.update(1 / 60);
        g.weapon.mag = 15; g.weapon.startReload();
        // The viewmodel chooses its reload timeline on the first update.
        g.update(1 / 60);
        while (g.weapon.reloading && g.weapon.reloadPhase < 0.55) g.update(1 / 60);
      });
      await shot('reload');
      if (errors.length) throw Error(errors.join('; '));
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
