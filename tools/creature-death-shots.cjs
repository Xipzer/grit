// Matched creature death captures: wolf (quadruped), skeleton, slime.
// Same seed, spot, camera and frame list before/after. Kills through the real
// CreatureManager.damage path, so drops fire exactly as in play.
// Usage: node tools/creature-death-shots.cjs [outDir]
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-creature-death';
const SPECIES = (process.env.DEATH_SPECIES || 'wolf,skeleton,slime,bird,fish').split(',');
const FRAMES = [0, 6, 15, 30, 54, 96];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 960, height: 600 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game;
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
        if (g.world.heightAt(x, z) < 13 || g.world.slopeAt(x, z) >= 0.12) continue;
        if (g.world.objectsNear(x, z, 6).length || g.world.objectsNear(x, z - 4.5, 4).length) continue;
        flat = { x, z };
      }
      window.__spot = flat;
      const WL = window.__vehicles?.WATER_LEVEL ?? 12;
      window.__water = null;
      for (let r = 8; r <= 150 && !window.__water; r += 4) for (let a = 0; a < 16 && !window.__water; a++) {
        const x = flat.x + Math.cos(a / 16 * Math.PI * 2) * r, z = flat.z + Math.sin(a / 16 * Math.PI * 2) * r;
        if (g.world.heightAt(x, z) < WL - 1.5) window.__water = { x, z };
      }
      if (!window.__water) throw Error('no water near the capture spot');
      g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
    });
    for (const sp of SPECIES) {
      const id = await page.evaluate(sp => {
        const g = window.__game, s = window.__spot;
        g.player.pos.set(s.x, g.world.heightAt(s.x, s.z), s.z);
        g.player.vel.set(0, 0, 0);
        const WL = window.__vehicles?.WATER_LEVEL ?? 12;
        const water = ['fish', 'piranha', 'whale'].includes(sp) && g.world.heightAt(window.__water.x, window.__water.z) < WL - 1.5;
        const id = g.creatures.spawnAt(sp, water ? window.__water.x : s.x, water ? window.__water.z : s.z - 4.5);
        if (!id) throw Error('cannot spawn ' + sp);
        window.__target = id;
        window.__park = () => {
          for (const l of g.creatures.live.values()) {
            if (l.c.id !== id) { l.c.group.position.x = -9999; l.c.group.position.z = -9999; }
          }
        };
        for (let i = 0; i < 3; i++) { window.__park(); g.update(1 / 60); }
        const c = g.creatures.live.get(id).c;
        // Face the camera side, then die from a hit on the player's side.
        c.group.rotation.y = Math.PI / 2;
        const hp = c.group.position;
        g.creatures.damage(id, 99999, hp.x, hp.y + c.species.size * 0.5, hp.z + 0.3);
        return id;
      }, sp);
      let last = 0;
      for (const f of FRAMES) {
        const meta = await page.evaluate((n, id) => {
          const g = window.__game, s = window.__spot;
          for (let i = 0; i < n; i++) { window.__park(); g.update(1 / 60); }
          const l = g.creatures.live.get(id);
          if (!l) return null;
          const c = l.c, p = c.group.position;
          g.character.group.visible = false;
          const WL = window.__vehicles?.WATER_LEVEL ?? 12;
          if (c.species.fly) {
            const ground = g.world.heightAt(p.x, p.z);
            g.camera.position.set(p.x + 5, ground + 2.4, p.z + 5);
            g.camera.lookAt(p.x, p.y, p.z);
          } else if (c.species.water) {
            // Under the surface, close enough to read the roll.
            g.camera.position.set(p.x + 1.5, p.y + 0.15, p.z + 1.5);
            g.camera.lookAt(p.x, p.y, p.z);
          } else {
            const r = 1.2 + c.species.size;
            g.camera.position.set(p.x - r * 0.55, p.y + 0.55 + c.species.size * 0.35, p.z + r);
            g.camera.lookAt(p.x, p.y + c.species.size * 0.3, p.z);
          }
          g.camera.updateMatrixWorld(true);
          g.render();
          g.character.group.visible = true;
          return { state: c.state, y: +p.y.toFixed(3), ground: +g.world.heightAt(p.x, p.z).toFixed(3),
            feetOff: +c.proto.feetOff.toFixed(3), centerOff: +c.proto.centerOff.toFixed(3), size: c.species.size,
            rx: +c.group.rotation.x.toFixed(3), rz: +c.group.rotation.z.toFixed(3),
            sy: +(c.group.scale.y / c.group.scale.x).toFixed(3) };
        }, f - last, id);
        last = f;
        const file = path.join(OUT, `${sp}-${String(f).padStart(2, '0')}.png`);
        await page.screenshot({ path: file });
        console.log('SHOT ' + path.basename(file) + ' ' + JSON.stringify(meta));
      }
    }
    if (errors.length) throw Error(errors.join('; '));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
