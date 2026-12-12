// Vite DEV server required for the raw GLTFLoader import. Re-read the exact
// deployed GLB independently of loadAssets: the source pass explicitly bypasses
// processGlb, meshopt, batching, wind and distance culling. Same eye, scale,
// orientation and lights as the runtime instance. Capture both in isolation
// and the actual stand in the gameplay scene at two fixed distances.
// GRIT_URL=http://localhost:4189 node tools/tree-shots.cjs OUT_PREFIX
const p = require('./puppeteer.cjs');
const fs = require('fs');
const out = process.argv[2];
(async () => {
  const b = await p.launch({headless:true, executablePath:process.env.HOME+'/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',args:['--no-sandbox','--use-angle=gl','--ozone-platform=x11','--ignore-gpu-blocklist','--disable-software-rasterizer','--window-position=-3200,-200','--window-size=1280,800','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding']});
  try {
    const page=await b.newPage(); await page.setViewport({width:960,height:720});
    await page.evaluateOnNewDocument(()=>{window.requestAnimationFrame=()=>0});
    await page.goto(require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=12'));
    await page.waitForFunction('window.__game',{timeout:120000,polling:100});
    const meta=await page.evaluate(async()=>{
      const g=window.__game,T=window.__THREE;
      const {GLTFLoader}=await import('/tools/tree-source.mjs');
      g.creatures.update=()=>{}; g.weather.stateAt=()=> 'clear';
      for(let i=0;i<100;i++) g.update(1/60);
      for(const el of document.querySelectorAll('#hud,#overlay')) el.style.display='none';
      const trees=g.world.objectsNear(g.player.pos.x,g.player.pos.z,110).sort((a,b)=>
        g.player.pos.distanceToSquared(a)-g.player.pos.distanceToSquared(b));
      const fixtures={}, report={};
      for(const [species,prefix] of [['oak','commontree_'],['pine','pinetree_']]) {
        const t=trees.find(o=>o.variant?.startsWith(prefix));
        if(!t) throw Error('missing '+species);
        const src=(await new GLTFLoader().loadAsync(`assets/models/${t.variant}.glb`)).scene;
        const box=new T.Box3().setFromObject(src,true), c=box.getCenter(new T.Vector3());
        src.position.sub(new T.Vector3(c.x,box.min.y,c.z));
        const gm=g.assets.glb(t.variant), height=gm.size.y*t.scale;
        let srcTris=0;src.traverse(o=>{if(o.isMesh)srcTris+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;});
        const tris=(gm.geo.index?.count??gm.geo.attributes.position.count)/3;
        const scene=new T.Scene();scene.background=new T.Color(0xc7d5df);
        scene.add(new T.HemisphereLight(0xfff7df,0x687257,1.6));
        const sun=new T.DirectionalLight(0xffefd5,2.4);sun.position.set(-3,6,4);scene.add(sun);
        const root=new T.Group();root.rotation.y=t.rot;root.scale.setScalar(t.scale);root.add(src);scene.add(root);
        const inst=new T.InstancedMesh(gm.geo,gm.mat,1);
        const matrix=new T.Matrix4();t.hide[0].getMatrixAt(t.inst,matrix);
        matrix.setPosition(0,0,0);inst.setMatrixAt(0,matrix);
        const tint=new T.Color();t.hide[0].getColorAt(t.inst,tint);inst.setColorAt(0,tint);
        scene.add(inst);
        fixtures[species]={t,scene,root,inst,height};
        report[species]={id:t.id,model:t.variant,scale:t.scale,rot:t.rot,radius:t.radius,hp:t.hp,sourceTriangles:srcTris,runtimeTriangles:tris,size:gm.size};
        if(srcTris!==tris) throw Error('tree unexpectedly simplified');
      }
      window.drawTree=(species,range,mode)=>{
        const {t,scene,root,inst,height}=fixtures[species];
        const distance=(range==='close'?1.6:5.5)*height;
        const cam=new T.PerspectiveCamera(45,4/3,.02,900);
        cam.position.set(0,height*.5,distance);cam.lookAt(0,height*.5,0);
        if(mode==='stand'){
          cam.position.add(new T.Vector3(t.x,t.y,t.z));cam.updateMatrixWorld();
          const f=new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse));
          g.world.updateBatches(Math.floor(cam.position.x/64),Math.floor(cam.position.z/64),2,2,f);
          g.renderer.render(g.scene,cam);
        }else{root.visible=mode==='source';inst.visible=mode==='runtime';g.renderer.render(scene,cam);}
      };
      return report;
    });
    for(const species of ['oak','pine']) for(const range of ['close','mid']) for(const mode of ['source','runtime','stand']) {
      await page.evaluate((...args)=>window.drawTree(...args),species,range,mode);
      await page.screenshot({path:`${out}-${species}-${range}-${mode}.png`});
    }
    fs.writeFileSync(out+'.json',JSON.stringify(meta,null,2));console.log(meta);
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
