#!/usr/bin/env node
// GRIT multiplayer verification (headless, no browser).
//
//   node tools/verify-net.cjs
//
// Covers: protocol roundtrips, movement isomorphism between the server
// step and client prediction, reconciliation replay, interest radius,
// entity interpolation, the simulation's combat/clans/building/wipe, and
// the anti-cheat sanity bounds (time credit, position guard, harvest rate).

const path = require('node:path');
require('../server/resolve-ts.cjs');
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}
function near(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps;
}

(async () => {
  const P = await import(path.join(ROOT, 'src/net/protocol.ts'));
  const rd = (bytes) => { const r = new P.ByteReader(bytes); r.u8(); return r; };
  const M = await import(path.join(ROOT, 'src/game/movement.ts'));
  const { SimWorld, PLACED_HP } = await import(path.join(ROOT, 'src/net/sim/SimWorld.ts'));
  const { Simulation } = await import(path.join(ROOT, 'src/net/sim/Simulation.ts'));
  const { Predictor } = await import(path.join(ROOT, 'src/net/prediction.ts'));
  const { Interpolator } = await import(path.join(ROOT, 'src/net/interpolation.ts'));
  const { SpatialGrid } = await import(path.join(ROOT, 'src/net/Interest.ts'));
  const { GameServer } = await import(path.join(ROOT, 'src/net/server/GameServer.ts'));

  console.log('protocol');
  {
    const cmd = { seq: 42, dtMs: 50, forward: 0.7, strafe: -0.4, yaw: 1.234, pitch: -0.2, buttons: P.BUTTON.JUMP | P.BUTTON.SPRINT };
    const back = P.decodeInput(rd(P.encodeInput(cmd)));
    check('input seq/dt', back.seq === 42 && back.dtMs === 50);
    check('input axes quantized', near(back.forward, 0.7, 0.01) && near(back.strafe, -0.4, 0.01), `${back.forward},${back.strafe}`);
    check('input yaw/pitch quantized', near(back.yaw, 1.234, 1e-3) && near(back.pitch, -0.2, 1e-3));
    check('input buttons', back.buttons === (P.BUTTON.JUMP | P.BUTTON.SPRINT));
    const withTick = P.decodeInput(rd(P.encodeInput({ ...cmd, renderTick: 987654 })));
    check('input renderTick', withTick.renderTick === 987654);

    const action = { actionId: 7, type: 'place', payload: { type: 'wall', x: 12, z: -3 } };
    const ab = P.decodeAction(rd(P.encodeAction(action)));
    check('action roundtrip', ab.actionId === 7 && ab.type === 'place' && ab.payload.type === 'wall' && ab.payload.z === -3);

    const snap = {
      tick: 1234, ackedSeq: 55, ackedAction: 7,
      rafts: [],
      self: { x: 10.5, y: 20.25, z: -30.125, vy: -1.5, yaw: 2.5, flags: 3, health: 77, stamina: 42 },
      entities: [
        { id: 5, kind: P.ENTITY_KIND.PLAYER, flags: 1, x: 11, y: 21, z: -31, yaw: 0.5, hp: 90, aux: 0 },
        { id: 1000, kind: P.ENTITY_KIND.PLACED, flags: 0, x: 12.5, y: 19, z: -32.5, yaw: 0, hp: 15, aux: 1 },
      ],
    };
    const sb = P.decodeSnapshot(rd(P.encodeSnapshot(snap)));
    check('snapshot self', sb.tick === 1234 && sb.ackedSeq === 55 && near(sb.self.x, 10.5, 0.02) && near(sb.self.z, -30.125, 0.02));
    check('snapshot entities', sb.entities.length === 2 && sb.entities[0].id === 5 && sb.entities[1].kind === P.ENTITY_KIND.PLACED);

    const ev = P.decodeEvent(rd(P.encodeEvent({ eventId: 9, type: 'hit', payload: { dmg: 14 } })));
    check('event roundtrip', ev.eventId === 9 && ev.type === 'hit' && ev.payload.dmg === 14);

    const w = P.decodeWelcome(rd(P.encodeWelcome({
      playerId: 3, seed: 12345, generationVersion: 2, tickRate: 20, serverTick: 99,
      spawn: { x: 8.5, y: 30.25, z: 8.5 }, maxPlayers: 128,
    })));
    check('welcome roundtrip', w.playerId === 3 && w.seed === 12345 && near(w.spawn.y, 30.25, 0.02) && w.maxPlayers === 128);
  }

  console.log('movement isomorphism');
  {
    const world = new SimWorld(12345);
    const spawn = world.spawn();
    const serverState = M.createMoveState(spawn.x, spawn.y, spawn.z);
    const predictor = new Predictor(spawn, world, 100);
    const cmds = [];
    for (let i = 1; i <= 120; i++) {
      cmds.push({
        seq: i, dtMs: 50,
        forward: 1,
        strafe: Math.sin(i * 0.3),
        yaw: i * 0.05,
        pitch: 0,
        buttons: (i % 37 === 0 ? P.BUTTON.JUMP : 0) | (i % 3 === 0 ? P.BUTTON.SPRINT : 0),
      });
    }
    let serverAt60 = null;
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i];
      M.stepMovement(serverState, {
        yaw: cmd.yaw, forward: cmd.forward, strafe: cmd.strafe,
        jump: (cmd.buttons & P.BUTTON.JUMP) !== 0,
        sprint: (cmd.buttons & P.BUTTON.SPRINT) !== 0,
      }, world, cmd.dtMs / 1000, 100);
      if (i < 60) predictor.predict(cmd);
      if (i === 59) serverAt60 = { ...serverState };
    }
    const predictedAt60 = predictor.state;
    check('60 steps match server', near(predictedAt60.x, serverAt60.x, 1e-9) && near(predictedAt60.y, serverAt60.y, 1e-9) && near(predictedAt60.z, serverAt60.z, 1e-9),
      `${JSON.stringify(predictedAt60)} vs ${JSON.stringify(serverAt60)}`);
    const replayed = predictor.reconcile(serverAt60, 60);
    check('reconcile after ack has no pending', predictor.pending.length === 0 && near(replayed.x, serverAt60.x, 1e-9));
    // Replay: ack at 30 while 60 inputs were predicted.
    const predictor2 = new Predictor(spawn, world, 100);
    let serverAt30 = null;
    const s2 = M.createMoveState(spawn.x, spawn.y, spawn.z);
    for (let i = 0; i < 60; i++) {
      const cmd = cmds[i];
      M.stepMovement(s2, {
        yaw: cmd.yaw, forward: cmd.forward, strafe: cmd.strafe,
        jump: (cmd.buttons & P.BUTTON.JUMP) !== 0,
        sprint: (cmd.buttons & P.BUTTON.SPRINT) !== 0,
      }, world, cmd.dtMs / 1000, 100);
      predictor2.predict(cmd);
      if (i === 29) serverAt30 = { ...s2 };
    }
    predictor2.reconcile(serverAt30, 30);
    check('reconcile replays unacked inputs', near(predictor2.state.x, s2.x, 1e-9) && near(predictor2.state.z, s2.z, 1e-9),
      `${predictor2.state.x},${predictor2.state.z} vs ${s2.x},${s2.z}`);
    // Correction magnitude reported for smoothing.
    const far = { ...serverAt30, x: serverAt30.x + 5 };
    predictor2.reconcile(far, 60);
    check('correction applied and reported', near(predictor2.state.x, far.x, 1e-9) && predictor2.lastCorrection > 0, String(predictor2.lastCorrection));
  }

  console.log('interest management');
  {
    const grid = new SpatialGrid();
    grid.set(1, 0, 0);
    grid.set(2, 100, 0);
    grid.set(3, 500, 0);
    const out = new Set();
    grid.queryInto(0, 0, out, 4); // 4 chunks = 256 m
    check('near entity visible', out.has(1) && out.has(2));
    check('far entity culled', !out.has(3));
    grid.set(2, 900, 0);
    grid.queryInto(0, 0, out, 4);
    check('moved entity leaves interest', !out.has(2));
  }

  console.log('interpolation');
  {
    const interp = new Interpolator();
    interp.push({ tick: 0, x: 0, y: 0, z: 0, yaw: 0 });
    interp.push({ tick: 20, x: 10, y: 2, z: -4, yaw: Math.PI / 2 });
    const mid = interp.sample(10);
    check('linear blend', mid && near(mid.x, 5) && near(mid.y, 1) && near(mid.z, -2));
    const future = interp.sample(30);
    check('bounded extrapolation', future && future.x > 10 && future.x <= 20);
    interp.push({ tick: 10, x: 999, y: 0, z: 0, yaw: 0 });
    check('out-of-order snapshot ignored', interp.latest().tick === 20);
  }

  console.log('world definition boundary');
  {
    const def = { extent: 600, spawn: { x: 100, z: -50 } };
    const w = new SimWorld(12345, def);
    const sp = w.spawn();
    check('spawn comes from WorldDef', near(sp.x, 100) && near(sp.z, -50) && Number.isFinite(sp.y));
    check('bounds come from extent', w.bounds && w.bounds.minX === -600 && w.bounds.maxX === 600);
    check('outside extent is rejected', !w.contains(700, 0) && w.contains(0, 0));
    const st = M.createMoveState(595, w.heightAt(595, 0), 0);
    for (let i = 0; i < 120; i++) {
      M.stepMovement(st, { yaw: -Math.PI / 2, forward: 1, strafe: 0, jump: false, sprint: false }, w, 1 / 20, 100);
    }
    check('movement clamps at the world edge', st.x <= 600 + 1e-6, String(st.x));

    const sim = new Simulation(12345, { spawnSpread: 0, worldDef: def });
    const p = sim.addPlayer('islander');
    check('player spawns at WorldDef.spawn', Math.hypot(p.ms.x - 100, p.ms.z + 50) < 1e-6);
    p.inventory.wall = 1;
    sim.applyAction(p.id, { actionId: 1, type: 'place', payload: { type: 'wall', x: 1000, z: 0 } });
    check('building outside the world is rejected', sim.world.placedCount() === 0);
    const sim2 = new Simulation(12345, { worldDef: def, worldDefFor: () => ({ extent: 700, spawn: { x: 1, z: 2 } }) });
    sim2.wipe(999);
    check('wipe regenerates the WorldDef', sim2.world.seed === 999 && sim2.world.worldDef.extent === 700);
  }

  console.log('simulation');
  {
    const sim = new Simulation(12345, { spawnSpread: 0 });
    for (let i = 0; i < 128; i++) sim.addPlayer(`p${i}`);
    check('128 players', sim.players.size === 128);
    for (const p of sim.players.values()) {
      for (let k = 0; k < 20; k++) {
        sim.queueInput(p.id, {
          seq: k + 1, dtMs: 50, forward: 1, strafe: 0.2, yaw: k * 0.1, pitch: 0,
          buttons: k % 2 ? P.BUTTON.SPRINT : 0,
        });
      }
    }
    // Steady state: chunks around players are pregenerated (as on a live server).
    sim.world.pregenerate([...sim.players.values()].map((q) => q.ms), 2, Infinity);
    const clockBefore = sim.timeOfDay;
    const t0 = process.hrtime.bigint();
    for (let t = 0; t < 20; t++) sim.step();
    const msPerTick = Number(process.hrtime.bigint() - t0) / 1e6 / 20;
    check('20 ticks with 128 players under 15 ms/tick', msPerTick < 15, `${msPerTick.toFixed(2)} ms/tick`);
    // One shared clock: 20 ticks is one second of a 600 s day, broadcast once.
    const clockDelta = ((sim.timeOfDay - clockBefore) % 1 + 1) % 1;
    check('server clock advances with ticks', Math.abs(clockDelta - 1 / 600) < 1e-6, String(clockDelta));
    const timeEvents = sim.events.filter((e) => e.type === 'time');
    sim.events = sim.events.filter((e) => e.type !== 'time'); // leave the queue as found
    check('clock is broadcast once a second', timeEvents.length === 1
      && Math.abs(timeEvents[0].payload.timeOfDay - sim.timeOfDay) < 1e-4, String(timeEvents.length));
    const p1 = sim.players.get(1);
    check('positions finite', Number.isFinite(p1.ms.x) && Number.isFinite(p1.ms.y) && Number.isFinite(p1.ms.z));
    const snap = sim.buildSnapshot(p1);
    const seenPlayers = snap.entities.filter((e) => e.kind === P.ENTITY_KIND.PLAYER);
    check('snapshot sees all other players', seenPlayers.length === 127, String(seenPlayers.length));
    const seenBeasts = snap.entities.filter((e) => e.kind === P.ENTITY_KIND.CREATURE);
    check('snapshot carries server fauna', seenBeasts.length > 0
      && seenBeasts.every((e) => e.id >= 20000 && e.id < 40000 && e.aux < 64), String(seenBeasts.length));
    const fast = sim.encodeSnapshotInto(p1, new P.SnapshotEncoder());
    const slow = P.encodeSnapshot(snap);
    check('fast snapshot encoder is byte-identical', fast.length === slow.length && fast.every((b, i) => b === slow[i]), `${fast.length} vs ${slow.length} first diff at ${fast.findIndex((b, i) => b !== slow[i])}`);

    // Combat: shoot player 2 (same spot), then friendly fire inside a clan.
    const p2 = sim.players.get(2);
    p2.ms.x = p1.ms.x + 2;
    p2.ms.z = p1.ms.z;
    p1.yaw = -Math.PI / 2; // +x
    p1.pitch = -0.3; // aim down at the body sphere
    p1.fireCooldown = 0;
    const hp0 = p2.health;
    sim.applyAction(1, { actionId: 1, type: 'shoot', payload: {} });
    check('shoot damages another player', p2.health < hp0, `${hp0} -> ${p2.health}`);
    p1.clan = 'A';
    p2.clan = 'A';
    const hp1 = p2.health;
    p1.fireCooldown = 0;
    sim.applyAction(1, { actionId: 2, type: 'shoot', payload: {} });
    check('friendly fire is off within a clan', p2.health === hp1, `${hp1} -> ${p2.health}`);

    // Building + raiding.
    p1.inventory.wall = 2;
    const bx = Math.floor(p1.ms.x) + 1;
    const bz = Math.floor(p1.ms.z);
    sim.applyAction(1, { actionId: 3, type: 'place', payload: { type: 'wall', x: bx, z: bz } });
    const placed = [...sim.world.allPlaced()];
    check('structure placed', placed.length === 1 && placed[0].type === 'wall');
    const destroyed = sim.world.damagePlaced(placed[0].id, 999);
    check('structure destroyed by raiding damage', destroyed && sim.world.placedCount() === 0);

    // Clans.
    p1.clan = null;
    p2.clan = null;
    sim.applyAction(1, { actionId: 4, type: 'clan', payload: { op: 'create', name: 'Raiders' } });
    sim.applyAction(1, { actionId: 5, type: 'clan', payload: { op: 'invite', target: 3 } });
    sim.applyAction(3, { actionId: 6, type: 'clan', payload: { op: 'accept' } });
    const p3 = sim.players.get(3);
    check('clan create/invite/accept', p1.clan === 'Raiders' && p3.clan === 'Raiders' && sim.clans.get('Raiders').size === 2);

    // Material durability: stone costs stone, has more HP and resists melee.
    p1.inventory.stone = 200;
    const sx = bx + 2;
    sim.applyAction(1, { actionId: 31, type: 'place', payload: { type: 'wall', x: sx, z: bz, material: 'stone' } });
    const stoneWall = [...sim.world.allPlaced()].find((q) => q.x === sx);
    check('stone wall placed and paid in stone',
      !!stoneWall && stoneWall.extra?.material === 'stone' && p1.inventory.stone === 100 && stoneWall.hp === PLACED_HP.wall * 3,
      stoneWall ? `hp ${stoneWall.hp}, stone ${p1.inventory.stone}` : 'missing');
    const meleeHp = stoneWall.hp;
    sim.world.damagePlaced(stoneWall.id, 10, 'melee');
    const meleeLost = meleeHp - sim.world.placedById(stoneWall.id).hp;
    const bulletHp = sim.world.placedById(stoneWall.id).hp;
    sim.world.damagePlaced(stoneWall.id, 10, 'bullet');
    const bulletLost = bulletHp - sim.world.placedById(stoneWall.id).hp;
    check('stone resists melee more than bullets', meleeLost > 0 && bulletLost > meleeLost,
      `melee ${meleeLost}, bullet ${bulletLost}`);


    // Server-owned decay: same rate and material resistance as solo Upkeep.
    {
      const { decayPerSecond } = await import(path.join(ROOT, 'src/game/upkeep.ts'));
      const d = new Simulation(12345);
      const w1 = d.world.addPlaced('wall', 0, 0, 0);
      const w2 = d.world.addPlaced('wall', 3, 0, 0, undefined, 'stone');
      const hp1 = w1.hp, hp2 = w2.hp;
      for (let i = 0; i < 5; i++) d.step();
      const loss = decayPerSecond(2) * 0.25;
      check('decay scales with base size', near(hp1 - w1.hp, loss, 1e-9), `${hp1 - w1.hp} vs ${loss}`);
      check('stone resists decay', near(hp2 - w2.hp, loss * 0.8, 1e-9), `${hp2 - w2.hp}`);
      w1.hp = 0.0001;
      for (let i = 0; i < 5; i++) d.step();
      check('decayed structure removed and announced', d.world.placedById(w1.id) === undefined
        && d.events.some((e) => e.type === 'structureHit' && e.payload.id === w1.id && e.payload.decay === true));
    }

    // Wipe.
    sim.wipe(777);
    check('wipe reseeds and clears', sim.world.seed === 777 && sim.world.placedCount() === 0 && sim.clans.size === 0 && p1.dead === false);

    // Anti-cheat sanity checks: time credit, position guard, harvest rate.
    {
      const TICK_MS = P.TICK_MS;
      const cheat = new Simulation(12345, { spawnSpread: 0 });
      const q = cheat.addPlayer('cheater');
      const start = { x: q.ms.x, z: q.ms.z };
      // One input per tick carrying the maximum dt: uncapped that is 100 ms
      // of world every 50 ms tick, i.e. double speed.
      for (let i = 0; i < 40; i++) {
        cheat.queueInput(q.id, { seq: i + 1, dtMs: 100, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: P.BUTTON.SPRINT });
        cheat.step();
      }
      const cheated = Math.hypot(q.ms.x - start.x, q.ms.z - start.z);
      const honest = new Simulation(12345, { spawnSpread: 0 });
      const h = honest.addPlayer('honest');
      for (let i = 0; i < 40; i++) {
        honest.queueInput(h.id, { seq: i + 1, dtMs: TICK_MS, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: P.BUTTON.SPRINT });
        honest.step();
      }
      const walked = Math.hypot(h.ms.x - start.x, h.ms.z - start.z);
      check('dt inflation is capped to real time', walked > 1 && cheated < walked * 1.2,
        `${cheated.toFixed(2)} m cheated vs ${walked.toFixed(2)} m honest (uncapped would be ~2x)`);
      // A queued frame is never dropped or truncated: a 10-frame burst drains
      // at the real-time rate (100 ms of world per two ticks), in order, and
      // ends exactly where the same frames paced one per two ticks end.
      const burstRun = (pace) => {
        const s = new Simulation(12345, { spawnSpread: 0 });
        const r = s.addPlayer('burster');
        const r0 = { x: r.ms.x, z: r.ms.z };
        for (let i = 0; i < 10; i++) {
          s.queueInput(r.id, { seq: i + 1, dtMs: 100, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: 0 });
          if (pace) { s.step(); s.step(); }
        }
        for (let i = 0; i < 50; i++) s.step();
        return { r, walked: Math.hypot(r.ms.x - r0.x, r.ms.z - r0.z) };
      };
      const burst = burstRun(false);
      const paced = burstRun(true);
      check('a burst of 100 ms inputs drains at the real-time rate, not dropped',
        burst.r.ackedSeq === 10 && burst.r.inputQueue.length === 0
          && near(burst.walked, paced.walked, 1e-9) && burst.walked > 2,
        `acked ${burst.r.ackedSeq}, queued ${burst.r.inputQueue.length}, ${burst.walked.toFixed(2)} m vs paced ${paced.walked.toFixed(2)} m`);

      // Frame flood: a 1 ms frame costs a full movement step, so at most four
      // apply per tick; the rest drain later instead of amplifying CPU work.
      const flood = new Simulation(12345, { spawnSpread: 0 });
      const f = flood.addPlayer('flooder');
      for (let i = 0; i < 32; i++) flood.queueInput(f.id, { seq: i + 1, dtMs: 1, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: 0 });
      flood.step();
      check('at most 4 input frames apply per tick', f.ackedSeq === 4 && f.inputQueue.length === 28,
        `acked ${f.ackedSeq}, queued ${f.inputQueue.length}`);
      flood.step(); flood.step();
      check('the queued frames drain at the same bound', f.ackedSeq === 12 && f.inputQueue.length === 20,
        `acked ${f.ackedSeq}, queued ${f.inputQueue.length}`);

      // Position guard: a step that would outrun the speed cap is pulled back.
      const { guardMovement } = await import(path.join(ROOT, 'src/net/sim/anticheat.ts'));
      const from = { x: q.ms.x, z: q.ms.z };
      q.ms.x = from.x + 50; // what a teleport hack would try to claim
      const g = guardMovement(q, from.x, from.z, 0.05);
      check('position guard clamps a teleport step', g.clamped && q.anomalies === 1
        && Math.hypot(q.ms.x - from.x, q.ms.z - from.z) <= g.allowed + 1e-9,
        `${g.moved.toFixed(1)} m moved, allowed ${g.allowed.toFixed(2)} m`);
      const a0 = q.anomalies;
      q.ms.x = from.x + 0.2;
      check('a normal step is not flagged', !guardMovement(q, from.x, from.z, 0.05).clamped && q.anomalies === a0);

      // Build placement bounds: a burst, then the token bucket; the
      // per-player cap refuses even with materials; the dead cannot build.
      const bs = new Simulation(12345, { spawnSpread: 0 });
      const builder = bs.addPlayer('builder');
      builder.inventory = { wood: 5000 }; builder.inventoryRevision++;
      const bx = Math.floor(builder.ms.x), bz = Math.floor(builder.ms.z);
      const placeAt = (who, id, cx, cz) => {
        bs.applyAction(who.id, { actionId: id, type: 'place', payload: { type: 'wall', x: cx, z: cz } });
        return bs.events.filter((e) => e.type === 'action' && e.payload.actionId === id).at(-1)?.payload;
      };
      const cells = [];
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) cells.push([bx + dx, bz + dz]);
      let placedOk = 0;
      for (let i = 0; i < 9; i++) if (placeAt(builder, 500 + i, cells[i][0], cells[i][1]).ok) placedOk++;
      check('a placement burst is rate limited', placedOk === 8, `${placedOk} placed`);
      bs.step(); // one token refills per tick
      check('placement refills with server time', placeAt(builder, 600, bx + 2, bz - 1).ok);
      const second = bs.addPlayer('capped');
      second.inventory = { wood: 1000 }; second.inventoryRevision++;
      for (let i = 0; i < 512; i++) bs.world.addPlaced('wall', 300 + i, 300, second.id);
      const overCap = placeAt(second, 700, Math.floor(second.ms.x) + 1, Math.floor(second.ms.z));
      check('the per-player placement cap refuses', overCap.ok === false && overCap.reason === 'Too many structures');
      const firstWall = [...bs.world.allPlaced()].find((s) => s.ownerId === second.id);
      bs.world.damagePlaced(firstWall.id, 999);
      check('destroying a structure frees a slot', bs.world.placedByOwner(second.id) === 511);
      second.dead = true;
      const deadBuild = placeAt(second, 701, Math.floor(second.ms.x) + 1, Math.floor(second.ms.z));
      check('the dead cannot build', deadBuild.ok === false && deadBuild.reason === 'Cannot build while dead');

      // Harvest rate: one swing per swing time, not one per intent. Pick two
      // generated trees from nearby chunks directly.
      const miner = cheat.addPlayer('miner');
      const cx = Math.floor(miner.ms.x / 64), cz = Math.floor(miner.ms.z / 64);
      const trees = [];
      for (let dx = -1; dx <= 1 && trees.length < 2; dx++) {
        for (let dz = -1; dz <= 1 && trees.length < 2; dz++) {
          for (const o of cheat.world.chunkObjects(cx + dx, cz + dz)) {
            if (o.type.startsWith('tree') && !cheat.world.isDepleted(o.id)) trees.push(o);
            if (trees.length >= 2) break;
          }
        }
      }
      if (trees.length === 2) {
        const landed = (actionId, target) => {
          Object.assign(miner.ms, { x: target.x, z: target.z, y: target.y });
          cheat.applyAction(miner.id, { actionId, type: 'harvest', payload: {} });
          return cheat.events.filter((e) => e.type === 'action' && e.payload.actionId === actionId).at(-1)?.payload;
        };
        const first = landed(100, trees[0]);
        const spam = landed(101, trees[1]);
        check('harvest intents are rate limited to one swing',
          first.ok === true && spam.ok === false && spam.reason === 'swing in progress', String(spam.reason));
        while (miner.harvestCooldown > 0) cheat.step(); // one swing time passes
        check('the next swing lands after the swing time', landed(200, trees[1]).ok === true);
      } else {
        check('harvest intents are rate limited to one swing', false, 'no sturdy object found');
      }
    }
  }

  console.log('lag compensation, loot bags, persistence');
  {
    const sim = new Simulation(12345, { spawnSpread: 0 });
    const a = sim.addPlayer('shooter');
    const b = sim.addPlayer('target');
    // Target stands 10 m east at tick T, then runs 3 m north.
    b.ms.x = a.ms.x + 10; b.ms.z = a.ms.z; b.ms.y = a.ms.y;
    sim.step();
    const seenTick = sim.tick;
    b.ms.z = a.ms.z + 3;
    sim.step();
    sim.step();
    a.yaw = -Math.PI / 2; // +x
    a.pitch = Math.atan2(b.ms.y + 0.9 - (a.ms.y + 1.62), 10);
    a.fireCooldown = 0;
    a.renderTick = 0;
    const hp0 = b.health;
    sim.applyAction(a.id, { actionId: 1, type: 'shoot', payload: {} });
    check('no rewind: shot at the old spot misses', b.health === hp0, `${hp0} -> ${b.health}`);
    a.fireCooldown = 0;
    a.renderTick = seenTick;
    sim.applyAction(a.id, { actionId: 2, type: 'shoot', payload: {} });
    check('rewound to render tick: same shot hits', b.health < hp0, `${hp0} -> ${b.health}`);
    const hp1 = b.health;
    a.fireCooldown = 0;
    a.renderTick = seenTick - 50; // claims a world 2.5 s old
    for (let i = 0; i < 6; i++) sim.step();
    sim.applyAction(a.id, { actionId: 3, type: 'shoot', payload: {} });
    check('rewind is clamped (no 2.5 s old hits)', b.health >= hp1, `${hp1} -> ${b.health}`);

    // Death drops a bag; E (harvest) next to it loots it.
    b.inventory = { ammo_9: 30, wood: 5 };
    b.health = 1;
    b.ms.z = a.ms.z;
    for (let i = 0; i < 2; i++) sim.step();
    a.fireCooldown = 0;
    a.renderTick = sim.tick;
    sim.applyAction(a.id, { actionId: 4, type: 'shoot', payload: {} });
    check('kill drops a loot bag', b.dead && sim.bags.size === 1);
    const bag = [...sim.bags.values()][0];
    const snapA = sim.buildSnapshot(a);
    check('bag is in the snapshot', snapA.entities.some((e) => e.id === bag.id && e.kind === P.ENTITY_KIND.RESOURCE));
    const ammoBefore = a.inventory.ammo_9 ?? 0;
    a.ms.x = bag.x + 1; a.ms.z = bag.z; a.ms.y = bag.y;
    const bagItems = { ...bag.items };
    sim.applyAction(a.id, { actionId: 5, type: 'harvest', payload: {} });
    check('E loots the bag', sim.bags.size === 0 && (a.inventory.ammo_9 ?? 0) === ammoBefore + 30 && a.inventory.wood >= 5);
    // The pickup is a private receipt with the contents and the new bag;
    // peers only learn which bag went.
    const lootReceipt = a.lastLoot;
    check('loot receipt carries the items and inventory', lootReceipt
      && lootReceipt.action === 'loot' && lootReceipt.ok === true && lootReceipt.bag === bag.id
      && JSON.stringify(lootReceipt.items) === JSON.stringify(bagItems)
      && lootReceipt.inventory.ammo_9 === a.inventory.ammo_9);
    const broadcast = sim.events.find((e) => e.type === 'looted');
    check('loot contents are not broadcast', broadcast
      && broadcast.payload.bag === bag.id && broadcast.payload.items === undefined);

    // Persistence roundtrip.
    a.inventory.wall = 3;
    sim.applyAction(a.id, { actionId: 6, type: 'place', payload: { type: 'wall', x: Math.floor(a.ms.x) + 2, z: Math.floor(a.ms.z) } });
    sim.world.depleteResource('0:0:stone:2:2');
    const saved = JSON.parse(JSON.stringify(sim.save()));
    const sim2 = new Simulation(12345, {});
    check('save restores structures', sim2.load(saved) && sim2.world.placedCount() === sim.world.placedCount() && sim2.world.placedCount() >= 1);
    check('save restores depleted nodes', sim2.world.isDepleted('0:0:stone:2:2'));
    const p2 = sim2.addPlayer('newcomer');
    const st = [...sim2.world.allPlaced()][0];
    p2.ms.x = st.x + 0.5; p2.ms.z = st.z + 5;
    check('restored structures are in snapshots', sim2.buildSnapshot(p2).entities.some((e) => e.id === st.id));
    sim2.world.addPlaced('wall', st.x + 3, st.z, p2.id);
    check('new ids do not collide after restore', new Set([...sim2.world.allPlaced()].map((q) => q.id)).size === sim2.world.placedCount());
    check('save for another seed is refused', !new Simulation(999, {}).load(saved));
  }

  console.log('survival and consumables');
  {
    const { advanceStats, freshStats } = await import(path.join(ROOT, 'src/game/Survival.ts'));
    const sim = new Simulation(12345, { spawnSpread: 0 });
    const p = sim.addPlayer('survivor');
    // Same model as solo: 1 s of the server tick matches advanceStats.
    const ref = freshStats();
    const ctx = { inWater: p.ms.inWater, nearFire: false, sprinting: false, moving: false,
      timeOfDay: sim.timeOfDay, radiation: 0, tempMod: 0 };
    for (let i = 0; i < 4; i++) advanceStats(ref, 0.25, ctx);
    for (let i = 0; i < 20; i++) sim.step();
    check('server hunger/thirst follow the shared model',
      near(p.stats.hunger, ref.hunger, 1e-6) && near(p.stats.thirst, ref.thirst, 1e-6),
      `${p.stats.hunger}/${p.stats.thirst} vs ${ref.hunger}/${ref.thirst}`);
    const statEvents = sim.events.filter((e) => e.type === 'stats' && e.to === p.id);
    check('stats reach only their player once a second', statEvents.length === 1
      && near(statEvents[0].payload.hunger, Math.round(p.stats.hunger * 10) / 10));

    const use = (actionId, item) => {
      sim.applyAction(p.id, { actionId, type: 'consume', payload: { item } });
      return sim.events.filter((e) => e.type === 'action' && e.payload.actionId === actionId).at(-1)?.payload;
    };
    // Food: charged once, effect applied, receipt carries the bag.
    p.stats.hunger = 30; p.inventory = { cooked_meat: 2 }; p.inventoryRevision++;
    const ate = use(1, 'cooked_meat');
    check('eating charges one item and restores hunger', ate.ok && p.inventory.cooked_meat === 1
      && near(p.stats.hunger, 90) && ate.inventory.cooked_meat === 1 && ate.effect.hunger === 60);
    p.stats.hunger = 100;
    const full = use(2, 'cooked_meat');
    check('a full player is refused and pays nothing', !full.ok && full.reason === 'Not hungry' && p.inventory.cooked_meat === 1);
    const forged = use(3, 'hearty_stew');
    check('an item not in the bag is refused', !forged.ok && /^No /.test(forged.reason));
    const notFood = use(4, 'rock');
    check('a non-consumable is refused', !notFood.ok);
    // Wounds: a bandage cannot close a heavy wound, a medical kit can.
    p.inventory = { bandage: 1, medical_kit: 1 }; p.inventoryRevision++;
    p.stats.bleeding = 2; p.health = 50;
    const weak = use(5, 'bandage');
    check('a bandage cannot close a heavy wound', !weak.ok && p.inventory.bandage === 1 && p.stats.bleeding === 2);
    const kit = use(6, 'medical_kit');
    check('a medical kit stops bleeding and heals 40', kit.ok && p.stats.bleeding === 0
      && near(p.health, 90) && (p.inventory.medical_kit ?? 0) === 0);
    // Water: only standing in water.
    p.stats.thirst = 20;
    const dry = use(7, 'water');
    check('drinking needs water', !dry.ok && dry.reason === 'Stand in water to drink' && p.stats.thirst === 20);
    p.ms.inWater = true;
    const wet = use(8, 'water');
    check('drinking in water restores thirst', wet.ok && near(p.stats.thirst, 80));
    p.ms.inWater = false;
    // Exposure kills on the server, with a death event and a bag.
    p.inventory = { wood: 5 }; p.inventoryRevision++;
    p.health = 0.1; p.stats.hunger = 0; p.stats.thirst = 0;
    for (let i = 0; i < 5; i++) sim.step();
    check('starvation kills on the server', p.dead
      && sim.events.some((e) => e.type === 'death' && e.payload.id === p.id && e.payload.byName === 'exposure'));
    while (p.dead) sim.step();
    check('respawn resets the survival stats', p.stats.hunger > 99.9 && p.stats.thirst > 99.9 && p.health > 99.9,
      `${p.stats.hunger}/${p.stats.thirst}/${p.health}`);
  }

  console.log('campfires and cooking');
  {
    const sim = new Simulation(12345, { spawnSpread: 0 });
    const p = sim.addPlayer('cook');
    const act = (actionId, payload) => {
      sim.applyAction(p.id, { actionId, type: 'campfire', payload });
      return sim.events.filter((e) => e.type === 'action' && e.payload.actionId === actionId).at(-1)?.payload;
    };
    p.inventory = { wood: 200, meat: 3 }; p.inventoryRevision++;
    const fx = Math.floor(p.ms.x) + 1, fz = Math.floor(p.ms.z);
    sim.applyAction(p.id, { actionId: 1, type: 'place', payload: { type: 'campfire', x: fx, z: fz } });
    const fire = [...sim.world.allPlaced()].find((s) => s.type === 'campfire');
    check('a placed campfire starts lit', fire && fire.extra?.lit === 1);
    const flags = sim.buildSnapshot(p).entities.find((e) => e.id === fire.id)?.flags ?? 0;
    check('the lit state rides in the placed flags', (flags & P.PLACED_FLAG.CAMPFIRE_LIT) !== 0
      && P.materialFromFlags(flags) === 'wood');

    const cooked = act(2, { op: 'cook', recipeId: 'cooked_meat' });
    check('cooking next to a lit fire pays and adds the meal', cooked.ok && p.inventory.meat === 2
      && p.inventory.cooked_meat === 1 && cooked.inventory.cooked_meat === 1);
    const short = act(3, { op: 'cook', recipeId: 'hearty_stew' });
    check('a meal without ingredients is refused and pays nothing', !short.ok
      && short.reason === 'Not enough ingredients' && p.inventory.meat === 2);
    const unknown = act(4, { op: 'cook', recipeId: 'ak47' });
    check('a non-meal recipe is refused', !unknown.ok && unknown.reason === 'Unknown meal');

    // The fire burns out with server time (10 min), and an out fire cooks nothing.
    fire.extra.lit = 0.0001;
    for (let i = 0; i < 5; i++) sim.step();
    check('a fire burns out on the server', fire.extra.lit === 0
      && sim.events.some((e) => e.type === 'campfireOut' && e.payload.id === fire.id));
    const cold = act(5, { op: 'cook', recipeId: 'cooked_meat' });
    check('an out fire cannot cook', !cold.ok && cold.reason === 'Stand near a lit campfire' && p.inventory.meat === 2);

    // Relight pays 5 wood; without wood it is refused.
    const wood = p.inventory.wood;
    const relit = act(6, { op: 'relight', placedId: fire.id });
    check('relighting pays 5 wood', relit.ok && fire.extra.lit === 1 && p.inventory.wood === wood - 5);
    fire.extra.lit = 0;
    p.inventory.wood = 4; p.inventoryRevision++;
    const broke = act(7, { op: 'relight', placedId: fire.id });
    check('relighting without wood is refused', !broke.ok && fire.extra.lit === 0 && p.inventory.wood === 4);

    // Warmth follows the lit state, not the structure.
    p.stats.temp = 10;
    for (let i = 0; i < 5; i++) sim.step();
    const coldTemp = p.stats.temp;
    fire.extra.lit = 1;
    for (let i = 0; i < 5; i++) sim.step();
    check('only a lit fire warms the player', p.stats.temp > coldTemp + 1, `${coldTemp} -> ${p.stats.temp}`);

    // The burn state survives a save.
    const saved = JSON.parse(JSON.stringify(sim.save()));
    const sim2 = new Simulation(12345, {});
    sim2.load(saved);
    check('the burn state is saved', sim2.world.placedById(fire.id)?.extra?.lit > 0);
  }

  console.log('loot container refill');
  {
    const SW = await import(path.join(ROOT, 'src/net/sim/SimWorld.ts'));
    const sim = new Simulation(12345, { spawnSpread: 0 });
    const p = sim.addPlayer('looter');
    const cx = Math.floor(p.ms.x / 64), cz = Math.floor(p.ms.z / 64);
    let box = null;
    for (let i = -2; i <= 2 && !box; i++) {
      for (let j = -2; j <= 2 && !box; j++) {
        box = sim.world.chunkObjects(cx + i, cz + j).find((o) => SW.containerTypeOf(o.id)) ?? null;
      }
    }
    check('a loot container is found near spawn', !!box);
    Object.assign(p.ms, { x: box.x + 1, y: box.y, z: box.z });
    const open = (actionId) => {
      sim.applyAction(p.id, { actionId, type: 'openContainer', payload: { id: box.id, openedWithE: true } });
      return sim.events.filter((e) => e.type === 'action' && e.payload.actionId === actionId).at(-1)?.payload;
    };
    const first = open(1);
    const delay = SW.respawnDelay(box.id);
    check('opening a container starts its refill timer', first.ok && first.depleted
      && sim.world.containerRespawns.get(box.id) === delay
      && delay >= SW.CONTAINER_RESPAWN_SECONDS && delay <= SW.CONTAINER_RESPAWN_SECONDS + SW.CONTAINER_RESPAWN_JITTER);
    const told = sim.events.filter((e) => e.type === 'depleted');
    check('an emptied container is announced to everyone by id only', told.length === 1 && told[0].to === 'all'
      && JSON.stringify(told[0].payload) === JSON.stringify({ id: box.id }), JSON.stringify(told));
    const bagAfter = JSON.stringify(p.inventory);
    const second = open(2);
    check('a refused reopen announces nothing', sim.events.filter((e) => e.type === 'depleted').length === 1);
    check('a looted container stays empty until then', second.ok === false && JSON.stringify(p.inventory) === bagAfter,
      String(second.reason));
    // Due while the looter stands next to it: it waits a minute instead.
    sim.world.containerRespawns.set(box.id, 0.1);
    for (let i = 0; i < 5; i++) sim.step();
    check('it never refills in front of a player', sim.world.isDepleted(box.id)
      && sim.world.containerRespawns.get(box.id) === 60);
    // Walk away; the next due tick refills it for everyone.
    Object.assign(p.ms, { x: box.x + SW.CONTAINER_RESPAWN_CLEARANCE + 5, z: box.z });
    sim.world.containerRespawns.set(box.id, 0.1);
    sim.events.length = 0;
    for (let i = 0; i < 5; i++) sim.step();
    check('a due container refills and is announced', !sim.world.isDepleted(box.id)
      && !sim.world.containerRespawns.has(box.id)
      && sim.events.some((e) => e.type === 'containerRespawn' && e.payload.id === box.id && e.to === 'all'));
    Object.assign(p.ms, { x: box.x + 1, y: box.y, z: box.z });
    const again = open(3);
    check('a refilled container rolls fresh loot', again.ok && again.loot.length > 0);
    // Smashing it empty (the swing and shot path) is announced the same way.
    sim.world.containerRespawns.delete(box.id);
    sim.world.depleted.delete(box.id);
    sim.world.clearContainerRemainder(box.id);
    p.inventory = {}; p.inventoryRevision++;
    sim.events.length = 0;
    const live = sim.world.chunkObjects(Math.floor(box.x / 64), Math.floor(box.z / 64)).find((o) => o.id === box.id);
    sim.damageObject(p, live, 50, 4);
    check('a smashed-empty container is announced too', sim.events.some((e) => e.type === 'depleted'
      && e.payload.id === box.id && e.to === 'all'));

    // Timers survive a save; an older save without timers gets fresh ones.
    sim.world.containerRespawns.set(box.id, 123);
    const saved = JSON.parse(JSON.stringify(sim.save()));
    const sim2 = new Simulation(12345, {});
    sim2.load(saved);
    check('refill timers are saved', sim2.world.containerRespawns.get(box.id) === 123);
    delete saved.world.containerRespawns;
    const sim3 = new Simulation(12345, {});
    sim3.load(saved);
    check('an older save schedules its looted containers', sim3.world.containerRespawns.get(box.id) === delay);
    // The salvage cache and harvested nodes never refill.
    sim.world.depleteResource('0:0:dive-cache:1:1');
    sim.world.depleteResource('0:0:stone:2:2');
    check('only loot containers refill', !sim.world.containerRespawns.has('0:0:dive-cache:1:1')
      && !sim.world.containerRespawns.has('0:0:stone:2:2'));
  }

  console.log('server sessions');
  {
    const { raftSites } = await import('../src/game/vehicles.ts');
    const { WATER_LEVEL } = await import('../src/world/terrain.ts');
    const sim = new Simulation(12345), [site] = raftSites(sim.seed);
    const p = sim.addPlayer('driver'), q = sim.addPlayer('swimmer');
    const use = (who, actionId, type) => sim.applyAction(who.id, { actionId, type, payload: { raftId: 1 } });
    Object.assign(p.ms, { x: site.x, y: WATER_LEVEL + 3, z: site.z });
    use(p, 1, 'boardRaft');
    check('cliff-top boarding rejected', !p.raftId);
    Object.assign(q.ms, { x: site.x + 12, y: WATER_LEVEL, z: site.z });
    use(q, 1, 'boardRaft');
    check('out-of-reach boarding rejected', !q.raftId);
    p.ms.y = WATER_LEVEL;
    use(p, 2, 'boardRaft');
    use(q, 2, 'exitRaft');
    const snap = sim.buildSnapshot(p), r = snap.rafts.find(r => r.id === 1);
    check('only occupant can release seat', r.driver === p.id);
    check('raft present in both snapshot encoders', Buffer.from(sim.encodeSnapshotInto(p, new P.SnapshotEncoder())).equals(Buffer.from(P.encodeSnapshot(snap))));
    for (let i = 1; i <= 5; i++) {
      sim.queueInput(q.id, { seq: i, dtMs: 100, forward: -1, strafe: 1, yaw: 0, pitch: 0, buttons: 0, raftId: 1 });
      sim.step();
    }
    const still = sim.buildSnapshot(p).rafts.find(r => r.id === 1);
    check('non-driver paddle cannot move or steer hull', still.x === r.x && still.z === r.z && still.heading === r.heading);
    use(p, 3, 'exitRaft'); use(p, 2, 'boardRaft');
    check('old board retry cannot reclaim a released seat', !p.raftId);
  }
  {
    const gs = new GameServer({ seed: 12345 });
    const sent = [];
    const c = gs.addClient({ send: (b) => sent.push(new Uint8Array(b)), close: () => {} });
    gs.handleMessage(c.id, P.encodeHello('acker', gs.sim.world));
    gs.tick();
    sent.length = 0;
    // An action arriving BETWEEN ticks must still be acknowledged.
    gs.handleMessage(c.id, P.encodeAction({ actionId: 77, type: 'chat', payload: { text: 'hi' } }));
    gs.tick();
    const events = sent.filter((b) => b[0] === P.OP.EVENT).map((b) => P.decodeEvent(rd(b)));
    check('between-tick action is acked', events.some((e) => e.type === 'action' && e.payload.actionId === 77 && e.payload.ok));
    check('between-tick chat is delivered', events.some((e) => e.type === 'chat' && e.payload.text === 'hi'));
    check('garbage frame rejected, not thrown', gs.handleMessage(c.id, new Uint8Array([P.OP.INPUT, 1])) === false);
  }
  {
    // A joining client gets the whole depleted set, split under the u16
    // payload limit; an empty set still sends one part.
    const { DEPLETED_SYNC_PART } = await import(path.join(ROOT, 'src/net/server/GameServer.ts'));
    const join = (gs, name) => {
      const sent = [];
      const c = gs.addClient({ send: (b) => sent.push(new Uint8Array(b)), close: () => {} });
      gs.handleMessage(c.id, P.encodeHello(name, gs.sim.world));
      return sent.filter((b) => b[0] === P.OP.EVENT).map((b) => ({ bytes: b.length, e: P.decodeEvent(rd(b)) }))
        .filter((x) => x.e.type === 'depletedSync');
    };
    const fresh = join(new GameServer({ seed: 12345 }), 'early');
    check('an empty depleted set still syncs once', fresh.length === 1 && fresh[0].e.payload.parts === 1
      && fresh[0].e.payload.ids.length === 0);
    const gs = new GameServer({ seed: 12345 });
    const want = new Set();
    for (let i = 0; i < DEPLETED_SYNC_PART * 2 + 17; i++) {
      const id = `-${100 + i % 50}:-${100 + i}:tree_pine:-${6400 + i}:-${6400 + i}`;
      gs.sim.world.depleteResource(id); want.add(id);
    }
    const parts = join(gs, 'late');
    const got = new Set(parts.flatMap((x) => x.e.payload.ids));
    check('a late joiner gets every depleted id in parts', parts.length === 3
      && parts.every((x, k) => x.e.payload.part === k && x.e.payload.parts === 3)
      && got.size === want.size && [...want].every((id) => got.has(id)));
    check('each part fits the u16 payload', parts.every((x) => x.bytes < 65535), String(Math.max(...parts.map((x) => x.bytes))));
  }
  {
    // A shot is heard by everyone else (caption cue), never echoed to the shooter.
    const sim = new Simulation(12345, { spawnSpread: 0 });
    const a = sim.addPlayer('shooter');
    const b = sim.addPlayer('listener');
    sim.drainEvents();
    a.fireCooldown = 0;
    sim.applyAction(a.id, { actionId: 9, type: 'shoot', payload: {} });
    const shots = sim.drainEvents().filter((e) => e.type === 'shot');
    const s = shots[0];
    check('shot is broadcast to others with a coarse position', shots.length === 1 && s.to === 'others'
      && s.except === a.id && s.payload.id === a.id && s.payload.x === Math.round(a.ms.x) && s.payload.z === Math.round(a.ms.z),
      JSON.stringify(s && { to: s.to, except: s.except, payload: s.payload }));
    check('listener is a different player', b.id !== a.id);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
