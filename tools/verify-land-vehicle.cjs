// GRIT land vehicle (dune buggy) verification — headless puppeteer.
//
// Freezes the rAF loop, drives g.update(1/60) by hand and checks the first
// land vehicle with the real E / W / S / A / D key path:
//   - a kit right-click parks a buggy on clear dry ground
//   - E boards; W drives it across the meadow and up a slope; every frame
//     the chassis sits on the terrain and all four wheels touch the ground
//     (no sinking into the slope, no floating)
//   - A/D steer, S brakes and then reverses
//   - a placed wall and a tree trunk stop it without penetration
//   - it refuses to drive into the sea
//   - save + reload restores the buggy (pose and seat) and the fleet
//   - one driver per seat: an occupied buggy is never offered for boarding
//
// Usage: node tools/verify-land-vehicle.cjs [screenshot.png]
// Requires: npm run build + a preview (GRIT_URL or :4173).

const assert = require('node:assert/strict');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');

const H = `
const g = window.__game, T = window.__THREE, V = window.__vehicles;
const DT = 1 / 60, WL = V.WATER_LEVEL;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const r3 = (v) => Math.round(v * 1000) / 1000;
/** Signed gap between each wheel's contact patch and the ground below it
 *  (positive = floating, negative = sunk into the slope). */
const wheelGaps = (v) => {
  v.group.updateMatrixWorld(true);
  const out = [];
  v.group.traverse((o) => {
    if (!/^wheel-/.test(o.name)) return;
    const c = o.getWorldPosition(new T.Vector3());
    out.push(c.y - (o.userData.radius ?? 0.44) - g.world.heightAt(c.x, c.z));
  });
  return out;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const results = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
    await page.goto(url('?menu=0&fresh=1&seed=123&time=12'));
    await ready();
    const evalIn = (body, arg) => page.evaluate(new Function('arg', H + body), arg);
    const run = async (name, body, arg) => {
      let d;
      try { d = await evalIn(body, arg); } catch (e) { d = { ok: false, error: String(e).slice(0, 300) }; }
      const ok = !!d && d.ok === true;
      results.push(ok);
      console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(d).slice(0, 320));
      return d;
    };
    const step = (n) => evalIn(`steps(${n});`);
    const hold = async (key, frames) => { await page.keyboard.down(key); await step(frames); await page.keyboard.up(key); };

    await run('setup: lock, stream chunks', `
      g.input.locked = true;
      g.creatures.setEnabled(false);
      for (let i = 0; i < 400; i++) { g.update(DT); let n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
      return { ok: true };
    `);

    // Route: from near the spawn, the heading with the most dry meadow climb
    // over 45 m and no obstacle in the 2.2 m corridor.
    const route = await run('route: a clear meadow run that climbs at least 2 m', `
      const sp = g.world.findSpawn();
      let best = null;
      for (let ring = 0; ring <= 60 && !best; ring += 12) for (let k = 0; k < 24; k++) {
        const sx = sp.x + Math.cos(k) * ring, sz = sp.z + Math.sin(k) * ring;
        for (let a = 0; a < 32; a++) {
          const h = a / 32 * Math.PI * 2, fx = -Math.sin(h), fz = -Math.cos(h);
          const y0 = g.world.heightAt(sx, sz);
          if (g.world.biome(sx, sz) !== 'grass' || g.world.slopeAt(sx, sz) > 0.15) continue;
          let ok = true, prev = y0, top = y0;
          for (let d = 0; d <= 45 && ok; d += 1) {
            const x = sx + fx * d, z = sz + fz * d, y = g.world.heightAt(x, z);
            if (y < WL + 0.6 || Math.abs(y - prev) > 0.35 || g.world.vehicleBlocked(x, z, 1.4)) ok = false;
            prev = y; top = Math.max(top, y);
          }
          const rise = prev - y0;
          if (ok && rise >= 2 && (!best || rise > best.rise)) best = { x: sx, z: sz, heading: h, rise, y0 };
        }
      }
      if (!best) return { ok: false, detail: 'no climbing meadow route near spawn' };
      window.__route = best;
      return { ok: true, rise: r3(best.rise), biome: g.world.biome(best.x, best.z), x: best.x, z: best.z, heading: best.heading };
    `);
    if (!route.ok) throw Error('no route');

    await run('deploy: a buggy kit parks a buggy on dry ground ahead', `
      const r = window.__route, fx = -Math.sin(r.heading), fz = -Math.cos(r.heading);
      g.player.pos.set(r.x - fx * 3.5, g.world.heightAt(r.x - fx * 3.5, r.z - fz * 3.5), r.z - fz * 3.5);
      g.player.vel.set(0, 0, 0);
      g.input.yaw = r.heading; g.input.pitch = -0.2;
      g.inventory.add('buggy_kit', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('buggy_kit'));
      const before = g.vehicles.list.length;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      steps(2);
      const v = g.vehicles.list[g.vehicles.list.length - 1];
      window.__buggy = v.id;
      return { ok: g.vehicles.list.length === before + 1 && v.kind === 'buggy' && g.inventory.count('buggy_kit') === 0 &&
        Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)) < 1e-6,
        id: v.id, offset: r3(Math.hypot(v.state.x - r.x, v.state.z - r.z)) };
    `);

    await run('board: E boards and the helm shows the buggy controls', `
      steps(2);
      return { ok: true };
    `);
    await page.keyboard.press('e');
    await step(30);
    await run('board: seated driver, camera rides the chassis', `
      const v = g.vehicles.boarded;
      const seat = v ? v.seatPosition(new T.Vector3()) : null;
      return { ok: !!v && v.id === window.__buggy && g.player.pos.distanceTo(seat) < 1e-6 && !g.player.inWater &&
        /Dune Buggy/.test(document.querySelector('#raft-helm').textContent),
        helm: document.querySelector('#raft-helm').textContent };
    `);

    // Drive the route: hold W, sample suspension contact every frame.
    await page.keyboard.down('w');
    const climb = await run('drive: crosses the meadow and climbs without sinking or floating', `
      const v = g.vehicles.boarded, r = window.__route;
      const x0 = v.state.x, z0 = v.state.z, y0 = v.state.y;
      let maxDy = 0, maxGap = 0, minGap = 0, frames = 0, top = 0;
      for (let i = 0; i < 360; i++) {
        g.input.yaw = v.state.heading; // driver looks ahead; steering is A/D only
        g.update(DT);
        frames++;
        maxDy = Math.max(maxDy, Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)));
        for (const gap of wheelGaps(v)) { maxGap = Math.max(maxGap, gap); minGap = Math.min(minGap, gap); }
        top = Math.max(top, Math.hypot(v.state.vx, v.state.vz));
      }
      const dist = Math.hypot(v.state.x - x0, v.state.z - z0);
      return { ok: dist > 30 && v.state.y - y0 > 1.5 && maxDy < 1e-6 && maxGap < 0.05 && minGap > -0.05,
        metres: r3(dist), climbed: r3(v.state.y - y0), topSpeed: r3(top),
        chassisMinusGround: r3(maxDy), wheelFloatMax: r3(maxGap), wheelSinkMax: r3(-minGap) };
    `);
    await page.keyboard.up('w');

    await run('controls: S brakes to a stop, then reverses; A/D steer', `
      const v = g.vehicles.boarded;
      return { ok: true, speed: r3(Math.hypot(v.state.vx, v.state.vz)) };
    `);
    await hold('s', 60);
    const brake = await evalIn(`const v = g.vehicles.boarded, fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
      return { fwd: v.state.vx * fx + v.state.vz * fz };`);
    await hold('s', 90);
    const rev = await evalIn(`const v = g.vehicles.boarded, fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
      return { fwd: v.state.vx * fx + v.state.vz * fz, h: v.state.heading };`);
    await step(120);
    await page.keyboard.down('w'); await step(60);
    const h0 = await evalIn(`return g.vehicles.boarded.state.heading;`);
    await hold('d', 45);
    const h1 = await evalIn(`return g.vehicles.boarded.state.heading;`);
    await hold('a', 45);
    const h2 = await evalIn(`return g.vehicles.boarded.state.heading;`);
    await page.keyboard.up('w'); await step(240);
    const steerOk = brake.fwd < 4 && rev.fwd < -0.5 && h1 < h0 - 0.2 && h2 > h1 + 0.2;
    results.push(steerOk);
    console.log((steerOk ? 'PASS' : 'FAIL') + '  controls: measured ' + JSON.stringify({
      speedAfter1sBrake: +brake.fwd.toFixed(3), reverseSpeed: +rev.fwd.toFixed(3),
      rightTurnRad: +(h1 - h0).toFixed(3), leftTurnRad: +(h2 - h1).toFixed(3) }));

    await run('collision: a placed wall stops the buggy without penetration', `
      const v = g.vehicles.boarded;
      v.state.vx = v.state.vz = v.state.yawRate = 0;
      const fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
      // A 3-wide wall 6 m ahead.
      const cx = Math.floor(v.state.x + fx * 6), cz = Math.floor(v.state.z + fz * 6);
      for (const [dx, dz] of [[0,0],[-1,0],[1,0],[0,-1],[0,1]]) {
        const x = cx + dx, z = cz + dz;
        g.world.setPlaced({ id: 'wall-test:' + x + ':' + z, type: 'wall', x, z, y: g.world.heightAt(x + 0.5, z + 0.5) - 0.3 });
      }
      window.__wallCells = [[cx, cz],[cx-1,cz],[cx+1,cz],[cx,cz-1],[cx,cz+1]];
      const x0 = v.state.x, z0 = v.state.z;
      g.input.keys.add('KeyW');
      for (let i = 0; i < 240; i++) g.update(DT);
      g.input.keys.delete('KeyW');
      let clear = Infinity;
      for (const [x, z] of window.__wallCells) {
        const px = Math.max(x, Math.min(v.state.x, x + 1)), pz = Math.max(z, Math.min(v.state.z, z + 1));
        clear = Math.min(clear, Math.hypot(v.state.x - px, v.state.z - pz));
      }
      for (const [x, z] of window.__wallCells) g.world.removePlaced('wall-test:' + x + ':' + z);
      // Solo crashes cost hull like the server's (collisionDamage); patch it
      // back so the later checks drive a whole buggy.
      const o = g.world.objectById(v.id), lost = o.maxHp - o.hp; o.hp = o.maxHp;
      return { ok: Math.hypot(v.state.x - x0, v.state.z - z0) > 1 && clear >= 1.1 - 1e-6 && lost > 0,
        moved: r3(Math.hypot(v.state.x - x0, v.state.z - z0)), clearanceToWall: r3(clear), hull: 1.1, crashCost: lost };
    `);

    await run('collision: a tree trunk stops the buggy without penetration', `
      const v = g.vehicles.boarded;
      // Nearest standing tree with a clear run-up on dry, gentle ground.
      const trees = g.world.objectsNear(v.state.x, v.state.z, 150)
        .filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0)
        .sort((a, b) => Math.hypot(a.x - v.state.x, a.z - v.state.z) - Math.hypot(b.x - v.state.x, b.z - v.state.z));
      for (const t of trees) {
        for (let k = 0; k < 16; k++) {
          const a = k / 16 * Math.PI * 2, sx = t.x + Math.cos(a) * 9, sz = t.z + Math.sin(a) * 9;
          const h = Math.atan2(-(t.x - sx), -(t.z - sz));
          let ok = true;
          for (let d = 0; d <= 7 && ok; d += 0.5) {
            const x = sx + (t.x - sx) * d / 9, z = sz + (t.z - sz) * d / 9;
            if (g.world.heightAt(x, z) < WL + 0.6 || g.world.slopeAt(x, z) > 0.3) ok = false;
            const others = g.world.objectsNear(x, z, 4).filter((o) => o.id !== t.id && o.id !== v.id && o.hp > 0);
            if (others.some((o) => Math.hypot(o.x - x, o.z - z) < 1.6 + o.radius * o.scale)) ok = false;
          }
          if (!ok) continue;
          v.state.x = sx; v.state.z = sz; v.state.y = g.world.heightAt(sx, sz);
          v.state.heading = h; v.state.vx = v.state.vz = v.state.yawRate = 0;
          g.update(DT);
          g.input.keys.add('KeyW');
          for (let i = 0; i < 240; i++) { g.input.yaw = v.state.heading; g.update(DT); }
          g.input.keys.delete('KeyW');
          const d = Math.hypot(v.state.x - t.x, v.state.z - t.z);
          const need = 0.45 * t.scale + 1.1;
          const o = g.world.objectById(v.id), lost = o.maxHp - o.hp; o.hp = o.maxHp;
          return { ok: d >= need - 1e-6 && d < 9 - 1 && lost > 0, tree: t.type, distToTrunk: r3(d), minimum: r3(need), crashCost: lost };
        }
      }
      return { ok: false, detail: 'no tree with a clear run-up' };
    `);

    await run('water: the buggy will not drive into the sea', `
      const v = g.vehicles.boarded;
      // Walk outward from spawn to the first sea point, start 15 m inland.
      const sp = g.world.findSpawn();
      for (let k = 0; k < 16; k++) {
        const a = k / 16 * Math.PI * 2;
        let shore = null;
        for (let d = 10; d < 2500; d += 2) {
          const x = sp.x + Math.cos(a) * d, z = sp.z + Math.sin(a) * d;
          if (g.world.heightAt(x, z) < WL - 1) { shore = { x, z, d }; break; }
        }
        if (!shore) continue;
        const sx = sp.x + Math.cos(a) * (shore.d - 15), sz = sp.z + Math.sin(a) * (shore.d - 15);
        if (g.world.heightAt(sx, sz) < WL + 0.6 || g.world.vehicleBlocked(sx, sz, 1.4)) continue;
        v.state.x = sx; v.state.z = sz; v.state.y = g.world.heightAt(sx, sz);
        v.state.heading = Math.atan2(-Math.cos(a), -Math.sin(a));
        v.state.vx = v.state.vz = v.state.yawRate = 0;
        g.update(DT);
        g.input.keys.add('KeyW');
        let minGround = Infinity;
        for (let i = 0; i < 300; i++) { g.input.yaw = v.state.heading; g.update(DT); minGround = Math.min(minGround, g.world.heightAt(v.state.x, v.state.z) - WL); }
        g.input.keys.delete('KeyW');
        steps(60);
        return { ok: minGround >= -V.BUGGY_FORD - 1e-6, lowestGroundMinusSea: r3(minGround), ford: V.BUGGY_FORD };
      }
      return { ok: false, detail: 'no coast found' };
    `);

    // Park back on the route summit, save and reload aboard.
    const saved = await run('save: the buggy (pose + driver seat) is in the save payload', `
      const v = g.vehicles.boarded, r = window.__route, fx = -Math.sin(r.heading), fz = -Math.cos(r.heading);
      v.state.x = r.x + fx * 30; v.state.z = r.z + fz * 30;
      v.state.y = g.world.heightAt(v.state.x, v.state.z);
      v.state.heading = r.heading; v.state.vx = v.state.vz = v.state.yawRate = 0;
      steps(3);
      g.save();
      const fleet = JSON.parse(localStorage.getItem('grit-save-v1')).vehicles;
      const hull = fleet.hulls.find((h) => h.id === v.id);
      window.__saved = JSON.stringify(hull.state);
      return { ok: !!hull && hull.state.kind === 'buggy' && hull.state.occupants[0] === 'local',
        state: { x: r3(hull.state.x), y: r3(hull.state.y), z: r3(hull.state.z), heading: r3(hull.state.heading) } };
    `);
    const savedState = await page.evaluate(() => window.__saved);
    await page.reload();
    await ready();
    await run('reload: restores the buggy aboard, on the ground, unchanged', `
      const v = g.vehicles.boarded;
      const seat = v ? v.seatPosition(new T.Vector3()) : null;
      return { ok: !!v && v.kind === 'buggy' && JSON.stringify(v.state) === arg &&
        g.player.pos.distanceTo(seat) < 1e-6 &&
        Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)) < 1e-6,
        id: v && v.id };
    `, savedState);

    await run('seat: an occupied buggy is never offered to a second driver', `
      g.input.locked = true;
      const v = g.vehicles.boarded;
      // Our driver steps out; a second player takes the seat.
      g.vehicles.tryExit();
      steps(2);
      v.state.occupants.push('peer');
      g.player.pos.set(v.state.x + 2.4, g.world.heightAt(v.state.x + 2.4, v.state.z), v.state.z);
      steps(2);
      const offered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      const boarded = g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      const hint = document.querySelector('#target').textContent;
      v.state.occupants = [];
      steps(2);
      const freeOffered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y) === v;
      return { ok: !offered && !boarded && !g.vehicles.boarded && !/Board/.test(hint) && freeOffered,
        offered: !!offered, boarded, hint, freeOffered };
    `);

    // ---- Second land vehicle: the motorcycle ----------------------------
    await run('motorcycle: a kit parks a bike on a clear dry run', `
      g.input.locked = true;
      const buggy = g.vehicles.list.find((h) => h.kind === 'buggy');
      // 10 m clear of the buggy, dry and flat, with 25 m of clear run ahead.
      let spot = null;
      for (let a = 0; a < 32 && !spot; a++) {
        const h = a / 32 * Math.PI * 2, fx = -Math.sin(h), fz = -Math.cos(h);
        const x = buggy.state.x + fx * 10, z = buggy.state.z + fz * 10;
        if (g.world.heightAt(x, z) < WL + 0.6 || g.world.slopeAt(x, z) > 0.2) continue;
        let ok = true;
        for (let d = 0; d <= 25 && ok; d += 2.5) {
          const px = x + fx * d, pz = z + fz * d;
          if (g.world.heightAt(px, pz) < WL + 0.4 || g.world.vehicleBlocked(px, pz, 1.4)) ok = false;
        }
        if (ok) spot = { x, z, h };
      }
      if (!spot) return { ok: false, detail: 'no clear dry run near the buggy' };
      g.player.pos.set(spot.x, g.world.heightAt(spot.x, spot.z), spot.z);
      g.player.vel.set(0, 0, 0);
      g.input.yaw = spot.h; g.input.pitch = -0.2;
      g.inventory.add('motorcycle_kit', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('motorcycle_kit'));
      const before = g.vehicles.list.length;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      steps(2);
      const v = g.vehicles.list[g.vehicles.list.length - 1];
      window.__moto = v.id;
      return { ok: g.vehicles.list.length === before + 1 && v.kind === 'motorcycle' && g.inventory.count('motorcycle_kit') === 0 &&
        Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)) < 1e-6 && v.state.occupants.length === 0,
        id: v.id };
    `);
    await page.keyboard.press('e');
    await step(30);
    await run('motorcycle: E rides it; the helm names the bike', `
      const v = g.vehicles.boarded;
      const seat = v ? v.seatPosition(new T.Vector3()) : null;
      return { ok: !!v && v.id === window.__moto && g.player.pos.distanceTo(seat) < 1e-6 && !g.player.inWater &&
        /Motorcycle/.test(document.querySelector('#raft-helm').textContent),
        helm: document.querySelector('#raft-helm').textContent };
    `);

    await page.keyboard.down('w');
    await run('motorcycle: faster than the buggy, both wheels stay on the ground', `
      const v = g.vehicles.boarded;
      let maxGap = 0, minGap = 0, top = 0, maxDy = 0;
      for (let i = 0; i < 120; i++) {
        g.input.yaw = v.state.heading;
        g.update(DT);
        maxDy = Math.max(maxDy, Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)));
        for (const gap of wheelGaps(v)) { maxGap = Math.max(maxGap, gap); minGap = Math.min(minGap, gap); }
        top = Math.max(top, Math.hypot(v.state.vx, v.state.vz));
      }
      const wheels = wheelGaps(v).length;
      return { ok: wheels === 2 && top > V.BUGGY_TOP + 1 && maxGap < 0.05 && minGap > -0.05 && maxDy < 1e-6,
        wheels, topSpeed: r3(top), wheelFloatMax: r3(maxGap), wheelSinkMax: r3(-minGap) };
    `);
    await page.keyboard.up('w');

    await run('motorcycle: banks into a right turn, then a left', `
      const v = g.vehicles.boarded;
      const lean = v.group.getObjectByName('lean');
      g.input.keys.add('KeyW'); steps(40);
      g.input.keys.add('KeyD'); steps(30);
      const right = lean ? lean.rotation.z : 0;
      g.input.keys.delete('KeyD'); g.input.keys.add('KeyA'); steps(30);
      const left = lean ? lean.rotation.z : 0;
      g.input.keys.delete('KeyA'); g.input.keys.delete('KeyW'); steps(90);
      return { ok: right < -0.02 && left > 0.02, rightLean: r3(right), leftLean: r3(left) };
    `);

    await run('motorcycle: save payload keeps the bike and its rider', `
      const v = g.vehicles.boarded;
      v.state.vx = v.state.vz = v.state.yawRate = 0;
      steps(3);
      g.save();
      const fleet = JSON.parse(localStorage.getItem('grit-save-v1')).vehicles;
      const hull = fleet.hulls.find((h) => h.id === v.id);
      window.__bikeSaved = JSON.stringify(hull.state);
      return { ok: !!hull && hull.state.kind === 'motorcycle' && hull.state.occupants[0] === 'local' };
    `);
    const bikeState = await page.evaluate(() => window.__bikeSaved);
    await page.reload();
    await ready();
    await run('motorcycle: reload restores it aboard, on the ground, unchanged', `
      g.input.locked = true;
      const v = g.vehicles.boarded;
      const seat = v ? v.seatPosition(new T.Vector3()) : null;
      return { ok: !!v && v.kind === 'motorcycle' && JSON.stringify(v.state) === arg &&
        g.player.pos.distanceTo(seat) < 1e-6 &&
        Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)) < 1e-6,
        id: v && v.id };
    `, bikeState);

    await run('motorcycle: an occupied bike is never offered to a second rider', `
      const v = g.vehicles.boarded;
      g.vehicles.tryExit();
      steps(2);
      v.state.occupants.push('peer');
      g.player.pos.set(v.state.x + 1.6, g.world.heightAt(v.state.x + 1.6, v.state.z), v.state.z);
      steps(2);
      const offered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      const boarded = g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      v.state.occupants = [];
      steps(2);
      const freeOffered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y) === v;
      return { ok: !offered && !boarded && !g.vehicles.boarded && freeOffered, offered: !!offered, boarded, freeOffered };
    `);

    await run('repair: a kit patches the buggy with E (no boarding); a full hull falls through to board', `
      g.input.locked = true;
      const v = g.vehicles.list.find((h) => h.kind === 'buggy');
      const o = g.world.objectById(v.id);
      o.hp = o.maxHp; // earlier runs may have scraped it (solo crash damage)
      // Stand beside it and shoot 25 off the hull.
      g.player.pos.set(v.state.x + 2.4, g.world.heightAt(v.state.x + 2.4, v.state.z), v.state.z);
      g.player.vel.set(0, 0, 0);
      steps(2);
      g.interact.damageObject(o, 25, v.state.x, v.state.y + 0.5, v.state.z);
      const damaged = o.hp;
      g.inventory.add('repair_kit', 3);
      g.inventory.setSelected(g.inventory.slots.indexOf('repair_kit'));
      steps(1);
      const hint = document.querySelector('#target').textContent;
      const firstE = g.interact.useRepairKit();
      const after1 = o.hp, kits1 = g.inventory.count('repair_kit');
      const secondE = g.interact.useRepairKit();
      const after2 = o.hp, kits2 = g.inventory.count('repair_kit');
      // Full hull: E is no longer a repair, so it boards instead.
      const thirdE = g.interact.useRepairKit();
      g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      const boarded = g.vehicles.boarded === v;
      if (boarded) g.vehicles.tryExit();
      steps(2);
      return { ok: damaged === 15 && firstE && after1 === 35 && kits1 === 2 && secondE && after2 === 40 && kits2 === 1 &&
        !thirdE && boarded && /Repair/.test(hint),
        damaged, after1, after2, kits1, kits2, boarded, hint };
    `);

    await run('slide: a glancing wall contact slides along it instead of stopping dead', `
      const v = g.vehicles.list.find((h) => h.kind === 'buggy');
      // A gentle, clear 30 m run along +x, with 4 m of clear ground beside it.
      const sp = g.world.findSpawn();
      let lane = null;
      for (let ring = 0; ring <= 160 && !lane; ring += 20) for (let k = 0; k < 24 && !lane; k++) {
        const sx = sp.x + Math.cos(k) * ring, sz = sp.z + Math.sin(k) * ring;
        if (g.world.heightAt(sx, sz) < WL + 0.6 || g.world.slopeAt(sx, sz) > 0.12) continue;
        let ok = true;
        for (let d = 0; d <= 30 && ok; d += 1) for (const off of [0, 2, 4]) {
          const x = sx + d, z = sz + off;
          if (g.world.heightAt(x, z) < WL + 0.4 || g.world.slopeAt(x, z) > 0.18 || g.world.vehicleBlocked(x, z, 1.8)) ok = false;
        }
        if (ok) lane = { x: sx, z: sz };
      }
      if (!lane) return { ok: false, detail: 'no clear lane' };
      const ids = [];
      const wz = Math.floor(lane.z + 4);
      for (let i = -4; i <= 34; i++) {
        const x = Math.floor(lane.x) + i;
        const id = 'slide-wall:' + x + ':' + wz;
        ids.push(id);
        g.world.setPlaced({ id, type: 'wall', x, z: wz, y: g.world.heightAt(x + 0.5, wz + 0.5) - 0.3 });
      }
      // Aim 35 degrees into the wall and drive.
      const h = Math.atan2(-Math.cos(0.61), -Math.sin(0.61));
      v.state.x = lane.x; v.state.z = lane.z; v.state.y = g.world.heightAt(lane.x, lane.z);
      v.state.heading = h;
      v.state.vx = v.state.vz = v.state.yawRate = 0;
      g.player.pos.set(v.state.x, v.state.y, v.state.z);
      steps(1);
      const boarded = g.vehicles.tryBoard(v.state.x, v.state.z, v.state.y);
      g.input.keys.add('KeyW');
      for (let i = 0; i < 240; i++) { g.input.yaw = v.state.heading; g.update(DT); }
      g.input.keys.delete('KeyW');
      const along = v.state.x - lane.x;
      const perp = v.state.z - lane.z;
      for (const id of ids) g.world.removePlaced(id);
      g.vehicles.tryExit();
      steps(2);
      return { ok: boarded && along > 12 && perp <= 4 - 1.1 + 0.05 && perp > 2.0,
        alongMetres: r3(along), perpendicular: r3(perp), wallAt: 4, hull: 1.1 };
    `);

    // Feedback tuning: both land vehicles turn tight at a crawl (a pivot
    // share of steering survives at low speed). Pre-tune radii at 1.2 m/s
    // were buggy 2.22 m and motorcycle 1.39 m.
    for (const [kind, limit] of [['buggy', 1.6], ['motorcycle', 1.0]]) {
      await run(`handling: the ${kind} turns tight at a crawl (radius < ${limit} m)`, `
        const v = g.vehicles.list.find((h) => h.kind === '${kind}');
        const sp = g.world.findSpawn();
        // A flat, clear pad 8 m across.
        let pad = null;
        for (let ring = 0; ring <= 200 && !pad; ring += 10) for (let k = 0; k < 32 && !pad; k++) {
          const x = sp.x + Math.cos(k) * ring, z = sp.z + Math.sin(k) * ring;
          let ok = true;
          for (let a = 0; a < 16 && ok; a++) for (const r of [0, 2, 4]) {
            const px = x + Math.cos(a / 16 * Math.PI * 2) * r, pz = z + Math.sin(a / 16 * Math.PI * 2) * r;
            if (g.world.heightAt(px, pz) < WL + 0.6 || g.world.slopeAt(px, pz) > 0.08 || g.world.vehicleBlocked(px, pz, 1.4)) ok = false;
          }
          if (ok) pad = { x, z };
        }
        if (!pad) return { ok: false, detail: 'no flat pad' };
        v.state.x = pad.x; v.state.z = pad.z; v.state.y = g.world.heightAt(pad.x, pad.z);
        v.state.vx = v.state.vz = v.state.yawRate = 0;
        g.player.pos.set(v.state.x, v.state.y, v.state.z);
        steps(1);
        const boarded = g.vehicles.tryBoard(v.state.x, v.state.z, v.state.y);
        g.input.keys.add('KeyD');
        let yaw = 0, dist = 0, minSpeed = Infinity;
        for (let i = 0; i < 240; i++) {
          const fwd = -(v.state.vx * Math.sin(v.state.heading) + v.state.vz * Math.cos(v.state.heading));
          if (fwd < 1.2) g.input.keys.add('KeyW'); else g.input.keys.delete('KeyW');
          const h0 = v.state.heading, x0 = v.state.x, z0 = v.state.z;
          g.input.yaw = v.state.heading; g.update(DT);
          if (i >= 60) {
            yaw += Math.abs(v.state.heading - h0);
            dist += Math.hypot(v.state.x - x0, v.state.z - z0);
            minSpeed = Math.min(minSpeed, Math.hypot(v.state.vx, v.state.vz));
          }
        }
        g.input.keys.delete('KeyW'); g.input.keys.delete('KeyD');
        steps(90);
        g.vehicles.tryExit();
        steps(2);
        const radius = dist / yaw;
        return { ok: boarded && radius < ${limit} && minSpeed > 0.5 && yaw > 2,
          radiusMetres: r3(radius), turnedRad: r3(yaw), metres: r3(dist), minSpeed: r3(minSpeed) };
      `);
    }

    // Smoother suspension: the chassis eases onto its wheel plane instead of
    // snapping to it every frame. Over the climbing route the body's peak
    // vertical acceleration is well under the raw ground plane's, the body
    // never strays more than 8 cm from the plane, and the wheels still touch
    // the ground.
    await run('suspension: the buggy body absorbs bumps and the wheels keep contact', `
      const v = g.vehicles.list.find((h) => h.kind === 'buggy');
      const r = arg;
      v.state.x = r.x; v.state.z = r.z; v.state.y = g.world.heightAt(r.x, r.z); v.state.heading = r.heading;
      v.state.vx = v.state.vz = v.state.yawRate = 0;
      g.player.pos.set(v.state.x, v.state.y, v.state.z);
      steps(2);
      const boarded = g.vehicles.tryBoard(v.state.x, v.state.z, v.state.y);
      steps(30);
      const plane = () => {
        const s = v.state, fx = -Math.sin(s.heading), fz = -Math.cos(s.heading), rx = -fz, rz = fx;
        const at = (a, c) => g.world.heightAt(s.x + fx * a + rx * c, s.z + fz * a + rz * c);
        return (at(1.25, -0.82) + at(1.25, 0.82) + at(-1.3, -0.82) + at(-1.3, 0.82)) / 4;
      };
      const body = [], raw = [];
      let maxOff = 0, maxGap = 0, minGap = 0;
      g.input.keys.add('KeyW');
      for (let i = 0; i < 240; i++) {
        g.input.yaw = v.state.heading; g.update(DT);
        const p = plane();
        body.push(v.bodyY); raw.push(p);
        maxOff = Math.max(maxOff, Math.abs(v.bodyY - p));
        for (const gap of wheelGaps(v)) { maxGap = Math.max(maxGap, gap); minGap = Math.min(minGap, gap); }
      }
      g.input.keys.delete('KeyW');
      steps(120);
      // Peak vertical acceleration (m/s^2): the jolt a rider feels.
      const peak = (a) => { let m = 0; for (let i = 2; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - 2 * a[i - 1] + a[i - 2]) / (DT * DT)); return m; };
      const pb = peak(body), pr = peak(raw);
      g.vehicles.tryExit();
      steps(2);
      return { ok: boarded && pb < pr * 0.6 && maxOff <= 0.08 + 1e-6 && maxGap < 0.05 && minGap > -0.05,
        bodyPeakAccel: r3(pb), groundPeakAccel: r3(pr), reduction: r3(1 - pb / pr), maxBodyOffset: r3(maxOff),
        wheelFloatMax: r3(maxGap), wheelSinkMax: r3(-minGap) };
    `, route);

    if (process.argv[2]) {
      await evalIn(`
        const v = g.vehicles.list.find((h) => h.kind === 'motorcycle') ?? g.vehicles.list.find((h) => h.kind === 'buggy');
        const fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
        g.player.pos.set(v.state.x + fx * 6 + fz * 3, g.world.heightAt(v.state.x + fx * 6 + fz * 3, v.state.z + fz * 6 - fx * 3), v.state.z + fz * 6 - fx * 3);
        const e = g.player.eyePosition(new T.Vector3());
        g.input.yaw = Math.atan2(-(v.state.x - e.x), -(v.state.z - e.z));
        g.input.pitch = -0.2;
        steps(2); g.render();
      `);
      await page.screenshot({ path: process.argv[2] });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r).length;
  console.log(`\n=== SUMMARY ===\n${results.length} checks, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
