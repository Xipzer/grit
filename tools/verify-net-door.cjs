// Two production NetClients over loopback WS: owner code locks on doors.
// The server owns the code and the open state; receipts carry only
// locked/open, and an opened or destroyed door stops blocking movement.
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
  const { createMoveState, stepMovement, PLAYER_HEIGHT } = await import('../src/game/movement.ts');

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
    // Walk straight through the door cell along +z with the server's own step.
    const walkThrough = (x, z) => {
      const s = createMoveState(x + 0.5, game.sim.world.heightAt(x + 0.5, z - 1), z - 1);
      for (let i = 0; i < 120; i++) {
        stepMovement(s, { yaw: Math.PI, forward: 1, strafe: 0, jump: false, sprint: false }, game.sim.world, 1 / 60, 100);
      }
      return s.z;
    };

    const a = await join('Alice'), b = await join('Bob');
    // Fixture: a loaded pistol for the shooter (new players only start with a rock).
    b.p.inventory.pistol = 1; b.p.inventory.ammo_9 = 40; b.p.inventoryRevision++;
    const x = Math.floor(a.p.ms.x) + 1, z = Math.floor(a.p.ms.z);
    a.p.inventory.door = 1; a.p.inventoryRevision++;

    // 1. Raise a real door through the production place action.
    assert((await receipt(a, a.net.sendAction('place', { type: 'door', x, z }))).ok);
    const door = game.sim.world.placedList().find(p => p.type === 'door' && p.x === x && p.z === z);
    assert(door, 'door placed');
    const doorway = (x, z) => game.sim.world.placedById(door.id);

    // 2. Only the owner locks; the code never appears in any receipt.
    const notOwner = await receipt(b, b.net.sendAction('door', { op: 'lock', placedId: door.id, code: '2468' }));
    assert.equal(notOwner.ok, false);
    assert.equal(notOwner.locked, false);
    const locked = await receipt(a, a.net.sendAction('door', { op: 'lock', placedId: door.id, code: '2468' }));
    assert.equal(locked.ok, true);
    assert.equal(locked.locked, true);
    assert.equal(locked.open, false);
    assert(!('code' in locked), 'receipt leaked the code');
    assert(!JSON.stringify([...a.events, ...b.events]).includes('2468'), 'code leaked into an event');

    // 3. A locked door blocks the walk.
    assert(walkThrough(x, z) < z, 'locked door did not block');

    // 4. Wrong code is refused and leaves it closed.
    const wrong = await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '1111' }));
    assert.equal(wrong.ok, false);
    assert.equal(wrong.reason, 'Wrong code');
    assert.equal(wrong.open, false);
    assert(walkThrough(x, z) < z, 'wrong code opened the door');

    // 5. The right code opens it, and the walk passes the cell.
    const opened = await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '2468' }));
    assert.equal(opened.ok, true);
    assert.equal(opened.open, true);
    assert(walkThrough(x, z) > z + 1, 'open door still blocked');

    // 6. Open state is durable: a server world save/load round trip keeps the
    //    door open (and non-blocking) instead of silently re-closing it.
    assert((await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '2468' }))).open === true);
    const saved = game.sim.world.serialize();
    const openEntry = saved.placed.find((p) => p.id === door.id);
    assert.equal(openEntry?.extra?.open, true, 'open state missing from the server save');
    game.sim.world.load(saved);
    assert.equal(doorway(x, z)?.extra?.open, true, 'open state lost on server reload');
    assert(walkThrough(x, z) > z + 1, 'reloaded open door still blocked');
    // Closing it again blocks the walk.
    assert((await receipt(b, b.net.sendAction('door', { op: 'close', placedId: door.id }))).open === false);
    assert(walkThrough(x, z) < z, 'closed door did not block again');

    // 7. Destroy bypass: close it, shoot it down, and the way is clear.
    assert((await receipt(b, b.net.sendAction('door', { op: 'close', placedId: door.id }))).open === false);
    Object.assign(b.p.ms, { x: x + 0.5, y: game.sim.world.heightAt(x + 0.5, z - 3), z: z - 3 });
    Object.assign(a.p.ms, { x: x + 20, y: a.p.ms.y, z });
    const eyeY = b.p.ms.y + 1.62;
    b.p.yaw = Math.PI;
    b.p.pitch = Math.atan2((doorway(x, z).y + 0.9) - eyeY, 3.5);
    assert((await receipt(b, b.net.sendAction('shoot'))).ok);
    await until(() => !doorway(x, z));
    assert(walkThrough(x, z) > z + 1, 'destroyed door still blocked');
    // Raid-visible damage: the owner hears the structure hit.
    await until(() => a.events.some(e => e.type === 'structureHit' && e.payload.id === door.id && e.payload.destroyed));
    console.log('PASS: owner lock, wrong-code refusal, right-code open, open-state reload, close and destroy bypass.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
