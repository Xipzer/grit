// Seed 123, generation 2. Replay a dry shore-to-annex camera path with a
// fixed simulation step so adaptive quality cannot trade detail for time.
// GRIT_URL=<built preview> node tools/shore-town-profile.cjs OUTPUT.json [runs]
const fs = require('fs');
const puppeteer = require('./puppeteer.cjs');
const url = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
(async () => {
  const out = [];
  const browser = await puppeteer.launch({headless:true,
    executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args:['--no-sandbox','--use-angle=gl','--ozone-platform=x11','--ignore-gpu-blocklist','--disable-software-rasterizer','--window-position=-3200,-200','--window-size=1280,800','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'],
    protocolTimeout:600000});
  try {
    for (let run = 0; run < Number(process.argv[3] || 3); run++) {
      const page = await browser.newPage();
      await page.setViewport({width:1280,height:720});
      await page.evaluateOnNewDocument(() => {
        window.nextFrame = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = () => 0;
      });
      await page.goto(url); await page.waitForFunction('window.__game',{polling:100,timeout:120000});
      const result = await page.evaluate(async () => {
        const g = window.__game, w = g.world, dt = 1/60, frames = 480;
        const end = window.__monuments.sites(123).find(s => s.type === 'space_center');
        const start = {x:-3098,z:3814};
        const yaw = Math.atan2(start.x-end.x,start.z-end.z);
        const gl = g.renderer.getContext();
        const renderer = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
        if (/swiftshader|llvmpipe/i.test(renderer)) throw Error(renderer);
        const pose = t => {
          const x = start.x+(end.x-start.x)*t, z = start.z+(end.z-start.z)*t;
          g.player.pos.set(x,w.heightAt(x,z)+0.1,z); g.player.vel.set(0,0,0);
          g.player.yaw = g.input.yaw = yaw; g.player.pitch = g.input.pitch = -0.06;
        };
        pose(0);
        for (let i=0;i<65;i++) g.update(dt);
        const townChunk = () => w.getChunk(Math.floor(end.x/64), Math.floor(end.z/64));
        if (townChunk()) throw Error('town already resident');
        const next = () => new Promise(window.nextFrame);
        for (let i=0;i<30;i++) { await next(); g.update(dt); g.render(); }
        let buildStart = 0, terrainMs = 0;
        const builds = [], samples = [];
        const ensure = w.ensureChunk.bind(w), objects = w.generateObjects.bind(w);
        w.ensureChunk = (x,z,s) => {
          buildStart = performance.now(); const c = ensure(x,z,s);
          builds.push({x,z,terrainMs,ms:performance.now()-buildStart}); return c;
        };
        // Between ensureChunk entry and generateObjects: terrain geometry,
        // mesh construction and scene.add. No props or batch work yet.
        w.generateObjects = (...args) => { terrainMs = performance.now()-buildStart; return objects(...args); };
        let prev;
        for (let i=1;i<=frames;i++) {
          await next(); const begin = performance.now();
          if (prev) prev.frame = begin-prev.begin;
          pose(i/frames); const a = performance.now(), b = builds.length;
          g.update(dt); const c = performance.now(); g.render();
          prev = {begin, update:c-a, submit:performance.now()-c, built:builds.length-b};
          samples.push(prev);
          if (!w.getChunk(Math.floor(g.player.pos.x/64),Math.floor(g.player.pos.z/64))?.mesh) throw Error('missing ground');
        }
        await next(); prev.frame = performance.now()-prev.begin;
        const chunk = townChunk();
        if (g.renderDistance !== 4 || !chunk || ![...w.entries()].some(c=>c.casters.some(m=>m.userData.model==='annex-panel'))) throw Error('incomplete streamed annex');
        // Post-timing content signature: all resident terrain vertex data
        // and indices, including normals and the eight material weights.
        let hash=2166136261;
        for (const c of [...w.entries()].sort((a,b)=>a.cx-b.cx||a.cz-b.cz)) {
          const geo = c.mesh.geometry;
          for (const attr of [...Object.values(geo.attributes),geo.index]) {
            const buf = attr.array;
            for (const byte of new Uint8Array(buf.buffer,buf.byteOffset,buf.byteLength)) hash = Math.imul(hash^byte,16777619);
          }
        }
        const stats = a => {
          const sorted=a.slice().sort((x,y)=>x-y);
          return Object.fromEntries([['p50',0.5],['p95',0.95],['p99',0.99],['max',1]].map(([k,p])=>[k,+sorted[Math.ceil(a.length*p)-1].toFixed(2)]));
        };
        return {renderer,start,end,builds,samples,signature:hash>>>0,summary:{built:builds.length,frame:stats(samples.map(s=>s.frame)),
          streamFrame:stats(samples.filter(s=>s.built).map(s=>s.frame)), update:stats(samples.map(s=>s.update)),
          build:stats(builds.map(s=>s.ms)),terrain:stats(builds.map(s=>s.terrainMs))}};
      });
      out.push(result); console.log(JSON.stringify({signature:result.signature,...result.summary}));
      fs.writeFileSync(process.argv[2], JSON.stringify(out)); await page.close();
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
