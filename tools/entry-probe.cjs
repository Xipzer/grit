// GRIT_URL=http://localhost:4174 node tools/entry-probe.cjs swift|hardware [pairs]
// Normal menu, click immediately on enable. Each fresh Chrome profile is visited
// twice (new tab, same HTTP cache). No simulated frames or gameplay shortcut.
const puppeteer = require('./puppeteer.cjs');
const url = require('./preview-url.cjs')('?fresh=1&seed=123&time=12');
const hardware = process.argv[2] === 'hardware';
const pairs = Number(process.argv[3] || 3);

(async () => {
  for (let i = 1; i <= pairs; i++) {
    const browser = await puppeteer.launch({
      executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
      headless: true,
      args: ['--no-sandbox', ...(hardware ? ['--ozone-platform=x11','--use-angle=gl','--ignore-gpu-blocklist','--disable-software-rasterizer','--window-position=-3200,-200','--window-size=1280,800','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'] : ['--enable-unsafe-swiftshader'])],
    });
    try {
      for (const visit of ['cold','return']) {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 720 });
        const cdp = await page.createCDPSession();
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline:false, latency:20, downloadThroughput:12500000, uploadThroughput:12500000 });
        await page.evaluateOnNewDocument(() => {
          performance.setResourceTimingBufferSize(4000);
          document.addEventListener('DOMContentLoaded', () => {
            const play = document.getElementById('play-btn');
            const observer = new MutationObserver(() => {
              if (play.disabled) return;
              observer.disconnect(); play.click();
            });
            observer.observe(play, {attributes:true, attributeFilter:['disabled']});
          });
          Object.defineProperty(window, '__game', {configurable:true, set(g) {
            Object.defineProperty(window, '__game', {value:g, writable:true, configurable:true});
            // Game's constructor has updated, streamed and rendered once.
            // Require an actual spawn mesh, collision surface and completed GL work.
            const p = g.player.pos, chunk = g.world.getChunk(Math.floor(p.x/64),Math.floor(p.z/64));
            if (!chunk?.mesh?.geometry || !Number.isFinite(g.world.heightAt(p.x,p.z))) throw Error('spawn not ready');
            const gl = g.renderer.getContext();
            gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
            const readyMs = Math.round(performance.now());
            const entries = performance.getEntriesByType('resource').filter(r => new URL(r.name).origin === location.origin && new URL(r.name).pathname.startsWith('/assets/'));
            const bytes = entries.reduce((n,r) => n+r.transferSize,0);
            window.entryResult = { readyMs, bytes, entries:entries.length, renderer:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) };
          }});
        });
        await page.goto(url,{waitUntil:'domcontentloaded',timeout:120000});
        await page.waitForFunction('window.entryResult',{timeout:180000,polling:100});
        const r = await page.evaluate(() => window.entryResult);
        if (hardware === /swiftshader|llvmpipe|software/i.test(r.renderer)) throw Error(`unexpected renderer: ${r.renderer}`);
        console.log(JSON.stringify({i, visit, ...r}));
        await page.close();
      }
    } finally { await browser.close(); }
  }
})().catch(e => { console.error(e); process.exitCode=1; });
