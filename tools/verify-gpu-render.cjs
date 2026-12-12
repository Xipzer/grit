// GRIT GPU rendering gate — headless puppeteer.
//
// Rule (Xipz, 11 Dec 2026): browser batteries must render on the GPU, never
// SwiftShader on the CPU. A wrapper at
// ~/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome
// routes headless Chrome to the RTX 4070 SUPER through WSL Mesa d3d12.
//
// This battery boots the real game and reads the WebGL context's
// UNMASKED_RENDERER. It fails when the renderer is SwiftShader or llvmpipe,
// because that means the wrapper was bypassed, removed or broken and every
// later battery would silently measure the CPU path instead.
//
// CHROME_CPU=1 is a diagnostic override only (the wrapper honours it too):
// it lets a single run compare against the CPU path. Never use it for a gate.
//
// Usage: node tools/verify-gpu-render.cjs
// Requires: npm run build && npm run preview (port 4173), or GRIT_URL.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&seed=123&time=12');
const SOFTWARE = /swiftshader|llvmpipe/i;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ||
      process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    // The software fallback is allowed to exist so a broken GPU path shows up
    // as a measured SwiftShader renderer (a clear FAIL) instead of a boot
    // error. The wrapper's GPU flags take precedence when the GPU works.
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => {
      window.__rafCbs = [];
      window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
      window.cancelAnimationFrame = () => {};
    });
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
    const info = await page.evaluate(() => {
      const gl = window.__game.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        renderer: String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
        vendor: String(ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
        version: String(gl.getParameter(gl.VERSION)),
      };
    });
    const software = SOFTWARE.test(info.renderer) || SOFTWARE.test(info.vendor);
    const override = process.env.CHROME_CPU === '1';
    const ok = info.renderer.length > 0 && (!software || override);
    console.log((ok ? 'PASS' : 'FAIL') + `  gpu: renderer "${info.renderer}" vendor "${info.vendor}"` +
      (software ? (override ? ' (software allowed: CHROME_CPU=1 diagnostic)' : ' (SwiftShader/llvmpipe: browser batteries must render on the GPU)') : ''));
    process.exit(ok ? 0 : 1);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
