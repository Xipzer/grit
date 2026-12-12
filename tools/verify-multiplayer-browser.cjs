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
  ?? './puppeteer.cjs';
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
    env: { ...process.env, GRIT_HOST: '127.0.0.1', GRIT_PORT: String(WS_PORT), GRIT_SEED: String(SEED), GRIT_STATS_MS: '0', GRIT_SAVE: '' },
    stdio: ['ignore', 'ignore', 'inherit'],
    detached: true,
  });
  const preview = spawn(path.join(ROOT, 'node_modules', '.bin', 'vite'), ['preview', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'], {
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
      headless: true, // house rule: never a visible window on this machine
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

    // Server-owned fauna is rendered from snapshots: both clients must draw
    // the same creature id (the world is the same, so the intersection is
    // the shared player-visible set). A backgrounded page stops rendering,
    // so bring each page forward in turn and read its persisted list.
    const faunaIds = (page) => page.evaluate(() =>
      window.__game.creatures.list().map((c) => c.id));
    let sharedBeast = '';
    let lastA = [], lastB = [];
    const faunaDeadline = Date.now() + 120000;
    while (!sharedBeast && Date.now() < faunaDeadline) {
      await clients[0].page.bringToFront();
      await sleep(800);
      lastA = await faunaIds(clients[0].page);
      await clients[1].page.bringToFront();
      await sleep(800);
      lastB = await faunaIds(clients[1].page);
      sharedBeast = lastA.find((id) => lastB.includes(id)) ?? '';
    }
    if (!sharedBeast) {
      const dbg = await Promise.all(clients.map(({ page }) => page.evaluate(() => ({
        protos: window.__game.creatures.protoCount(),
        remote: window.__game.creatures.remote,
      }))));
      throw Error(`both clients never rendered the same creature: a=${lastA} b=${lastB} ${JSON.stringify(dbg)}`);
    }
    console.error(`[verify] both clients render creature ${sharedBeast}`);

    // One shared day/night clock: the server broadcasts the phase and every
    // client shows it (Game.updateDayNight prefers net.serverTimeOfDay).
    for (const { page } of clients) {
      await page.waitForFunction(() => window.__game.multiplayer.net.serverTimeOfDay !== null,
        { polling: 100, timeout: 15000 });
    }
    const clocks = await Promise.all(clients.map(({ page }) => page.evaluate(() => ({
      server: window.__game.multiplayer.net.serverTimeOfDay,
      shown: window.__game.timeOfDay,
    }))));
    if (Math.abs(clocks[0].server - clocks[1].server) > 0.005) throw Error('clients disagree on the clock: ' + JSON.stringify(clocks));
    for (const c of clocks) {
      if (Math.abs(c.shown - c.server) > 0.02) throw Error('client clock does not follow the server: ' + JSON.stringify(c));
    }
    console.error(`[verify] both clients show the server clock ${clocks[0].server.toFixed(3)}`);

    // Idle join, then leave Bob in a menu. Confirm neutral input on a live
    // frame before simulating Chrome suspending rAF for a background tab.
    const bobPage = clients[1].page;
    await bobPage.evaluate(() => {
      const g = window.__game;
      g.menus.toggle('inv');
      g.input.keys.add('KeyW');
      g.multiplayer.net.setInput({ forward: 1, fire: true, jump: true });
    });
    await bobPage.waitForFunction(() => {
      const n = window.__game.multiplayer.net;
      return n.lastSnapshot?.ackedSeq > 0 && n.input.forward === 0 && !n.input.fire && !n.input.jump;
    }, { polling: 100 });
    const idle = await bobPage.evaluate(() => {
      window.requestAnimationFrame = () => 0;
      const n = window.__game.multiplayer.net;
      return { id: n.playerId, tick: n.serverTick, seq: n.inputSeq };
    });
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

    await clients[0].page.evaluate(() => window.__game.input.keys.delete('KeyW'));
    // Longer than both the old 600-tick input timeout and the first native
    // ping's pong deadline. A cached avatar alone cannot pass this check.
    await bobPage.waitForFunction(t => {
      const n = window.__game.multiplayer.net;
      return n.connected && n.serverTick > t + 840;
    }, { polling: 250, timeout: 120000 }, idle.tick);
    const alice = await clients[0].page.evaluate(() => {
      const g = window.__game;
      const net = g.multiplayer.net;
      return {
        id: net.playerId, connected: net.connected, x: net.predictor.state.x, z: net.predictor.state.z,
        pending: net.predictor.pending.length,
        correction: net.predictor.lastCorrection,
        entities: net.entities.size, avatars: g.multiplayer.avatars.size,
      };
    });
    const bob = await clients[1].page.evaluate(() => {
      const g = window.__game;
      const net = g.multiplayer.net;
      return { id: net.playerId, connected: net.connected, tick: net.serverTick, seq: net.inputSeq,
        entities: net.entities.size, avatars: g.multiplayer.avatars.size };
    });
    const errors = clients.flatMap((c) => c.errors);
    const moved = Math.hypot(alice.x - before.x, alice.z - before.z);
    console.log(JSON.stringify({ before, alice, bob, moved, errors }, null, 2));
    const ok = moved > 1 && alice.connected && bob.connected && bob.id === idle.id && bob.seq <= idle.seq + 1
      && alice.entities >= 1 && bob.entities >= 1
      && alice.avatars >= 1 && bob.avatars >= 1 && errors.length === 0;
    // A real close must remove both the server slot and each presentation's
    // ghosts. Server-owned fauna legitimately stays in the entity map, so
    // only remote PLAYER entities (kind 0) and avatars must clear.
    await bobPage.evaluate(() => window.__game.multiplayer.net.close());
    // Poll from Node, not with an in-page timer: a background/frozen page can
    // stop observing its own already-cleared state. The 10 s budget is unchanged.
    for (const { page, name } of clients) {
      const deadline = Date.now() + 10000;
      let st;
      do {
        st = await page.evaluate(() => {
          const m = window.__game.multiplayer;
          const peers = (m.net.lastSnapshot?.entities ?? [])
            .filter((e) => e.kind === 0 && e.id !== m.net.playerId).length;
          return { peers, a: m.avatars.size };
        });
        if (!st.peers && !st.a) break;
        await sleep(100);
      } while (Date.now() < deadline);
      if (st.peers || st.a) throw Error(`${name} view not cleared within 10 s: ${JSON.stringify(st)}`);
    }
    if (JSON.parse(await get(WS_PORT, '/health')).players !== 1) throw Error('slot not released');
    console.log(`Idle ${bob.tick - idle.tick} ticks, ${bob.seq - idle.seq} extra inputs; explicit disconnect cleaned both views`);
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
