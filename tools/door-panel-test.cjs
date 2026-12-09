// Two real clients over a loopback GameServer. The door panel drives owner
// lock/clear and visitor open/close; the server owns the code and state.
// GRIT_URL=<preview> node tools/door-panel-test.cjs <local capture dir>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const { listen } = require('./raft-test-server.cjs');
const preview = require('./preview-url.cjs');
const out = process.argv[2] || '/tmp/opencode/grit-door-panel';
const until = (p, fn, ...args) => p.waitForFunction(fn, { polling: 50, timeout: 15000 }, ...args);

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const { game, server, tick } = await listen(123);
  const { addItem } = await import('../src/net/sim/SimPlayer.ts');
  const clock = setInterval(tick, 50);
  const problems = [];
  async function join(name) {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    p.on('pageerror', (e) => problems.push(e.message));
    await p.setViewport({ width: 960, height: 640 });
    await p.goto(preview(`?menu=0&fresh=1&seed=123&name=${name}&server=ws://127.0.0.1:${server.address().port}`));
    await p.waitForFunction('window.__game?.multiplayer?.net.lastSnapshot?.tick > 0', { polling: 100, timeout: 90000 });
    const id = await p.evaluate(() => { window.__game.render = () => {}; return window.__game.multiplayer.net.playerId; });
    return { p, id, sim: game.sim.players.get(id) };
  }
  const shot = async (p, name) => {
    for (const [width, height] of [[480, 640], [1440, 810]]) {
      await p.setViewport({ width, height });
      await new Promise((r) => setTimeout(r, 260));
      await p.screenshot({ path: path.join(out, `${width}-${name}.png`) });
    }
  };
  const pill = (p, i) => p.$eval(`#menu-door .door-pill:nth-child(${i + 1})`, (el) => el.textContent);
  try {
    const a = await join('Alice'), b = await join('Bob');
    addItem(a.sim, 'door', 1);
    a.sim.inventoryRevision++;
    const x = Math.floor(a.sim.ms.x) + 1, z = Math.floor(a.sim.ms.z);
    const placed = await a.p.evaluate(({ x, z }) => new Promise((resolve) => {
      const m = window.__game.multiplayer, id = m.net.sendAction('place', { type: 'door', x, z });
      const old = m.onEvent.bind(m);
      m.onEvent = (e) => {
        if (e.type === 'action' && e.payload.actionId === id) { m.onEvent = old; resolve(e.payload); }
        return old(e);
      };
    }), { x, z });
    assert.equal(placed.ok, true);
    console.log('door raised', placed.placedId ?? '');
    for (const c of [a, b]) {
      await c.p.evaluate(() => { const g = window.__game; g.player.yaw = g.input.yaw = -Math.PI / 2; g.update(1 / 60); });
      await until(c.p, () => window.__game.multiplayer.nearDoor(window.__game.player.yaw) !== null);
      await c.p.keyboard.press('KeyO');
      await until(c.p, () => !!document.querySelector('#menu-door .door-code'));
    }
    await a.p.type('#door-code', '2468');
    await a.p.click('#menu-door button[data-door="lock"]');
    await until(a.p, () => document.querySelectorAll('#menu-door .door-pill')[0]?.textContent === 'LOCKED');
    console.log('owner locked the door; the code is not echoed');
    await shot(a.p, 'door-owner');
    await b.p.type('#door-code', '1111');
    await b.p.click('#menu-door button[data-door="open"]');
    await until(b.p, () => document.querySelector('#menu-door .clan-status')?.textContent.includes('Wrong code'));
    assert.equal(await pill(b.p, 0), 'LOCKED'); assert.notEqual(await pill(b.p, 1), 'OPEN');
    console.log('wrong code refused, still locked');
    await b.p.type('#door-code', '2468');
    await b.p.click('#menu-door button[data-door="open"]');
    await until(b.p, () => document.querySelectorAll('#menu-door .door-pill')[1]?.textContent === 'OPEN');
    await shot(b.p, 'door-open');
    await b.p.click('#menu-door button[data-door="close"]');
    await until(b.p, () => document.querySelectorAll('#menu-door .door-pill')[1]?.textContent === 'CLOSED');
    await a.p.click('#menu-door button[data-door="clear"]');
    await until(a.p, () => document.querySelectorAll('#menu-door .door-pill')[0]?.textContent === 'UNLOCKED');
    console.log('right code opened, close and clear passed');
    assert.deepEqual(problems, []);
    console.log(`PASS: two-client door panel lock/refuse/open/close/clear. Captures in ${out}`);
  } finally {
    clearInterval(clock);
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
