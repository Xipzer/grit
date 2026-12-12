# GRIT — Performance

## Reflection pass gate and one matrix update per frame (Dec 2026)

Profiled master `1b45bf3` (headless, real GPU, 1440x810). The planar water
reflection was drawn every frame, inland too: about a quarter of the draw
calls (`reflectionOff` in `tools/frame-breakdown.cjs`: 413 to 304 at spawn).
GPU timer queries (`EXT_disjoint_timer_query_webgl2`) put the whole frame at
1.6-2.5 ms of GPU time, so the pass is cheap on the GPU; its cost is CPU,
about 1 ms per frame (minimum of 240 calls).

**Gate.** The water shader mixes the mirror in only within 210 m of the
camera and not at all from below the surface. `World.waterMayShow()` keeps
the lowest terrain height of every 8 m cell of each chunk (0.04 ms per chunk
build) and asks whether any cell that dips below the highest swell crest,
within that range, meets the view frustum. A chunk that is not resident
counts as open water. When nothing qualifies, or the eye is underwater,
`renderReflection` returns early. The frame water comes into view draws the
mirror again, so it is never stale on screen.

The gate is conservative: rivers and ponds are common, and water behind a
hill still counts. It skipped 9 of 24 headings at a typical inland spot, 5
of 30 random land views, and 0 of 21 points on the shore route.

**One matrix update.** The scene was drawn up to three times a frame
(mirror, world, viewmodel) and three.js walked all 1500-2300 objects to
update world matrices before each pass. `Game.render()` now updates them
once, after the cart pose and held item are set, and turns auto-update off
for the passes. The mirror now also sees this frame's cart pose instead of
last frame's.

Measured interleaved, before/after builds served side by side, 4 runs each.
Another session was running a 48-thread synthetic CPU load for most of
this, so wall-clock medians were meaningless (render() p50 swung between 4 and
80 ms). The table uses the minimum over 240 frames per pose, which is the
cost when the thread is not preempted, and GPU timer queries.

| Pose | render() CPU, min | GPU time, p50 |
|---|---:|---:|
| spawn | 2.45 -> **1.95 ms** | 2.21 -> 2.21 ms |
| forest | 2.90 -> **2.30 ms** | 2.06 -> 2.05 ms |
| coast (mirror drawn) | 2.45 -> **1.75 ms** | 1.58 -> 1.59 ms |
| inland spot, 24-heading turn | mirror skipped on 9 | 2.46 -> 2.38 ms |

A second run at load 60-80 moved the same way (forest 5.2 -> 2.6, coast
4.0 -> 2.2 ms). On headings where the gate skips, the mirror's ~1 ms CPU
(0.85-1.2 ms min) also goes.

`tools/verify-reflection-gate.cjs` fills the mirror with magenta, draws one
frame with the gate and one with the pass forced on, and requires them to
match to within one level (SwiftShader's own frame-to-frame noise near the
horizon). It covers spawn, forest, the coast facing out and in, a full turn
on the coast, and a full turn at a seeded inland spot where the gate both
skips and renders. With the gate forced to always skip it fails on
4000-76000 pixels, up to 99 levels.

Matched captures, before vs after build: 0.085 / 0.168 / 0.310% of world
pixels differ (spawn / forest / coast) against same-build controls of
0.109 / 0.158 / 0.355%.

## Streaming spikes after the terrain workers (Dec 2026)

Profiled on master `44282c8` with the worker-terrain build. The shore route
(`tools/shore-town-profile.cjs`) still had three spikes in the same place on
every run, all in the render submit, not in `update()`:

| Route frame | What streams in | Submit | Cause |
|---:|---|---:|---|
| 61 | first crates, barrels, boulder | 40-70 ms | shader compile + 9 texture uploads |
| 149 | rad-town annex panels | 29-57 ms | shader compile |
| 253 | monument camp (tent, fence, bench, fire pit) | 93-148 ms | 2 shader compiles + 4 geometry and 4 texture uploads |

Found by recording, per frame, new programs (`renderer.info.programs`), new
geometries and textures, and which batches were created during the route.

