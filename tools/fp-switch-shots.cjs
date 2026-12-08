// Matched switch/holster transitions: same spot, item order and frame list.
// Usage: node tools/fp-switch-shots.cjs [outDir]
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-fp-switch';
const FRAMES = [0, 3, 6, 9, 12, 16, 24];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game;
      g.creatures.setEnabled(false);
      g.input.locked = true;
      g.input.yaw = 0; g.input.pitch = -0.08;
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
      g.inventory.slots.fill(null); g.inventory.counts.fill(0); g.weapon.set('');
      g.inventory.add('stone_hatchet', 1);
      g.inventory.add('metal_hatchet', 1);
      window.__hold = id => {
        g.inventory.setSelected(g.inventory.slots.indexOf(id));
        for (let i = 0; i < 60; i++) g.update(1 / 60);
      };
    });
    for (const kind of ['switch', 'holster']) {
      await page.evaluate(kind => {
        const g = window.__game;
        g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
        for (let i = 0; i < 60; i++) g.update(1 / 60);
        if (kind === 'switch') g.inventory.setSelected(g.inventory.slots.indexOf('metal_hatchet'));
        else g.inventory.setSelected(g.inventory.slots.findIndex(s => !s));
      }, kind);
      let last = 0;
      for (const frame of FRAMES) {
        await page.evaluate(n => { const g = window.__game; for (let i = 0; i < n; i++) g.update(1 / 60); g.render(); }, frame - last);
        last = frame;
        const state = await page.evaluate(() => {
          const c = window.__game.character;
          return { switching: c.switching, id: c.heldId, heldVisible: !!c.held?.visible, body: !!c.body?.root.visible, outgoing: !!c.outgoing };
        });
        const file = path.join(OUT, `${kind}-${String(frame).padStart(2, '0')}.png`);
        await page.screenshot({ path: file });
        console.log('SHOT ' + path.basename(file) + ' ' + JSON.stringify(state));
        if (frame === 0) {
          if (!state.switching || state.heldVisible || !state.outgoing) throw Error(kind + ': no holster at frame 0');
          if (kind === 'switch' && state.id !== 'metal_hatchet') throw Error('selected item not already switched');
        }
        if (frame === 24) {
          if (state.switching || state.outgoing) throw Error(kind + ': transition did not finish');
          if (kind === 'switch' ? (!state.heldVisible || !state.body) : (state.heldVisible || state.body)) throw Error(kind + ': wrong final viewmodel');
        }
      }
    }
    if (errors.length) throw Error(errors.join('; '));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
