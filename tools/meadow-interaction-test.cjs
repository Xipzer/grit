// Meadow must not change interaction raycasts or HUD prompts. One production
// page, deterministic targets only. Baseline/candidate comparison is done by
// replaying this exact file against each checkout (see verify-meadow-all.cjs).
const assert = require('node:assert/strict');
const puppeteer = require(process.env.PUPPETEER_PATH || '/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');
const url = require('./preview-url.cjs');

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`, args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 1; });
    await page.goto(url('?menu=0&fresh=1&seed=123&time=12'));
    await page.waitForFunction('!!window.__game', { polling: 100, timeout: 120000 });
    const evidence = await page.evaluate(() => {
      const g = window.__game, w = g.world, T = window.__THREE;
      const tick = n => { for (let i=0;i<n;i++) g.update(1/60); };
      const eye = new T.Vector3();
      const stand = (x,z) => { g.player.spawn(x,w.heightAt(x,z)+.01,z); g.player.vel.set(0,0,0); };
      const aim = (x,y,z) => { g.player.eyePosition(eye); const dx=x-eye.x,dy=y-eye.y,dz=z-eye.z;
        g.input.yaw=Math.atan2(-dx,-dz); g.input.pitch=Math.atan2(dy,Math.hypot(dx,dz)); };
      const prompt = () => {
        const t=g.interact.target, el=document.querySelector('#target');
        return { name:t?.name ?? null, hint:t?.hint ?? null, kind:g.interact.hit?.kind ?? null,
          id:g.interact.hit?.obj?.id ?? null, hud:el.style.display==='block' ? el.textContent : '' };
      };
      const bag = () => { const out={}; for(const id of new Set(g.inventory.slots.filter(Boolean))) if(id!=='rock') out[id]=g.inventory.count(id); return out; };
      g.input.locked = true; g.creatures.setEnabled(false); tick(120);
      const result = { grass: [], starter: {} };

      // Real meadow props are Decor entries, not interactable objects.
      const m4 = new T.Matrix4(), at = new T.Vector3();
      for (const c of w.entries()) for (const im of c.detail ?? []) {
        const name = im.userData.model ?? '';
        if (!/^grass/.test(name) || !im.count) continue;
        im.getMatrixAt(0, m4); at.setFromMatrixPosition(m4);
        result.grass.push({ name, x: at.x, z: at.z });
      }
      const cover = result.grass[0];
      if (cover) {
        stand(cover.x+2, cover.z); aim(cover.x, w.heightAt(cover.x,cover.z)+.2, cover.z); tick(2);
        result.coverPrompt = prompt();
      }

      const harvest = (o, n) => {
        const before = bag(), hp0 = o.hp, r = Math.random, hr = g.interact.harvestRandom;
        // Interact caches its own harvest RNG; pin both for a reproducible count.
        Math.random = () => .5; g.interact.harvestRandom = () => .5;
        document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown',{button:0}));
        try { for (let i=0;i<500 && o.hp>hp0-n;i++) { aim(o.x,o.y+o.radius*.8*o.scale,o.z); g.update(1/60); } }
        finally { window.dispatchEvent(new MouseEvent('mouseup',{button:0})); Math.random = r; g.interact.harvestRandom = hr; }
        const after = bag(), got = {};
        for (const k of new Set([...Object.keys(before),...Object.keys(after)])) got[k]=(after[k]||0)-(before[k]||0);
        return { hp: hp0-o.hp, got };
      };
      for (const type of ['tree_oak','stone','bush']) {
        const o = w.objectsNear(g.player.pos.x,g.player.pos.z,180).filter(o=>o.type===type&&o.hp>0)
          .sort((a,b)=>Math.hypot(a.x-g.player.pos.x,a.z-g.player.pos.z)-Math.hypot(b.x-g.player.pos.x,b.z-g.player.pos.z))[0];
        result.starter[type] = null;
        if (!o) continue;
        for (let i=0;i<12 && !result.starter[type];i++) {
          const a=i*Math.PI/6;
          stand(o.x+2.4*Math.cos(a), o.z+2.4*Math.sin(a)); tick(2);
          aim(o.x, o.y+o.radius*.8*o.scale, o.z); tick(2);
          if (g.interact.hit?.obj?.id===o.id)
            result.starter[type] = { ...prompt(), harvest: harvest(o, type==='tree_oak' ? 2 : 1) };
        }
      }

      // Same archive crate with a full bag, then one freed slot.
      const x=-3346.957676598947, z=3479.248428361575;
      stand(x,z+2); tick(30);
      const crate = w.objectsNear(x,z,.2).find(o=>o.type==='milcrate'&&o.hp>0);
      let aimed=false;
      for (let i=0;i<16 && !aimed;i++) {
        const a=i*Math.PI/8; stand(x+2*Math.cos(a), z+2*Math.sin(a));
        aim(crate.x, crate.y+crate.radius*.8*crate.scale, crate.z); tick(2);
        aimed = g.interact.hit?.obj?.id === crate.id;
      }
      const open = () => { const r=Math.random; Math.random=()=>.5;
        try { window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyE'})); } finally { Math.random=r; } tick(2); };
      const delta = before => {
        const after = bag(), d = {};
        for (const k of new Set([...Object.keys(before),...Object.keys(after)])) {
          const n = (after[k]||0) - (before[k]||0);
          if (n) d[k] = n;
        }
        return d;
      };
      g.inventory.add('rock', g.inventory.size - 1); // every slot occupied
      const fullAim = prompt(), preFull = bag();
      open();
      result.archiveFull = { aim: fullAim, id: crate.id, paid: delta(preFull), live: (w.objectById(crate.id)?.hp??0)>0 };
      g.inventory.remove('rock',1);
      const freedAim = prompt(), preFreed = bag();
      open();
      result.archiveFreed = { aim: freedAim, id: crate.id, paid: delta(preFreed), live: (w.objectById(crate.id)?.hp??0)>0 };
      return result;
    });
    console.log(JSON.stringify(evidence));
    assert.ok(evidence.grass.length > 0, 'no meadow blades streamed');
    if (evidence.coverPrompt) assert.notEqual(evidence.coverPrompt.kind, 'object', 'grass is an interaction target');
    for (const k of ['tree_oak','stone','bush']) assert.ok(evidence.starter[k]?.name && evidence.starter[k].kind === 'object', `starter ${k} not targetable through cover`);
    assert.match(evidence.archiveFull.aim.name || '', /Military Crate|Archive/i, 'archive not under the crosshair');
    assert.ok(evidence.archiveFull.live && Object.keys(evidence.archiveFull.paid).length === 0, 'full-bag archive did not stay for retry');
    assert.equal(evidence.archiveFreed.aim.name, evidence.archiveFull.aim.name, 'retry lost the archive target');
    assert.ok(Object.keys(evidence.archiveFreed.paid).length > 0, 'archive never paid after freeing a slot');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
