#!/usr/bin/env node
// GRIT multiplayer verification (headless, no browser).
//
//   node tools/verify-net.cjs
//
// Covers: protocol roundtrips, movement isomorphism between the server
// step and client prediction, reconciliation replay, interest radius,
// entity interpolation, and the simulation's combat/clans/building/wipe.

const path = require('node:path');
const nodeModule = require('node:module');
const ROOT = path.resolve(__dirname, '..');

// The world lane writes extensionless relative imports (Vite resolves them,
// plain Node ESM does not). This battery imports the TS modules directly.
nodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !specifier.endsWith('.ts')) {
        return nextResolve(specifier + '.ts', context);
      }
      throw err;
    }
  },
});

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
  const { SimWorld } = await import(path.join(ROOT, 'src/net/sim/SimWorld.ts'));
  const { Simulation } = await import(path.join(ROOT, 'src/net/sim/Simulation.ts'));
  const { Predictor } = await import(path.join(ROOT, 'src/net/prediction.ts'));
  const { Interpolator } = await import(path.join(ROOT, 'src/net/interpolation.ts'));
  const { SpatialGrid } = await import(path.join(ROOT, 'src/net/Interest.ts'));

  console.log('protocol');
  {
    const cmd = { seq: 42, dtMs: 50, forward: 0.7, strafe: -0.4, yaw: 1.234, pitch: -0.2, buttons: P.BUTTON.JUMP | P.BUTTON.SPRINT };
    const back = P.decodeInput(rd(P.encodeInput(cmd)));
    check('input seq/dt', back.seq === 42 && back.dtMs === 50);
    check('input axes quantized', near(back.forward, 0.7, 0.01) && near(back.strafe, -0.4, 0.01), `${back.forward},${back.strafe}`);
    check('input yaw/pitch quantized', near(back.yaw, 1.234, 1e-3) && near(back.pitch, -0.2, 1e-3));
    check('input buttons', back.buttons === (P.BUTTON.JUMP | P.BUTTON.SPRINT));

    const action = { actionId: 7, type: 'place', payload: { type: 'wall', x: 12, z: -3 } };
    const ab = P.decodeAction(rd(P.encodeAction(action)));
    check('action roundtrip', ab.actionId === 7 && ab.type === 'place' && ab.payload.type === 'wall' && ab.payload.z === -3);

    const snap = {
      tick: 1234, ackedSeq: 55, ackedAction: 7,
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
      playerId: 3, seed: 12345, tickRate: 20, serverTick: 99,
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
    const t0 = process.hrtime.bigint();
    for (let t = 0; t < 20; t++) sim.step();
    const msPerTick = Number(process.hrtime.bigint() - t0) / 1e6 / 20;
    check('20 ticks with 128 players under 15 ms/tick', msPerTick < 15, `${msPerTick.toFixed(2)} ms/tick`);
    const p1 = sim.players.get(1);
    check('positions finite', Number.isFinite(p1.ms.x) && Number.isFinite(p1.ms.y) && Number.isFinite(p1.ms.z));
    const snap = sim.buildSnapshot(p1);
    check('snapshot sees all other players', snap.entities.length === 127, String(snap.entities.length));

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

    // Wipe.
    sim.wipe(777);
    check('wipe reseeds and clears', sim.world.seed === 777 && sim.world.placedCount() === 0 && sim.clans.size === 0 && p1.dead === false);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
