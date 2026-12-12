// Matched creature-behaviour captures: the same seed, spot, clock, pack and
// camera rule on any build, so a before/after pair differs only by the AI.
// Each scene replays the real update loop; the camera tracks the nearest
// wolf the way a player would. Full-page shots, so the HUD is included.
//
//   node tools/creature-ai-shots.cjs <outDir> [label]
//
// Scenes:
//   pack-*   a pack of three 13-16 m out in the open, player standing
//   far-*    one wolf 19 m out, player standing (inside the old sight
//            radius, outside a still player's new one)
// Writes <outDir>/<label>-<scene>.png and <label>-states.json.

const fs = require('node:fs');
const puppeteer = require('./puppeteer.cjs');
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/creature-ai-shots';
const LABEL = process.argv[3] || 'shot';

const STAGE = `
const g = window.__game;
const cm = g.creatures;
const DT = 1 / 60;
const ground = (x, z) => g.world.heightAt(x, z);
window.__qa = {
  clear() {
    for (const l of [...cm.live.values()]) { cm.live.delete(l.c.id); g.scene.remove(l.c.group); }
    cm.pending.length = 0;
    g.world.creatures.clear();
    if (cm.noiseQ) cm.noiseQ.length = 0;
    if ('noiseEv' in cm) cm.noiseEv = null;
  },
  home() {
    g.player.pos.set(0, ground(0, 0), 0);
    g.player.vel.set(0, 0, 0);
    g.survival.stats.health = 100;
  },
  place(id, x, z) {
    const cid = cm.spawnAt(id, x, z);
    const c = cid && cm.live.get(cid).c;
    if (!c) return null;
    c.group.rotation.y = Math.atan2(g.player.pos.x - x, g.player.pos.z - z);
    return c;
  },
  // Track the nearest live wolf with the view, then step one frame.
  step() {
    cm.pending.length = 0;
    let best = null, bd = 1e9;
    for (const l of cm.live.values()) {
      const p = l.c.group.position;
      const d = Math.hypot(p.x - g.player.pos.x, p.z - g.player.pos.z);
      if (l.c.state !== 'dead' && d < bd) { bd = d; best = l.c; }
    }
    if (best) {
      const p = best.group.position;
      const dx = p.x - g.player.pos.x, dz = p.z - g.player.pos.z;
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.atan2(p.y + 0.4 - (g.player.pos.y + 1.62), Math.max(1, bd));
    }
    g.player.vel.set(0, 0, 0);
    g.survival.stats.health = 100; // stay alive through the whole scene
    g.update(DT);
  },
  snapshot() {
    const out = [];
    for (const l of cm.live.values()) {
      const c = l.c, p = c.group.position;
      out.push({ state: c.state, d: +Math.hypot(p.x - g.player.pos.x, p.z - g.player.pos.z).toFixed(1),
        awareness: c.brain ? +c.brain.awareness.toFixed(2) : null });
    }
    const pips = [...document.querySelectorAll('#detect .det')].filter((e) => !e.hidden).map((e) => e.dataset.level + '@' + e.dataset.bearing);
    return { creatures: out, hud: pips };
  },
};
`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const states = {};
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(() => {
      window.requestAnimationFrame = () => 1;
    });
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    await page.waitForFunction(() => window.__game.creatures.protos.has('wolf'), { timeout: 60000, polling: 100 });
    states.renderer = await page.evaluate(() => {
      const gl = document.querySelector('canvas').getContext('webgl2');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    await page.evaluate(new Function(STAGE));
    // Stream the world in around the spot first.
    await page.evaluate(() => {
      const g = window.__game;
      g.input.locked = true;
      window.__qa.home();
      for (let i = 0; i < 240; i++) g.update(1 / 60);
      g.time = 0.4 * 600;
    });
    const shoot = async (scene) => {
      await page.evaluate(() => window.__game.render());
      await page.screenshot({ path: `${OUT}/${LABEL}-${scene}.png` });
      states[scene] = await page.evaluate(() => window.__qa.snapshot());
      console.log(scene, JSON.stringify(states[scene]));
    };
    const scene = async (name, setup, marks) => {
      await page.evaluate((setup) => {
        window.__qa.clear();
        window.__qa.home();
        window.__game.time = 0.4 * 600;
        new Function('qa', setup)(window.__qa);
      }, setup);
      let t = 0;
      for (const [at, label] of marks) {
        const n = Math.round((at - t) * 60);
        await page.evaluate((n) => { for (let i = 0; i < n; i++) window.__qa.step(); }, n);
        t = at;
        await shoot(`${name}-${label}`);
      }
    };
    // East-north-east of the spawn is open ground on seed 123.
    await scene('pack', `
      qa.place('wolf', 14, -4);
      qa.place('wolf', 15.5, -1);
      qa.place('wolf', 13, -7);
    `, [[0.5, '1-notice'], [1.2, '2-alert'], [2.6, '3-stalk'], [5, '4-circle'], [7.5, '5-charge']]);
    await scene('far', `qa.place('wolf', 18.5, -4);`, [[2.5, 'idle-check']]);
  } finally {
    fs.writeFileSync(`${OUT}/${LABEL}-states.json`, JSON.stringify(states, null, 1));
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
