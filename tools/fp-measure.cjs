// GRIT viewmodel measurement — headless puppeteer, no sway/bob (player still,
// sway zeroed). Projects sockets through the viewmodel camera (54 deg, 16:9)
// and prints screen % (x from the left, y from the top), plus kick peaks,
// ADS grip depth, melee contact points and the bow cant.
// Usage: GRIT_PORT=4190 node tools/fp-measure.cjs [json]
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = 'http://localhost:' + (process.env.GRIT_PORT || 4173) + '/?menu=0&fresh=1&seed=123&time=12';
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 300)));
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
  const out = await page.evaluate(() => {
    const g = window.__game, T = window.__THREE, DT = 1 / 60;
    const steps = (n, dt = DT) => { for (let i = 0; i < n; i++) g.update(dt); };
    g.input.locked = true; steps(5);
    g.input.pitch = 0; g.input.yaw = 0;
    const ch = g.character;
    const still = () => { ch.swayX = ch.swayY = ch.swayVX = ch.swayVY = 0; };
    const AMMO = { pistol: 'ammo_9', luger: 'ammo_9', uzi: 'ammo_9', suomi: 'ammo_9', rifle: 'ammo_556', m16: 'ammo_556', ak47: 'ammo_762', sniper: 'ammo_556', shotgun: 'ammo_12', bow: 'arrow' };
    const arm = (id) => {
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.weapon.set(''); ch.setHeld(null);
      if (AMMO[id]) g.inventory.add(AMMO[id], 200);
      g.inventory.add(id, 1);
      g.inventory.setSelected(g.inventory.slots.indexOf(id));
      g.input.pitch = 0; g.input.yaw = 0;
      for (let i = 0; i < 50; i++) { still(); g.update(DT); }
      still(); g.update(DT);
    };
    const vm = g.vmCamera;
    const scr = (wp) => {
      vm.position.copy(g.camera.position); vm.quaternion.copy(g.camera.quaternion);
      vm.aspect = 16 / 9; vm.updateProjectionMatrix(); vm.updateMatrixWorld(true);
      const p = wp.clone().project(vm);
      return [+((p.x + 1) * 50).toFixed(1), +((1 - p.y) * 50).toFixed(1)];
    };
    const sock = (n) => ch.sockets[n] && ch.sockets[n].getWorldPosition(new T.Vector3());
    const camLocal = (wp) => wp.clone().applyMatrix4(new T.Matrix4().copy(g.camera.matrixWorld).invert());
    const r = { guns: {}, melee: {}, bow: {} };
    for (const id of ['pistol', 'luger', 'uzi', 'suomi', 'rifle', 'm16', 'ak47', 'shotgun', 'sniper']) {
      arm(id);
      const o = { muzzle: scr(sock('muzzle')), sight: scr(sock('sight')) };
      // ADS grip depth
      g.input.aimHeld = true; for (let i = 0; i < 60; i++) { still(); g.update(DT); }
      o.adsGripZ = +ch.held.position.z.toFixed(3);
      g.input.aimHeld = false; for (let i = 0; i < 60; i++) { still(); g.update(DT); }
      // single-shot kick peak at the hip (viewmodel only)
      const q0 = ch.held.quaternion.clone(), p0 = ch.held.position.clone();
      const pitch0 = g.input.pitch;
      ch.playFire();
      let maxA = 0, maxZ = 0, maxPunch = 0;
      for (let i = 0; i < 120; i++) {
        still(); g.update(1 / 240);
        const fwd0 = new T.Vector3(0, 0, -1).applyQuaternion(q0);
        const fwd = new T.Vector3(0, 0, -1).applyQuaternion(ch.held.quaternion);
        const a = Math.asin(Math.max(-1, Math.min(1, fwd.y))) - Math.asin(fwd0.y);
        maxA = Math.max(maxA, a);
        maxZ = Math.max(maxZ, ch.held.position.z - p0.z);
        maxPunch = Math.max(maxPunch, Math.abs(ch.punch.x.x), Math.abs(g.input.pitch - pitch0));
      }
      o.kickFlipDeg = +(maxA * 180 / Math.PI).toFixed(2);
      o.kickBackCm = +(maxZ * 100).toFixed(2);
      o.punchDeg = +(maxPunch * 180 / Math.PI).toFixed(2);
      r.guns[id] = o;
    }
    for (const id of ['stone_hatchet', 'fireaxe', 'sledge', 'battleaxe', 'stone_pickaxe', 'knife', 'spear', 'katana', 'machete']) {
      arm(id);
      const w = g.weapon;
      const ct = w.contactTime, st = w.stats.swingTime;
      w.swingT = Math.max(0.0001, ct - DT / st);
      still(); g.update(DT);
      const tip = sock('tip');
      const grip = ch.held.getWorldPosition(new T.Vector3());
      // head centre: 85% of the way from grip to the far tip
      const head = grip.clone().lerp(tip, 0.85);
      r.melee[id] = { swingT: +w.swingT.toFixed(3), contact: +ct.toFixed(2), tip: scr(tip), head: scr(head), headCam: camLocal(head).toArray().map((v) => +v.toFixed(3)) };
      steps(60);
    }
    arm('bow');
    const tt = sock('tip_t'), tb = sock('tip_b');
    r.bow.rest = { top: scr(tt), bottom: scr(tb), topLeansRight: scr(tt)[0] > scr(tb)[0] };
    g.input.harvestHeld = true;
    const cv = document.querySelector('canvas');
    cv.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
    for (let i = 0; i < 70; i++) { still(); g.update(DT); }
    const t2 = sock('tip_t'), b2 = sock('tip_b');
    r.bow.drawn = { top: scr(t2), bottom: scr(b2), topLeansRight: scr(t2)[0] > scr(b2)[0], draw: +g.weapon.drawT.toFixed(2) };
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    return r;
  });
  if (process.argv[2] === 'json') console.log(JSON.stringify(out));
  else {
    console.log('GUN       muzzle%      sight%      adsGripZ  flipDeg backCm punchDeg');
    for (const [k, v] of Object.entries(out.guns)) console.log(k.padEnd(9), JSON.stringify(v.muzzle).padEnd(12), JSON.stringify(v.sight).padEnd(12), String(v.adsGripZ).padEnd(9), String(v.kickFlipDeg).padEnd(7), String(v.kickBackCm).padEnd(6), v.punchDeg);
    console.log('MELEE        contact  tip%         head%        headCam');
    for (const [k, v] of Object.entries(out.melee)) console.log(k.padEnd(13), String(v.contact).padEnd(8), JSON.stringify(v.tip).padEnd(12), JSON.stringify(v.head).padEnd(12), JSON.stringify(v.headCam));
    console.log('BOW', JSON.stringify(out.bow));
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(2); });