**Fix 1: warm every streamed world material at load.**
`World.warmupObjects()` builds one zero-scale instance per catalog model, in
exactly the instance-colour variants the batcher creates (trees, props,
willows and the annex are tinted; grass, decoration and monument pieces are
not). `Game.warmupGpu()` uploads their textures, draws them once with a cheap
override material into a 1x1 target (geometry buffers upload on first draw,
not on compile), issues `compileAsync` for the real target so the driver can
link in parallel, then draws them inside one real frame. That last step is
needed because ANGLE does per-program, per-vertex-layout work on a
program's first draw; without it the camp still cost ~50 ms.

Two traps found on the way. `renderer.compile()` keys programs on the
canvas colour space, but the world renders into the linear post target. And
the game asked for `PCFShadowMap`'s removed sibling `PCFSoftShadowMap`, which
three r187 silently replaces with `PCFShadowMap` on the first shadow render.
Anything compiled before that frame was keyed for the wrong shadow type and
compiled again later. The game now asks for `PCFShadowMap` directly: same
image, correct keys.

**Fix 2: grass, decoration and chunk objects on the workers too.** With the
terrain gone, a chunk build was still ~7.5 ms, ~6 ms of it the grass and
decoration scatter and object placement: pure functions of (seed, chunk).
They moved to `src/world/scatter.ts` (World keeps `generateGrass` and
`generateDecoration` as wrappers) and run in the terrain worker. The worker
generates objects with no saved damage; World applies `objHp` on arrival the
same way `generateChunkObjects` does, so ids, order and hp are identical.
`tools/verify-terrain-prefetch.cjs` checks that: it hashes every resident
chunk (terrain bytes, every source instance matrix and colour, the object
list) on the shore route with workers and with `Worker` removed, and
rebuilds a damaged chunk from a worker result. Same hashes; 43 of the
route's chunks came from the workers.

Shore route, 3 runs per build interleaved (before, after, before, ...) with
both builds served side by side, median per metric. The host was at load
22-27 with a dozen other agent sessions driving Chrome, so frame intervals
are noisy; the CPU and spike numbers are the robust ones.

| | Before | After |
|---|---:|---:|
| Max frame (per run) | 169 / 159 / 172 ms | **41 / 77 / 77 ms** |
| The three repeatable spikes above | every run | **gone** |
| `update()`, p95 | 9.1 ms | **1.8 ms** |
| Chunk build, p50 / p95 | 7.3 / 10.9 ms | **0.8 / 1.7 ms** |
| Frame interval, p95 / p99 | 27.9 / 37.7 ms | 26.4 / 35.1 ms |
| Frames over 20 ms (of 480) | 87 | 63 |
| Resident terrain hash | 1942324535 | 1942324535 |

The remaining over-budget frames land at different positions on each run and
carry no build, compile or upload, so they are host contention, not work the
game does.

**Load cost.** The warm-up moves work to load instead of play: 2.6-3.1 s at
load (47-48 programs), while the first frame drops from ~670 ms to ~40 ms
because it no longer compiles the spawn view's shaders. Net load to first
frame is about 0.5-1 s longer on this loaded host. That is the trade:
one longer load against 100-200 ms hitches the first time each model streams
in.

Matched captures, before vs after build, same poses: world pixels differ by
0.084 / 0.191 / 1.947% (spawn / forest / coast) against same-build controls
of 0.082 / 0.185 / 1.633% (coast is animated water; its controls have ranged
0.6-1.6% across sessions). The vitals panel is excluded: its idle fade runs
on wall-clock time.

`post-effects-test`, `verify-world` 10/10, `verify-jungle` 10/10,
`batch-test`, `worldgen-test` 17/17, `mechanics-test` 28/28,
`verify-menu-sandbox` 14/14 and `verify-terrain-prefetch` pass.

## Terrain on worker threads (shore route, Dec 2026)

Measured on master `076578a` with both profilers before touching anything.
The steady GPU frame (`tools/frame-breakdown.cjs`, 1440x810 DPR 1) is
7.4-8.6 ms full-frame p50 at spawn/forest/coast, with no single pass above
~2.6 ms: trees+props 1.5-2.6, grass+decor 0.9-2.1, water reflection 1.2-1.6,
shadows 0-2.4 (paired savings, host under load). None of those is close to
the frame budget. The shore route (`tools/shore-town-profile.cjs`) showed
the real cost: every streaming frame missed its vsync slot.

