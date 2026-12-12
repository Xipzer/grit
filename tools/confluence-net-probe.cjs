// Online half of the confluence probe (diagnostic, not a battery): one real
// browser client on a loopback GameServer at the normal spawn, gathering
// with LMB and then crafting from the Q panel, the way a new player would.
//   GRIT_URL=<preview> node tools/confluence-net-probe.cjs [outDir]
require('../server/resolve-ts.cjs');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const preview = require('./preview-url.cjs');
const OUT = process.argv[2] || '/tmp/opencode/grit-confluence-net';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { GameServer } = await import('../src/net/server/GameServer.ts');
  const { worldFor } = await import('../src/world/worldgen.ts');
  const { attachWebSocket } = await import('../server/ws.mjs');
  const game = new GameServer({ seed: 123, worldDef: worldFor(123), worldDefFor: worldFor });
  const server = http.createServer((_q, r) => r.end('{}'));
  attachWebSocket(server, { onConnection(socket) {
    const c = game.addClient(socket);
    socket.onMessage = (d) => { if (!game.handleMessage(c.id, d)) socket.close(1002, 'bad'); };
    socket.onClose = () => game.removeClient(c.id);
  } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const clock = setInterval(() => game.tick(), 50);
  const browser = await puppeteer.launch({
    headless: true, // never a visible window
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const out = {};
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(preview(`?menu=0&fresh=1&seed=123&name=Ann&server=ws://127.0.0.1:${server.address().port}`));
    await page.waitForFunction('window.__game?.multiplayer?.net.lastSnapshot?.tick > 0', { polling: 100, timeout: 90000 });
    const id = await page.evaluate(() => window.__game.multiplayer.net.playerId);
    const sim = game.sim.players.get(id);
    out.spawn = { x: sim.ms.x, z: sim.ms.z };
    // Walk to the nearest tree and hold LMB on it for 8 s of real time.
    const tree = await page.evaluate(() => {
      const g = window.__game, p = g.player.pos;
      g.input.locked = true;
      const t = g.world.objectsNear(p.x, p.z, 80).filter((o) => o.hp > 0 && /tree/.test(o.type))
        .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
      return t && { x: t.x, y: t.y, z: t.z, r: t.radius * t.scale * 0.8, id: t.id };
    });
    out.tree = tree;
    const steer = () => page.evaluate((t) => {
      const g = window.__game, p = g.player.pos, T = window.__THREE, e = new T.Vector3(); g.player.eyePosition(e);
      const dx = t.x - e.x, dz = t.z - e.z, dy = t.y + t.r - e.y;
      g.input.yaw = Math.atan2(-dx, -dz); g.input.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      return Math.hypot(t.x - p.x, t.z - p.z);
    }, tree);
    await page.keyboard.down('KeyW');
    for (let i = 0; i < 200 && (await steer()) > 2.6; i++) await new Promise((r) => setTimeout(r, 50));
    await page.keyboard.up('KeyW');
    out.reachDist = +(await steer()).toFixed(2);
    await page.evaluate(() => document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0 })));
    for (let i = 0; i < 160; i++) { await steer(); await new Promise((r) => setTimeout(r, 50)); }
    await page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { button: 0 })));
    await new Promise((r) => setTimeout(r, 500));
    out.afterHarvest = await page.evaluate(() => {
      const g = window.__game;
      return { serverCounts: g.multiplayer.net.inventory, localWood: g.inventory.count('wood'),
        hotbar: g.inventory.slots.slice(0, 6) };
    });
    out.simWood = sim.inventory.wood ?? 0;
    // A new player opens Q to craft a campfire from that wood.
    await page.keyboard.press('KeyQ');
    await new Promise((r) => setTimeout(r, 300));
    out.craftPanel = await page.evaluate(() => {
      const b = document.querySelector('button[data-recipe="campfire"]');
      const row = b && b.closest('.recipe');
      return { open: window.__game.menus.open, campfireDisabled: b ? b.disabled : null,
        cost: row ? row.querySelector('.cost')?.textContent.trim() : null };
    });
    await page.screenshot({ path: path.join(OUT, 'online-craft-after-harvest.png') });
    console.log(JSON.stringify(out));
  } finally {
    clearInterval(clock);
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exit(2); });
