// GRIT frame-time breakdown: where one frame's milliseconds go.
//
// Drives the real game at a fixed seed, pose and viewport (default
// 1440x810, DPR 1), then times Game.render() under one switch at a time:
// shadows, the shadow pass alone, SSAO, bloom, sun shafts, MSAA, the whole
// post stack, the water reflection pass, terrain, vegetation layers and the
// resolution scale. Each frame is closed with a 1x1 readPixels so the GPU
// work lands inside the measured interval. Configurations are interleaved
// over several rounds so host load spreads across all of them evenly, and
// each contribution is the paired difference to the full frame of the same
// round.
//
// Hardware GPU (Linux/WSL with a display):
//   DISPLAY=:0 GALLIUM_DRIVER=d3d12 MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA \
//     GRIT_URL=http://localhost:4174 node tools/frame-breakdown.cjs --gpu
// Without --gpu it runs on SwiftShader: counts are valid, ms are not.
//
// Options: --gpu  --pose spawn|forest|coast (repeatable, default all three)
//          --size 1440x810  --dpr 1|2  --frames 40  --rounds 3  --out file.json

const puppeteer = require('./puppeteer.cjs');
const fs = require('fs');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : def; };
const GPU = argv.includes('--gpu');
const [W, H] = opt('size', '1440x810').split('x').map(Number);
const FRAMES = Number(opt('frames', 40));
const ROUNDS = Number(opt('rounds', 3));
const DPR = Number(opt('dpr', 1));
const OUT = opt('out', '/tmp/opencode/grit-frame-breakdown.json');
const poseArgs = argv.flatMap((a, i) => (a === '--pose' ? [argv[i + 1]] : []));
const POSES = {
  // Spawn meadow with the forest edge in view.
  spawn: { x: 0, z: 0, yaw: 0.6, pitch: -0.05 },
  // Inside the conifer forest south of spawn: the densest tree view.
  forest: { x: 0, z: -240, yaw: 0, pitch: -0.02 },
  // Shoreline looking across water: the reflection pass has work to do.
  coast: { x: 272, z: 229, yaw: Math.PI, pitch: -0.05 },
};
const poses = poseArgs.length ? poseArgs : Object.keys(POSES);
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', `--window-size=${W},${H + 120}`,
      ...(GPU ? ['--use-angle=gl', '--ozone-platform=x11', '--ignore-gpu-blocklist', '--disable-software-rasterizer',
        '--window-position=-3200,-200', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
        '--disable-gpu-vsync', '--disable-frame-rate-limit']
        : ['--enable-unsafe-swiftshader'])],
    protocolTimeout: 1800000,
  });
  const out = { size: [W, H], dpr: DPR, gpu: GPU, frames: FRAMES, rounds: ROUNDS, poses: {} };
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: W, height: H, deviceScaleFactor: DPR });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    page.on('console', (m) => { if (m.type() === 'error') console.error('PAGE', m.text()); });
    await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
    out.renderer = await page.evaluate(() => {
      const gl = window.__game.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    console.error('renderer:', out.renderer);

    for (const poseName of poses) {
      const res = await page.evaluate((P, FRAMES, ROUNDS) => {
        const g = window.__game, T = window.__THREE;
        g.creatures.update = () => {};
        g.input.lock = () => { g.input.locked = true; return Promise.resolve(true); };
        g.input.lock();
        g.player.pos.set(P.x, g.world.heightAt(P.x, P.z) + 0.2, P.z);
        g.player.vel.set(0, 0, 0);
        g.time = 155;
        g.input.yaw = g.player.yaw = P.yaw;
        g.input.pitch = g.player.pitch = P.pitch;
        // Fixed-step simulation streams the full ring; the adaptive render
        // distance sees 16.7 ms and stays at its maximum.
        for (let i = 0; i < 600; i++) g.update(1 / 60);
        const renderDistance = g.renderDistance;

        const r = g.renderer, gl = r.getContext(), px = new Uint8Array(4);
        r.info.autoReset = false;
        const frame = () => {
          r.info.reset();
          const t0 = performance.now();
          g.render();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          return performance.now() - t0;
        };
        const updateMs = [];
        for (let i = 0; i < 60; i++) { const t0 = performance.now(); g.update(1 / 60); updateMs.push(performance.now() - t0); }

        const W0 = window.innerWidth, H0 = window.innerHeight, dpr0 = r.getPixelRatio();
        const scale = (s) => { r.setPixelRatio(s); g.post.setSize(W0, H0, s); };
        // Hide a set of objects and restore each one's own visibility after:
        // the batcher and the frustum logic keep many meshes hidden on purpose.
        let hiddenNow = [];
        const hide = (pick) => { hiddenNow = []; g.scene.traverse((o) => {
          if (o.visible && pick(o)) { hiddenNow.push(o); o.visible = false; } }); };
        const unhide = () => { for (const o of hiddenNow) o.visible = true; hiddenNow = []; };
        const terrainMeshes = new Set([...g.world.chunks.values()].map((c) => c.mesh).filter(Boolean));
        const shellMeshes = new Set([...g.world.chunks.values()].flatMap((c) => c.shells));
        const kindIs = (kinds) => (o) => o.isInstancedMesh && kinds.includes(o.userData.kind);
        const configs = {
          full: [() => {}, () => {}],
          shadowsOff: [() => { g.sun.castShadow = false; }, () => { g.sun.castShadow = true; }],
          shadowPassSkipped: [() => { r.shadowMap.autoUpdate = false; r.shadowMap.needsUpdate = false; },
            () => { r.shadowMap.autoUpdate = true; }],
          aoOff: [() => { g.post.effects.ao = false; }, () => { g.post.effects.ao = true; }],
          bloomOff: [() => { g.post.effects.bloom = false; }, () => { g.post.effects.bloom = true; }],
          shaftsOff: [() => { g.post.effects.shafts = false; }, () => { g.post.effects.shafts = true; }],
          msaaOff: [() => { g.post.set('msaa', false); }, () => { g.post.set('msaa', true); }],
          postOff: [() => { g.post.setEnabled(false); }, () => { g.post.setEnabled(true); }],
          reflectionOff: [() => { g.waterReflection = false; }, () => { g.waterReflection = true; }],
          terrainOff: [() => hide((o) => terrainMeshes.has(o)), unhide],
          shellsOff: [() => hide((o) => shellMeshes.has(o)), unhide],
          skyOff: [() => hide((o) => o === g.sky), unhide],
          waterOff: [() => hide((o) => o === g.water), unhide],
          treesPropsOff: [() => hide(kindIs(['tree', 'prop'])), unhide],
          grassDecorOff: [() => hide(kindIs(['grass', 'decor'])), unhide],
          detailCullOff: [
            () => { g.world.detailCullEnabled = false; g.update(1 / 60); },
            () => { g.world.detailCullEnabled = true; g.update(1 / 60); },
          ],
          solidCullOff: [
            () => { g.world.solidCullEnabled = false; g.update(1 / 60); },
            () => { g.world.solidCullEnabled = true; g.update(1 / 60); },
          ],
          scale075: [() => scale(0.75), () => scale(dpr0)],
          scale050: [() => scale(0.5), () => scale(dpr0)],
        };
        const samples = Object.fromEntries(Object.keys(configs).map((k) => [k, []]));
        const roundMed = Object.fromEntries(Object.keys(configs).map((k) => [k, []]));
        const info = {};
        const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
        for (let round = 0; round < ROUNDS; round++) {
          for (const [name, [on, off]] of Object.entries(configs)) {
            on();
            r.compile(g.scene, g.camera);
            for (let i = 0; i < 8; i++) frame();
            const ms = [];
            for (let i = 0; i < FRAMES; i++) ms.push(frame());
            if (round === 0) info[name] = { calls: r.info.render.calls, triangles: r.info.render.triangles };
            off();
            samples[name].push(...ms);
            roundMed[name].push(med(ms));
          }
        }
        r.info.autoReset = true;
        const stat = (a) => { const s = [...a].sort((x, y) => x - y);
          return { p50: +s[Math.floor(s.length * 0.5)].toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(2) }; };
        const rows = {};
        for (const k of Object.keys(configs)) {
          // Paired per-round difference against the full frame.
          const deltas = roundMed[k].map((v, i) => roundMed.full[i] - v).sort((x, y) => x - y);
          rows[k] = { ...stat(samples[k]), saves: +deltas[Math.floor(deltas.length / 2)].toFixed(2),
            savesRange: [+deltas[0].toFixed(2), +deltas[deltas.length - 1].toFixed(2)], ...info[k] };
        }
        return { renderDistance, update: stat(updateMs), rows };
      }, POSES[poseName], FRAMES, ROUNDS);
      out.poses[poseName] = res;
      console.error(`\n== ${poseName} (render distance ${res.renderDistance}, update p50 ${res.update.p50} ms)`);
      console.error('config              p50     p95   saves  [range]          calls  triangles');
      for (const [k, v] of Object.entries(res.rows)) {
        console.error(`${k.padEnd(18)} ${String(v.p50).padStart(6)} ${String(v.p95).padStart(7)} ${String(v.saves).padStart(7)}  ${JSON.stringify(v.savesRange).padEnd(16)} ${String(v.calls).padStart(5)} ${String(v.triangles).padStart(10)}`);
      }
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.error('\nwrote', OUT);
})().catch((e) => { console.error(e); process.exitCode = 1; });
