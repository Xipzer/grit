// Vehicle damage states, fuel consumption and the repair flow (solo, plus
// the shared sim the server runs):
//  - the damage-state bands and what each costs (power, fuel), measured on
//    the shared sim for a buggy, a motorboat and a minicopter;
//  - fuel burn rules (throttle, collective, passenger, damage) and that the
//    sim spends exactly what the helm shows;
//  - in game (Game.update): a motorboat's helm shows the burn and warns of
//    low fuel; damage shows on the helm, the target and the engine (smoke,
//    fire when critical); shot to zero it is a wreck that throws you out,
//    stays in the save across a reload, cannot be boarded and is patched by
//    a repair kit; the map marks it yours with its state.
const assert = require('node:assert/strict');
const p = require('./puppeteer.cjs');
const url = require('./preview-url.cjs');
const V_DECAY_HOURS = 4;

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
      const boat = () => g.vehicles.list.find((v) => v.kind === 'motorboat');
      const helm = () => document.querySelector('#raft-helm').textContent;
      const target = () => document.querySelector('#target').textContent.trim();
      const smoke = (v) => { let s = null, f = null; v.group.traverse((o) => { if (o.name === 'damage-smoke') s = o; if (o.name === 'damage-fire') f = o; });
        return { smoke: !!s && s.visible, fire: !!f && f.visible && !!s && s.visible }; };`;
    const ev = (body, arg) => page.evaluate(new Function('arg', H + body), arg);

    // 1. Damage-state bands.
    const bands = await ev(`return [40, 30, 29, 20, 19, 10, 9, 1, 0].map((hp) => hp + ':' + V.hullCondition(hp, 40));`);
    assert.deepEqual(bands, ['40:intact', '30:intact', '29:worn', '20:worn', '19:damaged', '10:damaged', '9:critical', '1:critical', '0:wrecked']);
    console.log(`PASS damage states: ${bands.join(' ')}`);

    // 2. What each state costs, on the shared sim (flat ground, open sea).
    const cost = await ev(`
      const land = { heightAt: () => 20, waterLevelAt: () => 12 };
      const sea = { heightAt: () => -30, waterLevelAt: () => V.WATER_LEVEL };
      const top = (kind, hull) => { const s = V.createVehicleState(kind, 0, 0, 0); s.y = 20; s.occupants = ['p'];
        for (let i = 0; i < 600; i++) V.stepVehicle(s, { throttle: 1, steer: 0, hull }, land, 1 / 60);
        return r3(Math.hypot(s.vx, s.vz)); };
      const boatRun = (hull, passenger) => { const s = V.createVehicleState('motorboat', 0, 0, 0); s.fuel = 90; s.occupants = ['p'];
        if (passenger) s.passenger = 'q';
        for (let i = 0; i < 600; i++) V.stepVehicle(s, { throttle: 1, steer: 0, hull }, sea, 1 / 60);
        return { speed: r3(Math.hypot(s.vx, s.vz)), used: r3(90 - s.fuel) }; };
      const climb = (hull) => { const s = V.createVehicleState('minicopter', 0, 0, 0); s.y = 20; s.fuel = 150; s.occupants = ['p'];
        for (let i = 0; i < 90; i++) V.stepVehicle(s, { throttle: 0, steer: 0, lift: 1, aimYaw: 0, hull }, land, 1 / 60);
        const y0 = s.y; for (let i = 0; i < 180; i++) V.stepVehicle(s, { throttle: 0, steer: 0, lift: 1, aimYaw: 0, hull }, land, 1 / 60);
        return r3((s.y - y0) / 3); };
      return {
        buggy: [1, 0.6, 0.4, 0.2].map((h) => top('buggy', h)),
        boat: [1, 0.4, 0.2].map((h) => boatRun(h, false)),
        boatPassenger: boatRun(1, true),
        climb: [1, 0.4, 0.2].map(climb),
      };`);
    const [bI, bW, bD, bC] = cost.buggy;
    assert(bW === bI && Math.abs(bD / bI - 0.85) < 0.02 && Math.abs(bC / bI - 0.6) < 0.02, JSON.stringify(cost.buggy));
    const [mI, mD, mC] = cost.boat;
    assert(Math.abs(mI.used - 15) < 0.05 && Math.abs(mD.used - 15 * 1.15) < 0.05 && Math.abs(mC.used - 15 * 1.35) < 0.05, JSON.stringify(cost.boat));
    assert(mD.speed < mI.speed * 0.9 && mC.speed < mI.speed * 0.66, JSON.stringify(cost.boat));
    assert(Math.abs(cost.boatPassenger.used - 15 * 1.15) < 0.05 && Math.abs(cost.boatPassenger.speed - mI.speed) < 0.01, JSON.stringify(cost.boatPassenger));
    const [cI, cD, cC] = cost.climb;
    assert(Math.abs(cD / cI - 0.85) < 0.03 && Math.abs(cC / cI - 0.6) < 0.03, JSON.stringify(cost.climb));
    console.log(`PASS state costs: buggy top ${bI} / worn ${bW} / damaged ${bD} / critical ${bC} m/s; motorboat 10 s full throttle ${mI.speed} m/s on ${mI.used} fuel, damaged ${mD.speed} on ${mD.used}, critical ${mC.speed} on ${mC.used}; with a passenger ${cost.boatPassenger.used} fuel; minicopter climb ${cI} / ${cD} / ${cC} m/s`);

    // 3. Fuel burn rules (fuel-seconds per second).
    const burn = await ev(`
      const st = (kind, o = {}) => Object.assign(V.createVehicleState(kind, 0, 0, 0), { occupants: ['p'], fuel: 50 }, o);
      return {
        boat: [V.fuelBurnRate(st('motorboat'), { throttle: 1, steer: 0 }), V.fuelBurnRate(st('motorboat'), { throttle: 0.5, steer: 0 }),
          V.fuelBurnRate(st('motorboat'), { throttle: 0, steer: 1 }), V.fuelBurnRate(st('motorboat', { passenger: 'q' }), { throttle: 1, steer: 0 }),
          V.fuelBurnRate(st('motorboat'), { throttle: 1, steer: 0, hull: 0.2 })].map(r3),
        skiff: r3(V.fuelBurnRate(st('skiff'), { throttle: 1, steer: 0 })),
        heli: [V.fuelBurnRate(st('minicopter', { grounded: true }), { throttle: 0, steer: 0, lift: 0 }),
          V.fuelBurnRate(st('minicopter', { grounded: false }), { throttle: 0, steer: 0, lift: 0 }),
          V.fuelBurnRate(st('minicopter', { grounded: false }), { throttle: 0, steer: 0, lift: 1 }),
          V.fuelBurnRate(st('minicopter', { grounded: false }), { throttle: 0, steer: 0, lift: -1 }),
          V.fuelBurnRate(st('minicopter', { grounded: false, passenger: 'q' }), { throttle: 0, steer: 0, lift: 0 }),
          V.fuelBurnRate(st('minicopter', { grounded: false, occupants: [] }), { throttle: 0, steer: 0, lift: 0 })].map(r3),
        // The sim spends exactly the rate: a hover with a passenger for 10 s.
        spent: (() => { const s = st('minicopter', { grounded: false, y: 40, rpm: 1, passenger: 'q', fuel: 100 });
          const w = { heightAt: () => 20, waterLevelAt: () => 12 };
          for (let i = 0; i < 600; i++) V.stepVehicle(s, { throttle: 0, steer: 0, lift: 0, aimYaw: 0 }, w, 1 / 60);
          return r3(100 - s.fuel); })(),
      };`);
    assert.deepEqual(burn.boat, [1.5, 0.75, 0, 1.725, 2.025]);
    assert.equal(burn.skiff, 1);
    assert.deepEqual(burn.heli, [0.4, 1, 1.5, 0.8, 1.15, 0]);
    assert(Math.abs(burn.spent - 11.5) < 0.05, `hover spent ${burn.spent}`);
    console.log(`PASS fuel burn: motorboat full/half/idle/passenger/critical ${burn.boat.join(' / ')}; skiff ${burn.skiff}; minicopter idle/hover/climb/descend/passenger/unpiloted ${burn.heli.join(' / ')}; a 10 s passenger hover spends ${burn.spent}`);

    // 4. In game: a motorboat on the sea near spawn, boarded and fuelled.
    const setup = await ev(`
      g.input.locked = true; g.creatures.setEnabled(false); steps(300);
      const sp = g.world.findSpawn();
      let spot = null;
      for (let d = 20; d < 2500 && !spot; d += 4) for (let k = 0; k < 16 && !spot; k++) {
        const a = k / 16 * Math.PI * 2, x = sp.x + Math.cos(a) * d, z = sp.z + Math.sin(a) * d;
        let open = true;
        for (let r = 0; r <= 30 && open; r += 3) for (let j = 0; j < 8 && open; j++) {
          const b = j / 8 * Math.PI * 2; if (g.world.heightAt(x + Math.cos(b) * r, z + Math.sin(b) * r) > V.WATER_LEVEL - 3) open = false;
        }
        if (open) spot = { x, z };
      }
      if (!spot) return null;
      const v = g.vehicles.spawnMotorboat(spot.x, spot.z, 0);
      g.player.pos.set(spot.x + 1.5, V.WATER_LEVEL, spot.z); g.player.vel.set(0, 0, 0); steps(2);
      const boarded = g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      v.state.fuel = 60; steps(2);
      return { id: v.id, boarded, helm: helm() };`);
    assert(setup && setup.boarded && /^Motorboat.*Fuel 60s/.test(setup.helm), JSON.stringify(setup));

    // Fuel readout and the low-fuel warning, through the keyboard throttle.
    const drive = await ev(`const v = boat(); const toasts = []; const t0 = g.hud.toast.bind(g.hud);
      g.hud.toast = (text, o) => { toasts.push(text); t0(text, o); };
      g.input.keys.add('KeyW'); steps(120);
      const running = helm(), f1 = v.state.fuel;
      v.state.fuel = 33; steps(2); // 22 s left at 1.5/s: no warning yet
      const warnBefore = toasts.filter((t) => /Low fuel/.test(t)).length;
      v.state.fuel = 18; steps(2);
      const low = helm(); const warned = toasts.filter((t) => /Low fuel/.test(t));
      steps(30);
      const once = toasts.filter((t) => /Low fuel/.test(t)).length;
      g.input.keys.delete('KeyW'); steps(2);
      const idle = helm();
      g.hud.toast = t0;
      return { running, spent: r3(60 - f1), low, warnBefore, warned, once, idle };`);
    assert(/Fuel 5[78]s · 1\.5\/s/.test(drive.running) && Math.abs(drive.spent - 3) < 0.05, JSON.stringify(drive));
    assert(/Fuel 18s · 1\.5\/s · LOW/.test(drive.low) && drive.warnBefore === 0 && drive.warned.length === 1 && drive.once === 1, JSON.stringify(drive));
    assert(/Fuel 18s/.test(drive.idle) && !/\/s/.test(drive.idle), JSON.stringify(drive));
    console.log(`PASS fuel readout: 2 s at full throttle spends ${drive.spent} ("${drive.running.match(/Fuel[^A-Z]*/)[0].trim()}"); at 18 s "${drive.low.match(/Fuel[^A-Z]*LOW/)[0]}" and one toast "${drive.warned[0]}"; idle shows no draw`);

    // Damage states on the helm, the engine and the burn.
    const states = await ev(`const v = boat(), o = g.world.objectById(v.id); v.state.fuel = 60;
      const read = (hp) => { o.hp = hp; g.input.keys.add('KeyW'); steps(3); const r = { helm: helm(), ...smoke(v), condition: v.condition, burn: r3(v.burnRate) }; g.input.keys.delete('KeyW'); steps(1); return r; };
      return { worn: read(25), damaged: read(15), critical: read(8), full: read(40) };`);
    assert(/Hull 25\/40 · Worn/.test(states.worn.helm) && !states.worn.smoke && states.worn.burn === 1.5, JSON.stringify(states.worn));
    assert(/Hull 15\/40 · Damaged/.test(states.damaged.helm) && states.damaged.smoke && !states.damaged.fire && states.damaged.burn === 1.725, JSON.stringify(states.damaged));
    assert(/Hull 8\/40 · Critical/.test(states.critical.helm) && /2\.0\/s/.test(states.critical.helm) && states.critical.smoke && states.critical.fire &&
      states.critical.burn === 2.025, JSON.stringify(states.critical));
    assert(!/Hull/.test(states.full.helm) && !states.full.smoke, JSON.stringify(states.full));
    console.log(`PASS damage on the helm: worn "${states.worn.helm.match(/Hull[^A-Z]*Worn/)[0]}" no smoke; damaged smoke, burn ${states.damaged.burn}/s; critical smoke + fire, burn ${states.critical.burn}/s ("${states.critical.helm.match(/Fuel[^A-Z]*/)[0].trim()}"); repaired: clean`);

    // Shot to zero: a wreck that throws the driver out.
    const wreck = await ev(`const v = boat(), o = g.world.objectById(v.id); const toasts = []; const t0 = g.hud.toast.bind(g.hud);
      g.hud.toast = (text, opt) => { toasts.push(text); t0(text, opt); };
      g.interact.damageObject(o, 60, v.state.x, v.state.y, v.state.z); steps(2);
      g.hud.toast = t0;
      g.player.pos.set(v.state.x + 1.5, V.WATER_LEVEL, v.state.z); g.player.vel.set(0, 0, 0); steps(2);
      const offered = g.vehicles.nearestBoardable(g.player.pos.x, g.player.pos.z, g.player.pos.y) === v;
      const tried = g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y);
      g.worldMap.draw();
      const mark = g.worldMap.drawnVehicles.find((m) => m.id === v.id);
      g.save();
      const saved = JSON.parse(localStorage.getItem('grit-save-v1')).vehicles.hulls.find((h) => h.id === v.id);
      return { inList: g.vehicles.list.includes(v), wrecked: v.wrecked, aboard: !!g.vehicles.boarded, toast: toasts.find((t) => /wrecked/.test(t)),
        offered, tried, hint: target(), map: mark?.label, saved: saved && { hp: saved.hp, occupants: saved.state.occupants.length } };`);
    assert(wreck.inList && wreck.wrecked && !wreck.aboard && /Your motorboat was wrecked/.test(wreck.toast ?? '') && !wreck.offered && !wreck.tried &&
      /Wrecked · Needs a Repair Kit/.test(wreck.hint) && /MOTORBOAT · \d+ m · YOURS · WRECK/.test(wreck.map ?? '') &&
      wreck.saved?.hp === 0 && wreck.saved.occupants === 0, JSON.stringify(wreck));
    console.log(`PASS wreck: shot to 0 -> "${wreck.toast}", driver thrown out, cannot be boarded; target "${wreck.hint}", map "${wreck.map}", saved with hp 0`);

    // The wreck survives a reload, then a repair kit patches it.
    await page.reload(); await ready();
    const back = await ev(`g.input.locked = true; g.creatures.setEnabled(false); steps(2); const v = boat();
      g.player.pos.set(v.state.x + 1.5, V.WATER_LEVEL, v.state.z); g.player.vel.set(0, 0, 0); steps(2);
      const before = { wrecked: v.wrecked, hp: g.world.objectById(v.id).hp, burnt: v.group.children[0].rotation.z > 0.1 };
      g.inventory.add('repair_kit', 2); g.inventory.setSelected(g.inventory.slots.indexOf('repair_kit')); steps(2);
      const hint = target();
      const toasts = []; const t0 = g.hud.toast.bind(g.hud); g.hud.toast = (text, opt) => { toasts.push(text); t0(text, opt); };
      const first = g.interact.useRepairKit(); steps(2);
      const after1 = { hp: g.world.objectById(v.id).hp, wrecked: v.wrecked, condition: v.condition, hint: target() };
      const second = g.interact.useRepairKit(); steps(2);
      g.hud.toast = t0;
      const boarded = (g.inventory.setSelected(0), steps(1), g.vehicles.tryBoard(g.player.pos.x, g.player.pos.z, g.player.pos.y));
      return { before, hint, first, after1, second, hp2: g.world.objectById(v.id).hp, toasts, boarded, kits: g.inventory.count('repair_kit') };`);
    assert(back.before.wrecked && back.before.hp === 0 && back.before.burnt, JSON.stringify(back));
    assert(/Wrecked · E · Repair → 20\/40/.test(back.hint) && back.first && back.after1.hp === 20 && !back.after1.wrecked && back.after1.condition === 'worn' &&
      /Worn .*E · Repair → 40\/40/.test(back.after1.hint) && back.second && back.hp2 === 40 && back.boarded && back.kits === 0 &&
      /wreck patched \+20 · hull 20\/40 · Worn/.test(back.toasts[0] ?? ''), JSON.stringify(back));
    console.log(`PASS repair flow: after a reload the wreck is still burnt at 0; "${back.hint}" -> "${back.toasts[0]}" -> "${back.after1.hint}" -> "${back.toasts[1]}"; boardable again`);

    // Upkeep (solo, the server rule): an idle buggy past the grace decays
    // (target and map say so), a roof over it stops that, a seed raft never
    // decays, the clock is saved, and an old wreck is cleared away.
    const up = await ev(`if (g.vehicles.boarded) g.vehicles.tryExit(); steps(2);
      const sp = g.world.findSpawn();
      let spot = null;
      for (let d = 10; d < 300 && !spot; d += 3) for (let k = 0; k < 16 && !spot; k++) {
        const x = sp.x + Math.cos(k / 16 * Math.PI * 2) * d, z = sp.z + Math.sin(k / 16 * Math.PI * 2) * d;
        if (g.world.heightAt(x, z) > V.WATER_LEVEL + 1 && !g.world.vehicleBlocked(x, z, 2.5)) spot = { x, z };
      }
      const v = g.vehicles.spawnBuggy(spot.x, spot.z, 0), o = g.world.objectById(v.id);
      const raft = g.vehicles.list.find((q) => q.kind === 'raft');
      g.player.pos.set(spot.x + 2.4, g.world.heightAt(spot.x + 2.4, spot.z), spot.z); g.player.vel.set(0, 0, 0);
      g.inventory.setSelected(0); steps(5);
      v.upkeep.idle = V.VEHICLE_DECAY_GRACE + 10; raft.upkeep.idle = V.VEHICLE_DECAY_GRACE + 10;
      const hp0 = o.hp; steps(120);
      const decayed = { lost: r3(hp0 - o.hp), note: v.upkeepNote, hint: target(), raftIdle: raft.upkeep.idle, raftNote: raft.upkeepNote };
      g.worldMap.draw();
      decayed.map = g.worldMap.drawnVehicles.find((m) => m.id === v.id)?.label;
      g.save();
      decayed.savedIdle = JSON.parse(localStorage.getItem('grit-save-v1')).vehicles.hulls.find((h) => h.id === v.id)?.idle;
      // A roof 2.6 m over it: a garage.
      const rx = Math.floor(v.state.x), rz = Math.floor(v.state.z);
      g.world.setPlaced({ id: 'garage-test', type: 'roof', x: rx, z: rz, y: v.state.y + 2.6 });
      steps(70); const hpG = o.hp; steps(120);
      const garage = { lost: r3(hpG - o.hp), note: v.upkeepNote, sheltered: v.sheltered };
      g.world.removePlaced('garage-test');
      // An old wreck is cleared away.
      const toasts = []; const t0 = g.hud.toast.bind(g.hud); g.hud.toast = (text, opt) => { toasts.push(text); t0(text, opt); };
      o.hp = 0; steps(2); v.upkeep.wreckAge = V.WRECK_TTL - 0.5; steps(1);
      const wreckNote = v.upkeepNote;
      steps(60);
      g.hud.toast = t0;
      return { decayed, garage, wreckNote, cleared: !g.vehicles.list.includes(v), toasts };`);
    const perSec = 40 / (V_DECAY_HOURS * 3600);
    assert(Math.abs(up.decayed.lost - 2 * perSec) < 0.0005 && up.decayed.note === 'Decaying' && /Decaying · E · Board/.test(up.decayed.hint) &&
      /DUNE BUGGY · \d+ m · YOURS · PARKED · DECAYING/.test(up.decayed.map ?? '') && up.decayed.raftIdle === 0 && up.decayed.raftNote === '' &&
      up.decayed.savedIdle >= 1810, JSON.stringify(up.decayed));
    assert(up.garage.lost === 0 && up.garage.sheltered && up.garage.note === 'Sheltered', JSON.stringify(up.garage));
    assert(/Cleared in 1 min/.test(up.wreckNote) && up.cleared && up.toasts.some((t) => /Dune Buggy wreck was cleared away/.test(t)), JSON.stringify(up));
    console.log(`PASS upkeep: past the grace an idle buggy loses ${up.decayed.lost} hull in 2 s (40 over 4 h); target "${up.decayed.hint}", map "${up.decayed.map}"; seed raft exempt; idle clock saved (${up.decayed.savedIdle} s); under a roof "${up.garage.note}", no loss; an old wreck "${up.wreckNote}" -> "${up.toasts.find((t) => /cleared/.test(t))}"`);

    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
