// Two production NetClients over loopback WS: structure materials ride in
// placed snapshots. The server validates the material in the place action;
// both clients decode the same variant, and aux stays the plain type index
// so an old client still renders the right structure.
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
  const { placedTypeIndex, placedTypeAt } = await import('../src/net/placedTypes.ts');

  // Protocol roundtrip: material packs into placed flags, type stays in aux.
  {
    const snap = {
      tick: 1, ackedSeq: 2, ackedAction: 3, rafts: [],
      self: { x: 0, y: 0, z: 0, vy: 0, yaw: 0, flags: 0, health: 100, stamina: 100 },
      entities: [
        { id: 7, kind: P.ENTITY_KIND.PLACED, flags: P.placedFlags('stone'), x: 1, y: 2, z: 3, yaw: 0, hp: 45, aux: placedTypeIndex('wall') },
        { id: 8, kind: P.ENTITY_KIND.PLACED, flags: P.placedFlags('metal'), x: 1, y: 2, z: 3, yaw: 0, hp: 75, aux: placedTypeIndex('door') },
      ],
    };
    const rd = (bytes) => { const r = new P.ByteReader(bytes); r.u8(); return r; };
    const back = P.decodeSnapshot(rd(P.encodeSnapshot(snap)));
    assert.equal(P.materialFromFlags(back.entities[0].flags), 'stone');
    assert.equal(P.materialFromFlags(back.entities[1].flags), 'metal');
    assert.equal(placedTypeAt(back.entities[0].aux), 'wall');
    assert.equal(placedTypeAt(back.entities[1].aux), 'door');
    // Old client safety: aux carries no material bits.
    assert.equal(back.entities[0].aux, placedTypeIndex('wall'));
    console.log('PASS: protocol roundtrip keeps type in aux and material in flags.');
  }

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
    const seen = (client, id) => client.net.lastSnapshot?.entities.find(e => e.id === id);

    const a = await join('Alice'), b = await join('Bob');
    a.p.inventory = { stone: 500, metal_fragment: 500, wood: 500 }; a.p.inventoryRevision++;

    // 1. Stone wall: the server charges stone, both clients see stone.
    const sx = Math.floor(a.p.ms.x) + 2, sz = Math.floor(a.p.ms.z);
    assert((await receipt(a, a.net.sendAction('place', { type: 'wall', x: sx, z: sz, material: 'stone' }))).ok);
    assert.equal(a.p.inventory.stone, 400, 'stone cost paid in stone');
    assert.equal(a.p.inventory.wood, 500, 'stone did not spend wood');
    const stone = game.sim.world.placedList().find(p => p.type === 'wall' && p.x === sx && p.z === sz);
    assert(stone && stone.maxHp === 45, 'stone wall has 3x hp');
    await until(() => seen(a, stone.id) && seen(b, stone.id));
    for (const [who, c] of [['owner', a], ['peer', b]]) {
      const e = seen(c, stone.id);
      assert.equal(placedTypeAt(e.aux), 'wall', `${who} type`);
      assert.equal(P.materialFromFlags(e.flags), 'stone', `${who} material`);
      assert.equal(e.hp, 45, `${who} hp`);
    }

    // 2. Metal wall: same wire, steel variant.
    const mx = sx + 1, mz = sz;
    assert((await receipt(a, a.net.sendAction('place', { type: 'wall', x: mx, z: mz, material: 'metal' }))).ok);
    assert.equal(a.p.inventory.metal_fragment, 400);
    const metal = game.sim.world.placedList().find(p => p.type === 'wall' && p.x === mx && p.z === mz);
    assert(metal && metal.maxHp === 75, 'metal wall has 5x hp');
    await until(() => seen(a, metal.id) && seen(b, metal.id));
    for (const [who, c] of [['owner', a], ['peer', b]]) {
      const e = seen(c, metal.id);
      assert.equal(placedTypeAt(e.aux), 'wall', `${who} type`);
      assert.equal(P.materialFromFlags(e.flags), 'metal', `${who} material`);
    }

    // 3. Untrusted material: anything unknown normalizes to wood.
    const wx = sx, wz = sz + 1;
    assert((await receipt(a, a.net.sendAction('place', { type: 'wall', x: wx, z: wz, material: 'diamond' }))).ok);
    const wood = game.sim.world.placedList().find(p => p.type === 'wall' && p.x === wx && p.z === wz);
    await until(() => seen(b, wood.id));
    assert.equal(P.materialFromFlags(seen(b, wood.id).flags), 'wood');
    assert.equal(wood.maxHp, 15);
    console.log('PASS: stone and metal walls are seen by both clients; unknown material falls back to wood.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
