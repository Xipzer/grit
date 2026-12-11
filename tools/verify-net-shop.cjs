// Two production NetClients over loopback WS: a player-run trade post. Only
// the fixture seeds inventories; no production message can name a listing,
// a price, a payment or a receipt.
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
      const resume = { key: '' };
      const net = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name,
        world: game.sim.world, identity: { seed: 123, generationVersion: 2 },
        resume: { get: () => resume.key, set: (k) => { resume.key = k; } }, onEvent: e => events.push(e) });
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot && resume.key);
      return { net, events, resume, p: game.sim.players.get(net.playerId) };
    }
    const receipt = async (client, id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };

    const a = await join('Alice'), b = await join('Bob');
    a.p.inventory = { wood: 200, stone: 100 }; a.p.inventoryRevision++;
    b.p.inventory = { scrap: 20 }; b.p.inventoryRevision++;

    // 1. Raise a trade post; the founder pays its cost once.
    const raised = await receipt(a, a.net.sendAction('shop', {
      op: 'place', x: Math.floor(a.p.ms.x) + 1, z: Math.floor(a.p.ms.z),
    }));
    assert.equal(raised.ok, true);
    assert(Number.isSafeInteger(raised.postId));
    const postId = raised.postId;
    assert.equal(a.p.inventory.wood, 100);

    // 2. Only the owner lists.
    const notOwner = await receipt(b, b.net.sendAction('shop', { op: 'list', postId, item: 'wood', count: 1, price: 1 }));
    assert.equal(notOwner.ok, false);

    // 3. List: the item leaves the owner's bag into escrow.
    const listed = await receipt(a, a.net.sendAction('shop', { op: 'list', postId, item: 'wood', count: 10, price: 3 }));
    assert.equal(listed.ok, true);
    assert.equal(listed.listings.length, 1);
    const listing1 = listed.listings[0].id;
    assert.deepEqual(listed.moved, [['wood', 10]]);
    assert.equal(a.p.inventory.wood, 90);
    // Escrowed listings survive a dedicated save/restore.
    const saved = game.sim.save();
    const { Simulation } = await import('../src/net/sim/Simulation.ts');
    const restored = new Simulation(123);
    assert(restored.load(saved));
    assert(restored.shops.get(postId).listings.has(listing1));

    // 4. Browse, buy, and the server holds the scrap until collection.
    const seen = await receipt(b, b.net.sendAction('shop', { op: 'browse', postId }));
    assert.equal(seen.ok, true);
    assert(seen.listings.some(l => l.id === listing1));
    const bought = await receipt(b, b.net.sendAction('shop', { op: 'buy', postId, listingId: listing1 }));
    assert.equal(bought.ok, true);
    assert.deepEqual(bought.moved, [['wood', 10]]);
    assert.equal(bought.price, 3);
    assert.equal(b.p.inventory.scrap, 17);
    assert.equal(b.p.inventory.wood, 10);
    assert.equal(b.net.inventory.scrap, 17);
    const notCollector = await receipt(b, b.net.sendAction('shop', { op: 'collect', postId }));
    assert.equal(notCollector.ok, false);
    const collected = await receipt(a, a.net.sendAction('shop', { op: 'collect', postId }));
    assert.equal(collected.ok, true);
    assert.deepEqual(collected.moved, [['scrap', 3]]);
    assert.equal(collected.pendingScrap, 0);
    assert.equal(a.p.inventory.scrap, 3);

    // 5. Full bag: delivery is staged first, so nothing is charged and the
    // listing survives until the buyer has room.
    const second = await receipt(a, a.net.sendAction('shop', { op: 'list', postId, item: 'stone', count: 5, price: 2 }));
    const listing2 = second.listings[0].id;
    b.p.inventory = { rock: 23, scrap: 20 }; b.p.inventoryRevision++; // 24 full slots
    const full = await receipt(b, b.net.sendAction('shop', { op: 'buy', postId, listingId: listing2 }));
    assert.equal(full.ok, false);
    assert.equal(full.reason, 'Inventory full');
    assert.equal(b.p.inventory.scrap, 20);
    assert.equal(b.p.inventory.stone, undefined);
    assert(full.listings.some(l => l.id === listing2));
    b.p.inventory.rock -= 1; b.p.inventoryRevision++; // one free slot
    const filled = await receipt(b, b.net.sendAction('shop', { op: 'buy', postId, listingId: listing2 }));
    assert.equal(filled.ok, true);
    assert.equal(b.p.inventory.stone, 5);
    assert.equal(b.p.inventory.scrap, 18);

    // 6. Duplicate purchase: resending the action id pays nothing, and a
    // fresh action for the sold listing is refused.
    const after = { ...b.p.inventory };
    b.net.ws.send(encodeAction({ actionId: filled.actionId, type: 'shop',
      payload: { op: 'buy', postId, listingId: listing2 } }));
    await receipt(b, b.net.sendAction('shop', { op: 'browse', postId })); // barrier
    assert.equal(b.events.filter(e => e.type === 'action' && e.payload.actionId === filled.actionId).length, 1);
    assert.deepEqual(b.p.inventory, after);
    const gone = await receipt(b, b.net.sendAction('shop', { op: 'buy', postId, listingId: listing2 }));
    assert.equal(gone.ok, false);
    assert.equal(gone.reason, 'Listing sold or gone');
    assert.deepEqual(b.p.inventory, after);
    assert(!a.events.some(e => e.type === 'action' && e.payload.action === 'shop' && e.payload.op === 'buy'),
      'owner received a buyer receipt');

    // 7. Full server validation: a listing that could never be delivered
    // (count over the item's stack limit) is refused, and a dead trader can
    // neither list nor buy.
    a.p.inventory.rock = 30; a.p.inventoryRevision++; // rock stacks to 1
    const overstack = await receipt(a, a.net.sendAction('shop', { op: 'list', postId, item: 'rock', count: 30, price: 1 }));
    assert.equal(overstack.ok, false);
    assert.equal(overstack.reason, 'Invalid count');
    assert.equal(a.p.inventory.rock, 30);
    a.p.dead = true;
    const deadList = await receipt(a, a.net.sendAction('shop', { op: 'list', postId, item: 'stone', count: 1, price: 1 }));
    assert.equal(deadList.ok, false);
    assert.equal(deadList.reason, 'Cannot trade while dead');
    const deadBuy = await receipt(b, b.net.sendAction('shop', { op: 'buy', postId, listingId: 9999 }));
    assert.equal(deadBuy.ok, false); // b is alive, still refused: unknown listing
    a.p.dead = false;

    // 8. The last shop receipt is replayed once to a resumed session.
    const resumeKey = b.resume.key;
    assert(typeof resumeKey === 'string' && resumeKey.length > 0, 'no resume key seen');
    b.net.close();
    await delay(100);
    const events2 = [];
    const resumed = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name: 'Bob',
      world: game.sim.world, identity: { seed: 123, generationVersion: 2 },
      resume: { get: () => resumeKey, set: () => {} }, onEvent: e => events2.push(e) });
    clients.push(resumed); resumed.connect();
    await until(() => resumed.playerId && resumed.lastSnapshot);
    const replay = events2.find(e => e.type === 'action' && e.payload.action === 'shop' && e.payload.recovered);
    assert(replay, 'no shop receipt replayed on resume');
    assert.equal(replay.payload.actionId, deadBuy.actionId);
    console.log('PASS: place, list, browse, buy, held payment, full bag, duplicate purchase, validation and resume replay.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
