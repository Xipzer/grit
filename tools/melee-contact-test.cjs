// GRIT melee contact-timing verification — headless puppeteer.
//
// Confirms the creature hit registers on the weapon's CONTACT BEAT (swingT
// crossing `contactTime`, items.ts), not a fixed mid-swing 0.5. For each test
// weapon it gets a creature into melee range, triggers one swing, and records
// the exact swingT at which the creature's HP drops; that must land on the
// weapon's contactTime (within one frame-step of dt/swingTime).
//
// Usage: node tools/melee-contact-test.cjs [outPrefix]
// Requires: npm run build && npm run preview (port 4173) running.

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12');
const OUT = process.argv[2] || '/tmp/opencode/grit-melee-contact';

// Weapons to verify, with their authored contactTime (must mirror items.ts).
const WEAPONS = [
  { id: 'sledge', contact: 0.52, swingTime: 0.85, reach: 2.1 },
  { id: 'stone_hatchet', contact: 0.45, swingTime: 0.55, reach: 2.0 },
  { id: 'knife', contact: 0.42, swingTime: 0.38, reach: 1.7 },
];

const H = `
const g = window.__game;
const T = window.__THREE;
const DT = 1 / 60;
const steps = (n) => { for (let i = 0; i < n; i++) g.update(DT); };
const ground = (x, z) => g.world.heightAt(x, z);
const walkable = (x, z) => ground(x, z) > 12.5 && g.world.slopeAt(x, z) < 0.5;
const teleport = (x, z, off = 0) => { g.player.pos.set(x, ground(x, z) + off, z); g.player.vel.set(0, 0, 0); };
const eyePos = () => { const v = new T.Vector3(); g.player.eyePosition(v); return v; };
const aimAt = (tx, ty, tz) => {
  const eye = eyePos();
  const dx = tx - eye.x, dy = ty - eye.y, dz = tz - eye.z;
  const l = Math.hypot(dx, dy, dz);
  g.input.yaw = Math.atan2(-dx, -dz);
  g.input.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(dy / l)));
};
const canvas = document.querySelector('canvas');
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
const parkOthers = (targetId) => {
  for (const l of g.creatures.live.values()) {
    if (l.c.id !== targetId) { const p = l.c.group.position; p.x = -9999; p.z = -9999; }
  }
};
const mdown = (b) => canvas.dispatchEvent(new MouseEvent('mousedown', { button: b }));
const mup = (b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b }));
const arm = (id) => {
  g.inventory.slots.fill(null);
  g.inventory.counts.fill(0);
  g.weapon.set('');
  g.inventory.add(id, 1);
  g.inventory.setSelected(g.inventory.slots.indexOf(id));
  steps(1);
};
const findCreature = (opts) => {
  const cands = g.creatures.list()
    .filter((c) => c.hp > 0)
    .filter((c) => {
      const r = g.world.creatures.get(c.id);
      return r && r.radius >= (opts.minRadius ?? 0.25);
    })
    .filter((c) => {
      const r = g.world.creatures.get(c.id);
      return dist(r.x, r.z, g.player.pos.x, g.player.pos.z) <= (opts.maxDist ?? 150);
    })
    .sort((a, b) => {
      const ra = g.world.creatures.get(a.id), rb = g.world.creatures.get(b.id);
      return dist(ra.x, ra.z, g.player.pos.x, g.player.pos.z) - dist(rb.x, rb.z, g.player.pos.x, g.player.pos.z);
    });
  for (const c of cands) {
    const r = g.world.creatures.get(c.id);
    const ang = Math.atan2(g.player.pos.z - r.z, g.player.pos.x - r.x);
    const x = r.x + Math.cos(ang) * opts.standoff, z = r.z + Math.sin(ang) * opts.standoff;
    if (!walkable(x, z)) continue;
    teleport(x, z);
    steps(1);
    const r2 = g.world.creatures.get(c.id);
    if (!r2) continue;
    aimAt(r2.x, r2.y, r2.z);
    steps(1);
    const d = new T.Vector3();
    g.input.viewDirection(d);
    const h = g.world.raycast(eyePos().x, eyePos().y, eyePos().z, d.x, d.y, d.z, opts.standoff + 6);
    if (h && h.kind === 'creature' && h.creature && h.creature.id === c.id) {
      return { id: c.id, ref: r2, species: c.species, state: c.state };
    }
  }
  return null;
};
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });

  const run = async (name, body) => {
    let detail;
    try {
      detail = await page.evaluate(new Function('return (function () { ' + H + '\n' + body + '\n})();'));
    } catch (e) {
      detail = { ok: false, error: String(e).slice(0, 300) };
    }
    console.log((detail && detail.ok ? 'OK  ' : 'BAD ') + name + '  ' + JSON.stringify(detail).slice(0, 200));
    return detail;
  };

  const results = [];
  for (const w of WEAPONS) {
    // Each scenario parks every non-target creature out of the world and
    // may kill the target. Never inherit that fixture for the next weapon.
    await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction('window.__game', { timeout: 120000, polling: 100 });
    await run('setup', `
    g.input.locked = true;
    let n = 0;
    for (let i = 0; i < 400; i++) { g.update(DT); n = 0; for (const c of g.world.entries()) n++; if (n >= 49) break; }
    return { ok: n >= 49, chunks: n };
  `);
    await run('spawn', `
    let n = 0;
    for (let i = 0; i < 600 && n === 0; i++) { g.update(DT); n = g.creatures.list().length; }
    return { ok: n > 0, spawned: n };
  `);

    const detail = await run('contact-' + w.id, `
      arm(${JSON.stringify(w.id)});
      // Settle this fresh world, then find a target at a verified standoff.
      steps(90);
      let r = null;
      for (const so of [1.6, 1.3, 2.0, 1.1]) {
        r = findCreature({ minRadius: 0.25, standoff: so, maxDist: 150 });
        if (r) break;
        steps(30);
      }
      if (!r) return { ok: false, detail: 'no creature with a clear line in melee range' };
      parkOthers(r.id);
      for (let i = 0; i < 60; i++) { parkOthers(r.id); steps(1); }
      const live = g.creatures.live.get(r.id);
      if (!live) return { ok: false, detail: 'creature despawned' };
      if (!['alert', 'pursue', 'attack'].includes(live.c.state)) live.c.state = 'attack';
      // Close into melee range.
      let ref = g.world.creatures.get(r.id);
      for (let i = 0; i < 300; i++) {
        parkOthers(r.id);
        steps(1);
        ref = g.world.creatures.get(r.id);
        if (!ref) return { ok: false, detail: 'creature despawned' };
        if (Math.hypot(ref.x - g.player.pos.x, ref.z - g.player.pos.z) < 1.4) break;
      }
      if (!ref) return { ok: false, detail: 'creature despawned' };
      aimAt(ref.x, ref.y, ref.z);
      parkOthers(r.id);
      steps(1);
      if (g.interact.hit.kind !== 'creature' || g.interact.hit.creature.id !== r.id) {
        return { ok: false, detail: 'crosshair not on target: ' + g.interact.hit.kind };
      }
      const home = { x: ref.x, z: ref.z };
      const hp0 = ref.hp;
      // Record the swingT at which the creature takes damage.
      let hitSwingT = null, hitHp = null;
      const origHit = g.interact.onCreatureHit;
      g.interact.onCreatureHit = (id, ...a) => {
        if (id === r.id) { hitSwingT = g.weapon.swingT; hitHp = g.world.creatures.get(r.id) ? g.world.creatures.get(r.id).hp : 0; }
        return origHit && origHit.apply(g.interact, [id, ...a]);
      };
      mdown(0);
      for (let i = 0; i < 60 && hitSwingT === null; i++) {
        parkOthers(r.id);
        const r3 = g.world.creatures.get(r.id);
        if (r3) aimAt(r3.x, r3.y, r3.z);
        steps(1);
        const lv = g.creatures.live.get(r.id);
        if (lv) { lv.c.group.position.x = home.x; lv.c.group.position.z = home.z; }
      }
      mup(0);
      steps(5);
      const ref2 = g.world.creatures.get(r.id);
      const hp1 = ref2 ? ref2.hp : 0;
      return { ok: hitSwingT !== null && hp1 < hp0,
        species: r.species, contact: ${JSON.stringify(w.contact)},
        hitSwingT: hitSwingT === null ? null : +hitSwingT.toFixed(3),
        frameStep: +(${JSON.stringify(w.swingTime)} ? (1/60) / ${JSON.stringify(w.swingTime)} : 0).toFixed(4),
        hp0, hp1, delta: hp0 - hp1 };
    `);
    results.push({ id: w.id, ...detail });
  }

  // Report + assert each hit landed on its contact beat.
  console.log('\n=== CONTACT TIMING ===');
  let failed = 0;
  for (const r of results) {
    if (!r.ok) { console.log('FAIL ' + r.id + '  ' + JSON.stringify(r).slice(0, 160)); failed++; continue; }
    const lo = r.contact - 0.01;
    const hi = r.contact + r.frameStep + 0.01;
    const ok = r.hitSwingT >= lo && r.hitSwingT <= hi;
    console.log((ok ? 'PASS' : 'FAIL') + ' ' + r.id + '  contact=' + r.contact +
      '  hitSwingT=' + r.hitSwingT + '  (window ' + lo.toFixed(3) + '..' + hi.toFixed(3) + ')  dmg=' + r.delta);
    if (!ok) failed++;
  }
  console.log('\n=== SUMMARY ===');
  console.log(results.length + ' weapons, ' + failed + ' failed');
  if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors.slice(0, 5)));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('HARNESS ERROR:', e);
  process.exit(2);
});
