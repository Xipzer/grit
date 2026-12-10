# GRIT — Testing

The test suite is a set of headless-puppeteer batteries in `tools/`, driven by
one runner. Every battery freezes the rAF loop, steps `g.update(1/60)` by hand,
and exits non-zero on any failed check.

## Run it

```bash
npm run verify:all        # build dist, serve it, run every battery once
npm run verify:flake      # flake hunt: every battery 5x, reports FLAKY
```

`verify:all` runs `npm run build` first, starts `vite preview` on a free port,
and hands that URL to every harness through `GRIT_URL`
(`tools/preview-url.cjs`), so a run always tests the build of the checkout
under test. Useful flags:

```bash
node tools/verify-all.cjs --only world      # batteries whose name matches
node tools/verify-all.cjs --repeat 3        # repeat each battery 3x
node tools/verify-all.cjs --skip-build      # reuse the current dist
```

A single battery can also be run directly while a preview server is up:

```bash
npm run build && npm run preview          # :4173 in another terminal
node tools/verify-world.cjs
GRIT_URL=http://localhost:4175 node tools/verify-world.cjs
```

Requirements: `node_modules` installed and the puppeteer Chrome used by the
other GRIT harnesses
(`~/.cache/puppeteer/chrome/linux-133.0.6943.141/chrome-linux64/chrome`).

## Coverage matrix

### Starter progression (single-player)

`npm run verify:all -- --only starter-journey` starts a fresh seed-123 survivor with just the rock. The driver walks to streamed nodes, harvests with LMB, crafts from Q, builds by raycast/RMB, and uses E on the finished workbench. It must complete the foundation/wall/roof chain, first unpowered smelt, and workbench without dying. Fauna is disabled and the driver knows node locations; times are simulated route measurements, not novice completion times.

The default spawn on this seed is inland. To measure the same journey from the dry beach shelf, run `node tools/starter-journey-test.cjs --beach` against a preview. This variant moves the initial spawn once, before the first step, to `(2148.5, 0.5)` in X/Z. Neither route grants materials. Both print milestone times, walking distance, harvest hits and resources.

