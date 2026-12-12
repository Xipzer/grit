// Two production NetClients over loopback WS: the server owns fauna.
// Spawns, movement, hp, death and drops come from snapshots/events; a client
// can only ask to shoot. The fixture spawns one cow; no production message
// can set a creature's position or hp.
require('../server/resolve-ts.cjs');
const assert = require('node:assert/strict');
const http = require('node:http');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  const end = Date.now() + 5000;
  while (!fn()) { if (Date.now() > end) throw Error('Timed out: ' + fn); await delay(5); }
}

(async () => {
  const { GameServer } = await import('../src/net/server/GameServer.ts');
  const { NetClient } = await import('../src/net/NetClient.ts');
  const { attachWebSocket } = await import('../server/ws.mjs');
  const P = await import('../src/net/protocol.ts');
  const { SPECIES_BY_ID, speciesAt } = await import('../src/game/creatures.ts');

  const game = new GameServer({ seed: 123 });
  const server = http.createServer();
  attachWebSocket(server, { onConnection(socket) {
    const c = game.addClient(socket);
    socket.onMessage = b => { if (!game.handleMessage(c.id, b)) socket.close(1002, 'bad message'); };
    socket.onClose = () => game.removeClient(c.id);
  }});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const clock = setInterval(() => game.tick(), 50);
  const clients = [];

  try {
    async function join(name) {
      const events = [];
      const net = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name,
        world: game.sim.world, identity: { seed: 123, generationVersion: 2 }, onEvent: e => events.push(e) });
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot);
      return { net, events, p: game.sim.players.get(net.playerId) };
    }
    const receipt = async (client, id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };
    const creaturesOf = client => (client.net.lastSnapshot?.entities ?? []).filter(e => e.kind === P.ENTITY_KIND.CREATURE);
    const seen = (client, id) => creaturesOf(client).find(e => e.id === id);

    const a = await join('Alice'), b = await join('Bob');
    // Fixture: a loaded pistol for the shooter (new players only start with a rock).
    a.p.inventory.pistol = 1; a.p.inventory.ammo_9 = 40; a.p.inventoryRevision++;

    // 1. Two clients in the same chunk see the same creature at the same place.
    await until(() => creaturesOf(a).length > 0 && creaturesOf(b).length > 0);
    const shared = creaturesOf(a).find(e => creaturesOf(b).some(o => o.id === e.id));
    assert(shared, 'no creature shared by both clients');
    const peer = seen(b, shared.id);
    assert.equal(peer.x, shared.x);
    assert.equal(peer.y, shared.y);
    assert.equal(peer.z, shared.z);
    assert.equal(peer.aux, shared.aux);
    const species = speciesAt(shared.aux);
    assert(species, 'aux decodes to a species');
    assert(P.creatureHp(shared.flags, shared.hp) <= species.hp);
    console.log(`PASS: both clients see creature ${shared.id} (${species.id}) at the same place.`);

    // 1b. One shared server clock: both clients receive the same broadcast.
    await until(() => a.net.serverTimeOfDay !== null && b.net.serverTimeOfDay !== null);
    assert.equal(a.net.serverTimeOfDay, b.net.serverTimeOfDay);
    const clockSeen = a.net.serverTimeOfDay;
    await until(() => a.net.serverTimeOfDay > clockSeen);
    assert(Math.abs(a.net.serverTimeOfDay - game.sim.timeOfDay) < 0.01);
    console.log(`PASS: both clients follow the server clock (${a.net.serverTimeOfDay.toFixed(3)}).`);

    // 1c. Nocturnal sight follows the server clock: a cat 5.5 m away is
    // ignored by day and hunted at night (sight 10: 3 m by day against a
    // still player, 11 m at night; it hunts inside 7 m). Its suspicion
    // fills, it stares for its reaction time, then commits: allow 3 s.
    const { MODE_LIST } = await import('../src/game/creatureBrain.ts');
    const night = { x: Math.floor(a.p.ms.x) + 5.5, z: Math.floor(a.p.ms.z) };
    const cat = game.sim.creatures.spawnAt('cat', night.x, night.z);
    assert(cat);
    Object.assign(a.p.ms, { x: night.x + 5.5, z: night.z });
    // Hold the cat on its post (no patrol): a cat that wanders off and
    // turns its back would rightly not see anyone. Facing +z it has both
    // clients (east and west of it) inside its 200 degree view.
    cat.brain.hold = 1e9;
    game.sim.timeOfDay = 0.25; // day
    for (let i = 0; i < 40; i++) { game.tick(); await delay(5); }
    assert.equal(cat.chasing, false, 'nocturnal creature chased in daylight');
    assert(cat.brain.awareness < 0.3, 'nocturnal creature noticed prey in daylight');
    game.sim.timeOfDay = 0.75; // night
    let ticks = 0;
    for (; ticks < 60 && !cat.chasing; ticks++) { game.tick(); await delay(5); }
    assert.equal(cat.chasing, true, 'nocturnal creature ignored prey at night: ' + JSON.stringify({
      mode: cat.brain.mode, awareness: +cat.brain.awareness.toFixed(2), sees: cat.brain.sees,
      d: +Math.hypot(cat.x - a.p.ms.x, cat.z - a.p.ms.z).toFixed(2), heading: +cat.heading.toFixed(2), calm: cat.brain.calmT }));
    // The hunt reaches the client: the snapshot carries the AI mode.
    await until(() => {
      const e = seen(a, cat.id);
      const m = e && P.creatureMode(e.flags);
      return m !== undefined && ['stalk', 'pursue', 'attack'].includes(MODE_LIST[m]);
    });
    cat.hp = 0; cat.dead = true; cat.deadUntil = game.sim.tick + 1;
    console.log(`PASS: the server clock drives fauna sight (cat ignores by day, hunts at night after ${(ticks / 20).toFixed(2)} s, mode on the wire).`);

    // 2. One client damages a server-owned creature: applied once, seen by both.
    const cx = Math.floor(a.p.ms.x) + 6, cz = Math.floor(a.p.ms.z);
    const cow = game.sim.creatures.spawnAt('cow', cx, cz);
    assert(cow && SPECIES_BY_ID.cow.hp === 60);
    await until(() => seen(a, cow.id) && seen(b, cow.id));
    // Stand 2 m away and aim at the body centre (the server raycasts it).
    // A cow runs once it notices or is hurt, so the fixture walks up to its
    // current spot before every shot.
    const aimAtCow = () => {
      Object.assign(a.p.ms, { x: cow.x + 2, z: cow.z });
      const eye = a.p.ms.y + 1.62;
      const target = { x: cow.x, y: game.sim.world.heightAt(cow.x, cow.z) + 0.8, z: cow.z };
      const dx = target.x - a.p.ms.x, dy = target.y - eye, dz = target.z - a.p.ms.z;
      a.p.yaw = Math.atan2(-dx, -dz);
      a.p.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    };
    aimAtCow();
    a.p.fireCooldown = 0; // no input stream in this harness to decay it
    const shot = await receipt(a, a.net.sendAction('shoot'));
    assert(shot.ok);
    await until(() => P.creatureHp(seen(a, cow.id)?.flags ?? 0, seen(a, cow.id)?.hp ?? 255) === 46
      && P.creatureHp(seen(b, cow.id).flags, seen(b, cow.id).hp) === 46);
    // The same action id delivered again never applies twice.
    const dup = P.encodeAction({ actionId: shot.actionId, type: 'shoot', payload: {} });
    a.net.ws.send(dup);
    await receipt(a, a.net.sendAction('shop', { op: 'browse', postId: -1 })); // ordered barrier
    assert.equal(P.creatureHp(seen(a, cow.id).flags, seen(a, cow.id).hp), 46);
    assert.equal(P.creatureHp(seen(b, cow.id).flags, seen(b, cow.id).hp), 46);
    console.log('PASS: a shot applies once on the server; both clients see hp 46.');

    // 3. Kill it: drops land exactly once, as one loot bag both can see.
    const bagsBefore = game.sim.bags.size;
    while (!cow.dead) {
      a.p.fireCooldown = 0;
      aimAtCow();
      await receipt(a, a.net.sendAction('shoot'));
      if (!cow.dead) await delay(60);
    }
    const died = a.events.find(e => e.type === 'creatureDied' && e.payload.id === cow.id);
    assert(died, 'death event');
    assert(b.events.some(e => e.type === 'creatureDied' && e.payload.id === cow.id), 'peer death event');
    assert.equal(game.sim.bags.size, bagsBefore + 1, 'exactly one bag dropped');
    const bagId = died.payload.bag;
    assert(Number.isSafeInteger(bagId));
    await until(() => seen(a, cow.id) === undefined && seen(b, cow.id) === undefined);
    console.log('PASS: both clients saw the death; exactly one loot bag dropped.');

    // 4. Loot exactly once: the first bag pickup wins, the second is refused.
    const drops = died.payload.drops;
    const before = { ...a.p.inventory };
    Object.assign(b.p.ms, { x: a.p.ms.x, z: a.p.ms.z });
    await receipt(a, a.net.sendAction('loot', {}));
    for (const [it, n] of Object.entries(drops)) {
      assert.equal(a.p.inventory[it], (before[it] ?? 0) + n, `${it} credited once`);
    }
    assert.equal(game.sim.bags.has(bagId), false, 'bag consumed');
    const late = await receipt(b, b.net.sendAction('loot', {}));
    assert.equal(late.ok, false, 'second client looted an empty bag');
    for (const [it, n] of Object.entries(drops)) assert.equal(b.p.inventory[it] ?? 0, 0, `${it} not paid twice`);
    console.log('PASS: drops paid exactly once to the first looter.');

    // 4. HUD damage direction: a creature bite names where it came from
    // (fx/fz, event JSON only) for the victim's arc. Awareness itself rides
    // the creature AI's mode bits (its own checks).
    game.sim.timeOfDay = 0.25;
    Object.assign(b.p.ms, { x: a.p.ms.x + 60, z: a.p.ms.z });
    const wx = Math.floor(a.p.ms.x) + 4, wz = Math.floor(a.p.ms.z);
    const wolf = game.sim.creatures.spawnAt('wolf', wx, wz);
    assert(wolf);
    a.p.health = 100;
    const bitten = () => a.events.find(e => e.type === 'hit' && e.payload.by === 0 && e.payload.from === 'Wolf' && e.payload.target === a.p.id);
    const end = Date.now() + 20000;
    while (!bitten() && Date.now() < end) { a.p.health = 100; await delay(50); }
    assert(bitten(), 'the wolf never bit');
    const bite = bitten().payload;
    assert(Number.isFinite(bite.fx) && Number.isFinite(bite.fz), 'creature hit names its source');
    assert(Math.hypot(bite.fx - a.p.ms.x, bite.fz - a.p.ms.z) < 4, 'source is the biting creature beside its victim');
    wolf.hp = 0; wolf.dead = true; wolf.deadUntil = game.sim.tick + 1;
    console.log('PASS: creature bites carry their source point for the damage-direction arc.');

    // 5. Death screen data: the victim's death event says where it fell and
    // how long the server holds it; the existing respawn action wakes it
    // early (the server still decides).
    Object.assign(a.p.ms, { x: a.p.ms.x + 2, z: a.p.ms.z });
    a.p.inventory = { wood: 7 }; a.p.inventoryRevision++;
    game.sim['kill'](a.p, null, 'Wolf');
    await until(() => a.events.some(e => e.type === 'death' && e.payload.id === a.p.id && e.payload.byName === 'Wolf'));
    const fellAt = a.events.filter(e => e.type === "death" && e.payload.id === a.p.id).at(-1).payload;
    assert.equal(fellAt.respawnIn, 3);
    assert(Math.hypot(fellAt.x - a.p.ms.x, fellAt.z - a.p.ms.z) < 0.01, 'death names where the victim fell');
    assert(Number.isSafeInteger(fellAt.bag), "items dropped in a bag");
    const woke = a.events.length;
    a.net.sendAction('respawn', {});
    await until(() => a.events.slice(woke).some(e => e.type === 'respawn' && e.payload.id === a.p.id));
    assert.equal(a.p.dead, false);
    console.log('PASS: death events carry the fall point and hold time; the respawn action wakes the victim early.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
