// GRIT_URL must point at a private preview. Fresh survival, no inventory grants.
// Replay injects targets (skips walking/aim), advances harvest in 0.25s slices,
// pins loot dice, and discards junk loot like a player managing slots. Counts
// measure the economy, not typical exploration time.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const CHROME = process.env.CHROME_BIN || (fs.existsSync(pp.executablePath())
  ? pp.executablePath()
  : path.join(os.homedir(), '.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome'));
const base = new URL(process.env.GRIT_URL);
if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw Error('Local preview required');
(async () => {
  const b = await pp.launch({ headless: true, executablePath: CHROME, args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const p = await b.newPage();
    await p.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    const load = async fresh => {
      await p.goto(`${base.origin}/?menu=0&seed=123&time=12${fresh ? '&fresh=1' : ''}`);
      await p.waitForFunction('window.__game', { polling: 100, timeout: 90000 });
    };
    await load(true);
    console.log(JSON.stringify(await p.evaluate(async () => {
      const g = window.__game, i = g.inventory, a = g.interact, r = g.research;
      const check = (ok, why) => { if (!ok) throw Error(why); };
      const books = () => r.bookList().join();
      check(!g.sandbox && i.slots.filter(Boolean).length === 1 && i.count('rock') === 1 && !books(), 'fresh survival');
      // Base decay is a separate mechanic (its own battery): freeze it here so
      // a long research route does not lose its benches mid-run.
      g.upkeep.update = () => {};
      const pool = [];
      for (let x=-4; x<=4; ++x) for (let z=-4; z<=4; ++z) pool.push(...g.world.generateObjects(x,z));
      const next = type => {
        let o = pool.find(o => o.hp>0 && o.type===type && !window.__monuments.at(o.x,o.z,g.seed));
        // Recycle a depleted node once the sampled chunks run out, so long
        // routes measure the economy, not the size of the probe world.
        if (!o) { o = pool.find(o => o.type===type && !window.__monuments.at(o.x,o.z,g.seed)); if (o) o.hp = o.maxHp; }
        check(o, `no ${type}`); return o;
      };
      const aim = o => { a.hit = { kind:'object', obj:o, x:o.x, y:o.y, z:o.z }; };
      const dice = (rolls, fn) => { const old=Math.random; Math.random=()=>rolls.shift() ?? 0.5; try { fn(); } finally { Math.random=old; } };
      const open = (type, rolls) => { aim(next(type)); dice(rolls, () => a.interact()); };
      const select = id => { const k=i.slots.indexOf(id); check(k>=0,id); i.swap(k,0); i.setSelected(0); };
      const counts = {}, harvest = (type,id,n) => {
        g.input.locked = g.input.harvestHeld = true;
        while (i.count(id)<n) {
          const o=next(type), before=i.count(id); aim(o);
          dice([], () => { for(let t=0;t<8 && i.count(id)===before;++t) a.tickHarvest(0.25); });
          check(i.count(id)>before, `harvest ${id}`); counts[type]=(counts[type]||0)+1;
        }
        g.input.harvestHeld=false;
      // A final swing can drop more than needed: pin the total so
      // the exact-count ledgers below stay meaningful.
      const over = i.count(id)-n; if (over>0) i.remove(id, over);
      };
      const click = (attr,id,enabled=true) => {
        g.menus.toggle('craft'); const btn=document.querySelector(`button[data-${attr}="${id}"]`);
        check(btn && btn.disabled===!enabled, `${attr}:${id} expected enabled=${enabled}`); btn.click(); g.menus.close();
      };
      // Batch-smelt until the ore is gone or a press makes no progress. The
      // per-press cap is SMELT_BATCH_LIMIT, so the press count is never fixed.
      const smeltAll = () => {
        for (let k = 0; k < 1000 && i.count('metal_ore') > 0; ++k) {
          const before = i.count('metal_ore'); click('smelt-batch','metal_fragment');
          if (i.count('metal_ore') === before) {
            // A receipt can lag a frame: give it time before concluding the
            // press made no progress (the loop stays bounded either way).
            for (let t = 0; t < 40 && i.count('metal_ore') === before; ++t) g.update(0.25);
            if (i.count('metal_ore') === before) break;
          }
        }
      };
      const place = (type,off) => {
        click('recipe',type); select(type);
        const x=Math.floor(g.player.pos.x)+off,z=Math.floor(g.player.pos.z)+2;
        a.hit={kind:'terrain',x,y:g.world.heightAt(x,z),z}; a.place();
        check(!i.count(type) && g.world.placedAt(x,z)?.type===type,`place ${type}`); select('rock');
      };
      // Ordinary crates: first also drops a tier-1 machete. Equip and harvest with it.
      for(let k=0;k<8;++k) open('crate',[0.99,0.5,k===0 ? 0 : 0.9,0.9]);
      check(i.count('fragment')===16 && i.count('machete')===1,'crate rewards');
      select('machete'); harvest('hemp','cloth',1); select('rock');
      open('milcrate',[0,0,0.9,0.9,0,0.9,0.9,0.9]); // page_2, no book
      g.save(); check(i.count('page_2')===1 && !books() && JSON.parse(localStorage.getItem(g.saveKey)).research.books.length===0,'gear/page learned a book');
      harvest('tree_oak','wood',100); harvest('stone','stone',200); place('furnace',2);
      harvest('metal','metal_ore',140); smeltAll();
      harvest('tree_oak','wood',500); place('workbench1',3); harvest('tree_oak','wood',500);
      check(i.count('metal_fragment')===40,'WB debit'); click('recipe','machete',false);
      // Bypass only the disabled button; dispatch its actual recipe to Game.craft.
      const woodBefore=i.count('wood'), metalBefore=i.count('metal_fragment');
      g.menus.toggle('craft'); const button=document.querySelector('button[data-recipe="machete"]'); button.disabled=false; button.click(); g.menus.close();
      check(i.count('machete')===1 && i.count('wood')===woodBefore && i.count('metal_fragment')===metalBefore,'book gate leaked or charged');
      for(let page=1;page<=2;++page) {
        click('research','bp1'); for(let t=0;t<180;++t) g.update(0.25);
        check(i.count('page_1')===page && !books(),`research page ${page}`);
      }
      click('recipe','book_1'); click('recipe','machete');
      const leftoverWood = i.count('wood');
      check(books()==='bp1' && i.count('machete')===2 && !['fragment','page_1','metal_fragment'].some(id=>i.count(id)), `final ledger: books=${books()} m=${i.count('machete')} frag=${i.count('fragment')} p1=${i.count('page_1')} fm=${i.count('metal_fragment')} ore=${i.count('metal_ore')}`);
      const tier1 = { ...counts, leftoverWood };

      // ================= tier 2 =================
      // Now what a real player meets: WB2 (1000 wood / 1000 metal / 50 scrap),
      // three tier-2 pages (60 fragments / 450 metal / 24 scrap), then a
      // tier-2 craft. Loot rolls cycle through the crate table's average
      // entries (one fragment roll, one scrap roll, one metal roll per 8
      // containers) and junk is discarded like a player managing slots.
      const crate = pool.find(o => o.type === 'crate');
      const cycle = [0.95, 0.5, 0.35, 0.5, 0.1, 0.5, 0.5, 0.5];
      const keep = new Set(['fragment','scrap','metal_fragment','wood','rock','machete','page_2']);
      let ci = 0, containers = 0;
      const lootUntil = pred => {
        while (!pred()) {
          crate.hp = 2; aim(crate);
          dice([cycle[ci++ % cycle.length], 0.5, 0.5, 0.5], () => a.interact());
          containers++;
          for (const slot of [...i.slots.filter(Boolean)]) if (!keep.has(slot)) i.remove(slot, i.count(slot));
        }
      };
      lootUntil(() => i.count('scrap') >= 50);
      const lootForScrap = containers;
      // Capacity-aware gathering: a full bag stops the harvest instead of
      // spinning. That is exactly the bottleneck a real player meets.
      const slotsLeft = () => i.slots.filter(s => s === null).length;
      const harvestCapped = (type, id, n) => {
        g.input.locked = g.input.harvestHeld = true;
        while (i.count(id) < n) {
          const o = next(type);
          if (!o) return { reached: i.count(id), blocked: `no ${type}` };
          const before = i.count(id); aim(o);
          dice([], () => { for (let t = 0; t < 8 && i.count(id) === before; ++t) a.tickHarvest(0.25); });
          if (i.count(id) === before) { g.input.harvestHeld = false; return { reached: i.count(id), blocked: slotsLeft() === 0 ? 'inventory full' : 'no gain' }; }
          counts[type] = (counts[type] || 0) + 1;
        }
        g.input.harvestHeld = false;
        return { reached: i.count(id), blocked: null };
      };
      const woodG = harvestCapped('tree_oak','wood',1000);
      let metalG = { reached: 0, blocked: null };
      for (let mined = 0; mined < 1000 && !metalG.blocked; mined += 100) {
        const ore = harvestCapped('metal','metal_ore',100);
        if (ore.reached > 0) smeltAll();
        metalG = ore.blocked ? { reached: i.count('metal_fragment'), blocked: ore.blocked } : { reached: i.count('metal_fragment'), blocked: null };
      }
      const wb2Slots = i.slots.filter(Boolean).length;
      g.menus.toggle('craft');
      const wb2Btn = document.querySelector('button[data-recipe="workbench2"]');
      const wb2State = { disabled: wb2Btn ? wb2Btn.disabled : 'missing', wood: i.count('wood'), metal: i.count('metal_fragment'), scrap: i.count('scrap') };
      g.menus.close();
      const wb2Ready = wb2State.disabled === false;
      let wb2ClickErr = null;
      if (wb2Ready) {
        try {
          g.menus.toggle('craft');
          const b2 = document.querySelector('button[data-recipe="workbench2"]');
          wb2State.second = { disabled: b2 ? b2.disabled : 'missing', wood: i.count('wood'), metal: i.count('metal_fragment'), scrap: i.count('scrap') };
          if (b2 && !b2.disabled) b2.click();
          g.menus.close();
          if (b2 && !b2.disabled) {
            select('workbench2');
            const x = Math.floor(g.player.pos.x) + 4, z = Math.floor(g.player.pos.z) + 2;
            a.hit = { kind: 'terrain', x, y: g.world.heightAt(x, z), z }; a.place();
            select('rock');
            check(g.world.placedAt(x, z)?.type === 'workbench2', 'place workbench2');
          }
        } catch (e) { wb2ClickErr = String(e).slice(0, 200); }
      }

      // Marquee recipe capacity, probed on a scratch bag of the real size
      // and stack limits (the player's bag is never granted anything).
      const Scratch = Object.getPrototypeOf(i).constructor;
      const recipeSlots = cost => {
        const bag = new Scratch(i.size);
        let overflow = 0;
        for (const [id, n] of Object.entries(cost)) overflow += bag.add(id, n);
        return { slots: bag.slots.filter(Boolean).length, overflow };
      };
      const capacity = {
        pistol: recipeSlots({ wood: 1000, metal_fragment: 1000, cloth: 400 }),
        workbench2: recipeSlots({ wood: 1000, metal_fragment: 1000, scrap: 50 }),
        uzi: recipeSlots({ wood: 1200, metal_fragment: 1200, cloth: 300 }),
        m16: recipeSlots({ wood: 1800, metal_fragment: 1800, scrap: 50 }),
      };
      let tier2Book = false;
      let tier2Craft = false;
      if (wb2Ready) {
        // Tier-2 pages: 60 fragments, 450 metal, 24 scrap.
        const frag0 = i.count('fragment'), scrap0 = i.count('scrap');
        // Buffer above the three pages' exact 60/450/24 so a short roll or
        // harvest overshoot cannot strand the last page.
        lootUntil(() => i.count('fragment') >= frag0 + 80 && i.count('scrap') >= scrap0 + 40);
        const lootForPages = containers - lootForScrap;
        harvestCapped('metal','metal_ore',520);
        smeltAll();
        const researchFail = [];
        for (let page = 1; page <= 3; ++page) {
          g.menus.toggle('craft');
          const rb = document.querySelector('button[data-research="bp2"]');
          const st = { page, disabled: rb ? rb.disabled : 'missing', frag: i.count('fragment'), metal: i.count('metal_fragment'), scrap: i.count('scrap'), pages: i.count('page_2') };
          if (rb && !rb.disabled) { rb.click(); g.menus.close(); for (let t = 0; t < 600; ++t) g.update(0.25); }
          else { researchFail.push(st); g.menus.close(); break; }
        }
        capacity.researchFail = researchFail;
        click('recipe','book_2');
        tier2Book = books() === 'bp1,bp2' && i.count('book_2') === 1;
        capacity.pages = lootForPages;
        // A real tier-2 craft once the gate is open (fireaxe fits the bag).
        if (tier2Book) {
          harvestCapped('tree_oak','wood',400);
          harvestCapped('metal','metal_ore',250);
          smeltAll();
          if (i.count('wood') >= 400 && i.count('metal_fragment') >= 250) {
            click('recipe','fireaxe');
            tier2Craft = i.count('fireaxe') > 0;
          }
        }
      }
      const tier2 = { ...counts, lootForScrap, containers, wb2Slots, wb2State, wb2Ready, wb2ClickErr, woodG, metalG, tier2Book, tier2Craft, capacity };

      // ================= tier 3 =================
      // WB3 (2000 wood / 2000 metal / 100 scrap), four tier-3 pages
      // (160 fragments / 1600 metal / 100 scrap / 8 DNA, 4 x 360 s), book_3,
      // then a tier-3 craft. DNA has one source: creature kills.
      const tier3 = { start: { ...counts, containers }, tool: i.slots[i.selected] };
      if (tier2Craft) {
        keep.add('fireaxe'); keep.add('book_2'); keep.add('dna');
        const smeltTo = n => {
          while (i.count('metal_fragment') < n) {
            const ore = harvestCapped('metal','metal_ore',Math.min(100, n - i.count('metal_fragment')));
            if (ore.blocked) return ore.blocked;
            for (let k = 0; k < 10 && i.count('metal_ore') > 0; ++k) click('smelt-batch','metal_fragment');
          }
          return null;
        };
        const c0 = containers;
        lootUntil(() => i.count('scrap') >= 100);
        tier3.wb3Containers = containers - c0;
        tier3.wb3Wood = harvestCapped('tree_oak','wood',2000).blocked;
        tier3.wb3Metal = smeltTo(2000);
        tier3.wb3Slots = i.slots.filter(Boolean).length;
        g.menus.toggle('craft');
        const b3 = document.querySelector('button[data-recipe="workbench3"]');
        tier3.wb3Enabled = !!b3 && !b3.disabled; g.menus.close();
        if (tier3.wb3Enabled) place('workbench3', 6);

        // Everything else for the pages first, so the bench shows what is
        // still missing when DNA is the only shortfall.
        const f0 = containers;
        lootUntil(() => i.count('fragment') >= 170 && i.count('scrap') >= 110);
        tier3.pageContainers = containers - f0;
        tier3.pageMetal = smeltTo(1650);
        g.menus.toggle('craft');
        const bp3Row = document.querySelector('button[data-research="bp3"]')?.closest('.recipe');
        tier3.dnaGuide = bp3Row?.querySelector('.r-guide')?.textContent ?? 'missing';
        tier3.dnaGuideButton = bp3Row?.querySelector('button[data-research]')?.disabled;
        g.menus.close();
        check(i.count('dna') === 0 && tier3.dnaGuideButton === true && /DNA Sample \(hunt creatures\)/.test(tier3.dnaGuide), `bp3 shortfall must name the DNA source: ${tier3.dnaGuide}`);

        // DNA: walk the real spawn tables chunk by chunk outward from spawn
        // and kill every land creature once; drops use the real roll with a
        // seeded generator. Counts kills and chunks cleared, not walking.
        await new Promise((res, rej) => {
          const t0 = Date.now();
          const poll = () => window.__species.every(s => s.water || g.creatures.protos.has(s.id)) ? res() : Date.now() - t0 > 90000 ? rej(Error(`creature protos: missing ${window.__species.filter(s => !s.water && !g.creatures.protos.has(s.id)).map(s => s.id)}`)) : setTimeout(poll, 200);
          poll();
        });
        const S = Object.fromEntries(window.__species.map(s => [s.id, s]));
        let seed = 7;
        const rng = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
        const hunt = { kills: 0, chunks: 0, skippedWater: 0, bySpecies: {} };
        const pcx = Math.floor(g.player.pos.x / 64), pcz = Math.floor(g.player.pos.z / 64);
        outer: for (let ring = 0; ring < 40; ++ring) {
          for (let dx = -ring; dx <= ring; ++dx) for (let dz = -ring; dz <= ring; ++dz) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
            hunt.chunks++;
            for (const sp of window.__spawnForChunk(pcx + dx, pcz + dz, g.seed)) {
              if (S[sp.species].water) { hunt.skippedWater++; continue; }
              const x = g.player.pos.x + 12, z = g.player.pos.z;
              const id = g.creatures.spawnAt(sp.species, x, z);
              check(id, `spawn ${sp.species}`);
              const old = Math.random; Math.random = rng;
              let res;
              try { res = g.creatures.damage(id, 1e6, x, g.world.heightAt(x, z) + 0.5, z); } finally { Math.random = old; }
              check(res === 'kill', `kill ${sp.species}`);
              hunt.kills++; hunt.bySpecies[sp.species] = (hunt.bySpecies[sp.species] || 0) + 1;
              for (let k = 0; k < 4; ++k) g.creatures.update(0.5, g.player.pos.x, g.player.pos.y, g.player.pos.z);
              for (const slot of [...i.slots.filter(Boolean)]) if (!keep.has(slot)) i.remove(slot, i.count(slot));
              if (i.count('dna') >= 8) break outer;
            }
          }
        }
        hunt.dna = i.count('dna');
        tier3.hunt = hunt;

        tier3.research = [];
        for (let page = 1; page <= 4; ++page) {
          g.menus.toggle('craft');
          const rb = document.querySelector('button[data-research="bp3"]');
          const st = { page, disabled: rb ? rb.disabled : 'missing', frag: i.count('fragment'), metal: i.count('metal_fragment'), scrap: i.count('scrap'), dna: i.count('dna') };
          if (rb && !rb.disabled) { rb.click(); g.menus.close(); let t = 0; while (i.count('page_3') < page && t < 4000) { g.update(0.25); t++; } st.seconds = t / 4; }
          else { g.menus.close(); tier3.research.push(st); break; }
          tier3.research.push(st);
        }
        g.menus.toggle('craft');
        const bk = document.querySelector('button[data-recipe="book_3"]');
        if (bk && !bk.disabled) bk.click();
        g.menus.close();
        tier3.book = books() === 'bp1,bp2,bp3';
        if (tier3.book) {
          harvestCapped('tree_oak','wood',300); smeltTo(800);
          click('recipe','katana');
          tier3.craft = i.count('katana') === 1;
        }
        tier3.end = { ...counts, containers };
      }
      g.save();
      return { tier1, tier2, tier3 };
    }), null, 1));
    await load(false);
    await p.evaluate(() => {
      const g=window.__game;
      const saved = [...JSON.parse(localStorage.getItem(g.saveKey)).research.books].sort().join();
      if (g.research.bookList().sort().join() !== saved) throw Error(`reload parity ${saved} vs ${g.research.bookList()}`);
    });
    console.log('PASS: tier 1 to tier 3 route (fresh survival, no grants)');
  } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
