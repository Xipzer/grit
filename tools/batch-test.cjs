// Exercise the production streamer and renderer on both sides of a real
// chunk seam. GRIT_URL is the preview chosen by verify-all.
const puppeteer = require('./puppeteer.cjs');
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(URL);
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    const result = await page.evaluate(() => {
      const g = window.__game, w = g.world, T = window.__THREE;
      const check = (cond, msg) => { if (!cond) throw Error(msg); };
      const steps = n => { while (n--) g.update(1 / 60); };
      const root = g.scene.getObjectByName('chunk-batches');
      check(root, 'missing batch root');
      g.creatures.update = () => {};
      // Use the normal update path without movement/collisions altering the poses.
      const move = (x, z, yaw) => {
        g.player.pos.set(x, w.heightAt(x, z) + 1, z);
        g.player.yaw = g.input.yaw = yaw;
        g.player.pitch = g.input.pitch = -0.12;
        steps(70);
      };
      const chunks = () => new Set(Array.from(w.entries(), c => `${c.cx},${c.cz}`));
      const batches = () => {
        const all = [];
        root.traverseVisible(o => { if (o.isInstancedMesh && o.count) all.push(o); });
        return all;
      };

      // Compare multisets, not aggregate counts. Each key includes the render
      // pass, resource identity, all 16 matrix entries and instance tint.
      const parity = label => {
        const f = new T.Frustum().setFromProjectionMatrix(new T.Matrix4()
          .multiplyMatrices(g.camera.projectionMatrix, g.camera.matrixWorldInverse));
        const cx = Math.floor(g.player.pos.x / 64), cz = Math.floor(g.player.pos.z / 64);
        const balance = new Map();
        const count = (m, pass, sign, receives, geo = m.geometry, skip = null) => {
          const prefix = [pass, m.userData.kind, m.userData.model, receives, geo.uuid, m.material.uuid].join('/');
          for (let i = 0; i < m.count; i++) {
            if (skip && skip(i)) continue;
            const color = m.instanceColor?.array.subarray(3*i, 3*i+3) ?? '1,1,1';
            const k = `${prefix}/${m.instanceMatrix.array.subarray(16*i, 16*i+16)}/${color}`;
            balance.set(k, (balance.get(k) || 0) + sign);
          }
        };
        for (const c of w.entries()) {
          // Production keeps a chunk near until it crosses the ring and only
          // brings it back after the hysteresis band; read its state instead
          // of duplicating the formula here.
          const farSolid = c.lodFar;
          // The detail ring is selected by nearest-point distance in
          // production; ask it instead of duplicating the formula here.
          const nearDetail = w.detailInRing(c.cx, c.cz, g.player.pos.x, g.player.pos.z, 2);
          for (const [meshes, sphere, detail] of [[c.detail, c.detailSphere, true], [c.casters, c.solidSphere, false]]) {
            const on = sphere && f.intersectsSphere(sphere);
            for (const m of meshes) {
              check(!m.visible, `${label}: source still draws`);
              if ((detail && !(nearDetail && on)) || (!detail && farSolid && !on)) continue;
              const pass = detail || farSolid ? 'world' : on ? 'both' : 'shadow';
              // Far vegetation is drawn with its LOD index, not the source's.
              const geo = !detail && farSolid ? (w.farGeometryFor(m) ?? m.geometry) : m.geometry;
              const skip = detail ? (i) => w.instanceCulled(m, i, 'detail')
                : farSolid ? null
                : on ? (i) => w.instanceCulled(m, i, 'near') : (i) => w.instanceCulled(m, i, 'shadow');
              count(m, pass, 1, pass !== 'shadow' && m.receiveShadow, geo, skip);
            }
          }
        }
        let n = 0, shadowOnly = 0;
        for (const m of batches()) {
          const on = m.layers.test(g.camera.layers);
          const casts = m.castShadow && m.layers.test(g.sun.shadow.camera.layers);
          check(on || casts, `${label}: unreachable batch`);
          count(m, on ? casts ? 'both' : 'world' : 'shadow', -1, m.receiveShadow);
          n += m.count;
          if (!on) shadowOnly += m.count;
        }
        check(n && shadowOnly, `${label}: empty world or off-camera fixture`);
        for (const [k, diff] of balance) check(!diff, `${label}: instance mismatch (${diff}) ${k}`);
        return n;
      };

      const seam = (Math.floor(g.player.pos.x / 64) + 1) * 64;
      const z = g.player.pos.z;
      move(seam - 1, z, 0);
      const initial = parity('initial'), old = chunks();
      const tree = w.objectsNear(seam, z, 58).find(o => o.type.startsWith('tree') && o.inst >= 0);
      check(tree, 'no near-seam tree');
      // Identify the victim by world translation, independently of o.inst.
      const visibleCopies = () => batches().reduce((sum, b) => {
        if (b.userData.kind !== 'tree') return sum;
        const a = b.instanceMatrix.array;
        for (let i = 0; i < b.count*16; i += 16) {
          if (a[i+12] === Math.fround(tree.x) && a[i+14] === Math.fround(tree.z) && a[i+5] !== 0) sum++;
        }
        return sum;
      }, 0);
      check(visibleCopies() === 1, 'victim not present exactly once before felling');
      tree.hp = w.objHp[tree.id] = 0;
      w.deplete(tree);
      steps(1);
      check(!visibleCopies(), 'felled tree survived rebuild');
      move(seam + 1, z, Math.PI);
      const crossed = parity('after seam and half turn');
      check([...chunks()].some(k => !old.has(k)), 'seam did not stream new chunks');
      check(!visibleCopies(), 'turn resurrected tree');
      move(seam + 1 + 9 * 64, z, 0);
      check(!w.getChunk(Math.floor(tree.x/64), Math.floor(tree.z/64)), 'victim chunk never unloaded');
      move(seam - 1, z, 0);
      const reloaded = parity('after reload');
      check(w.getChunk(Math.floor(tree.x/64), Math.floor(tree.z/64)), 'victim chunk never reloaded');
      check(!visibleCopies() && !w.objectById(tree.id), 'reload resurrected tree');
      g.render();
      return { initial, crossed, reloaded, felled: tree.id };
    });
    if (errors.length) throw Error(errors.join('\n'));
    console.log('PASS instance parity, seam/turn, fell and reload', result);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
