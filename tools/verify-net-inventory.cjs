// Two production NetClients over loopback WS: the server owns inventory
// counts and crafting. The client only sends intents; a forged or over-cost
// request is refused with no state change, and each client's mirror changes
// only from its own receipt.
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
  const { addItem } = await import('../src/net/sim/SimPlayer.ts');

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
    async function join(name, store) {
      const events = [];
      const net = new NetClient({ url: `ws://127.0.0.1:${server.address().port}`, name, resume: store,
        world: game.sim.world, identity: { seed: 123, generationVersion: 2 }, onEvent: e => events.push(e) });
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot);
      await until(() => Object.keys(net.inventory).length > 0); // first authoritative bag
      return { net, events, p: game.sim.players.get(net.playerId) };
    }
    const receipt = async (client, id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };

    let resumeKey = '';
    const resume = { get: () => resumeKey, set: k => { resumeKey = k; } };
    const a = await join('Alice', resume), b = await join('Bob');
    a.p.inventory = { wood: 500, stone: 200, cloth: 20 }; a.p.inventoryRevision++;
    b.p.inventory = { wood: 400 }; b.p.inventoryRevision++;

    // 1. Both clients craft the same recipe; each mirror changes only from
    // its own receipt (checked before the ack arrives).
    const aMirror = { ...a.net.inventory };
    const aId = a.net.craft('spear');
    assert.deepEqual(a.net.inventory, aMirror, 'client inventory changed before the ack');
    const aDone = await receipt(a, aId);
    assert.equal(aDone.ok, true);
    assert.deepEqual(aDone.produced, { spear: 1 });
    assert.equal(a.net.inventory.wood, 200);
    assert.equal(a.net.inventory.spear, 1);
    assert.equal(b.net.inventory.spear, undefined, 'peer mirror changed by another player');

    const bId = b.net.craft('spear');
    const bDone = await receipt(b, bId);
    assert.equal(bDone.ok, true);
    assert.equal(b.net.inventory.wood, 100);
    assert.equal(b.net.inventory.spear, 1);
    assert.equal(a.net.inventory.wood, 200, 'one player craft changed the other');

    // 2. Over-cost request: refused, bag unchanged.
    const poor = await receipt(b, b.net.craft('spear'));
    assert.equal(poor.ok, false);
    assert.equal(poor.reason, 'Not enough materials');
    assert.deepEqual(poor.produced, {});
    assert.equal(b.p.inventory.wood, 100);
    assert.equal(b.p.inventory.spear, 1);

    // 3. Forged recipe: unknown id and a smelt recipe are both refused.
    for (const forged of ['dragon_egg', 'metal_fragment']) {
      const r = await receipt(a, a.net.craft(forged));
      assert.equal(r.ok, false, forged);
      assert.deepEqual(r.produced, {});
    }
    assert.equal(a.p.inventory.spear, 1);

    // 4. Workbench gate: a tier-1 recipe needs a server-side workbench.
    a.p.inventory.wood = 50; a.p.inventory.metal_fragment = 10; a.p.inventoryRevision++;
    const noBench = await receipt(a, a.net.craft('wire'));
    assert.equal(noBench.ok, false);
    assert.equal(noBench.reason, 'Needs Workbench 1');
    assert.equal(a.p.inventory.wire, undefined);
    const x = Math.floor(a.p.ms.x) + 1, z = Math.floor(a.p.ms.z);
    game.sim.world.addPlaced('workbench1', x, z, a.p.id);
    await delay(60);
    const withBench = await receipt(a, a.net.craft('wire'));
    assert.equal(withBench.ok, true);
    assert.equal(a.p.inventory.wire, 1);

    // 5. Duplicate delivery never crafts twice.
    const dupBefore = { ...a.p.inventory };
    a.net.ws.send(encodeAction({ actionId: withBench.actionId, type: 'craft', payload: { recipeId: 'wire', count: 1 } }));
    await receipt(a, a.net.craft('wire')); // ordered barrier
    assert.equal(a.p.inventory.wire, (dupBefore.wire ?? 0) + 1, 'duplicate crafted twice');

    // 6. Inventory intents: validated against the server's counts, and none
    // of them can create an item.
    addItem(a.p, 'hide_vest', 1);
    const counts = { ...a.p.inventory };
    assert.equal((await receipt(a, a.net.inventoryIntent('split', { item: 'wood', count: 10 }))).ok, true);
    assert.equal((await receipt(a, a.net.inventoryIntent('split', { item: 'wood', count: 99999 }))).ok, false);
    assert.equal((await receipt(a, a.net.inventoryIntent('split', { item: 'dragon_egg', count: 1 }))).ok, false);
    assert.equal((await receipt(a, a.net.inventoryIntent('move', { from: 0, to: 3 }))).ok, true);
    assert.equal((await receipt(a, a.net.inventoryIntent('move', { from: 0, to: 99 }))).ok, false);
    assert.equal((await receipt(a, a.net.inventoryIntent('merge', { from: 1, to: 2, item: 'wood' }))).ok, true);
    const eq = await receipt(a, a.net.inventoryIntent('equip', { item: 'hide_vest' }));
    assert.equal(eq.ok, true);
    assert.equal(eq.equippedArmour, 'hide_vest');
    const off = await receipt(a, a.net.inventoryIntent('equip', { item: 'hide_vest' }));
    assert.equal(off.equippedArmour, null);
    assert.deepEqual(a.p.inventory, counts, 'an inventory intent changed counts');

    // 7. Reconnect restores the authoritative bag and the worn armour, and
    // replays the last intent receipt without re-applying it.
    const worn = await receipt(a, a.net.inventoryIntent('equip', { item: 'hide_vest' }));
    assert.equal(worn.equippedArmour, 'hide_vest');
    const bagBefore = { ...a.p.inventory };
    const oldId = a.p.id;
    a.net.close(); await until(() => !game.sim.players.has(oldId));
    const back = await join('Alice', resume);
    assert.equal(back.p.equippedArmour, 'hide_vest');
    assert.deepEqual(back.p.inventory, bagBefore);
    const recovered = back.events.find(e => e.type === 'action' && e.payload.recovered);
    assert(recovered);
    assert.equal(recovered.payload.action, 'inventory');
    console.log('PASS: reconnect restores the bag and worn armour without replaying the intent.');
    console.log('PASS: two clients craft independently, mirrors follow own acks, forged/over-cost refused, bench gate enforced, duplicate suppressed, intents validated without item creation.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
