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
  } finally {
    for (const net of clients) net.close();
    clearInterval(clock); server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
