// Two production NetClients over loopback WS: the server owns inventory
// counts and crafting. The client only sends intents; a forged or over-cost
// request is refused with no state change, and each client's mirror changes
// only from its own receipt. Drops and storage boxes go through the same
// inventory action and are checked against both sides' real counts.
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

    // 8. Dropping: the server takes the items out of the bag and puts them
    // in a loot bag in front of the player; later drops join the same bag;
    // forged drops change nothing; E (harvest) picks the bag back up.
    const al = back;
    const intent = async (who, op, payload) => receipt(who, who.net.inventoryIntent(op, payload));
    al.p.inventory = { wood: 50, stone: 30 }; al.p.inventoryRevision++;
    await until(() => al.net.inventory.wood === 50);
    const d1 = await intent(al, 'drop', { item: 'wood', count: 20 });
    assert.equal(d1.ok, true, d1.reason);
    assert.deepEqual(d1.dropped, ['wood', 20]);
    assert.equal(al.p.inventory.wood, 30);
    assert.equal(al.net.inventory.wood, 30, 'mirror follows the drop receipt');
    const bag = game.sim.bags.get(d1.bag);
    assert(bag, 'drop made a loot bag');
    assert.equal(bag.items.wood, 20);
    assert(Math.hypot(bag.x - al.p.ms.x, bag.z - al.p.ms.z) < 1.5, 'bag lands in front of the player');
    const d2 = await intent(al, 'drop', { item: 'stone', count: 5 });
    assert.equal(d2.bag, d1.bag, 'a second drop joins the same bag');
    assert.equal(game.sim.bags.get(d1.bag).items.stone, 5);
    for (const [payload, why] of [
      [{ item: 'wood', count: 999 }, 'Not enough items'],
      [{ item: 'dragon_egg', count: 1 }, 'Unknown item'],
      [{ item: 'wood', count: 0 }, 'Bad count'],
      [{ item: 'wood', count: 1.5 }, 'Bad count'],
    ]) {
      const r = await intent(al, 'drop', payload);
      assert.equal(r.ok, false, JSON.stringify(payload));
      assert.equal(r.reason, why);
    }
    assert.deepEqual(al.p.inventory, { wood: 30, stone: 25 }, 'a refused drop changed the bag');
    al.net.sendAction('harvest', {});
    await until(() => !game.sim.bags.has(d1.bag));
    assert.deepEqual(al.p.inventory, { wood: 50, stone: 30 }, 'picking the bag up returns every item');
    console.log('PASS: drop removes server counts into a loot bag (merged, forged drops refused) and E picks it back up.');

    // 9. Storage box: every move is checked against both sides' real
    // counts and slots; totals are conserved; reach and identity enforced.
    const bx = Math.floor(al.p.ms.x) + 1, bz = Math.floor(al.p.ms.z);
    const box = game.sim.world.addPlaced('storage_box', bx, bz, al.p.id);
    const total = (id) => (al.p.inventory[id] ?? 0) + (box.extra?.items?.[id] ?? 0) + (b.p.inventory[id] ?? 0);
    const t0 = { wood: total('wood'), stone: total('stone') };
    const view = await intent(al, 'boxView', { box: box.id });
    assert.equal(view.ok, true, view.reason);
    assert.deepEqual(view.box, { id: box.id, items: {}, label: '' });
    const put = await intent(al, 'boxPut', { box: box.id, item: 'wood', count: 30 });
    assert.equal(put.ok, true, put.reason);
    assert.deepEqual(put.moved, [['wood', 30]]);
    assert.equal(al.p.inventory.wood, 20);
    assert.deepEqual(put.box.items, { wood: 30 }, 'receipt carries the box contents');
    assert.equal(al.net.inventory.wood, 20, 'mirror follows the deposit');
    for (const [op, payload, why] of [
      ['boxPut', { box: box.id, item: 'wood', count: 999 }, 'Not enough items'],
      ['boxPut', { box: box.id, item: 'dragon_egg', count: 1 }, 'Unknown item'],
      ['boxTake', { box: box.id, item: 'wood', count: 31 }, 'Not in the box'],
      ['boxTake', { box: 99999, item: 'wood', count: 1 }, 'No storage box'],
      ['boxPutAll', { box: box.id, items: { scrap: 5 } }, 'Nothing to deposit'],
      ['boxPutAll', { box: box.id, items: { wood: -3 } }, 'Bad stack list'],
    ]) {
      const r = await intent(al, op, payload);
      assert.equal(r.ok, false, `${op} ${JSON.stringify(payload)}`);
      assert.equal(r.reason, why);
    }
    const take = await intent(al, 'boxTake', { box: box.id, item: 'wood', count: 10 });
    assert.equal(take.ok, true);
    assert.equal(al.p.inventory.wood, 30);
    assert.deepEqual(box.extra.items, { wood: 20 });
    const putAll = await intent(al, 'boxPutAll', { box: box.id, items: { wood: 30, stone: 30 } });
    assert.equal(putAll.ok, true, putAll.reason);
    assert.deepEqual(al.p.inventory, {}, 'deposit all moved the named stacks');
    assert.deepEqual(box.extra.items, { wood: 50, stone: 30 });
    // Another player may use the (unlocked) box and sees the same contents.
    b.p.ms.x = al.p.ms.x + 20; b.p.ms.z = al.p.ms.z;
    const bobView = await intent(b, 'boxView', { box: box.id });
    assert.equal(bobView.reason, 'Too far from the box', 'reach is enforced per player');
    b.p.ms.x = al.p.ms.x; b.p.ms.z = al.p.ms.z;
    const bobTake = await intent(b, 'boxTake', { box: box.id, item: 'stone', count: 10 });
    assert.equal(bobTake.ok, true, bobTake.reason);
    assert.deepEqual(bobTake.box.items, { wood: 50, stone: 20 });
    const lootAll = await intent(al, 'boxTakeAll', { box: box.id });
    assert.equal(lootAll.ok, true, lootAll.reason);
    assert.deepEqual(box.extra.items, {});
    assert.deepEqual(al.p.inventory, { wood: 50, stone: 20 });
    assert.deepEqual({ wood: total('wood'), stone: total('stone') }, t0, 'box moves conserve totals');
    // Capacity is a slot question: 18 full stone stacks leave no room.
    box.extra.items = { stone: 1800 };
    const full = await intent(al, 'boxPut', { box: box.id, item: 'wood', count: 1 });
    assert.equal(full.ok, false);
    assert.equal(full.reason, 'Box is full');
    // Loot all into a nearly full bag takes only what fits.
    al.p.inventory = { stone: 2350 }; al.p.inventoryRevision++; // 23.5 of 24 slots
    const partial = await intent(al, 'boxTakeAll', { box: box.id });
    assert.equal(partial.ok, true);
    assert.equal(al.p.inventory.stone, 2400, 'loot all filled the bag exactly');
    assert.equal(box.extra.items.stone, 1750, 'the rest stays in the box');
    // Out of reach: refused before anything moves.
    al.p.ms.x += 10;
    const far = await intent(al, 'boxTake', { box: box.id, item: 'stone', count: 1 });
    assert.equal(far.ok, false);
    assert.equal(far.reason, 'Too far from the box');
    assert.equal(box.extra.items.stone, 1750);
    // Box contents persist with the world save.
    const saved = game.sim.world.serialize().placed.find(p => p.id === box.id);
    assert.deepEqual(saved.extra.items, { stone: 1750 }, 'box contents are saved with the world');
    console.log('PASS: storage box put/take/deposit all/loot all are server-checked (counts, slots, reach, forged stacks), conserve totals and persist.');

    // 10. Box names and quiet looks. Only the owner names a box; the label
    // is cleaned on the server, rides every box receipt, persists, and an
    // empty label clears it. A look (boxView, which the crosshair preview
    // polls) never displaces the last real action reconnect replays.
    al.p.ms.x -= 10;
    const named = await intent(al, 'boxLabel', { box: box.id, label: '  Base <loot>   "stash"  ' });
    assert.equal(named.ok, true, named.reason);
    assert.equal(named.box.label, 'Base loot stash', 'label sanitised on the server');
    assert.equal(box.extra.label, 'Base loot stash');
    const long = await intent(al, 'boxLabel', { box: box.id, label: 'x'.repeat(40) });
    assert.equal(long.box.label.length, 24, 'label capped at 24 characters');
    for (const [payload, why] of [
      [{ box: box.id, label: 42 }, 'Bad label'],
      [{ box: box.id, label: 'y'.repeat(500) }, 'Bad label'],
    ]) {
      const r = await intent(al, 'boxLabel', payload);
      assert.equal(r.ok, false);
      assert.equal(r.reason, why);
    }
    assert.equal(box.extra.label, 'x'.repeat(24), 'a refused rename changed the label');
    const bobName = await intent(b, 'boxLabel', { box: box.id, label: 'mine now' });
    assert.equal(bobName.ok, false);
    assert.equal(bobName.reason, 'Only the owner can rename this box');
    assert.equal(box.extra.label, 'x'.repeat(24));
    const bobSees = await intent(b, 'boxView', { box: box.id });
    assert.equal(bobSees.box.label, 'x'.repeat(24), 'every user of the box sees its label');
    await intent(al, 'boxLabel', { box: box.id, label: 'Ore' });
    assert.equal(game.sim.world.serialize().placed.find(p => p.id === box.id).extra.label, 'Ore', 'label saved with the world');
    const lastReal = await intent(al, 'drop', { item: 'stone', count: 1 });
    const look = await intent(al, 'boxView', { box: box.id });
    assert.equal(look.ok, true);
    assert.equal(al.p.lastInventoryAction.actionId, lastReal.actionId, 'a look does not replace the last real action');
    const cleared = await intent(al, 'boxLabel', { box: box.id, label: '   ' });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.box.label, '');
    assert.equal('label' in box.extra, false, 'an empty label clears it');
    // The client throttle for those looks: once per 1.5 s per box, and
    // only the looks themselves are silenced.
    const { BoxPeeks, sanitizeBoxLabel, boxPreview } = await import('../src/game/storageBox.ts');
    const peeks = new BoxPeeks();
    assert.deepEqual([peeks.due(1, 0), peeks.due(1, 1000), peeks.due(2, 1000), peeks.due(1, 1600)], [true, false, true, true]);
    peeks.track(55);
    assert.deepEqual([peeks.settle(55), peeks.settle(55), peeks.settle(56)], [true, false, false]);
    assert.equal(sanitizeBoxLabel('a\u0007b\n\tc'), 'ab c');
    const pv = boxPreview({ stone: 1800, wood: 10 });
    assert.deepEqual([pv.used, pv.full, pv.items[0]], [18, true, ['stone', 1800]], 'preview counts packed slots');
    console.log('PASS: box names are owner-only, sanitised, capped, persisted and seen by every user; looks keep reconnect recovery and are throttled.');
    console.log('PASS: two clients craft independently, mirrors follow own acks, forged/over-cost refused, bench gate enforced, duplicate suppressed, intents validated without item creation.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
