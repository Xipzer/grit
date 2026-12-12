// GRIT anchor-model building verification (Part B) — headless puppeteer.
//
// Checks:
//   - foundation -> wall -> roof chain (each anchored on the last)
//   - anchoring rules: roof needs support, stacked foundation needs one
//     below, no foundation in water, wall at level > 0 needs a foundation
//   - multi-storey: foundation at level N+1 on a level-N foundation, then
//     a wall at that level
//   - ghost preview: real shape, green when valid, red when occupied
//   - Rust economy preserved: the item is consumed, 8 m range, decay still
//     applies to anchor-placed pieces
//
// Usage: node tools/building-test.cjs
// Requires: npm run build && npm run preview (see GRIT_URL).

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const B = window.__building;
const DT = 1 / 60;
const clearPlaced = () => { for (const p of g.world.placedList()) g.world.removePlaced(p.id); };
const clearInv = () => { g.inventory.slots.fill(null); g.inventory.counts.fill(0); };
const select = (id) => {
  if (g.inventory.count(id) <= 0) g.inventory.add(id, 50);
  g.inventory.selected = g.inventory.slots.indexOf(id);
};
const cellNear = () => ({
  x: Math.floor(g.player.pos.x + 3),
  z: Math.floor(g.player.pos.z),
});
const terrainHit = (x, z) => ({
  kind: 'terrain', x: x + 0.5, y: g.world.heightAt(x + 0.5, z + 0.5), z: z + 0.5,
  nx: 0, ny: 1, nz: 0, dist: 2,
});
const topHit = (p) => ({
  kind: 'placed', x: p.x + 0.5,
  y: p.y + (p.type === 'foundation' ? 0.15 : p.type === 'roof' ? 0.12 : 1.8),
  z: p.z + 0.5, nx: 0, ny: 1, nz: 0, dist: 2, placed: p,
});
const hpOf = (p, max) => (p.extra && p.extra.hp !== undefined ? p.extra.hp : max);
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
    console.log((ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  await run('setup', `
    g.input.locked = true;
    for (let i = 0; i < 30; i++) g.update(DT);
    clearPlaced(); clearInv();
    const c = cellNear();
    return { ok: g.world.heightAt(c.x + 0.5, c.z + 0.5) > 13, x: c.x, z: c.z };
  `);

  await run('chain: foundation -> wall -> roof', `
    clearPlaced(); clearInv();
    const c = cellNear();
    g.interact.hit = terrainHit(c.x, c.z);
    select('foundation'); g.interact.place();
    const f = g.world.placedAt(c.x, c.z, 0, -1);
    g.interact.hit = topHit(f);
    select('wall'); g.interact.place();
    const w = g.world.placedInCell(c.x, c.z, 0).find((p) => p.type === 'wall');
    g.interact.hit = topHit(w);
    select('roof'); g.interact.place();
    const r = g.world.placedInCell(c.x, c.z, 1).find((p) => p.type === 'roof');
    return {
      ok: !!f && !!w && !!r && f.level === 0 && f.edge === -1 && w.edge >= 0 && r.level === 1,
      foundation: !!f, wall: w && { level: w.level, edge: w.edge }, roof: r && { level: r.level },
    };
  `);

  await run('anchoring: roof needs support', `
    clearPlaced(); clearInv();
    const c = cellNear();
    const a = B.resolveAnchor('roof', terrainHit(c.x, c.z), { x: g.player.pos.x, z: g.player.pos.z }, g.world);
    return { ok: a === null, anchor: a };
  `);

  await run('anchoring: stacked foundation needs one below', `
    clearPlaced(); clearInv();
    const c = cellNear();
    const a = { x: c.x, z: c.z, level: 1, edge: -1, y: g.world.heightAt(c.x + 0.5, c.z + 0.5) + B.storey };
    const v1 = B.validateAnchor('foundation', a, g.world);
    g.interact.hit = terrainHit(c.x, c.z);
    select('foundation'); g.interact.place();
    const v2 = B.validateAnchor('foundation', a, g.world);
    return { ok: !v1.ok && v2.ok, before: v1.reason, after: v2.ok };
  `);

  await run('anchoring: real slope, dry shelf and submerged coast', `
    clearPlaced();
    const fixtures = {};
    const probe = (name, x, z) => {
      const hit = terrainHit(x,z);
      hit.x += 0.4; hit.z -= 0.3; // click off-centre; square must still snap
      hit.y = g.world.heightAt(hit.x,hit.z);
      const a = B.resolveAnchor('foundation', hit, g.player.pos, g.world);
      const v = B.validateAnchor('foundation', a, g.world);
      const y = g.world.heightAt(x+.5,z+.5);
      const gr = B.groundUnder(g.world, x, z);
      // The clicked point may raise the floor within one piece height, but
      // the base stays inside the ground under the cell.
      fixtures[name] = { x,z,y,ok: a.x === x && a.z === z &&
        a.y >= gr.center - 1e-6 && a.y <= gr.max + 1e-6 &&
        a.y - gr.center <= B.maxRaise + 1e-6 &&
        a.level === 0 && a.edge === -1 && (name === 'wet' ? !v.ok && /water/i.test(v.reason) : v.ok) };
    };
    for (let x=1500; x<3000; x+=2) {
      const mask = window.__worldgen.landMaskAt(x+.5,.5,window.__worldgen.worldFor(g.seed));
      const y = g.world.heightAt(x+.5,.5);
      if (!fixtures.dry && mask>.72 && mask<.88 && y>=12.5) probe('dry',x,0);
      if (!fixtures.wet && mask<.72 && y<12) probe('wet',x,0);
      if (fixtures.dry && fixtures.wet) break;
    }
    for (let x=-400; x<400 && !fixtures.slope; x+=3) {
      if (g.world.heightAt(x+.5,.5)>14 && g.world.slopeAt(x+.5,.5)>.2) probe('slope',x,0);
    }
    return {ok: ['slope','dry','wet'].every(k=>fixtures[k]?.ok), fixtures};
  `);

  await run('anchoring: no foundation in water', `
    const grid = { heightAt: () => 0, hasFoundation: () => false, hasWall: () => false, hasRoof: () => false, hasAny: () => false };
    const v = B.validateAnchor('foundation', { x: 0, z: 0, level: 0, edge: -1, y: 0 }, grid);
    return { ok: !v.ok && /water/i.test(v.reason || ''), reason: v.reason };
  `);

  await run('anchoring: level-1 wall needs a foundation', `
    clearPlaced(); clearInv();
    const c = cellNear();
    const a = { x: c.x, z: c.z, level: 1, edge: 0, y: g.world.heightAt(c.x + 0.5, c.z + 0.5) + B.storey };
    const v = B.validateAnchor('wall', a, g.world);
    return { ok: !v.ok, reason: v.reason };
  `);

  await run('multi-storey: foundation level 1 then wall level 1', `
    clearPlaced(); clearInv();
    const c = cellNear();
    g.interact.hit = terrainHit(c.x, c.z);
    select('foundation'); g.interact.place();
    const f0 = g.world.placedAt(c.x, c.z, 0, -1);
    g.interact.hit = topHit(f0);
    g.interact.place();
    const f1 = g.world.placedAt(c.x, c.z, 1, -1);
    g.interact.hit = topHit(f1);
    select('wall'); g.interact.place();
    const w1 = g.world.placedInCell(c.x, c.z, 1).find((p) => p.type === 'wall');
    const gap = f1 ? f1.y - f0.y : -1;
    return { ok: !!f1 && !!w1 && Math.abs(gap - B.storey) < 1e-6, gap, wallLevel: w1 && w1.level };
  `);

  await run('ghost: real shape, green valid / red occupied', `
    clearPlaced(); clearInv();
    const c = cellNear();
    g.input.locked = true;
    g.interact.hit = terrainHit(c.x, c.z);
    select('foundation');
    g.interact.updateGhost();
    const visible = g.interact.ghost.visible;
    const green = g.interact.ghostMat.color.getHex() === 0x40ff60;
    const children = g.interact.ghost.children.length;
    g.interact.place();
    g.interact.hit = terrainHit(c.x, c.z);
    g.interact.updateGhost();
    const red = g.interact.ghostMat.color.getHex() === 0xff5040;
    return { ok: visible && green && red && children > 0, visible, green, red, children };
  `);

  await run('shelter replay: rotate, cancel, place and extend off visible edge', `
    const original = g.player.pos.clone();
    const replay = [];
    try {
      for (const [x,z,edge,side] of [[-400,0,1,1],[2154,0,3,-1]]) {
        clearPlaced(); clearInv();
        const y = g.world.heightAt(x+.5,z+.5);
        g.player.pos.set(x+.5-side*2,y,z+.5);
        select('foundation'); g.interact.hit = terrainHit(x,z); g.interact.place();
        const floor = g.world.placedAt(x,z,0,-1);
        select('wall'); g.interact.hit = topHit(floor); g.interact.updateGhost();
        const first = g.interact.ghost.children[0].position.x;
        g.player.pos.x = x+.5+side*2; g.interact.updateGhost();
        const rotated = g.interact.ghost.children[0].position.x;
        const count = g.inventory.count('wall');
        select('wood'); g.interact.updateGhost();
        if (g.interact.ghost.visible || g.inventory.count('wall') !== count) throw Error('cancel');
        select('wall'); g.interact.place();
        const wall = g.world.placedAt(x,z,0,edge);
        // From inside, aim horizontally at the visible east/west face.
        // From outside, the same wall should offer its outward normal.
        const cast = (offset,dir) => g.world.raycast(x+.5+offset,y+1,z+.5,dir,0,0,3);
        const inside = cast(0,side), outside = cast(side*2,-side);
        if (!wall || first === rotated || side*(rotated-.5)<.4 || inside?.placed !== wall ||
            outside?.placed !== wall || Math.abs(outside.x-(x+.5+.5*side))>1e-6) throw Error('visible wall missed at '+x);
        select('foundation'); g.interact.hit = outside; g.interact.updateGhost();
        const advertised = g.interact.ghost.position.clone(); g.interact.place();
        const extension = g.world.placedAt(x+side,z,0,-1);
        if (!extension || extension.x !== advertised.x || extension.y !== advertised.y || extension.z !== advertised.z) throw Error('extension');
        replay.push({x,z,edge,extend:extension.x});
      }
    } finally { g.player.pos.copy(original); clearPlaced(); }
    return {ok:true,replay};
  `);

  await run('ghost: step out of the wall footprint before placing', `
    const original = g.player.pos.clone();
    try {
      clearPlaced(); clearInv(); select('wall');
      const hit = terrainHit(2154,0); g.interact.hit = hit;
      // Stand on the north edge slab the wall would occupy.
      g.player.pos.set(hit.x,hit.y,hit.z-0.4);
      const count = g.inventory.count('wall');
      g.interact.updateGhost(); g.interact.place();
      const blocked = g.interact.ghost.visible && g.interact.ghostMat.color.getHex() === 0xff5040 &&
        g.inventory.count('wall') === count && !g.world.hasWall(2154,0,0);
      g.player.pos.x += 2; g.interact.updateGhost(); g.interact.place();
      const placed = g.interact.ghostMat.color.getHex() === 0x40ff60 &&
        g.world.hasWall(2154,0,0,1) && g.inventory.count('wall') === count-1;
      return {ok:blocked && placed,blocked,placed};
    } finally { g.player.pos.copy(original); clearPlaced(); }
  `);

  await run('economy: item consumed, 8 m range, decay applies', `
    clearPlaced(); clearInv();
    const c = cellNear();
    g.inventory.add('wall', 3);
    select('wall');
    const before = g.inventory.count('wall');
    g.interact.hit = terrainHit(c.x, c.z);
    g.interact.place();
    const after = g.inventory.count('wall');
    const w = g.world.placedInCell(c.x, c.z, 0).find((p) => p.type === 'wall');
    const hp0 = hpOf(w, 15);
    g.upkeep.update(60);
    const hp1 = hpOf(w, 15);
    return {
      ok: before === 3 && after === 2 && B.range === 8 && !!w && hp1 < hp0,
      before, after, range: B.range, hp0: +hp0.toFixed(3), hp1: +hp1.toFixed(3),
    };
  `);

  await run('door: E opens and closes, collision and shots follow, state saves', `
    clearPlaced(); clearInv();
    const c = cellNear();
    g.input.locked = true;
    g.interact.hit = terrainHit(c.x, c.z);
    select('foundation'); g.interact.place();
    const f = g.world.placedAt(c.x, c.z, 0, -1);
    g.interact.hit = topHit(f);
    select('door'); g.interact.place();
    const door = g.world.placedList().find((p) => p.type === 'door');
    if (!door) return { ok: false, why: 'no door placed' };
    const mesh = () => g.world.placedGroup.children.find((m) => m.userData.placedId === door.id);
    const hinge = () => mesh()?.getObjectByName('hinge');

    // Aim at the closed door and press E.
    const aim = () => { g.interact.hit = {
      kind: 'placed', x: door.x + 0.5, y: door.y + 0.9, z: door.z + 0.5,
      nx: 0, ny: 0, nz: 1, dist: 1, placed: door }; };
    aim();
    const closedHeight = g.world.placedHeight('door', door.id);
    const swing0 = hinge()?.rotation.y ?? 0;
    g.interact.interact();
    const opened = g.world.doorOpen(door);
    const openHeight = g.world.placedHeight('door', door.id);
    for (let i = 0; i < 40; i++) g.update(DT);
    const swung = Math.abs((hinge()?.rotation.y ?? 0) - swing0) > 0.5;

    // The aim ray still targets the open door (so E can close it) while a
    // projectile ray ignores it.
    const e = door.edge ?? -1;
    const dir = e === 0 ? [0,0,1] : e === 2 ? [0,0,-1] : e === 1 ? [-1,0,0] : [1,0,0];
    const sx = door.x + 0.5 - dir[0], sz = door.z + 0.5 - dir[2];
    const shotHit = (opts) => g.world.raycast(sx, door.y + 0.9, sz, dir[0], 0, dir[2], 3, opts)?.placed?.id;
    const aimStill = shotHit() === door.id;
    const shotPasses = shotHit({ ignoreOpenDoors: true }) !== door.id;

    // E again closes it.
    aim();
    g.interact.interact();
    const closedAgain = !g.world.doorOpen(door);
    for (let i = 0; i < 40; i++) g.update(DT);
    const swungBack = Math.abs(hinge()?.rotation.y ?? 1) < 0.05;

    // Save round trip: extra.open rides the placed payload.
    g.world.toggleDoor(door);
    const saved = JSON.parse(JSON.stringify(g.world.savePlaced().find((p) => p.id === door.id)));
    clearPlaced();
    g.world.loadPlaced([saved]);
    const back = g.world.placedList().find((p) => p.id === door.id);
    const reloadedOpen = !!back && g.world.doorOpen(back) && g.world.placedHeight('door', back.id) === 0;
    clearPlaced();
    return {
      ok: closedHeight === 1.8 && opened && openHeight === 0 && swung && aimStill && shotPasses &&
        closedAgain && swungBack && !!saved?.extra?.open && reloadedOpen,
      closedHeight, opened, openHeight, swung, aimStill, shotPasses, closedAgain, swungBack, reloadedOpen,
    };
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
