// GRIT vehicles (Naval Update) screenshots — headless puppeteer.
//
//   1. swim-hint   swimming beside a raft, HUD reads "Raft  Press E to board"
//   2. aboard      first person, kneeling in the raft under way at cruise
//   3. chase       external chase view of the raft at speed on the swell
//   4. moored      a deterministic world raft moored off the shore
//
// Usage: node tools/vehicle-shots.cjs [outPrefix]
// Requires: npm run build && a preview (GRIT_URL or :4173).

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=10');
const OUT = process.argv[2] || '/tmp/opencode/grit-vehicle';

const H = `
const g = window.__game;
const V = window.__vehicles;
const T = window.__THREE;
const DT = 1 / 60;
const WL = V.WATER_LEVEL;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const depth = (x, z) => WL - g.world.heightAt(x, z);
const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
const press = (code) => { key(code, true); steps(1); key(code, false); };
const openSea = () => {
  const sp = g.world.findSpawn();
  for (const s of V.raftSites(g.world.seed)) {
    const dx = s.x - sp.x, dz = s.z - sp.z;
    const l = Math.hypot(dx, dz);
    const ux = dx / l, uz = dz / l;
    const x = s.x + ux * 25, z = s.z + uz * 25;
    let ok = true;
    for (let d = 0; d <= 120; d += 4) if (depth(x + ux * d, z + uz * d) < 2) { ok = false; break; }
    if (ok) return { x, z, heading: Math.atan2(-ux, -uz), ux, uz, site: s };
  }
  return null;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game && window.__vehicles', { timeout: 120000, polling: 100 });

  const shot = async (name, body) => {
    const info = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    await page.screenshot({ path: `${OUT}-${name}.png` });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(info).slice(0, 240));
  };

  await page.evaluate(new Function(H + `
    g.input.locked = true;
    const s = openSea();
    window.__s = s;
    // Stream the chunks around the sea site so the coast is in view.
    g.player.pos.set(s.x, WL - 0.3, s.z);
    for (let i = 0; i < 500; i++) {
      g.update(DT);
      let n = 0; for (const c of g.world.entries()) n++;
      if (n >= 49) break;
    }
    const v = g.vehicles.spawnRaft(s.x, s.z, s.heading);
    window.__raft = v.id;
  `));

  await shot('swim-hint', `
    const v = g.vehicles.list.find((r) => r.id === window.__raft);
    const st = v.state;
    // Swim off the starboard bow quarter, look at the raft.
    const rx = Math.cos(st.heading), rz = -Math.sin(st.heading);
    const fx = -Math.sin(st.heading), fz = -Math.cos(st.heading);
    g.player.pos.set(st.x + rx * 3.0 + fx * 1.2, WL - 0.25, st.z + rz * 3.0 + fz * 1.2);
    g.player.vel.set(0, 0, 0);
    const aim = () => {
      const e = new T.Vector3(); g.player.eyePosition(e);
      const dx = st.x - e.x, dy = (st.y + 0.45) - e.y, dz = st.z - e.z;
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.asin(dy / Math.hypot(dx, dy, dz));
    };
    for (let i = 0; i < 20; i++) { g.player.pos.y = WL - 0.25; g.player.vel.set(0, 0, 0); aim(); steps(1); }
    g.render();
    return { hud: document.querySelector('#target').textContent, inWater: g.player.inWater };
  `);

  await shot('aboard', `
    const v = g.vehicles.list.find((r) => r.id === window.__raft);
    press('KeyE');
    // Look ahead over the bow, slightly down, and paddle to cruise.
    g.input.yaw = v.state.heading;
    g.input.pitch = -0.32;
    g.input.keys.add('KeyW');
    steps(360);
    g.input.yaw = v.state.heading + 0.15;
    steps(2);
    g.render();
    return { boarded: g.vehicles.boarded === v, speed: +Math.hypot(v.state.vx, v.state.vz).toFixed(2),
      yMinusWL: +(v.state.y - WL).toFixed(3) };
  `);

  await shot('chase', `
    const v = g.vehicles.list.find((r) => r.id === window.__raft);
    g.input.keys.add('KeyW');
    g.input.keys.add('KeyA');
    steps(90);
    g.input.keys.delete('KeyA');
    steps(30);
    // External chase camera: behind and above the stern, looking at the hull.
    const st = v.state;
    const fx = -Math.sin(st.heading), fz = -Math.cos(st.heading);
    const rx = Math.cos(st.heading), rz = -Math.sin(st.heading);
    g.character.group.visible = false;
    g.camera.position.set(st.x - fx * 7.5 + rx * 3.5, WL + 3.6, st.z - fz * 7.5 + rz * 3.5);
    g.camera.lookAt(st.x + fx * 2, WL + 0.4, st.z + fz * 2);
    g.camera.updateMatrixWorld(true);
    g.render();
    g.character.group.visible = true;
    return { speed: +Math.hypot(st.vx, st.vz).toFixed(2), heading: +st.heading.toFixed(3),
      hullY: +(v.group.position.y - WL).toFixed(3), pitch: +v.group.rotation.x.toFixed(3), roll: +v.group.rotation.z.toFixed(3) };
  `);

  await shot('exit', `
    g.input.keys.delete('KeyW');
    steps(1); // restore player camera after external chase shot
    press('KeyE'); steps(9);
    g.render();
    return { swimming: g.player.inWater, visualOffset: g.camera.position.distanceTo(g.player.eyePosition(new T.Vector3())) };
  `);

  await shot('moored', `
    // A deterministic world raft, viewed from the beach behind it.
    const s = window.__s.site;
    const w = g.vehicles.list.find((r) => Math.hypot(r.state.x - s.x, r.state.z - s.z) < 1);
    const st = w.state;
    // Walk back toward the spawn until dry ground.
    const sp = g.world.findSpawn();
    const ux = (sp.x - st.x), uz = (sp.z - st.z), l = Math.hypot(ux, uz);
    let bx = st.x, bz = st.z;
    for (let d = 4; d < 200; d += 1) {
      bx = st.x + ux / l * d; bz = st.z + uz / l * d;
      if (g.world.heightAt(bx, bz) > WL + 0.6) break;
    }
    bx += ux / l * 3; bz += uz / l * 3;
    g.player.pos.set(bx, g.world.heightAt(bx, bz), bz);
    g.player.vel.set(0, 0, 0);
    for (let i = 0; i < 400; i++) {
      g.update(DT);
      let n = 0; for (const c of g.world.entries()) n++;
      if (n >= 49 && i > 30) break;
    }
    g.player.pos.set(bx, g.world.heightAt(bx, bz), bz);
    const e = new T.Vector3(); g.player.eyePosition(e);
    const dx = st.x - e.x, dy = (WL + 0.3) - e.y, dz = st.z - e.z;
    g.input.yaw = Math.atan2(-dx, -dz);
    g.input.pitch = Math.asin(dy / Math.hypot(dx, dy, dz)) + 0.12;
    steps(3);
    g.render();
    return { worldRaft: w.id, distance: +Math.hypot(dx, dz).toFixed(1), depthAtRaft: +depth(st.x, st.z).toFixed(2) };
  `);

  if (errors.length) console.log('page errors: ' + JSON.stringify(errors.slice(0, 5)));
  await browser.close();
})().catch((e) => {
  console.error('SHOTS ERROR:', e);
  process.exit(2);
});