| Shore route, median of 3 runs | Before | After |
|---|---:|---:|
| Frame interval, p50 | 16.7 ms | 16.7 ms |
| Frame interval, p95 | 25.4 ms | **19.3 ms** |
| Frame interval, p99 | 35.1 ms | 28.9 ms |
| Frames over 20 ms (of 480) | 51 | **20** |
| Frames over 33.3 ms (of 480) | 5 | 4 |
| Streaming frame, p50 | 24.7 ms | **18.4 ms** |
| `update()`, p95 | 13.6 ms | 6.0 ms |
| Chunk build, p50 / p95 | 12.7 / 17.7 ms | **5.0 / 7.8 ms** |
| Terrain part of a build, p50 / p95 | 8.1 / 11.8 ms | 0.1 / 0.2 ms |
| Resident terrain hash (all runs) | 1942324535 | 1942324535 |

A chunk build spent ~8 ms of its ~13 ms on the heightfield, normals and splat
weights, a pure function of (chunk, seed, generation). That code now lives
in `src/world/terrainArrays.ts` (no three.js, no DOM) and runs on two module
workers (`terrainWorker.ts`, `TerrainPrefetch.ts`). Each frame the game asks
the workers for chunks one ring beyond the render distance, nearest first,
at most 4 in flight. When a chunk is built, `ensureChunk` takes the
prefetched arrays if they arrived and otherwise builds them in place with the
same function, so a miss costs what it always did and never waits. The
buffers are transferred, not copied.

The streaming budget also changed: it used to start another build whenever
less than 6 ms had passed. With 5 ms builds that let two into one frame. It
now starts another only if the smoothed cost of one build still fits.

Parity is exact. The route's resident terrain hash (every attribute and index
byte of all 52 streamed chunks) is identical before and after. Matched
captures at spawn/forest/coast, workers vs in-place builds (Worker removed
before load), have identical terrain hashes in every pose. They differ by
0.084 / 0.176 / 0.345% of pixels, while two in-place captures differ by
0.092 / 0.641 / 0.590%, which is the host's capture noise. Teleporting to a
pose mostly misses the prefetch (2-12 hits of 50-126 requests), which is
expected: prefetch serves continuous travel, and the shore route shows it
hits there (terrain p95 0.2 ms).

The render path is unchanged by this work, so the frame-breakdown numbers
above stand. `post-effects-test`, `verify-world` (10/10), `verify-jungle`
(10/10), `batch-test`, `worldgen-test` (17/17) and `mechanics-test` (28/28)
pass.

## Shore to rad-town streaming

Baseline `08acd8d`. Seed 123, generation 2, 1280×720, RTX 4070 SUPER
through D3D12/ANGLE in headed Chrome 133. `tools/shore-town-profile.cjs`
replays 480 rendered camera positions from the dry shore (-3098, 3814) to
the space-centre plaza (-3320, 3482). The shore ring is warm and the plaza
starts unloaded. Simulation advances at 1/60 per callback to hold R=4;
reported frame intervals are actual wall time between callbacks. This is a
streaming traversal, not a movement-speed or combat benchmark.

| Metric (median of three runs per build) | Baseline | Cached height samples |
|---|---:|---:|
| Frame interval, p50 | 16.7 ms | 16.7 ms |
| Frame interval, p95 | 38.7 ms | 20.2 ms |
| Frame interval, p99 | 51.9 ms | 30.2 ms |
| Frames over 33.3 ms out of 480 | 50 | 4 |
| Terrain construction per streamed chunk, p95 | 40.2 ms | 13.9 ms |

The largest repeatable CPU stall was terrain mesh construction before
object generation. A temporary double-precision height grid with a 5 m
border lets the existing normal, slope and splat calculations reuse exact
world samples. All six runs streamed 52 chunks and produced the same final
resident terrain attribute/index hash (2902741463). Collision queries
continue to read the authoritative heightfield synchronously.

## Survival entry on the asset-rich release

Median of three fresh Chrome 133 profiles per renderer. Each profile made
two visits with the HTTP cache enabled: a cold visit and a new tab on the
same origin. Both reset the save and used seed 123 at noon. `entry-probe.cjs`
opens the normal menu at 1280×720, clicks Play as soon as it is enabled,
checks for a streamed spawn mesh and finite ground height, and synchronises
the first gameplay render with a pixel readback. Times start at navigation;
they do not include a human choice delay or require the full far ring.

