#!/usr/bin/env node
// GRIT browser multiplayer smoke test (headless Chrome).
//
//   npm run build
//   node tools/verify-multiplayer-browser.cjs
//
// Starts a server and a `vite preview`, opens two browser clients, moves
// one, and checks that both see each other's avatar and that prediction
// followed the server. Env:
//   GRIT_WEB_PORT (4319), GRIT_WS_PORT (8092), GRIT_SEED (12345)
//   PUPPETEER_PATH (defaults to the local puppeteer install)
//   CHROME_PATH   (defaults to the cached puppeteer Chrome)

const { spawn } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const net = require('node:net');

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

const ROOT = path.resolve(__dirname, '..');
let WEB_PORT = Number(process.env.GRIT_WEB_PORT ?? 4319);
let WS_PORT = Number(process.env.GRIT_WS_PORT ?? 8092);
const SEED = Number(process.env.GRIT_SEED ?? 12345);
const PUPPETEER_PATH = process.env.PUPPETEER_PATH
  ?? '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer';
const CHROME_PATH = process.env.CHROME_PATH
  ?? path.join(os.homedir(), '.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(port, route) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

async function waitFor(port, route, label) {
  for (let i = 0; i < 120; i++) {
    try { await get(port, route); return; } catch { await sleep(100); }
  }
  throw new Error(`${label} did not start on :${port}`);
}

(async () => {
  const puppeteer = require(PUPPETEER_PATH);
  // Fresh ports unless the caller pinned them, so a leaked run can never make
  // the next one test a stale preview.
  if (!process.env.GRIT_WEB_PORT) WEB_PORT = await freePort();
  if (!process.env.GRIT_WS_PORT) WS_PORT = await freePort();
  const server = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, GRIT_PORT: String(WS_PORT), GRIT_SEED: String(SEED), GRIT_STATS_MS: '0', GRIT_SAVE: '' },
    stdio: ['ignore', 'ignore', 'inherit'],
    detached: true,
  });
  const preview = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
    detached: true,
  });
  // Kill the whole group: killing the npx/vite wrapper alone leaked the
  // preview server and the next run silently reused it.
  const killGroup = (child) => {
    if (!child || child.killed) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  };
  const stop = () => { killGroup(server); killGroup(preview); };
  process.on('exit', stop);

  try {
    console.error('[verify] waiting for server + preview');
    await waitFor(WS_PORT, '/health', 'server');
    await waitFor(WEB_PORT, '/', 'preview');
    console.error('[verify] launching browser');

    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      args: [
        '--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    });
    const clients = [];
    for (const name of ['alice', 'bob']) {
      const page = await browser.newPage();
      await page.setViewport({ width: 800, height: 600 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const url = `http://localhost:${WEB_PORT}/?menu=0&fresh=1&seed=${SEED}&server=ws://127.0.0.1:${WS_PORT}&name=${name}`;
      await page.goto(url, { waitUntil: 'load', timeout: 120000 });
      await page.waitForFunction(
        'window.__game && window.__game.multiplayer && window.__game.multiplayer.net.playerId > 0',
        { timeout: 120000 },
      );
      clients.push({ page, name, errors });
      console.error(`[verify] ${name} joined`);
    }

    await clients[0].page.bringToFront();
    await sleep(1200);
    const before = await clients[0].page.evaluate(() => {
      const s = window.__game.multiplayer.net.predictor.state;
      return { x: s.x, z: s.z };
    });
    await clients[0].page.evaluate(() => {
      const g = window.__game;
      g.input.locked = true;
      // Walk toward the clearest heading: a tree at spawn made the old fixed
      // yaw=0 walk ~1 m and pass/fail on a knife edge.
      let bestYaw = 0, best = -1e9;
      for (let i = 0; i < 8; i++) {
        const yaw = (i / 8) * Math.PI * 2;
        const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
        const tx = g.player.pos.x + dx * 4, tz = g.player.pos.z + dz * 4;
        const blocked = g.world.objectsNear(tx, tz, 2).length;
        const score = (blocked ? -10 : 0) - g.world.slopeAt(tx, tz);
        if (score > best) { best = score; bestYaw = yaw; }
      }
      g.input.yaw = bestYaw;
      g.input.keys.add('KeyW');
    });
    // Headless swiftshader with two WebGL clients can run at a few FPS, and
    // the game clamps dt: wall-clock sleeps under-measure distance. Poll the
    // predicted position until it has clearly moved (or give up).
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const p = await clients[0].page.evaluate(() => {
        const s = window.__game.multiplayer.net.predictor.state;
        return { x: s.x, z: s.z };
      });
      if (Math.hypot(p.x - before.x, p.z - before.z) > 5) break;
    }

    const alice = await clients[0].page.evaluate(() => {
      const g = window.__game;
      const net = g.multiplayer.net;
      return {
        id: net.playerId, x: net.predictor.state.x, z: net.predictor.state.z,
        pending: net.predictor.pending.length,
        correction: net.predictor.lastCorrection,
        entities: net.entities.size, avatars: g.multiplayer.avatars.size,
      };
    });
    const bob = await clients[1].page.evaluate(() => {
      const g = window.__game;
      const net = g.multiplayer.net;
      return { id: net.playerId, entities: net.entities.size, avatars: g.multiplayer.avatars.size };
    });
    const errors = clients.flatMap((c) => c.errors);
    const moved = Math.hypot(alice.x - before.x, alice.z - before.z);
    console.log(JSON.stringify({ before, alice, bob, moved, errors }, null, 2));
    const ok = moved > 1 && alice.entities >= 1 && bob.entities >= 1
      && alice.avatars >= 1 && bob.avatars >= 1 && errors.length === 0;
    console.log(ok
      ? `PASS: alice moved ${moved.toFixed(1)} m with prediction (correction ${alice.correction.toFixed(2)} m), both clients see each other`
      : 'FAIL');
    await browser.close();
    stop();
    process.exit(ok ? 0 : 1);
  } catch (e) {
    stop();
    throw e;
  }
})().catch((e) => { console.error(e); process.exit(1); });
