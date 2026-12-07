// Water shading prototype captures + frame cost. Same loaded coast frame for
// every mode; only the water uniforms change.
// GRIT_URL=<built preview> node water-shots.cjs OUT_PREFIX [--swift]
const p = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const fs = require('fs');
const OUT = process.argv[2] || '/tmp/opencode/grit-water';
const SWIFT = process.argv.includes('--swift');
(async () => {
  const b = await p.launch({headless:SWIFT, executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args:['--no-sandbox', ...(SWIFT?['--enable-unsafe-swiftshader']:['--use-angle=gl','--ozone-platform=x11','--ignore-gpu-blocklist','--disable-software-rasterizer'])],
    protocolTimeout:900000});
  try {
    const page = await b.newPage(); await page.setViewport({width:1440,height:810});
    await page.evaluateOnNewDocument((swift) => { window.requestAnimationFrame = (c) => 0; window.__swift = swift; }, SWIFT);
    await page.goto(process.env.GRIT_URL + '/?menu=0&fresh=1&seed=123&time=12');
    await page.waitForFunction('window.__game', {polling:100, timeout:120000});
    await page.evaluate(() => {
      const g = window.__game, W = window.__worldgen, T = window.__THREE;
      g.creatures.update = () => {};
      g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      g.input.lock();
      // First beach cell with open water within 10 m.
      let spot = null;
      for (let r = 0; r < 400 && !spot; r += 4) for (let a = 0; a < 24 && !spot; a++) {
        const x = Math.round(8 + Math.cos(a/24*Math.PI*2)*r), z = Math.round(8 + Math.sin(a/24*Math.PI*2)*r);
        const h = g.world.heightAt(x,z);
        if (h < 12.2 || h > 13.4) continue;
        for (let k = 0; k < 8; k++) {
          const wx = x + Math.cos(k/8*Math.PI*2)*10, wz = z + Math.sin(k/8*Math.PI*2)*10;
          if (g.world.heightAt(wx,wz) < 11.5) { spot = {x,z,wx,wz}; break; }
        }
      }
      if (!spot) throw Error('no coast found');
      g.player.pos.set(spot.x, g.world.heightAt(spot.x,spot.z), spot.z);
      g.player.vel.set(0,0,0);
      const eye = new T.Vector3(); g.player.eyePosition(eye);
      const dx = spot.wx-eye.x, dy = 12.35-eye.y, dz = spot.wz-eye.z;
      g.input.yaw = Math.atan2(-dx,-dz);
      g.input.pitch = Math.max(-1.2, Math.min(1.2, Math.asin(dy/Math.hypot(dx,dy,dz))));
      for (let i = 0; i < (window.__swift ? 300 : 900); i++) g.update(1/60);
      g.renderer.compile(g.scene, g.camera);
      for (let i = 0; i < (window.__swift ? 2 : 10); i++) g.render();
      window.__coast = spot;
    });
    const modes = { off:[0,0,0], absorb:[1,0,0], foam:[0,1,0], all:[1,1,1] };
    // Ramp GPU clocks and compile any variants before measuring anything.
    await page.evaluate(() => { const g = window.__game, u = g.waterUniforms; u.uAbsorb.value=1; u.uFoam.value=1; u.uReflect.value=1; for (let i=0;i<60;i++) g.render(); });
    const results = {};
    for (let round = 0; round < 2; round++) for (const [name,[a,f,r]] of Object.entries(modes)) {
      const m = await page.evaluate((a,f,r,swift) => {
        const g = window.__game, u = g.waterUniforms;
        u.uAbsorb.value=a; u.uFoam.value=f; u.uReflect.value=r;
        for (let i=0;i<3;i++) g.render();
        if (swift) return {medianMs:null,p95Ms:null};
        const gl=g.renderer.getContext(), t=[];
        for (let i=0;i<40;i++){const s=performance.now();g.render();gl.finish();t.push(performance.now()-s);}
        t.sort((x,y)=>x-y); return {medianMs:+t[20].toFixed(2),p95Ms:+t[38].toFixed(2)};
      }, a, f, r, SWIFT);
      if (round === 0) await page.screenshot({path:`${OUT}-${name}.png`});
      const prev = results[name];
      results[name] = !prev || (m.medianMs !== null && m.medianMs < prev.medianMs) ? m : prev;
    }
    fs.writeFileSync(OUT+'.json', JSON.stringify(results,null,2));
    console.log(JSON.stringify(results));
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
