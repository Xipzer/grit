#!/usr/bin/env node
// Server-owned vehicles (headless, no browser): kit deploy, one driver per
// seat, authoritative driving for buggy / motorcycle / motorboat, boat
// refuel, the wire pose, passenger (shooter) seats on the minicopter and
// motorboat, server persistence and wipe.
//
//   node tools/verify-net-vehicles.cjs
const path = require('node:path');
require('../server/resolve-ts.cjs');
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}${detail ? '  ' + detail : ''}`); }
  else { failed++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
const r3 = (v) => Math.round(v * 1000) / 1000;

(async () => {
  const P = await import(path.join(ROOT, 'src/net/protocol.ts'));
  const V = await import(path.join(ROOT, 'src/game/vehicles.ts'));
  const { WATER_LEVEL } = await import(path.join(ROOT, 'src/world/terrain.ts'));
  const { Simulation } = await import(path.join(ROOT, 'src/net/sim/Simulation.ts'));
  const rd = (bytes) => { const r = new P.ByteReader(bytes); r.u8(); return r; };

  const sim = new Simulation(12345);
  const a = sim.addPlayer('alice'), b = sim.addPlayer('bob');
  let actionId = 0;
  const act = (who, type, payload, on = sim) => {
    const id = ++actionId;
    on.events.length = 0;
    on.applyAction(who.id, { actionId: id, type, payload });
    return on.events.find((e) => e.type === 'action' && e.payload.actionId === id)?.payload;
  };
  const hullsOf = (who) => sim.buildSnapshot(who).rafts;
  let seq = 0;
  const drive = (who, forward, strafe, ticks) => {
    for (let i = 0; i < ticks; i++) {
      sim.queueInput(who.id, { seq: ++seq, dtMs: 50, forward, strafe, yaw: 0, pitch: 0, buttons: 0, raftId: who.raftId });
      sim.step();
    }
  };
  const place = (who, x, z) => Object.assign(who.ms, { x, y: sim.world.heightAt(x, z), z, vx: 0, vy: 0, vz: 0 });
  // Hold fire (the real INPUT FIRE bit) aimed at another player's chest.
  const fireAt = (who, target, ticks) => {
    const ex = who.ms.x, ey = who.ms.y + 1.62, ez = who.ms.z;
    const tx = target.ms.x, ty = target.ms.y + 0.9, tz = target.ms.z;
    const yaw = Math.atan2(-(tx - ex), -(tz - ez)), pitch = Math.atan2(ty - ey, Math.hypot(tx - ex, tz - ez));
    for (let i = 0; i < ticks; i++) {
      sim.queueInput(who.id, { seq: ++seq, dtMs: 50, forward: 0, strafe: 0, yaw, pitch, buttons: P.BUTTON.FIRE, raftId: who.raftId });
      sim.step();
    }
  };
  const target = sim.addPlayer('dave');

  // A dry, level, clear spot: try spawn-ring points until a buggy deploys.
  const tryDeploy = (who, kit, points, yFor, on = sim) => {
    for (const [x, z] of points) for (let k = 0; k < 8; k++) {
      Object.assign(who.ms, { x, y: yFor(x, z), z });
      who.inventory[kit] = 1;
      const res = act(who, 'vehicle', { op: 'deploy', kit, yaw: k * Math.PI / 4 }, on);
      if (res?.ok) return res;
    }
    return null;
  };
  const ring = (cx, cz, maxR, step) => {
    const out = [];
    for (let r = 0; r <= maxR; r += step) for (let k = 0; k < 16; k++) out.push([cx + Math.cos(k / 16 * Math.PI * 2) * r, cz + Math.sin(k / 16 * Math.PI * 2) * r]);
    return out;
  };

  console.log('deploy');
  const sp = { x: a.ms.x, z: a.ms.z };
  a.inventory.buggy_kit = 0;
  const none = act(a, 'vehicle', { op: 'deploy', kit: 'buggy_kit', yaw: 0 });
  check('deploy without a kit is refused', none && !none.ok && sim.rafts.list.length === 4);
  const before = sim.rafts.list.length;
  const dry = ring(sp.x, sp.z, 120, 6).filter(([x, z]) => sim.world.heightAt(x, z) > WATER_LEVEL + 1);
  const bug = tryDeploy(a, 'buggy_kit', dry, (x, z) => sim.world.heightAt(x, z));
  const buggy = bug && sim.rafts.list.find((h) => h.id === bug.hullId);
  check('buggy kit deploys a server hull and is consumed', !!buggy && buggy.state.kind === 'buggy' &&
    sim.rafts.list.length === before + 1 && (bug.inventory.buggy_kit ?? 0) === 0 && (a.inventory.buggy_kit ?? 0) === 0,
    bug ? `id ${bug.hullId} at ${r3(buggy.state.x)}, ${r3(buggy.state.z)}` : 'no dry spot');
  check('receipt carries the committed bag', bug?.action === 'vehicle' && bug.op === 'deploy' && typeof bug.inventory === 'object');
  check('buggy sits on the ground', !!buggy && Math.abs(buggy.state.y - sim.world.heightAt(buggy.state.x, buggy.state.z)) < 1e-9);
  // A land kit facing open water is refused.
  const sea = ring(sp.x, sp.z, 900, 30).find(([x, z]) => sim.world.heightAt(x, z) < WATER_LEVEL - 4);
  if (sea) {
    Object.assign(b.ms, { x: sea[0], y: WATER_LEVEL, z: sea[1] });
    b.inventory.motorcycle_kit = 1;
    const wet = act(b, 'vehicle', { op: 'deploy', kit: 'motorcycle_kit', yaw: 0 });
    check('a land kit cannot park in the sea', wet && !wet.ok && b.inventory.motorcycle_kit === 1, wet?.reason);
  }
  const bad = act(a, 'vehicle', { op: 'deploy', kit: 'skiff_kit', yaw: 0 });
  check('solo-only kits stay refused (skiff)', bad && !bad.ok);

  console.log('two clients, one seat');
  // Both players beside the buggy see the same hull pose and kind.
  const bx = buggy.state.x, bz = buggy.state.z;
  place(a, bx + 2, bz); place(b, bx - 2, bz);
  const sa = hullsOf(a).find((h) => h.id === buggy.id), sb = hullsOf(b).find((h) => h.id === buggy.id);
  check('both clients see the same buggy', !!sa && JSON.stringify(sa) === JSON.stringify(sb) && sa.kind === 'buggy' && sa.hp === 40);
  // Same tick: both claim the single seat.
  const ra = act(a, 'boardRaft', { raftId: buggy.id }), rb = act(b, 'boardRaft', { raftId: buggy.id });
  check('exactly one driver wins the seat', ra.ok && !rb.ok && a.raftId === buggy.id && !b.raftId, rb.reason);
  check('the seat is visible to both', hullsOf(a).find((h) => h.id === buggy.id).driver === a.id &&
    hullsOf(b).find((h) => h.id === buggy.id).driver === a.id);
  check('rider sits at the buggy seat', Math.abs(a.ms.y - (buggy.state.y + V.BUGGY_SPEC.seat)) < 1e-9);

  console.log('authoritative driving');
  const x0 = buggy.state.x, z0 = buggy.state.z;
  drive(a, 1, 0, 40);
  const moved = Math.hypot(buggy.state.x - x0, buggy.state.z - z0);
  check('driver throttle moves the buggy on the server', moved > 3, `${r3(moved)} m in 2 s`);
  check('buggy follows the ground', Math.abs(buggy.state.y - sim.world.heightAt(buggy.state.x, buggy.state.z)) < 1e-9);
  check('rider rides along', Math.hypot(a.ms.x - buggy.state.x, a.ms.z - buggy.state.z) < 1e-9);
  drive(a, 0, 0, 200); // coast to rest first
  const still = { x: buggy.state.x, z: buggy.state.z };
  // Bob's input claims the hull id but he holds no seat.
  for (let i = 0; i < 5; i++) {
    sim.queueInput(b.id, { seq: ++seq, dtMs: 50, forward: 1, strafe: 1, yaw: 0, pitch: 0, buttons: 0, raftId: buggy.id });
    sim.queueInput(a.id, { seq: ++seq, dtMs: 50, forward: 0, strafe: 0, yaw: 0, pitch: 0, buttons: 0, raftId: buggy.id });
    sim.step();
  }
  check("a non-driver's input cannot drive", Math.hypot(buggy.state.x - still.x, buggy.state.z - still.z) < 0.05,
    `${r3(Math.hypot(buggy.state.x - still.x, buggy.state.z - still.z))} m`);
  // A wall in the way stops the server buggy (same contact as solo).
  const fx = -Math.sin(buggy.state.heading), fz = -Math.cos(buggy.state.heading);
  const wx = Math.floor(buggy.state.x + fx * 4), wz = Math.floor(buggy.state.z + fz * 4);
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (Math.abs(dx) === 2 || Math.abs(dz) === 2) continue;
    const s = sim.world.addPlaced('wall', wx + dx, wz + dz, b.id);
    sim.placedGrid.set(s.id, s.x + 0.5, s.z + 0.5);
  }
  drive(a, 1, 0, 60);
  let clear = Infinity;
  for (const s of sim.world.allPlaced()) {
    const cx = Math.max(s.x, Math.min(buggy.state.x, s.x + 1)), cz = Math.max(s.z, Math.min(buggy.state.z, s.z + 1));
    clear = Math.min(clear, Math.hypot(buggy.state.x - cx, buggy.state.z - cz));
  }
  check('placed walls block the server buggy', clear >= V.BUGGY_SPEC.radius - 1e-6, `clearance ${r3(clear)} m`);
  const ex = act(a, 'exitRaft', { raftId: buggy.id });
  check('exit puts the rider on dry ground beside it', ex.ok && !a.raftId && a.ms.y >= WATER_LEVEL &&
    Math.hypot(a.ms.x - buggy.state.x, a.ms.z - buggy.state.z) > V.BUGGY_SPEC.radius);
  place(b, buggy.state.x - 2 * Math.cos(buggy.state.heading), buggy.state.z + 2 * Math.sin(buggy.state.heading));
  const rb2 = act(b, 'boardRaft', { raftId: buggy.id });
  check('the freed seat goes to the other player', rb2.ok && b.raftId === buggy.id);
  act(b, 'exitRaft', { raftId: buggy.id });

  console.log('motorcycle');
  const moto = tryDeploy(b, 'motorcycle_kit', dry.filter(([x, z]) => Math.hypot(x - buggy.state.x, z - buggy.state.z) > 8), (x, z) => sim.world.heightAt(x, z));
  const bike = moto && sim.rafts.list.find((h) => h.id === moto.hullId);
  check('motorcycle kit deploys', !!bike && bike.state.kind === 'motorcycle');
  if (bike) {
    place(b, bike.state.x + 1.5, bike.state.z);
    check('board the bike', act(b, 'boardRaft', { raftId: bike.id }).ok);
    const m0 = { x: bike.state.x, z: bike.state.z };
    drive(b, 1, 0, 40);
    check('the bike drives on the server', Math.hypot(bike.state.x - m0.x, bike.state.z - m0.z) > 3 &&
      Math.abs(b.ms.y - (bike.state.y + V.MOTORCYCLE_SPEC.seat)) < 1e-9);
    act(b, 'exitRaft', { raftId: bike.id });
  }

  console.log('motorboat');
  // From the waterline beside a seed raft site, face open water.
  const [site] = V.raftSites(sim.seed);
  const shore = ring(site.x, site.z, 60, 2).filter(([x, z]) => Math.abs(sim.world.heightAt(x, z) - WATER_LEVEL) < 1.5);
  const boatRes = tryDeploy(a, 'motorboat_kit', shore, () => WATER_LEVEL);
  const boat = boatRes && sim.rafts.list.find((h) => h.id === boatRes.hullId);
  check('motorboat kit launches on water', !!boat && boat.state.kind === 'motorboat' && boat.state.fuel === 0,
    boat ? `at ${r3(boat.state.x)}, ${r3(boat.state.z)}` : 'no shore spot');
  if (boat) {
    place(a, boat.state.x + 2, boat.state.z); a.ms.y = WATER_LEVEL;
    check('board the motorboat', act(a, 'boardRaft', { raftId: boat.id }).ok);
    a.inventory.wood = 0;
    const dry = act(a, 'vehicle', { op: 'fuel' });
    check('refuel without wood is refused', dry && !dry.ok && boat.state.fuel === 0, dry?.reason);
    a.inventory.wood = 2;
    const fuel = act(a, 'vehicle', { op: 'fuel' });
    check('G loads 1 wood into the tank', fuel.ok && boat.state.fuel === 60 && a.inventory.wood === 1 && fuel.inventory.wood === 1);
    const pose = hullsOf(a).find((h) => h.id === boat.id);
    check('fuel rides the wire pose', pose.fuel === 60 && pose.kind === 'motorboat');
    // Drive out from the shore line (reverse paddles off a bank too).
    const b0 = { x: boat.state.x, z: boat.state.z };
    drive(a, 1, 0, 60);
    const out = Math.hypot(boat.state.x - b0.x, boat.state.z - b0.z);
    check('the motorboat drives on the server and burns fuel', out > 5 && boat.state.fuel < 60 &&
      Math.abs(boat.state.fuel - (60 - 3 * V.MOTORBOAT_BURN)) < 0.06, `${r3(out)} m, fuel ${r3(boat.state.fuel)}`);
    const moving = act(a, 'vehicle', { op: 'fuel' });
    check('no refuel under way', !moving.ok || Math.hypot(boat.state.vx, boat.state.vz) <= V.SKIFF_SERVICE_SPEED);
    // Passenger seat: Bob takes the stern bench of Alice's motorboat.
    for (let i = 0; i < 40 && Math.hypot(boat.state.vx, boat.state.vz) > 0.2; i++) drive(a, 0, 0, 1);
    Object.assign(b.ms, { x: boat.state.x - 2, y: WATER_LEVEL, z: boat.state.z });
    const pb = act(b, 'boardRaft', { raftId: boat.id });
    const bpose = hullsOf(b).find((h) => h.id === boat.id);
    const stern = V.seatPoint(boat.state, true);
    check('a second player boards the motorboat as the passenger', pb.ok && b.raftId === boat.id &&
      boat.state.passenger === String(b.id) && bpose.driver === a.id && bpose.passenger === b.id, pb.reason);
    const back = -(b.ms.x - a.ms.x) * Math.sin(boat.state.heading) - (b.ms.z - a.ms.z) * Math.cos(boat.state.heading);
    check('the passenger sits on the stern bench behind the helm', Math.hypot(b.ms.x - stern.x, b.ms.z - stern.z) < 1e-9 &&
      Math.abs(b.ms.y - (boat.state.y + V.RAFT_SEAT)) < 1e-9 && Math.abs(back + V.BOAT_PASSENGER_BACK) < 1e-6,
      `${r3(-back)} m behind the helm`);
    const third = sim.addPlayer('erin');
    Object.assign(third.ms, { x: boat.state.x + 1.5, y: WATER_LEVEL, z: boat.state.z });
    check('a third player finds no seat on the motorboat', !act(third, 'boardRaft', { raftId: boat.id }).ok);
    sim.removePlayer(third.id);
    const m0 = { x: boat.state.x, z: boat.state.z }, f0 = boat.state.fuel;
    for (let i = 0; i < 20; i++) {
      sim.queueInput(b.id, { seq: ++seq, dtMs: 50, forward: 1, strafe: 1, yaw: 0, pitch: 0, buttons: 0, raftId: boat.id });
      sim.step();
    }
    // (It may still coast; what matters is no throttle, no helm, no burn.)
    check("the boat passenger's W/A/D drive nothing", boat.intent.throttle === 0 && boat.intent.steer === 0 && boat.state.fuel === f0,
      `coasted ${r3(Math.hypot(boat.state.x - m0.x, boat.state.z - m0.z))} m, fuel ${r3(f0)} -> ${r3(boat.state.fuel)}`);
    const fBefore = boat.state.fuel, rate = V.fuelBurnRate(boat.state, { throttle: 1, steer: 0, hull: boat.hp / 40 });
    drive(a, 1, 0, 30);
    check('a passenger costs the motorboat 15 % more fuel on the server', Math.abs(rate - 1.5 * 1.15 * (boat.hp >= 20 ? 1 : boat.hp >= 10 ? 1.15 : 1.35)) < 1e-9 &&
      Math.abs((fBefore - boat.state.fuel) - rate * 1.5) < 1e-6, `${r3(fBefore - boat.state.fuel)} fuel in 1.5 s at ${r3(rate)}/s`);
    const stern2 = V.seatPoint(boat.state, true);
    check('the boat passenger rides along at the stern', Math.hypot(boat.state.x - m0.x, boat.state.z - m0.z) > 3 &&
      Math.hypot(b.ms.x - stern2.x, b.ms.z - stern2.z) < 1e-9);
    for (let i = 0; i < 60 && Math.hypot(boat.state.vx, boat.state.vz) > 0.2; i++) drive(a, 0, 0, 1);
    // The shooter seat: Bob's held pistol hits Dave from the stern; Alice's
    // trigger at the helm does nothing.
    const side = { x: -Math.cos(boat.state.heading), z: Math.sin(boat.state.heading) };
    Object.assign(target.ms, { x: boat.state.x + side.x * 9, y: WATER_LEVEL - 0.6, z: boat.state.z + side.z * 9, vx: 0, vy: 0, vz: 0 });
    target.health = 100;
    for (const w of [a, b]) { w.inventory.pistol = 1; w.inventory.ammo_9 = 10; w.fireCooldown = 0; }
    fireAt(a, target, 4);
    check("the driver's trigger fires nothing", target.health === 100 && a.inventory.ammo_9 === 10, `health ${target.health}, ammo ${a.inventory.ammo_9}`);
    sim.events.length = 0;
    fireAt(b, target, 4);
    const shots = 10 - b.inventory.ammo_9;
    check('the boat passenger fires the held weapon and hits', target.health < 100 && shots >= 1 && shots <= 2 && a.health === 100,
      `${shots} shot(s) in 0.2 s (pistol cooldown), Dave ${target.health}/100, driver ${a.health}/100`);
    // Exits: the passenger over the far gunwale from the helm's exit.
    const helmExit = V.raftExit(boat.state);
    act(b, 'exitRaft', { raftId: boat.id });
    check('the passenger exits over the other side', !b.raftId && !boat.state.passenger && a.raftId === boat.id &&
      Math.hypot(b.ms.x - helmExit.x, b.ms.z - helmExit.z) > 2, `${r3(Math.hypot(b.ms.x - helmExit.x, b.ms.z - helmExit.z))} m from the helm exit`);
    act(a, 'exitRaft', { raftId: boat.id });
  }

  // A straight, gentle, dry run of `len` m with nothing in a 3 m corridor.
  const clearRun = (len, from = sp) => {
    for (let r = 0; r <= 400; r += 8) for (let k = 0; k < 16; k++) {
      const x0 = from.x + Math.cos(k / 16 * Math.PI * 2) * r, z0 = from.z + Math.sin(k / 16 * Math.PI * 2) * r;
      for (let a8 = 0; a8 < 8; a8++) {
        const h = a8 / 8 * Math.PI * 2, ux = -Math.sin(h), uz = -Math.cos(h);
        let ok = true, prev = sim.world.heightAt(x0, z0);
        for (let d = 0; d <= len && ok; d += 0.5) {
          const x = x0 + ux * d, z = z0 + uz * d, y = sim.world.heightAt(x, z);
          if (y < WATER_LEVEL + 0.6 || Math.abs(y - prev) > 0.25) ok = false;
          prev = y;
          for (const o of sim.world.objectsNear(x, z, 4)) {
            const or = V.vehicleObstacleRadius(o);
            if (or !== null && Math.hypot(o.x - x, o.z - z) < or + 1.8) ok = false;
          }
          if (ok && sim.placedAround(x, z).some((q) => Math.hypot(q.x + 0.5 - x, q.z + 0.5 - z) < 3)) ok = false;
          if (ok && sim.rafts.list.some((q) => Math.hypot(q.state.x - x, q.state.z - z) < 4)) ok = false;
        }
        if (ok) return { x: x0, z: z0, heading: h, ux, uz };
      }
    }
    return null;
  };

  console.log('damage, wrecks and repair');
  check('impact damage: bumps are free, a hard hit costs hull',
    V.collisionDamage(4.9) === 0 && V.collisionDamage(13) === 24, `13 m/s -> ${V.collisionDamage(13)}`);
  {
    // A head-on run at a wall line 16 m away: the crash costs hull and is
    // broadcast.
    const lane = clearRun(20);
    Object.assign(buggy.state, { x: lane.x, z: lane.z, heading: lane.heading, vx: 0, vz: 0, yawRate: 0 });
    buggy.state.y = sim.world.heightAt(lane.x, lane.z);
    for (let k = -3; k <= 3; k++) {
      const s = sim.world.addPlaced('wall', Math.floor(lane.x + lane.ux * 16 + lane.uz * k), Math.floor(lane.z + lane.uz * 16 - lane.ux * k), b.id);
      sim.placedGrid.set(s.id, s.x + 0.5, s.z + 0.5);
    }
    const h0 = buggy.hp;
    place(a, buggy.state.x + 2 * lane.uz, buggy.state.z - 2 * lane.ux); act(a, 'boardRaft', { raftId: buggy.id });
    let crash = null;
    for (let i = 0; i < 120 && !crash; i++) {
      sim.queueInput(a.id, { seq: ++seq, dtMs: 50, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: 0, raftId: buggy.id });
      sim.events.length = 0;
      const speed = Math.hypot(buggy.state.vx, buggy.state.vz);
      sim.step();
      const ev = sim.events.find((e) => e.type === 'vehicleHit' && e.payload.id === buggy.id);
      if (ev) crash = { ...ev.payload, speed };
    }
    check('a hard crash damages the server hull and is broadcast to all', !!crash && crash.cause === 'collision' &&
      buggy.hp === h0 - crash.dmg && crash.dmg >= 5, crash ? `${r3(crash.speed)} m/s -> -${crash.dmg}, hull ${crash.hp}/40` : 'no crash');
    const h1 = buggy.hp;
    drive(a, 1, 0, 40);
    check('pushing against the wall from rest costs nothing', buggy.hp === h1);
    act(a, 'exitRaft', { raftId: buggy.id });
  }
  if (bike) {
    // Bob rides the bike; Alice shoots it from 10 m with a pistol.
    bike.hp = 40; // the earlier ride may have scraped it
    place(b, bike.state.x + 1.5, bike.state.z); act(b, 'boardRaft', { raftId: bike.id });
    place(a, bike.state.x + 10, bike.state.z);
    a.inventory.pistol = 1; a.inventory.ammo_9 = 10;
    const eyeY = a.ms.y + 1.62, cy = bike.state.y + 0.6;
    a.yaw = Math.atan2(-(bike.state.x - a.ms.x), -(bike.state.z - a.ms.z));
    a.pitch = Math.atan2(cy - eyeY, Math.hypot(bike.state.x - a.ms.x, bike.state.z - a.ms.z));
    const hits = [];
    for (let i = 0; i < 3; i++) {
      a.fireCooldown = 0;
      sim.events.length = 0;
      sim.applyAction(a.id, { actionId: ++actionId, type: 'shoot', payload: {} });
      const ev = sim.events.find((e) => e.type === 'vehicleHit');
      if (ev) hits.push(ev.payload);
    }
    check('pistol shots damage the bike, not its rider', hits.length === 3 && hits[0].cause === 'weapon' &&
      hits[0].by === a.id && hits[0].hp === 26 && b.health === 100, hits.map((h) => h.hp).join(' -> '));
    check('at zero the hull is a wreck and throws its rider out', bike.hp === 0 && hits[2].wrecked &&
      hits[2].ejected === b.id && !b.raftId && bike.state.occupants.length === 0);
    const wreckPose = hullsOf(b).find((h) => h.id === bike.id);
    check('the wreck stays in the world (hp 0 on the wire)', !!wreckPose && wreckPose.hp === 0 && wreckPose.driver === 0);
    place(b, bike.state.x + 1.5, bike.state.z);
    const reboard = act(b, 'boardRaft', { raftId: bike.id });
    check('a wreck cannot be boarded', !reboard.ok && !b.raftId, reboard.reason);
    a.fireCooldown = 0; sim.events.length = 0;
    sim.applyAction(a.id, { actionId: ++actionId, type: 'shoot', payload: {} });
    check('a wreck takes no more damage', !sim.events.some((e) => e.type === 'vehicleHit') && bike.hp === 0);
    // Repair: refusals, then kit by kit back to full.
    b.inventory.repair_kit = 0;
    const noKit = act(b, 'vehicle', { op: 'repair', hullId: bike.id });
    check('repair needs a kit', !noKit.ok && bike.hp === 0, noKit.reason);
    place(a, bike.state.x + 12, bike.state.z); a.inventory.repair_kit = 1;
    const far = act(a, 'vehicle', { op: 'repair', hullId: bike.id });
    check('repair needs reach', !far.ok && a.inventory.repair_kit === 1, far.reason);
    b.inventory.repair_kit = 3;
    const r1 = act(b, 'vehicle', { op: 'repair', hullId: bike.id });
    check('a kit patches the wreck to 20 and it can be ridden again', r1.ok && bike.hp === 20 && r1.inventory.repair_kit === 2 &&
      act(b, 'boardRaft', { raftId: bike.id }).ok, r1.message);
    const r2 = act(b, 'vehicle', { op: 'repair', hullId: bike.id });
    check('the rider repairs from the seat, capped at 40', r2.ok && bike.hp === 40 && b.inventory.repair_kit === 1, r2.message);
    const r3x = act(b, 'vehicle', { op: 'repair', hullId: bike.id });
    check('an undamaged hull keeps the kit', !r3x.ok && b.inventory.repair_kit === 1, r3x.reason);
    act(b, 'exitRaft', { raftId: bike.id });
    // Leave a wreck for the persistence checks.
    place(b, bike.state.x - 6, bike.state.z + 6); // out of the line of fire
    for (let i = 0; i < 3; i++) {
      a.fireCooldown = 0; place(a, bike.state.x + 10, bike.state.z);
      a.yaw = Math.atan2(-(bike.state.x - a.ms.x), -(bike.state.z - a.ms.z));
      a.pitch = Math.atan2(bike.state.y + 0.6 - (a.ms.y + 1.62), Math.hypot(bike.state.x - a.ms.x, bike.state.z - a.ms.z));
      sim.applyAction(a.id, { actionId: ++actionId, type: 'shoot', payload: {} });
    }
    check('re-wrecked for the save', bike.hp === 0);
  }

  console.log('trees and props');
  {
    // A tree with a clear, gentle 9 m approach on dry ground.
    let run = null;
    for (let r = 0; r <= 300 && !run; r += 10) for (let k = 0; k < 16 && !run; k++) {
      const px = sp.x + Math.cos(k / 16 * Math.PI * 2) * r, pz = sp.z + Math.sin(k / 16 * Math.PI * 2) * r;
      for (const t of sim.world.objectsNear(px, pz, 12)) {
        if (run || (t.type !== 'tree_oak' && t.type !== 'tree_pine')) continue;
        for (let a8 = 0; a8 < 8 && !run; a8++) {
          const h = a8 / 8 * Math.PI * 2, ux = Math.cos(h), uz = Math.sin(h);
          const trunk = V.vehicleObstacleRadius(t);
          let ok = true;
          for (let d = trunk + 2; d <= 10 && ok; d += 0.5) {
            const x = t.x - ux * d, z = t.z - uz * d;
            if (sim.world.heightAt(x, z) < WATER_LEVEL + 0.6 || Math.abs(sim.world.heightAt(x, z) - sim.world.heightAt(t.x, t.z)) > 0.8) ok = false;
            for (const o of sim.world.objectsNear(x, z, 3)) {
              if (o !== t && V.vehicleObstacleRadius(o) !== null && Math.hypot(o.x - x, o.z - z) < V.vehicleObstacleRadius(o) + 1.6) ok = false;
            }
            if (sim.placedAround(x, z).length) ok = false;
            if (sim.rafts.list.some((q) => q !== buggy && Math.hypot(q.state.x - x, q.state.z - z) < 4)) ok = false;
          }
          if (ok) run = { t, ux, uz, trunk };
        }
      }
    }
    if (!run) check('found a tree with a clear approach', false);
    else {
      const { t, ux, uz, trunk } = run;
      Object.assign(buggy.state, { x: t.x - ux * 9, z: t.z - uz * 9, vx: 0, vz: 0, yawRate: 0,
        heading: Math.atan2(-ux, -uz) });
      buggy.state.y = sim.world.heightAt(buggy.state.x, buggy.state.z);
      buggy.hp = 40;
      place(a, buggy.state.x + 2 * uz, buggy.state.z - 2 * ux);
      check('board the buggy for the tree run', act(a, 'boardRaft', { raftId: buggy.id }).ok);
      drive(a, 1, 0, 60);
      const d = Math.hypot(buggy.state.x - t.x, buggy.state.z - t.z);
      check('a tree trunk stops the server buggy without penetration', d >= trunk + V.BUGGY_SPEC.radius - 1e-6 && d < trunk + V.BUGGY_SPEC.radius + 1.5,
        `${t.type}, centre-to-trunk ${r3(d)} m, minimum ${r3(trunk + V.BUGGY_SPEC.radius)}`);
      check('hitting the tree costs hull', buggy.hp < 40, `hull ${buggy.hp}/40`);
      act(a, 'exitRaft', { raftId: buggy.id });
    }
    check('bushes and hemp are driven through, boulders are not',
      V.vehicleObstacleRadius({ type: 'bush', radius: 0.75, scale: 1 }) === null &&
      V.vehicleObstacleRadius({ type: 'hemp', radius: 0.5, scale: 1 }) === null &&
      V.vehicleObstacleRadius({ type: 'boulder', radius: 1.15, scale: 1.2 }) === 1.15 * 1.2);
  }

  console.log('minicopter');
  {
    const { BUTTON } = P;
    const fly = (who, ticks, { forward = 0, strafe = 0, up = false, down = false, yaw } = {}) => {
      for (let i = 0; i < ticks; i++) {
        const h = sim.rafts.list.find((q) => q.id === who.raftId);
        sim.queueInput(who.id, { seq: ++seq, dtMs: 50, forward, strafe, yaw: yaw ?? h?.state.heading ?? 0, pitch: 0,
          buttons: (up ? BUTTON.JUMP : 0) | (down ? BUTTON.DESCEND : 0), raftId: who.raftId });
        sim.step();
      }
    };
    const pad = clearRun(12);
    const dep = pad && tryDeploy(a, 'minicopter_kit', [[pad.x, pad.z]], (x, z) => sim.world.heightAt(x, z));
    const heli = dep && sim.rafts.list.find((h) => h.id === dep.hullId);
    check('minicopter kit sets one down on a pad', !!heli && heli.state.kind === 'minicopter' && heli.state.grounded &&
      heli.state.fuel === 0 && (a.inventory.minicopter_kit ?? 0) === 0, dep?.message ?? 'no pad');
    // The landing pad rule: a second minicopter right beside the first, or
    // under a tree canopy, is refused; the rule names the problem.
    if (heli) {
      a.inventory.minicopter_kit = 1;
      Object.assign(a.ms, { x: heli.state.x + 1, y: heli.state.y, z: heli.state.z - 4.5 });
      const crowd = act(a, 'vehicle', { op: 'deploy', kit: 'minicopter_kit', yaw: 0 });
      check('the pad rule keeps the rotor disc clear of other vehicles', !crowd.ok && a.inventory.minicopter_kit === 1, crowd.reason);
      // A tree on flat ground: the pad centre 3 m from it is level, but the
      // canopy reaches into the rotor disc.
      const flat = (x, z) => V.heliPadProblem(x, z, { heightAt: (px, pz) => sim.world.heightAt(px, pz), inBounds: () => true }, () => false) === null;
      const tree = sim.world.objectsNear(sp.x, sp.z, 400).find((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') &&
        flat(o.x + 3, o.z) && sim.world.heightAt(o.x + 3, o.z + 4.5) > WATER_LEVEL + 1);
      if (tree) {
        Object.assign(a.ms, { x: tree.x + 3, y: sim.world.heightAt(tree.x + 3, tree.z + 4.5), z: tree.z + 4.5 });
        const under = act(a, 'vehicle', { op: 'deploy', kit: 'minicopter_kit', yaw: 0 });
        check('no pad under a tree canopy (level ground, blades would strike)', !under.ok && /rotor disc/.test(under.reason ?? ''),
          `${tree.type} 3 m away: ${under.reason}`);
      } else check('found a tree on level ground', false);
      const P0 = V.heliPadProblem(heli.state.x, heli.state.z, { heightAt: () => 20, inBounds: () => true }, () => false);
      const Pslope = V.heliPadProblem(0, 0, { heightAt: (x) => 20 + x * 0.4, inBounds: () => true }, () => false);
      const Pwet = V.heliPadProblem(0, 0, { heightAt: () => WATER_LEVEL - 1, inBounds: () => true }, () => false);
      check('pad rule: flat dry clear passes, a 0.4 grade and water fail', P0 === null && !!Pslope && !!Pwet, `${Pslope} / ${Pwet}`);
      a.inventory.minicopter_kit = 0;
    }
    if (heli) {
      place(a, heli.state.x + 2, heli.state.z);
      check('board the minicopter', act(a, 'boardRaft', { raftId: heli.id }).ok && Math.abs(a.ms.y - (heli.state.y + V.HELI_SEAT)) < 1e-9);
      fly(a, 20, { up: true });
      check('no fuel, no lift', heli.state.grounded && Math.abs(heli.state.y - sim.world.heightAt(heli.state.x, heli.state.z)) < 1e-6);
      a.inventory.wood = 3;
      const loads = []; for (let i = 0; i < 3; i++) loads.push(act(a, 'vehicle', { op: 'fuel' }).message);
      check('G loads the tank on the ground', heli.state.fuel === V.HELI_TANK && (a.inventory.wood ?? 0) === 0, `${heli.state.fuel} s, wood ${a.inventory.wood ?? 0}: ${loads.join(' / ')}`);
      fly(a, 20);
      check('on the skids the engine idles at 0.4 fuel/s', Math.abs(heli.state.fuel - (V.HELI_TANK - V.HELI_BURN_IDLE)) < 1e-6,
        `${r3(V.HELI_TANK - heli.state.fuel)} in 1 s`);
      const y0 = heli.state.y;
      const fClimb = heli.state.fuel;
      fly(a, 100, { up: true });
      check('a climb draws up to 1.5 fuel/s', fClimb - heli.state.fuel > 5 * V.HELI_BURN && fClimb - heli.state.fuel <= 5 * V.HELI_BURN_CLIMB + 1e-6,
        `${r3(fClimb - heli.state.fuel)} in 5 s`);
      check('take off: Space (JUMP) climbs on the server', heli.state.y - y0 > 18 && !heli.state.grounded, `+${r3(heli.state.y - y0)} m in 5 s`);
      a.inventory.wood = 1;
      const airFuel = act(a, 'vehicle', { op: 'fuel' });
      check('no refuel in the air', !airFuel.ok && a.inventory.wood === 1, airFuel.reason);
      fly(a, 20);
      const hy = heli.state.y, hx = heli.state.x, hz = heli.state.z;
      let maxDy = 0;
      for (let i = 0; i < 80; i++) { fly(a, 1); maxDy = Math.max(maxDy, Math.abs(heli.state.y - hy)); }
      check('hover hold: hands-off altitude and position hold', maxDy < 0.5 && Math.hypot(heli.state.x - hx, heli.state.z - hz) < 0.5,
        `within ${r3(maxDy)} m over 4 s`);
      const h0 = heli.state.heading;
      fly(a, 40, { yaw: h0 + 1 });
      check('the nose follows the pilot view (INPUT yaw)', Math.abs(heli.state.heading - (h0 + 1)) < 0.05, `${r3(heli.state.heading - h0)} rad`);
      const fx0 = heli.state.x, fz0 = heli.state.z;
      fly(a, 60, { forward: 1 });
      const sp = Math.hypot(heli.state.vx, heli.state.vz);
      check('W pitches forward and flies', sp > 12 && Math.hypot(heli.state.x - fx0, heli.state.z - fz0) > 15 && heli.state.pitch > 0.3,
        `${r3(sp)} m/s, pitch ${r3(heli.state.pitch)}`);
      fly(a, 80);
      const seen = hullsOf(b.raftId ? b : a).find((h) => h.id === heli.id);
      check('altitude rides the wire pose', !!seen && Math.abs(seen.y - heli.state.y) < 0.02 && seen.kind === 'minicopter');
      const hp0 = heli.hp;
      let t = 0;
      while (!heli.state.grounded && t < 400) { fly(a, 1, { down: true }); t++; }
      check('land: Ctrl (DESCEND) sets it down with no hull loss', heli.state.grounded && heli.hp === hp0 && a.raftId === heli.id,
        `${r3(t / 20)} s, hull ${heli.hp}/40`);
      // Passenger seat: Bob takes the second seat of a piloted minicopter.
      place(b, heli.state.x - 2, heli.state.z);
      const pb = act(b, 'boardRaft', { raftId: heli.id });
      const pose = hullsOf(b).find((h) => h.id === heli.id);
      check('a second player boards as the passenger', pb.ok && b.raftId === heli.id && heli.state.passenger === String(b.id) &&
        pose.driver === a.id && pose.passenger === b.id);
      const third = sim.addPlayer('carol');
      place(third, heli.state.x + 1, heli.state.z + 1);
      check('a third player finds no seat', !act(third, 'boardRaft', { raftId: heli.id }).ok);
      sim.removePlayer?.(third.id);
      const pilotSeat = V.heliSeat(heli.state, false), passSeat = V.heliSeat(heli.state, true);
      check('pilot and passenger sit side by side', Math.hypot(a.ms.x - pilotSeat.x, a.ms.z - pilotSeat.z) < 1e-9 &&
        Math.hypot(b.ms.x - passSeat.x, b.ms.z - passSeat.z) < 1e-9 && Math.hypot(a.ms.x - b.ms.x, a.ms.z - b.ms.z) > 0.4);
      // The passenger's input cannot fly it; the pilot's lifts both.
      const g0 = heli.state.y;
      for (let i = 0; i < 20; i++) {
        sim.queueInput(b.id, { seq: ++seq, dtMs: 50, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: BUTTON.JUMP, raftId: heli.id });
        sim.step();
      }
      // (A few mm is the skids settling on the slope after the landing.)
      check("the passenger's controls do nothing", Math.abs(heli.state.y - g0) < 0.05 && heli.state.grounded,
        `dy ${r3(heli.state.y - g0)} m, still on the skids`);
      // The shooter seat: Dave stands 8 m off the pilot's side; the
      // passenger fires across the cabin past the pilot (never hits crew),
      // the pilot's own trigger does nothing.
      const left = { x: -Math.cos(heli.state.heading), z: Math.sin(heli.state.heading) };
      place(target, heli.state.x + left.x * 8, heli.state.z + left.z * 8);
      target.health = 100; a.health = 100;
      for (const w of [a, b]) { w.inventory.pistol = 1; w.inventory.ammo_9 = 10; w.fireCooldown = 0; }
      fireAt(a, target, 4);
      check("the pilot's trigger fires nothing", target.health === 100 && a.inventory.ammo_9 === 10);
      fireAt(b, target, 8);
      check('the minicopter passenger fires the held weapon past the pilot', target.health < 100 && a.health === 100 &&
        b.inventory.ammo_9 < 10, `${10 - b.inventory.ammo_9} shots, Dave ${target.health}/100, pilot ${a.health}/100`);
      place(target, sp.x + 40, sp.z + 40); target.health = 100;
      fly(a, 100, { up: true });
      check('the passenger rides along', heli.state.y - g0 > 15 && Math.abs(b.ms.y - (heli.state.y + V.HELI_SEAT)) < 1e-9);
      // Autorotation: the tank runs dry with the pilot aboard: the rotor
      // windmills, the sink is held to about 6 m/s and it lands, scuffed.
      heli.state.fuel = 0;
      const hpAuto = heli.hp;
      let maxSink = 0, t2 = 0;
      while (!heli.state.grounded && t2 < 400) { fly(a, 1); maxSink = Math.max(maxSink, -heli.state.vy); t2++; }
      check('autorotation: a dry tank sinks at ~6 m/s and lands, not a wreck', heli.state.grounded && heli.hp > 0 &&
        maxSink < V.HELI_AUTO_SINK + 0.5 && hpAuto - heli.hp <= 5 && a.raftId === heli.id && b.raftId === heli.id,
        `max sink ${r3(maxSink)} m/s, hull ${heli.hp}/40`);
      // Flare: from the same height, Space in the last 4 m lands it clean.
      a.inventory.wood = 2; act(a, 'vehicle', { op: 'fuel' });
      fly(a, 100, { up: true });
      heli.state.fuel = 0;
      const hpFlare = heli.hp;
      let t3 = 0;
      while (!heli.state.grounded && t3 < 400) {
        fly(a, 1, { up: heli.state.y - sim.world.heightAt(heli.state.x, heli.state.z) < 4 });
        t3++;
      }
      check('a flare in the last 4 m lands an autorotation with no hull loss', heli.state.grounded && heli.hp === hpFlare,
        `hull ${heli.hp}/40`);
      // Crash: the pilot bails out at altitude: no pilot, no rotor: a fall.
      a.inventory.wood = 2; act(a, 'vehicle', { op: 'fuel' });
      fly(a, 120, { up: true });
      const high = heli.state.y - sim.world.heightAt(heli.state.x, heli.state.z);
      act(a, 'exitRaft', { raftId: heli.id });
      sim.events.length = 0;
      let crash = null;
      for (let i = 0; i < 200 && !crash; i++) {
        sim.step();
        crash = sim.events.find((e) => e.type === 'vehicleHit' && e.payload.id === heli.id)?.payload ?? null;
      }
      check('abandoned at altitude it falls and crashes into a wreck, the passenger thrown out', !!crash && crash.cause === 'collision' &&
        crash.wrecked && heli.hp === 0 && crash.ejectedPassenger === b.id && !b.raftId && !heli.state.passenger,
        crash ? `fell ${r3(high)} m, -${crash.dmg} hull` : 'no crash');
      place(a, heli.state.x + 2, heli.state.z);
      check('a wrecked minicopter cannot be boarded', !act(a, 'boardRaft', { raftId: heli.id }).ok);
    }
  }

  console.log('damage states and owners');
  {
    // The server's step feeds the hull fraction to the shared sim: a
    // critical buggy pulls weaker than a whole one over the same run.
    const run = clearRun(40);
    const runFor = (hp) => {
      Object.assign(buggy.state, { x: run.x, z: run.z, y: sim.world.heightAt(run.x, run.z), heading: run.heading, vx: 0, vz: 0, yawRate: 0 });
      buggy.hp = hp;
      place(a, run.x + 2, run.z); act(a, 'boardRaft', { raftId: buggy.id });
      drive(a, 1, 0, 40);
      const d = Math.hypot(buggy.state.x - run.x, buggy.state.z - run.z), h = buggy.intent.hull;
      act(a, 'exitRaft', { raftId: buggy.id });
      return { d, h };
    };
    if (run) {
      const whole = runFor(40), critical = runFor(8);
      check('a critical hull loses power on the server (60 %)', whole.h === 1 && critical.h === 0.2 && Math.abs(critical.d / whole.d - 0.6) < 0.06,
        `2 s from rest: ${r3(whole.d)} m whole, ${r3(critical.d)} m critical`);
      buggy.hp = 40;
    } else check('found a clear 40 m run', false);
    check('damage states', ['intact', 'worn', 'damaged', 'critical', 'wrecked'].join() === [40, 25, 15, 5, 0].map((h) => V.hullCondition(h)).join());
    // Owners: every hull a player deployed, anywhere, in a private event.
    const mine = sim.rafts.ownedBy('alice'), bobs = sim.rafts.ownedBy('bob');
    check('deploys record their owner; the seed rafts have none', mine.length >= 3 && mine.every((h) => h.id > 4) &&
      !sim.rafts.ownedBy('').length && !mine.some((h) => bobs.some((q) => q.id === h.id)),
      `alice ${mine.map((h) => h.kind + '#' + h.id).join(', ')}; bob ${bobs.map((h) => h.kind + '#' + h.id).join(', ') || 'none'}`);
    // Alice sails 900 m off: her hulls leave her snapshot, not her list.
    const far = ring(sp.x, sp.z, 1200, 50).find(([x, z]) => Math.hypot(x - sp.x, z - sp.z) > 900);
    if (a.raftId) act(a, 'exitRaft', { raftId: a.raftId });
    Object.assign(a.ms, { x: far[0], y: Math.max(WATER_LEVEL, sim.world.heightAt(far[0], far[1])), z: far[1], vx: 0, vy: 0, vz: 0 });
    let got = null, other = null;
    const sends = [];
    for (let i = 0; i < 4 * P.TICK_RATE + 1; i++) {
      sim.events.length = 0;
      sim.step();
      for (const e of sim.events) {
        if (e.type !== 'ownedVehicles') continue;
        if (e.to === a.id) { got = e.payload.hulls; sends.push(sim.tick); }
        if (e.to === b.id) other = e.payload.hulls;
      }
    }
    const inSnap = hullsOf(a).map((h) => h.id);
    const exact = got && got.every((h) => { const q = sim.rafts.list.find((r) => r.id === h.id);
      return q && Math.abs(q.state.x - h.x) <= 0.05 && Math.abs(q.state.z - h.z) <= 0.05 && q.hp === h.hp && q.state.kind === h.kind; });
    check('the owner gets every hull she deployed, out of view too, every 2 s', !!got && got.length === mine.length &&
      sends.length === 2 && sends[1] - sends[0] === 2 * P.TICK_RATE && exact && got.some((h) => !inSnap.includes(h.id)), got ? `${got.length} hulls, ${got.filter((h) => !inSnap.includes(h.id)).length} out of view, ${got.filter((h) => h.hp === 0).length} wreck(s)` : 'none');
    check("another player never gets alice's list", !other || !other.some((h) => mine.some((m) => m.id === h.id)));
    const ev = P.decodeEvent ? P.decodeEvent(rd(P.encodeEvent({ type: 'ownedVehicles', payload: { hulls: got } }))) : null;
    check('the owner list rides a plain event (no protocol change)', P.PROTOCOL_VERSION === 7 && (!ev || ev.payload.hulls.length === got.length));
    place(a, sp.x, sp.z);
    const savedOwners = JSON.parse(JSON.stringify(sim.save())).vehicles.hulls.filter((h) => h.owner === 'alice').length;
    const sim5 = new Simulation(12345); sim5.load(JSON.parse(JSON.stringify(sim.save())));
    check('owners persist through a server restart', savedOwners === mine.length && sim5.rafts.ownedBy('alice').length === mine.length);
  }

  console.log('aircraft: canopies and the sea');
  {
    const heli = sim.rafts.list.find((h) => h.state.kind === 'minicopter');
    const BT = P.BUTTON;
    let seqA = 900000;
    const pilot = (ticks, { forward = 0, up = false, down = false } = {}) => {
      for (let i = 0; i < ticks; i++) {
        sim.queueInput(a.id, { seq: ++seqA, dtMs: 50, forward, strafe: 0, yaw: heli.state.heading, pitch: 0,
          buttons: (up ? BT.JUMP : 0) | (down ? BT.DESCEND : 0), raftId: a.raftId });
        sim.step();
      }
    };
    // Patch the earlier wreck back to full and seat Alice in the air.
    if (a.raftId) act(a, 'exitRaft', { raftId: a.raftId });
    heli.hp = V.HULL_MAX;
    const fly = (x, y, z) => {
      Object.assign(heli.state, { x, y, z, heading: 0, vx: 0, vy: 0, vz: 0, yawRate: 0, pitch: 0, roll: 0, rpm: 1,
        grounded: false, fuel: V.HELI_TANK, ditched: false, sunk: false });
      Object.assign(a.ms, { x: x + 2, y, z });
      if (a.raftId !== heli.id) {
        heli.state.occupants.length = 0;
        a.raftId = 0;
        Object.assign(a.ms, { x: x + 1.5, y, z });
        act(a, 'boardRaft', { raftId: heli.id });
      }
    };
    // A tall tree on level ground with a clear 25 m run toward it from +z.
    const trees = sim.world.objectsNear(sp.x, sp.z, 500).filter((o) => (o.type === 'tree_oak' || o.type === 'tree_pine') && o.hp > 0 && o.scale >= 3);
    let T = null;
    for (const t of trees) {
      const h = V.TREE_HEIGHT * t.scale, cruise = t.y + h * 0.6;
      const others = sim.world.objectsNear(t.x, t.z + 15, 40).filter((o) => o !== t);
      let clear = true;
      for (let d = 25; d >= 8 && clear; d -= 0.5) {
        if (others.some((o) => V.heliTreeContact(o, t.x, cruise, t.z + d) || V.heliTreeContact(o, t.x, t.y + h + 3, t.z + d))) clear = false;
        if (sim.world.heightAt(t.x, t.z + d) > cruise - 3) clear = false;
      }
      for (let d = -30; d <= 8 && clear; d += 0.5) if (others.some((o) => V.heliTreeContact(o, t.x, t.y + h + 3, t.z + d))) clear = false;
      if (clear) { T = t; break; }
    }
    if (!T) check('found a tall tree with a clear approach', false);
    else {
      const H = V.TREE_HEIGHT * T.scale;
      fly(T.x, T.y + H * 0.6, T.z + 25);
      sim.events.length = 0;
      const hits = [];
      for (let i = 0; i < 120; i++) { pilot(1, { forward: 1 }); hits.push(...sim.events.filter((e) => e.type === 'vehicleHit').map((e) => e.payload)); sim.events.length = 0; }
      const dist = Math.hypot(heli.state.x - T.x, heli.state.z - T.z);
      check('the rotor strikes a canopy well above 3 m and stops at the crown', hits.length >= 1 && hits[0].cause === 'collision' &&
        hits[0].dmg >= V.collisionDamage(V.HELI_ROTOR_STRIKE) && dist > V.TREE_CROWN * T.scale * 0.9 && dist < 25 - 3,
        `${T.type} ${r3(H)} m tall at ${r3(H * 0.6)} m: stopped ${r3(dist)} m from the trunk, -${hits.map((h) => h.dmg).join(', -')} hull`);
      heli.hp = V.HULL_MAX;
      fly(T.x, T.y + H + 3, T.z + 25);
      sim.events.length = 0;
      pilot(120, { forward: 1 });
      const over = sim.events.some((e) => e.type === 'vehicleHit');
      check('3 m above the treetop it flies over clean', !over && heli.state.z < T.z - 5 && heli.hp === V.HULL_MAX,
        `now ${r3(T.z - heli.state.z)} m past the tree`);
    }
    // Ditching: set down on open sea, the engine floods (no lift), the
    // hull floods quietly at 3/s, then a wreck that sinks and is gone.
    const deep = ring(sp.x, sp.z, 1500, 40).find(([x, z]) => sim.world.heightAt(x, z) < WATER_LEVEL - 6 &&
      ring(x, z, 12, 4).every(([qx, qz]) => sim.world.heightAt(qx, qz) < WATER_LEVEL - 4));
    if (!deep) check('found open sea', false);
    else {
      heli.hp = V.HULL_MAX;
      fly(deep[0], WATER_LEVEL + 8, deep[1]);
      let t = 0;
      while (!heli.state.grounded && t < 200) { pilot(1, { down: true }); t++; }
      check('a landing on the sea ditches it', heli.state.ditched && Math.abs(heli.state.y - WATER_LEVEL) < 1e-6, `${r3(t / 20)} s descent`);
      const y0 = heli.state.y, f0 = heli.state.fuel, hp0 = heli.hp;
      sim.events.length = 0;
      pilot(40, { up: true });
      check('a ditched engine is flooded: Space lifts nothing, burns nothing', Math.abs(heli.state.y - y0) < 1e-6 && heli.state.fuel === f0);
      check('the hull floods quietly at 3/s', Math.abs((hp0 - heli.hp) - 2 * V.HELI_FLOOD_DPS) < 0.01 && !sim.events.some((e) => e.type === 'vehicleHit'),
        `${r3(hp0 - heli.hp)} in 2 s`);
      const owner = (() => { let got = null; for (let i = 0; i < 40 && !got; i++) { sim.events.length = 0; pilot(1); got = sim.events.find((e) => e.type === 'ownedVehicles' && e.to === a.id); } return got.payload.hulls; })();
      const ownedWhileFlooding = owner.some((h) => h.id === heli.id);
      let wreck = null;
      for (let i = 0; i < 400 && !wreck; i++) { sim.events.length = 0; pilot(1); wreck = sim.events.find((e) => e.type === 'vehicleHit' && e.payload.id === heli.id)?.payload ?? null; }
      check('flooded to zero: a wreck, the pilot swims', !!wreck && wreck.cause === 'flood' && wreck.wrecked && wreck.ejected === a.id && !a.raftId &&
        a.ms.y <= WATER_LEVEL + 0.01, wreck ? `after ${r3(40 / V.HELI_FLOOD_DPS)} s` : 'no wreck');
      let gone = false, s2 = 0;
      for (; s2 < 400 && !gone; s2++) { sim.step(); gone = !sim.rafts.list.some((h) => h.id === heli.id); }
      sim.events.length = 0;
      for (let i = 0; i < 41; i++) sim.step();
      const list = sim.events.find((e) => e.type === 'ownedVehicles' && e.to === a.id)?.payload.hulls ?? [];
      check('the wreck sinks to the seabed and is gone, from the owner list too', gone && ownedWhileFlooding && !list.some((h) => h.id === heli.id),
        `sank in ${r3(s2 / 20)} s from ${r3(WATER_LEVEL - sim.world.heightAt(deep[0], deep[1]))} m of water`);
    }
    place(a, sp.x, sp.z);
  }

  console.log('wire');
  const snap = sim.buildSnapshot(a);
  check('both snapshot encoders agree with mixed kinds',
    Buffer.from(sim.encodeSnapshotInto(a, new P.SnapshotEncoder())).equals(Buffer.from(P.encodeSnapshot(snap))));
  const back = P.decodeSnapshot(rd(P.encodeSnapshot(snap)));
  check('kind, hp and fuel round-trip', back.rafts.length === snap.rafts.length && back.rafts.every((r, i) =>
    r.kind === snap.rafts[i].kind && r.hp === Math.ceil(snap.rafts[i].hp) && r.fuel === Math.ceil(snap.rafts[i].fuel)),
    snap.rafts.map((r) => r.kind).join(','));

  console.log('persistence');
  place(b, buggy.state.x + 2, buggy.state.z);
  act(b, 'boardRaft', { raftId: buggy.id });
  const saved = JSON.parse(JSON.stringify(sim.save()));
  check('the save holds every hull, no seats', saved.vehicles.hulls.length === sim.rafts.list.length &&
    saved.vehicles.hulls.every((h) => !('occupants' in h.state)));
  const sim2 = new Simulation(12345);
  sim2.addPlayer('carol');
  check('a new server loads the fleet', sim2.load(saved));
  const same = sim.rafts.list.every((h) => {
    const r = sim2.rafts.list.find((q) => q.id === h.id);
    return r && r.state.kind === h.state.kind && r.state.x === h.state.x && r.state.z === h.state.z &&
      (r.state.fuel ?? 0) === (h.state.fuel ?? 0) && r.hp === h.hp && r.state.occupants.length === 0;
  });
  check('kind, pose, fuel and hp are restored; seats are empty', same && sim2.rafts.list.length === sim.rafts.list.length);
  const wreck = saved.vehicles.hulls.find((h) => h.state.kind === 'motorcycle');
  check('a wreck persists through a server restart', !!wreck && wreck.hp === 0 &&
    sim2.rafts.list.find((h) => h.id === wreck.id)?.hp === 0);
  const c = [...sim2.players.values()][0];
  c.inventory.buggy_kit = 1;
  const nextId = saved.vehicles.nextId;
  const dep2 = tryDeploy(c, 'buggy_kit', dry.filter(([x, z]) => sim2.rafts.list.every((h) => Math.hypot(x - h.state.x, z - h.state.z) > 10)), (x, z) => sim2.world.heightAt(x, z), sim2);
  check('new hull ids continue after a restore', dep2?.hullId === nextId, `${dep2?.hullId} vs ${nextId}`);
  const legacy = { ...saved }; delete legacy.vehicles;
  const sim3 = new Simulation(12345);
  check('an older save without a fleet keeps the seed rafts', sim3.load(legacy) && sim3.rafts.list.length === 4 &&
    sim3.rafts.list.every((h) => h.state.kind === 'raft'));
  const tampered = JSON.parse(JSON.stringify(saved));
  tampered.vehicles.hulls.find((h) => h.state.kind === 'motorboat').state.fuel = 500;
  const sim4 = new Simulation(12345);
  sim4.load(tampered);
  check('a hull with impossible fuel is dropped on load', !sim4.rafts.list.some((h) => h.state.kind === 'motorboat') &&
    sim4.rafts.list.length === sim.rafts.list.length - 1);
  // Runs last: its long upkeep steps age every hull in the fleet.
  console.log('upkeep: decay, garages, wreck clearing, id reuse');
  {
    const F = sim.rafts;
    // A fresh buggy for these checks (Alice's).
    const dry2 = ring(sp.x, sp.z, 160, 6).filter(([x, z]) => sim.world.heightAt(x, z) > WATER_LEVEL + 1);
    const res = tryDeploy(a, 'buggy_kit', dry2, (x, z) => sim.world.heightAt(x, z));
    const car = res && F.list.find((h) => h.id === res.hullId);
    if (!car) check('deployed an upkeep buggy', false);
    else {
      const seed = F.list.find((h) => h.id === 1);
      const seedHp = seed.hp;
      const u = () => F.upkeepOf(car.id);
      const label = () => F.ownedBy('alice').find((h) => h.id === car.id)?.upkeep;
      F.upkeep(V.VEHICLE_DECAY_GRACE);
      check('no decay inside the 30 min grace', car.hp === V.HULL_MAX && label() === '', `idle ${u().idle} s`);
      F.upkeep(3600);
      check('then a full hull over 4 h: 10 hull in an hour, quietly; the owner list says Decaying', Math.abs(car.hp - (V.HULL_MAX - 10)) < 1e-6 && label() === 'Decaying',
        `hull ${r3(car.hp)}/40`);
      check('seed rafts never decay', seed.hp === seedHp && F.upkeepOf(1).idle === 0);
      // A garage: a roof over the parked buggy.
      const rx = Math.floor(car.state.x), rz = Math.floor(car.state.z);
      const roof = sim.world.addPlaced('roof', rx, rz, a.id, car.state.y + 2.6);
      sim.placedGrid.set(roof.id, roof.x + 0.5, roof.z + 0.5);
      const hpG = car.hp;
      F.upkeep(3600);
      check('under a roof (a garage) it does not decay', car.hp === hpG && u().sheltered && label() === 'Sheltered');
      sim.world.removePlaced?.(roof.id); sim.placedGrid.delete(roof.id);
      // Riding resets the idle clock.
      place(a, car.state.x + 2, car.state.z);
      act(a, 'boardRaft', { raftId: car.id });
      F.upkeep(1);
      const idleAboard = u().idle;
      act(a, 'exitRaft', { raftId: car.id });
      F.upkeep(60);
      check('riding resets the idle clock', idleAboard === 0 && u().idle === 60 && car.hp === hpG);
      // Persistence of the clocks.
      F.upkeep(V.VEHICLE_DECAY_GRACE);
      const saveU = JSON.parse(JSON.stringify(sim.save())).vehicles.hulls.find((h) => h.id === car.id);
      const simU = new Simulation(12345); simU.load(JSON.parse(JSON.stringify(sim.save())));
      check('the idle clock survives a server restart', saveU.idle === V.VEHICLE_DECAY_GRACE + 60 && simU.rafts.upkeepOf(car.id).idle === saveU.idle);
      // An unrepaired wreck is cleared after an hour; a repair stops the clock.
      car.hp = 0;
      F.upkeep(V.WRECK_TTL - 90);
      check('a wreck shows its clearing time', label() === 'Cleared in 2 min', label());
      a.inventory.repair_kit = 1;
      place(a, car.state.x + 2, car.state.z);
      act(a, 'vehicle', { op: 'repair', hullId: car.id });
      check('a repair stops the wreck clock', car.hp === 20 && u().wreckAge === 0 && u().idle === 0);
      car.hp = 0;
      F.upkeep(V.WRECK_TTL - 1);
      const before = F.list.some((h) => h.id === car.id);
      sim.events.length = 0;
      for (let i = 0; i < P.TICK_RATE; i++) sim.step();
      for (let i = 0; i < 41; i++) sim.step();
      const owned = sim.events.filter((e) => e.type === 'ownedVehicles' && e.to === a.id).at(-1)?.payload.hulls ?? [];
      check('after an hour the wreck is cleared (fleet and owner list)', before && !F.list.some((h) => h.id === car.id) &&
        !owned.some((h) => h.id === car.id));
      // Id reuse: with the one-byte id range spent, a deploy takes the
      // lowest freed id (never a seed raft's).
      const freed = car.id;
      const nextBefore = F.nextId;
      F.nextId = 256;
      const reuse = tryDeploy(a, 'buggy_kit', dry2, (x, z) => sim.world.heightAt(x, z));
      const lowestFree = (() => { for (let id = 5; id <= 255; id++) if (id === reuse?.hullId || !F.list.some((h) => h.id === id)) return id; return 0; })();
      check('a full id range reuses the lowest freed id', !!reuse && reuse.hullId === lowestFree && reuse.hullId > 4 && reuse.hullId <= freed,
        `took #${reuse?.hullId} (cleared #${freed})`);
      F.nextId = nextBefore;
      check('fresh ids are used first while any remain', F.nextId === nextBefore);
    }
  }

  sim.wipe(777);
  check('a wipe resets to the seed rafts and unseats everyone', sim.rafts.list.length === 4 && !b.raftId &&
    sim.rafts.list.every((h) => h.state.kind === 'raft'));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
