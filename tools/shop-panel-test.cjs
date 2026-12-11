// Two real clients over a loopback GameServer. The trade-post panel drives
// list, browse, buy and collect; the server owns the listings and payment.
// GRIT_URL=<preview> node tools/shop-panel-test.cjs <local capture dir>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const { listen } = require('./raft-test-server.cjs');
const preview = require('./preview-url.cjs');
const out = process.argv[2] || '/tmp/opencode/grit-shop-panel';
const until = (p, fn, ...args) => p.waitForFunction(fn, { polling: 50, timeout: 15000 }, ...args);
// The panel re-renders its whole body on every snapshot/receipt, replacing the
// nodes. Puppeteer resolves an element and then clicks it, so a render between
// the two throws "Node is detached from document". Re-query right before each
// interaction and retry once after a short settle; the assertions are unchanged.
const DETACHED = /detached from document|Execution context was destroyed|Cannot find context/i;
const act = async (p, selector, fn) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const el = await p.$(selector);
      if (!el) throw new Error('missing ' + selector);
      return await fn(el);
    } catch (e) {
      if (attempt >= 1 || !DETACHED.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 100)); // let the re-render land
    }
  }
};
const click = (p, selector) => act(p, selector, (el) => el.click());
const type = (p, selector, text) => act(p, selector, async (el) => {
  await el.click({ clickCount: 3 }); // select what is there, so a retry replaces it
  await el.type(text);
});
const select = (p, selector, value) => act(p, selector, (el) => el.select(value));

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
  try {
    const a = await join('Alice'), b = await join('Bob');
    addItem(a.sim, 'wood', 200);
    a.sim.inventoryRevision++;
    addItem(b.sim, 'scrap', 20);
    b.sim.inventoryRevision++;
    const placed = await a.p.evaluate(() => new Promise((resolve) => {
      const m = window.__game.multiplayer, id = m.net.sendAction('shop', {
        op: 'place', x: Math.floor(m.net.lastSnapshot.self.x) + 1, z: Math.floor(m.net.lastSnapshot.self.z),
      });
      const old = m.onEvent.bind(m);
      m.onEvent = (e) => {
        if (e.type === 'action' && e.payload.actionId === id) { m.onEvent = old; resolve(e.payload); }
        return old(e);
      };
    }));
    assert.equal(placed.ok, true);
    console.log('trade post raised', placed.postId);
    for (const c of [a, b]) await until(c.p, () => window.__game.multiplayer.nearTradePost() !== null);
    await a.p.keyboard.press('KeyB');
    await b.p.keyboard.press('KeyB');
    await until(a.p, () => document.querySelector('#shop-item')?.options.length > 0);
    await select(a.p, '#shop-item', 'wood');
    await type(a.p, '#shop-count', '10');
    await type(a.p, '#shop-price', '3');
    await click(a.p, 'button[data-shop="list"]');
    await until(a.p, () => document.querySelector('.shop-listing'));
    console.log('listed 10 wood for 3 scrap');
    await click(b.p, 'button[data-shop="browse"]');
    await until(b.p, () => document.querySelector('.shop-listing'));
    await shot(a.p, 'shop-owner');
    await click(b.p, '.shop-listing button[data-shop="buy"]');
    await until(b.p, () => document.querySelector('.shop-wallet b')?.textContent.includes('3'));
    assert.equal(b.sim.inventory.scrap, 17);
    console.log('Bob bought the listing; post holds 3 scrap');
    await shot(b.p, 'shop-buyer');
    await click(a.p, 'button[data-shop="browse"]');
    await until(a.p, () => document.querySelector('.shop-wallet b')?.textContent.includes('3'));
    await click(a.p, 'button[data-shop="collect"]');
    await until(a.p, () => document.querySelector('.shop-wallet b')?.textContent.includes('0'));
    assert.equal(a.sim.inventory.scrap, 3);
    console.log('Alice collected 3 scrap');
    assert.deepEqual(problems, []);
    console.log(`PASS: two-client trade-post panel list/browse/buy/collect. Captures in ${out}`);
  } finally {
    clearInterval(clock);
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
