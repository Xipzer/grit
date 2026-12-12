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
    Object.assign(b.p.ms,{ x:x+8.1, z, y:b.p.ms.y+20 });
    const denied = await result(b,b.net.sendAction('smelt',{recipeId:'metal_fragment',batches:1,
      x,y:a.p.ms.y,z,powered:true,produced:999}));
    assert.equal(denied.ok,false); assert.equal(denied.produced,0); assert.equal(b.p.inventory.metal_ore,3);
    assert.equal(b.p.inventory.metal_fragment,undefined);
    const dup = (await import('../src/net/protocol.ts')).encodeAction({actionId:id,type:'smelt',payload:{recipeId:'metal_fragment',batches:1}});
    a.net.ws.send(dup);
    await result(a,a.net.smelt('pistol',1)); // barrier after duplicate
    assert.equal(a.p.inventory.metal_fragment,2);
    b.p.ms.x = x+8; // exactly 8 horizontal metres is in range regardless of height
    assert.equal((await result(b,b.net.smelt('metal_fragment',1))).produced,1);
    console.log('PASS: private receipts, horizontal 8 m boundary, out-of-range rejection, duplicate suppression.');
    // Two ore keep their slot after the first payment. A bulk request cannot
    // skip over that first unit's capacity failure by paying both up front.
    a.p.inventory = { rock:23, metal_ore:2 }; a.p.inventoryRevision++;
    const full = await result(a,a.net.smelt('metal_fragment',1));
    assert.equal(full.reason,'Inventory full'); assert.equal(full.produced,0);
    assert.deepEqual(a.p.inventory,{rock:23,metal_ore:2});
    assert.equal((await result(a,a.net.smelt('metal_fragment',2))).produced,0);
    assert.deepEqual(a.net.inventory,{rock:23,metal_ore:2});
    a.p.inventory = {rock:23,metal_ore:1}; a.p.inventoryRevision++;
    const fits = await result(a,a.net.smelt('metal_fragment',2));
    assert.equal(fits.produced,1); assert.deepEqual(a.net.inventory,{rock:23,metal_fragment:1});
    a.p.inventory = { rock:22, metal_ore:3, metal_fragment:499 }; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.smelt('metal_fragment',2))).produced,1);
    assert.deepEqual(a.net.inventory,{rock:22,metal_ore:2,metal_fragment:500});
    console.log('PASS: no ore lost on full bag; input slot freed by payment counts; 499/500 output stack fits exactly one.');
    a.p.inventory = { rock:22, sulfur_ore:8, sulfur:98 }; a.p.inventoryRevision++;
    const partial = await result(a,a.net.smelt('sulfur',10));
    assert.equal(partial.produced,2);
    assert.deepEqual(a.net.inventory,{rock:22,sulfur_ore:6,sulfur:100});
    const { SMELT_BATCH_LIMIT } = await import('../src/game/recipes.ts');
    a.p.inventory = { metal_ore:3 }; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.smelt('metal_fragment',SMELT_BATCH_LIMIT))).produced,3);
    assert.deepEqual(a.net.inventory,{metal_fragment:3});
    // One ore stack (100) fits in one press, and an oversized request is
    // clamped to the server's own limit: it never smelts more than that.
    a.p.inventory = { metal_ore:SMELT_BATCH_LIMIT + 40 }; a.p.inventoryRevision++;
    const big = await result(a,a.net.smelt('metal_fragment',SMELT_BATCH_LIMIT + 500));
    assert.equal(big.ok,true); assert.equal(big.produced,SMELT_BATCH_LIMIT);
    assert.equal(a.p.inventory.metal_ore,40);
    for (const bad of [0,-1,1.5,'10']) {
      assert.equal((await result(a,a.net.sendAction('smelt',{recipeId:'metal_fragment',batches:bad}))).ok,false);
    }
    assert.equal(a.p.inventory.metal_ore,40);
    console.log(`PASS: up-to-${SMELT_BATCH_LIMIT} stops at capacity or available ore; an oversized request is clamped; malformed counts are rejected.`);

    // Rollout: a client with this limit against an older server that refuses
    // anything above 10 steps down once and still smelts, with no error toast.
    const realApply = game.sim.applyAction.bind(game.sim);
    game.sim.applyAction = (pid, cmd) => {
      if (cmd.type === 'smelt' && cmd.payload?.batches > 10) {
        const p = game.sim.players.get(pid); p.ackedAction = cmd.actionId;
        game.sim.events.push({type:'action',to:pid,recipient:p,payload:{action:'smelt',actionId:cmd.actionId,
          ok:false,reason:'Choose 1 to 10 batches',produced:0,inventory:{...p.inventory}}});
        return;
      }
      realApply(pid, cmd);
    };
    try {
      a.p.inventory = { metal_ore:30 }; a.p.inventoryRevision++;
      const asked = a.net.smelt('metal_fragment',SMELT_BATCH_LIMIT);
      await until(() => a.p.inventory.metal_fragment === 10);
      await delay(200);
      assert.equal(a.p.inventory.metal_ore,20);
      assert(!a.events.some(e => e.type === 'action' && e.payload.actionId === asked),
        'the refusal the client resolved itself reached the HUD');
      assert(a.events.some(e => e.type === 'action' && e.payload.action === 'smelt' && e.payload.ok && e.payload.produced === 10));
    } finally { game.sim.applyAction = realApply; }
    console.log('PASS: against an older 10-unit server the client resends once at the server limit.');
    // Only the nearest station's server-owned state decides yield. Provision
    // a powered station in the fixture; a payload cannot set station power.
    const powered = game.sim.world.addPlaced('furnace',x+4,z,a.p.id);
    powered.powered = true;
    Object.assign(a.p.ms,{x,z});
    a.p.inventory = {sulfur_ore:4}; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.sendAction('smelt',{recipeId:'sulfur',batches:1,powered:true}))).produced,1);
    a.p.ms.x = powered.x;
    assert.equal((await result(a,a.net.smelt('sulfur',10))).produced,6);
    assert.deepEqual(a.net.inventory,{sulfur:7});
    a.p.inventory = {rock:22,sulfur_ore:4,sulfur:97}; a.p.inventoryRevision++;
    assert.equal((await result(a,a.net.smelt('sulfur',4))).produced,2);
    assert.deepEqual(a.net.inventory,{rock:22,sulfur_ore:3,sulfur:99});
    assert.equal((await result(a,a.net.smelt('sulfur',1))).produced,0);
    assert.deepEqual(a.net.inventory,{rock:22,sulfur_ore:3,sulfur:99});
    a.p.ms.x = x;
    console.log('PASS: 3 powered units produced 6 items; insufficient room for the whole two-item yield preserved ore.');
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
