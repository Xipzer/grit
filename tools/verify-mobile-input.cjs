// GRIT mobile input verification: Puppeteer emulates an iPad (touch, no
// Pointer Lock, as iOS/iPadOS Safari) and then an iPhone viewport. It
// proves a player can move (keyboard and virtual stick), look (touch drag
// and trackpad drag), harvest, place a building (secondary click and the
// touch button), open the inventory and craft, and that the HUD and touch
// targets stay legible and >= 44 px at phone width.
//
// Usage: node tools/verify-mobile-input.cjs [capture dir]
// Requires: npm run build && a preview server (GRIT_URL, default :4173).

const puppeteer = require('./puppeteer.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12&touch=1');
const OUT = process.argv[2] || '/tmp/opencode/grit-mobile';

const IPAD = { width: 1024, height: 768, hasTouch: true, isMobile: true, deviceScaleFactor: 1 };
const IPHONE = { width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const DT = 1 / 60;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.setViewport(IPAD);
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
    // iOS/iPadOS Safari ships no Pointer Lock API.
    Object.defineProperty(Element.prototype, 'requestPointerLock', { value: undefined, configurable: true });
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });

  const cdp = await page.createCDPSession();
  const steps = (n) => page.evaluate((n, DT) => {
    for (let i = 0; i < n; i++) window.__game.update(DT);
  }, n, DT);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
  });
  const centre = (sel) => page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel);

  try {
    // ---- platform detection: no Pointer Lock, touch UI on -------------
    const mode = await page.evaluate(() => ({
      lockFree: window.__game.input.lockFree,
      locked: window.__game.input.locked,
      touchClass: document.body.classList.contains('touch'),
      display: getComputedStyle(document.getElementById('touch')).display,
    }));
    assert.equal(mode.lockFree, true, 'missing Pointer Lock must select the lock-free mode');
    assert.equal(mode.locked, true, 'lock-free sessions are live without a lock');
    assert.equal(mode.touchClass, true, 'touch controls are enabled on a touch device');
    assert.notEqual(mode.display, 'none', 'touch controls are visible');
    console.log('PASS lock-free mode on a touch device');

    // ---- Magic Keyboard: WASD moves ----------------------------------
    const p0 = await page.evaluate(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z }));
    await page.keyboard.down('KeyW');
    await steps(30);
    await page.keyboard.up('KeyW');
    const p1 = await page.evaluate(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z }));
    assert.ok(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 0.5, 'W moves the player');
    console.log('PASS keyboard move');

    // ---- Magic Keyboard: Space jumps ---------------------------------
    await page.keyboard.down('Space');
    await steps(2);
    const jump = await page.evaluate(() => ({
      held: window.__game.input.keys.has('Space'),
      vy: window.__game.player.vel.y,
    }));
    await page.keyboard.up('Space');
    assert.equal(jump.held, true, 'Space is held while the key is down');
    assert.ok(jump.vy > 0, `Space jumps (vy ${jump.vy})`);
    console.log('PASS keyboard jump');

    // ---- Magic Keyboard: V build mode, R reload, digits ---------------
    await page.keyboard.press('KeyV');
    const buildOn = await page.evaluate(() => window.__game.interact.buildMode);
    await page.keyboard.press('KeyV');
    assert.equal(buildOn, true, 'V toggles build mode');
    await page.keyboard.down('KeyR');
    const reload = await page.evaluate(() => window.__game.input.consumeReload());
    await page.keyboard.up('KeyR');
    assert.equal(reload, true, 'R queues a reload');
    await page.keyboard.press('Digit3');
    const selected = await page.evaluate(() => window.__game.inventory.selected);
    assert.equal(selected, 2, 'digit keys select hotbar slots');
    console.log('PASS keyboard V/R/digits');

    // ---- Touch: the build bar chips pick piece and material -----------
    // The bar is the only build menu on touch: a tap on a piece slot or a
    // material chip must run the same shortcut the keyboard uses.
    await page.keyboard.press('KeyV'); // back into build mode
    assert.equal(await page.evaluate(() => window.__game.interact.buildMode), true);
    const pieceTap = await centre('#buildbar .bslot:nth-child(3)');
    await touch('touchStart', pieceTap.x, pieceTap.y);
    await touch('touchEnd', 0, 0);
    const kind = await page.evaluate((DT) => {
      for (let i = 0; i < 2; i++) window.__game.update(DT);
      return window.__game.interact.buildKind;
    }, DT);
    assert.equal(kind, 'roof', `tapping the third piece slot picks the roof (${kind})`);
    const matTap = await centre('#buildbar .bmat:nth-child(2)');
    await touch('touchStart', matTap.x, matTap.y);
    await touch('touchEnd', 0, 0);
    const material = await page.evaluate((DT) => {
      for (let i = 0; i < 2; i++) window.__game.update(DT);
      return window.__game.interact.buildMaterial;
    }, DT);
    assert.equal(material, 'stone', `tapping the second material chip picks stone (${material})`);
    const hintsHidden = await page.evaluate(() =>
      getComputedStyle(document.querySelector('#buildbar .bhint')).display === 'none');
    assert.equal(hintsHidden, true, 'the desktop key hints stay hidden on touch');
    await page.keyboard.press('KeyV');
    console.log('PASS touch build bar (piece + material)');

    // ---- Magic Trackpad: wheel steps the hotbar ------------------------
    const wheelSel = await page.evaluate((DT) => {
      const g = window.__game;
      g.inventory.setSelected(0);
      document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
      for (let i = 0; i < 2; i++) g.update(DT);
      return g.inventory.selected;
    }, DT);
    assert.equal(wheelSel, 1, 'trackpad scroll steps the hotbar');
    console.log('PASS trackpad wheel');

    // ---- Magic Trackpad/mouse: drag looks around -----------------------
    const yawA = await page.evaluate(() => window.__game.input.yaw);
    await page.mouse.move(600, 350);
    await page.mouse.down();
    await page.mouse.move(680, 350, { steps: 4 });
    await page.mouse.up();
    const yawB = await page.evaluate(() => window.__game.input.yaw);
    assert.ok(yawB < yawA - 0.1, `mouse drag turns the view (${yawA.toFixed(2)} -> ${yawB.toFixed(2)})`);
    console.log('PASS mouse drag look');

    // ---- Touch: virtual stick moves -----------------------------------
    const t0 = await page.evaluate(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z }));
    await touch('touchStart', 120, 620);
    await touch('touchMove', 120, 552);
    await steps(30);
    const stick = await page.evaluate(() => ({ y: window.__game.input.stickY, x: window.__game.input.stickX }));
    await touch('touchEnd', 0, 0);
    const t1 = await page.evaluate(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z }));
    assert.ok(stick.y > 0.9, `stick pushes forward (${stick.y})`);
    assert.ok(Math.hypot(t1.x - t0.x, t1.z - t0.z) > 0.3, 'stick moves the player');
    console.log('PASS touch stick move');

    // ---- Touch: drag on the right side looks ---------------------------
    const yaw0 = await page.evaluate(() => window.__game.input.yaw);
    await touch('touchStart', 820, 300);
    await touch('touchMove', 720, 300);
    await touch('touchEnd', 0, 0);
    const yaw1 = await page.evaluate(() => window.__game.input.yaw);
    assert.ok(yaw1 > yaw0 + 0.3, `touch drag turns the view (${yaw0.toFixed(2)} -> ${yaw1.toFixed(2)})`);
    console.log('PASS touch look');

    // ---- Harvest: hold the touch button on a tree ---------------------
    const tree = await page.evaluate((DT) => {
      const g = window.__game;
      const o = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 30)
        .find((o) => o.hp > 0 && o.inst >= 0 && (o.type.startsWith('tree') || o.type.startsWith('rock')));
      if (!o) return null;
      const px = o.x + 1.4, pz = o.z;
      g.player.pos.set(px, g.world.heightAt(px, pz), pz);
      g.player.vel.set(0, 0, 0);
      // A real tool: 'axe' is not an item, so this used to hold an empty
      // hand, which cannot fell a tree.
      g.inventory.add('stone_hatchet', 1);
      g.inventory.setSelected(g.inventory.slots.indexOf('stone_hatchet'));
      const eye = { x: px, y: g.player.pos.y + g.player.eyeHeight, z: pz };
      const dx = o.x - eye.x, dy = o.y + 0.6 - eye.y, dz = o.z - eye.z, l = Math.hypot(dx, dy, dz);
      g.input.yaw = Math.atan2(-dx, -dz);
      g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
      for (let i = 0; i < 3; i++) g.update(DT);
      // Teleporting can stream chunks and re-key instances: read the id
      // back from the live hit, not the stale pre-move object.
      const hit = g.interact.hit?.obj;
      return hit ? { id: hit.id, hp: hit.hp, wood: g.inventory.count('wood') } : null;
    }, DT);
    assert.ok(tree, 'a harvestable object near spawn');
    const harvestBtn = await centre('button[data-touch="harvest"]');
    await touch('touchStart', harvestBtn.x, harvestBtn.y);
    await steps(120);
    await touch('touchEnd', 0, 0);
    const harvested = await page.evaluate((id) => {
      const g = window.__game;
      const o = g.world.objectsNear(g.player.pos.x, g.player.pos.z, 4).find((o) => o.id === id);
      // A depleted object stays listed with hp 0; a missing id is not a hit.
      return { found: !!o, hp: o ? o.hp : -1, wood: g.inventory.count('wood') };
    }, tree.id);
    assert.ok(harvested.found, 'the aimed target is still there to measure');
    assert.ok(harvested.hp < tree.hp || harvested.wood > tree.wood, 'holding Harvest damages/drops the target');
    console.log(`PASS harvest (hp ${tree.hp} -> ${harvested.hp}, wood ${tree.wood} -> ${harvested.wood})`);

    // ---- Place: secondary click, then the touch Place button -----------
    // Stand on a clear flat cell and aim at open ground `dx`/`dz` away, so
    // the two placements never fight over the same cell or a tree.
    const aim = (dx, dz) => page.evaluate((DT, dx, dz) => {
      const g = window.__game;
      g.inventory.slots.fill(null); g.inventory.counts.fill(0);
      g.inventory.add('foundation', 4);
      g.inventory.setSelected(g.inventory.slots.indexOf('foundation'));
      let spot = { x: g.player.pos.x, z: g.player.pos.z };
      for (let r = 0; r < 24; r++) {
        const x = g.player.pos.x + r, z = g.player.pos.z;
        if (g.world.heightAt(x, z) > 13 && g.world.slopeAt(x, z) < 0.15 && g.world.objectsNear(x, z, 3).length === 0) {
          spot = { x, z };
          break;
        }
      }
      g.player.pos.set(spot.x, g.world.heightAt(spot.x, spot.z), spot.z);
      g.player.vel.set(0, 0, 0);
      const eye = { x: spot.x, y: g.player.pos.y + g.player.eyeHeight, z: spot.z };
      const tx = spot.x + dx, tz = spot.z + dz, ty = g.world.heightAt(tx, tz) + 0.05;
      const ax = tx - eye.x, ay = ty - eye.y, az = tz - eye.z, l = Math.hypot(ax, ay, az);
      g.input.yaw = Math.atan2(-ax, -az);
      g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(ay / l)));
      for (let i = 0; i < 3; i++) g.update(DT);
      return g.world.placedList().length;
    }, DT, dx, dz);
    const placed0 = await aim(0, -2);
    await page.mouse.move(512, 384);
    await page.mouse.down({ button: 'right' });
    await steps(2);
    await page.mouse.up({ button: 'right' });
    const placed1 = await page.evaluate(() => window.__game.world.placedList().length);
    assert.ok(placed1 > placed0, `secondary click places a building (${placed0} -> ${placed1})`);
    const aimAgain = await aim(2, -2);
    const placeBtn = await centre('button[data-touch="place"]');
    await page.touchscreen.tap(placeBtn.x, placeBtn.y);
    await steps(2);
    const placed2 = await page.evaluate(() => window.__game.world.placedList().length);
    assert.ok(placed2 > aimAgain, `the touch Place button places a building (${aimAgain} -> ${placed2})`);
    console.log(`PASS place (secondary click and touch: ${placed0} -> ${placed1} -> ${placed2})`);

    // ---- Inventory and crafting from touch buttons ---------------------
    const invBtn = await centre('button[data-touch="Tab"]');
    await page.touchscreen.tap(invBtn.x, invBtn.y);
    const invOpen = await page.evaluate(() => !document.getElementById('menu-inv').classList.contains('hidden'));
    assert.equal(invOpen, true, 'the Inv button opens the inventory');
    await page.keyboard.press('Escape');
    const craftBtn = await centre('button[data-touch="KeyQ"]');
    await page.touchscreen.tap(craftBtn.x, craftBtn.y);
    const craftOpen = await page.evaluate(() => !document.getElementById('menu-craft').classList.contains('hidden'));
    assert.equal(craftOpen, true, 'the Craft button opens crafting');
    await page.evaluate(() => { window.__game.inventory.add('wood', 60); window.__game.inventory.add('stone', 5); window.__game.menus.refresh(); });
    const recipe = await page.evaluate(() => {
      const btn = document.querySelector('#menu-craft button[data-recipe]:not([disabled])');
      return btn ? { id: btn.dataset.recipe, owned: window.__game.inventory.count(btn.dataset.recipe) } : null;
    });
    assert.ok(recipe, 'an affordable recipe is on the craft list');
    await page.click(`#menu-craft button[data-recipe="${recipe.id}"]`);
    const crafted = await page.evaluate((id) => window.__game.inventory.count(id), recipe.id);
    assert.ok(crafted > recipe.owned, `crafting ${recipe.id} adds it to the bag (${recipe.owned} -> ${crafted})`);
    await page.keyboard.press('Escape');
    console.log(`PASS inventory + craft (${recipe.id})`);

    // ---- iPad capture --------------------------------------------------
    await page.evaluate(() => { window.__game.menus.close(); window.__game.render(); });
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: path.join(OUT, 'ipad.png') });

    // ---- iPhone viewport: legible HUD, 44 px targets --------------------
    await page.setViewport(IPHONE);
    await new Promise((r) => setTimeout(r, 400));
    await page.evaluate(() => window.__game.render());
    const phone = await page.evaluate(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const rects = (sel) => [...document.querySelectorAll(sel)].map((el) => el.getBoundingClientRect());
      const slots = rects('#hotbar .slot');
      const buttons = rects('#touch-actions button');
      const within = (r) => r.left >= -0.5 && r.top >= -0.5 && r.right <= vw + 0.5 && r.bottom <= vh + 0.5;
      return {
        vw, vh,
        scrollW: document.documentElement.scrollWidth,
        slots: slots.length,
        slotMin: Math.min(...slots.map((r) => r.width)),
        buttonMin: Math.min(...buttons.map((r) => Math.min(r.width, r.height))),
        buttonsInside: buttons.every(within),
        slotsInside: slots.every(within),
        charRight: document.getElementById('charinfo').getBoundingClientRect().right,
        hotbarBottom: Math.max(...slots.map((r) => r.bottom)),
        actionsTop: Math.min(...buttons.map((r) => r.top)),
      };
    });
    assert.equal(phone.slots, 6, 'six hotbar slots on the phone');
    assert.ok(phone.scrollW <= phone.vw, `no horizontal overflow (${phone.scrollW} <= ${phone.vw})`);
    assert.ok(phone.slotMin >= 44, `hotbar targets >= 44 px (${phone.slotMin})`);
    assert.ok(phone.buttonMin >= 44, `touch buttons >= 44 px (${phone.buttonMin})`);
    assert.ok(phone.buttonsInside, 'every touch button fits the phone viewport');
    assert.ok(phone.slotsInside, 'the hotbar fits the phone viewport');
    assert.ok(phone.charRight <= phone.vw, 'the vitals panel stays on screen');
    assert.ok(phone.hotbarBottom <= phone.actionsTop, 'the hotbar sits above the action buttons');
    await page.screenshot({ path: path.join(OUT, 'iphone.png') });
    console.log(`PASS iPhone layout (${phone.vw}x${phone.vh}, slots ${phone.slotMin}px, buttons ${phone.buttonMin}px)`);

    assert.deepEqual(problems, [], 'no page errors');
    console.log(`PASS mobile input (iPad + iPhone). Captures in ${OUT}`);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
