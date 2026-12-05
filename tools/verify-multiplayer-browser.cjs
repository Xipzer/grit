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

const ROOT = path.resolve(__dirname, '..');
const WEB_PORT = Number(process.env.GRIT_WEB_PORT ?? 4319);
const WS_PORT = Number(process.env.GRIT_WS_PORT ?? 8092);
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
  const server = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, GRIT_PORT: String(WS_PORT), GRIT_SEED: String(SEED), GRIT_STATS_MS: '0', GRIT_SAVE: '' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const preview = spawn('npx', ['vite', 'preview', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const stop = () => { try { server.kill('SIGTERM'); } catch { /* gone */ } try { preview.kill('SIGTERM'); } catch { /* gone */ } };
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
      g.input.yaw = 0;
      g.input.keys.add('KeyW');
    });
    await sleep(2500);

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
