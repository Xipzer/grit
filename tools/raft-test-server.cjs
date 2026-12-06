// Loopback fixture only. Put new players beside a real seed-derived hull;
// production clients cannot request a spawn position, vehicle or teleport.
require('../server/resolve-ts.cjs');
const http = require('node:http');

async function listen(seed = 12345, port = 0) {
  const { GameServer } = await import('../src/net/server/GameServer.ts');
  const { worldFor } = await import('../src/world/worldgen.ts');
  const { WATER_LEVEL } = await import('../src/world/terrain.ts');
  const { raftSites } = await import('../src/game/vehicles.ts');
  const { attachWebSocket } = await import('../server/ws.mjs');
  const game = new GameServer({ seed, worldDef: worldFor(seed), worldDefFor: worldFor });
  const [site] = raftSites(seed);
  game.sim.world.spawn = () => ({ x: site.x + 1, z: site.z, y: WATER_LEVEL });
  const tickTimes = []; // short-lived test process, at most 60 s of stats
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ ...game.stats(),
    tickTimes: tickTimes.slice(-1200) })));
  attachWebSocket(server, { onConnection(socket) {
    const client = game.addClient(socket);
    socket.onMessage = (data) => {
      if (!game.handleMessage(client.id, data)) socket.close(1002, 'bad message');
    };
    socket.onClose = () => game.removeClient(client.id);
  } });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return { game, server, tick() {
    tickTimes.push(game.tick().tickMs);
    if (tickTimes.length > 1200) tickTimes.shift();
  } };
}

module.exports = { listen };
if (require.main === module) {
  listen(Number(process.env.GRIT_SEED), 0).then(({ server, tick }) => {
    process.send({ port: server.address().port });
    setInterval(tick, 50);
  });
}
