// Two production NetClients over loopback WS, container loot under server
// authority. Only the fixture seeds containers/inventories; no production
// message can supply a roll, a remainder or a bag.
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
  const { encodeAction } = await import('../src/net/protocol.ts');
  const { SimWorld } = await import('../src/net/sim/SimWorld.ts');
  const { CHUNK } = await import('../src/world/terrain.ts');
  const { radTown } = await import('../src/world/radTown.ts');
  const { diveSite } = await import('../src/world/diveSite.ts');
  const { bookForItem } = await import('../src/game/blueprints.ts');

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

  // A real generated container needs a long walk; the fixture stamps one
  // into a server chunk so the production lookup/reach path is exercised.
  let fixtures = 0;
  function fixture(type, x, z, y) {
    const list = game.sim.world.chunkObjects(Math.floor(x / CHUNK), Math.floor(z / CHUNK));
    const id = `test-fixture:${++fixtures}:${type}`;
    list.push({ id, type, x, y, z, radius: 0.5, hp: 1, maxHp: 1, scale: 1, rot: 0 });
    return id;
  }
  const sums = stacks => stacks.reduce((m, [id, n]) => { m[id] = (m[id] ?? 0) + n; return m; }, {});
  const grants = loot => sums(loot.filter(([it]) => !bookForItem(it)));

  try {
    async function join(name) {
      const events = [];
      const net = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name,
        world: game.sim.world, identity: { seed: 123, generationVersion: 2 }, onEvent: e => events.push(e) });
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot);
      return { net, events, p: game.sim.players.get(net.playerId) };
    }
    const a = await join('Alice'), b = await join('Bob');
    const receipt = async (client, id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };
    const open = (id, openedWithE = true) => a.net.sendAction('openContainer', { id, openedWithE });

    // 1. Private receipt: the opener's bag commits, the peer hears nothing.
    const sx = a.p.ms.x, sz = a.p.ms.z, sy = a.p.ms.y;
    const c1 = fixture('crate', sx + 0.5, sz, sy);
    a.p.inventory = { rock: 1 }; a.p.inventoryRevision++;
    const bobBefore = { ...b.p.inventory };
    const r1 = await receipt(a, open(c1));
    assert.equal(r1.ok, true);
    assert.equal(r1.containerId, c1);
    assert.deepEqual(sums(r1.produced), grants(r1.loot));
    assert.deepEqual(a.p.inventory, a.net.inventory);
    assert.equal(r1.depleted, r1.remaining.length === 0);
    assert(!b.events.some(e => e.type === 'action' && e.payload.actionId === r1.actionId), 'peer saw a private receipt');
    assert.deepEqual(b.p.inventory, bobBefore);
    console.log('PASS: container loot is committed once on the server and the receipt is private.');

    // 2. Full bag: nothing fits, the roll stays in the container, and a
    // later opening (after making room) recovers it exactly.
    const c2 = fixture('milcrate', sx + 0.5, sz + 0.5, sy);
    a.p.inventory = { rock: 24 }; a.p.inventoryRevision++;
    const full = await receipt(a, open(c2));
    assert.equal(full.ok, true);
    assert.deepEqual(full.produced, []);
    assert(full.remaining.length > 0);
    assert.equal(full.depleted, false);
    assert.equal(game.sim.world.isDepleted(c2), false);
    assert.deepEqual(game.sim.world.containerRemainder(c2), full.remaining);
    // Remaining stacks survive a dedicated save/restore.
    const saved = game.sim.save();
    const restored = new SimWorld(123);
    assert(restored.load(saved.world));
    assert.deepEqual(restored.containerRemainder(c2), full.remaining);
    a.p.inventory.rock -= 1; a.p.inventoryRevision++; // one free slot
    const part = await receipt(a, open(c2));
    assert(part.produced.length >= 1);
    assert.deepEqual(game.sim.world.containerRemainder(c2), part.remaining.length ? part.remaining : undefined);
    let rest = { produced: [] };
    if (part.remaining.length) {
      a.p.inventory = {}; a.p.inventoryRevision++;
      rest = await receipt(a, open(c2));
      assert.deepEqual(rest.remaining, []);
      assert.equal(rest.depleted, true);
    }
    assert.equal(game.sim.world.isDepleted(c2), true);
    assert.deepEqual(sums([...full.produced, ...part.produced, ...rest.produced]), grants(full.loot));
    console.log('PASS: full bag keeps the roll in the container; saved remainder and later recovery are exact.');

    // 3. Duplicate delivery: the same action id never pays twice, and a
    // second opening of a drained container pays nothing.
    const c3 = fixture('ammo', sx + 0.5, sz - 0.5, sy);
    a.p.inventory = {}; a.p.inventoryRevision++;
    const once = await receipt(a, open(c3));
    const after = { ...a.p.inventory };
    const receipts = () => a.events.filter(e => e.type === 'action' && e.payload.actionId === once.actionId).length;
    assert.equal(receipts(), 1);
    a.net.ws.send(encodeAction({ actionId: once.actionId, type: 'openContainer',
      payload: { id: c3, openedWithE: true } }));
    const again = await receipt(a, open(c3)); // barrier: drained now
    assert.equal(again.ok, false);
    await delay(150);
    assert.equal(receipts(), 1);
    assert.deepEqual(a.p.inventory, after);
    console.log('PASS: duplicate action id and a re-opened container never pay twice.');

    // 4. Archive manifest: the authored socket bonus is part of the server roll.
    const socket = radTown(123).sockets.find(s => s.type === 'milcrate' && s.manifest);
    assert(socket, 'seed-123 archive socket');
    const archive = game.sim.world.chunkObjects(Math.floor(socket.x / CHUNK), Math.floor(socket.z / CHUNK))
      .find(o => o.type === socket.type && o.x === socket.x && o.z === socket.z);
    assert(archive, 'archive crate generated');
    a.p.inventory = {}; a.p.inventoryRevision++;
    Object.assign(a.p.ms, { x: socket.x + 1, z: socket.z, y: game.sim.world.heightAt(socket.x, socket.z) + 0.01 });
    const ar = await receipt(a, open(archive.id));
    assert.equal(ar.ok, true);
    assert(ar.loot.some(([it, n]) => it === socket.manifest[0] && n === socket.manifest[1]), 'manifest missing');
    console.log('PASS: the archive crate pays its authored manifest from the server roll.');

    // 5. Salvage cache: a dry reach is refused without spending; diving pays
    // the guaranteed research material and scrap and drains the shared cache.
    const dive = diveSite(123);
    assert(dive, 'seed-123 dive site');
    a.p.inventory = {}; a.p.inventoryRevision++;
    Object.assign(a.p.ms, { x: dive.x, y: dive.y + 1, z: dive.z, inWater: false });
    const dry = await receipt(a, open(dive.id));
    assert.equal(dry.ok, false);
    assert.deepEqual(a.p.inventory, {});
    a.p.ms.inWater = true;
    const wet = await receipt(a, open(dive.id));
    assert.equal(wet.ok, true);
    assert(wet.loot.some(([it, n]) => it === 'fragment' && n === 8));
    assert(wet.loot.some(([it, n]) => it === 'scrap' && n === 5));
    assert.equal(wet.depleted, true);
    assert.equal(game.sim.world.isDepleted(dive.id), true);
    assert(!b.events.some(e => e.type === 'action' && e.payload.action === 'openContainer'),
      'peer received a container receipt');
    console.log('PASS: salvage needs the dive position; the cache pays its bonus and depletes once.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
