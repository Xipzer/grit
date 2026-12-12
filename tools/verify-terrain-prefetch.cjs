// GRIT terrain prefetch parity - headless puppeteer.
//
// Chunks streamed with the terrain workers (terrain arrays, grass and
// decoration scatter, chunk objects built off the main thread) must be
// byte-identical to chunks built in place. Walks the shore route twice, once
// with workers and once with Worker removed before load, and hashes every
// resident chunk: terrain attributes and indices, each source InstancedMesh
// matrix and colour, and the object list (ids, transforms, hp). Then damages
// two objects in one chunk, drops it, prefetches it and rebuilds it from the
// worker result: saved damage must apply exactly as an in-place build does.
//
// Usage: node tools/verify-terrain-prefetch.cjs
// Requires: npm run build && npm run preview running (GRIT_URL or port 4173).
const puppeteer = require('./puppeteer.cjs');
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const run = async (b, noWorker) => {
  const page = await b.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument((noWorker) => {
    window.requestAnimationFrame = () => 0;
    if (noWorker) window.Worker = undefined;
  }, noWorker);
  await page.goto(URL);
  await page.waitForFunction('window.__game', { polling: 100, timeout: 120000 });
  const res = await page.evaluate(async () => {
    const g = window.__game, w = g.world;
    g.creatures.update = () => {};
    const end = window.__monuments.sites(123).find((s) => s.type === 'space_center');
    const start = { x: -3098, z: 3814 };
    const pose = (t) => { const x = start.x + (end.x - start.x) * t, z = start.z + (end.z - start.z) * t;
      g.player.pos.set(x, w.heightAt(x, z) + 0.1, z); g.player.vel.set(0, 0, 0); };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i <= 240; i++) { pose(i / 240); g.update(1 / 60); if (i % 4 === 0) await sleep(5); }
    const fnv = (h, bytes) => { for (const b of bytes) h = Math.imul(h ^ b, 16777619); return h; };
    const hashChunks = () => {
      let h = 2166136261;
      const enc = new TextEncoder();
      for (const c of [...w.entries()].sort((a, b) => a.cx - b.cx || a.cz - b.cz)) {
        const geo = c.mesh.geometry;
        for (const attr of [...Object.values(geo.attributes), geo.index]) {
          const a = attr.array; h = fnv(h, new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
        }
        for (const m of [...c.detail, ...c.casters]) {
          h = fnv(h, enc.encode(m.userData.kind + ':' + m.userData.model + ':' + m.count));
          const a = m.instanceMatrix.array; h = fnv(h, new Uint8Array(a.buffer, a.byteOffset, m.count * 64));
          if (m.instanceColor) { const cc = m.instanceColor.array; h = fnv(h, new Uint8Array(cc.buffer, cc.byteOffset, m.count * 12)); }
        }
        const objs = [...c.objects.values()].map((o) => [o.id, o.type, o.x, o.y, o.z, o.hp, o.maxHp, o.scale, o.rot, o.variant, o.inst].join(','));
        h = fnv(h, enc.encode(objs.join(';')));
      }
      return h >>> 0;
    };
    const route = hashChunks();
    const pf = w.terrainPrefetch;
    const stats0 = pf ? { ...pf.stats } : null;
    // Saved damage on a rebuilt chunk.
    const c = [...w.entries()].find((k) => k.objects.size >= 3 && Math.abs(k.cx - Math.floor(g.player.pos.x / 64)) + Math.abs(k.cz - Math.floor(g.player.pos.z / 64)) > 1);
    const ids = [...c.objects.keys()].slice(0, 2);
    w.objHp[ids[0]] = 0; w.objHp[ids[1]] = 1;
    w.removeChunk(c.cx, c.cz, g.scene);
    let hit = null;
    if (pf && pf.enabled) { pf.request(c.cx, c.cz); for (let i = 0; i < 100 && pf.inFlight; i++) await sleep(10); const h0 = pf.stats.hits; w.ensureChunk(c.cx, c.cz, g.scene); hit = pf.stats.hits > h0; }
    else w.ensureChunk(c.cx, c.cz, g.scene);
    const c2 = w.getChunk(c.cx, c.cz);
    const damaged = { gone: !c2.objects.has(ids[0]), hp1: c2.objects.get(ids[1])?.hp, count: c2.objects.size };
    return { route, rebuilt: hashChunks(), damaged, rebuildHit: hit, stats: stats0, chunks: [...w.entries()].length };
  });
  await page.close();
  return res;
};
(async () => {
  const b = await puppeteer.launch({ headless: true,
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'], protocolTimeout: 900000 });
  try {
    const wk = await run(b, false);
    const ip = await run(b, true);
    console.log(JSON.stringify({ worker: wk, inplace: ip }));
    const ok = wk.route === ip.route && wk.rebuilt === ip.rebuilt && wk.rebuildHit === true
      && wk.damaged.gone && wk.damaged.hp1 === 1 && JSON.stringify(wk.damaged) === JSON.stringify(ip.damaged)
      && wk.stats.hits > 0;
    console.log((ok ? 'PASS' : 'FAIL') + '  prefetched chunks match in-place builds (route, rebuild, saved damage)');
    console.log('\n=== SUMMARY ===');
    console.log('1 tests, ' + (ok ? 0 : 1) + ' failed');
    process.exitCode = ok ? 0 : 1;
  } finally { await b.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
