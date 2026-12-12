// Minicopter (solo): the landing pad rule, real right-click kit deploy, E to
// board, G to fuel, rotor spool-up visuals, then keyboard flight through
// Game.update: take off (Space), hover hold, pitch forward (W, the rotor disc
// leading), yaw with the view (arrow keys), land (Ctrl), refuel rules,
// save/reload in the air, autorotation on a dry tank (with and without a
// flare), and a crash (bailing out at altitude) that wrecks the hull, which
// stays in the save and a repair kit patches; canopy strikes at any height,
// and ditching on the sea (flooded engine, flooding hull, sinks, gone).
const assert = require('node:assert/strict');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await p.launch({ executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    const ready = () => page.waitForFunction('window.__game && window.__vehicles', { polling: 100, timeout: 120000 });
    await page.goto(url('?menu=0&fresh=1&seed=123&time=12')); await ready();
    const H = `const g = window.__game, V = window.__vehicles, DT = 1 / 60;
      const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
      const r3 = (v) => Math.round(v * 1000) / 1000;
      const heli = () => g.vehicles.list.find((v) => v.kind === 'minicopter');
      const alt = (v) => v.state.y - Math.max(V.WATER_LEVEL, g.world.heightAt(v.state.x, v.state.z));`;
    const ev = (body, arg) => page.evaluate(new Function('arg', H + body), arg);

    // Landing pad rule: the preview and the right-click refuse a pad whose
    // rotor disc a tree canopy reaches, on otherwise level ground.
    const pad = await ev(`
      g.input.locked = true; g.creatures.setEnabled(false);
      for (let i = 0; i < 300; i++) g.update(DT);
      g.inventory.add('minicopter_kit', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('minicopter_kit'));
      const flat = (x, z) => V.heliPadProblem(x, z, { heightAt: (px, pz) => g.world.heightAt(px, pz), inBounds: () => true }, () => false) === null;
      const sp = g.world.findSpawn();
      const tree = g.world.objectsNear(sp.x, sp.z, 200).find((o) => o.hp > 0 && (o.type === 'tree_oak' || o.type === 'tree_pine') && flat(o.x + 3, o.z));
      if (!tree) return null;
      // Stand 4.5 m behind the pad centre, which is 3 m from the trunk.
      g.player.pos.set(tree.x + 3, g.world.heightAt(tree.x + 3, tree.z + 4.5), tree.z + 4.5); g.player.vel.set(0, 0, 0);
      g.input.yaw = 0; g.update(DT);
      const preview = g.vehicles.minicopterSite(g.player.pos, 0);
      const before = g.vehicles.list.length;
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
      g.update(DT);
      return { tree: tree.type, preview, placed: g.vehicles.list.length - before, kits: g.inventory.count('minicopter_kit'),
        slope: V.heliPadProblem(0, 0, { heightAt: (x) => 20 + x * 0.4, inBounds: () => true }, () => false),
        wet: V.heliPadProblem(0, 0, { heightAt: () => V.WATER_LEVEL - 1, inBounds: () => true }, () => false) };`);
    assert(pad, 'no tree on level ground near spawn');
    assert(typeof pad.preview === 'string' && /rotor disc/.test(pad.preview) && pad.placed === 0 && pad.kits === 1, JSON.stringify(pad));
    assert(/flatter/.test(pad.slope) && /dry/.test(pad.wet));
    console.log(`PASS pad rule: next to a ${pad.tree} on level ground -> "${pad.preview}", kit kept; a 0.4 grade -> "${pad.slope}", water -> "${pad.wet}"`);

    // Deploy: walk the spawn rings until a right-click sets one down.
    const deployed = await ev(`
      g.inventory.setSelected(g.inventory.slots.indexOf('minicopter_kit'));
      const sp = g.world.findSpawn();
      for (let r = 0; r <= 150; r += 6) for (let k = 0; k < 16; k++) {
        const x = sp.x + Math.cos(k / 16 * Math.PI * 2) * r, z = sp.z + Math.sin(k / 16 * Math.PI * 2) * r;
        if (g.world.heightAt(x, z) < V.WATER_LEVEL + 1) continue;
        g.player.pos.set(x, g.world.heightAt(x, z), z); g.player.vel.set(0, 0, 0);
        g.input.yaw = k / 16 * Math.PI * 2;
        g.update(DT);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
        window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
        g.update(DT);
        const v = heli();
        if (v) return { id: v.id, kits: g.inventory.count('minicopter_kit'), fuel: v.state.fuel, grounded: v.state.grounded,
          onGround: Math.abs(v.state.y - g.world.heightAt(v.state.x, v.state.z)) < 1e-6, hp: g.world.objectById(v.id).hp,
          padOk: V.heliPadProblem(v.state.x, v.state.z, { heightAt: (px, pz) => g.world.heightAt(px, pz), inBounds: () => true }, () => false) === null };
      }
      return null;`);
    assert(deployed, 'no pad for the minicopter near spawn');
    assert.deepEqual({ ...deployed, id: undefined }, { id: undefined, kits: 0, fuel: 0, grounded: true, onGround: true, hp: 40, padOk: true });
    console.log(`PASS deploy: ${deployed.id} set down on the ground, kit spent, empty tank, 40 hull`);

    // Parking indicator: the world map draws the parked minicopter as a
    // vehicle marker at its pose, with name, distance and state.
    const mapped = await ev(`const v = heli();
      g.player.pos.set(v.state.x + 30, g.world.heightAt(v.state.x + 30, v.state.z), v.state.z); steps(1);
      g.worldMap.draw();
      const m = g.worldMap.drawnVehicles.find((d) => d.id === v.id);
      return m && { kind: m.kind, state: m.state, label: m.label, dx: r3(m.x - v.state.x), dz: r3(m.z - v.state.z),
        legend: document.querySelector('.map-legend .lg-veh')?.textContent };`);
    assert(mapped && mapped.kind === 'minicopter' && mapped.state === 'parked' && mapped.dx === 0 && mapped.dz === 0 &&
      /^MINICOPTER · 30 m · YOURS · PARKED$/.test(mapped.label) && mapped.legend === 'Vehicle', JSON.stringify(mapped));
    console.log(`PASS map parking indicator: "${mapped.label}" at the hull's pose; legend "${mapped.legend}"`);

    // The trigger on foot: the held pistol fires (aimed at the sky).
    const trigger = (n) => `let shots = 0; const prev = g.weapon.onShot; g.weapon.onShot = (s) => { shots++; prev?.(s); };
      const ammo0 = g.inventory.count('ammo_9');
      // Repeated pulls (the pistol is semi-auto) through the real trigger path.
      g.input.pitch = 1.2;
      for (let k = 0; k < ${n} / 10; k++) { g.input.touchPrimary(true); steps(5); g.input.touchPrimary(false); steps(5); }
      g.weapon.onShot = prev; g.input.pitch = 0; return { shots, mag: g.weapon.mag };`;
    const onFoot = await ev(`g.inventory.add('pistol', 1); g.inventory.add('ammo_9', 24);
      g.inventory.setSelected(g.inventory.slots.indexOf('pistol')); steps(60); g.weapon.startReload(); steps(150); ` + trigger(60));
    assert(onFoot.shots > 0, JSON.stringify(onFoot));

    // Board with E, fuel with G (3 wood), read the helm.
    await ev(`const v = heli(); g.player.pos.set(v.state.x + 2, g.world.heightAt(v.state.x + 2, v.state.z), v.state.z); g.inventory.add('wood', 3); g.inventory.setSelected(0); steps(2);`);
    await page.keyboard.press('e'); await ev(`steps(30);`);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('g'); await ev(`steps(1);`); }
    const fuelled = await ev(`const v = heli(); steps(2); return { boarded: g.vehicles.boarded === v, fuel: v.state.fuel,
      helm: document.querySelector('#raft-helm').textContent };`);
    assert(fuelled.boarded && fuelled.fuel > 149.5 && fuelled.fuel <= 150, JSON.stringify(fuelled)); // the engine idles while piloted
    assert.match(fuelled.helm, /^Minicopter.*Fuel 150s.*Alt 0 m/);
    console.log(`PASS board + G x3: tank 150 s; helm "${fuelled.helm}"`);
    // The pilot's hands are on the controls: the same trigger fires nothing.
    const aboard = await ev(`g.inventory.setSelected(g.inventory.slots.indexOf('pistol')); steps(60); const r = (() => { ` + trigger(60) + ` })();
      g.inventory.setSelected(0); steps(2); return { ...r, boarded: g.vehicles.boarded === heli() };`);
    assert(aboard.boarded && aboard.shots === 0, JSON.stringify(aboard));
    console.log(`PASS pilot seat fires nothing: 6 trigger pulls with a loaded pistol fire ${onFoot.shots} shots on foot, ${aboard.shots} from the pilot's seat (mag ${aboard.mag})`);

    // Rotor visuals on the ground: the engine spools the rotor up (no lift
    // before flight RPM), the blades cone and blur into a disc at speed.
    const spool = await ev(`const v = heli(); const y0 = v.state.y;
      const disc = () => { let d = null; v.group.traverse((o) => { if (o.name === 'rotor-disc') d = o; }); return d; };
      const blade = () => { let b = null; v.group.traverse((o) => { if (o.name === 'rotor-blade' && !b) b = o; }); return b; };
      // Fresh from G the engine has been idling a moment: cut the rpm to 0.
      v.state.rpm = 0; v.rotorVis = 0; g.update(DT);
      g.input.keys.add('Space'); steps(20);
      const early = { rpm: r3(v.state.rpm), vis: r3(v.rotorVis), dy: r3(v.state.y - y0), disc: disc().visible };
      steps(70);
      g.input.keys.delete('Space');
      const late = { rpm: r3(v.state.rpm), vis: r3(v.rotorVis), disc: disc().visible, opacity: r3(disc().material.opacity),
        cone: r3(Math.abs(blade().rotation.x)), dy: r3(v.state.y - y0) };
      return { early, late };`);
    assert(spool.early.rpm < 0.5 && spool.early.dy === 0 && !spool.early.disc, JSON.stringify(spool));
    assert(spool.late.rpm === 1 && spool.late.vis > 0.9 && spool.late.disc && spool.late.opacity > 0.2 && spool.late.cone > 0.04 && spool.late.dy > 0,
      JSON.stringify(spool));
    console.log(`PASS rotor spool: after 0.33 s rpm ${spool.early.rpm}, still on the skids, no blur; by 1.5 s rpm 1, rendered ${spool.late.vis}, blur disc ${spool.late.opacity}, blades coned ${spool.late.cone} rad, lifting`);

    // Take off: hold Space for 5 s.
    const off = await ev(`const v = heli(); const y0 = v.state.y;
      g.input.keys.add('Space'); for (let i = 0; i < 300; i++) { g.update(DT); } g.input.keys.delete('Space');
      return { climbed: r3(v.state.y - y0), alt: r3(alt(v)), vy: r3(v.state.vy), grounded: v.state.grounded };`);
    assert(off.climbed > 18 && !off.grounded, JSON.stringify(off));
    console.log(`PASS take off: +${off.climbed} m in 5 s (alt ${off.alt} m), airborne`);

    // Hover hold: hands off for 4 s after a 1 s settle.
    const hover = await ev(`const v = heli(); steps(60); const y0 = v.state.y, x0 = v.state.x, z0 = v.state.z;
      let maxDy = 0; for (let i = 0; i < 240; i++) { g.update(DT); maxDy = Math.max(maxDy, Math.abs(v.state.y - y0)); }
      return { maxDy: r3(maxDy), drift: r3(Math.hypot(v.state.x - x0, v.state.z - z0)), hp: g.world.objectById(v.id).hp };`);
    assert(hover.maxDy < 0.5 && hover.drift < 0.5, JSON.stringify(hover));
    console.log(`PASS hover hold: 4 s hands-off, altitude within ${hover.maxDy} m, drift ${hover.drift} m`);

    // G in the air is refused.
    await page.keyboard.press('g');
    const airFuel = await ev(`steps(1); return heli().state.fuel;`);
    assert(airFuel < 150);

    // Forward flight: W pitches the nose down and accelerates; altitude holds.
    const fwd = await ev(`const v = heli(); const y0 = v.state.y, h = v.state.heading;
      g.input.keys.add('KeyW'); for (let i = 0; i < 180; i++) { g.input.yaw = h; g.update(DT); }
      const fx = -Math.sin(v.state.heading), fz = -Math.cos(v.state.heading);
      let head = null; v.group.traverse((o) => { if (o.name === 'rotor-head') head = o; });
      const out = { speed: r3(Math.hypot(v.state.vx, v.state.vz)), along: r3(v.state.vx * fx + v.state.vz * fz),
        pitch: r3(v.state.pitch), dy: r3(v.state.y - y0), model: r3(-v.group.rotation.x), disc: r3(-head.rotation.x) };
      g.input.keys.delete('KeyW'); for (let i = 0; i < 240; i++) { g.input.yaw = h; g.update(DT); }
      out.after = r3(Math.hypot(v.state.vx, v.state.vz)); return out;`);
    assert(fwd.speed > 12 && fwd.along > 12 && fwd.pitch > 0.3 && Math.abs(fwd.dy) < 1.5 && fwd.model === fwd.pitch && fwd.after < 4 && fwd.disc > 0.12, JSON.stringify(fwd));
    console.log(`PASS forward: ${fwd.speed} m/s nose-down ${fwd.pitch} rad (model ${fwd.model}), rotor disc leads it a further ${fwd.disc} rad, altitude change ${fwd.dy} m; slows to ${fwd.after} m/s hands-off`);

    // Yaw: the arrow key turns the view and the nose follows it.
    const yaw = await ev(`const v = heli(); g.input.yaw = v.state.heading; const h0 = v.state.heading;
      g.input.keys.add('ArrowLeft'); steps(60); g.input.keys.delete('ArrowLeft'); steps(60);
      return { turned: r3(v.state.heading - h0), err: r3(Math.atan2(Math.sin(g.input.yaw - v.state.heading), Math.cos(g.input.yaw - v.state.heading))) };`);
    assert(yaw.turned > 1.3 && Math.abs(yaw.err) < 0.05, JSON.stringify(yaw));
    console.log(`PASS yaw: arrow 1 s turns the nose ${yaw.turned} rad, settles ${yaw.err} rad from the view`);

    // Save in the air and reload: the hull comes back aboard, same pose and fuel.
    const saved = await ev(`const v = heli(); g.save(); return { id: v.id, state: JSON.parse(JSON.stringify(v.state)) };`);
    await page.reload(); await ready();
    const back = await ev(`g.input.locked = true; g.creatures.setEnabled(false); const v = heli();
      return { id: v?.id, boarded: g.vehicles.boarded === v, state: JSON.parse(JSON.stringify(v.state)) };`);
    assert.deepEqual({ id: back.id, boarded: back.boarded, state: back.state }, { id: saved.id, boarded: true, state: saved.state });
    console.log(`PASS save/reload in the air: ${back.id} aboard at the same pose (alt kept), fuel ${back.state.fuel.toFixed(1)} s`);

    // Land: hold Ctrl until the skids touch; a full-sink landing is free.
    const land = await ev(`const v = heli(); const hp0 = g.world.objectById(v.id).hp;
      g.input.keys.add('ControlLeft'); let t = 0; while (!v.state.grounded && t < 1200) { g.update(DT); t++; } g.input.keys.delete('ControlLeft');
      steps(30);
      return { grounded: v.state.grounded, seconds: r3(t / 60), hpLost: hp0 - g.world.objectById(v.id).hp, alt: r3(alt(v)) };`);
    assert(land.grounded && land.hpLost === 0 && land.alt < 0.01, JSON.stringify(land));
    console.log(`PASS land: Ctrl sets it down in ${land.seconds} s with no hull loss`);
    await page.keyboard.press('g');
    const groundFuel = await ev(`steps(1); return heli().state.fuel;`);
    assert(groundFuel > airFuel - 40 && groundFuel <= 150, 'G refuels on the ground');

    // Autorotation: climb, the tank runs dry with the pilot aboard. The rotor
    // windmills (rendered spinning), the sink holds near 6 m/s, the helm
    // says so, and a flare in the last 4 m (Space) lands it clean.
    const auto = await ev(`const v = heli(); const id = v.id;
      g.input.keys.add('Space'); steps(360); g.input.keys.delete('Space'); steps(30);
      const height = r3(alt(v)); v.state.fuel = 0; const hp0 = g.world.objectById(id).hp;
      let t = 0, maxSink = 0, helm = '', minVis = 1;
      while (!v.state.grounded && t < 1800) {
        if (alt(v) < 4) g.input.keys.add('Space');
        g.update(DT); t++;
        maxSink = Math.max(maxSink, -v.state.vy);
        if (alt(v) >= 4) minVis = Math.min(minVis, v.rotorVis); // the flare spends it on purpose
        if (t === 120) helm = document.querySelector('#raft-helm').textContent;
      }
      g.input.keys.delete('Space'); steps(10);
      return { height, seconds: r3(t / 60), maxSink: r3(maxSink), helm, minVis: r3(minVis), grounded: v.state.grounded,
        hpLost: hp0 - g.world.objectById(id).hp, aboard: g.vehicles.boarded === v };`);
    assert(auto.grounded && auto.aboard && auto.maxSink < 6.5 && auto.hpLost === 0 && /Autorotating/.test(auto.helm) && auto.minVis > 0.5,
      JSON.stringify(auto));
    console.log(`PASS autorotation: dry tank at ${auto.height} m -> max sink ${auto.maxSink} m/s, rotor windmilling at >= ${auto.minVis} of flight RPM until the flare, helm "${auto.helm.slice(0, 60)}...", flared down in ${auto.seconds} s with no hull loss`);
    // Without a flare it lands scuffed but whole.
    const noFlare = await ev(`const v = heli(); g.inventory.add('wood', 2); steps(1); return v.id;`);
    await page.keyboard.press('g'); await page.keyboard.press('g');
    const scuff = await ev(`const v = heli(); const hp0 = g.world.objectById(v.id).hp;
      g.input.keys.add('Space'); steps(360); g.input.keys.delete('Space'); steps(30); v.state.fuel = 0;
      let t = 0; while (!v.state.grounded && t < 1800) { g.update(DT); t++; }
      steps(10); return { lost: hp0 - g.world.objectById(v.id).hp, alive: !!heli() };`);
    assert(scuff.alive && scuff.lost > 0 && scuff.lost <= 5, JSON.stringify(scuff));
    console.log(`PASS autorotation without a flare: lands at ~6 m/s, -${scuff.lost} hull, still flyable (${noFlare})`);

    // Crash: refuel, climb, then bail out (E) at altitude: no pilot, no
    // rotor, a fall. The hull is a wreck (the server rule): it stays in the
    // world and the save, cannot be boarded, and a repair kit patches it.
    await ev(`g.inventory.add('wood', 3); steps(1);`);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('g'); await ev(`steps(1);`); }
    await ev(`g.input.keys.add('Space'); steps(360); g.input.keys.delete('Space'); steps(30);`);
    const high = await ev(`return r3(alt(heli()));`);
    await page.keyboard.press('e');
    const crash = await ev(`const v = heli(), id = v.id;
      let t = 0; while (!v.wrecked && t < 900) { g.update(DT); t++; }
      steps(30);
      g.player.pos.set(v.state.x + 2, g.world.heightAt(v.state.x + 2, v.state.z), v.state.z); g.player.vel.set(0, 0, 0); steps(2);
      const offered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y) === v;
      const hint = document.querySelector('#target').textContent;
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1')).vehicles.hulls.find((h) => h.id === id);
      g.worldMap.draw();
      const mark = g.worldMap.drawnVehicles.find((m) => m.id === id);
      return { wrecked: v.wrecked, hp: g.world.objectById(id).hp, aboard: !!g.vehicles.boarded, seconds: r3(t / 60),
        savedHp: saved ? saved.hp : null, offered, hint, map: mark ? mark.label : null };`);
    assert(high > 20 && crash.wrecked && crash.hp === 0 && !crash.aboard && crash.savedHp === 0 && !crash.offered &&
      /Wrecked · Needs a Repair Kit · Cleared in 60 min/.test(crash.hint) && /YOURS · WRECK · CLEARED IN 60 MIN$/.test(crash.map ?? ''), JSON.stringify({ high, ...crash }));
    console.log(`PASS crash: bailed out at ${high} m -> the empty minicopter falls and is wrecked in ${crash.seconds} s; target "${crash.hint.trim()}", map "${crash.map}", saved with hp 0, not boardable`);
    const fix = await ev(`const v = heli();
      g.inventory.add('repair_kit', 1); g.inventory.setSelected(g.inventory.slots.indexOf('repair_kit')); steps(2);
      const hint = document.querySelector('#target').textContent;
      const ok = g.interact.useRepairKit(); steps(2);
      const offered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y) === v;
      return { ok, hint, hp: g.world.objectById(v.id).hp, wrecked: v.wrecked, condition: v.condition, offered, kits: g.inventory.count('repair_kit') };`);
    assert(fix.ok && /Wrecked · E · Repair → 20\/40/.test(fix.hint) && fix.hp === 20 && !fix.wrecked && fix.condition === 'worn' && fix.offered && fix.kits === 0,
      JSON.stringify(fix));
    console.log(`PASS wreck repair: "${fix.hint.trim()}" -> hull ${fix.hp}/40 (${fix.condition}), boardable again, kit spent`);
    // Canopies at any height: seated, airborne beside a tall tree at 60 %
    // of its height, W flies the rotor into the crown: a strike, stopped
    // at the crown edge. 3 m over the top it passes clean.
    const canopy = await ev(`const v = heli(), o = g.world.objectById(v.id);
      g.inventory.setSelected(0); o.hp = 40; v.setHull(40, 40);
      g.player.pos.set(v.state.x + 1.5, v.state.y, v.state.z); steps(1);
      if (!g.vehicles.boarded) g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      steps(30);
      const sp = g.world.findSpawn();
      const trees = g.world.objectsNear(sp.x, sp.z, 220).filter((t) => (t.type === 'tree_oak' || t.type === 'tree_pine') && t.hp > 0 && t.scale >= 3);
      let T = null;
      for (const t of trees) {
        const h = V.TREE_HEIGHT * t.scale, others = g.world.objectsNear(t.x, t.z + 15, 40).filter((q) => q !== t);
        let clear = true;
        for (let d = 25; d >= -30 && clear; d -= 0.5) {
          if (d >= 8 && others.some((q) => V.heliTreeContact(q, t.x, t.y + h * 0.6, t.z + d))) clear = false;
          if (others.some((q) => V.heliTreeContact(q, t.x, t.y + h + 3, t.z + d))) clear = false;
          if (d >= 8 && g.world.heightAt(t.x, t.z + d) > t.y + h * 0.6 - 3) clear = false;
        }
        if (clear) { T = t; break; }
      }
      if (!T || g.vehicles.boarded !== v) return { found: !!T, boarded: g.vehicles.boarded === v };
      const H = V.TREE_HEIGHT * T.scale;
      const go = (y) => { Object.assign(v.state, { x: T.x, y, z: T.z + 25, heading: 0, vx: 0, vy: 0, vz: 0, yawRate: 0, pitch: 0, roll: 0, rpm: 1, grounded: false, fuel: 150 });
        g.input.yaw = 0; o.hp = 40; steps(1); };
      go(T.y + H * 0.6);
      g.input.keys.add('KeyW'); steps(360); g.input.keys.delete('KeyW'); steps(5);
      const into = { dist: r3(Math.hypot(v.state.x - T.x, v.state.z - T.z)), lost: 40 - g.world.objectById(v.id).hp };
      go(T.y + H + 3);
      // Fly until 8 m past the trunk (other trees further on are not ours).
      g.input.keys.add('KeyW');
      for (let i = 0; i < 600 && T.z - v.state.z < 8; i++) g.update(DT);
      g.input.keys.delete('KeyW');
      return { found: true, type: T.type, H: r3(H), into, over: { past: r3(T.z - v.state.z), lost: 40 - g.world.objectById(v.id).hp } };`);
    assert(canopy.found && canopy.into.lost >= 9 && canopy.into.dist > 3 && canopy.over.past > 5 && canopy.over.lost === 0, JSON.stringify(canopy));
    console.log(`PASS canopy: a ${canopy.H} m ${canopy.type} at 60 % of its height stops the minicopter ${canopy.into.dist} m from the trunk, -${canopy.into.lost} hull; 3 m over the top it passes clean`);

    // Ditching: Ctrl down onto open sea. The engine floods (Space does
    // nothing), the helm says so, the hull floods to a wreck that throws the
    // pilot out, then it sinks and is gone (from the map too).
    const ditch = await ev(`const v = heli(), o = g.world.objectById(v.id), id = v.id;
      const toasts = []; const t0 = g.hud.toast.bind(g.hud); g.hud.toast = (text, opt) => { toasts.push(text); t0(text, opt); };
      const sp = g.world.findSpawn();
      let sea = null;
      for (let d = 40; d < 2500 && !sea; d += 8) for (let k = 0; k < 16 && !sea; k++) {
        const x = sp.x + Math.cos(k / 16 * Math.PI * 2) * d, z = sp.z + Math.sin(k / 16 * Math.PI * 2) * d;
        let ok = true; for (let q = 0; q < 8 && ok; q++) if (g.world.heightAt(x + Math.cos(q) * 12, z + Math.sin(q) * 12) > V.WATER_LEVEL - 4) ok = false;
        if (ok && g.world.heightAt(x, z) < V.WATER_LEVEL - 6) sea = { x, z };
      }
      if (!sea) return null;
      Object.assign(v.state, { x: sea.x, y: V.WATER_LEVEL + 8, z: sea.z, vx: 0, vy: 0, vz: 0, rpm: 1, grounded: false, fuel: 150 }); o.hp = 40;
      g.input.keys.add('ControlLeft'); let t = 0; while (!v.state.grounded && t < 900) { g.update(DT); t++; } g.input.keys.delete('ControlLeft');
      steps(2);
      const helmText = document.querySelector('#raft-helm').textContent;
      const y0 = v.state.y, f0 = v.state.fuel;
      g.input.keys.add('Space'); steps(120); g.input.keys.delete('Space');
      const lifted = r3(v.state.y - y0), burned = r3(f0 - v.state.fuel);
      let n = 0; while (!v.wrecked && n < 1200) { g.update(DT); n++; }
      const ejected = !g.vehicles.boarded;
      let m = 0; while (g.vehicles.list.includes(v) && m < 2400) { g.update(DT); m++; }
      g.hud.toast = t0;
      g.worldMap.draw();
      return { ditched: v.state.ditched, helm: helmText, lifted, burned, floodSeconds: r3((n + 120 + 2) / 60), ejected,
        gone: !g.vehicles.list.includes(v), sinkSeconds: r3(m / 60), mapped: g.worldMap.drawnVehicles.some((d) => d.id === id), toasts };`);
    assert(ditch && ditch.ditched && /Ditched · engine flooded/.test(ditch.helm) && ditch.lifted === 0 && ditch.burned === 0 && ditch.ejected &&
      ditch.gone && !ditch.mapped && ditch.toasts.some((t) => /flooded and is sinking/.test(t)) && ditch.toasts.some((t) => /Minicopter sank/.test(t)),
      JSON.stringify(ditch));
    console.log(`PASS ditching: down on the sea -> helm "${ditch.helm.match(/Ditched[^A]*/)[0].trim()}", Space lifts ${ditch.lifted} m and burns ${ditch.burned}; floods to a wreck in ${ditch.floodSeconds} s (pilot thrown out), sinks and is gone in ${ditch.sinkSeconds} s: "${ditch.toasts.join('" / "')}"`);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
