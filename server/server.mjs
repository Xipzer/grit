// xipzer · GRIT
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
//   GRIT_SAVE (data/grit-world.json)  world save; '' disables. Its seed wins over GRIT_SEED
//   GRIT_SAVE_MS (60000)         autosave interval
//
// Serves GET /health and GET /stats as JSON. Secrets are never logged.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { attachWebSocket } from './ws.mjs';

// Register the .ts resolve hook before any src/ module is linked: static
// imports would be resolved before this file's body runs, so src/ is
// loaded with dynamic import() below.
createRequire(import.meta.url)('./resolve-ts.cjs');
const { CURRENT_GENERATION, selectGeneration } = await import('../src/world/generation.ts');

const PORT = Number(process.env.GRIT_PORT ?? process.env.PORT ?? 8080);
const SEED = Number(process.env.GRIT_SEED ?? 12345) | 0;
const ADMIN_TOKEN = process.env.GRIT_ADMIN_TOKEN ?? '';
const MAX_PLAYERS = Number(process.env.GRIT_MAX_PLAYERS ?? 128);
const SPAWN_SPREAD = Number(process.env.GRIT_SPAWN_SPREAD ?? 0);
const STATS_MS = Number(process.env.GRIT_STATS_MS ?? 5000);
// World persistence: placed structures + harvested nodes survive restarts.
// Empty string disables it.
const SAVE_PATH = process.env.GRIT_SAVE ?? 'data/grit-world.json';
const SAVE_MS = Number(process.env.GRIT_SAVE_MS ?? 60000);

// The save holds the live wipe's seed (an admin wipe changes it), so it
// wins over GRIT_SEED. Delete the save file to start a fresh wipe.
let savedState = null;
if (SAVE_PATH && fs.existsSync(SAVE_PATH)) {
  savedState = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
  if (savedState?.version !== 1 || savedState.world?.version !== 1 ||
      !Number.isInteger(savedState.world.seed) || savedState.world.seed !== (savedState.world.seed | 0)) {
    throw new Error('Invalid dedicated world save. Refusing to replace it.');
  }
}
const WORLD_SEED = savedState?.world.seed ?? SEED;
// Only an absent field in a valid existing save means legacy. Never replace
// an unknown future generator's structures with a new world on shutdown.
selectGeneration(!savedState ? CURRENT_GENERATION :
  savedState.world.generationVersion === undefined ? 1 : savedState.world.generationVersion);
const { generateWorld: worldDefFor } = await import('../src/world/worldgen.ts');
const { GameServer } = await import('../src/net/server/GameServer.ts');
const worldDef = worldDefFor(WORLD_SEED);

const game = new GameServer({
  seed: WORLD_SEED,
  adminToken: ADMIN_TOKEN,
  maxPlayers: MAX_PLAYERS,
  spawnSpread: SPAWN_SPREAD,
  worldDef,
  worldDefFor,
});

function loadSave() {
  if (!savedState) return;
  if (game.sim.load(savedState)) {
    console.log(`[grit] restored ${game.sim.world.placedCount()} structures from ${SAVE_PATH}`);
  } else {
    throw new Error('Dedicated save and active world identity disagree');
  }
}

function writeSave() {
  if (!SAVE_PATH) return;
  try {
    fs.mkdirSync(path.dirname(SAVE_PATH), { recursive: true });
    const tmp = SAVE_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(game.sim.save()));
    fs.renameSync(tmp, SAVE_PATH); // atomic: never a half-written save
  } catch (err) {
    console.error(`[grit] save failed: ${err && err.message ? err.message : err}`);
  }
}

loadSave();
const saveTimer = SAVE_PATH && SAVE_MS > 0 ? setInterval(writeSave, SAVE_MS) : null;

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

httpServer.listen(PORT, process.env.GRIT_HOST, () => {
  console.log(`[grit] multiplayer server on :${httpServer.address().port} seed ${WORLD_SEED} maxPlayers ${MAX_PLAYERS}`);
});

function shutdown() {
  clearInterval(tickInterval);
  if (saveTimer) clearInterval(saveTimer);
  writeSave();
  if (statsTimer) clearInterval(statsTimer);
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