| Build | Cold / return asset MB | RTX 4070 SUPER cold / return | SwiftShader cold / return |
|---|---:|---:|---:|
| `2548273` baseline | 151.210 / 0.0846 | 16.727 / 5.363 s | 18.972 / 8.016 s |
| `8ec128c` display GLBs on demand | 91.805 / 0.0810 | 11.859 / 5.092 s | 14.530 / 7.142 s |
| Plus obsolete terrain atlas removed | 84.174 / 0.0780 | 11.082 / 4.368 s | 13.712 / 7.068 s |

Asset MB are decimal: sum of Resource Timing `transferSize` for completed
same-origin `/assets/` requests at entry, including the application bundle
and Chromium's header allowance (so return bytes are not decoded texture
sizes). Vite production preview, CDP 100 Mbit/s throughput, 20 ms latency.
Hardware: headed X11 Chrome via ANGLE/OpenGL and WSL D3D12 on the NVIDIA
card. Software: headless Chrome via ANGLE/Vulkan SwiftShader. Reproduce with
`GRIT_URL=<preview-base> node tools/entry-probe.cjs swift 3`; use `hardware`
on a host with a display and physical WebGL renderer.

Only sandbox plinths and the developer icon baker request the large display
GLBs. Sandbox waits before showing its ring; equipped gear uses separate FP
models. The colour atlas no longer had any sampler after the switch to terrain
splat arrays. Ground textures, streamed props, vehicle hulls and the
collision world are ready along the same paths as before.

Frame budget and measured cost of the world renderer. Every number here
comes from `tools/perf-probe.cjs`, which drives the real game in headless
Chrome at a fixed seed and spawn, and reads `renderer.info` plus wall-clock
timings. No number in this file is an estimate.

## How to measure

```bash
npm run build
npm run preview -- --port 4174        # serve dist
node tools/perf-probe.cjs 4174 out.json
```

The probe:

1. streams in the full 49-chunk ring (render distance 4, 64 m chunks),
2. compiles every shader and renders 30 warm-up frames,
3. records `renderer.info` after one world render (draw calls, triangles,
   GPU geometries/textures),
4. times `update()` and `render()` separately,
5. rebuilds the whole chunk ring from scratch after a teleport and records
   the per-frame `update()` cost (the streaming hitch the player feels),
6. times chunk builds directly.

**Caveat:** the probe runs on Chrome's SwiftShader (software GPU). Absolute
`render()` milliseconds are not a real frame budget and are not quoted in
this doc. Draw calls, triangles, CPU update cost, chunk-build cost and
streaming stalls are hardware-independent and are what we optimise against.

Visual changes are checked with `tools/perf-shots.cjs` (same view with and
without the detail LOD).

## Phase 3: dense-jungle cross-chunk batching

Seed 123, jungle chunk (-14, -3), all 64 sampled cells jungle, R=4 (49
resident chunks), fauna frozen, 1280×720 at DPR 1. Compared with `970b981`
using the same probe and camera. These are `renderer.info` world-render
submission counters including the sun shadow pass, excluding the viewmodel.

| Metric | Per-chunk (`970b981`) | Batched | Change |
|---|---:|---:|---:|
| Draw calls | 601 | 170 | -71.7% |
| Submitted triangles | 3,855,322 | 4,291,174 | +11.3% |

Cross-chunk meshes share submissions, but the culling unit is coarser:
accepting a chunk can submit instances a per-model sphere would reject.
Near chunks outside the view still submit to the shadow camera. CPU: Intel
Core i9-14900KS. Renderer: Chrome 133, ANGLE Vulkan SwiftShader (Subzero),
software rasterisation. This comparison does not measure hardware GPU time.

Reproduce with `node tools/perf-probe.cjs PORT result.json jungle --counts-only`
against each build. For shadow review, run `GRIT_URL=<preview-base> node
tools/shadow-shots.cjs PREFIX` on both. Compare forward/reverse views, the
isolated receiver lit past an off-camera chunk, and its shadows-off control.

## Historical budget table (v0.57 spawn)

Targets for a browser build at 1280×720, render distance 4:

