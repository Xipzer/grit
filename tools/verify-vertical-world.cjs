// GRIT vertical world verification (stacked building, clearance, seal) —
// headless puppeteer.
//
// building-test checks anchoring rules on a slope; verify-building checks
// placement, HP and build-mode materials. Neither checks what a multi-storey
// base physically does to the player or the creatures:
//   - a foundation on the ground is walkable, and a wall on it blocks
//   - a wall one storey up is not a ground-level obstacle
//   - a level-1 foundation supports the player, and its wall blocks above
//   - a placed piece buried under the terrain is not a collision
//
// Uses a flat dry strip found at runtime so heights are exact. This is not
// verify-building's ground-alignment subject (foundation floors sharing one
// height).
//
// Usage: node tools/verify-vertical-world.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const STOREY = window.__building.storey;
const clearBase = () => { for (const p of g.world.placedList()) g.world.removePlaced(p.id); };
const clearKeys = () => { g.input.keys.clear(); g.input.harvestHeld = false; };
// First flat dry strip: |heightAt - h| < 0.15 on every cell centre for
// len cells along +x from (x0, z0). Pieces and walks all use its height.
const findFlat = (x0, z0, len) => {
  for (let x = x0; x < x0 + 400; x++) {
    const h = g.world.heightAt(x + 0.5, z0 + 0.5);
    if (h < window.__vehicles.WATER_LEVEL + 1) continue;
    let flat = true;
    for (let i = 0; i < len && flat; i++) {
      const hh = g.world.heightAt(x + i + 0.5, z0 + 0.5);
      if (Math.abs(hh - h) > 0.15) flat = false;
    }
    if (flat) return { x, z: z0, y: h };
  }
  return null;
};
// Walk +x from (x, z) for n frames; returns where the player ended.
const walk = (x, z, n) => {
  g.player.pos.set(x, g.world.heightAt(x, z), z);
  g.player.vel.set(0, 0, 0);
  g.input.yaw = -Math.PI / 2; // looks +x
  g.input.pitch = 0;
  clearKeys();
  for (let i = 0; i < 3; i++) g.update(DT); // settle
  g.input.keys.add('KeyW');
  for (let i = 0; i < n; i++) g.update(DT);
  clearKeys();
  g.player.vel.set(0, 0, 0);
  return g.player.pos.x;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = !!(detail && detail.ok);
    results.push({ name, ok });
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 300));
    return detail;
  };

  await run('setup: lock, settle, every species proto loaded', `
    return (async () => {
      g.input.locked = true;
      steps(60);
      const want = window.__species.length;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        n = g.creatures.protoCount();
        if (n >= want) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      clearBase();
      const flat = findFlat(200, 0, 10);
      window.__flat = flat;
      return { ok: n === want && !!flat, protos: n, want, flat: flat && { x: flat.x, y: +flat.y.toFixed(2) } };
    })();
  `);

  await run('walk: a foundation on the ground is walkable, a wall on it blocks', `
    clearBase();
    const f = window.__flat;
    const piece = (type, x, level = 0) =>
      g.world.setPlaced({ id: g.world.placedKey(x, f.z, level), type, x, y: f.y, z: f.z, level });
    piece('foundation', f.x + 2);
    const open = walk(f.x + 0.5, f.z + 0.5, 90);
    piece('wall', f.x + 6);
    const blocked = walk(f.x + 4.5, f.z + 0.5, 120);
    return { ok: open > f.x + 3.4 && blocked < f.x + 6,
      openX: +open.toFixed(2), blockedX: +blocked.toFixed(2), wallX: f.x + 6 };
  `);

  await run('stack: a wall one storey up is not a ground obstacle', `
    clearBase();
    const f = window.__flat;
    const piece = (type, x, level) =>
      g.world.setPlaced({ id: g.world.placedKey(x, f.z, level), type, x, y: f.y + level * STOREY, z: f.z, level });
    piece('wall', f.x + 2, 1);
    const under = walk(f.x + 0.5, f.z + 0.5, 90);
    piece('wall', f.x + 2, 0);
    const blocked = walk(f.x + 0.5, f.z + 0.5, 90);
    return { ok: under > f.x + 2.4 && blocked < f.x + 2,
      underX: +under.toFixed(2), blockedX: +blocked.toFixed(2), storey: STOREY };
  `);

  await run('floors: a level-1 foundation supports the player and its wall blocks', `
    clearBase();
    const f = window.__flat;
    const put = (type, x, level) =>
      g.world.setPlaced({ id: g.world.placedKey(x, f.z, level), type, x, y: f.y + level * STOREY, z: f.z, level });
    // Stand on the upper floor and walk along it.
    put('foundation', f.x + 2, 1);
    put('foundation', f.x + 3, 1);
    const walkAt = (x, z, y, n) => {
      g.player.pos.set(x, y, z);
      g.player.vel.set(0, 0, 0);
      g.input.yaw = -Math.PI / 2; g.input.pitch = 0;
      clearKeys();
      for (let i = 0; i < 3; i++) g.update(DT);
      g.input.keys.add('KeyW');
      let maxXAtY = x; // farthest x reached while still standing at floor height
      for (let i = 0; i < n; i++) {
        g.update(DT);
        if (g.player.pos.y >= y - 0.2) maxXAtY = Math.max(maxXAtY, g.player.pos.x);
      }
      clearKeys();
      g.player.vel.set(0, 0, 0);
      return { x: g.player.pos.x, y: g.player.pos.y, maxXAtY };
    };
    const floorY = f.y + STOREY + 0.15; // foundation slab top at level 1
    const onFloor = walkAt(f.x + 2.5, f.z + 0.5, floorY, 60);
    const stayed = onFloor.maxXAtY > f.x + 3.4; // crossed both slabs without falling
    put('wall', f.x + 4, 1);
    const blocked = walkAt(f.x + 2.5, f.z + 0.5, floorY, 120);
    return { ok: stayed && blocked.maxXAtY < f.x + 4,
      onFloorMaxX: +onFloor.maxXAtY.toFixed(2), floorY: +floorY.toFixed(2),
      blockedMaxX: +blocked.maxXAtY.toFixed(2), wallX: f.x + 4 };
  `);

  await run('bury: a placed piece below the terrain is not a collision', `
    clearBase();
    const f = window.__flat;
    const gx = f.x + 2, gz = f.z;
    const ground = g.world.heightAt(gx + 0.5, gz + 0.5);
    g.world.setPlaced({ id: g.world.placedKey(gx, gz), type: 'wall', x: gx, y: ground - 5, z: gz });
    const below = walk(gx - 1.5, gz + 0.5, 90);
    g.world.removePlaced(g.world.placedKey(gx, gz));
    g.world.setPlaced({ id: g.world.placedKey(gx, gz), type: 'wall', x: gx, y: ground, z: gz });
    const above = walk(gx - 1.5, gz + 0.5, 90);
    return { ok: below > gx + 0.4 && above < gx,
      ground: +ground.toFixed(2), belowX: +below.toFixed(2), aboveX: +above.toFixed(2) };
  `);

  console.log('\n=== SUMMARY ===');
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length === 0 ? 'all checks passed (' + results.length + ')' : 'FAILED: ' + JSON.stringify(bad));
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(bad.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