| System | Battery(s) | What is asserted |
| --- | --- | --- |
| Production build | `verify-build` | dist boots from the start menu and `?menu=0`, WebGL draw calls/triangles, scene + GLB set populated, HUD, no page errors or 404s, hashed bundle present |
| World streaming | `verify-world` | the 49-chunk disc loads around the player, chunks unload after a long teleport, regeneration is deterministic |
| World generation (finite island) | `worldgen-test` | deterministic WorldDef for a seed, island shape/land mask, biome assignment |
| Vegetation batching | `batch-test` | compare source and batch instance multisets (model, matrix, tint, shadow route) at spawn's nearest seam, across it after a half turn, and after unload/reload. A specific felled tree must disappear and stay absent. |
| Terrain | `verify-world` | height range, non-negative slope, unit normals, height is a pure function of (x,z,seed) whether or not the chunk is loaded, same-seed reload determinism, different seed differs |
| World queries | `verify-world`, `mechanics-test` | `objectsNear` radius, `objectById`, terrain/object raycasts, DDA reach |
| Survival | `verify-survival` | hunger/thirst rates, sprint hunger, temperature targets (day/night/fire/water/weather), stamina, starvation/dehydration/cold damage, regen, eat/drink caps, death + respawn |
| Inventory | `verify-inventory-crafting` | stacking across slots, overflow leftover, partial remove, atomic pay, swap, hotbar selection bounds, serialize/load clamping |
| Crafting | `verify-inventory-crafting`, `verify-research` | hands recipe, workbench tier gate, blueprint book gate, furnace smelting, book assembly grants the permanent unlock, disabled rows do nothing, research progress/pause/completion |
| Building / placement | `verify-building`, `building-test`, `mechanics-test` | right-click placement, Too close / Cell occupied, floor-Y snapping on uneven terrain with float/raise clamps, mountables on foundation floors with save/restore, structure HP + mesh removal, campfire burn-down/relight, sapling growth, placed heights, wall collision, door E toggle with swing/save round trip |
| Weapons | `verify-weapons`, `verify-tiers` | magazine drain, semi/auto cadence, pellets, reload timing + reserve, dry click, bow draw, melee swing, projectiles, ADS, every tier gun/melee |
| Damage model | `damage-test` | distance falloff, headshot multipliers + body-plan regions, sprint-to-fire stagger, sprint spread |
| Melee contact | `melee-contact-test`, `tool-sway-test` | hits land on the authored contact beat, tool sway/bob |
| Creatures / fauna | `creature-test`, `verify-flyers` | all species load + opaque materials, chunk-scoped spawns, clip-name resolution, raycast target + HUD readout, shot/melee damage, drops, attacks, noise alerts |
| Flyers | `verify-flyers` | terrain-relative spawn altitude (eagle, bat, dragon), home orbit, stoop lunge + pull-away, attackOnce mixer loop state |
| Swimmers | `verify-flyers` | fish, piranha and whale body centres stay above the river/lake bed |
| Power grid | `verify-power` | wire links form grids, a fuelled generator powers consumers, batteries store charge |
| Jungle biome | `verify-jungle` | deterministic jungle mask, biome appears, jungle flora/fauna |
| Multiplayer | `verify-net`, `verify-multiplayer-browser` | protocol roundtrips, movement isomorphism, reconciliation, interest radius, combat/clans/building/wipe; two browser clients see each other and prediction follows the server |
| Farming / livestock | `verify-farming` | crops, pens, milk/wool and the farm items |
| Base upkeep / power | `verify-upkeep` | decay/repair, generator/battery wiring, powered structures |
| Audio | `verify-audio` | all buffers decode, 9 loops start, day/night/wind/water/fire beds, harvest SFX energy, every one-shot API |
| HUD | `verify-hud` | dev readout, compass tape math, HP/bars/temperature colour, hotbar, ammo/reload, target + harvest ring, pickup, toast cap, research indicator, scoped crosshair; UX sweep: build-tag reasons (no surface / shortfall / PLACE), warn toast on refusal, no phantom Door prompt in solo, Escape from a focused slider, shortcuts with a slider focused, inventory tap detail + swap hint, recipe tap detail, build-bar key hints, "Not hungry" / "Stand in water" |
| Mobile input | `verify-mobile-input` | iPad emulation without Pointer Lock, Magic Keyboard (WASD/Space/V/R/digits), trackpad wheel + drag look, touch stick/look, harvest, place (secondary click + touch button), inventory, craft, touch build bar (piece + material chips), iPhone layout with 44 px targets |
| Graphics settings | `verify-graphics-settings` | Low/Medium/High presets apply live (pixel ratio, shadows, SSAO, bloom, view distance), each toggle and slider changes the renderer, the choice persists across reload, the automatic Low fallback fires only on a fresh device with sustained slow frames, and Low frame time is under 16 ms |
| Menus / sandbox | `verify-menu-sandbox` | start menu layout, pause/resume flow, Q menu over the pause screen, sandbox kit/display/building cluster/frozen stats, survival regression |
| Save / load | `verify-save-load` | full localStorage round-trip (bag, stats, time, placed, object HP, extra, research), cross-seed rejection, sandbox key isolation, corrupted-save recovery |
| Save compatibility | `verify-save-compat` | old world-format save (no generation field) boots its own generation, pre-blueprints save loads with empty research, material-less structures default to wood durability/resistance, blueprint books + active page preserved, fixtures upgrade on re-save |
| Monuments / airdrops | `verify-monuments` | deterministic site mask, flattened pads, stamped layouts, tier-scaled loot, airdrop spawn/beacon/loot/expiry |
| Weather / atmosphere | `verify-atmosphere`, `verify-polish` | sky at four times of day, stars/moon, harvest particles, weather states, rain field, lightning/thunder, biome decoration |
| Input / movement / collision | `mechanics-test` | key/mouse/wheel mapping, walk/sprint/jump/fall/swim/fly, AABB collisions, step-up, slope walls |

### Diagnostics (not batteries)

These are screenshot tools, not pass/fail batteries, so `verify:all` does not
run them:

- `verify-icon-ui.cjs` — captures HUD/inventory/crafting screenshots.
- `verify-weapon-poses.cjs` — captures first-person viewmodel poses.
- `perf-probe.cjs`, `fp-probe.cjs`, `ui-shots.cjs`, `world-map-shot.cjs` — probes and screenshots.
- `net-load.cjs` — multiplayer load test (`--bots N`), not a pass/fail battery.

## Writing a battery

Follow the existing convention (see `tools/verify-world.cjs`):

1. Build the URL with `require('./preview-url.cjs')(query)`.
2. Shim `requestAnimationFrame` in `evaluateOnNewDocument` so the game loop
   never runs on its own.
3. Wait for `window.__game`, then drive `g.update(1/60)` yourself.
4. Wrap each check in `run(name, body)`; return `{ ok: true, ...detail }`.
5. Print `PASS`/`FAIL` per check, a `=== SUMMARY ===`, and
   `process.exit(failed ? 1 : 0)`.
6. Register the battery in `tools/verify-all.cjs` and in this matrix.

Keep mirrored tables (species, contact times, audio counts) in sync with the
source and note the source file in a comment.

## Flake policy

`npm run verify:flake` runs every battery five times. A battery that passes
some runs and fails others is reported `FLAKY` and counts as a failure: fix
the timing/randomness (seed the world, freeze creature AI, park targets)
rather than retrying. The world is seeded with `?seed=123` for every battery.

## Known gaps

- No real browser/device matrix (Chrome headless only), no GPU timing budget.
- Multiplayer, networking and the server simulation (roadmap 2.x) are not
  implemented yet, so they have no batteries.
- Visual regressions (viewmodel framing, HUD styling) rely on the screenshot
  diagnostics plus human review.
- Save data has no explicit schema version: fields are optional and additive, so
  old saves are expected to load. `verify-save-compat` pins one fixture per
  historical shape; a new save field needs a fixture of its own.
