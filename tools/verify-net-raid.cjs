// Two production NetClients over loopback WS: the server owns base decay and
// structure repair. Only the fixture moves hp or seeds materials; a client
// can only shoot or send the repair intent.
require('../server/resolve-ts.cjs');
const assert = require('node:assert/strict');
const http = require('node:http');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw Error('Timed out: ' + fn); await delay(5); }
}

(async () => {
  const { GameServer } = await import('../src/net/server/GameServer.ts');
  const { NetClient } = await import('../src/net/NetClient.ts');
  const { attachWebSocket } = await import('../server/ws.mjs');
  const P = await import('../src/net/protocol.ts');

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
    a.p.inventory = { wood: 400, pistol: 1, ammo_9: 40 }; a.p.inventoryRevision++;
    const x = Math.floor(a.p.ms.x) + 2, z = Math.floor(a.p.ms.z);
    Object.assign(a.p.ms, { x: x + 2, z: z + 0.5 });

    // 1. A real wall, then a real shot damages it.
    assert((await receipt(a, a.net.sendAction('place', { type: 'wall', x, z, material: 'wood' }))).ok);
    const wall = game.sim.world.placedList().find(p => p.type === 'wall' && p.x === x && p.z === z);
    assert(wall && wall.maxHp === 15);
    await until(() => seen(a, wall.id) && seen(b, wall.id));
    const aim = () => {
      const eye = a.p.ms.y + 1.62;
      const t = { x: x + 0.5, y: wall.y + 0.9, z: z + 0.5 };
      const dx = t.x - a.p.ms.x, dz = t.z - a.p.ms.z, dy = t.y - eye;
      a.p.yaw = Math.atan2(-dx, -dz);
      a.p.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      a.p.fireCooldown = 0;
    };
    aim();
    assert((await receipt(a, a.net.sendAction('shoot'))).ok);
    await until(() => wall.hp < 15 && seen(a, wall.id)?.hp === Math.round(wall.hp) && seen(b, wall.id)?.hp === Math.round(wall.hp));

    // 2. Owner repairs: cost paid once, hp restored, private receipt only.
    const woodBefore = a.p.inventory.wood;
    const damaged = wall.hp;
    const fixed = await receipt(a, a.net.sendAction('repair', { placedId: wall.id }));
    assert.equal(fixed.ok, true);
    assert(fixed.hp > damaged && fixed.hp <= fixed.maxHp);
    assert(fixed.cost.wood > 0);
    assert.equal(a.p.inventory.wood, woodBefore - fixed.cost.wood);
    assert.equal(a.net.inventory.wood, a.p.inventory.wood);
    assert(!b.events.some(e => e.type === 'action' && e.payload.action === 'repair'), 'peer saw a private receipt');
    await until(() => seen(b, wall.id)?.hp === Math.round(wall.hp));

    // 3. Refused repair: no materials, no hp change.
    const x2 = x + 1;
    assert((await receipt(a, a.net.sendAction('place', { type: 'wall', x: x2, z, material: 'wood' }))).ok);
    const wall2 = game.sim.world.placedList().find(p => p.type === 'wall' && p.x === x2 && p.z === z);
    await until(() => seen(a, wall2.id));
    wall2.hp = 1; // fixture: damaged, below the repair threshold
    a.p.inventory = {}; a.p.inventoryRevision++;
    const denied = await receipt(a, a.net.sendAction('repair', { placedId: wall2.id }));
    assert.equal(denied.ok, false);
    assert.match(String(denied.reason), /^Need /);
    assert.equal(wall2.hp, 1);
    const far = { ...a.p.ms };
    Object.assign(a.p.ms, { x: x + 40, z });
    const outOfReach = await receipt(a, a.net.sendAction('repair', { placedId: wall2.id }));
    assert.equal(outOfReach.ok, false);
    Object.assign(a.p.ms, far);

    // 4. Decay is server-owned: a nearly gone wall disappears for both
    // clients and the destruction is announced.
    wall2.hp = 0.004;
    await until(() => seen(a, wall2.id) === undefined && seen(b, wall2.id) === undefined, 10000);
    assert.equal(game.sim.world.placedById(wall2.id), undefined);
    for (const c of [a, b]) {
      assert(c.events.some(e => e.type === 'structureHit' && e.payload.id === wall2.id && e.payload.decay === true));
    }
    console.log('PASS: shot damage, paid repair, private receipt, refused repair and server decay.');

    // 5. Door raid loop: the lock is server-owned and throttles wrong codes.
    a.p.inventory = { door: 2 }; a.p.inventoryRevision++;
    const dx = x + 3, dz = z;
    assert((await receipt(a, a.net.sendAction('place', { type: 'door', x: dx, z: dz }))).ok);
    const door = game.sim.world.placedList().find(q => q.type === 'door' && q.x === dx && q.z === dz);
    assert(door);
    const locked = await receipt(a, a.net.sendAction('door', { op: 'lock', placedId: door.id, code: '4321' }));
    assert.equal(locked.ok, true);
    assert.equal(locked.locked, true);
    assert(!JSON.stringify(locked).includes('4321'), 'receipt leaked the code');
    Object.assign(b.p.ms, { x: dx + 0.5, y: game.sim.world.heightAt(dx + 0.5, dz), z: dz - 3 });
    await until(() => seen(b, door.id) && P.doorStateFromFlags(seen(b, door.id).flags).locked);

    const wrong = [];
    for (let i = 0; i < 3; i++) {
      wrong.push(await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '1111' })));
    }
    assert(wrong.every(q => !q.ok && q.reason === 'Wrong code'));
    const throttled = await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '1111' }));
    assert.equal(throttled.ok, false);
    assert.match(String(throttled.reason), /^Too many attempts/);
    // Even the right code waits out the lockout.
    const early = await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '4321' }));
    assert.match(String(early.reason), /^Too many attempts/);
    for (let i = 0; i < 105; i++) game.tick(); // 5 s lockout
    const opened = await receipt(b, b.net.sendAction('door', { op: 'open', placedId: door.id, code: '4321' }));
    assert.equal(opened.ok, true);
    assert.equal(opened.open, true);
    await until(() => P.doorStateFromFlags(seen(a, door.id)?.flags ?? 0).open);
    assert(!JSON.stringify([...a.events, ...b.events]).includes('4321'), 'the code leaked to a client');
    console.log('PASS: locked door throttles wrong codes and its open state reaches both clients.');

    // 6. Raid damage to a locked door: close it, shoot it down, both clients
    // lose it and the peer hears the structure hit.
    assert((await receipt(a, a.net.sendAction('door', { op: 'close', placedId: door.id }))).open === false);
    a.p.inventory.pistol = 1; a.p.inventory.ammo_9 = 40; a.p.inventoryRevision++;
    Object.assign(a.p.ms, { x: dx + 0.5, y: game.sim.world.heightAt(dx + 0.5, dz - 3), z: dz - 3 });
    const eye = a.p.ms.y + 1.62;
    a.p.yaw = Math.PI; // the door is 3 m south (-z) of the shooter... forward is +z
    a.p.pitch = Math.atan2((door.y + 0.9) - eye, 3);
    for (let i = 0; i < 5 && game.sim.world.placedById(door.id); i++) {
      a.p.fireCooldown = 0;
      assert((await receipt(a, a.net.sendAction('shoot'))).ok);
      await delay(60);
    }
    await until(() => seen(a, door.id) === undefined && seen(b, door.id) === undefined);
    assert.equal(game.sim.world.placedById(door.id), undefined);
    assert(b.events.some(e => e.type === 'structureHit' && e.payload.id === door.id && e.payload.destroyed === true));
    console.log('PASS: a raider can shoot a locked door down; both clients see it gone.');

    // 7. Raid damage to a box: a shot smashes a loot container open through
    // the server transaction. The receipt is private to the shooter.
    let box = null;
    const cx = Math.floor(a.p.ms.x / 64), cz = Math.floor(a.p.ms.z / 64);
    for (let i = -2; i <= 2 && !box; i++) {
      for (let j = -2; j <= 2 && !box; j++) {
        box = game.sim.world.chunkObjects(cx + i, cz + j).find(o => o.type === 'barrel' || o.type === 'crate') ?? null;
      }
    }
    assert(box, 'no loot container found near the raid test');
    Object.assign(a.p.ms, { x: box.x + 1.5, y: box.y, z: box.z });
    const boxEye = a.p.ms.y + 1.62;
    const t = { x: box.x, y: box.y + 1, z: box.z };
    a.p.yaw = Math.atan2(-(t.x - a.p.ms.x), -(t.z - a.p.ms.z));
    a.p.pitch = Math.atan2(t.y - boxEye, Math.hypot(t.x - a.p.ms.x, t.z - a.p.ms.z));
    a.p.fireCooldown = 0;
    assert((await receipt(a, a.net.sendAction('shoot'))).ok);
    await until(() => a.p.lastContainer && a.p.lastContainer.containerId === box.id);
    assert.equal(a.p.lastContainer.ok, true);
    assert(Array.isArray(a.p.lastContainer.loot) && a.p.lastContainer.loot.length > 0);
    const inv = a.p.lastContainer.inventory;
    const gained = a.p.lastContainer.produced.every(([it, n]) => (inv[it] ?? 0) >= n)
      && JSON.stringify(inv) === JSON.stringify(a.p.inventory);
    assert(gained, `receipt items not in the bag: ${JSON.stringify({
      produced: a.p.lastContainer.produced, receipt: inv, bag: a.p.inventory })}`);
    assert(!b.events.some(e => e.type === 'action' && e.payload.action === 'openContainer'),
      'peer saw the private container receipt');
    console.log('PASS: a shot smashes a box open with a private server receipt.');
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
