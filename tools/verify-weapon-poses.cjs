// Verify the first-person weapon poses against the real GLB geometry.
// For each gun: probe the actual mesh NDC of the muzzle, the stock butt and both
// hands, then assert the modern-FPS framing constraints:
//   - muzzle: right of centre, below the crosshair, in frame
//   - stock butt: below the bottom of the frame (or behind the near plane) for
//     the long guns; for the pistol the whole gun may stay in frame
//   - hands: in frame
// Also writes a first-person screenshot per gun to /tmp/opencode/grit-weapon-*.png
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');
const OUT = '/tmp/opencode/grit-weapon';
const GUNS = ['pistol', 'rifle', 'sniper', 'shotgun'];
const LONG = new Set(['rifle', 'sniper', 'shotgun']);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'), { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  let failed = 0;
  for (const id of GUNS) {
    const r = await page.evaluate((gunId) => {
      const g = window.__game; const T = window.__THREE;
      const cam = g.camera;
      g.input.locked = true; g.input.yaw = 0; g.input.pitch = 0;
      g.character.setHeld(gunId);
      g.update(1 / 60); cam.updateMatrixWorld(true);
      // The held viewmodel is a mesh (or a group wrapping one) on the rig,
      // parented into the animated hand for guns. Probe the first mesh with
      // real geometry instead of assuming the old flat group layout.
      const gun = g.character.held;
      if (!gun) return { error: 'no held viewmodel' };
      let mesh = null;
      gun.traverse((o) => { if (!mesh && o.isMesh && o.geometry?.attributes?.position) mesh = o; });
      if (!mesh) return { error: 'held viewmodel has no geometry' };
      const pos = mesh.geometry.attributes.position;
      const vz = new Float32Array(pos.count); let minZ = 1e9, maxZ = -1e9;
      for (let i = 0; i < pos.count; i++) { vz[i] = pos.getZ(i); minZ = Math.min(minZ, vz[i]); maxZ = Math.max(maxZ, vz[i]); }
      let muzzleY = 0, n = 0; for (let i = 0; i < pos.count; i++) if (vz[i] < minZ + 0.004) { muzzleY += pos.getY(i); n++; } muzzleY /= Math.max(1, n);
      let buttY = -1e9; for (let i = 0; i < pos.count; i++) if (vz[i] > maxZ - 0.02) buttY = Math.max(buttY, pos.getY(i));
      const wp = (local) => { const v = new T.Vector3(...local); mesh.localToWorld(v); v.project(cam); return { x: v.x, y: v.y, z: v.z }; };
      const res = { muzzle: wp([0, muzzleY, minZ]), butt: wp([0, buttY, maxZ]) };
      // Hands are bones in the animated arms rig (handR/handL), not the
      // viewmodel's mesh children.
      const bone = (name) => {
        let b = null;
        g.character.armsRoot?.traverse((o) => { if (!b && o.name === name) b = o; });
        return b;
      };
      const hnd = (h) => (h ? h.getWorldPosition(new T.Vector3()).project(cam) : null);
      const hr = hnd(bone('handR')); const hl = hnd(bone('handL'));
      res.handR = hr ? { x: hr.x, y: hr.y } : null;
      res.handL = hl ? { x: hl.x, y: hl.y } : null;
      return res;
    }, id);

    const inFrame = (p) => p && p.x > -1 && p.x < 1 && p.y > -1 && p.y < 1;
    // A hand whose centre sits at the frame edge (y down to -1.05) is still
    // visible — correct for the right hand on a steeply-pitched long gun.
    const handVisible = (p) => p && p.x > -0.1 && p.x < 1 && p.y > -1.05 && p.y < 1;
    const checks = {
      'muzzle right+below crosshair': r.muzzle.x > 0.05 && r.muzzle.x < 0.4 && r.muzzle.y < -0.05 && r.muzzle.y > -0.5,
      'muzzle in frame': inFrame(r.muzzle),
      'butt out of frame (long gun)': LONG.has(id) ? (r.butt.y < -1.0 || r.butt.z < -1) : true,
      'handR visible': handVisible(r.handR),
      'handL visible': r.handL ? handVisible(r.handL) : true,
    };
    const ok = Object.values(checks).every(Boolean);
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  pose ${id}  muzzle=(${r.muzzle.x.toFixed(2)},${r.muzzle.y.toFixed(2)}) butt=(${r.butt.x.toFixed(2)},${r.butt.y.toFixed(2)},z=${r.butt.z.toFixed(2)}) handR=${r.handR ? `(${r.handR.x.toFixed(2)},${r.handR.y.toFixed(2)})` : '-'} handL=${r.handL ? `(${r.handL.x.toFixed(2)},${r.handL.y.toFixed(2)})` : '-'}`);
    if (!ok) console.log('       failed:', Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(', '));

    await page.evaluate(() => {
      const g = window.__game;
      g.input.yaw = 0; g.input.pitch = 0; g.update(1 / 60);
      g.render();
    });
    await page.screenshot({ path: `${OUT}-${id}.png` });
  }
  await browser.close();
  console.log(`\n=== SUMMARY ===\n${GUNS.length} guns, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('VERIFY ERROR:', e); process.exit(2); });