| Metric | Budget | Current | Status |
|---|---|---|---|
| Draw calls / frame | ≤ 350 | 307 | ok |
| Triangles / frame | ≤ 700,000 | 586,784 | ok |
| `update()` CPU | ≤ 1.0 ms | ~0.05 ms | ok |
| Streaming frame (max) | ≤ 16 ms | 15.3 ms | ok |
| Chunk build | ≤ 12 ms | 6–10 ms | ok |
| Visible instanced meshes | — | 524 | watch |

## Before / after (v0.57 → perf branch)

| Metric | Before | After | Change |
|---|---|---|---|
| Draw calls / frame | 410 | 307 | **−25%** |
| Triangles / frame | 986,892 | 586,784 | **−41%** |
| Visible instanced meshes | 854 | 524 | −39% |
| Grass triangles | 881,528 | 230,064 | −74% |
| Decoration triangles | 322,927 | 76,442 | −76% |
| Streaming max frame | 19.5 ms | 15.3 ms | **−22%** |
| Streaming p95 frame | 18.1 ms | 12.8 ms | −29% |
| Frames over 16 ms while rebuilding the ring | 10 | 0 | **−100%** |
| `update()` CPU | 0.043 ms | 0.065 ms | noise, unchanged |

Chunk build is 5–12 ms per chunk depending on terrain and CPU load; it is
unchanged by this work and is the floor the streaming budget is set from.

## What changed

### 1. Detail LOD for grass and decoration

Grass and biome decoration sit on a 2 m grid across every loaded chunk.
They are sub-pixel past a couple of chunks but dominated the triangle
count: grass alone was 881k triangles (90% of the frame) for 4555
instances.

Each chunk now records its cheap detail meshes (`Chunk.detail`) and
`World.updateDetailLOD()` toggles their visibility by chunk distance from
the player (`DETAIL_DIST = 2`, 128 m). Trees, props and terrain still
render to the full 256 m render distance.

- Grass: 881,528 → 230,064 triangles.
- Decoration: 322,927 → 76,442 triangles.
- Verified visually with `tools/perf-shots.cjs`: the LOD-on and LOD-off
  frames are indistinguishable at spawn (fog starts at 100 m).

### 2. Time-budgeted chunk generation

`updateChunks()` used to build a fixed 2 chunks per frame. One chunk is
~8 ms, so two of them plus the rest of `update()` blew the frame budget on
every streaming frame.

Generation is now budgeted (`GEN_BUDGET_MS = 6`): always build at least
one chunk, then stop once the budget is spent. The trade-off is deliberate:
pop-in takes a little longer (median streaming frame 0.2 → 7.4 ms while the
ring rebuilds), but no frame exceeds 16 ms (10 → 0).

## Far vegetation LOD

The solid layer past the near ring (the 128 m shadow ring) still drew every
tree and every alpha-cut plant at full detail. Alpha-cut vegetation now draws
a decimated index there (`buildFarGeometry` in `assets.ts`): the same
attributes and material, with a meshoptimizer-simplified index at a 30%
target, capped at 1500 triangles and 0.05 error. Each material group is
simplified on its own range. The near ring keeps the source mesh, so shadows
and close-up detail are untouched.

A chunk leaves the near ring at the old boundary and returns only
`FAR_LOD_HYSTERESIS` (0.15 chunk, ~10 m) inside it, so a view hovering on the
edge cannot swap the LOD back and forth.

Measured on RTX 4070 SUPER (ANGLE D3D12), 1280×720, seed 123, spawn, the
probe's own scene and counters (launch flags only changed to run on the
hardware GPU):

| Metric | Before | After | Change |
|---|---:|---:|---|
| Draw calls / frame | 294 | 294 | 0 |
| Submitted triangles | 15,884,677 | 14,288,157 | **-10.1%** |
| Tree layer triangles | 781,788 | 385,676 | -50.7% |
| Prop layer triangles | 2,884,982 | 1,684,574 | -41.6% |
| Far tree triangles (forest pose) | 511,768 | 58,542 | -88.6% |
| Far solid layer, shore route, p50 | 0.2-0.4 ms | 0.0 ms | below resolution |

