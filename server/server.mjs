// GRIT multiplayer server entry point.
//
// Usage:
//   node server/server.mjs
// Env:
//   GRIT_PORT (default 8080)      HTTP + WebSocket port
//   GRIT_SEED (default 12345)     world seed for this wipe
//   GRIT_ADMIN_TOKEN             HELLO auth token that grants admin actions
//   GRIT_MAX_PLAYERS (128)
//   GRIT_SPAWN_SPREAD (0)        ring radius (m) used to spread spawns (load tests)
//   GRIT_STATS_MS (5000)         log interval, 0 to silence
//
// Serves GET /health and GET /stats as JSON. Secrets are never logged.

import http from 'node:http';
import module from 'node:module';
import { attachWebSocket } from './ws.mjs';

// The world lane writes extensionless relative imports (Vite resolves them,
// plain Node ESM does not). Resolve those to .ts so the server can load the
// shared worldgen module directly. Our own imports keep their extensions.
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !specifier.endsWith('.ts')) {
        return nextResolve(specifier + '.ts', context);
      }
      throw err;
    }
  },
});

// Loaded AFTER the resolve hook: a static import would resolve the world
// lane's extensionless imports before registerHooks() could rewrite them.
const { GameServer } = await import('../src/net/server/GameServer.ts');

const PORT = Number(process.env.GRIT_PORT ?? process.env.PORT ?? 8080);
const SEED = Number(process.env.GRIT_SEED ?? 12345) | 0;
const ADMIN_TOKEN = process.env.GRIT_ADMIN_TOKEN ?? '';
const MAX_PLAYERS = Number(process.env.GRIT_MAX_PLAYERS ?? 128);
const SPAWN_SPREAD = Number(process.env.GRIT_SPAWN_SPREAD ?? 0);
const STATS_MS = Number(process.env.GRIT_STATS_MS ?? 5000);

// World definition: the world lane's generateWorld() is pure and DOM-free,
// so the server derives the same finite island world as every client. The
// import is optional so this server still runs on a branch without it.
let worldDefFor = null;
try {
  const wg = await import('../src/world/worldgen.ts');
  worldDefFor = (seed) => wg.generateWorld(seed);
} catch {
  console.log('[grit] worldgen not present: endless test world');
}
const worldDef = worldDefFor ? worldDefFor(SEED) : null;

const game = new GameServer({
  seed: SEED,
  adminToken: ADMIN_TOKEN,
  maxPlayers: MAX_PLAYERS,
  spawnSpread: SPAWN_SPREAD,
  worldDef,
  worldDefFor,
});

const httpServer = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/health' || url === '/stats') {
    const body = JSON.stringify({ ok: true, ...game.stats() });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(body);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('GRIT multiplayer server\n');
});

attachWebSocket(httpServer, {
  onConnection(conn) {
    const client = game.addClient({
      send: (bytes) => conn.send(bytes),
      close: (code, reason) => conn.close(code, reason),
    });
    conn.onMessage = (data) => {
      if (!game.handleMessage(client.id, data)) conn.close(1002, 'bad message');
    };
    conn.onClose = () => game.removeClient(client.id);
  },
});

const tickInterval = setInterval(() => {
  try {
    game.tick();
  } catch (err) {
    // One bad tick must not kill the server for everyone.
    console.error('[grit] tick error:', err && err.message ? err.message : err);
  }
}, 1000 / 20);

let statsTimer = null;
if (STATS_MS > 0) {
  statsTimer = setInterval(() => {
    const s = game.stats();
    if (s.players > 0) {
      console.log(
        `[grit] tick ${s.tick} players ${s.players} clients ${s.clients} ` +
        `tickMs ${s.tickMs.toFixed(2)} bytesOut ${s.bytesOutLastTick} placed ${s.placed}`,
      );
    }
  }, STATS_MS);
}

httpServer.listen(PORT, () => {
  console.log(`[grit] multiplayer server on :${PORT} seed ${SEED} maxPlayers ${MAX_PLAYERS}`);
});

function shutdown() {
  clearInterval(tickInterval);
  if (statsTimer) clearInterval(statsTimer);
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
