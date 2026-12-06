// Two production NetClients over loopback WS. Only the fixture seeds ore;
// no production message can supply an inventory, yield or furnace position.
require('../server/resolve-ts.cjs');
const assert = require('node:assert/strict');
const http = require('node:http');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  const end = Date.now() + 4000;
  while (!fn()) { if (Date.now() > end) throw Error('Timed out: ' + fn); await delay(5); }
}

(async () => {
  const { GameServer } = await import('../src/net/server/GameServer.ts');
  const { NetClient } = await import('../src/net/NetClient.ts');
  const { attachWebSocket } = await import('../server/ws.mjs');
  const { addItem } = await import('../src/net/sim/SimPlayer.ts');
  const game = new GameServer({seed:123});
  const server = http.createServer();
  attachWebSocket(server, { onConnection(socket) {
    const c = game.addClient(socket);
    socket.onMessage = b => { if (!game.handleMessage(c.id,b)) socket.close(1002,'bad message'); };
    socket.onClose = () => game.removeClient(c.id);
  }});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const clock = setInterval(() => game.tick(),50);
  const clients = [];
  try {
    async function join(name, resume) {
      const events = [];
      const net = new NetClient({url:`ws://127.0.0.1:${server.address().port}`,name,resume,
        world:game.sim.world,identity:{seed:123,generationVersion:2},onEvent:e=>events.push(e)});
      clients.push(net); net.connect();
      await until(() => net.playerId && net.lastSnapshot);
      return { net, events, p:game.sim.players.get(net.playerId) };
    }
    let key = '';
    const resume = { get:()=>key, set:k=>{ key = k; } };
    const a = await join('Alice',resume), b = await join('Bob');
    for (const c of [a,b]) addItem(c.p,'metal_ore',3);
    const x = Math.floor(a.p.ms.x) + 1, z = Math.floor(a.p.ms.z);
    addItem(a.p,'furnace',1);
    a.net.sendAction('place',{type:'furnace',x,z});
    await until(() => a.net.nearFurnace() && b.net.nearFurnace());
    const result = async (client,id) => {
      const find = () => client.events.find(e => e.type === 'action' && e.payload.actionId === id);
      await until(find); return find().payload;
    };
    const id = a.net.smelt('metal_fragment',2);
    const ok = await result(a,id);
    assert(ok.ok); assert.equal(ok.produced,2); assert.equal(a.net.inventory.metal_ore,1);
    assert.equal(a.p.inventory.metal_fragment,2); assert.equal(b.net.inventory.metal_ore,3);
    assert(!b.events.some(e => e.payload.action === 'smelt'));
    b.p.ms.y += 20; // same horizontal cell, wrong vertical level
    const denied = await result(b,b.net.sendAction('smelt',{recipeId:'metal_fragment',batches:1,
      x,y:a.p.ms.y,z,powered:true,produced:999}));
    assert.equal(denied.ok,false); assert.equal(denied.produced,0); assert.equal(b.p.inventory.metal_ore,3);
    assert.equal(b.p.inventory.metal_fragment,undefined);
    const dup = (await import('../src/net/protocol.ts')).encodeAction({actionId:id,type:'smelt',payload:{recipeId:'metal_fragment',batches:1}});
    a.net.ws.send(dup);
    await result(a,a.net.smelt('pistol',1)); // barrier after duplicate
    assert.equal(a.p.inventory.metal_fragment,2);
    console.log('PASS: two WS clients see one furnace; Alice paid 2 ore for 2 fragments; Bob received no private ack, and his out-of-range request paid nothing; retry did not reapply.');
    // 23 one-per-slot rocks and 2 ore occupy 24 slots. A partial smelt
    // needs slot 25, but consuming the last ore stack frees its own slot.
    a.p.inventory = { rock:23, metal_ore:2 }; a.p.inventoryRevision++;
    const full = await result(a,a.net.smelt('metal_fragment',1));
    assert.equal(full.reason,'Inventory full'); assert.equal(full.produced,0);
    assert.deepEqual(a.p.inventory,{rock:23,metal_ore:2});
    const fits = await result(a,a.net.smelt('metal_fragment',2));
    assert.equal(fits.produced,2); assert.deepEqual(a.net.inventory,{rock:23,metal_fragment:2});
    a.p.inventory = { rock:22, metal_ore:3, metal_fragment:99 }; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.smelt('metal_fragment',2))).reason,'Inventory full');
    assert.equal((await result(a,a.net.smelt('metal_fragment',1))).produced,1);
    assert.deepEqual(a.net.inventory,{rock:22,metal_ore:2,metal_fragment:100});
    console.log('PASS: no ore lost on full bag; input slot freed by payment counts; 99/100 output stack fits exactly one.');
    a.p.inventory = { rock:22, sulfur_ore:8, sulfur:98 }; a.p.inventoryRevision++;
    const partial = await result(a,a.net.smelt('sulfur',10,true));
    assert.equal(partial.produced,2);
    assert.deepEqual(a.net.inventory,{rock:22,sulfur_ore:6,sulfur:100});
    a.p.inventory = { metal_ore:3 }; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.smelt('metal_fragment',11,true))).ok,false);
    assert.equal((await result(a,a.net.smelt('metal_fragment',10,true))).produced,3);
    assert.deepEqual(a.net.inventory,{metal_fragment:3});
    console.log('PASS: up-to-ten stops at capacity or available ore; an oversized request is rejected.');
    // Close after the server commits but before the next event flush. Joining
    // with the same display name must not deliver the missing private result.
    a.p.inventory = { metal_ore:4 }; a.p.inventoryRevision++;
    const interrupted = a.net.smelt('metal_fragment',2);
    await until(() => a.p.ackedAction === interrupted);
    a.net.close(); await until(() => !game.sim.players.has(a.p.id));
    const stranger = await join('Alice');
    assert.equal(stranger.net.inventory.metal_fragment,undefined);
    assert(!stranger.events.some(e => e.payload.action === 'smelt'));
    const back = await join('Alice',resume);
    assert.notEqual(back.p.id, a.p.id);
    assert.deepEqual(back.net.inventory,{ metal_ore:2, metal_fragment:2 });
    const receipt = await result(back,interrupted);
    assert(receipt.recovered); assert.equal(receipt.produced,2);
    back.net.ws.send((await import('../src/net/protocol.ts')).encodeAction({actionId:interrupted,type:'smelt',
      payload:{recipeId:'metal_fragment',batches:2}}));
    const fresh = back.net.smelt('metal_fragment',1); assert(fresh > interrupted);
    assert.equal((await result(back,fresh)).produced,1);
    assert.deepEqual(back.net.inventory,{metal_ore:1,metal_fragment:3});
    console.log('PASS: reconnect restored owner inventory and last receipt on a new player ID; old action did not rerun; same-name stranger received neither.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
