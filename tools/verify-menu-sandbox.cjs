// GRIT menu / pause / sandbox verification — headless puppeteer.
//
// Validates the v0.11 work:
//   - start menu layout (mode + character sections, selection state)
//   - Escape/pause flow (overlay shown on lock release, click-to-resume
//     re-locks, Q opens a menu above the pause screen, Escape closes it)
//   - sandbox mode (full kit, 64 slots, display ring + building cluster,
//     frozen stats, separate save key)
//   - survival regression (24 slots, rock kit, no display)
// and captures screenshots of the menu, pause screen and sandbox display.
//
// Usage: node tools/verify-menu-sandbox.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const OUT = process.argv[2] || '/tmp/opencode/grit-menu';

// Page-side helpers (game present; harmless before Play).
const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const overlay = document.getElementById('overlay');
const canvas = document.querySelector('canvas');
// Simulate the browser releasing pointer lock (what Escape does natively).
const releaseLock = () => {
  Object.defineProperty(document, 'pointerLockElement', { value: null, configurable: true });
  document.dispatchEvent(new Event('pointerlockchange'));
};
// Deterministic re-lock: the overlay click handler calls input.lock().
const stubLock = () => {
  g.input.lock = () => {
    window.__lockCalls = (window.__lockCalls || 0) + 1;
    g.input.locked = true;
    g.input.onLockChange(true);
    return Promise.resolve(true);
  };
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // Console 404 text carries no URL — track 404s via responses instead.
  page.on('response', (r) => {
    if (r.status() === 404 && !r.url().includes('favicon')) pageErrors.push('404: ' + r.url());
  });
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !t.includes('favicon') && !t.includes('404')) pageErrors.push('console: ' + t);
  });

  // Freeze the rAF loop before the app loads: callbacks are collected, never fired.
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  // ================================================================ sandbox
  await page.goto(require('./preview-url.cjs')('?sandbox=1&fresh=1&seed=123'), { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!document.querySelector(".menu-shell")', { timeout: 30000, polling: 100 });

  const results = [];
  const CTX = {};
  const run = async (name, body, asyncBody = false) => {
    let detail;
    try {
      const wrap = asyncBody
        ? 'return (async function () { ' + H + '\n' + body + '\n})();'
        : 'return (function () { ' + H + '\n' + body + '\n})();';
      detail = await page.evaluate(new Function('ctx', wrap), CTX);
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 220));
    return detail;
  };

  const shot = async (name, body) => {
    const pos = await page.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + body + '\n})();'), CTX);
    await page.screenshot({ path: OUT + '-' + name + '.png' });
    console.log('SHOT  ' + name + '  ' + JSON.stringify(pos).slice(0, 160));
    return pos;
  };

  // ------------------------------------------------------------ menu layout
  await run('menu: DOM structure, sandbox preselected (?sandbox=1)', `
    const shell = document.querySelector('.menu-shell');
    const modeS = document.getElementById('mode-survival');
    const modeX = document.getElementById('mode-sandbox');
    const genM = document.getElementById('gender-m');
    const genF = document.getElementById('gender-f');
    const play = document.getElementById('play-btn');
    // Play starts disabled and enables when the asset set finishes loading.
    // Wait for that: with a warm disk cache the load can complete before the
    // check runs, which used to flake the play.disabled assertion.
    let enabled = false;
    for (let i = 0; i < 300 && !enabled; i++) {
      enabled = !play.disabled;
      if (!enabled) await new Promise((r) => setTimeout(r, 100));
    }
    return {
      ok: !!shell && !!modeS && !!modeX && !!genM && !!genF && !!play && enabled &&
        modeX.classList.contains('selected') && !modeS.classList.contains('selected') &&
        genM.classList.contains('selected') && !genF.classList.contains('selected'),
      sandboxSelected: modeX.classList.contains('selected'),
      maleSelected: genM.classList.contains('selected'),
      playEnabled: enabled,
    };
  `, true);

  await shot('menu-sandbox-selected', `
    return { phase: 'menu', mode: 'sandbox' };
  `);

  await run('menu: mode + gender clicks toggle selection', `
    document.getElementById('mode-survival').click();
    const s1 = document.getElementById('mode-survival').classList.contains('selected');
    const s2 = !document.getElementById('mode-sandbox').classList.contains('selected');
    document.getElementById('gender-f').click();
    const f1 = document.getElementById('gender-f').classList.contains('selected');
    const f2 = !document.getElementById('gender-m').classList.contains('selected');
    document.getElementById('mode-sandbox').click(); // restore for the play
    document.getElementById('gender-m').click();
    return { ok: s1 && s2 && f1 && f2, s1, s2, f1, f2 };
  `);

  await shot('menu-survival-selected', `
    document.getElementById('mode-survival').click();
    return { phase: 'menu', mode: 'survival' };
  `);

  // The screenshot above left survival selected — restore sandbox for the play.
  await page.evaluate(() => document.getElementById('mode-sandbox').click());

  // ------------------------------------------------------------------ play
  await page.waitForFunction('!document.getElementById("play-btn").disabled', { timeout: 120000, polling: 100 });
  await page.click('#play-btn');
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  await run('play: game starts in sandbox, overlay hidden, resume screen', `
    return {
      ok: g.sandbox === true && overlay.classList.contains('hidden') &&
        g.inventory.size === 64 && !!overlay.querySelector('.resume-hint'),
      sandbox: g.sandbox, size: g.inventory.size,
      overlayHidden: overlay.classList.contains('hidden'),
      resumeHint: !!overlay.querySelector('.resume-hint'),
    };
  `);

  // ------------------------------------------------------------- pause flow
  await run('pause: lock release (Escape) shows the overlay', `
    g.input.locked = true;
    releaseLock();
    return {
      ok: g.input.locked === false && !overlay.classList.contains('hidden'),
      locked: g.input.locked,
      overlayShown: !overlay.classList.contains('hidden'),
    };
  `);

  await shot('pause-screen', `
    return { phase: 'paused' };
  `);

  const real = await run('pause: real requestPointerLock from overlay (informational)', `
    const realOk = await Promise.race([
      g.input.lock(),
      new Promise((r) => setTimeout(r, 3000)).then(() => 'timeout'),
    ]);
    await new Promise((r) => setTimeout(r, 500));
    const nowLocked = g.input.locked;
    return {
      // Headless: the promise resolves but pointerlockchange never fires, so the
      // overlay can't hide. The meaningful signal is that the request was
      // accepted (no cooldown rejection); a real browser then hides the overlay.
      ok: realOk === true,
      realOk, nowLocked,
      overlayHidden: overlay.classList.contains('hidden'),
      via: nowLocked ? 'real-lock' : 'not-locked',
    };
  `, true);

  if (!real.overlayHidden) {
    await run('pause: overlay click re-locks (stub) and hides the overlay', `
      stubLock();
      overlay.click();
      return {
        ok: overlay.classList.contains('hidden') && g.input.locked === true && (window.__lockCalls || 0) >= 1,
        lockCalls: window.__lockCalls || 0,
        overlayHidden: overlay.classList.contains('hidden'),
        locked: g.input.locked,
      };
    `);
  }

  await run('pause: Q opens the menu above the overlay, Escape closes it', `
    releaseLock();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }));
    const opened = g.menus.open;
    const hiddenAfterQ = overlay.classList.contains('hidden');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    const closed = !g.menus.open;
    const shownAfterEsc = !overlay.classList.contains('hidden');
    return { ok: opened && hiddenAfterQ && closed && shownAfterEsc, opened, hiddenAfterQ, closed, shownAfterEsc };
  `);

  await run('pause: resume after the menu (stub lock) hides the overlay', `
    stubLock();
    overlay.click();
    return {
      ok: overlay.classList.contains('hidden') && g.input.locked === true,
      overlayHidden: overlay.classList.contains('hidden'),
      locked: g.input.locked,
    };
  `);

  // ------------------------------------------------------------- sandbox kit
  await run('sandbox: full kit in 64 slots, weapons on the hotbar', `
    const hot = g.inventory.slots.slice(0, 6);
    const counts = {
      wood: g.inventory.count('wood'),
      stone: g.inventory.count('stone'),
      ammo_12: g.inventory.count('ammo_12'),
      campfire: g.inventory.count('campfire'),
      foundation: g.inventory.count('foundation'),
      food: g.inventory.count('food'),
    };
    return {
      ok: g.sandbox === true && g.inventory.size === 64 &&
        JSON.stringify(hot) === JSON.stringify(['pistol', 'rifle', 'sniper', 'shotgun', 'spear', 'bow']) &&
        counts.wood === 500 && counts.stone === 100 && counts.ammo_12 === 100 &&
        counts.campfire === 5 && counts.foundation === 50 && counts.food === 10,
      hot, counts,
    };
  `);

  await run('sandbox: display ring group with pedestals + labels', `
    const grp = g.scene.getObjectByName('sandbox-display');
    return {
      ok: !!grp && grp.children.length > 100,
      children: grp ? grp.children.length : 0,
    };
  `);

  await run('sandbox: building cluster placed, campfire lit', `
    const placed = g.world.placedList();
    const cx = Math.floor(g.player.pos.x), cz = Math.floor(g.player.pos.z);
    const fire = g.world.placedAt(cx, cz - 5);
    const types = {};
    for (const p of placed) types[p.type] = (types[p.type] || 0) + 1;
    return {
      ok: placed.length >= 14 && !!fire && fire.type === 'campfire' && (fire.extra?.lit ?? 0) > 0,
      placed: placed.length, types,
      fireLit: fire ? +(fire.extra?.lit ?? 0).toFixed(2) : null,
    };
  `);

  await run('sandbox: stats frozen at 100 while playing (10 s of updates)', `
    g.input.locked = true;
    const s0 = { ...g.survival.stats };
    steps(600);
    const s1 = { ...g.survival.stats };
    return { ok: JSON.stringify(s0) === JSON.stringify(s1), s0, s1 };
  `);

  await run('sandbox: saves to the sandbox key only', `
    steps(10);
    const s1 = localStorage.getItem('grit-save-v1');
    const s2 = localStorage.getItem('grit-save-v1-sandbox');
    return {
      ok: s2 !== null && s1 === null,
      survivalKey: s1 === null ? 'null' : 'set(' + s1.length + 'b)',
      sandboxKey: s2 === null ? 'null' : 'set(' + s2.length + 'b)',
    };
  `);

  // ------------------------------------------------------------ screenshots
  await shot('fp-spawn', `
    g.input.locked = true;
    g.input.yaw = 0; g.input.pitch = -0.12;
    steps(400);
    g.render();
    return { x: +g.player.pos.x.toFixed(1), y: +g.player.pos.y.toFixed(1), z: +g.player.pos.z.toFixed(1) };
  `);

  await shot('overhead', `
    g.input.locked = true;
    g.input.yaw = 0; g.input.pitch = 0;
    steps(3);
    const sp = g.player.pos;
    g.character.group.visible = false;
    const cam = g.camera;
    cam.position.set(sp.x, sp.y + 12, sp.z + 16);
    cam.lookAt(sp.x, sp.y, sp.z - 2);
    g.renderer.render(g.scene, cam);
    return { sp: [ +sp.x.toFixed(1), +sp.y.toFixed(1), +sp.z.toFixed(1) ] };
  `);

  await shot('pedestal-rifle', `
    g.input.locked = true;
    g.input.yaw = 0; g.input.pitch = 0;
    steps(3);
    const sp = g.player.pos;
    const a = (1 / 37) * Math.PI * 2; // rifle pedestal (i=1)
    const px = sp.x + Math.sin(a) * 11;
    const pz = sp.z - Math.cos(a) * 11;
    const py = ground(px, pz);
    g.character.group.visible = false;
    const cam = g.camera;
    cam.position.set(px + 0.9, py + 1.8, pz + 2.4);
    cam.lookAt(px, py + 1.35, pz);
    g.renderer.render(g.scene, cam);
    return { px: +px.toFixed(1), py: +py.toFixed(1), pz: +pz.toFixed(1) };
  `);

  // ==================================================== survival regression
  const ctx2 = await browser.createBrowserContext();
  const page2 = await ctx2.newPage();
  await page2.setViewport({ width: 1280, height: 720 });
  const pageErrors2 = [];
  page2.on('pageerror', (e) => pageErrors2.push(e.message));
  page2.on('response', (r) => {
    if (r.status() === 404 && !r.url().includes('favicon')) pageErrors2.push('404: ' + r.url());
  });
  page2.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !t.includes('favicon') && !t.includes('404')) pageErrors2.push('console: ' + t);
  });
  await page2.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page2.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'), { waitUntil: 'load', timeout: 60000 });
  await page2.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  let surv;
  try {
    surv = await page2.evaluate(new Function('ctx', 'return (function () { ' + H + '\n' + `
      return {
        ok: g.sandbox === false && g.inventory.size === 24 &&
          g.inventory.count('rock') === 1 &&
          !g.scene.getObjectByName('sandbox-display') &&
          g.world.placedList().length === 0,
        sandbox: g.sandbox, size: g.inventory.size,
        rock: g.inventory.count('rock'),
        display: !!g.scene.getObjectByName('sandbox-display'),
        placed: g.world.placedList().length,
      };
    ` + '\n})();'), CTX);
  } catch (e) {
    surv = { ok: false, error: String(e).slice(0, 300) };
  }
  results.push({ name: 'survival regression: 24 slots, rock kit, no display', ok: surv.ok === true });
  console.log((surv.ok ? 'PASS' : 'FAIL') + '  survival regression: 24 slots, rock kit, no display  ' + JSON.stringify(surv).slice(0, 220));

  // ------------------------------------------------------------------ report
  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors (sandbox): ' + JSON.stringify(pageErrors.slice(0, 5)));
  if (pageErrors2.length) console.log('page errors (survival): ' + JSON.stringify(pageErrors2.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
