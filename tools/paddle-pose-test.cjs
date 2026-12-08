// Local browser gate; optionally save the actual two-pass renders in argv[2].
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const fs = require('node:fs');
const path = require('node:path');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=10&gender=' + (process.env.GRIT_GENDER === 'f' ? 'f' : 'm'));

(async () => {
  const out = process.argv[2];
  if (out) fs.mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 960, height: 540 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
    await page.evaluate(() => {
      const g = window.__game, T = window.__THREE, c = g.character;
      const wl = window.__vehicles.WATER_LEVEL, spawn = g.world.findSpawn();
      let site;
      for (const { state: m } of g.vehicles.list) {
        const h = Math.atan2(spawn.x - m.x, spawn.z - m.z);
        const x = m.x - 25 * Math.sin(h), z = m.z - 25 * Math.cos(h);
        if ([0, 5, 10, 20].every(d => g.world.heightAt(x - d * Math.sin(h), z - d * Math.cos(h)) < wl - 2) && g.world.heightAt(x + 2.5, z) < wl - 2) {
          site = g.vehicles.spawnRaft(x, z, h).state; break;
        }
      }
      if (!site) throw Error('no open sea fixture');
      g.input.locked = true;
      g.player.pos.set(site.x + 2.5, wl - 0.2, site.z);
      g.input.yaw = site.heading; g.input.pitch = -0.27;
      g.inventory.add('pistol', 1);
      const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
      const tap = () => { key('KeyE', true); key('KeyE', false); };
      const tick = () => g.update(1 / 60);
      const check = (ok, msg) => { if (!ok) throw Error(msg); };
      const oar = c.paddle.root;
      let rest;
      const sample = () => {
        check(oar.visible && !c.held?.visible && c.body.root.visible, 'overlap or missing paddle rig');
        let error = 0;
        for (const [side, x] of [['l', 0], ['r', 0.25]]) {
          const grip = c.body.gripWorld(side, new T.Vector3());
          const socket = oar.localToWorld(new T.Vector3(x, 0, 0));
          error = Math.max(error, grip.distanceTo(socket));
          const p = c.group.worldToLocal(grip).applyMatrix4(g.vmCamera.projectionMatrix);
          check(Math.abs(p.x) < 1 && Math.abs(p.y) < 1 && Math.abs(p.z) < 1, 'grip outside view');
        }
        return error;
      };
      window.paddleCheck = (stage) => {
        let result;
        if (stage === 'board') {
          tick(); tap(); tick(); check(g.vehicles.boarded, 'board'); sample(); rest = oar.position.clone();
          for (let i = 0; i < 30; i++) tick();
        } else if (stage === 'forward' || stage === 'reverse') {
          key('KeyW', stage === 'forward'); key('KeyS', stage === 'reverse');
          // Trace the top hand in camera-local YZ. Reversing must traverse the
          // loop in the opposite direction, not just move the raft backwards.
          let area = 0, peakError = 0;
          for (let i = 0; i < 108; i++) {
            const prev = oar.position.clone(); tick();
            peakError = Math.max(peakError, sample());
            if (i >= 30) area += (prev.y - rest.y) * (oar.position.z - prev.z) - (prev.z - rest.z) * (oar.position.y - prev.y);
          }
          check((stage === 'forward' ? -area : area) > 0.004, 'wrong stroke path: ' + area);
          check(peakError < 0.012, 'hands slip off shaft: ' + peakError);
          result = { area, peakError };
        } else if (stage === 'idle') {
          key('KeyS', false); const start = oar.position.clone(); tick();
          check(start.distanceTo(oar.position) < 0.012, 'snapped on key release');
          for (let i = 0; i < 90; i++) tick();
          sample(); check(oar.position.distanceTo(rest) < 0.001, 'stale stroke');
        } else if (stage === 'swap') {
          key('KeyW', true); tick(); sample();
          g.inventory.setSelected(g.inventory.slots.indexOf('pistol')); tick();
          // Selection applies at once, but the viewmodel holsters then draws
          // (0.16 s + 0.32 s). Assert the real end state, not the first frame.
          check(c.heldId === 'pistol', 'swap did not select the pistol');
          for (let i = 0; i < 60 && (c.switching || c.equipT < 1); i++) tick();
          check(c.heldId === 'pistol' && c.held.visible && !oar.visible, 'swap did not restore selected item');
          for (let i = 0; i < 24; i++) tick();
        } else {
          key('KeyW', false); tick(); key('KeyS', true); tick(); sample();
          tap(); tick(); check(!g.vehicles.boarded && g.player.inWater, 'immediate dismount');
          check(c.heldId === 'pistol' && c.held.visible && !oar.visible && c.body.root.visible, 'dismount pose');
        }
        g.render(); return result;
      };
    });
    for (const stage of ['board', 'forward', 'reverse', 'idle', 'swap', 'exit']) {
      const metrics = await page.evaluate(s => window.paddleCheck(s), stage);
      if (out) await page.screenshot({ path: path.join(out, stage + '.png') });
      console.log('PASS', stage, metrics || '');
    }
    if (errors.length) throw Error(errors.join('; '));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
