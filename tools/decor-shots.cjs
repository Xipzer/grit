// Matched decor captures: the decor instance of a model nearest the seed-123
// spawn, framed at eye height, so before/after differ only by the model.
// Usage: node tools/decor-shots.cjs <outDir> [model[@biome] ...]   (default bush_1 bush_2)
// With @biome the player first moves to the nearest cell of that biome.
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/decor-shots';
const MODELS = process.argv.slice(3).length ? process.argv.slice(3) : ['bush_1', 'bush_2'];

(async () => {
  const browser = await pp.launch({
    headless: true, // never open a window (house rule)
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--mute-audio'],
  });
  try {
    fs.mkdirSync(OUT, { recursive: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
    for (const spec of MODELS) {
      const [model, biome] = spec.split('@');
      const info = await page.evaluate(({ model, biome }) => {
        const g = window.__game;
        if (biome) {
          const B = window.__terrain;
          search: for (let r = 16; r < 1400; r += 8) {
            for (let a = 0; a < 48; a++) {
              const t = (a / 48) * Math.PI * 2;
              const x = Math.cos(t) * r, z = Math.sin(t) * r;
              if (g.world.heightAt(x, z) > 13 && B.biomeAt(x, z, g.seed) === biome) {
                g.player.spawn(x, g.world.heightAt(x, z) + 0.02, z);
                break search;
              }
            }
          }
        }
        g.input.locked = true;
        g.creatures.setEnabled(false);
        for (const el of document.querySelectorAll('#hud,#overlay')) el.style.display = 'none';
        for (let i = 0; i < 240; i++) g.update(1 / 60);
        const geo = g.world.propGeos.get(model);
        const T = window.__THREE;
        const sp = g.player.pos.clone();
        const m = new T.Vector3();
        let best = null;
        const mat = new T.Matrix4();
        g.scene.traverse((o) => {
          if (!o.isInstancedMesh || o.geometry !== geo) return;
          for (let i = 0; i < o.count; i++) {
            o.getMatrixAt(i, mat);
            m.setFromMatrixPosition(mat).applyMatrix4(o.matrixWorld);
            const d = Math.hypot(m.x - sp.x, m.z - sp.z);
            if (d > 4 && (!best || d < best.d)) best = { d, x: m.x, y: m.y, z: m.z };
          }
        });
        if (!best) return null;
        const dist = 2.6;
        const cx = best.x, cz = best.z + dist;
        g.player.pos.set(cx, g.world.heightAt(cx, cz), cz);
        g.player.vel.set(0, 0, 0);
        g.input.yaw = 0;
        g.input.pitch = Math.atan2(best.y + 0.45 - (g.player.pos.y + g.player.eyeHeight), dist);
        for (let i = 0; i < 30; i++) g.update(1 / 60);
        g.render();
        return { x: best.x.toFixed(1), z: best.z.toFixed(1) };
      }, { model, biome });
      if (!info) throw new Error(`no ${model} instance near spawn`);
      const canvas = await page.$('canvas');
      await canvas.screenshot({ path: `${OUT}/${model}.png` });
      console.log(`${model}: ${info.x},${info.z} -> ${OUT}/${model}.png`);
    }
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
