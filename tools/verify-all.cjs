// GRIT verify:all — build the production bundle, serve dist on a free port,
// run every verification battery against it, and fail on any red.
//
//   node tools/verify-all.cjs                 # one run of every battery
//   node tools/verify-all.cjs --repeat 5      # flake hunt: each battery 5x
//   node tools/verify-all.cjs --only world    # batteries whose name matches
//   node tools/verify-all.cjs --skip-build    # reuse the existing dist
//
// The preview server is started and stopped by this script, and GRIT_URL is
// handed to every harness, so the run always tests THIS checkout's build.
// Screenshot-only probes (verify-icon-ui, verify-weapon-poses) are not
// batteries: they have no pass/fail contract. See docs/TESTING.md.

const { spawn, spawnSync } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Ordered cheapest/most fundamental first, so an early failure is informative.
const BATTERIES = [
  'verify-gpu-render',
  'verify-build',
  'verify-world',
  'meadow-interaction-test',
  'batch-test',
  'verify-survival',
  'verify-inventory-crafting',
  'starter-journey-test',
  'verify-confluence',
  'verify-batch-smelt',
  'verify-building',
  'verify-save-load',
  'verify-save-compat',
  'verify-save-migration',
  'verify-terrain-prefetch',
  'verify-hud',
  'verify-onboarding',
  'verify-mobile-input',
  'verify-keybinds',
  'verify-graphics-settings',
  'post-effects-test',
  'verify-flyers',
  'verify-farming',
  'verify-upkeep',
  'verify-power',
  'verify-jungle',
  'building-test',
  'worldgen-test',
  'generation-save-test',
  'island-save-test',
  'verify-net',
  'verify-net-generation',
  'verify-net-smelt',
  'verify-net-container',
  'verify-net-clan',
  'verify-net-shop',
  'verify-net-door',
  'door-panel-test',
  'clan-panel-test',
  'shop-panel-test',
  'verify-net-material',
  'verify-net-creatures',
  'verify-net-inventory',
  'verify-net-raid',
  'net-smelt-menu-test',
  'net-depletion-test',
  'verify-multiplayer-browser',
  'verify-raft-multiplayer',
  'verify-net-vehicles',
  'verify-vehicle-multiplayer',
  'mechanics-test',
  'verify-weapons',
  'verify-weapon-feel',
  'verify-tiers',
  'damage-test',
  'melee-contact-test',
  'tool-sway-test',
  'shore-tool-test',
  'verify-fishing',
  'verify-trapping',
  'verify-cooking',
  'verify-mounts',
  'verify-byproducts',
  'creature-test',
  'verify-creature-ai',
  'verify-armour',
  'verify-vertical-world',
  'verify-monuments',
  'archive-salvage-test',
  'archive-capacity-test',
  'verify-research',
  'replay-progression',
  'research-resume-test',
  'verify-menu-sandbox',
  'verify-audio',
  'verify-atmosphere',
  'verify-polish',
  'vehicle-test',
  'verify-land-vehicle',
  'paddle-pose-test',
  'raft-dismount-test',
  'raft-hud-test',
  'raft-save-journey-test',
  'raft-save-test',
  'skiff-sim-test',
  'skiff-journey-test',
  'deep-salvage-test',
  'skiff-coast-test',
  'motorboat-test',
  'minicopter-test',
  'vehicle-damage-test',
  'skiff-cargo-test',
  'handcart-test',
  'cart-pose-test',
  'cart-tool-test',
  'skiff-beach-test',
  'verify-soak',
];

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const repeat = Math.max(1, parseInt(argValue('--repeat') || '1', 10) || 1);
const only = (argValue('--only') || '').split(',').map((s) => s.trim()).filter(Boolean);
const skipBuild = args.includes('--skip-build');
const TIMEOUT_MS = 15 * 60 * 1000;

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const httpOk = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });

const waitServer = async (port, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await httpOk(port)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

const runBattery = (name, env) => {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join('tools', name + '.cjs')], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
  });
  const ms = Date.now() - started;
  const out = (res.stdout || '') + (res.stderr || '');
  const code = res.status === null ? 124 : res.status; // timeout
  return { name, code, ms, out };
};

(async () => {
  if (!skipBuild) {
    console.log('=== build: npm run build ===');
    const build = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (build.status !== 0) {
      console.error('build failed');
      process.exit(1);
    }
  }

  const port = await freePort();
  const vite = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
  console.log(`=== preview: vite preview on :${port} ===`);
  // --bypass-lock: the durable grit-preview service holds the vite
  // command lock on :4176; without this the harness preview would
  // refuse to start while the service is running.
  const preview = spawn(vite, ['preview', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', () => {});
  preview.stderr.on('data', () => {});
  const stop = () => { try { preview.kill('SIGTERM'); } catch { /* gone */ } };

  if (!(await waitServer(port))) {
    stop();
    console.error('preview server did not start');
    process.exit(1);
  }

  const env = { ...process.env, GRIT_URL: `http://127.0.0.1:${port}` };
  const list = BATTERIES.filter((b) => only.length === 0 || only.some((o) => b.includes(o)));
  if (!list.length) {
    stop();
    console.error(`no battery matches --only ${only.join(',')}`);
    process.exit(1);
  }

  const runs = new Map(); // name -> [codes]
  let failures = 0;
  for (const name of list) {
    runs.set(name, []);
    for (let r = 1; r <= repeat; r++) {
      const tag = repeat > 1 ? `${name} (${r}/${repeat})` : name;
      process.stdout.write(`RUN  ${tag} ... `);
      const res = runBattery(name, env);
      runs.get(name).push(res.code);
      if (res.code === 0) {
        console.log(`ok  ${(res.ms / 1000).toFixed(1)}s`);
      } else {
        failures++;
        console.log(`RED  exit ${res.code}  ${(res.ms / 1000).toFixed(1)}s`);
        console.log('---------- ' + tag + ' output ----------');
        console.log(res.out.trim().split('\n').slice(-40).join('\n'));
        console.log('---------------------------------------');
      }
    }
  }

  stop();

  console.log('\n=== VERIFY SUMMARY ===');
  let flaky = 0;
  for (const [name, codes] of runs) {
    const red = codes.filter((c) => c !== 0).length;
    const state = red === 0 ? 'GREEN' : red === codes.length ? 'RED' : 'FLAKY';
    if (state === 'FLAKY') flaky++;
    console.log(state.padEnd(5) + '  ' + name + (codes.length > 1 ? '  ' + codes.join(',') : ''));
  }
  console.log(`\n${runs.size} batteries, ${repeat} run(s) each, ${failures} red run(s), ${flaky} flaky`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('VERIFY-ALL ERROR:', e);
  process.exit(2);
});