The far-layer cost is an interleaved on/off measurement of the far batch
with `gl.finish`, so it is a wall-clock delta, not a GPU timer. Shore-route
frame time (3 interleaved pairs, `tools/shore-town-profile.cjs`): p50 20.1 →
20.2 ms, p95 42.3 → 44.1 ms, p99 78.2 → 67.5 ms. That run was taken with the
host heavily loaded (other work), so the p95 difference is inside the
run-to-run spread; the clean shore budget is 17.6 ms p95. Matched captures
differ only in far-tree leaf detail (1.0-1.7% of pixels at the coast, forest
and spawn poses); the near field is identical. `batch-test`, `verify-world`,
`verify-jungle` and `post-effects-test` pass.

## Per-instance frustum culling for detail vegetation

The detail layer (grass, ferns, biome decoration) is batched per model
across chunks, so its culling unit used to be the whole chunk: if a chunk's
bounding sphere touched the view frustum, every grass tuft and every bush in
it was submitted, including the half behind the camera. The chunk sphere is
the union of the tallest decoration in the chunk, so a single tree-sized
shrub kept the whole chunk's detail alive.

Each instance's bounding sphere (geometry sphere times the instance's
uniform scale) is now tested against the view frustum when the batch
rebuilds (`instanceVisible` in `batching.ts`). The test keeps a 10 degree
angular margin and the batch rebuilds on a quantised view token (1 m,
~6 degrees), so an instance is only dropped when it is provably outside the
view for the whole life of the rebuild: culling cannot change a pixel. The
solid layers (trees, props) cast shadows, so they are only dropped when they
are outside the shadow camera as well (see below).

Measured with the interleaved `detailCullOff` switch in
`tools/frame-breakdown.cjs` (1440x810, DPR 1, RTX 4070 SUPER via ANGLE
D3D12, seed 123, sun 155, 40 frames x 3 rounds). The switch toggles exactly
this feature in one build, so the deltas are paired and host drift cancels:

| Pose | Frame p50, culling off | Frame p50, culling on | Paired median saving | Submitted triangles off → on |
|---|---:|---:|---:|---:|
| spawn | 7.4 ms | 7.0 ms | 0.3 ms [-1.0, 0.9] | 18,210,867 → 13,216,947 (**−27.4%**) |
| forest | 7.7 ms | 7.1 ms | 1.5 ms [−2.2, 1.3] | 13,807,898 → 11,229,167 (**−18.7%**) |
| coast | 5.9 ms | 5.5 ms | 0.3 ms [−0.8, 0.2] | 10,099,506 → 7,537,561 (**−25.4%**) |

Instance counts at spawn: decoration 1360 → 901 (−34%), grass 2763 → 1917
(−31%). The triangle cut is exact and deterministic; the time saving is
modest because the frame is not triangle-bound at these poses (the same
finding as the breakdown table), but it scales with fill rate on weaker
GPUs.

Matched captures at the same pose, cull on vs off in one build, differ by
1.20% / 0.083% / 0.122% of pixels (spawn / forest / coast) while two
captures of the same setting differ by 1.15% / 0.081% / 0.119%: the culling
is pixel-identical within this host's capture noise. CPU cost of the rebuild
while turning at ~100 deg/s: update p50 0.3 → 0.6 ms, p95 0.6 → 1.1 ms
(standing still: unchanged, 0.3 ms). `batch-test` (which now checks parity
against the same cull rule), `post-effects-test`, `verify-world` (10/10) and
`verify-jungle` (10/10) pass.

### Distance cut and solid layers

Two extensions, same rule and same margin:

- **Distance cut.** The detail fade (`addLodFade` in `assets.ts`) discards
  every fragment past `uLodFadeEnd` (128 m). An instance whose nearest
  fragment is past that distance draws nothing, so it is dropped too. Only
  geometry carrying `detailMask` fades (models shared with solid props do
  not), so the rule is applied only to those. At spawn the 96-128 m band was
  the majority of the decoration layer: 4.77M of ~11M detail triangles
  (probe by distance band, before the cut).
- **Solid layers.** Trees and props draw in the view but cast into the sun's
  shadow camera. An instance outside BOTH frustums is neither drawn nor
  reflected in any shadow, so it is dropped; inside either it stays. This is
  the same conservative test with a second frustum (`InstanceCull.also`),
  updated each frame from `sun.shadow.camera`.

