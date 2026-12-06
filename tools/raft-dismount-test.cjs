// Integration gate: the first pistol round after paddling across a streaming
// seam must leave the swimmer, not the old deck. Drive 50 ms simulation frames
// (Game.start's low-FPS clamp); do not advance a frame between E, aim and LMB.
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 640, height: 360 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
    const m = await page.evaluate(() => {
      const g = window.__game, T = window.__THREE, wl = window.__vehicles.WATER_LEVEL;
      const check = (cond, msg) => { if (!cond) throw Error(msg); };
      const vec = () => new T.Vector3();
      const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
      const tapE = () => { key('KeyE', true); key('KeyE', false); };
      let frame = 0;
      const tick = () => { frame++; g.update(0.05); g.render(); };
      const chunk = z => Math.floor(z / 64);
      // Two real, damageable hulls. Start 5 m south of a seam facing north;
      // the moored target lies ahead of the starboard exit lane, off the bow.
      const x = 32;
      let seam;
      for (let z = 0; z < 4096; z += 64) {
        if (Array.from({ length: 21 }, (_, i) => [0, 2, 4].every(dx =>
          g.world.heightAt(x + dx, z + 7 - i) < wl - 3)).every(Boolean) &&
          g.vehicles.list.every(v => Math.hypot(v.state.x - x, v.state.z - z) > 30)) { seam = z; break; }
      }
      check(seam !== undefined, 'no clear sea seam');
      const start = seam + 5;
      const boat = g.vehicles.spawnRaft(x, start, 0);
      const target = g.vehicles.spawnRaft(x + 3, seam - 9, 0);
      g.creatures.setEnabled(false);
      g.inventory.add('ammo_9', 16); g.inventory.add('pistol', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('pistol'));
      g.player.pos.set(x + 2.6, wl - 0.2, start);
      g.player.vel.set(0, 0, 0);
      g.input.locked = true;
      g.input.yaw = Math.PI / 2; // look across the hull while paddling north
      tick(); tapE();
      check(g.vehicles.boarded === boat, 'E did not board the test hull');
      key('KeyW', true);
      while (chunk(boat.state.z) === chunk(start) && frame < 120) tick();
      key('KeyW', false);
      const crossing = frame, end = boat.state.z;
      check(chunk(end) === chunk(start) - 1 && chunk(g.player.pos.z) === chunk(end), 'no boarded seam crossing');
      const deckEye = vec(); g.player.eyePosition(deckEye);
      check(g.camera.position.distanceTo(deckEye) < 0.05, 'camera not on deck before exit');
      const hull = g.world.objectById(boat.id), hullHP = hull.hp;
      const object = g.world.objectById(target.id), hp = object.hp, mag = g.weapon.mag;
      const expected = vec().set(object.x, object.y + object.radius * 0.8, object.z);
      const shots = [], impacts = [];
      const fire = g.projectiles.fire.bind(g.projectiles), impact = g.projectiles.onImpact;
      const exitEye = vec();
      g.projectiles.fire = shot => {
        // Observe the world-space origin handed to the real projectile pool.
        const cam = g.camera.getWorldPosition(vec());
        const hullCentre = vec().set(hull.x, hull.y + hull.radius * 0.8, hull.z);
        shots.push({ frame, gun: shot.gun, cameraError: cam.distanceTo(exitEye),
          muzzleToEye: shot.origin.distanceTo(exitEye), muzzleOffDeck: shot.origin.distanceTo(deckEye),
          hullClearance: shot.origin.distanceTo(hullCentre) - hull.radius });
        return fire(shot);
      };
      g.projectiles.onImpact = (hit, ...rest) => {
        impacts.push({ frame, id: hit?.obj?.id, kind: hit?.kind });
        return impact(hit, ...rest);
      };

      tapE();
      check(!g.vehicles.boarded && g.player.inWater, 'E did not dismount into water');
      g.player.eyePosition(exitEye);
      const d = expected.sub(exitEye);
      g.input.yaw = Math.atan2(-d.x, -d.z); g.input.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
      tick(); // first and only trigger frame
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
      return { dtMs: 50, chunkFrom: chunk(start), chunkTo: chunk(end), paddled: start - end,
        crossing, exitOffDeck: exitEye.distanceTo(deckEye), shots, impacts, target: target.id,
        riddenHull: boat.id, hullDamage: hullHP - hull.hp, hpBefore: hp, hpAfter: object.hp,
        magSpent: mag - g.weapon.mag };
    });
    console.log(JSON.stringify(m));
    const s = m.shots[0], h = m.impacts[0];
    if (errors.length || m.shots.length !== 1 || s.gun !== 'pistol' || m.magSpent !== 1 ||
        s.frame !== m.crossing + 1 || !(m.exitOffDeck > 1.8 && s.cameraError < 0.25 &&
        s.muzzleToEye < 1.25 && s.muzzleOffDeck > 1.25 && s.hullClearance > 0) ||
        m.hullDamage !== 0 || m.impacts.length !== 1 ||
        h.frame !== s.frame || h.id !== m.target || !(m.hpAfter < m.hpBefore)) {
      throw Error('first dismounted frame failed: see geometry, shot and impact above. ' + errors.join('; '));
    }
    console.log('PASS  seam crossing -> dismount -> first shot hits moored raft');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
