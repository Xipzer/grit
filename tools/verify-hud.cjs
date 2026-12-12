// GRIT HUD verification — headless puppeteer.
//
// Freezes the rAF loop and asserts the HUD contract against the DOM:
//   - dev readout: position, clock, seed and weather glyph
//   - compass tape transform tracks the heading (yaw -> degrees)
//   - vitals: HP value + low class, stamina/hunger/thirst/temp bar widths
//     and the cold->hot temperature colour
//   - hotbar: item icons, stack counts and the selected slot
//   - ammo readout: gun name, magazine, reserve, reload indicator
//   - target readout, harvest ring, pickup label, toast stack cap
//   - research indicator and the scoped crosshair fade
//   - settings depth: keybind rebind (live + persisted + swap + reset),
//     audio sliders (live bus gains + persisted), inventory drag and sort
//   - combat/menu depth: pooled damage numbers (headshot/kill variants,
//     world-to-screen projection), craft queue (order, live bar, background
//     drain, cancel/clear), search filters in the inventory and craft panels
//   - chat/social depth: channel tabs and system lines, auto-scroll pinning,
//     DOM cap vs log cap, Enter opens the line (text mode owns keys), Tab
//     switches channel, send routing, kill feed expiry, online list with
//     clan tags, per-session persistence
//   - world map: toggle (M, pause menu, Escape layering), drawn markers,
//     click-to-place / click-to-remove waypoints, per-device persistence
//     across a reload, compass pips at bearing and pinned to the edge;
//     island-chain framing, wheel/drag/pinch zoom and pan, zoom buttons
//   - accessibility: UI scale (live, clamped, persisted, compass fit),
//     colour-blind palettes measured under simulated deficiencies and
//     wired to the real HUD, sound captions, reload restores everything
//   - controller: a synthetic standard-mapping pad behind
//     navigator.getGamepads() drives play, menus, rebinding, the map,
//     pause/resume and the keyboard/controller prompt switch
//   - Rust-style inventory: merge/split/swap drags, the split control,
//     shift-click quick-move, the storage box (Loot all / Deposit all),
//     drop to ground and pick up, controller equivalents, and the online
//     receipt flow against a stubbed server
//   - storage box polish: names, fill warnings, crosshair contents
//     preview, the L shortcut and the documented key strip
//   - threat cues (creature awareness eye / edge ping, damage-direction
//     arcs), inventory keyboard + screen-reader access, controller focus
//     order
//   - death: solo recap and online death screen, the death marker, and
//     onboarding tips that retire once done
//
// Usage: node tools/verify-hud.cjs
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('./puppeteer.cjs');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const $ = (sel) => document.querySelector(sel);
const stats = () => ({ health: 42.4, hunger: 25, thirst: 75, temp: 25, stamina: 50 });
const hudUpdate = (opts = {}) => g.hud.update(
  DT,
  opts.pos || { x: 10.5, z: -3.25 },
  opts.yaw ?? 0,
  opts.time ?? 0.25,
  opts.seed ?? 123,
  opts.stats || stats(),
  opts.target === undefined ? null : opts.target,
  opts.harvest ?? 0,
  opts.weather || '',
  opts.scoped ?? 0,
);
const bar = (id) => document.querySelector('#ci-' + id + ' .bar-fill');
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
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const results = [];
  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (async function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    const ok = detail && detail.ok === true;
    results.push({ name, ok });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  ' + JSON.stringify(detail).slice(0, 260));
    return detail;
  };

  await run('setup: lock and settle', `
    g.input.locked = true;
    g.creatures.setEnabled(false);
    steps(5);
    return { ok: true };
  `);

  await run('readout: position, 12:00 clock, seed and weather glyph', `
    hudUpdate({ weather: '☀' });
    const text = $('#stats').textContent;
    return { ok: text.includes('x 10.5') && text.includes('z -3.3') && text.includes('12:00') && text.includes('seed 123') && text.includes('☀'), text };
  `);

  await run('compass: tape transform follows yaw (north, east, west)', `
    const xf = (yaw) => { hudUpdate({ yaw }); return parseInt($('#compass-tape').style.transform.match(/-?\\d+/)[0]); };
    const north = xf(0);
    const east = xf(-Math.PI / 2);
    const west = xf(Math.PI / 2);
    // Facing east (90 deg right) scrolls the tape left by 90 * 5px/deg = 450px;
    // facing west (90 deg left) scrolls it left by a further 180 * 5 = 900px.
    // Check the relative scroll (yaw tracking) — the absolute offset depends on
    // the compass element width (620px -> half 310), so it is not asserted.
    return { ok: (east - north) === -450 && (west - east) === -900, north, east, west };
  `);

  await run('vitals: HP value, low class, bar widths', `
    hudUpdate({ stats: stats() });
    const hp = $('#ci-hp-val').textContent;
    const low = $('#ci-hp').classList.contains('low');
    const widths = { stamina: bar('stamina').style.width, hunger: bar('hunger').style.width, thirst: bar('thirst').style.width, temp: bar('temp').style.width };
    hudUpdate({ stats: { health: 29.6, hunger: 0, thirst: 0, temp: 0, stamina: 0 } });
    const low2 = $('#ci-hp').classList.contains('low');
    return { ok: hp === '42' && !low && low2 && widths.stamina === '50%' && widths.hunger === '25%' &&
      widths.thirst === '75%' && widths.temp === '50%', hp, low, low2, widths };
  `);

  await run('vitals: temperature colour shifts cold -> neutral -> hot', `
    const color = (t) => { hudUpdate({ stats: { health: 100, hunger: 100, thirst: 100, temp: t, stamina: 100 } }); return bar('temp').style.background; };
    const cold = color(5), mid = color(25), hot = color(48);
    return { ok: cold !== mid && mid !== hot && cold !== hot, cold, mid, hot };
  `);

  await run('hotbar: icons, counts and the selected slot', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 60);
    g.inventory.add('pistol', 1);
    g.inventory.setSelected(1);
    g.hud.renderHotbar(g.inventory);
    const slots = [...document.querySelectorAll('#hotbar .slot')];
    const selected = slots.map((s, i) => s.classList.contains('selected') ? i : -1).filter((i) => i >= 0);
    return { ok: slots.length === 6 && slots[0].querySelector('.count').textContent === '60' &&
      selected.length === 1 && selected[0] === 1, selected,
      count0: slots[0].querySelector('.count').textContent };
  `);

  await run('ammo: gun name, magazine, reserve and reload indicator', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.weapon.set('');
    g.inventory.add('ammo_9', 20); g.inventory.add('pistol', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('pistol'));
    steps(1);
    g.hud.updateAmmo(g.weapon);
    const shown = $('#ammo').style.display;
    const name = $('#ammo .ammo-name').textContent;
    const mag = $('#ammo .ammo-mag').textContent;
    const reserve = $('#ammo .ammo-reserve').textContent;
    g.weapon.mag = 3;
    g.weapon.startReload(); steps(1); g.hud.updateAmmo(g.weapon);
    const reload = $('#ammo .ammo-reload').style.display;
    steps(120);
    g.hud.updateAmmo(g.weapon);
    const reloadAfter = $('#ammo .ammo-reload').style.display;
    return { ok: shown === 'block' && name === 'Pistol' && mag === '8' && reserve.includes('20') && reload === 'block' && reloadAfter === 'none',
      shown, name, mag, reserve, reload, reloadAfter };
  `);

  await run('target + harvest ring: shown when active, hidden when not', `
    hudUpdate({ target: { name: 'Oak Tree', hp: 5, maxHp: 10, hint: 'Chop' }, harvest: 0.5 });
    const tgt = $('#target');
    const tgtShown = tgt.style.display === 'block' && tgt.textContent.includes('Oak Tree') && tgt.textContent.includes('5/10');
    const ringShown = $('#ch-ring').style.display === 'block' && $('#ch-ring').style.background.includes('180deg');
    hudUpdate({ target: null, harvest: 0 });
    const hidden = tgt.style.display === 'none' && $('#ch-ring').style.display === 'none';
    return { ok: tgtShown && ringShown && hidden, tgtShown, ringShown, hidden };
  `);

  await run('pickup + toasts: label renders and the stack is capped at 6', `
    g.hud.pickup('wood', 6);
    const pickup = $('#pickup');
    const pickupOk = pickup.classList.contains('in') && pickup.textContent.includes('+6 Wood');
    for (let i = 0; i < 9; i++) g.hud.toast('toast ' + i, { kind: 'warn' });
    const live = [...document.querySelectorAll('#toasts .toast')].filter((t) => !t.classList.contains('out')).length;
    return { ok: pickupOk && live <= 6, pickupOk, live };
  `);

  await run('research indicator: visible while active, hidden otherwise', `
    const bp = window.__blueprints[0];
    g.research.active = bp.id; g.research.progress = 10;
    g.hud.updateResearch(g.research);
    const el = $('#research');
    const shown = el.style.display === 'block';
    const label = el.querySelector('.research-label').textContent;
    const width = el.querySelector('.research-fill').style.width;
    g.research.active = null; g.research.progress = 0;
    g.hud.updateResearch(g.research);
    return { ok: shown && label.includes(bp.name) && width !== '' && el.style.display === 'none', shown, label, width, hidden: el.style.display };
  `);

  await run('scope: crosshair fades out as the scope fades in', `
    const op = (s) => { hudUpdate({ scoped: s }); return $('#crosshair').style.opacity; };
    const a = op(0), b = op(1);
    return { ok: a === '1' && b === '0', a, b };
  `);

  // ---- sandbox UX sweep: feedback and menu hygiene -------------------
  await run('build tag: says why nothing can be placed instead of hiding', `
    g.interact.setBuildMode(true);
    g.input.pitch = 1.2; // straight up: no surface under the crosshair
    steps(5);
    const tag = $('#build-tag');
    const sky = { shown: tag.style.display !== 'none', bad: tag.classList.contains('bad'), text: tag.textContent };
    g.inventory.add('wood', 200);
    g.input.pitch = -1.2; // straight down: valid ground
    steps(5);
    const ground = { shown: tag.style.display !== 'none', bad: tag.classList.contains('bad'), text: tag.textContent };
    g.interact.setBuildMode(false);
    steps(2);
    return { ok: sky.shown && sky.bad && sky.text.includes('Aim at the ground') &&
      ground.shown && !ground.bad && ground.text.includes('PLACE'), sky, ground };
  `);

  await run('build refusal: a warn toast, not silence, when materials are short', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.interact.setBuildMode(true);
    g.input.pitch = -1.2;
    steps(5);
    g.interact.place();
    const last = [...document.querySelectorAll('#toasts .toast')].pop();
    const text = last ? last.textContent : '';
    const warn = last ? last.classList.contains('warn') : false;
    g.interact.setBuildMode(false);
    g.inventory.add('rock', 1);
    steps(2);
    return { ok: warn && /NEED|cannot|aim|place/i.test(text), text, warn };
  `);

  await run('solo target: no phantom Door prompt without a multiplayer', `
    g.menus.close();
    g.input.locked = true;
    g.input.pitch = -1.2;
    steps(3);
    const text = $('#target').style.display === 'none' ? '' : $('#target').textContent;
    return { ok: !text.includes('Door'), text };
  `);

  await run('menu focus: Escape closes from a focused slider', `
    g.menus.toggle('settings');
    $('#gfx-scale').focus();
    const focused = document.activeElement.id;
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    return { ok: focused === 'gfx-scale' && g.menus.open === null && document.activeElement === document.body,
      focused, open: g.menus.open, active: document.activeElement.id || document.activeElement.tagName };
  `);

  await run('menu shortcuts: P still works while a slider has focus', `
    g.menus.toggle('settings');
    $('#gfx-scale').focus();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true, cancelable: true }));
    const closed = g.menus.open === null;
    g.menus.toggle('settings');
    const reopened = g.menus.open === 'settings';
    g.menus.close();
    return { ok: closed && reopened, closed, reopened };
  `);

  // ---- dismissal: Escape peels one layer, never skips to the pause -----
  const pressKey = `
    const press = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
    const stubLock = () => {
      let locks = 0;
      const real = g.input.lock;
      g.input.lock = () => { locks++; g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
      return { count: () => locks, restore: () => { g.input.lock = real; } };
    };
  `;

  await run('dismissal: Escape closes a panel back into play, not into pause', `
    ${pressKey}
    g.menus.close();
    $('#overlay').classList.add('hidden');
    g.input.locked = true;
    press('KeyQ');
    const opened = g.menus.open === 'craft';
    g.input.locked = false; // opening a menu releases the pointer
    const lock = stubLock();
    press('Escape');
    const closed = g.menus.open === null;
    const resumed = lock.count() === 1 && $('#overlay').classList.contains('hidden');
    lock.restore();
    return { ok: opened && closed && resumed, opened, closed, locks: lock.count() };
  `);

  await run('dismissal: Escape cancels an inventory selection before closing', `
    ${pressKey}
    g.menus.close();
    $('#overlay').classList.add('hidden');
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 3);
    g.menus.toggle('inv');
    $('#menu-inv .inv-slot').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const selected = $('#menu-inv .inv-slot.sel') !== null;
    press('Escape');
    const stillOpen = g.menus.open === 'inv';
    const cleared = $('#menu-inv .inv-slot.sel') === null;
    g.input.locked = false;
    const lock = stubLock();
    press('Escape');
    const closed = g.menus.open === null;
    lock.restore();
    return { ok: selected && stillOpen && cleared && closed, selected, stillOpen, cleared, closed };
  `);

  await run('dismissal: the opening key toggles its own panel', `
    ${pressKey}
    g.menus.close();
    $('#overlay').classList.add('hidden');
    press('Tab');
    const opened = g.menus.open === 'inv';
    g.input.locked = false;
    const lock = stubLock();
    press('Tab');
    const closed = g.menus.open === null;
    lock.restore();
    return { ok: opened && closed, opened, closed };
  `);

  await run('dismissal: Escape leaves build mode before pausing', `
    ${pressKey}
    g.menus.close();
    $('#overlay').classList.add('hidden');
    g.input.locked = true;
    g.interact.setBuildMode(true);
    press('Escape');
    const off = !g.interact.buildMode;
    const noMenu = g.menus.open === null;
    const notPaused = $('#overlay').classList.contains('hidden');
    return { ok: off && noMenu && notPaused, off, noMenu, notPaused };
  `);

  await run('dismissal: Escape on the pause screen resumes', `
    ${pressKey}
    g.menus.close();
    $('#overlay').classList.remove('hidden');
    g.input.locked = false;
    const lock = stubLock();
    press('Escape');
    const resumed = lock.count() === 1;
    lock.restore();
    $('#overlay').classList.add('hidden');
    g.input.locked = true;
    return { ok: resumed, locks: lock.count() };
  `);

  await run('inventory: a tap selects, shows the detail strip and the swap hint', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 7);
    g.menus.toggle('inv');
    const first = $('#menu-inv .inv-slot');
    first.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const detail = $('#menu-inv .item-detail').textContent;
    const hint = $('#menu-inv .menu-sub').textContent;
    const sel = $('#menu-inv .inv-slot.sel') !== null;
    g.menus.close();
    return { ok: detail.includes('Wood') && hint.includes('selected') && sel, detail, hint, sel };
  `);

  await run('crafting: a tap on a recipe inspects it', `
    g.menus.toggle('craft');
    const row = $('#menu-craft .recipe[data-item]');
    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const detail = $('#menu-craft .item-detail').textContent;
    g.menus.close();
    return { ok: detail.length > 0 && !detail.includes('Inspect a recipe'), detail: detail.slice(0, 80) };
  `);

  await run('build bar: key hints are visible in the HUD', `
    g.interact.setBuildMode(true);
    steps(1);
    const hint = $('#buildbar .bhint');
    const text = hint ? hint.textContent : '';
    g.interact.setBuildMode(false);
    return { ok: !!hint && text.includes('place') && text.includes('material'), text };
  `);

  await run('eat/drink: a full belly and dry land still answer', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('food', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('food'));
    g.survival.stats.hunger = 100;
    g.interact.eat();
    const eatToast = [...document.querySelectorAll('#toasts .toast')].pop();
    g.player.inWater = false;
    g.interact.drink();
    const drinkToast = [...document.querySelectorAll('#toasts .toast')].pop();
    return { ok: eatToast.textContent.includes('Not hungry') && drinkToast.textContent.includes('Stand in water'),
      eat: eatToast.textContent, drink: drinkToast.textContent };
  `);

  await run('integration: g.update keeps the HUD in sync with live state', `
    g.survival.stats.health = 77;
    g.input.locked = true;
    steps(2);
    const hp = $('#ci-hp-val').textContent;
    const text = $('#stats').textContent;
    return { ok: hp === '77' && text.includes('seed 123'), hp, text };
  `);

  // ---- settings depth: keybinds, audio and inventory tools -----------
  await run('keybinds: rebinding a move key applies live, persists and swaps conflicts', `
    const press = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
    const kbBtn = (action) => document.querySelector('#menu-settings button[data-keybind="' + action + '"]');
    g.menus.close();
    g.menus.toggle('settings');
    document.querySelector('#menu-settings button[data-set-tab="keys"]').click();
    const tabShown = kbBtn('forward') !== null;
    kbBtn('forward').click();
    const waiting = kbBtn('forward') ? kbBtn('forward').textContent : '';
    press('KeyI');
    const rebound = g.keybinds.forward === 'KeyI';
    const saved = JSON.parse(localStorage.getItem('grit-keybinds-v1') || '{}').forward;
    g.input.stickY = 0;
    g.input.keys.clear(); g.input.keys.add('KeyI');
    const movesNew = g.input.moveForward() === 1;
    g.input.keys.clear(); g.input.keys.add('KeyW');
    const oldDead = g.input.moveForward() === 0;
    // A key already in use swaps with its owner instead of double-binding.
    kbBtn('interact').click();
    press('KeyI');
    const swapped = g.keybinds.interact === 'KeyI' && g.keybinds.forward === 'KeyE';
    document.querySelector('#menu-settings button[data-keybind-reset]').click();
    const reset = g.keybinds.forward === 'KeyW' && g.keybinds.interact === 'KeyE'
      && JSON.parse(localStorage.getItem('grit-keybinds-v1') || '{}').forward === 'KeyW';
    g.input.keys.clear();
    g.menus.close();
    return { ok: tabShown && waiting.includes('Press') && rebound && saved === 'KeyI' && movesNew && oldDead && swapped && reset,
      tabShown, waiting, rebound, saved, movesNew, oldDead, swapped, reset };
  `);

  await run('audio: sliders drive the live buses and persist', `
    return (async () => {
      await g.audio.init();
      const set = (id, v) => {
        const el = document.getElementById(id);
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return document.getElementById(id + '-val').textContent;
      };
      g.menus.close();
      g.menus.toggle('settings');
      document.querySelector('#menu-settings button[data-set-tab="audio"]').click();
      const masterOut = set('aud-master', 40);
      const musicOut = set('aud-music', 30);
      const saved = JSON.parse(localStorage.getItem('grit-audio-v1') || '{}');
      await new Promise((r) => setTimeout(r, 300));
      const masterGain = g.audio.master.gain.value;
      const musicGain = g.audio.musicBus.gain.value;
      // Back to the defaults so the page ends where it started.
      set('aud-master', 80);
      set('aud-music', 100);
      await new Promise((r) => setTimeout(r, 300));
      const restored = Math.abs(g.audio.master.gain.value - 0.8) < 0.02
        && Math.abs(g.audio.musicBus.gain.value - 1) < 0.02;
      g.menus.close();
      return { ok: masterOut === '40%' && musicOut === '30%' && saved.master === 0.4 && saved.music === 0.3
        && Math.abs(masterGain - 0.4) < 0.02 && Math.abs(musicGain - 0.3) < 0.02 && restored,
        masterOut, musicOut, saved, masterGain, musicGain, restored };
    })();
  `);

  await run('inventory: dragging a stack onto another slot moves it', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 5);
    g.menus.close();
    g.menus.toggle('inv');
    const slots = [...document.querySelectorAll('#menu-inv .inv-slot')];
    const opts = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 10 };
    slots[0].dispatchEvent(new PointerEvent('pointerdown', opts));
    window.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: 60, clientY: 60 }));
    const ghost = document.querySelector('.inv-ghost') !== null;
    slots[7].dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: 70, clientY: 70 }));
    const over = slots[7].classList.contains('drag-over');
    slots[7].dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, clientX: 70, clientY: 70 }));
    const moved = g.inventory.slots[7] === 'wood' && g.inventory.counts[7] === 5 && g.inventory.slots[0] === null;
    const ghostGone = document.querySelector('.inv-ghost') === null;
    // The click a browser synthesizes after a drag must not also select.
    document.querySelector('#menu-inv .inv-slot').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const noStraySelect = document.querySelector('#menu-inv .inv-slot.sel') === null;
    g.menus.close();
    return { ok: ghost && over && moved && ghostGone && noStraySelect, ghost, over, moved, ghostGone, noStraySelect };
  `);

  await run('inventory: sort merges stacks, rarest first, hotbar untouched', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.slots[0] = 'rock'; g.inventory.counts[0] = 1; // hotbar keeps its order
    g.inventory.slots[6] = 'wood'; g.inventory.counts[6] = 5;
    g.inventory.slots[7] = 'sniper'; g.inventory.counts[7] = 1;
    g.inventory.slots[8] = 'wood'; g.inventory.counts[8] = 3;
    g.inventory.slots[9] = 'scrap'; g.inventory.counts[9] = 2;
    g.inventory.slots[10] = 'pistol'; g.inventory.counts[10] = 1;
    g.menus.close();
    g.menus.toggle('inv');
    document.querySelector('#menu-inv button[data-sort="bag"]').click();
    const bag = g.inventory.slots.slice(6, 12);
    const wood = g.inventory.slots[9] === 'wood' ? g.inventory.counts[9] : -1;
    g.menus.close();
    return { ok: g.inventory.slots[0] === 'rock' && bag[0] === 'sniper' && bag[1] === 'pistol'
      && bag[2] === 'scrap' && bag[3] === 'wood' && wood === 8 && bag[4] === null,
      hotbar0: g.inventory.slots[0], bag, wood };
  `);

  // ---- combat and menu depth: damage numbers, queue, search ----------
  await run('damage numbers: pooled and capped, headshot and kill variants', `
    g.input.locked = true;
    g.input.yaw = 0; g.input.pitch = 0;
    steps(1);
    for (let i = 0; i < 40; i++) g.hud.damageNumber(100 + i, 100, 10, i % 3 === 0 ? 'head' : 'body');
    const nodes = document.querySelectorAll('.dmg-num').length;
    const active = g.hud.dmgActive.length;
    const pooled = nodes <= 32 && active <= 32;
    g.hud.damageNumber(200, 200, 25, 'head');
    const head = g.hud.dmgActive[g.hud.dmgActive.length - 1];
    const headOk = head.classList.contains('head') && head.textContent === '-25';
    g.hud.damageNumber(210, 210, 99, 'head-kill');
    const kill = g.hud.dmgActive[g.hud.dmgActive.length - 1];
    const killOk = kill.classList.contains('kill') && kill.classList.contains('head');
    // The combat path projects a world hit point onto the screen.
    g.camera.updateMatrixWorld(true);
    g.camera.matrixWorldInverse.copy(g.camera.matrixWorld).invert();
    g.showDamageNumber(g.player.pos.x, g.player.pos.y + 1, g.player.pos.z - 5, 7, 'body');
    const projected = [...document.querySelectorAll('.dmg-num')].some((el) => el.textContent === '-7');
    return { ok: pooled && headOk && killOk && projected, nodes, active, headOk, killOk, projected };
  `);

  await run('craft queue: jobs run in order with a live progress bar', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 300);
    g.menus.close(); g.menus.toggle('craft');
    const qbtn = () => document.querySelector('#menu-craft button[data-queue="campfire"]');
    const hasBtn = !!qbtn();
    qbtn().click(); qbtn().click();
    const queued = g.craftQueue.length === 2;
    const strip = !!document.querySelector('.craft-queue .cq-active');
    steps(30);
    const mid = parseInt(document.querySelector('.cq-active .cq-fill').style.width, 10);
    steps(24);
    const one = g.inventory.count('campfire') === 1;
    const left = g.craftQueue.length === 1;
    // The queue drains while the menu is closed.
    g.menus.close();
    steps(50);
    const two = g.inventory.count('campfire') === 2 && g.craftQueue.length === 0;
    return { ok: hasBtn && queued && strip && mid > 40 && mid < 80 && one && left && two,
      hasBtn, queued, strip, mid, one, left, two };
  `);

  await run('craft queue: cancel a waiting job, clear the rest', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 300);
    g.menus.close(); g.menus.toggle('craft');
    const add = () => document.querySelector('#menu-craft button[data-queue="campfire"]').click();
    add(); add(); add();
    const three = g.craftQueue.length === 3;
    document.querySelector('button[data-queue-cancel="2"]').click();
    const afterCancel = g.craftQueue.length === 2;
    document.querySelector('button[data-queue-clear]').click();
    const afterClear = g.craftQueue.length === 0 && !document.querySelector('.craft-queue');
    const wood = g.inventory.count('wood');
    g.menus.close();
    return { ok: three && afterCancel && afterClear && wood === 300, three, afterCancel, afterClear, wood };
  `);

  await run('search: filters inventory and recipes, Escape clears first', `
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 3); g.inventory.add('stone', 2); g.inventory.add('pistol', 1);
    g.menus.close(); g.menus.toggle('inv');
    const input = document.querySelector('#inv-search');
    input.value = 'wood';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const slots = [...document.querySelectorAll('#menu-inv .inv-slot')];
    const woodIdx = g.inventory.slots.indexOf('wood');
    const dimmed = slots.filter((s) => s.classList.contains('filtered')).length;
    const woodShown = !slots[woodIdx].classList.contains('filtered');
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    const cleared = input.value === '' && document.querySelectorAll('#menu-inv .inv-slot.filtered').length === 0;
    const stillOpen = g.menus.open === 'inv';
    g.menus.close(); g.menus.toggle('craft');
    const csearch = document.querySelector('#craft-search');
    csearch.value = 'campfire';
    csearch.dispatchEvent(new Event('input', { bubbles: true }));
    const visible = [...document.querySelectorAll('#menu-craft .recipe[data-search]')].filter((r) => !r.classList.contains('filtered'));
    const only = visible.length > 0 && visible.every((r) => r.dataset.search.includes('campfire'));
    const campfireShown = visible.some((r) => r.dataset.item === 'campfire');
    csearch.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    const craftCleared = csearch.value === '' && document.querySelectorAll('#menu-craft .recipe.filtered').length === 0;
    g.menus.close();
    return { ok: dimmed === 23 && woodShown && cleared && stillOpen && only && campfireShown && craftCleared,
      dimmed, woodShown, cleared, stillOpen, only, campfireShown, craftCleared };
  `);

  // ---- chat and social depth -----------------------------------------
  await run('chat: channels render their own tab, system entries in every tab', `
    g.menus.close();
    g.input.locked = true;
    g.chat.clear();
    g.chatPanel.setTab('global');
    g.receiveChat(1, 'Ana', 'hello there', 'global');
    g.receiveChat(2, 'Bo', 'psst nearby', 'local');
    g.reportDeath('Cy', 'Bo');
    g.receiveChat(3, '<b>Mallory</b>', '<img src=x onerror=alert(1)>', 'global');
    const lines = () => [...document.querySelectorAll('#chat-feed .chat-line')];
    const injected = lines().find((l) => l.textContent.includes('Mallory'));
    const escaped = !!injected && !injected.querySelector('img') && !injected.querySelector('b') &&
      injected.textContent.includes('<img src=x onerror=alert(1)>');
    const inGlobal = lines().map((l) => l.textContent);
    const ana = inGlobal.some((t) => t.includes('Ana') && t.includes('hello there'));
    const boHidden = !inGlobal.some((t) => t.includes('psst nearby'));
    const death = inGlobal.some((t) => t.includes('Cy was killed by Bo'));
    document.querySelector('#chat-tabs button[data-chat-tab="local"]').click();
    const inLocal = lines().map((l) => l.textContent);
    const bo = inLocal.some((t) => t.includes('Bo') && t.includes('psst nearby'));
    const anaHidden = !inLocal.some((t) => t.includes('hello there'));
    const deathLocal = inLocal.some((t) => t.includes('Cy was killed by Bo'));
    const tabOn = document.querySelector('#chat-tabs button[data-chat-tab="local"]').classList.contains('on');
    document.querySelector('#chat-tabs button[data-chat-tab="global"]').click();
    return { ok: ana && boHidden && death && bo && anaHidden && deathLocal && tabOn && escaped,
      ana, boHidden, death, bo, anaHidden, deathLocal, tabOn, escaped };
  `);

  await run('chat: auto-scroll pins to the newest line until the reader scrolls up', `
    g.chat.clear();
    g.chatPanel.setTab('global');
    for (let i = 0; i < 60; i++) g.receiveChat(1, 'Ana', 'line ' + i, 'global');
    const feed = document.querySelector('#chat-feed');
    const overflows = feed.scrollHeight > feed.clientHeight + 40;
    const pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24;
    feed.scrollTop = 0;
    g.receiveChat(1, 'Ana', 'while reading', 'global');
    const stayed = feed.scrollTop === 0;
    feed.scrollTop = feed.scrollHeight;
    g.receiveChat(1, 'Ana', 'back at the bottom', 'global');
    const rePinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24;
    const last = [...feed.querySelectorAll('.chat-line')].pop().textContent;
    return { ok: overflows && pinned && stayed && rePinned && last.includes('back at the bottom'),
      overflows, pinned, stayed, rePinned, last };
  `);

  await run('chat: the feed keeps the last 100 lines while the log keeps 200', `
    g.chat.clear();
    for (let i = 0; i < 130; i++) g.receiveChat(1, 'Ana', 'flood ' + i, 'global');
    const dom = document.querySelectorAll('#chat-feed .chat-line').length;
    const log = g.chat.messages.length;
    const last = [...document.querySelectorAll('#chat-feed .chat-line')].pop().textContent;
    const first = document.querySelector('#chat-feed .chat-line').textContent;
    return { ok: dom === 100 && log === 130 && last.includes('flood 129') && first.includes('flood 30'),
      dom, log, last, first };
  `);

  await run('chat: the input opens on Enter, owns the keys, Tab switches channel', `
    const press = (code, opts = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...opts }));
    g.menus.close();
    g.input.locked = true;
    g.chat.clear();
    g.chatPanel.setTab('global');
    press('Enter');
    const input = document.querySelector('#chat-input');
    const opened = !input.classList.contains('hidden') && document.activeElement === input;
    const textMode = g.input.textMode;
    g.input.keys.clear();
    press('KeyW');
    const noMove = !g.input.keys.has('KeyW');
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }));
    const local = g.chat.tab === 'local';
    input.value = 'hello world';
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }));
    const closed = input.classList.contains('hidden') && !g.input.textMode;
    const note = [...document.querySelectorAll('#chat-feed .chat-line')].pop().textContent;
    const soloNote = note.includes('Chat is for online worlds');
    return { ok: opened && textMode && noMove && local && closed && soloNote,
      opened, textMode, noMove, local, closed, note };
  `);

  await run('chat: a sent line goes to the network on the active channel', `
    const input = document.querySelector('#chat-input');
    const sent = [];
    const real = g.multiplayer;
    g.multiplayer = { chat: (t, c) => sent.push([t, c]) };
    g.chatPanel.open();
    g.chatPanel.setTab('local');
    input.value = 'over here';
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }));
    g.chatPanel.open();
    g.chatPanel.setTab('global');
    input.value = 'everyone';
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }));
    g.multiplayer = real;
    return { ok: sent.length === 2 && sent[0][0] === 'over here' && sent[0][1] === 'local'
      && sent[1][0] === 'everyone' && sent[1][1] === 'global', sent };
  `);

  await run('chat: kill feed renders and expires', `
    return new Promise((resolve) => {
      document.querySelector('#killfeed').innerHTML = '';
      g.chatPanel.killTtl = 40;
      g.reportDeath('Ana', 'Bo');
      const el = document.querySelector('#killfeed .kf-entry');
      const shown = !!el && el.querySelector('.kf-killer').textContent === 'Bo'
        && el.querySelector('.kf-victim').textContent === 'Ana';
      setTimeout(() => {
        g.chatPanel.killTtl = 8000;
        const gone = document.querySelector('#killfeed .kf-entry') === null;
        resolve({ ok: shown && gone, shown, gone });
      }, 700);
    });
  `);

  await run('chat: the online list shows clan tags, self first, and hides when empty', `
    g.chatPanel.setPlayers([
      { id: 7, name: 'Bo', clan: null },
      { id: 3, name: 'Ana', clan: 'RAID', self: true },
    ]);
    const panel = document.querySelector('#playerlist');
    const rows = [...panel.querySelectorAll('.pl-row')];
    const shown = !panel.classList.contains('hidden') && rows.length === 2;
    const tag = rows[0].querySelector('.pl-clan')?.textContent;
    const noTag = rows[1].querySelector('.pl-clan') === null;
    const self = rows[0].classList.contains('pl-self');
    const count = document.querySelector('#playerlist-count').textContent;
    g.chatPanel.setPlayers([]);
    const hidden = panel.classList.contains('hidden');
    return { ok: shown && tag === '[RAID]' && noTag && self && count === '2' && hidden,
      shown, tag, noTag, self, count, hidden };
  `);

  await run('chat: the log persists for the browser session and restores', `
    g.chat.clear();
    g.chatPanel.setTab('global');
    g.receiveChat(1, 'Ana', 'persist me', 'global');
    g.chatPanel.setTab('local');
    const saved = JSON.parse(sessionStorage.getItem('grit-chat-v1') || 'null');
    const fresh = new g.chat.constructor();
    const restored = fresh.loadSaved();
    const last = fresh.messages[fresh.messages.length - 1];
    return { ok: saved && saved.messages.length === g.chat.messages.length && saved.tab === 'local'
      && restored && last.text === 'persist me' && fresh.tab === 'local',
      savedCount: saved?.messages.length, tab: saved?.tab, restored, last: last?.text, freshTab: fresh.tab };
  `);

  // ---- world map and waypoints -----------------------------------------
  const mapH = `
    const press = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
    const canvas = document.querySelector('#map-canvas');
    const M = g.worldMap;
    const client = (wx, wz) => {
      const r = canvas.getBoundingClientRect();
      return { x: r.left + M.worldToPxX(wx) / 640 * r.width, y: r.top + M.worldToPxZ(wz) / 640 * r.height };
    };
    const clickAt = (wx, wz) => {
      const c = client(wx, wz);
      canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: c.x, clientY: c.y }));
    };
    const px = (wx, wz) => {
      const ctx = canvas.getContext('2d');
      return [...ctx.getImageData(Math.round(M.worldToPxX(wx)), Math.round(M.worldToPxZ(wz)), 1, 1).data];
    };
    const ptr = (type, id, x, y, kind = 'mouse') => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: id, pointerType: kind, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: x, clientY: y, isPrimary: id === 1 }));
    const metresPerCss = () => 2 * M.view.half / canvas.getBoundingClientRect().width;
  `;

  await run('map: M toggles the panel, Escape closes it back to play', `
    ${mapH}
    g.menus.close();
    $('#overlay').classList.add('hidden');
    g.input.locked = true;
    press('KeyM');
    const opened = g.worldMap.active && !$('#map-panel').classList.contains('hidden');
    g.input.locked = false;
    let locks = 0;
    const real = g.input.lock;
    g.input.lock = () => { locks++; g.input.locked = true; return Promise.resolve(true); };
    press('Escape');
    const closed = !g.worldMap.active && $('#map-panel').classList.contains('hidden');
    press('KeyM');
    const reopened = g.worldMap.active;
    press('KeyM');
    const toggled = !g.worldMap.active;
    g.input.lock = real;
    return { ok: opened && closed && locks === 1 && reopened && toggled, opened, closed, locks, reopened, toggled };
  `);

  await run('map: the pause menu opens the map and closing returns to pause', `
    ${mapH}
    g.menus.close();
    $('#overlay').classList.remove('hidden');
    g.input.locked = false;
    $('#map-btn').click();
    const opened = g.worldMap.active && $('#overlay').classList.contains('hidden');
    press('Escape');
    const backToPause = !g.worldMap.active && !$('#overlay').classList.contains('hidden');
    $('#overlay').classList.add('hidden');
    g.input.locked = true;
    return { ok: opened && backToPause, opened, backToPause };
  `);

  await run('map: draws the island, monuments, base and the player', `
    ${mapH}
    g.setWaypoints([]);
    for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id);
    const bx = Math.floor(g.player.pos.x) + 600, bz = Math.floor(g.player.pos.z);
    for (const [dx, dz] of [[0, 0], [2, 0], [0, 2]]) {
      g.world.setPlaced({ id: g.world.placedKey(bx + dx, bz + dz), type: 'foundation', x: bx + dx, y: g.world.heightAt(bx + dx, bz + dz), z: bz + dz, rot: 0 });
    }
    g.toggleMap();
    const sites = window.__monuments.sites(g.seed);
    // A real ocean point inside the frame, from the land mask itself.
    const def = window.__worldgen.worldFor(g.seed);
    const f = M.frame;
    let seaPt = null;
    for (let t = 0.97; t > 0.5 && !seaPt; t -= 0.05) {
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const x = f.cx + sx * f.half * t, z = f.cz + sz * f.half * t;
        if (window.__worldgen.landMaskAt(x, z, def) === 0) { seaPt = [x, z]; break; }
      }
    }
    const sea = px(seaPt[0], seaPt[1]);
    const island = px(0, 0);
    const base = px(bx + 0.7, bz + 0.7);
    const site = sites[0];
    const mon = site ? px(site.x, site.z + 0) : null;
    const you = px(g.player.pos.x, g.player.pos.z);
    g.toggleMap();
    for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id);
    const amber = (c) => c && c[0] > 180 && c[1] > 110 && c[2] < 120;
    return { ok: sea[2] > sea[0] && island[1] > sea[1] && amber(base) && you[0] > 200 && you[1] > 200 && you[2] > 200
      && sites.length > 0, sea, island, base, you, mon, sites: sites.length };
  `);

  await run('waypoints: a click places one at the world spot, a click on it removes it', `
    ${mapH}
    g.setWaypoints([]);
    g.toggleMap();
    clickAt(1200, -800);
    const placed = g.waypoints.length === 1;
    const w = g.waypoints[0] || {};
    const near = Math.abs(w.x - 1200) < 40 && Math.abs(w.z + 800) < 40;
    const pin = px(w.x + 4 * 2 * M.view.half / 640, w.z - 13 * 2 * M.view.half / 640);
    clickAt(2400, 2400);
    const two = g.waypoints.length === 2 && g.waypoints[1].id === 2;
    clickAt(w.x, w.z);
    const removed = g.waypoints.length === 1 && g.waypoints[0].id === 2;
    g.toggleMap();
    return { ok: placed && near && two && removed && pin[0] > 200 && pin[1] > 150,
      placed, w, near, two, removed, pin };
  `);

  await run('waypoints: every edit is saved to this device', `
    g.setWaypoints([{ id: 3, x: 500, z: -250, label: 'Camp' }]);
    const saved = JSON.parse(localStorage.getItem('grit-waypoints-v1') || '[]');
    g.setWaypoints([]);
    const cleared = JSON.parse(localStorage.getItem('grit-waypoints-v1') || 'null');
    return { ok: saved.length === 1 && saved[0].x === 500 && saved[0].z === -250 && saved[0].label === 'Camp'
      && Array.isArray(cleared) && cleared.length === 0, saved, cleared };
  `);

  await run('map framing: opens on the island chain, not the whole world', `
    ${mapH}
    g.toggleMap();
    const f = M.frame;
    const zoom1 = Math.abs(M.zoom - 1) < 1e-9 && M.view.half === f.half;
    const def = window.__worldgen.worldFor(g.seed);
    // Every land sample and every monument must sit inside the frame.
    let land = 0, outside = 0;
    for (let i = 0; i < 96; i++) for (let j = 0; j < 96; j++) {
      const x = -9500 + (i + 0.5) * (19000 / 96), z = -9500 + (j + 0.5) * (19000 / 96);
      if (window.__worldgen.landMaskAt(x, z, def) < 0.5) continue;
      land++;
      if (Math.abs(x - f.cx) > f.half || Math.abs(z - f.cz) > f.half) outside++;
    }
    const sites = window.__monuments.sites(g.seed);
    const monIn = sites.every((s) => Math.abs(s.x - f.cx) <= f.half && Math.abs(s.z - f.cz) <= f.half);
    const tighter = f.half < 9500 * 0.6;
    g.toggleMap();
    return { ok: zoom1 && land > 50 && outside === 0 && monIn && tighter, frame: f, land, outside, monIn, tighter };
  `);

  await run('map zoom: the wheel zooms about the pointer and clamps', `
    ${mapH}
    g.toggleMap(); M.fit();
    const f = M.frame;
    const W0 = [f.cx + f.half * 0.3, f.cz - f.half * 0.2];
    const c0 = client(W0[0], W0[1]);
    // Mouse events carry whole CSS pixels: anchor on the point they report.
    const c = { x: Math.round(c0.x), y: Math.round(c0.y) };
    const r = canvas.getBoundingClientRect();
    const cpx = (c.x - r.left) * 640 / r.width, cpy = (c.y - r.top) * 640 / r.height;
    const W = [M.pxToWorldX(cpx), M.pxToWorldZ(cpy)];
    const wheel = (dy) => canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dy, clientX: c.x, clientY: c.y }));
    wheel(-100);
    const z1 = M.zoom;
    const drift = Math.hypot(M.pxToWorldX(cpx) - W[0], M.pxToWorldZ(cpy) - W[1]);
    for (let i = 0; i < 30; i++) wheel(-100);
    const zMax = M.zoom;
    for (let i = 0; i < 40; i++) wheel(100);
    const zMin = M.zoom;
    const fitted = Math.abs(M.view.cx - f.cx) < 1e-6 && Math.abs(M.view.cz - f.cz) < 1e-6;
    g.toggleMap();
    return { ok: Math.abs(z1 - 1.25) < 1e-6 && drift < 1 && Math.abs(zMax - 8) < 1e-6 && Math.abs(zMin - 1) < 1e-6 && fitted,
      z1, drift, zMax, zMin, fitted };
  `);

  await run('map pan: a drag moves the view, stays in the frame, never drops a pin', `
    ${mapH}
    g.setWaypoints([]);
    g.toggleMap(); M.fit();
    M.zoomAt(320, 320, 4);
    const r = canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const k = metresPerCss();
    const before = { ...M.view };
    ptr('pointerdown', 1, cx, cy);
    for (let i = 1; i <= 10; i++) ptr('pointermove', 1, cx + i * 10, cy + i * 4);
    ptr('pointerup', 1, cx + 100, cy + 40);
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx + 100, clientY: cy + 40 }));
    const dx = before.cx - M.view.cx, dz = before.cz - M.view.cz;
    const moved = Math.abs(dx - 100 * k) < k && Math.abs(dz - 40 * k) < k;
    const noPin = g.waypoints.length === 0;
    // A huge drag is clamped at the frame edge.
    ptr('pointerdown', 1, cx, cy);
    for (let i = 1; i <= 10; i++) ptr('pointermove', 1, cx + i * 600, cy);
    ptr('pointerup', 1, cx + 6000, cy);
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx + 6000, clientY: cy }));
    const f = M.frame;
    const clamped = Math.abs((M.view.cx - M.view.half) - (f.cx - f.half)) < 1e-6;
    const stillNoPin = g.waypoints.length === 0;
    g.toggleMap();
    return { ok: moved && noPin && clamped && stillNoPin, dx, dz, expect: [100 * k, 40 * k], noPin, clamped, stillNoPin };
  `);

  await run('map pinch: two fingers zoom about their midpoint', `
    ${mapH}
    g.setWaypoints([]);
    g.toggleMap(); M.fit();
    const r = canvas.getBoundingClientRect();
    const cx = r.left + r.width * 0.45, cy = r.top + r.height * 0.55;
    const mx = (cx - r.left) * 640 / r.width, my = (cy - r.top) * 640 / r.height;
    const W = [M.pxToWorldX(mx), M.pxToWorldZ(my)];
    ptr('pointerdown', 1, cx - 30, cy, 'touch');
    ptr('pointerdown', 2, cx + 30, cy, 'touch');
    for (let i = 1; i <= 6; i++) {
      ptr('pointermove', 1, cx - 30 - i * 10, cy, 'touch');
      ptr('pointermove', 2, cx + 30 + i * 10, cy, 'touch');
    }
    ptr('pointerup', 1, cx - 90, cy, 'touch');
    ptr('pointerup', 2, cx + 90, cy, 'touch');
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx, clientY: cy }));
    const zoom = M.zoom;
    const drift = Math.hypot(M.pxToWorldX(mx) - W[0], M.pxToWorldZ(my) - W[1]);
    const noPin = g.waypoints.length === 0;
    g.toggleMap();
    return { ok: Math.abs(zoom - 3) < 0.05 && drift < 0.5 && noPin, zoom, drift, noPin };
  `);

  await run('map zoom: placement stays exact when zoomed, buttons, Fit and sharp coast', `
    ${mapH}
    return (async () => {
    g.setWaypoints([]);
    g.toggleMap(); M.fit();
    $('#map-panel button[data-map-zoom="in"]').click();
    const plus = Math.abs(M.zoom - 1.5) < 1e-6;
    $('#map-panel button[data-map-zoom="out"]').click();
    const minus = Math.abs(M.zoom - 1) < 1e-6;
    const TG = [Math.round(M.frame.cx + 140), Math.round(M.frame.cz - 90)];
    M.zoomAt(M.worldToPxX(TG[0]), M.worldToPxZ(TG[1]), 8);
    clickAt(TG[0], TG[1]);
    const w = g.waypoints[0] || {};
    const exact = Math.abs(w.x - TG[0]) <= 2 && Math.abs(w.z - TG[1]) <= 2;
    const label = $('#map-zoom-val').textContent;
    // Settled at a real zoom, the coast is resampled for the exact view.
    const coarse = !M.detailReady;
    await new Promise((r) => setTimeout(r, 250));
    const sharp = M.detailReady;
    $('#map-panel button[data-map-zoom="fit"]').click();
    const fit = Math.abs(M.zoom - 1) < 1e-6 && M.view.cx === M.frame.cx && M.view.cz === M.frame.cz;
    // Waypoints still clamp to the world, not the frame.
    g.setWaypoints([{ id: 1, x: 40000, z: -40000, label: 'Far' }]);
    const clamped = g.waypoints[0].x === 9500 && g.waypoints[0].z === -9500;
    g.setWaypoints([]);
    g.toggleMap();
    return { ok: plus && minus && exact && label === '8.0×' && coarse && sharp && fit && clamped,
      plus, minus, w, TG, label, coarse, sharp, fit, clamped };
    })();
  `);

  // ---- accessibility: UI scale, colour-blind palettes, captions -------
  const a11yH = `
    const cs = (el, prop, pseudo) => getComputedStyle(el, pseudo || null).getPropertyValue(prop).trim();
    const v = (name) => cs(document.body, name);
    // Colour-vision simulation: Machado et al. 2009 (severity 1) in linear
    // RGB, then CIE76 delta-E in Lab. A palette is safe for a deficiency
    // when every pair it must tell apart stays clearly apart after it.
    const MACHADO = {
      protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
      deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
      tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
    };
    const parse = (c) => {
      c = c.trim();
      if (c.startsWith('#')) {
        const h = c.length === 4 ? c.slice(1).split('').map((x) => x + x).join('') : c.slice(1);
        return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      }
      return c.match(/[\\d.]+/g).slice(0, 3).map(Number);
    };
    const lin = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; };
    const lab = (rgbLin) => {
      const [r, g, b] = rgbLin.map((x) => Math.max(0, Math.min(1, x)));
      const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
      const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
      const f = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
      return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
    };
    const sim = (c, kind) => {
      const l = parse(c).map(lin);
      const m = MACHADO[kind];
      return lab(kind ? m.map((row) => row[0] * l[0] + row[1] * l[1] + row[2] * l[2]) : l);
    };
    const dE = (a, b, kind) => { const p = sim(a, kind), q = sim(b, kind); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
    const minPair = (colors, kind) => {
      let m = Infinity;
      for (let i = 0; i < colors.length; i++) for (let j = i + 1; j < colors.length; j++) m = Math.min(m, dE(colors[i], colors[j], kind));
      return Math.round(m * 10) / 10;
    };
    const rarity = () => ['--rar-common', '--rar-uncommon', '--rar-rare', '--rar-epic'].map(v);
    const openAccess = () => {
      g.menus.close();
      g.menus.toggle('settings');
      document.querySelector('#menu-settings button[data-set-tab="access"]').click();
    };
  `;

  await run('a11y: UI scale applies live to the HUD and menus, clamps and persists', `
    ${a11yH}
    openAccess();
    const slot = () => document.querySelector('#hotbar .slot').getBoundingClientRect().width;
    const w1 = slot();
    const panel = () => document.querySelector('#menu-settings .menu-body').getBoundingClientRect().width;
    const p1 = panel();
    const s = document.querySelector('#acc-scale');
    s.value = '1.4';
    s.dispatchEvent(new Event('input', { bubbles: true }));
    const w14 = slot();
    const p14 = panel();
    const readout = document.querySelector('#acc-scale-val').textContent;
    const zoom = cs(document.querySelector('#hud'), 'zoom');
    const saved = JSON.parse(localStorage.getItem('grit-a11y-v1') || '{}').uiScale;
    // The compass still centres a waypoint dead ahead at 1.4.
    g.setWaypoints([{ id: 1, x: g.player.pos.x, z: g.player.pos.z - 200, label: 'Ahead' }]);
    hudUpdate({ pos: { x: g.player.pos.x, z: g.player.pos.z }, yaw: 0 });
    const pip = document.querySelector('#compass-wp .c-wp').getBoundingClientRect();
    const comp = document.querySelector('#compass').getBoundingClientRect();
    const centred = Math.abs((pip.left + pip.width / 2) - (comp.left + comp.width / 2)) < 2;
    // The compass keeps its on-screen width and clears the corner readout.
    const statsR = document.querySelector('#stats').getBoundingClientRect();
    const compassFits = comp.width <= 621 && statsR.right <= comp.left + comp.width * 0.13;
    g.setWaypoints([]);
    g.applyAccessibility({ uiScale: 5 });
    const hi = g.accessibility.uiScale;
    g.applyAccessibility({ uiScale: 0.1 });
    const lo = g.accessibility.uiScale;
    g.applyAccessibility({ uiScale: 1 });
    g.menus.close();
    return { ok: Math.abs(w14 / w1 - 1.4) < 0.02 && Math.abs(p14 / p1 - 1.4) < 0.03 && readout === '140%' && zoom === '1.4'
      && saved === 1.4 && centred && compassFits && hi === 1.4 && lo === 0.8,
      w1, w14, p1, p14, readout, zoom, saved, centred, compassFits, compassW: comp.width, statsRight: statsR.right, compassLeft: comp.left, hi, lo };
  `);

  await run('a11y: colour-blind palettes stay distinguishable under simulation', `
    ${a11yH}
    const measure = () => ({
      normal: minPair(rarity(), null),
      protan: minPair(rarity(), 'protan'), deutan: minPair(rarity(), 'deutan'), tritan: minPair(rarity(), 'tritan'),
      // Hit markers: body vs headshot vs kill must separate; threat vs ok too.
      hmDeutan: minPair([v('--hm-body'), v('--hm-head')], 'deutan'),
      hmTritan: minPair([v('--hm-body'), v('--hm-head')], 'tritan'),
      tvDeutan: minPair([v('--threat'), v('--ok')], 'deutan'),
      tvProtan: minPair([v('--threat'), v('--ok')], 'protan'),
      tvTritan: minPair([v('--threat'), v('--ok')], 'tritan'),
    });
    g.applyAccessibility({ palette: 'default' });
    const def = measure();
    g.applyAccessibility({ palette: 'redgreen' });
    const rg = measure();
    g.applyAccessibility({ palette: 'blueyellow' });
    const by = measure();
    g.applyAccessibility({ palette: 'default' });
    // Safe palettes: every rarity pair >= 20 dE (clearly different) for the
    // deficiencies they target, and better than the default palette.
    const rgOk = rg.normal >= 20 && rg.protan >= 20 && rg.deutan >= 20 && rg.protan > def.protan && rg.deutan > def.deutan
      && rg.hmDeutan >= 20 && rg.tvDeutan >= 20 && rg.tvProtan >= 20;
    const byOk = by.normal >= 20 && by.tritan >= 20 && by.tritan > def.tritan && by.hmTritan >= 20 && by.tvTritan >= 20;
    return { ok: rgOk && byOk, def, rg, by };
  `);

  await run('a11y: palettes reach the real HUD: pips, hit marker, damage numbers, threat', `
    ${a11yH}
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('scrap', 3);
    g.menus.close(); g.menus.toggle('inv');
    const pip = () => cs(document.querySelector('#menu-inv .inv-slot[data-rarity="uncommon"]'), 'background-color', '::after');
    const pipShape = () => cs(document.querySelector('#menu-inv .inv-slot[data-rarity="uncommon"]'), 'width', '::after');
    g.hud.hitmarker('head');
    const hm = () => cs(document.getElementById('hitmarker'), 'color');
    g.hud.toast('ouch', { kind: 'damage' });
    const toast = () => cs([...document.querySelectorAll('#toasts .toast.damage')].pop(), 'color');
    const heart = () => cs(document.querySelector('#ci-hp .ci-heart svg'), 'fill');
    const before = { pip: pip(), hm: hm(), toast: toast(), heart: heart(), w: pipShape() };
    document.querySelector('#menu-inv').classList.add('hidden');
    openAccess();
    document.querySelector('#menu-settings button[data-a11y-palette="redgreen"]').click();
    const attr = document.body.dataset.palette;
    const on = document.querySelector('#menu-settings button[data-a11y-palette="redgreen"]').classList.contains('on');
    g.menus.close(); g.menus.toggle('inv');
    const after = { pip: pip(), hm: hm(), toast: toast(), heart: heart(), w: pipShape() };
    g.hud.damageNumber(300, 300, 12, 'head');
    const num = cs(g.hud.dmgActive[g.hud.dmgActive.length - 1], 'color');
    const saved = JSON.parse(localStorage.getItem('grit-a11y-v1') || '{}').palette;
    g.applyAccessibility({ palette: 'default' });
    g.menus.close();
    const rgb = (h) => 'rgb(' + parse(h).join(', ') + ')';
    return { ok: attr === 'redgreen' && on && saved === 'redgreen'
      && after.pip === rgb('#8ec5ff') && after.hm === rgb('#e69f00') && after.toast === rgb('#f4b183')
      && after.heart === rgb('#d55e00') && num === rgb('#e69f00') && after.w === '7px'
      && before.pip !== after.pip && before.hm !== after.hm,
      before, after, num, attr, saved };
  `);

  await run('a11y captions: off by default, direction + distance, stacking, range', `
    ${a11yH}
    const caps = () => [...document.querySelectorAll('#captions .cap')];
    g.hud.clearCaptions();
    const px = g.player.pos.x, pz = g.player.pos.z;
    g.captionAt('shot', 'Gunshot', px + 30, pz - 30, 250);
    const offByDefault = caps().length === 0 && g.accessibility.captions === false;
    openAccess();
    document.querySelector('#menu-settings button[data-a11y-captions]').click();
    const enabled = g.accessibility.captions === true && JSON.parse(localStorage.getItem('grit-a11y-v1')).captions === true;
    g.menus.close();
    g.captionAt('shot', 'Gunshot', px + 30, pz - 30, 250);
    hudUpdate({ pos: { x: px, z: pz }, yaw: 0 });
    const c = caps()[0];
    const text = c.querySelector('.cap-text').textContent;
    const meta = c.querySelector('.cap-meta').textContent;
    const relNorth = c.dataset.rel;
    hudUpdate({ pos: { x: px, z: pz }, yaw: -Math.PI / 4 });
    const relNE = caps()[0].dataset.rel;
    g.captionAt('shot', 'Gunshot', px + 30, pz - 30, 250);
    const stacked = caps().length === 1 && caps()[0].querySelector('.cap-text').textContent === 'Gunshot ×2';
    g.captionAt('shot2', 'Gunshot', px + 400, pz, 250);
    const outOfRange = caps().length === 1;
    g.creatures.onAlert('Wolf', px - 20, pz);
    const wolf = caps().some((e) => e.querySelector('.cap-text').textContent === 'Wolf alerted' && e.classList.contains('cap-threat'));
    for (let i = 0; i < 6; i++) g.hud.caption('k' + i, 'Spam ' + i, { kind: 'info' });
    const capped = caps().length === 4;
    return { ok: offByDefault && enabled && text === 'Gunshot' && meta === 'NE · 42 m' && relNorth === '45' && relNE === '0'
      && stacked && outOfRange && wolf && capped,
      offByDefault, enabled, text, meta, relNorth, relNE, stacked, outOfRange, wolf, capped };
  `);

  await run('a11y captions: low health once per drop, expiry, turning off clears', `
    ${a11yH}
    const caps = () => [...document.querySelectorAll('#captions .cap')];
    const low = () => caps().find((e) => e.dataset.key === 'lowhp');
    g.hud.clearCaptions();
    g.input.locked = true;
    g.survival.stats.health = 20;
    steps(2);
    const first = !!low() && low().querySelector('.cap-text').textContent === 'Low health · heartbeat';
    steps(20);
    const once = low().querySelector('.cap-text').textContent === 'Low health · heartbeat';
    g.survival.stats.health = 100;
    steps(2);
    g.survival.stats.health = 20;
    steps(2);
    const rearmed = low().querySelector('.cap-text').textContent === 'Low health · heartbeat ×2';
    g.survival.stats.health = 100;
    // Expire: advance the HUD clock past the 5 s life.
    g.hud.update(6, { x: 0, z: 0 }, 0, 0.25, 123, stats(), null, 0, '', 0);
    const expired = !low();
    g.hud.caption('thunder', 'Thunder', { kind: 'info' });
    const shown = caps().length === 1;
    g.applyAccessibility({ captions: false });
    const cleared = caps().length === 0;
    g.hud.caption('thunder', 'Thunder', { kind: 'info' });
    const silent = caps().length === 0;
    return { ok: first && once && rearmed && expired && shown && cleared && silent,
      first, once, rearmed, expired, shown, cleared, silent };
  `);

  await run('compass: a waypoint pip sits at its bearing and pins to the edge', `
    g.input.locked = true;
    g.setWaypoints([{ id: 1, x: g.player.pos.x + 100, z: g.player.pos.z, label: 'East' }]);
    const pip = () => document.querySelector('#compass-wp .c-wp');
    const half = document.querySelector('#compass').clientWidth / 2;
    // Facing north: east is +90 deg -> 450 px right of centre, past the edge.
    hudUpdate({ pos: { x: g.player.pos.x, z: g.player.pos.z }, yaw: 0 });
    const edgeR = pip().classList.contains('edge') && pip().dataset.side === 'r';
    // Facing east (yaw -PI/2): dead ahead, centred.
    hudUpdate({ pos: { x: g.player.pos.x, z: g.player.pos.z }, yaw: -Math.PI / 2 });
    const centre = Math.abs(parseFloat(pip().style.left) - half) < 1 && !pip().classList.contains('edge');
    // Facing a little north of east (80 deg): 10 deg right -> 50 px right.
    hudUpdate({ pos: { x: g.player.pos.x, z: g.player.pos.z }, yaw: -80 * Math.PI / 180 });
    const right = Math.abs(parseFloat(pip().style.left) - (half + 50)) < 1;
    // Facing west: behind -> pinned to an edge.
    hudUpdate({ pos: { x: g.player.pos.x, z: g.player.pos.z }, yaw: Math.PI / 2 });
    const behind = pip().classList.contains('edge');
    const title = pip().title;
    g.setWaypoints([]);
    const gone = document.querySelector('#compass-wp .c-wp') === null;
    return { ok: edgeR && centre && right && behind && title.includes('100 m') && gone,
      edgeR, centre, right, behind, title, gone };
  `);

  // ---- controller: synthetic Gamepad API pad ---------------------------
  const padH = `
    // A standard-mapping pad the game reads through navigator.getGamepads().
    if (!window.__pad) {
      window.__pad = {
        id: 'Synthetic Pad (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      };
    }
    const pad = window.__pad;
    const plug = (on = true) => Object.defineProperty(navigator, 'getGamepads', {
      configurable: true, value: () => (on ? [pad] : []) });
    const btn = (i, on = true) => { pad.buttons[i].pressed = on; pad.buttons[i].value = on ? 1 : 0; };
    const tapBtn = (i) => { btn(i); steps(1); btn(i, false); steps(1); };
    const axes = (lx = 0, ly = 0, rx = 0, ry = 0) => { pad.axes = [lx, ly, rx, ry]; };
    const neutral = () => { axes(); pad.buttons.forEach((b) => { b.pressed = false; b.value = 0; }); };
    const play = () => { g.menus.close(); if (g.worldMap.active) g.worldMap.close(); $('#overlay').classList.add('hidden'); g.input.locked = true; };
    const keyLog = [];
    const watchKeys = () => { const f = (e) => { if (!e.isTrusted) keyLog.push(e.code); }; window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); };
  `;

  await run('controller: sticks move and look, with deadzone, sensitivity and invert', `
    ${padH}
    plug(); neutral(); play();
    g.applyGamepad({ deadzone: 0.18, lookSensitivity: 1, invertY: false });
    axes(0.1, 0.1, 0.1, -0.1);
    const yaw0 = g.input.yaw;
    steps(1);
    const inDeadzone = g.input.padX === 0 && g.input.padY === 0 && Math.abs(g.input.yaw - yaw0) < 1e-9;
    axes(0, -1); steps(1);
    const forward = g.input.moveForward() === 1;
    axes(1, 0); steps(1);
    const strafe = g.input.moveStrafe() === 1;
    axes(); steps(1);
    const stopped = g.input.moveForward() === 0 && g.input.moveStrafe() === 0;
    // Right stick full right for 0.5 s: 2.6 rad/s x 1.0 sensitivity.
    let y = g.input.yaw;
    axes(0, 0, 1, 0); steps(30);
    const turn1 = +(y - g.input.yaw).toFixed(3);
    g.applyGamepad({ lookSensitivity: 2 });
    y = g.input.yaw; steps(30);
    const turn2 = +(y - g.input.yaw).toFixed(3);
    // Stick up looks up; invert flips it.
    g.input.pitch = 0; axes(0, 0, 0, -1); steps(6);
    const up = g.input.pitch > 0;
    g.applyGamepad({ invertY: true });
    g.input.pitch = 0; steps(6);
    const inverted = g.input.pitch < 0;
    g.applyGamepad({ lookSensitivity: 1, invertY: false });
    g.input.pitch = 0;
    neutral(); steps(1);
    const device = document.body.dataset.input;
    return { ok: inDeadzone && forward && strafe && stopped && Math.abs(turn1 - 1.3) < 0.06 && Math.abs(turn2 - 2 * turn1) < 0.06
      && up && inverted && device === 'pad', inDeadzone, forward, strafe, stopped, turn1, turn2, up, inverted, device };
  `);

  await run('controller: triggers, bumpers and face buttons drive the same actions', `
    ${padH}
    plug(); neutral(); play();
    const stop = watchKeys();
    btn(7); steps(1);
    const harvest = g.input.harvestHeld === true;
    btn(7, false); steps(1);
    const released = g.input.harvestHeld === false;
    btn(6); steps(1);
    const aim = g.input.aimHeld === true;
    btn(6, false); steps(1);
    g.inventory.setSelected(2);
    tapBtn(5);
    const next = g.inventory.selected === 3;
    tapBtn(4); tapBtn(4);
    const prev = g.inventory.selected === 1;
    btn(0); steps(1);
    const jumpHeld = g.input.keys.has('Space');
    btn(0, false); steps(1);
    const jumpUp = !g.input.keys.has('Space');
    tapBtn(3);
    const buildOn = g.interact.buildMode === true;
    // D-pad right in build mode cycles the material.
    const mat0 = g.interact.buildMaterial;
    tapBtn(15);
    const matCycled = g.interact.buildMaterial !== mat0;
    tapBtn(3);
    const buildOff = g.interact.buildMode === false;
    const calls = [];
    const realInteract = g.interact.interact;
    g.interact.interact = () => calls.push('interact');
    tapBtn(2);
    g.interact.interact = realInteract;
    tapBtn(1);
    stop();
    const prompts = document.body.dataset.input;
    return { ok: harvest && released && aim && next && prev && jumpHeld && jumpUp && buildOn && matCycled && buildOff
      && calls.length === 1 && keyLog.includes('KeyE') && keyLog.includes('KeyV') && keyLog.includes('KeyR') && prompts === 'pad',
      harvest, released, aim, next, prev, jumpHeld, jumpUp, buildOn, matCycled, buildOff, calls, keyLog, prompts };
  `);

  await run('controller: View opens the inventory, D-pad moves a visible focus, B backs out', `
    ${padH}
    plug(); neutral(); play();
    g.inventory.slots.fill(null); g.inventory.counts.fill(0);
    g.inventory.add('wood', 5); g.inventory.add('stone', 5);
    tapBtn(8);
    const opened = g.menus.open === 'inv';
    const auto = document.querySelector('#menu-inv .pad-focus')?.dataset.slot === '0';
    const f0 = document.querySelector('#menu-inv .pad-focus');
    const r0 = f0 && f0.getBoundingClientRect();
    tapBtn(15);
    const f1 = document.querySelector('#menu-inv .pad-focus');
    const r1 = f1 && f1.getBoundingClientRect();
    const movedRight = !!f0 && !!f1 && f0 !== f1 && r1.left > r0.left && f1.dataset.slot === '1';
    // The detail strip follows the focus, as it follows the mouse.
    const detail = $('#menu-inv .item-detail').textContent.includes('Stone');
    const one = document.querySelectorAll('.pad-focus').length === 1;
    const legend = !$('#pad-legend').classList.contains('hidden') && $('#pad-legend').textContent.includes('Select');
    // A on a slot selects it, as a click would.
    tapBtn(0);
    const selected = $('#menu-inv .inv-slot.sel') !== null;
    tapBtn(1); // first B cancels the selection (Escape layering)
    const stillOpen = g.menus.open === 'inv';
    tapBtn(1);
    const closed = g.menus.open === null && $('#overlay').classList.contains('hidden');
    const noRing = document.querySelectorAll('.pad-focus').length === 0;
    return { ok: opened && auto && movedRight && detail && one && legend && selected && stillOpen && closed && noRing,
      opened, auto, movedRight, detail, one, legend, selected, stillOpen, closed, noRing };
  `);

  await run('controller: A presses tabs (focus survives the re-render), sliders step', `
    ${padH}
    plug(); neutral(); play();
    g.menus.toggle('settings');
    steps(1);
    g.padNav.mark(document.querySelector('#menu-settings button[data-set-tab="audio"]'));
    tapBtn(0);
    const audioTab = !!document.querySelector('#aud-master');
    const kept = document.querySelector('.pad-focus')?.dataset.setTab === 'audio';
    const m0 = g.audioSettings.master;
    g.padNav.mark(document.querySelector('#aud-master'));
    tapBtn(14);
    const stepped = Math.abs(g.audioSettings.master - (m0 - 0.05)) < 1e-6;
    tapBtn(15);
    const back = Math.abs(g.audioSettings.master - m0) < 1e-6;
    g.menus.close();
    return { ok: audioTab && kept && stepped && back, audioTab, kept, m0, stepped, back };
  `);

  await run('controller: Settings > Controller rebinds by button press, swaps and persists', `
    ${padH}
    plug(); neutral(); play();
    g.applyGamepad({ bindings: undefined });
    g.menus.toggle('settings');
    document.querySelector('#menu-settings button[data-set-tab="controller"]').click();
    const status = document.querySelector('#menu-settings .pad-status').textContent;
    document.querySelector('#menu-settings button[data-pad-bind="jump"]').click();
    const waiting = document.querySelector('#menu-settings button[data-pad-bind="jump"]').textContent.includes('Press');
    steps(1);
    const legend = $('#pad-legend').textContent.includes('Press the new button');
    tapBtn(3);
    const b = g.gamepadSettings.bindings;
    const swapped = b.jump === 3 && b.build === 0;
    const saved = JSON.parse(localStorage.getItem('grit-gamepad-v1') || '{}').bindings?.jump === 3;
    const shown = document.querySelector('#menu-settings button[data-pad-bind="jump"]').textContent.trim() === 'Y';
    const glyphJump = window.__glyphs.glyph('jump', 'pad') === 'Y';
    // Esc cancels a waiting capture without binding anything.
    document.querySelector('#menu-settings button[data-pad-bind="map"]').click();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }));
    const cancelled = !g.menus.padCaptureActive && g.menus.open === 'settings' && g.gamepadSettings.bindings.map === 13;
    // Sliders and the invert toggle.
    const dz = document.querySelector('#pad-deadzone');
    dz.value = '0.3'; dz.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#menu-settings button[data-pad-invert]').click();
    const opts = g.gamepadSettings.deadzone === 0.3 && g.gamepadSettings.invertY === true;
    document.querySelector('#menu-settings button[data-pad-reset]').click();
    const reset = g.gamepadSettings.bindings.jump === 0 && g.gamepadSettings.bindings.build === 3;
    g.applyGamepad({ deadzone: 0.18, invertY: false });
    g.menus.close();
    return { ok: status.includes('Synthetic Pad') && waiting && legend && swapped && saved && shown && glyphJump && cancelled && opts && reset,
      status, waiting, legend, swapped, saved, shown, glyphJump, cancelled, opts, reset };
  `);

  await run('controller: prompts switch between keyboard and controller glyphs', `
    ${padH}
    const G = window.__glyphs;
    play();
    const read = () => {
      hudUpdate({ target: { name: 'Door', hint: 'E · Open' } });
      const t = $('#target').textContent;
      hudUpdate({ target: { name: 'Oak', hint: 'Hold LMB: gather wood' } });
      const t2 = $('#target').textContent;
      return { t, t2, build: $('#buildbar-hint').textContent, tag: $('#build-tag .bt-key').textContent,
        resume: document.querySelector('#overlay .resume-hint')?.textContent ?? '' };
    };
    G.setInputDevice('kbm');
    const kbm = read();
    G.setInputDevice('pad');
    const padP = read();
    const ok = kbm.t.includes('E · Open') && kbm.t2.includes('Hold LMB') && kbm.build.includes('5-7') && kbm.tag === 'RMB'
      && padP.t.includes('X · Open') && padP.t2.includes('Hold RT') && padP.build.includes('LB') && padP.build.includes('material')
      && padP.tag === 'LT' && (padP.resume === '' || padP.resume.includes('Press A'));
    return { ok, kbm, pad: padP };
  `);

  // A real (trusted) key press hands the prompts back to the keyboard;
  // the controller's own synthetic key replays never do.
  await page.keyboard.press('ShiftLeft');
  await run('controller: a real key press switches prompts back to the keyboard', `
    const device = document.body.dataset.input;
    hudUpdate({ target: { name: 'Door', hint: 'E · Open' } });
    return { ok: device === 'kbm' && $('#target').textContent.includes('E · Open'), device };
  `);

  await run('controller: Menu pauses, A resumes without pointer lock, map pans, zooms and pins', `
    ${padH}
    plug(); neutral(); play();
    g.setWaypoints([]);
    tapBtn(9);
    const paused = g.input.locked === false && !$('#overlay').classList.contains('hidden') && g.padMode() === 'pause';
    const legend = $('#pad-legend').textContent.includes('Resume');
    tapBtn(0);
    const resumed = g.input.locked === true && g.input.controllerEngaged && $('#overlay').classList.contains('hidden');
    tapBtn(13);
    const mapOpen = g.worldMap.active && g.padMode() === 'map';
    const reticle = g.worldMap.reticle === true;
    btn(7); steps(30); btn(7, false); steps(1);
    const zoomed = g.worldMap.zoom > 1.5;
    const cx0 = g.worldMap.view.cx;
    axes(1, 0); steps(10); axes(); steps(1);
    const panned = g.worldMap.view.cx > cx0;
    tapBtn(0);
    const pinned = g.waypoints.length === 1
      && Math.abs(g.waypoints[0].x - g.worldMap.view.cx) < 2 && Math.abs(g.waypoints[0].z - g.worldMap.view.cz) < 2;
    tapBtn(0);
    const unpinned = g.waypoints.length === 0;
    tapBtn(1);
    const mapClosed = !g.worldMap.active && g.input.locked === true;
    // Unplugging mid-game pauses.
    plug(false); steps(1);
    const unplugPause = g.input.locked === false && g.pad.connected === null;
    plug(true); steps(1);
    tapBtn(0);
    play(); neutral();
    return { ok: paused && legend && resumed && mapOpen && reticle && zoomed && panned && pinned && unpinned && mapClosed && unplugPause,
      paused, legend, resumed, mapOpen, reticle, zoomed, panned, pinned, unpinned, mapClosed, unplugPause };
  `);

  await run('controller: no pad connected leaves input untouched', `
    ${padH}
    plug(false); play();
    steps(2);
    const ok = g.pad.connected === null && g.input.padX === 0 && g.input.padY === 0;
    window.__glyphs.setInputDevice('kbm');
    return { ok, connected: g.pad.connected };
  `);

  // ---- Rust-style inventory handling ---------------------------------
  const invH = `
    const inv = g.inventory;
    const reset = () => { inv.slots.fill(null); inv.counts.fill(0); inv.selected = 0; };
    const put = (i, id, n) => { inv.slots[i] = id; inv.counts[i] = n; };
    const openInv = () => { g.menus.close(); g.container = null; g.menus.toggle('inv'); };
    const slotEl = (i, grid = 'bag') => document.querySelector('#menu-inv .inv-slot[data-grid="' + grid + '"][data-slot="' + i + '"]');
    const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    // A pointer drag from one element to another (or to a point), any button.
    const drag = (fromEl, to, button = 0) => {
      const a = centre(fromEl);
      const b = to.x !== undefined ? to : centre(to);
      const target = to.x !== undefined ? document.body : to;
      const o = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button, buttons: button === 2 ? 2 : 1 };
      fromEl.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: a.x, clientY: a.y }));
      window.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: a.x + 20, clientY: a.y + 20 }));
      target.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: b.x, clientY: b.y }));
      target.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, clientX: b.x, clientY: b.y }));
      // The browser's trailing click lands on whatever is under the pointer
      // after the re-render, as in a real drag.
      (document.elementFromPoint(b.x, b.y) || document.body).dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: b.x, clientY: b.y }));
    };
    const total = (id) => inv.count(id);
    // A real click: pointerdown, pointerup, then click on the same element.
    const tap = (el, init = {}) => {
      const c = centre(el);
      const o = { bubbles: true, cancelable: true, pointerId: 8, pointerType: 'mouse', button: 0, clientX: c.x, clientY: c.y };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...o, buttons: 1 }));
      el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: c.x, clientY: c.y, ...init }));
    };
    const lastToast = () => ([...document.querySelectorAll('#toasts .toast')].pop() || {}).textContent || '';
    const placeBox = () => {
      for (const p of [...g.world.placedList()]) g.world.removePlaced(p.id);
      g.groundBags.load([]);
      const x = Math.floor(g.player.pos.x) + 2, z = Math.floor(g.player.pos.z);
      const p = { id: g.world.placedKey(x, z), type: 'storage_box', x, y: g.world.heightAt(x + 0.5, z + 0.5), z };
      g.world.setPlaced(p);
      return g.world.placedList().find((q) => q.id === p.id);
    };
  `;

  await run('stacks: drag merges, right-drag carries half, split control takes a chosen amount', `
    ${invH}
    reset(); put(0, 'wood', 100); put(1, 'wood', 450); put(2, 'stone', 10);
    openInv();
    drag(slotEl(0), slotEl(1));
    const merged = inv.counts[1] === 500 && inv.slots[0] === 'wood' && inv.counts[0] === 50;
    drag(slotEl(2), slotEl(9), 2);
    const half = inv.slots[9] === 'stone' && inv.counts[9] === 5 && inv.counts[2] === 5;
    // Different items swap when the whole stack moves.
    drag(slotEl(2), slotEl(0));
    const swapped = inv.slots[0] === 'stone' && inv.slots[2] === 'wood' && inv.counts[2] === 50;
    // Split control: select, choose 120, split into the first free backpack slot.
    tap(slotEl(1));
    const ctl = document.querySelector('#menu-inv .stack-ctl');
    const n = document.querySelector('#split-n');
    if (!n) return { ok: false, why: 'no split slider', sel: document.querySelector('#menu-inv .inv-slot.sel')?.dataset.slot,
      ctl: ctl && ctl.textContent, slots: inv.slots.slice(0, 10), counts: inv.counts.slice(0, 10), menu: g.menus.open };
    n.value = '120'; n.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#menu-inv button[data-bag-action="split"]').click();
    const split = inv.counts[1] === 380 && inv.slots[6] === 'wood' && inv.counts[6] === 120;
    const conserved = total('wood') === 550 && total('stone') === 10;
    g.menus.close();
    return { ok: merged && half && swapped && !!ctl && split && conserved, merged, half, swapped, ctl: !!ctl, split, conserved,
      slots: inv.slots.slice(0, 10), counts: inv.counts.slice(0, 10) };
  `);

  await run('stacks: shift-click quick-moves between hotbar and backpack, merging first', `
    ${invH}
    reset(); put(0, 'wood', 40); put(8, 'wood', 100); put(10, 'pistol', 1);
    openInv();
    const shift = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    shift(slotEl(0));
    const toBag = inv.slots[0] === null && inv.counts[8] === 140;
    shift(slotEl(10));
    const toHotbar = inv.slots[10] === null && inv.slots.slice(0, 6).includes('pistol');
    g.menus.close();
    return { ok: toBag && toHotbar, toBag, toHotbar, slots: inv.slots.slice(0, 12) };
  `);

  await run('storage box: E opens it beside the bag; shift-click, Deposit all (hotbar kept), Loot all, capacity', `
    ${invH}
    reset(); put(0, 'rock', 1); put(7, 'wood', 300); put(8, 'stone', 60); put(9, 'scrap', 5);
    g.menus.close();
    const box = placeBox();
    // Aim at the box and press E: the real interact path opens it.
    g.input.locked = true;
    const eye = new T.Vector3(); g.player.eyePosition(eye);
    const dx = box.x + 0.5 - eye.x, dz = box.z + 0.5 - eye.z, dy = box.y + 0.35 - eye.y;
    g.input.yaw = Math.atan2(-dx, -dz); g.input.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    steps(2);
    const hint = (g.interact.target || {}).hint;
    g.interact.interact();
    const opened = g.menus.open === 'inv' && !!g.container && document.querySelectorAll('#menu-inv .inv-slot[data-grid="box"]').length === 18;
    const buttons = !!document.querySelector('#menu-inv button[data-bag-action="lootAll"]') && !!document.querySelector('#menu-inv button[data-bag-action="depositAll"]');
    slotEl(7).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    const boxWood = () => g.containerView().slots.map((s, i) => s === 'wood' ? g.containerView().counts[i] : 0).reduce((a, b) => a + b, 0);
    const shiftIn = inv.slots[7] === null && boxWood() === 300;
    document.querySelector('#menu-inv button[data-bag-action="depositAll"]').click();
    const kept = inv.slots[0] === 'rock' && inv.slots.slice(6).every((s) => s === null);
    const inBox = g.containerView().slots.filter(Boolean).length === 3;
    document.querySelector('#menu-inv button[data-bag-action="lootAll"]').click();
    const back = total('wood') === 300 && total('stone') === 60 && total('scrap') === 5 && g.containerView().slots.every((s) => s === null);
    // A full box refuses and keeps the bag intact.
    box.extra = { ...box.extra, box: { slots: new Array(18).fill('stone'), counts: new Array(18).fill(100) } };
    g.menus.refresh();
    document.querySelector('#menu-inv button[data-bag-action="depositAll"]').click();
    const refused = total('wood') === 300 && lastToast().includes('Box full');
    const refusedDetail = { wood: total('wood'), toast: lastToast(), box: g.containerView() && g.containerView().slots.slice(0, 3) };
    // Saved with the world.
    g.save();
    const saved = JSON.parse(localStorage.getItem(g.saveKey)).placed.find((p) => p.id === box.id);
    const persisted = saved && saved.extra && saved.extra.box && saved.extra.box.counts[0] === 100;
    g.menus.close(); steps(1);
    const closed = g.container === null;
    return { ok: hint === 'E · Open' && opened && buttons && shiftIn && kept && inBox && back && refused && persisted && closed,
      hint, opened, buttons, shiftIn, kept, inBox, back, refused, refusedDetail, persisted, closed };
  `);

  await run('drop: drag out of the panel drops on the ground; E picks it up; bags save, rot and catch a broken box', `
    ${invH}
    reset(); put(0, 'rock', 1); put(7, 'wood', 80); put(8, 'stone', 30);
    g.groundBags.load([]);
    openInv();
    drag(slotEl(7), { x: 4, y: 4 });
    const dropped = inv.slots[7] === null && g.groundBags.bags.length === 1 && g.groundBags.bags[0].items.wood === 80;
    // Right-drag out drops half.
    drag(slotEl(8), { x: 4, y: 4 }, 2);
    const halfDrop = inv.counts[8] === 15 && g.groundBags.bags.length === 1 && g.groundBags.bags[0].items.stone === 15;
    g.menus.close();
    g.input.locked = true; g.input.pitch = 1.4;
    $('#overlay').classList.add('hidden');
    steps(2);
    const prompt = $('#target').textContent;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true }));
    const picked = g.groundBags.bags.length === 0 && total('wood') === 80 && total('stone') === 30;
    // Saved, restored, and gone after five minutes.
    g.groundBags.drop('scrap', 3, g.player.pos.x + 1, g.player.pos.y, g.player.pos.z);
    g.save();
    const save = JSON.parse(localStorage.getItem(g.saveKey)).groundBags;
    g.groundBags.load([]);
    g.groundBags.load(save);
    const restored = g.groundBags.bags.length === 1 && g.groundBags.bags[0].items.scrap === 3;
    g.groundBags.update(301);
    const rotted = g.groundBags.bags.length === 0;
    // A destroyed box spills its contents as a ground bag.
    const box = placeBox();
    box.extra = { box: { slots: ['wood', ...new Array(17).fill(null)], counts: [42, ...new Array(17).fill(0)] } };
    g.world.removePlaced(box.id);
    const spilled = g.groundBags.bags.length === 1 && g.groundBags.bags[0].items.wood === 42;
    g.groundBags.load([]);
    g.input.pitch = 0;
    return { ok: dropped && halfDrop && prompt.includes('Dropped bag') && prompt.includes('Pick up') && picked && restored && rotted && spilled,
      dropped, halfDrop, prompt, picked, restored, rotted, spilled };
  `);

  await run('controller: X quick-move, Y split, RB drop, RT loot all, LT deposit all', `
    ${invH}
    ${padH}
    plug(); neutral();
    reset(); put(0, 'rock', 1); put(7, 'wood', 100); put(8, 'stone', 40);
    g.groundBags.load([]);
    const box = placeBox();
    $('#overlay').classList.add('hidden'); g.input.locked = true;
    g.openStorage({ solo: box });
    steps(1);
    g.padNav.mark(slotEl(8));
    tapBtn(3);
    const split = inv.counts[8] === 20 && inv.slots.filter((s) => s === 'stone').length === 2;
    g.padNav.mark(slotEl(7));
    tapBtn(2);
    const quick = inv.slots[7] === null && g.containerView().slots.includes('wood');
    tapBtn(7);
    const lootAll = total('wood') === 100 && g.containerView().slots.every((s) => s === null);
    tapBtn(6);
    const depositAll = inv.slots[0] === 'rock' && inv.slots.slice(6).every((s) => s === null);
    tapBtn(7);
    const stoneSlot = inv.slots.findIndex((s) => s === 'stone');
    g.padNav.mark(slotEl(stoneSlot));
    tapBtn(5);
    const dropped = g.groundBags.bags.length === 1 && g.groundBags.bags[0].items.stone > 0;
    const legend = $('#pad-legend').textContent;
    tapBtn(1);
    g.groundBags.load([]);
    plug(false); window.__glyphs.setInputDevice('kbm');
    return { ok: split && quick && lootAll && depositAll && dropped && legend.includes('Loot all') && legend.includes('Quick move'),
      split, quick, lootAll, depositAll, dropped, legend };
  `);

  await run('online: every move waits for the server receipt and lands on the right slot', `
    ${invH}
    reset(); put(0, 'wood', 50); put(7, 'wood', 100); put(8, 'stone', 20);
    const sent = [];
    let next = 900;
    const counts = { wood: 150, stone: 20 };
    const realMp = g.multiplayer;
    g.multiplayer = {
      net: { inventory: counts, inventoryIntent: (op, p) => { sent.push([op, p]); return ++next; } },
      inventoryIntent(op, p) { return this.net.inventoryIntent(op, p); },
      boxView: null,
    };
    const receipt = (extra) => g.onBagReceipt({ actionId: next, ok: true, ...extra });
    // Layout: nothing moves before the server validates.
    g.bagOp({ kind: 'move', from: 8, to: 12 });
    const waited = inv.slots[8] === 'stone' && inv.slots[12] === null && sent.at(-1)[0] === 'move';
    receipt({ op: 'move' });
    const moved = inv.slots[12] === 'stone' && inv.slots[8] === null;
    // A refused layout op changes nothing.
    g.bagOp({ kind: 'split', from: 7, n: 30 });
    g.onBagReceipt({ actionId: next, ok: false, op: 'split', reason: 'nope' });
    const refused = inv.counts[7] === 100 && inv.slots.filter((s) => s === 'wood').length === 2;
    // Drop from slot 7: the server removes 100 wood; slot 7 (not slot 0)
    // must be the one that empties.
    g.bagOp({ kind: 'drop', from: 7 });
    const dropSent = JSON.stringify(sent.at(-1)) === JSON.stringify(['drop', { item: 'wood', count: 100 }]);
    const untouched = inv.counts[7] === 100;
    counts.wood = 50;
    receipt({ op: 'drop', dropped: ['wood', 100] });
    const rightSlot = inv.slots[7] === null && inv.slots[0] === 'wood' && inv.counts[0] === 50;
    // Box deposit: the server's moved count is what leaves the slot.
    g.container = { netId: 77 };
    g.bagOp({ kind: 'put', from: 0, n: 50 });
    const putSent = sent.at(-1)[0] === 'boxPut' && sent.at(-1)[1].box === 77 && sent.at(-1)[1].count === 50;
    counts.wood = 20;
    receipt({ op: 'boxPut', moved: [['wood', 30]], box: { id: 77, items: { wood: 30 } } });
    const partial = inv.counts[0] === 20;
    // Loot all online: the new stacks open in the backpack, not the hotbar.
    g.bagOp({ kind: 'takeAll' });
    const takeSent = sent.at(-1)[0] === 'boxTakeAll';
    counts.scrap = 7;
    receipt({ op: 'boxTakeAll', moved: [['scrap', 7]], box: { id: 77, items: {} } });
    const scrapSlot = inv.slots.indexOf('scrap');
    const backpack = scrapSlot >= inv.hotbar;
    g.container = null;
    g.multiplayer = realMp;
    return { ok: waited && moved && refused && dropSent && untouched && rightSlot && putSent && partial && takeSent && backpack,
      waited, moved, refused, dropSent, untouched, rightSlot, putSent, partial, takeSent, scrapSlot };
  `);

  // ---- Storage box polish: names, fill warning, crosshair preview, keys --
  const boxH = `
    // Aim the crosshair at a placed box (or away) and run two frames.
    const aimAt = (box) => {
      $('#overlay').classList.add('hidden');
      g.input.locked = true;
      const eye = new T.Vector3(); g.player.eyePosition(eye);
      const dx = box.x + 0.5 - eye.x, dz = box.z + 0.5 - eye.z, dy = box.y + 0.35 - eye.y;
      g.input.yaw = Math.atan2(-dx, -dz); g.input.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      steps(2);
    };
    const fillBox = (box, pairs) => {
      const slots = new Array(18).fill(null), counts = new Array(18).fill(0);
      pairs.forEach(([id, n], i) => { slots[i] = id; counts[i] = n; });
      box.extra = { ...box.extra, box: { slots, counts } };
    };
    const maxOf = (id) => { const t = new g.inventory.constructor(1); return t.roomFor(id); };
    const field = () => document.querySelector('#box-label');
    const typeInto = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === 'Enter' ? 'Enter' : k === 'Escape' ? 'Escape' : 'Key' + k.toUpperCase(), bubbles: true, cancelable: true }));
    const action = (a) => document.querySelector('#menu-inv button[data-bag-action="' + a + '"]').click();
  `;

  await run('box names: rename from the panel (sanitised, capped, Esc cancels, empty clears, saved), label on the crosshair', `
    ${invH}
    ${boxH}
    reset(); put(0, 'rock', 1);
    const box = placeBox();
    g.openStorage({ solo: box });
    action('rename');
    const focused = document.activeElement === field();
    typeInto(field(), '  Base <loot>   "stash" ');
    // A re-render mid-typing (a count push) keeps the draft.
    g.menus.refresh();
    const kept = field() && field().value === '  Base <loot>   "stash" ';
    key(field(), 'Enter');
    const named = box.extra.label === 'Base loot stash' && !field();
    const title = $('#menu-inv .box-title').textContent;
    const kind = ($('#menu-inv .box-kind') || {}).textContent;
    // Escape cancels the edit, not the panel.
    action('rename'); typeInto(field(), 'nope'); key(field(), 'Escape');
    const escaped = box.extra.label === 'Base loot stash' && g.menus.open === 'inv' && !field();
    action('rename'); typeInto(field(), 'x'.repeat(40)); key(field(), 'Enter');
    const capped = box.extra.label === 'x'.repeat(24) && field() === null;
    const maxlen = (() => { action('rename'); const m = field().maxLength; key(field(), 'Escape'); return m; })();
    action('rename'); typeInto(field(), 'Ore'); action('saveLabel');
    g.save();
    const saved = JSON.parse(localStorage.getItem(g.saveKey)).placed.find((p) => p.id === box.id).extra.label === 'Ore';
    g.menus.close(); steps(1);
    aimAt(box);
    const crosshair = $('#target').textContent;
    g.openStorage({ solo: box });
    action('rename'); typeInto(field(), '   '); key(field(), 'Enter');
    const cleared = !('label' in box.extra) && $('#menu-inv .box-title').textContent === 'Wood Storage Box' && !$('#menu-inv .box-kind');
    g.menus.close(); steps(1);
    return { ok: focused && kept && named && title === 'Base loot stash' && kind === 'Wood Storage Box' && escaped && capped
        && maxlen === 24 && saved && crosshair.startsWith('Ore') && cleared,
      focused, kept, named, title, kind, escaped, capped, maxlen, saved, crosshair, cleared };
  `);

  await run('box preview: the crosshair lists the biggest stacks, slots used, +more, Empty and FULL; hidden target is empty', `
    ${invH}
    ${boxH}
    g.menus.close();
    const box = placeBox();
    fillBox(box, [['stone', 60], ['wood', 300], ['scrap', 5], ['cloth', 10]]);
    aimAt(box);
    const t = $('#target');
    const names = [...t.querySelectorAll('.tp-item')].map((e) => e.title + ':' + e.querySelector('b').textContent);
    const listed = JSON.stringify(names) === JSON.stringify(['Wood:300', 'Stone:60', 'Cloth:10']);
    const more = (t.querySelector('.tp-more') || {}).textContent === '+1 more';
    const fill = (t.querySelector('.tp-fill') || {}).textContent === '4/18';
    const hint = t.querySelector('.tg-line').textContent.includes('Open');
    const notFull = !t.querySelector('.tp-full') && !t.classList.contains('box-full');
    // The readout is rebuilt only when it changes (it runs every frame).
    const node = t.querySelector('.tg-preview');
    steps(2);
    const stable = t.querySelector('.tg-preview') === node;
    fillBox(box, []);
    steps(2);
    const empty = (t.querySelector('.tp-empty') || {}).textContent === 'Empty' && t.querySelector('.tp-fill').textContent === '0/18';
    fillBox(box, new Array(18).fill(['stone', 10]));
    steps(2);
    const full = !!t.querySelector('.tp-full') && t.classList.contains('box-full') && t.querySelector('.tp-fill').textContent === '18/18';
    g.input.pitch = -1.4; g.input.yaw += Math.PI; steps(2);
    const hidden = t.style.display === 'none' && t.textContent === '' && !t.classList.contains('box-full');
    g.input.pitch = 0;
    return { ok: listed && more && fill && hint && notFull && stable && empty && full && hidden,
      names, listed, more, fill, hint, notFull, stable, empty, full, hidden };
  `);

  await run('box fill warning: nearly full (amber), full (red), partial deposit says what stayed in the bag', `
    ${invH}
    ${boxH}
    reset(); put(0, 'rock', 1);
    const box = placeBox();
    fillBox(box, new Array(15).fill(['stone', 1]));
    g.openStorage({ solo: box });
    const nearWarn = $('#menu-inv .box-warn.near');
    const near = !!nearWarn && nearWarn.textContent.includes('3 free slots') && !!$('#menu-inv .box-used.near');
    fillBox(box, new Array(18).fill(['stone', 1]));
    g.menus.refresh();
    const fullWarn = $('#menu-inv .box-warn.full');
    const full = !!fullWarn && fullWarn.textContent.includes('Box full') && !!$('#menu-inv .box-used.full') && !$('#menu-inv .box-warn.near');
    // One free slot left: a full wood stack goes in, the extra 50 stays.
    const woodMax = maxOf('wood');
    fillBox(box, new Array(17).fill(['stone', maxOf('stone')]));
    g.menus.refresh();
    put(7, 'wood', woodMax); put(8, 'wood', 50);
    action('depositAll');
    const toast = lastToast();
    const partial = toast.includes('Box full') && toast.includes('50 Wood stayed in your bag') && total('wood') === 50;
    const nowFull = !!$('#menu-inv .box-warn.full');
    // Single-stack deposit into a full box: refused, said, nothing lost.
    put(9, 'scrap', 4);
    slotEl(9).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    const refused = total('scrap') === 4 && lastToast().startsWith('Box full');
    fillBox(box, []);
    g.menus.refresh();
    const clear = !$('#menu-inv .box-warn');
    g.menus.close();
    return { ok: near && full && partial && nowFull && refused && clear, near, full, toast, partial, nowFull, refused, clear, woodMax };
  `);

  await run('box keys: L loots all (box open only, never while typing); the panel documents L and Shift+click', `
    ${invH}
    ${boxH}
    reset(); put(0, 'rock', 1);
    const box = placeBox();
    fillBox(box, [['wood', 120], ['scrap', 6]]);
    g.openStorage({ solo: box });
    const keys = ($('#menu-inv .box-keys') || {}).textContent || '';
    const sub = $('#menu-inv .menu-sub').textContent;
    const btn = $('#menu-inv button[data-bag-action="lootAll"]').textContent;
    const documented = keys.includes('L') && keys.includes('Loot all') && keys.includes('Shift') && keys.includes('Deposit') && sub.includes('L loots all') && btn.includes('L');
    // Typing a name: L is a letter, not Loot all.
    action('rename');
    field().dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', bubbles: true, cancelable: true }));
    const typing = total('wood') === 0 && g.containerView().slots.filter(Boolean).length === 2;
    key(field(), 'Escape');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', bubbles: true, cancelable: true }));
    const looted = total('wood') === 120 && total('scrap') === 6 && g.containerView().slots.every((s) => s === null);
    const backpack = inv.slots.indexOf('wood') >= inv.hotbar;
    // Bag only (no box): L does nothing.
    g.menus.close(); openInv();
    const before = JSON.stringify(inv.slots);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', bubbles: true, cancelable: true }));
    const noBox = JSON.stringify(inv.slots) === before && g.menus.open === 'inv' && !$('#menu-inv .box-keys');
    g.menus.close();
    return { ok: documented && typing && looted && backpack && noBox, documented, keys, sub, btn, typing, looted, backpack, noBox };
  `);

  await run('online box: rename is a server intent; the crosshair preview comes from throttled server looks', `
    ${invH}
    reset(); put(0, 'rock', 1);
    const sent = [];
    let next = 1200;
    const seen = new Map();
    let peeks = 0;
    const realMp = g.multiplayer;
    g.multiplayer = {
      net: { inventory: { rock: 1 }, inventoryIntent: (op, p) => { sent.push([op, p]); return ++next; } },
      inventoryIntent(op, p) { return this.net.inventoryIntent(op, p); },
      boxView: null, boxSeen: seen,
      peekBox(id, now) { peeks++; return true; },
    };
    g.container = { netId: 31 };
    g.bagOp({ kind: 'label', label: ' Raid <kit> ' });
    const renameSent = JSON.stringify(sent.at(-1)) === JSON.stringify(['boxLabel', { box: 31, label: 'Raid kit' }]);
    const unknown = g.netBoxTarget(31, 1000);
    const asked = peeks === 1 && unknown.name === 'Wood Storage Box' && !unknown.preview;
    seen.set(31, { items: { wood: 900, stone: 40 }, label: 'Raid kit', at: 1000 });
    const fresh = g.netBoxTarget(31, 2000);
    const live = fresh.name === 'Raid kit' && fresh.preview.used === 3 && fresh.preview.items[0][0] === 'wood' && !fresh.preview.stale;
    const old = g.netBoxTarget(31, 9000);
    const stale = old.preview.stale === true;
    g.container = null;
    g.multiplayer = realMp;
    return { ok: renameSent && asked && live && stale, renameSent, asked, live, stale, sent: sent.at(-1) };
  `);

  await run('clan panel: a bag opened before the inventory sync redraws when the counts arrive (deposit rows appear, patched in place)', `
    ${invH}
    reset(); put(0, 'rock', 1);
    g.menus.close();
    const realMp = g.multiplayer;
    // Online, before the first inventory push: net.inventory is unset.
    const net = { inventory: null };
    g.multiplayer = {
      net,
      clan: () => ({ clan: 'Wolves', status: '', invite: null, members: [{ id: 1, name: 'alice' }], storage: {} }),
      nearbyPlayers: () => [],
      clanAction() {},
    };
    g.toggleMenu('clan');
    const bagBox = () => document.querySelector('#menu-clan .clan-storage .clan-box');
    const before = bagBox().textContent.replace(/\\s+/g, ' ');
    const staleFirst = before.includes('Rock') && !bagBox().querySelector('button[data-item="wood"]');
    // The server's counts land while the panel is open.
    net.inventory = { rock: 1, wood: 25 };
    g.onNetInventory();
    const after = bagBox().textContent.replace(/\\s+/g, ' ');
    const depositBtn = !!bagBox().querySelector('button[data-clan="deposit"][data-item="wood"][data-n="25"]');
    const bagSynced = inv.count('wood') === 25 && inv.count('rock') === 1;
    // A later push patches the rows in place: the button under the pointer
    // stays the same node (a click racing the redraw still lands).
    const btn = bagBox().querySelector('button[data-clan="deposit"][data-item="wood"][data-n="1"]');
    net.inventory = { rock: 1, wood: 30 };
    g.onNetInventory();
    const sameNode = btn.isConnected && bagBox().querySelector('button[data-clan="deposit"][data-item="wood"][data-n="1"]') === btn
      && bagBox().textContent.includes('×30') && !!bagBox().querySelector('button[data-item="wood"][data-n="30"]');
    // The craft panel keeps refreshing; play (no panel) leaves the bag alone.
    g.closeMenu();
    net.inventory = { rock: 1, wood: 40 };
    g.onNetInventory();
    const untouchedInPlay = inv.count('wood') === 30;
    g.multiplayer = realMp;
    return { ok: staleFirst && after.includes('Wood') && after.includes('25') && depositBtn && bagSynced && sameNode && untouchedInPlay,
      staleFirst, before, after, depositBtn, bagSynced, sameNode, untouchedInPlay };
  `);

  // ---- Threat cues: creature awareness and damage direction --------------
  const threatH = `
    const ov = g.threats;
    const playNow = () => { g.menus.close(); $('#overlay').classList.add('hidden'); g.input.locked = true; g.input.pitch = 0; };
    const fwd = () => ({ x: -Math.sin(g.player.yaw), z: -Math.cos(g.player.yaw) });
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const deg = (a) => Math.round(a * 180 / Math.PI);
  `;

  await run('awareness: the creature AI detection drives an eye over a real wolf (noticing meter, alert, hostile); turned away an edge ping; despawn calms and fades', `
    ${threatH}
    playNow();
    g.applyAccessibility({ threatCues: true });
    g.survival.stats.health = 100;
    const wasEnabled = g.creatures.enabled;
    g.creatures.setEnabled(true);
    ov.clear();
    const edges = [];
    const prev = g.creatures.onAlertState;
    // Only the creature AI decides: spawn a wolf ahead and let it notice us.
    const f = fwd(), p = g.player.pos;
    const id = g.creatures.spawnAt('wolf', p.x + f.x * 12, p.z + f.z * 12);
    if (!id) return { ok: false, why: 'wolf proto not loaded' };
    g.creatures.onAlertState = (e) => { if (e.id === id) edges.push(e.level); prev(e); };
    g.creatures.noise(p.x, p.y, p.z, 40, 'shot');
    const seen = {};
    for (let i = 0; i < 900 && !seen.hostile; i++) {
      g.input.yaw = g.player.yaw; steps(1);
      g.survival.stats.health = 100;
      const m = ov.state().markers.find((m) => m.id === id && m.level !== 'calm');
      if (m && !seen[m.level]) seen[m.level] = { mode: m.mode, meter: m.meter, x: m.x, y: m.y };
    }
    const st = ov.state().markers.find((m) => m.id === id);
    const eye = !!st && !!document.querySelector('#threat-layer .aw-mark[data-id="' + id + '"] svg .pupil');
    const levels = Object.keys(seen);
    const anyOn = Object.values(seen).some((v) => v.mode === 'on');
    // The marker follows the AI's levels, edges only.
    const edgesOk = edges.length > 0 && edges.every((l, i) => i === 0 || l !== edges[i - 1]) && edges[0] !== 'calm';
    // Turn our back: the marker moves to the bottom edge as a ping.
    g.input.yaw += Math.PI; steps(1);
    g.survival.stats.health = 100;
    const back = ov.state().markers.find((m) => m.id === id);
    const ping = !!back && back.mode === 'edge' && back.y > innerHeight * 0.6
      && !!document.querySelector('#threat-layer .aw-mark.edge[data-id="' + id + '"]');
    // Despawn: the AI reports calm, the eye closes and fades.
    g.creatures['despawn'](id);
    steps(1);
    const calmEdge = edges.at(-1) === 'calm';
    const closing = ov.state().markers.find((m) => m.id === id)?.level === 'calm';
    steps(90);
    const gone = !ov.state().markers.some((m) => m.id === id) && !document.querySelector('#threat-layer .aw-mark[data-id="' + id + '"]');
    g.creatures.onAlertState = prev;
    g.creatures.setEnabled(wasEnabled);
    g.input.yaw -= Math.PI;
    return { ok: levels.length >= 2 && !!seen.hostile && anyOn && eye && edgesOk && ping && calmEdge && closing && gone,
      levels, anyOn, eye, edgesOk, ping, calmEdge, closing, gone, edges, seen, back };
  `);

  await run('awareness: passive creatures never mark; online the server mode is the input; the cue setting hides all', `
    ${threatH}
    playNow();
    ov.clear();
    const edges = [];
    const prev = g.creatures.onAlertState;
    g.creatures.onAlertState = (e) => { edges.push(e.id + ':' + e.level); prev(e); };
    const wasEnabled = g.creatures.enabled;
    g.creatures.setEnabled(true);
    const f = fwd(), p = g.player.pos;
    const cow = g.creatures.spawnAt('cow', p.x + f.x * 4, p.z + f.z * 4);
    steps(60);
    const passive = cow && !edges.some((e) => e.startsWith(cow + ':')) && !ov.state().markers.some((m) => m.id === cow);
    g.creatures['despawn'](cow);
    // Remote mode: the server's mode bits (MODE_LIST: idle 0, alert 1, pursue 3).
    edges.length = 0;
    const mgr = g.creatures;
    mgr.setRemote(true);
    const at = { x: p.x + f.x * 8, z: p.z + f.z * 8 };
    const list = (mode, hp = 50) => [{ id: 901, species: 'wolf', x: at.x, y: g.world.heightAt(at.x, at.z), z: at.z, yaw: 0, hp, mode }];
    let onlineMarks = [];
    for (const m of [0, 0, 1, 1, 3, 3]) {
      mgr.syncRemote(list(m), DT); steps(1);
      const mk = ov.state().markers.find((x) => x.id === '901');
      onlineMarks.push(mk ? mk.level : '-');
    }
    const online = onlineMarks[1] === '-' && onlineMarks[3] === 'alert' && onlineMarks[5] === 'hostile';
    mgr.syncRemote([], DT); steps(1);
    const leftCalm = ov.state().markers.find((x) => x.id === '901')?.level !== 'hostile';
    mgr.setRemote(false);
    steps(80);
    // The setting: off hides the layer and drops every cue.
    const id = g.creatures.spawnAt('wolf', p.x + f.x * 10, p.z + f.z * 10);
    g.creatures.noise(p.x, p.y, p.z, 40, 'shot');
    for (let i = 0; i < 400 && !ov.state().markers.length; i++) { steps(1); g.survival.stats.health = 100; }
    const had = ov.state().markers.length > 0;
    g.applyAccessibility({ threatCues: false });
    steps(1);
    const off = getComputedStyle($('#threat-layer')).display === 'none' && ov.state().markers.length === 0;
    const saved = JSON.parse(localStorage.getItem('grit-a11y-v1')).threatCues === false;
    g.applyAccessibility({ threatCues: true });
    g.creatures['despawn'](id);
    steps(80);
    g.menus.close(); g.menus.toggle('settings');
    document.querySelector('#menu-settings button[data-set-tab="access"]')?.click();
    const toggle = !!document.querySelector('#menu-settings button[data-a11y-threat][aria-pressed="true"]');
    g.menus.close();
    g.creatures.onAlertState = prev;
    g.creatures.setEnabled(wasEnabled);
    return { ok: passive && online && leftCalm && had && off && saved && toggle,
      passive, online, onlineMarks, leftCalm, had, off, saved, toggle };
  `);

  await run('damage direction: arcs point at the source, track it as you turn, merge repeats and fade', `
    ${threatH}
    playNow();
    ov.clear();
    g.input.yaw = 0; steps(1);
    const p = g.player.pos;
    const right = { x: p.x + 5, z: p.z }, behind = { x: p.x, z: p.z + 5 };
    const sandbox = g.sandbox; g.sandbox = false;
    // The real creature hit hook (solo): source on our right.
    g.creatures.onPlayerHit(8, right.x, p.y, right.z);
    g.survival.stats.health = 100;
    steps(1);
    const a1 = ov.state().arcs;
    const rightOk = a1.length === 1 && Math.abs(deg(a1[0].angle) - 90) <= 3 && document.querySelectorAll('#threat-layer .dmg-arc').length === 1;
    // Same place again: one arc, refreshed. Behind: a second arc at 180.
    g.creatures.onPlayerHit(8, right.x, p.y, right.z);
    g.creatures.onPlayerHit(8, behind.x, p.y, behind.z);
    g.survival.stats.health = 100;
    steps(1);
    const a2 = ov.state().arcs;
    const merged = a2.length === 2 && Math.abs(Math.abs(deg(a2[1].angle)) - 180) <= 3;
    // Turn 90 degrees right: the right-hand hit is now straight ahead.
    g.input.yaw = -Math.PI / 2; steps(1);
    const tracked = Math.abs(deg(ov.state().arcs[0].angle)) <= 3;
    const css = document.querySelector('#threat-layer .dmg-arc').style.transform.startsWith('rotate(');
    steps(110);
    const gone = ov.state().arcs.length === 0 && !document.querySelector('#threat-layer .dmg-arc');
    // Online: the hit event's source point drives the same arc.
    g.threats.damageFrom(p.x - 5, p.z, 12);
    steps(1);
    const online = Math.abs(deg(ov.state().arcs[0].angle) - 180) <= 3 || Math.abs(deg(ov.state().arcs[0].angle) + 180) <= 3;
    ov.clear();
    g.sandbox = sandbox; g.input.yaw = 0;
    return { ok: rightOk && merged && tracked && css && gone && online, a1, a2, rightOk, merged, tracked, css, gone, online };
  `);

  await run('inventory a11y: grid roles and labels, one tab stop, arrows move, Enter select/move, Shift+Enter, S, Delete, live region', `
    ${invH}
    reset(); put(0, 'rock', 1); put(7, 'wood', 100); put(8, 'stone', 40);
    g.groundBags.load([]);
    g.menus.close(); g.container = null; g.menus.toggle('inv');
    const grid = $('#menu-inv .inv-grid[role="grid"]');
    const label = slotEl(7).getAttribute('aria-label');
    const empty = slotEl(9).getAttribute('aria-label');
    const hot = slotEl(0).getAttribute('aria-label');
    const stops = document.querySelectorAll('#menu-inv .inv-slot[tabindex="0"]').length;
    const roles = [...document.querySelectorAll('#menu-inv .inv-slot')].every((s) => s.getAttribute('role') === 'gridcell');
    const help = ($('#inv-keys-help') || {}).textContent || '';
    const press = (key, extra = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, code: extra.code || (key.length === 1 ? 'Key' + key.toUpperCase() : key), bubbles: true, cancelable: true, ...extra }));
    slotEl(0).focus();
    press('ArrowRight');
    const arrowR = document.activeElement === slotEl(1);
    press('ArrowDown');
    const arrowD = document.activeElement.dataset.slot === '9';
    // Enter on 7 selects; Enter on 12 moves it there.
    slotEl(7).focus(); press('Enter');
    const selected = $('#menu-inv .inv-slot.sel')?.dataset.slot === '7' && document.activeElement === slotEl(7);
    slotEl(12).focus(); press('Enter');
    const moved = inv.slots[12] === 'wood' && inv.slots[7] === null && document.activeElement === slotEl(12);
    // S splits half and keeps focus.
    press('s', { code: 'KeyS' });
    const split = inv.counts[12] === 50 && inv.slots.filter((s) => s === 'wood').length === 2 && document.activeElement === slotEl(12);
    // Shift+Enter quick-moves to the hotbar.
    press('Enter', { shiftKey: true });
    const quick = inv.slots[12] === null && inv.slots.slice(0, 6).includes('wood');
    // Delete drops the stack on the ground.
    slotEl(8).focus(); press('Delete');
    const dropped = inv.slots[8] === null && g.groundBags.bags.length === 1;
    await new Promise((r) => setTimeout(r, 60));
    const live = $('#inv-live');
    const spoke = live && live.getAttribute('aria-live') === 'polite' && live.textContent.includes('Dropped 40 Stone');
    g.groundBags.load([]);
    g.menus.close();
    return { ok: !!grid && /^Backpack slot 2, Wood times 100$/.test(label) && empty === 'Backpack slot 4, empty' && /^Hotbar 1, Rock times 1/.test(hot)
        && stops === 1 && roles && help.includes('Arrow keys') && arrowR && arrowD && selected && moved && split && quick && dropped && spoke,
      label, empty, hot, stops, roles, arrowR, arrowD, selected, moved, split, quick, dropped, spoke, liveText: live && live.textContent };
  `);

  await run('controller focus order: box opens on its first slot, pad ops keep focus on the slot, D-pad reaches box controls and the name field', `
    ${invH}
    ${padH}
    ${boxH}
    plug(); neutral();
    reset(); put(0, 'rock', 1); put(9, 'wood', 100);
    g.groundBags.load([]);
    const box = placeBox();
    fillBox(box, [['scrap', 5]]);
    $('#overlay').classList.add('hidden'); g.input.locked = true;
    // Bag only: focus starts on bag slot 1.
    g.menus.close(); g.container = null; g.padNav.clear(); g.toggleMenu('inv'); steps(2);
    g.padNav.ensure(g.padNavRoot());
    const bagFirst = g.padNav.current && g.padNav.current.dataset.grid === 'bag' && g.padNav.current.dataset.slot === '0';
    // Y split on slot 10 (index 9): focus stays on slot 10, not slot 1.
    g.padNav.mark(slotEl(9));
    tapBtn(3);
    const kept = g.padNav.current && g.padNav.current.dataset.grid === 'bag' && g.padNav.current.dataset.slot === '9' && g.padNav.current.isConnected;
    g.closeMenu(); steps(1);
    // Opening a box: focus on the box's first slot.
    g.openStorage({ solo: box }); steps(2);
    const boxFirst = g.padNav.current && g.padNav.current.dataset.grid === 'box' && g.padNav.current.dataset.slot === '0';
    // X on the box slot takes it; focus stays on that box slot.
    tapBtn(2);
    const tookKept = total('scrap') === 5 && g.padNav.current?.dataset.grid === 'box' && g.padNav.current?.dataset.slot === '0';
    // Up from the box grid walks the box controls: key strip row, then Loot all / Rename.
    const visited = [];
    for (let i = 0; i < 4; i++) { g.padNavMove('up'); visited.push(g.padNav.current?.dataset.bagAction || g.padNav.current?.dataset.grid || g.padNav.current?.tagName); }
    const controls = visited.some((v) => ['lootAll', 'depositAll', 'rename'].includes(v));
    // The rename field is reachable once open.
    $('#menu-inv button[data-bag-action="rename"]').click();
    const nameField = g.padNav.candidates($('#menu-inv')).includes($('#box-label'));
    key(field(), 'Escape');
    tapBtn(1);
    plug(false); window.__glyphs.setInputDevice('kbm');
    g.groundBags.load([]);
    return { ok: bagFirst && kept && boxFirst && tookKept && controls && nameField, bagFirst, kept, boxFirst, tookKept, visited, controls, nameField,
      cur: g.padNav.current && g.padNav.current.outerHTML.slice(0, 80) };
  `);

  // ---- Death: cause, recap / death screen, death marker; onboarding H ------
  const deathH = `
    const playD = () => { g.menus.close(); $('#overlay').classList.add('hidden'); g.input.locked = true; g.input.pitch = 0; };
    const clearBags = () => { for (const q of [...g.world.placedList()]) if (q.type === 'sleeping_bag') g.world.removePlaced(q.id); };
    const killBy = (stats) => { Object.assign(g.survival.stats, { health: 0.01, hunger: 80, thirst: 80, temp: 28, bleeding: 0 }, stats); steps(1); };
  `;

  await run('death (solo): recap names the cause and where you woke; a red death mark on compass and map until you walk back', `
    ${deathH}
    playD();
    clearBags();
    g.survival.respawn();
    // A sleeping bag 30 m away: death by thirst far from it.
    const p = g.player.pos;
    const bx = Math.floor(p.x) + 30, bz = Math.floor(p.z);
    g.world.setPlaced({ id: g.world.placedKey(bx, bz), type: 'sleeping_bag', x: bx, y: g.world.heightAt(bx + 0.5, bz + 0.5), z: bz });
    g.lifeT = 125;
    const fell = { x: p.x, z: p.z };
    killBy({ thirst: 0 });
    const st = g.deathScreen.state();
    const recap = st.mode === 'recap' && /You died/.test(st.recap) && st.recap.includes('Died of thirst')
      && /Survived 2:0[0-9]/.test(st.recap) && /Woke at your sleeping bag · 3\\d m from where you fell/.test(st.recap);
    const woke = Math.hypot(p.x - bx - 0.5, p.z - bz - 0.5) < 0.1 && g.survival.stats.health === 100;
    const noBlock = !g.deathScreen.active && g.padMode() === 'play';
    steps(1);
    const pip = $('#compass-wp .c-wp.c-death');
    const pipOk = !!pip && /^Death · 3\\d m$/.test(pip.title);
    const mapOk = g.deathMark && Math.hypot(g.deathMark.x - fell.x, g.deathMark.z - fell.z) < 0.01;
    // The card fades; the mark stays until we walk back to it.
    steps(60 * 8);
    const faded = g.deathScreen.state().mode === 'none';
    const stillMarked = !!$('#compass-wp .c-wp.c-death');
    g.player.spawn(fell.x + 1, g.world.heightAt(fell.x + 1, fell.z), fell.z); steps(2);
    const cleared = !$('#compass-wp .c-wp.c-death') && g.deathMark === null;
    // A creature kill names the creature.
    g.creatures.setEnabled(true);
    const wolf = g.creatures.spawnAt('wolf', p.x + 2, p.z);
    steps(1);
    const ref = g.world.creatures.get(wolf);
    g.survival.stats.health = 5;
    g.creatures.onPlayerHit(30, ref ? ref.x : p.x + 2, p.y + 0.5, ref ? ref.z : p.z);
    steps(1);
    // A bite to exactly 0 HP kills on that frame (no regen back from 0).
    const byWolf = g.deathScreen.state().recap.includes('Killed by Wolf') && g.survival.stats.health === 100;
    g.creatures['despawn'](wolf);
    clearBags();
    g.deathMark = null; steps(1);
    return { ok: recap && woke && noBlock && pipOk && !!mapOk && faded && stillMarked && cleared && byWolf,
      recap, woke, noBlock, pipOk, mapOk: !!mapOk, faded, stillMarked, cleared, byWolf, text: st.recap, pip: pip && pip.title };
  `);

  await run('death (online): the screen holds while the server does, names the killer and the bag, wakes now on Space or pad A, closes on respawn', `
    ${deathH}
    ${padH}
    playD();
    const realMp = g.multiplayer;
    const sent = [];
    g.multiplayer = { net: { sendAction: (t, pl) => { sent.push(t); return 1; } } };
    g.lifeT = 61;
    const p = g.player.pos;
    g.onNetDeath({ byName: 'Bob', bag: 40001, dropped: { wood: 20 }, x: p.x + 3, z: p.z, respawnIn: 3 });
    const st = g.deathScreen.state();
    const shown = !$('#death-screen').classList.contains('hidden') && st.mode === 'screen' && st.cause === 'Killed by Bob'
      && st.facts.includes('Survived1:01') && st.facts.includes('In a bag where you fell') && st.count === 'Waking in 3';
    const dialog = $('#death-screen').getAttribute('role') === 'alertdialog';
    g.deathScreen.update(1.2);
    const ticking = g.deathScreen.state().count === 'Waking in 2';
    const marked = g.deathMark && g.deathMark.bag && g.deathMark.label === 'Your bag';
    // Controller: the screen is a menu for the pad and A presses Wake now.
    const padMenu = g.padMode() === 'menu' && g.padNav.ensure(g.padNavRoot()) === $('#death-screen .death-wake');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
    const spaced = sent.filter((t) => t === 'respawn').length === 1 && g.deathScreen.state().count === 'Waking…';
    // A respawn that never needed the key: the wild, no bag.
    g.onNetRespawn();
    const closed = $('#death-screen').classList.contains('hidden') && !g.deathScreen.active && g.lifeT === 0;
    Object.assign(g.survival.stats, { health: 0, thirst: 80, hunger: 0, bleeding: 0 });
    g.onNetDeath({ byName: 'the wild', bag: null, dropped: {}, respawnIn: 3 });
    const wild = g.deathScreen.state().cause === 'Starved' && g.deathScreen.state().facts.includes('Nothing was dropped');
    $('#death-screen .death-wake').click();
    const clicked = sent.filter((t) => t === 'respawn').length === 2;
    g.onNetRespawn();
    g.multiplayer = realMp;
    g.deathMark = null; steps(1);
    return { ok: shown && dialog && ticking && !!marked && padMenu && spaced && closed && wild && clicked,
      shown, dialog, ticking, marked: !!marked, padMenu, spaced, closed, wild, clicked, st };
  `);

  await run('onboarding: a queued or showing tip retires once the player has done it (audit H)', `
    const ob = g.hud.onboarding;
    const tip = () => ({ on: $('#tip') ? $('#tip').classList.contains('on') : null, text: ($('.onb-tip.on, #tip.on') || {}).textContent || '' });
    const host = document.querySelector('[class*="tip"].on') ;
    ob.reset();
    const ctx = { hunger: 100, thirst: 100, inWater: false, hasFood: false };
    ob.update(4, ctx);              // the harvest tip comes up
    ob.event('harvest');
    ob.update(0.1, ctx);            // stale: it fades now
    ob.update(0.5, ctx);
    const harvestRetired = !ob['showing'] || ob['showing'] !== 'tip-harvest';
    ob.update(0.1, ctx);            // the craft tip shows
    const craftShown = ob['showing'] === 'tip-craft';
    ob.event('craft');               // crafted while it is on screen
    ob.update(0.1, ctx);
    ob.update(0.5, ctx);
    const craftRetired = ob['showing'] !== 'tip-craft';
    // Queued and done before its turn: never shown.
    ob.reset();
    ob.update(4, ctx);              // harvest tip showing
    ob.event('harvest'); ob.event('craft'); ob.event('build');
    for (let i = 0; i < 20; i++) ob.update(0.5, ctx);
    const neverShown = !ob.tipsSeen.includes('tip-craft') && !ob.tipsSeen.includes('tip-build');
    ob.reset();
    return { ok: harvestRetired && craftShown && craftRetired && neverShown,
      harvestRetired, craftShown, craftRetired, neverShown, seen: ob.tipsSeen };
  `);

  await run('shop panel: a server push patches rows in place (the Buy under the pointer stays), a different listing rebuilds its row', `
    g.menus.close();
    const realMp = g.multiplayer;
    let view = { postId: 7, status: '', pendingScrap: 0, listings: [{ id: 11, item: 'wood', count: 100, price: 5 }, { id: 12, item: 'stone', count: 50, price: 3 }] };
    g.multiplayer = { shop: () => view, nearTradePost: () => 7, net: { inventory: { scrap: 20, wood: 10 } }, shopAction() {} };
    g.menus.toggle('shop');
    const buy = (id) => document.querySelector('#menu-shop button[data-shop="buy"][data-listing="' + id + '"]');
    const b11 = buy(11), b12 = buy(12), refresh = document.querySelector('#menu-shop button[data-shop="browse"]');
    // A push that only changes counts and the wallet: every node stays.
    view = { ...view, pendingScrap: 4, listings: [{ id: 11, item: 'wood', count: 90, price: 5 }, { id: 12, item: 'stone', count: 50, price: 3 }] };
    g.menus.refresh();
    const kept = buy(11) === b11 && b11.isConnected && buy(12) === b12 && document.querySelector('#menu-shop button[data-shop="browse"]') === refresh
      && document.querySelector('#menu-shop').textContent.includes('×90') && !document.querySelector('#menu-shop button[data-shop="collect"]').disabled;
    // Listing 11 sold out: row 1 is now listing 12. The old Buy for 11 is
    // gone, never relabelled to 12.
    view = { ...view, listings: [{ id: 12, item: 'stone', count: 50, price: 3 }] };
    g.menus.refresh();
    const noRelabel = !b11.isConnected && !!buy(12) && b11.dataset.listing === '11' && !buy(11);
    g.menus.close();
    g.multiplayer = realMp;
    return { ok: kept && noRelabel, kept, noRelabel };
  `);

  await run('panels patch in place: craft, cook, door and inventory keep their nodes across a redraw; pad focus survives; a drag survives a count push', `
    ${invH}
    ${padH}
    plug(); neutral();
    reset(); put(0, 'rock', 1); put(7, 'wood', 300); put(8, 'stone', 40);
    g.menus.close(); g.container = null;
    $('#overlay').classList.add('hidden'); g.input.locked = true;
    const kept = {};
    for (const which of ['craft', 'cook', 'door', 'inv']) {
      g.menus.close(); g.menus.toggle(which);
      const root = document.querySelector('#menu-' + which + ' .menu-body');
      const els = [...root.querySelectorAll('button, .inv-slot, input, h2')].slice(0, 6);
      g.menus.refresh(); g.menus.refresh();
      kept[which] = els.length > 0 && els.every((el) => el.isConnected && root.contains(el));
    }
    // Controller focus on a Craft button survives a push redraw.
    g.menus.close(); g.toggleMenu('craft'); steps(1);
    const craftBtn = $('#menu-craft button[data-recipe]:not([disabled])');
    window.__glyphs.setInputDevice('pad');
    g.padNav.mark(craftBtn);
    g.menus.refresh(); steps(1);
    const padKept = g.padNav.current === craftBtn && craftBtn.classList.contains('pad-focus');
    // Inventory: an online count push lands mid-drag; the drag continues
    // from the same node and the drop still merges.
    g.closeMenu(); openInv();
    const src = slotEl(7), dst = slotEl(9);
    const c0 = centre(src), c1 = centre(dst);
    const o = { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1 };
    src.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: c0.x, clientY: c0.y }));
    window.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: c0.x + 30, clientY: c0.y + 20 }));
    inv.counts[8] = 41;                       // the server's counts moved
    g.menus.refresh();
    const midDrag = src.isConnected && src.classList.contains('drag-src') && slotEl(8).textContent.includes('41');
    dst.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: c1.x, clientY: c1.y }));
    dst.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, clientX: c1.x, clientY: c1.y }));
    const dropped = inv.slots[9] === 'wood' && inv.counts[9] === 300 && inv.slots[7] === null && !document.querySelector('.inv-slot.drag-src');
    // A slot that changed item is relabelled for screen readers.
    const label = slotEl(9).getAttribute('aria-label');
    g.menus.close();
    plug(false); window.__glyphs.setInputDevice('kbm');
    return { ok: Object.values(kept).every(Boolean) && padKept && midDrag && dropped && /Wood times 300/.test(label),
      kept, padKept, midDrag, dropped, label };
  `);

  await run('panels: a control whose enabled state changes is a fresh node that matches the markup; unchanged controls are kept', `
    ${invH}
    g.menus.close(); reset(); put(0, 'rock', 1);
    g.menus.toggle('craft');
    const q = () => document.querySelector('#menu-craft button[data-recipe="campfire"]');
    const before = q();
    const refresh = (n) => { inv.slots[7] = n ? 'wood' : null; inv.counts[7] = n; g.menus.refresh(); };
    refresh(0);
    const offNode = q();
    const off = offNode.disabled;
    refresh(500);
    const onNode = q();
    const on = !onNode.disabled && onNode !== offNode && !offNode.isConnected;
    refresh(500);
    const kept = q() === onNode;           // nothing changed: same node
    refresh(0);
    const offAgain = q().disabled && q() !== onNode;
    g.menus.close(); reset();
    return { ok: off && on && kept && offAgain, off, on, kept, offAgain, firstSame: before === offNode };
  `);

  // Reload last: a fresh page must restore this device's waypoints (junk
  // entries dropped, duplicate ids made unique, coordinates clamped).
  await page.evaluate(() => localStorage.setItem('grit-waypoints-v1', JSON.stringify([
    { id: 1, x: 10, z: 20, label: 'Spring' },
    { id: 1, x: 30, z: 40, label: '' },
    { x: 'bad', z: 2 },
    null,
    { id: 4, x: 99999, z: 0 },
  ])));
  await page.evaluate(() => localStorage.setItem('grit-a11y-v1', JSON.stringify({ uiScale: 1.2, palette: 'blueyellow', captions: true })));
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });
  await run('waypoints: a reload restores them, junk dropped and coordinates clamped', `
    const w = g.waypoints;
    const pips = document.querySelectorAll('#compass-wp .c-wp').length;
    const ok = w.length === 3 && w[0].label === 'Spring' && w[0].x === 10
      && w[1].id === 2 && w[1].label === 'WP 2' && w[2].x === 9500 && pips === 3;
    localStorage.removeItem('grit-waypoints-v1');
    return { ok, w, pips };
  `);
  await run('a11y: a reload restores scale, palette and captions before the first frame', `
    const scale = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim();
    const zoom = getComputedStyle(document.querySelector('#hud')).zoom;
    const palette = document.body.dataset.palette;
    const caps = g.hud.captionsEnabled === true;
    const s = g.accessibility;
    localStorage.removeItem('grit-a11y-v1');
    g.applyAccessibility({ uiScale: 1, palette: 'default', captions: false });
    return { ok: scale === '1.2' && zoom === '1.2' && palette === 'blueyellow' && caps
      && s.uiScale === 1.2 && s.palette === 'blueyellow' && s.captions === true, scale, zoom, palette, caps, s };
  `);

  const failed = results.filter((r) => !r.ok);
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