Final interleaved run (1440x810, DPR 1, RTX 4070 SUPER, 5 rounds x 30
frames, host under heavy load so keep to the ranges):

| Pose | Full frame p50 | Triangles, culls off → on | Paired saving, detail cull | Paired saving, solid cull |
|---|---:|---:|---:|---:|
| spawn | 7.4 ms | ~18.2M → 7.78M (−57%) | **2.0 ms** [−3.8, −1.3] | 0.8 ms [−1.8, 1.7] |
| forest | 8.6 ms | 13.8M → 7.99M (−42%) | within noise [−1.9, 1.4] | within noise [−0.3, 1.8] |
| coast | 5.9 ms | 10.1M → 4.22M (−58%) | within noise [−1.9, 0.1] | within noise [−1.8, 1.3] |

The triangle cuts are exact and deterministic (instance counts and geometry
counts, not timing). Only the spawn detail-cull saving is outside the host's
noise floor in every round; the rest are real work removed but under 1 ms
of frame time on this loaded host. Parity: cull on vs off differs by
1.236 / 0.080 / 0.119% of pixels while two same-setting captures differ by
1.235 / 0.076 / 0.118% (spawn / forest / coast) - identical within noise.

### Rejected trades

Measured, not assumed, before touching any setting:

- **Shadow map 2048 → 1024**: no frame-time gain outside noise
  (7.7 vs 8.5 ms spawn, 8.7 vs 8.9 forest, 7.0 vs 6.9 coast), but 11.3% of
  spawn pixels change (max 162) - soft shadow edges widen visibly. Rejected.
- **Shadow-only batch culling**: only 20 of 70 instances (37.7k of 132k
  triangles) fall outside the shadow camera; not worth the code.
- **Post stack**: AO, bloom and shafts are each under ~1 ms and their
  buffers are already capped at the DPR-1 size (see above). The reflection
  pass is ~0.5-1.4 ms and only runs when water is visible.

## Instrumentation

`World.ensureChunk()` tags every instanced mesh with
`userData.kind` (`tree` / `prop` / `grass` / `decor`) and `userData.model`,
so the probe can attribute triangles and draw calls per layer. This is
debug metadata only and has no runtime cost.

## Frame-time breakdown at 1440x810

Answering a player report of 20 FPS on an RTX 4060 laptop. Measured on the
RTX 4070 SUPER (ANGLE D3D12) with `tools/frame-breakdown.cjs`, at seed 123,
12:24, render distance held at 4 (the fixed 1/60 step keeps the adaptive
system from shrinking it). Each number is the paired median difference to
the full frame of the same round: hide or switch one thing, measure, then
compare. Frames are closed with a 1x1 readback so the GPU work lands inside
the measured interval. Triangles and draw calls come from `renderer.info`
and are hardware-independent; milliseconds are this machine's.

```bash
npm run build
npm run preview -- --port 4174
DISPLAY=:0 GALLIUM_DRIVER=d3d12 MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA \
  GRIT_URL=http://localhost:4174 node tools/frame-breakdown.cjs --gpu \
  --size 1440x810 --dpr 1 --frames 40 --rounds 3 --out /tmp/opencode/fb-1440.json
```

Poses: `spawn` (meadow, forest edge in view), `forest` (mid-conifer,
dense trees), `coast` (shoreline across water). Add `--dpr 2` for a laptop
panel, which renders 2880x1620. Run-to-run spread on this host is roughly
+-1 ms per row, so read the columns as a ranking, not as exact values.

### DPR 1 (1440x810)

| Switch | spawn | forest | coast |
|---|---:|---:|---:|
| full frame (p50, ms) | 8.9 | 9.4 | 9.7 |
| shadows off | 1.1 | 1 | 1.9 |
| shadow pass skipped | 1.2 | 0.3 | 1.6 |
| SSAO off | 1.1 | 1.1 | 0.8 |
| bloom off | 0.4 | -0.1 | 1.1 |
| sun shafts off | 0.6 | 0.9 | 0.4 |
| MSAA off | 1.4 | 0.9 | 1.9 |
| whole post stack off | 1.1 | 1.3 | 2.1 |
| water reflection off | 1.3 | 2.2 | 2.6 |
| terrain hidden | -0.3 | 1 | 2.2 |
| trees+props hidden | 0.5 | 2 | 1.6 |
| grass+decor hidden | 2.8 | 2.2 | 1.9 |
| resolution scale 0.75 | 0.9 | 0.6 | 1.7 |
| resolution scale 0.5 | 0.8 | 0.6 | 0.6 |

