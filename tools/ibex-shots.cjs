// Matched captures of the Crag Ibex beside an existing species, plus a
// rock-biome spawn scan. Before the species exists the same slot holds the
// llama whose GLB it reuses, so the pair shows exactly what it adds (tint,
// size). Same seed, spot and camera. Usage: node tools/ibex-shots.cjs <outDir>
const fs = require('node:fs');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/ibex-shots';

(async () => {
  const browser = await pp.launch({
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
    await page.waitForFunction(
      () => window.__game.creatures.protoCount() === window.__species.length,
      { polling: 200, timeout: 120000 },
    );
    const info = await page.evaluate(() => {
      const g = window.__game, T = window.__terrain;
      g.input.locked = true;
      const has = window.__species.some((s) => s.id === 'ibex');
      const stand = has ? 'ibex' : 'llama';

      // Open flat ground near spawn for a clean, well-lit pair shot.
      let flat = null;
      for (let r = 4; r <= 220 && !flat; r += 5) for (let a = 0; a < 24 && !flat; a++) {
        const ang = (a / 24) * Math.PI * 2;
        const x = g.player.pos.x + Math.cos(ang) * r, z = g.player.pos.z + Math.sin(ang) * r;
        if (g.world.heightAt(x, z) < 13 || g.world.slopeAt(x, z) >= 0.12) continue;
        if (g.world.objectsNear(x, z, 4).length) continue;
        flat = { x, z };
      }
      if (!flat) throw new Error('no flat spot');
      const camZ = flat.z + 5.5;
      g.player.spawn(flat.x, g.world.heightAt(flat.x, camZ) + 0.02, camZ);
      for (let i = 0; i < 120; i++) g.update(1 / 60);

      const stage = (species) => {
        // Spawn away from the player: the manager refuses pops within 10 m.
        const sx = flat.x + 18, sz = flat.z + 18;
        const key = `${Math.floor(sx / 64)},${Math.floor(sz / 64)}`;
        g.creatures.chunkSpawns.set(key, [{ species, x: sx, z: sz }]);
        g.creatures.pending.unshift({ s: { species, x: sx, z: sz }, chunk: key });
        for (let i = 0; i < 300; i++) {
          g.update(1 / 60);
          if ([...g.creatures.live.values()].some((e) => e.c.species.id === species)) break;
        }
      };
      // Empty the live budget first: 120 streamed frames can fill all 48
      // slots and starve the staged pairs.
      for (const id of [...g.creatures.live.keys()]) g.creatures.despawn(id);
      g.creatures.pending.length = 0;
      stage('skeleton');
      stage(stand);

      const pose = (species, x, z) => {
        const l = [...g.creatures.live.values()].find((e) => e.c.species.id === species);
        if (!l) return null;
        const c = l.c;
        const y = g.world.heightAt(x, z);
        c.group.position.set(x, y - c.proto.feetOff, z);
        c.group.rotation.y = Math.atan2(flat.x - x, camZ - z); // face the camera
        c.state = 'idle'; c.t = 0; c.attackT = 0; c.hitDealt = false;
        c.playStateClip('idle');
        c.mixer.update(0.4);
        if (c.present) c.present();
        return { species: c.species.id, name: c.species.name, hp: c.hp };
      };
      const staged = [
        pose('skeleton', flat.x - 1.9, flat.z),
        pose(stand, flat.x + 1.9, flat.z),
      ];
      const eye = g.world.heightAt(flat.x, camZ) + g.player.eyeHeight;
      g.input.yaw = 0;
      g.input.pitch = Math.atan2(g.world.heightAt(flat.x, flat.z) + 0.9 - eye, 5.5);
      g.render();

      // Rock-biome spawn proof: the same pure table the manager streams,
      // evaluated over the rock-chunk grid (deterministic, no streamer luck).
      const seed = g.seed;
      let rockSpawn = null;
      if (window.__spawnForChunk) {
        let rockChunks = 0, rockSpawns = 0, rockWithSpecies = 0;
        const rockTally = {};
        for (let cx = -40; cx <= 40; cx++) for (let cz = -40; cz <= 40; cz++) {
          const x = cx * 64 + 32, z = cz * 64 + 32;
          if (T.biomeAt(x, z, seed) !== 'rock') continue;
          rockChunks++;
          for (const s of window.__spawnForChunk(cx, cz, seed)) {
            if (T.biomeAt(s.x, s.z, seed) !== 'rock') continue;
            rockSpawns++;
            rockTally[s.species] = (rockTally[s.species] ?? 0) + 1;
            if (s.species === stand) rockWithSpecies++;
          }
        }
        rockSpawn = { rockChunks, rockSpawns, rockWithSpecies, rockTally };
      }
      return {
        flat: { x: +flat.x.toFixed(1), z: +flat.z.toFixed(1) }, stand, staged, rockSpawn,
      };
    });
    console.log(JSON.stringify(info));
    const canvas = await page.$('canvas');
    await canvas.screenshot({ path: `${OUT}/pair.png` });
    console.log('pair ->', `${OUT}/pair.png`);
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
