// Two real clients over a loopback GameServer. The clan panel drives create,
// invite/accept and shared-storage deposit/withdraw; the server owns the box.
// GRIT_URL=<preview> node tools/clan-panel-test.cjs <local capture dir>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const { listen } = require('./raft-test-server.cjs');
const preview = require('./preview-url.cjs');
const out = process.argv[2] || '/tmp/opencode/grit-clan-panel';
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
    const id = await p.evaluate(() => {
      window.__game.render = () => {};
      return window.__game.multiplayer.net.playerId;
    });
    await p.keyboard.press('KeyC');
    return { p, id, sim: game.sim.players.get(id) };
  }
  const text = (p, sel) => p.$eval(sel, (el) => el.textContent);
  try {
    const a = await join('Alice'), b = await join('Bob');
    await a.p.type('#clan-name', 'Crimson Raiders');
    await a.p.click('button[data-clan="create"]');
    await until(a.p, () => document.querySelector('.clan-roster')?.textContent.includes('Alice'));
    assert.equal(await text(a.p, '.clan-card-head h3'), 'Crimson Raiders');
    console.log('created Crimson Raiders via panel');
    await until(a.p, (id) => !!document.querySelector(`.clan-invite[data-target="${id}"]`), b.id);
    await a.p.click(`.clan-invite[data-target="${b.id}"]`);
    await until(b.p, () => !!document.querySelector('button[data-clan="accept"]'));
    await b.p.click('button[data-clan="accept"]');
    await until(b.p, () => document.querySelector('.clan-roster')?.textContent.includes('Alice'));
    await until(a.p, () => document.querySelector('.clan-roster')?.textContent.includes('Bob'));
    console.log('Bob joined; both rosters list Alice and Bob');
    addItem(a.sim, 'wood', 25);
    a.sim.inventoryRevision++;
    await until(a.p, () => (window.__game.multiplayer.net.inventory.wood ?? 0) >= 25);
    const deposit = '.clan-storage .clan-box:nth-child(1) button[data-clan="deposit"][data-item="wood"][data-n="1"]';
    await a.p.click(deposit);
    await until(a.p, () => document.querySelector('.clan-status').textContent.includes('Stored wood'));
    await until(b.p, () => document.querySelector('.clan-storage .clan-box:nth-child(2)')?.textContent.includes('×1'));
    assert.equal(game.sim.storageOf('Crimson Raiders').wood, 1);
    console.log('shared deposit: box 1, Bob sees the box update');
    await a.p.evaluate(() => {
      const all = [...document.querySelectorAll('.clan-storage .clan-box:nth-child(1) button[data-clan="deposit"][data-item="wood"]')];
      all.at(-1).click();
    });
    await until(a.p, () => document.querySelector('.clan-status').textContent.includes('Stored wood'));
    await until(b.p, () => document.querySelector('.clan-storage .clan-box:nth-child(2)')?.textContent.includes('×125'));
    assert.equal(game.sim.storageOf('Crimson Raiders').wood, 125);
    assert.equal(a.sim.inventory.wood ?? 0, 0);
    console.log('deposit all: box 125, Alice bag 0');
    for (const [width, height] of [[480, 640], [1440, 810]]) {
      await b.p.setViewport({ width, height });
      await b.p.waitForFunction(() => true);
      await new Promise((r) => setTimeout(r, 260));
      await b.p.screenshot({ path: path.join(out, `${width}-clan.png`) });
    }
    await b.p.click('.clan-storage .clan-box:nth-child(2) button[data-clan="withdraw"][data-item="wood"][data-n="1"]');
    await until(b.p, () => document.querySelector('.clan-storage .clan-box:nth-child(2)')?.textContent.includes('×124'));
    assert.equal(game.sim.storageOf('Crimson Raiders').wood, 124);
    console.log('withdraw: box 124');
    assert.deepEqual(problems, []);
    console.log(`PASS: two-client clan panel create/join/deposit/withdraw. Captures in ${out}`);
  } finally {
    clearInterval(clock);
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