### DPR 2 (2880x1620 real pixels)

| Switch | spawn | forest | coast |
|---|---:|---:|---:|
| full frame (p50, ms) | 11.1 | 10.4 | 9.4 |
| shadows off | 1.9 | 2.5 | 0.7 |
| shadow pass skipped | 1.5 | 1.1 | 2 |
| SSAO off | 1 | 1.9 | 2.1 |
| bloom off | 0.6 | 1.8 | 0.2 |
| sun shafts off | 1.3 | 0.9 | 0.1 |
| MSAA off | 2.3 | 1 | 1.3 |
| whole post stack off | 2.4 | 1.5 | 2.7 |
| water reflection off | 1.7 | 2 | 2.6 |
| terrain hidden | 1.6 | 1.5 | 2.6 |
| trees+props hidden | 2.5 | 1.4 | 2.1 |
| grass+decor hidden | 4.3 | 2.6 | 3.5 |
| resolution scale 0.75 | 4.2 | 3.2 | 2.2 |
| resolution scale 0.5 | 4.1 | 3.5 | 2.6 |

### What this says about the 20 FPS report

- The frame is not dominated by one pass. It is a long tail: vegetation,
  MSAA and post, the water reflection and the shadow pass are each 1-3 ms
  at DPR 2, and together they are most of the frame.
- Vegetation is the largest single cost: grass+decor 2.6-4.3 ms plus
  trees+props 1.4-2.5 ms at DPR 2. The solid layers are 18.2M triangles at
  spawn, of which grass+decor alone is 15.2M (343 draw calls).
- Resolution is the biggest lever on a 2x display: scale 0.75 cuts 2.2-4.2 ms
  at DPR 2. The game already shrinks the chunk radius adaptively
  (render distance 4 -> 2) but has no dynamic resolution scale.
- The water reflection re-renders the whole scene at 0.4x even when the sea
  is only a sliver at the horizon (1.7-2.6 ms). It is in view from every
  pose, so it cannot simply be culled by frustum.
- The shadow pass (1.1-2.5 ms) is the second geometry pass; the shadow
  camera covers 160 m.
- On this machine even DPR 2 runs at ~100 FPS, so the 4060 laptop's 20 FPS
  is not this frame reproduced slower by a known factor: suspect a much
  weaker GPU, a 4x pixel count, thermal limits, or CPU submission on a
  laptop chip. The ranking above still says where the time goes.

### Aux buffers capped at DPR 1

The AO and shafts targets were sized off the display pixel ratio, so a 2x
display ran both at the full DPR 1 frame size (1440x810 each at 1440x810
DPR 2) for effects that are blurred and composited at 0.35 strength.
`PostFX` now caps those buffers at the DPR 1 size regardless of display
scale.

| | before | after |
|---|---:|---:|
| SSAO off, spawn / forest / coast (DPR 2) | 1.0 / 1.9 / 2.1 ms | 1.8 / 0.1 / -0.1 ms |
| full frame p50, spawn / forest / coast (DPR 2) | 11.1 / 10.4 / 9.4 ms | 10.5 / 10.1 / 9.2 ms |

Matched captures at DPR 1 and DPR 2 differ no more than two runs of the
same build do (same-build noise is 1.2-1.5% of pixels; before/after is
0.2-1.5%). At DPR 1 the targets are unchanged by construction. The AO
saving is now inside the noise floor, which is the point: the pass no
longer meaningfully costs anything on a 2x display.

## Next targets

- **Trees** are now the largest triangle group (414k, ~2040 tris/tree).
  Far vegetation LOD is implemented (see above); the remaining far cost is
  non-vegetation props and the near-ring shadow pass.
- **Draw-call fragmentation**: 155 tree meshes for 203 trees and 242 prop
  meshes for 605 props. Merging instanced meshes per model across chunks
  would cut calls further.
- **Shadow pass**: 417 shadow casters; the directional shadow camera is
  160 m. Trimming it would cut the second geometry pass.
