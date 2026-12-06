// Seed-123 sloping beach. Start dry, back into the water, swim forward
// onto the bank, and press LMB on the first dry frame. No movement mocks.
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game && window.__THREE', { polling: 100, timeout: 120000 });
    const r = await page.evaluate(() => {
      const g = window.__game, T = window.__THREE, p = g.player, c = g.character;
      const tick = () => g.update(1 / 60);
      const check = (v, s) => { if (!v) throw Error(s); };
      const x = 24, z = 396, ground = z => g.world.heightAt(x, z);
      g.input.locked = true; g.input.yaw = 0; g.input.pitch = -0.12;
      p.pos.set(x, ground(z), z); p.vel.set(0, 0, 0);
      g.inventory.add('stone_hatchet', 1); g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
      for (let i = 0; i < 80; i++) tick();
      const idle = c.held.position.clone();
      check(!p.inWater, 'start must be dry');
      g.input.keys.add('KeyS');
      for (let i = 0; i < 400 && p.pos.z < z + 12; i++) tick();
      check(p.inWater && p.pos.z >= z + 12, 'could not walk into open water: ' + p.pos.toArray());
      g.input.keys.delete('KeyS'); g.input.keys.add('KeyW');
      let swimY = 0;
      for (let i = 0; i < 36; i++) { tick(); check(p.inWater, 'not swimming'); swimY += c.held.position.y / 36; }
      for (let i = 0; i < 400 && p.inWater; i++) tick();
      check(!p.inWater, 'could not climb bank');
      g.input.keys.delete('KeyW');
      const tz = p.pos.z - 2.8;
      const tree = { id: 'shore-fixture', type: 'tree_oak', x, z: tz, y: ground(tz), radius: 0.9, hp: 8, maxHp: 8, scale: 1, rot: 0, inst: -1 };
      g.world.addExtraObject(tree, new T.Group());
      const eye = new T.Vector3(); p.eyePosition(eye);
      const d = new T.Vector3(x, tree.y + 0.72, tz).sub(eye).normalize();
      g.input.yaw = Math.atan2(-d.x, -d.z); g.input.pitch = Math.asin(d.y);
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
      tick();
      check(g.interact.harvesting && g.interact.hit.obj === tree, 'first shore harvest missed');
      check(g.camera.getWorldDirection(new T.Vector3()).angleTo(d) < 1e-5 && g.camera.position.distanceTo(eye) < 0.001, 'camera ray differs from interaction');
      for (let i = 0; i < 32; i++) tick();
      check(tree.hp < 8, 'no harvest tick');
      const before = c.held.position.clone();
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0 })); tick();
      const releaseJump = before.distanceTo(c.held.position);
      for (let i = 0; i < 20; i++) tick();
      return { swimDrop: idle.y - swimY, hp: tree.hp, releaseJump, idleError: idle.distanceTo(c.held.position) };
    });
    console.log(r);
    if (r.swimDrop < 0.035) throw Error('swimmer is carrying the hatchet at walking height');
    if (r.releaseJump > 0.025 || r.idleError > 0.009) throw Error('harvest release snapped or did not settle');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
