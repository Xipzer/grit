// GRIT world map render (headless) — top-down view of the finite island
// world, drawn from the real worldgen mask + terrain height.
//
// Usage: node tools/world-map-shot.cjs [out.png]
// Requires: npm run build && npm run preview (see GRIT_URL).

const fs = require('fs');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = process.env.GRIT_URL || 'http://localhost:4178/?menu=0&fresh=1&seed=123&time=12';
const OUT = process.argv[2] || '/tmp/grit-world-map.png';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 1100 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });

  const dataUrl = await page.evaluate(() => {
    const g = window.__game;
    const W = window.__worldgen;
    const def = W.worldFor(g.seed);
    const SIZE = 1000;
    const extent = def.extent + 300;
    const span = extent * 2;
    const cv = document.createElement('canvas');
    cv.width = SIZE;
    cv.height = SIZE;
    const ctx = cv.getContext('2d');
    const px = (x) => ((x + extent) / span) * SIZE;

    // Sea background.
    const sea = ctx.createRadialGradient(SIZE / 2, SIZE / 2, SIZE * 0.2, SIZE / 2, SIZE / 2, SIZE * 0.75);
    sea.addColorStop(0, '#1d5f8a');
    sea.addColorStop(1, '#0a2338');
    ctx.fillStyle = sea;
    ctx.fillRect(0, 0, SIZE, SIZE);

    // Terrain, sampled from the real heightfield.
    const step = 4;
    for (let py = 0; py < SIZE; py += step) {
      for (let pxx = 0; pxx < SIZE; pxx += step) {
        const x = (pxx / SIZE) * span - extent;
        const z = (py / SIZE) * span - extent;
        const mask = W.landMaskAt(x, z, def);
        if (mask <= 0.01) continue;
        const h = g.world.heightAt(x, z);
        let col;
        if (h < 12) col = mask > 0.4 ? 'rgba(40,110,150,0.55)' : null;
        else {
          const biome = W.biomeAt(x, z, g.seed);
          col = {
            grass: '#5d8a42', forest: '#3f6b34', desert: '#d8c79c',
            snow: '#eef2f6', rock: '#8b8b7d',
          }[biome] || '#5d8a42';
          if (h < 14.5 && mask < 0.9) col = '#d8c79c'; // beach
        }
        if (!col) continue;
        ctx.fillStyle = col;
        ctx.fillRect(pxx, py, step, step);
      }
    }

    // Extent boundary.
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([6, 6]);
    ctx.strokeRect(px(-def.extent), px(-def.extent), px(def.extent) - px(-def.extent), px(def.extent) - px(-def.extent));
    ctx.setLineDash([]);

    // Monuments.
    const icon = { oil_rig: '🛢', space_center: '🚀', airdrop_pad: '📦' };
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    for (const m of def.monuments) {
      const x = px(m.x), y = px(m.z);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffcf5a';
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(icon[m.kind] || '?', x, y + 7);
    }

    // Spawn.
    const sx = px(def.spawn.x), sy = px(def.spawn.z);
    ctx.strokeStyle = '#63e6ff';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(sx, sy, 9, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sx - 14, sy); ctx.lineTo(sx + 14, sy);
    ctx.moveTo(sx, sy - 14); ctx.lineTo(sx, sy + 14); ctx.stroke();

    // Title + legend.
    ctx.fillStyle = 'rgba(6,16,26,0.72)';
    ctx.fillRect(16, 16, 360, 96);
    ctx.fillStyle = '#eaf4ff';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`GRIT world — seed ${def.seed}`, 32, 48);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = '#9fc3dd';
    ctx.fillText(`${def.islands.length} islands · ${def.monuments.length} monuments · ±${def.extent} m`, 32, 74);
    ctx.fillText(`parent island ~${((W.mainRadius * 2) / 1000).toFixed(1)} km across · dotted = world extent`, 32, 96);

    document.body.innerHTML = '';
    document.body.style.margin = '0';
    document.body.appendChild(cv);
    return cv.toDataURL('image/png');
  });

  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(OUT, Buffer.from(b64, 'base64'));
  console.log('wrote', OUT);
  await browser.close();
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
