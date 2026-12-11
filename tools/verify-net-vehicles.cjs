#!/usr/bin/env node
// Server-owned vehicles (headless, no browser): kit deploy, one driver per
// seat, authoritative driving for buggy / motorcycle / motorboat, boat
// refuel, the wire pose, server persistence and wipe.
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
    act(a, 'exitRaft', { raftId: boat.id });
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
  sim.wipe(777);
  check('a wipe resets to the seed rafts and unseats everyone', sim.rafts.list.length === 4 && !b.raftId &&
    sim.rafts.list.every((h) => h.state.kind === 'raft'));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
