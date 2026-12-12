#!/usr/bin/env node
// Save migration across a protocol bump (headless, no browser).
//
// Protocol v7 grew the wire hull record (passenger seat, minicopter kind)
// without changing the save shape. A world saved by a v6 dedicated server
// must keep running on the v7 build, while a v6 client must be refused
// cleanly instead of misreading the new frames. Fixture:
// tools/fixtures/server-v6-076578a.json, written by the v6 build's own
// Simulation.save() (see tools/fixtures/README.md).
//
//   - the v6 save loads into the v7 Simulation: structures, every hull's
//     id, kind, hp, pose and fuel, nextId; the seat that was taken at save
//     time is free, and no passenger appears
//   - the migrated fleet goes out in 23-byte v7 records (passenger 0) and
//     decodes back exactly
//   - a v7 player boards and drives a migrated hull; a new minicopter takes
//     the next id; the re-save keeps every migrated hull and loads again
//   - handshake: a v6 HELLO is closed with 1002 and adds no player, a v6
//     DESCRIBE is rejected, v6 WORLD/WELCOME frames are refused by the v7
//     decoders, a v7 HELLO is welcomed
//   - the real server process boots from the v6 save file, refuses a v6
//     client over a real WebSocket, serves a v7 client the migrated hulls,
//     and writes a valid save back on shutdown
//
//   node tools/verify-save-migration.cjs
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
require('../server/resolve-ts.cjs');
const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'server-v6-076578a.json');
const OLD_VERSION = 6;

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}${detail ? '  ' + detail : ''}`); }
  else { failed++; console.log(`  FAIL ${name}${detail ? ' - ' + detail : ''}`); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const P = await import(path.join(ROOT, 'src/net/protocol.ts'));
  const V = await import(path.join(ROOT, 'src/game/vehicles.ts'));
  const { WATER_LEVEL } = await import(path.join(ROOT, 'src/world/terrain.ts'));
  const { Simulation } = await import(path.join(ROOT, 'src/net/sim/Simulation.ts'));
  const { GameServer } = await import(path.join(ROOT, 'src/net/server/GameServer.ts'));
  const rd = (bytes) => { const r = new P.ByteReader(bytes); r.u8(); return r; };
  const old = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const oldHulls = old.vehicles.hulls;
  const oldWall = old.world.placed.find((s) => s.type === 'wall');

  console.log(`protocol v${OLD_VERSION} -> v${P.PROTOCOL_VERSION}`);
  check('the build under test is past the fixture protocol', P.PROTOCOL_VERSION > OLD_VERSION, `v${P.PROTOCOL_VERSION}`);
  check('the fixture is a v6 world with the hulls it claims', old.version === 1 && oldHulls.length === 7 && !!oldWall &&
    oldHulls.every((h) => !('occupants' in h.state) && !('passenger' in h.state)),
    oldHulls.map((h) => `${h.id}:${h.state.kind}`).join(' '));

  console.log('load into the current simulation');
  const sim = new Simulation(old.world.seed); // as server.mjs: the save's seed wins
  const loaded = sim.load(JSON.parse(JSON.stringify(old)));
  check('the v6 save loads on a server started with its seed', loaded && sim.seed === old.world.seed, `seed ${sim.seed}`);
  const wall = sim.world.placedById(oldWall.id);
  check('structures survive with id, type, position and material', !!wall && wall.type === 'wall' &&
    wall.x === oldWall.x && wall.z === oldWall.z && (wall.material ?? 'wood') === (oldWall.material ?? 'wood'));
  const byId = new Map(sim.rafts.list.map((h) => [h.id, h]));
  const same = oldHulls.every((o) => {
    const h = byId.get(o.id);
    return h && h.state.kind === o.state.kind && h.hp === o.hp && h.state.x === o.state.x && h.state.z === o.state.z &&
      h.state.y === o.state.y && h.state.heading === o.state.heading && (o.state.fuel == null || h.state.fuel === o.state.fuel);
  });
  check('every hull keeps id, kind, hp, pose and fuel', same && sim.rafts.list.length === oldHulls.length,
    sim.rafts.list.map((h) => `${h.id}:${h.state.kind}`).join(' '));
  const boat = sim.rafts.list.find((h) => h.state.kind === 'motorboat');
  check('the fuelled motorboat keeps its tank', boat?.state.fuel === 60, `fuel ${boat?.state.fuel}`);
  check('seats are free and no passenger appears', sim.rafts.list.every((h) => h.state.occupants.length === 0 && !h.state.passenger));

  console.log('migrated hulls on the v7 wire');
  const viewer = sim.addPlayer('viewer');
  const buggy = sim.rafts.list.find((h) => h.state.kind === 'buggy');
  Object.assign(viewer.ms, { x: buggy.state.x + 2, y: buggy.state.y, z: buggy.state.z, vx: 0, vy: 0, vz: 0 });
  sim.step();
  const snap = sim.buildSnapshot(viewer);
  const bytes = P.encodeSnapshot(snap);
  const back = P.decodeSnapshot(rd(bytes));
  const poses = new Map(back.rafts.map((r) => [r.id, r]));
  const wireOk = snap.rafts.length > 0 && snap.rafts.every((r) => {
    const d = poses.get(r.id);
    return d && d.kind === r.kind && d.driver === r.driver && d.passenger === 0 && d.hp === r.hp && d.fuel === r.fuel;
  });
  check('the migrated fleet encodes and decodes with passenger 0', wireOk,
    back.rafts.map((r) => `${r.id}:${r.kind}/p${r.passenger}`).join(' '));
  const boatPose = poses.get(boat.id);
  check('kind and fuel ride the v7 record', !boatPose || (boatPose.kind === 'motorboat' && boatPose.fuel === 60),
    boatPose ? `fuel ${boatPose.fuel}` : 'boat out of interest');

  console.log('play on the migrated world');
  let actionId = 0;
  const act = (who, type, payload) => {
    const id = ++actionId;
    sim.events.length = 0;
    sim.applyAction(who.id, { actionId: id, type, payload });
    return sim.events.find((e) => e.type === 'action' && e.payload.actionId === id)?.payload;
  };
  const board = act(viewer, 'boardRaft', { raftId: buggy.id });
  const b0 = { x: buggy.state.x, z: buggy.state.z };
  let seq = 0;
  for (let i = 0; i < 40; i++) {
    sim.queueInput(viewer.id, { seq: ++seq, dtMs: 50, forward: 1, strafe: 0, yaw: 0, pitch: 0, buttons: 0, raftId: viewer.raftId });
    sim.step();
  }
  const moved = Math.hypot(buggy.state.x - b0.x, buggy.state.z - b0.z);
  check('a v7 player boards and drives a migrated buggy', !!board?.ok && moved > 3, `${moved.toFixed(2)} m`);
  for (let i = 0; i < 200; i++) {
    sim.queueInput(viewer.id, { seq: ++seq, dtMs: 50, forward: 0, strafe: 0, yaw: 0, pitch: 0, buttons: 0, raftId: viewer.raftId });
    sim.step();
  }
  act(viewer, 'exitRaft', { raftId: buggy.id });

  // A minicopter (a kind v6 never wrote) takes the next free id.
  let heli = null;
  const sp = { x: viewer.ms.x, z: viewer.ms.z };
  for (let r = 0; r <= 400 && !heli; r += 8) for (let k = 0; k < 16 && !heli; k++) {
    const x = sp.x + Math.cos(k / 16 * Math.PI * 2) * r, z = sp.z + Math.sin(k / 16 * Math.PI * 2) * r;
    if (sim.world.heightAt(x, z) < WATER_LEVEL + 1) continue;
    Object.assign(viewer.ms, { x, y: sim.world.heightAt(x, z), z });
    viewer.inventory.minicopter_kit = 1;
    const res = act(viewer, 'vehicle', { op: 'deploy', kit: 'minicopter_kit', yaw: 0 });
    if (res?.ok) heli = sim.rafts.list.find((h) => h.id === res.hullId);
  }
  check('a new minicopter takes the next id after the migrated fleet', !!heli && heli.id === old.vehicles.nextId &&
    heli.state.kind === 'minicopter', heli ? `id ${heli.id}` : 'no pad found');

  const resave = sim.save();
  const resaved = new Map(resave.vehicles.hulls.map((h) => [h.id, h]));
  check('the re-save keeps every migrated hull and adds the minicopter', oldHulls.every((o) => resaved.get(o.id)?.state.kind === o.state.kind) &&
    (!heli || resaved.get(heli.id)?.state.kind === 'minicopter') && resave.world.placed.some((s) => s.id === oldWall.id),
    `${resave.vehicles.hulls.length} hulls, nextId ${resave.vehicles.nextId}`);
  check('the re-save carries no seats', resave.vehicles.hulls.every((h) => !('occupants' in h.state) && !('passenger' in h.state)));
  const sim2 = new Simulation(old.world.seed);
  check('the re-save loads again with the same fleet', sim2.load(JSON.parse(JSON.stringify(resave))) &&
    sim2.rafts.list.length === resave.vehicles.hulls.length);

  console.log('handshake across the bump');
  {
    const gs = new GameServer({ seed: old.world.seed });
    gs.sim.load(JSON.parse(JSON.stringify(old)));
    const world = gs.sim.world;
    const oldHello = new P.ByteWriter(64).u8(P.OP.HELLO).u16(OLD_VERSION).str('v6-client').str('')
      .i32(world.seed).u8(world.generationVersion).finish();
    const sent = [];
    let closed = null;
    const c = gs.addClient({ send: (b) => sent.push(new Uint8Array(b)), close: (code, reason) => { closed = { code, reason }; } });
    const before = gs.stats().players;
    gs.handleMessage(c.id, oldHello);
    gs.tick();
    check('a v6 HELLO is closed with 1002 and adds no player', closed?.code === 1002 && /protocol/.test(closed.reason ?? '') &&
      gs.stats().players === before && !sent.some((b) => b[0] === P.OP.WELCOME), JSON.stringify(closed));

    const sent2 = [];
    const c2 = gs.addClient({ send: (b) => sent2.push(new Uint8Array(b)), close: () => {} });
    const describeOk = gs.handleMessage(c2.id, Uint8Array.of(P.OP.DESCRIBE, OLD_VERSION, 0));
    check('a v6 DESCRIBE is rejected without a WORLD reply', describeOk === false && !sent2.some((b) => b[0] === P.OP.WORLD));

    const oldWorld = new P.ByteWriter(8).u8(P.OP.WORLD).u16(OLD_VERSION).i32(world.seed).u8(world.generationVersion).finish();
    let worldErr = '';
    try { P.decodeWorld(rd(oldWorld)); } catch (e) { worldErr = String(e.message); }
    check('a v6 WORLD frame is refused by the v7 decoder', /mismatch/.test(worldErr), worldErr);
    const oldWelcome = new P.ByteWriter(40).u8(P.OP.WELCOME).u16(OLD_VERSION).u16(1).i32(world.seed).u8(world.generationVersion)
      .u8(20).u32(0).i32(0).i32(0).i32(0).u16(8).finish();
    let welcomeErr = '';
    try { P.decodeWelcome(rd(oldWelcome)); } catch (e) { welcomeErr = String(e.message); }
    check('a v6 WELCOME names both versions', welcomeErr.includes(`v${OLD_VERSION}`) && welcomeErr.includes(`v${P.PROTOCOL_VERSION}`), welcomeErr);

    const sent3 = [];
    const c3 = gs.addClient({ send: (b) => sent3.push(new Uint8Array(b)), close: () => {} });
    gs.handleMessage(c3.id, P.encodeHello('v7-client', world));
    gs.tick();
    const welcome = sent3.find((b) => b[0] === P.OP.WELCOME);
    const w = welcome && P.decodeWelcome(rd(welcome));
    check('a v7 HELLO is welcomed into the migrated world', !!w && w.seed === old.world.seed, w ? `player ${w.playerId}` : 'no welcome');
  }

  console.log('real server process on the v6 save file');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grit-migrate-'));
    const savePath = path.join(dir, 'world.json');
    fs.copyFileSync(FIXTURE, savePath);
    const proc = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], {
      cwd: ROOT,
      env: { ...process.env, GRIT_PORT: '0', GRIT_HOST: '127.0.0.1', GRIT_SAVE: savePath, GRIT_SAVE_MS: '0', GRIT_STATS_MS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    proc.stdout.on('data', (d) => { log += d; });
    proc.stderr.on('data', (d) => { log += d; });
    const exited = new Promise((r) => proc.on('exit', (code) => r(code)));
    try {
      let port = 0;
      for (let i = 0; i < 600 && !port; i++) {
        const m = /multiplayer server on :(\d+)/.exec(log);
        if (m) port = Number(m[1]); else await wait(50);
      }
      check('the server boots from the v6 save and restores it', port > 0 && /restored 1 structures/.test(log),
        log.trim().split('\n').slice(0, 2).join(' | '));
      if (port) {
        const url = `ws://127.0.0.1:${port}`;
        const connect = (frame) => new Promise((resolve) => {
          const ws = new WebSocket(url);
          ws.binaryType = 'arraybuffer';
          const got = [];
          let settled = false;
          const done = (v) => { if (!settled) { settled = true; resolve(v); try { ws.close(); } catch { /* closed */ } } };
          ws.onopen = () => ws.send(frame);
          ws.onmessage = (e) => {
            const b = new Uint8Array(e.data);
            got.push(b);
            if (b[0] === P.OP.SNAPSHOT && got.some((q) => q[0] === P.OP.WELCOME)) done({ got });
          };
          ws.onclose = (e) => done({ got, close: { code: e.code, reason: e.reason } });
          setTimeout(() => done({ got, timeout: true }), 8000);
        });
        const oldHello = new P.ByteWriter(64).u8(P.OP.HELLO).u16(OLD_VERSION).str('v6-client').str('')
          .i32(old.world.seed).u8(old.world.generationVersion ?? 1).finish();
        const refused = await connect(oldHello);
        check('a v6 client is closed over a real WebSocket (1002, no welcome)', refused.close?.code === 1002 &&
          !refused.got.some((b) => b[0] === P.OP.WELCOME), JSON.stringify(refused.close ?? { timeout: refused.timeout }));
        const joined = await connect(P.encodeHello('v7-client', { seed: old.world.seed, generationVersion: old.world.generationVersion ?? 1 }));
        const snapBytes = joined.got.find((b) => b[0] === P.OP.SNAPSHOT);
        const s = snapBytes && P.decodeSnapshot(rd(snapBytes));
        check('a v7 client joins and decodes v7 snapshots', !!s && joined.got.some((b) => b[0] === P.OP.WELCOME),
          s ? `${s.rafts.length} hulls in interest` : JSON.stringify(joined.close ?? { timeout: joined.timeout }));
      }
    } finally {
      proc.kill('SIGTERM');
      await Promise.race([exited, wait(5000)]);
    }
    let written = null;
    try { written = JSON.parse(fs.readFileSync(savePath, 'utf8')); } catch { /* checked below */ }
    const writtenKinds = new Map((written?.vehicles?.hulls ?? []).map((h) => [h.id, h.state.kind]));
    check('shutdown writes a valid save that keeps the migrated world', written?.version === 1 && written.world?.seed === old.world.seed &&
      oldHulls.every((o) => writtenKinds.get(o.id) === o.state.kind) && written.world.placed.some((q) => q.id === oldWall.id),
      written ? `${written.vehicles.hulls.length} hulls, ${written.world.placed.length} placed` : 'no save written');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
