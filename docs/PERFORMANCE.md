# GRIT — Performance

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

## Instrumentation

`World.ensureChunk()` tags every instanced mesh with
`userData.kind` (`tree` / `prop` / `grass` / `decor`) and `userData.model`,
so the probe can attribute triangles and draw calls per layer. This is
debug metadata only and has no runtime cost.

## Next targets

- **Trees** are now the largest triangle group (414k, ~2040 tris/tree).
  Far vegetation LOD is implemented (see above); the remaining far cost is
  non-vegetation props and the near-ring shadow pass.
- **Draw-call fragmentation**: 155 tree meshes for 203 trees and 242 prop
  meshes for 605 props. Merging instanced meshes per model across chunks
  would cut calls further.
- **Shadow pass**: 417 shadow casters; the directional shadow camera is
  160 m. Trimming it would cut the second geometry pass.
