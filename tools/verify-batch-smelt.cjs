// GRIT_URL=http://127.0.0.1:<private preview port> node tools/verify-batch-smelt.cjs
const pp = require(process.env.PUPPETEER_PATH || './puppeteer.cjs');
const base = new URL(require('./preview-url.cjs')(''));
if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw Error('Use a local build');
(async () => {
  const executablePath = process.env.CHROME_PATH || process.env.CHROME_BIN || process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome';
  const b = await pp.launch({ headless: true, executablePath, args: ['--no-sandbox','--enable-unsafe-swiftshader'] });
  try {
    const p = await b.newPage();
    await p.evaluateOnNewDocument(() => { window.requestAnimationFrame = () => 0; });
    await p.goto(`${base.origin}/?fresh=1&menu=0&seed=123&time=12`);
    await p.waitForFunction('window.__game', { polling:100, timeout:90000 });
    console.log(await p.evaluate(() => {
      const g=window.__game, i=g.inventory, results=[];
      const check=(ok,label)=>{ if (!ok) throw Error(label); results.push(label); };
      const station=(type,dx,extra)=>{
        const x=Math.floor(g.player.pos.x)+dx, z=Math.floor(g.player.pos.z)+2, id=`${x}:${z}`;
        g.world.setPlaced({id,type,x,z,y:g.world.heightAt(x,z),extra}); return id;
      };
      const reset=(entries)=>{ i.slots.fill(null); i.counts.fill(0); for(const [id,n] of entries) if(i.add(id,n)) throw Error(`fixture overflow: ${id}`); };
      g.menus.toggle('craft');
      const btn=(id,batch)=>document.querySelector(`button[data-${batch?'smelt-batch':'recipe'}="${id}"]`);
      reset([['metal_ore',140]]);
      check(btn('metal_fragment',true).disabled && !btn('metal_hatchet',true),'furnace-only action');
      btn('metal_fragment',true).disabled=false; btn('metal_fragment',true).click();
      check(i.count('metal_ore')===140 && !i.count('metal_fragment'),'handler refuses missing furnace');
      const furnace=station('furnace',2); g.menus.refresh();
      // The per-press cap is read from the button, never hard-coded.
      const limit=Number(/Smelt up to (\d+)/.exec(btn('metal_fragment',true).textContent)[1]);
      check(Number.isSafeInteger(limit) && limit>=1,'batch label names its limit');
      let left=140, presses=0;
      while(left>0) { btn('metal_fragment',true).click(); left-=Math.min(limit,left); presses++; if(i.count('metal_ore')!==left) throw Error('batch cap'); }
      check(i.count('metal_fragment')===140 && presses===Math.ceil(140/limit),`140 ore -> 140 fragments in ${presses} presses`);
      const gen=station('generator',3,{fuel:600}); g.power.link(gen,furnace); g.power.update(1,g.world.placedList());
      // Compare the complete slot ledger to ten single-button presses, including failures.
      const compare=(id, entries, input, left, output, label)=>{
        reset(entries); const start=i.serialize(); btn(id,true).click(); const batch=JSON.stringify(i.serialize());
        check(i.count(input)===left && i.count(id)===output,label);
        i.load(start); for(let k=0;k<10;k++) btn(id,false).click();
        if(JSON.stringify(i.serialize())!==batch) throw Error('single/batch ledger mismatch: '+label);
      };
      compare('sulfur',[['sulfur_ore',3]],'sulfur_ore',0,6,'3 sulfur ore -> 6 powered');
      compare('metal_fragment',[['metal_ore',10],['metal_fragment',499],['rock',22]],'metal_ore',10,499,'stop before partial powered yield');
      compare('metal_fragment',[['metal_ore',3],['metal_fragment',500],['rock',22]],'metal_ore',3,500,'no room: no charge');
      compare('metal_fragment',[['metal_ore',1],['rock',23]],'metal_ore',0,2,'last ore frees its own output slot');
      station('workbench1',4); reset([['wood',100],['metal_fragment',40]]);
      btn('metal_hatchet',false).disabled=false; btn('metal_hatchet',false).click();
      check(!i.count('metal_hatchet') && i.count('metal_fragment')===40 && !g.research.bookList().length,'tier gate intact');
      return results;
    }));
  } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
