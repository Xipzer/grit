// Matched remote-avatar locomotion captures (walk / run / jump) from a second
// client's side view. Runs against the current build; works before or after the
// gait change. Usage: node tools/remote-locomotion-shots.cjs [outDir]
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { listen } = require('./raft-test-server.cjs');

const OUT = process.argv[2] || '/tmp/opencode/grit-remote-locomotion';
const DT = 0.05;
const SEED = 12345;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const root = path.resolve(__dirname, '..');
  const { preview } = await import('vite');
  const web = await preview({ root, build: { outDir: process.env.GRIT_DIST || 'dist' }, preview: { host: '127.0.0.1', port: 0 } });
  let browser, server;
  try {
    require('../server/resolve-ts.cjs');
    const { terrainHeight, WATER_LEVEL } = await import('../src/world/terrain.ts');
    let spot = null;
    for (let r = 8; r < 500 && !spot; r += 8) for (let a = 0; a < 24 && !spot; a++) {
      const x = Math.cos(a / 24 * Math.PI * 2) * r, z = Math.sin(a / 24 * Math.PI * 2) * r;
      const h = terrainHeight(x, z, SEED);
      if (h < WATER_LEVEL + 2 || h > WATER_LEVEL + 24) continue;
      let ok = true;
      for (let d = 2; d <= 32 && ok; d += 2) {
        for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
          const nh = terrainHeight(x + dx, z + dz, SEED);
          if (nh < WATER_LEVEL + 1 || Math.abs(nh - h) > 2.4) { ok = false; break; }
        }
      }
      if (ok) spot = { x, z, h };
    }
    if (!spot) throw Error('no dry flat area');
    const fixture = await listen(SEED); server = fixture.server;
    fixture.game.sim.world.spawn = () => ({ x: spot.x, z: spot.z, y: spot.h });

    const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || path.join(os.homedir(), '.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome'),
      args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio'],
    });
    const errors = [], tabs = [];
    for (const name of ['alice', 'bob']) {
      const tab = await browser.newPage(); tabs.push(tab);
      tab.on('pageerror', e => errors.push(e.message));
      await tab.setViewport({ width: 720, height: 540 });
      await tab.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
      const addr = `ws://127.0.0.1:${server.address().port}`;
      await tab.goto(`http://127.0.0.1:${web.httpServer.address().port}/?menu=0&fresh=1&seed=${SEED}&name=${name}&server=${addr}`);
      await tab.waitForFunction(() => window.__game?.multiplayer?.net.playerId > 0, { polling: 50, timeout: 120000 });
      await tab.evaluate(() => { const g = window.__game; g.input.locked = true; g.creatures.setEnabled(false); });
    }
    const [alice, bob] = tabs;
    await alice.evaluate(() => {
      const g = window.__game;
      let best = -1e9, bestYaw = 0;
      for (let i = 0; i < 16; i++) {
        const yaw = i / 16 * Math.PI * 2, dx = -Math.sin(yaw), dz = -Math.cos(yaw);
        let score = 0;
        for (let d = 2; d <= 24; d += 2) {
          const x = g.player.pos.x + dx * d, z = g.player.pos.z + dz * d;
          score -= Math.abs(g.world.heightAt(x, z) - g.player.pos.y);
          if (g.world.objectsNear(x, z, 2).length) score -= 8;
        }
        if (score > best) { best = score; bestYaw = yaw; }
      }
      g.input.yaw = bestYaw;
    });
    const setKeys = (tab, keys) => tab.evaluate(codes => {
      const k = window.__game.input.keys;
      k.clear();
      for (const c of codes) k.add(c);
    }, keys);
    const step = async (keys, n) => {
      if (keys) await setKeys(alice, keys);
      for (let i = 0; i < n; i++) {
        await Promise.all(tabs.map(t => t.evaluate(dt => window.__game.update(dt), DT)));
        fixture.tick();
        const tick = fixture.game.sim.tick;
        await Promise.all(tabs.map(t => t.waitForFunction(tk => window.__game.multiplayer.net.lastSnapshot?.tick === tk, { polling: 5, timeout: 10000 }, tick)));
      }
    };
    const capture = async label => {
      const meta = await bob.evaluate(() => {
        const g = window.__game, id = [...g.multiplayer.avatars.keys()][0];
        const a = g.multiplayer.avatars.get(id);
        if (!a) return null;
        const p = a.group.position, yaw = a.group.rotation.y;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        const rx = Math.cos(yaw), rz = -Math.sin(yaw);
        g.camera.position.set(p.x + fx * 0.6 + rx * 3.1, p.y + 1.55, p.z + fz * 0.6 + rz * 3.1);
        g.camera.lookAt(p.x, p.y + 0.9, p.z);
        g.character.group.visible = false;
        g.render();
        const state = {
          id, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
          leg: a.legL ? +a.legL.rotation.x.toFixed(3) : null,
        };
        g.character.group.visible = true;
        return state;
      });
      await bob.screenshot({ path: path.join(OUT, label + '.png') });
      console.log('SHOT ' + label + ' ' + JSON.stringify(meta));
    };

    await step([], 10);
    await capture('idle');
    await step(['KeyW'], 26); await capture('walk');
    await step(['KeyW', 'ShiftLeft'], 30); await capture('run');
    const baseY = await bob.evaluate(() => {
      const g = window.__game, id = [...g.multiplayer.avatars.keys()][0];
      return g.multiplayer.avatars.get(id).group.position.y;
    });
    await setKeys(alice, ['KeyW', 'ShiftLeft', 'Space']);
    let jumped = false;
    for (let i = 0; i < 16 && !jumped; i++) {
      await step(null, 1);
      jumped = await bob.evaluate(y0 => {
        const g = window.__game, id = [...g.multiplayer.avatars.keys()][0];
        return g.multiplayer.avatars.get(id).group.position.y > y0 + 0.4;
      }, baseY);
    }
    await setKeys(alice, ['KeyW', 'ShiftLeft']);
    await capture('jump');
    if (!jumped) throw Error('avatar never left the ground');
    if (errors.length) throw Error(errors.join('; '));
  } finally {
    await browser?.close();
    server?.close();
    await web.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
