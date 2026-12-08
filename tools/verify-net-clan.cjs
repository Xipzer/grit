// Two production NetClients over loopback WS: clan membership and the shared
// storage box are server-owned. Only the fixture seeds inventories; no
// production message can name a member, a box count or a receipt.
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
    let resumeKey = '';
    const resume = { get: () => resumeKey, set: k => { resumeKey = k; } };
    async function join(name, store) {
      const events = [];
      const net = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name, resume: store,
        world: game.sim.world, identity: { seed: 123, generationVersion: 2 }, onEvent: e => events.push(e) });
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot);
      return { net, events, p: game.sim.players.get(net.playerId) };
    }
    const receipt = async (client, id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };
    const names = client => client.p.clan && game.sim.members(client.p.clan).map(m => m.name).sort();

    let a = await join('Alice', resume), b = await join('Bob');
    a.p.inventory = { wood: 50, scrap: 5 }; a.p.inventoryRevision++;
    b.p.inventory = { scrap: 1 }; b.p.inventoryRevision++;

    // 1. Create: the receipt carries the roster by name.
    const created = await receipt(a, a.net.sendAction('clan', { op: 'create', name: 'Raiders' }));
    assert.equal(created.ok, true);
    assert.equal(created.clan, 'Raiders');
    assert.deepEqual(created.members, [{ id: a.p.id, name: 'Alice' }]);
    assert.deepEqual(created.storage, {});
    assert.equal(a.p.clan, 'Raiders');

    // 2. Non-member refusal: Bob can neither deposit nor read the box.
    const before = { ...b.p.inventory };
    const refused = await receipt(b, b.net.sendAction('clan', { op: 'deposit', items: { wood: 5 } }));
    assert.equal(refused.ok, false);
    assert.equal(refused.moved.length, 0);
    assert.deepEqual(b.p.inventory, before);
    assert.deepEqual(game.sim.storageOf('Raiders'), {});
    const noRead = await receipt(b, b.net.sendAction('clan', { op: 'storage' }));
    assert.equal(noRead.ok, false);

    // 3. Join via invite + accept; both members see both names.
    assert.equal((await receipt(a, a.net.sendAction('clan', { op: 'invite', target: b.p.id }))).ok, true);
    await until(() => b.events.some(e => e.type === 'clanInvite'));
    const joined = await receipt(b, b.net.sendAction('clan', { op: 'accept' }));
    assert.equal(joined.ok, true);
    assert.equal(joined.clan, 'Raiders');
    assert.deepEqual(joined.members.map(m => m.name).sort(), ['Alice', 'Bob']);
    await until(() => a.events.some(e => e.type === 'clan' && e.payload.op === 'accept'));
    assert.deepEqual(names(a), ['Alice', 'Bob']);

    // 4. Shared deposit: Alice's private receipt commits the bag and box;
    // Bob (a member) gets the box update but not her receipt.
    const deposited = await receipt(a, a.net.sendAction('clan', { op: 'deposit', items: { wood: 10 } }));
    assert.equal(deposited.ok, true);
    assert.deepEqual(deposited.moved, [['wood', 10]]);
    assert.deepEqual(deposited.storage, { wood: 10 });
    assert.equal(a.p.inventory.wood, 40);
    assert.deepEqual(a.net.inventory, a.p.inventory);
    assert.deepEqual(game.sim.storageOf('Raiders'), { wood: 10 });
    assert(!b.events.some(e => e.type === 'action' && e.payload.op === 'deposit' && e.payload.ok),
      'peer received a private clan receipt');
    await until(() => b.events.some(e => e.type === 'clan' && e.payload.op === 'storage' && e.payload.storage.wood === 10));

    // 5. Another member withdraws from the same box.
    const taken = await receipt(b, b.net.sendAction('clan', { op: 'withdraw', items: { wood: 4 } }));
    assert.equal(taken.ok, true);
    assert.deepEqual(taken.storage, { wood: 6 });
    assert.equal(b.p.inventory.wood, 4);
    const overdraw = await receipt(b, b.net.sendAction('clan', { op: 'withdraw', items: { wood: 99 } }));
    assert.equal(overdraw.ok, false);
    assert.deepEqual(game.sim.storageOf('Raiders'), { wood: 6 });

    // 6. Reconnect: membership, roster and box survive the resume window,
    // and a same-name stranger without the key inherits none of it.
    const oldId = a.p.id;
    a.net.close();
    await until(() => !game.sim.players.has(oldId));
    const stranger = await join('Alice');
    assert.equal(stranger.p.clan, null);
    a = await join('Alice', resume);
    assert.equal(a.p.clan, 'Raiders');
    assert.deepEqual(game.sim.members('Raiders').map(m => m.name).sort(), ['Alice', 'Bob']);
    assert.deepEqual(game.sim.storageOf('Raiders'), { wood: 6 });
    await until(() => a.events.some(e => e.type === 'action' && e.payload.action === 'clan' && e.payload.recovered));
    const final = await receipt(a, a.net.sendAction('clan', { op: 'withdraw', items: { wood: 6 } }));
    assert.equal(final.ok, true);
    assert.deepEqual(game.sim.storageOf('Raiders'), {});
    console.log('PASS: create, roster names, join, shared deposit/withdraw, non-member refusal and reconnect.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
