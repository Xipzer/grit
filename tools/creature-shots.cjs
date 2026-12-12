// Matched creature presentation captures: the same spot, camera, state and
// pose for each species, so before/after differ only by styling.
// Usage: node tools/creature-shots.cjs <outDir> [species ...]
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/creature-shots';
const SPECIES = process.argv.slice(3).length ? process.argv.slice(3) : ['wolf', 'skeleton', 'cow'];

(async () => {
  const browser = await pp.launch({
    headless: true, // never open a window (house rule)
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  try {
    fs.mkdirSync(OUT, { recursive: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url);
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 90000 });
    await page.waitForFunction(ids => ids.every(id => window.__game.creatures.protos.has(id)), { timeout: 60000, polling: 100 }, SPECIES);
    // Warm-up frame: the first render of a session can come out black
    // while shaders compile.
    await page.evaluate(() => { window.__game.render(); window.__game.render(); });
    await (await page.$('canvas')).screenshot({ path: `${OUT}/.warmup.png` });
    // The first staged shot can still come out black, so the first species
    // is staged once as a throwaway warm-up before the real captures.
    for (const [warm, species] of [[true, SPECIES[0]], ...SPECIES.map((s) => [false, s])]) {
      for (const state of warm ? ['idle'] : ['idle', 'attack']) {
        const ok = await page.evaluate(({ species, state }) => {
          const g = window.__game;
          g.input.locked = true;
          for (const id of [...g.creatures.live.keys()]) g.creatures.despawn(id);
          g.creatures.pending.length = 0;
          const x = Math.round(g.player.pos.x), z = Math.round(g.player.pos.z - 12);
          const key = `${Math.floor(x / 64)},${Math.floor(z / 64)}`;
          g.creatures.chunkSpawns.set(key, [{ species, x, z }]);
          g.creatures.pending.unshift({ s: { species, x, z }, chunk: key });
          let l;
          for (let i = 0; i < 400; i++) {
            g.update(1 / 60);
            l = [...g.creatures.live.values()].find(e => e.c.species.id === species);
            if (l) break;
          }
          if (!l) return false;
          const c = l.c;
          const y = g.world.heightAt(x, z);
          // Frame by species size so a fox and a cow both fill the shot.
          let dist = Math.max(2.2, Math.min(7, c.species.size * 2.2));
          const T = window.__THREE;
          // Two passes: the first measures where present() puts the body
          // (flyers hover) and how big it is, the second aims at that centre.
          let aimY = y + c.species.size * 0.5;
          for (let pass = 0; pass < 2; pass++) {
            c.group.position.set(x, y, z);
            g.player.pos.set(x, y, z + dist);
            g.player.vel.set(0, 0, 0);
            g.input.yaw = 0;
            g.input.pitch = Math.atan2(aimY - (y + g.player.eyeHeight), dist);
            g.update(1 / 60);
            c.group.position.set(x, y, z);
            c.state = state; c.t = 0;
            c.attackT = state === 'attack' ? 0.05 : 0;
            c.hitDealt = false;
            c.playStateClip(state);
            // Side-on pose so before/after shots are matched regardless of AI facing.
            c.group.rotation.y = Math.PI / 2;
            c.mixer.update(state === 'attack' ? 0.12 : 0.4);
            if (c.present) c.present();
            c.group.updateMatrixWorld(true);
            const box = new T.Box3().setFromObject(c.group);
            aimY = (box.min.y + box.max.y) / 2;
            // Second pass frames the posed body (a perched eagle folds its wings).
            const sz = box.getSize(new T.Vector3());
            dist = Math.max(1.2, Math.min(40, Math.max(sz.x, sz.y, sz.z) * 2.2));
          }
          g.render();
          return true;
        }, { species, state });
        if (!ok) throw new Error(`could not stage ${species} ${state}`);
        const canvas = await page.$('canvas');
        if (warm) { await canvas.screenshot({ path: `${OUT}/.warmup.png` }); continue; }
        await canvas.screenshot({ path: `${OUT}/${species}-${state}.png` });
        console.log(`${species}-${state} -> ${OUT}/${species}-${state}.png`);
      }
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
