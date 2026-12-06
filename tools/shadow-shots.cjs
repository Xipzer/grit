// GRIT shadow comparison shots — headless puppeteer.
//
// Forces clear weather and freezes fauna so two builds render the identical
// frame, then captures two views at noon: facing the start heading and the
// opposite way (so shadows cast by trees behind the camera are on screen).
// Run against two ports and diff the PNGs to prove a rendering change kept
// shadows intact.
//
// Usage: GRIT_URL=http://localhost:4174 node tools/shadow-shots.cjs [outPrefix]

const puppeteer = require('/home/xipz/WebstormProjects/DogeX_Migration/node_modules/puppeteer');

const OUT = process.argv[2] || '/tmp/opencode/grit-shadow';
const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123&time=11');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.HOME + '/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome',
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
    protocolTimeout: 900000,
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => {
    window.__rafCbs = [];
    window.requestAnimationFrame = (cb) => { window.__rafCbs.push(cb); return window.__rafCbs.length; };
    window.cancelAnimationFrame = () => {};
  });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('!!window.__game', { timeout: 120000, polling: 100 });

  const shot = async (yaw, name) => {
    await page.evaluate((yaw) => {
      const g = window.__game;
      g.input.yaw = yaw; g.input.pitch = -0.25;
      for (let i = 0; i < 4; i++) g.update(1 / 60);
      g.render();
    }, yaw);
    await page.screenshot({ path: `${OUT}-${name}.png` });
  };

  await page.evaluate(() => {
    const g = window.__game;
    g.input.lock = () => { g.input.locked = true; g.input.onLockChange?.(true); return Promise.resolve(true); };
    g.input.lock();
    g.creatures.update = () => {};
    g.weather.stateAt = () => 'clear';
    g.input.yaw = 0.6;
    for (let i = 0; i < 600; i++) g.update(1 / 60);
  });
  await shot(0.6, 'fwd');
  await shot(0.6 + Math.PI, 'back');
  // Isolate a real streamed chunk and a white receiver. The camera sees
  // ONLY the receiver; a low sun projects the off-camera tree onto it.
  // Taking the same picture with shadows disabled is a positive control:
  // two identical frames alone would also pass if neither showed a shadow.
  const fixture = await page.evaluate(() => {
    const g = window.__game, w = g.world, T = window.__THREE;
    const c = w.getChunk(Math.floor(g.player.pos.x/64), Math.floor(g.player.pos.z/64));
    const tree = [...c.objects.values()].find(o => o.type.startsWith('tree'));
    if (!tree) throw Error('fixture needs a tree');
    for (const other of [...w.entries()]) if (other !== c) w.removeChunk(other.cx, other.cz, g.scene);
    const s = new T.Scene();
    s.background = new T.Color(0x888888);
    s.add(c.group);
    if (w.batchRoot) s.add(w.batchRoot);
    const receiver = new T.Mesh(new T.PlaneGeometry(80, 80), new T.MeshStandardMaterial({ color: 0xffffff }));
    receiver.rotation.x = -Math.PI/2;
    receiver.position.set(tree.x + 168, tree.y - 10, tree.z);
    receiver.receiveShadow = true;
    s.add(receiver);
    const cam = new T.OrthographicCamera(-16, 16, 9, -9, 1, 120);
    cam.up.set(0, 0, -1);
    cam.position.copy(receiver.position); cam.position.y += 55;
    cam.lookAt(receiver.position); cam.updateMatrixWorld();
    const f = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    if (c.casters.some(m => f.intersectsObject(m))) throw Error('caster in camera frustum');
    if (w.updateBatches) {
      w.updateBatches(c.cx, c.cz, 2, 2, f);
      if (!w.shadowOnlyBatch.group.children.some(m => m.count && m.castShadow)) throw Error('shadow-only route empty');
    } else {
      w.updateDetailLOD(c.cx, c.cz, 2); w.updateShadowLOD(c.cx, c.cz, 2);
    }
    // Centre the light ray through the trunk/canopy and then the receiver.
    const sun = g.sun;
    const trunkY = tree.y + 0.45 * g.assets.glb(tree.variant).size.y * tree.scale;
    sun.position.set(tree.x - 84, trunkY + 0.5*(trunkY-receiver.position.y), tree.z);
    sun.target.position.copy(receiver.position);
    sun.color.set(0xffffff); sun.intensity = 3;
    s.add(sun, sun.target, new T.AmbientLight(0xffffff, 0.35));
    Object.assign(sun.shadow.camera, { left:-42, right:42, top:42, bottom:-42, near:1, far:400 });
    sun.shadow.camera.updateProjectionMatrix();
    document.getElementById('hud').style.display = 'none';
    window.renderReceiver = on => { sun.castShadow = on; g.renderer.render(s, cam); };
    window.renderReceiver(true);
    return { chunk: [c.cx, c.cz], tree: tree.id, height: (trunkY-tree.y)/0.45, calls: g.renderer.info.render.calls };
  });
  await page.screenshot({ path: `${OUT}-receiver.png` });
  await page.evaluate(() => window.renderReceiver(false));
  await page.screenshot({ path: `${OUT}-control.png` });
  console.log('Saved forward, back, off-camera receiver and shadows-off control:', OUT, fixture);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
