// Debug: check the sprint state after sprinting (sprintT, player.sprinting, vel).
const path = require('path');
const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });

  const result = await page.evaluate(() => {
    const g = window.__game;
    const DT = 1 / 60;
    const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
    g.input.locked = true;
    // Equip M16
    g.inventory.slots.fill(null);
    g.inventory.counts.fill(0);
    g.weapon.set('');
    g.inventory.add('ammo_556', 90);
    g.inventory.add('m16', 1);
    g.inventory.setSelected(g.inventory.slots.indexOf('m16'));
    steps(5);
    // Find a flat spot
    let flat = null;
    outer: for (let r = 0; r < 200; r += 4) {
      for (let dx = -r; dx <= r; dx += 4) {
        for (let dz = -r; dz <= r; dz += 4) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = g.player.pos.x + dx, z = g.player.pos.z + dz;
          if (g.world.heightAt(x, z) < 13) continue;
          if (g.world.slopeAt(x, z) > 0.4) continue;
          flat = { x, z };
          break outer;
        }
      }
    }
    const pos0 = { x: g.player.pos.x, z: g.player.pos.z };
    if (flat) { g.player.pos.set(flat.x, g.world.heightAt(flat.x, flat.z), flat.z); g.player.vel.set(0, 0, 0); }
    steps(30);
    const posBefore = { x: g.player.pos.x, z: g.player.pos.z };
    // Start sprinting
    g.input.keys.add('KeyW');
    g.input.keys.add('ShiftLeft');
    steps(30);
    const posAfter = { x: g.player.pos.x, z: g.player.pos.z };
    const vel = { x: g.player.vel.x, z: g.player.vel.z };
    const hSpeed = Math.hypot(vel.x, vel.z);
    return {
      flat: !!flat,
      posBefore, posAfter,
      moved: Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z),
      vel, hSpeed,
      sprintT: g.character.sprintT,
      playerSprinting: g.player.sprinting,
      playerFlying: g.player.flying,
      playerInWater: g.player.inWater,
      shiftHeld: g.input.keys.has('ShiftLeft'),
      wHeld: g.input.keys.has('KeyW'),
      weaponKind: g.weapon.kind,
      weaponId: g.weapon.id,
      gunSprintOut: g.weapon.sprintOut,
    };
  });
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
