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

## GPU rendering

Browser batteries must render on the GPU, never SwiftShader on the CPU
(rule from Xipz, 11 Dec 2026). The Chrome at the path above is a wrapper
(installed by the Printer agent) around `chrome.real` that routes headless
WebGL to the RTX 4070 SUPER through WSL's Mesa d3d12 driver:

```sh
# what the wrapper adds on top of the caller's flags
export GALLIUM_DRIVER=d3d12 MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA
exec chrome.real "$@" --use-gl=angle --use-angle=gl-egl \
  --ignore-gpu-blocklist --enable-gpu
```

It adds the GPU flags last, so a battery's own `--enable-unsafe-swiftshader`
is overridden when the GPU path works. Measured: 3 ms per frame on the GPU
against 42-82 ms on SwiftShader, and one GPU process instead of ~6 cores.

- `verify-gpu-render` runs first in `verify:all` and fails when the WebGL
  `UNMASKED_RENDERER` contains SwiftShader or llvmpipe, so a removed or
  bypassed wrapper cannot silently turn every later battery into a CPU run.
- `CHROME_CPU=1` is the only override, and only for a diagnostic comparison
  of one run against the CPU path. Never use it for a gate.
- Do not remove or edit the wrapper. If a battery misbehaves on the GPU,
  compare that run with `CHROME_CPU=1` and report it to the Printer thread.
- Run browser loops one at a time where you can: parallel gates contend for
  the single GPU process.
- Never compare rendered frames by exact hash or pixel equality. Two
  identical renders on a real GPU differ by up to 2/255 on a few hundred
  pixels. Compare per pixel and count a change only beyond the 4-level noise
  band; a path that must be identical (for example the unsupported-effects
  fallback) must have zero beyond-band pixels. See `post-effects-test`.

## Coverage matrix

### Starter progression (single-player)

`npm run verify:all -- --only starter-journey` starts a fresh seed-123 survivor with just the rock. The driver walks to streamed nodes, harvests with LMB, crafts from Q, builds by raycast/RMB, and uses E on the finished workbench. It must complete the foundation/wall/roof chain, first unpowered smelt, and workbench without dying. Fauna is disabled and the driver knows node locations; times are simulated route measurements, not novice completion times.

The default spawn on this seed is inland. To measure the same journey from the dry beach shelf, run `node tools/starter-journey-test.cjs --beach` against a preview. This variant moves the initial spawn once, before the first step, to `(2148.5, 0.5)` in X/Z. Neither route grants materials. Both print milestone times, walking distance, harvest hits and resources.

| System | Battery(s) | What is asserted |
| --- | --- | --- |
| Production build | `verify-build` | dist boots from the start menu and `?menu=0`, WebGL draw calls/triangles, scene + GLB set populated, HUD, no page errors or 404s, hashed bundle present |
| Rendering backend | `verify-gpu-render` | the real game's WebGL `UNMASKED_RENDERER` is a hardware renderer (fails on SwiftShader/llvmpipe unless `CHROME_CPU=1`), so the GPU wrapper cannot regress silently |
| World streaming | `verify-world` | the 49-chunk disc loads around the player, chunks unload after a long teleport, regeneration is deterministic |
| World generation (finite island) | `worldgen-test` | deterministic WorldDef for a seed, island shape/land mask, biome assignment |
| Vegetation batching | `batch-test` | compare source and batch instance multisets (model, matrix, tint, shadow route) at spawn's nearest seam, across it after a half turn, and after unload/reload. A specific felled tree must disappear and stay absent. |
| Terrain | `verify-world` | height range, non-negative slope, unit normals, height is a pure function of (x,z,seed) whether or not the chunk is loaded, same-seed reload determinism, different seed differs |
| World queries | `verify-world`, `mechanics-test` | `objectsNear` radius, `objectById`, terrain/object raycasts, DDA reach |
| Survival | `verify-survival` | hunger/thirst rates, sprint hunger, temperature targets (day/night/fire/water/weather), stamina, starvation/dehydration/cold damage, regen, eat/drink caps, death + respawn, bleeding severity (light/heavy), medical tiers (bandage vs kit), two radiation zone rates |
| Armour | `verify-armour` | hide 1/4, bone 1/3 and metal 1/2 mitigation of every hit (rounded down), a real creature hit is mitigated with the vest and not without it, toggling twice is one layer, sets swap, no protection without the item, worn state round-trips through save/load |
| Inventory | `verify-inventory-crafting` | stacking across slots, overflow leftover, partial remove, atomic pay, swap, hotbar selection bounds, serialize/load clamping |
| Crafting | `verify-inventory-crafting`, `verify-research` | hands recipe, workbench tier gate, blueprint book gate, furnace smelting, book assembly grants the permanent unlock, disabled rows do nothing, research progress/pause/completion |
| Cross-system chains | `verify-confluence` | replayed with real keys and clicks on a fresh survivor: solo click-swap and the Wear button in the inventory panel, a placed hut can be entered through its open door and closed from inside, the shut door blocks, a wolf hunting the player outside the open door neither follows into the shut hut nor sees or bites through its walls (and, once its forgiveness has passed, still bites outside), a placed sleeping bag is the respawn point before and after a reload (world spawn once it is gone), the cook receipt names the meal once; online, the Q panel affords recipes from the server's counts and the inventory panel shows the bag's layout, with click-swap and drag both moving on the server receipt after Q then Tab. Deterministic under load: seeded `Math.random`, streaming settled after boot and each teleport, per-phase budgets online. See docs/CONFLUENCE-AUDIT.md |
| Building / placement | `verify-building`, `building-test`, `mechanics-test`, `verify-vertical-world` | right-click placement, Too close / Cell occupied, floor-Y snapping on uneven terrain with float/raise clamps, mountables on foundation floors with save/restore, structure HP + mesh removal, campfire burn-down/relight, sapling growth, placed heights, wall collision, door E toggle with swing/save round trip; multi-storey floor support, clearance under an upper wall, buried pieces |
| Weapons | `verify-weapons`, `verify-tiers` | magazine drain, semi/auto cadence, pellets, reload timing + reserve, dry click, bow draw, melee swing, projectiles, ADS, every tier gun/melee |
| Damage model | `damage-test` | distance falloff, headshot multipliers + body-plan regions, sprint-to-fire stagger, sprint spread |
| Melee contact | `melee-contact-test`, `tool-sway-test` | hits land on the authored contact beat, tool sway/bob |
| Creatures / fauna | `creature-test`, `verify-flyers`, `verify-creature-ai` | all species load + opaque materials, chunk-scoped spawns, clip-name resolution, raycast target + HUD readout, shot/melee damage, drops, attacks, noise alerts; AI (`verify-creature-ai`, real replays): suspicion fills over 0.5-1.5 s and faster up close, a still player beyond sight is never noticed, a wall hides the player, a sprint (real Shift+W) is seen further than a walk; sight is not aggro (a wolf 22 m out barks, growls and holds, walking in makes it commit inside 16 m); alert for the reaction time with one caption cue, then pursue; a dog barks and runs straight in; a wolf stalks (circling, growling) then charges in a straight line faster than a sprint; a pack call brings exactly two mates that never saw the player and the caller howls; passive flee; breaking line of sight (growling on the chase) -> search -> return -> idle; 40 m ends a hunt and the wolf forgives until provoked; leash; a gunshot alerts and the creature investigates; a hit turns an idle wolf, a badly hurt one flees; a lit campfire and a held torch keep wolves off; no walking or biting through a ring of walls; night (wolves still hunt, prey sees less, a calm pack howls); nocturnal sight; the attack reads (idle stance, coil, lunge, no drift) and its hit timing; HUD indicator bearing and levels, DETECTED once, clears; positional voices at the creature, right ear for a voice on the right, quieter with distance |
| Flyers | `verify-flyers` | terrain-relative spawn altitude (eagle, bat, dragon), home orbit, stoop lunge + pull-away, attackOnce mixer loop state |
| Swimmers | `verify-flyers` | fish, piranha and whale body centres stay above the river/lake bed |
| Power grid | `verify-power` | wire links form grids, a fuelled generator powers consumers, batteries store charge |
| Jungle biome | `verify-jungle` | deterministic jungle mask, biome appears, jungle flora/fauna |
| Multiplayer | `verify-net`, `verify-multiplayer-browser` | protocol roundtrips, movement isomorphism, reconciliation, interest radius, combat/clans/building/wipe; two browser clients see each other, prediction follows the server, and both show the server-owned day/night clock |
| Farming / livestock | `verify-farming` | crops, pens, milk/wool and the farm items |
| Base upkeep / power | `verify-upkeep` | decay/repair, generator/battery wiring, powered structures, material-scaled decay (stone 0.8x, metal 0.6x of wood) |
| Audio | `verify-audio` | all buffers decode, 9 loops start, day/night/wind/water/fire beds, harvest SFX energy, every one-shot API |
| HUD | `verify-hud` | dev readout, compass tape math, HP/bars/temperature colour, hotbar, ammo/reload, target + harvest ring, pickup, toast cap, research indicator, scoped crosshair; UX sweep: build-tag reasons (no surface / shortfall / PLACE), warn toast on refusal, no phantom Door prompt in solo, Escape from a focused slider, shortcuts with a slider focused, inventory tap detail + swap hint, recipe tap detail, build-bar key hints, "Not hungry" / "Stand in water"; settings depth: keybind rebind (live movement, persisted, conflict swap, reset), audio sliders (live bus gains, persisted), inventory drag-and-drop and backpack sort; combat/menu depth: pooled damage numbers (cap, headshot/kill variants, world-to-screen projection), craft queue (order, live progress bar, drains with the menu closed, cancel/clear), search filters in the inventory and craft panels (Escape clears first); chat/social depth: Global/Local tabs with system lines in both, auto-scroll pinning until the reader scrolls up, 100-line DOM cap over the 200-line log, Enter opens the line (text mode owns keys), Tab switches channel, send routing, kill-feed expiry, online list with clan tags and self-first, per-session persistence; world map: M / pause-menu toggle with Escape returning to play or pause, island silhouette + monument + base + player drawn (pixel probes), click places a waypoint at the world spot and a click on a pin removes it, every edit saved per device, reload restores waypoints with junk dropped and coordinates clamped, compass pips at the waypoint bearing and pinned to the edge when outside the tape; map framing and zoom: frame fits every land sample and monument and is tighter than the world, wheel zoom anchored on the pointer and clamped 1-8x, drag pans by the exact distance, clamps to the frame and never drops a pin, two-finger pinch zooms about its midpoint, +/-/Fit buttons, placement exact at 8x, coast resampled for the settled view, waypoints still clamp to the world; accessibility: UI scale 0.8-1.4 applied live to HUD and menus (1.4x measured), clamped and persisted, compass keeps its 620 px footprint and clears the readout; red-green and blue-yellow palettes measured under Machado-2009 colour-vision simulation (every rarity pair, body/head hit marker and threat/ok at least 20 delta-E for the targeted deficiencies and normal vision, and better than the default), palettes reach the real pips, hit marker, damage numbers, threat toast and heart, rarity pips get shapes; captions off by default, direction arrow + compass point + distance, same-sound stacking, range cut-off, cap of 4, creature alert, low health once per drop and re-armed, expiry, turning off clears; a reload restores scale, palette and captions; controller (synthetic Gamepad API pad): radial deadzone, move stick, look rate x sensitivity (1.3 rad per 0.5 s, doubles at 2x) and invert-Y, triggers/bumpers/face buttons reach harvest, aim, hotbar, jump, interact, build, reload and the build-material cycle, View opens the inventory with focus on the first slot, D-pad moves one visible focus ring that drives the detail strip, A presses and B peels layers, focus survives a tab re-render, sliders step, Controller tab rebinds by button press (swap, persist, Esc cancels, reset), glyph prompts switch keyboard/controller in target hints, build legend, build tag and resume text, a real key press switches back, Menu pauses and A resumes without pointer lock, map pan/zoom/pin from the pad, unplugging pauses, no pad leaves input untouched; Rust-style inventory: drag merges (stack limit), right-drag carries half onto an empty slot, whole-stack drags swap, the split control splits a chosen amount into the first free backpack slot, shift-click quick-moves hotbar/backpack merging first, a storage box opens with E beside the bag (18 slots) with shift-click deposit, Deposit all keeping the hotbar, Loot all into the backpack, a full-box refusal and the box saved with the world, dragging out of the panel drops a stack (right-drag: half) into a ground bag that E picks up, that saves and rots after 5 min and that also catches a destroyed box, controller X/Y/RB/RT/LT equivalents with their legend, and online every layout or ownership move waits for the receipt and lands on the right slot (stubbed server); box polish: renaming from the panel (sanitised, 24-char cap, Esc cancels, empty clears, survives a re-render mid-typing, saved, shown on the crosshair), the crosshair contents preview (biggest stacks, slots used, +more, Empty, FULL, rebuilt only on change, hidden target empty), the nearly-full / full warnings and the partial-deposit toast naming what stayed in the bag, L = Loot all only with a box open and never while typing, the documented key strip, and online renames as server intents with a throttled, stale-aware preview (stubbed server); threat cues: the creature AI's detection drives an eye over a real wolf (noticing meter, alert, hostile), an edge ping when turned away, a calm edge and fade on despawn; passive species never mark; online the server's creature mode drives it; the Threat cues setting hides everything and persists; damage arcs point at the source, track it as the player turns, merge repeats and fade; inventory accessibility: grid/gridcell roles, slot labels (hotbar/backpack/box, item, count, equipped), one tab stop, arrow keys, Enter select/move, Shift+Enter quick-move, S split, Delete drop, a polite live region; death: solo recap (cause from the last creature hurt or the stats at death, time survived, where you woke), the red death mark on compass and map until you walk back, a lethal creature bite no longer regenerated back from 0 HP on the same frame, the online death screen (killer, bag, countdown, Wake now on Space / click / pad A as a pad menu, closes on respawn); onboarding: starter tips retire once done (audit H); panels patch in place: craft, cook, door and inventory keep their nodes across a redraw, controller focus survives a push redraw, an online count push mid-drag keeps the drag source and the drop lands; controller focus order: a box opens on its first slot, pad ops keep focus on the same slot, D-pad up/down visits the box header row (Rename / Loot all) and reaches the name field |
| Onboarding | `verify-onboarding` | five first-hour goals (harvest, craft, build, eat, drink) each completed by replaying the real interaction, empty-state hint until the first harvest, tips appear one at a time only on their trigger with the live key binding and never repeat, tips pause while a menu is open, progress persists per save, the tracker recedes once all five are done, sandbox hides it |
| Mobile input | `verify-mobile-input` | iPad emulation without Pointer Lock, Magic Keyboard (WASD/Space/V/R/digits), trackpad wheel + drag look, touch stick/look, harvest, place (secondary click + touch button), inventory, craft, touch build bar (piece + material chips), iPhone layout with 44 px targets |
| Keybinds / audio settings | `verify-keybinds` | Keys tab lists every action, clicking a key then pressing a replacement rebinds it live (new key moves, old does not), an already-bound key swaps owners, modifiers are refused, Esc cancels, Reset restores defaults, the map persists across reload; Audio sliders set the mixer targets, clamp to 0..1 and persist |
| Graphics settings | `verify-graphics-settings` | Low/Medium/High presets apply live (pixel ratio, shadows, SSAO, bloom, view distance), each toggle and slider changes the renderer, the choice persists across reload, the automatic Low fallback fires only on a fresh device with sustained slow frames, and Low frame time is under 16 ms |
| Menus / sandbox | `verify-menu-sandbox` | start menu layout, pause/resume flow, Q menu over the pause screen, sandbox kit/display/building cluster/frozen stats, survival regression |
| Save / load | `verify-save-load` | full localStorage round-trip (bag, stats, time, placed, object HP, extra, research), cross-seed rejection, sandbox key isolation, corrupted-save recovery |
| Save compatibility | `verify-save-compat` | old world-format save (no generation field) boots its own generation, pre-blueprints save loads with empty research, material-less structures default to wood durability/resistance, blueprint books + active page preserved, door open state + collision exemption, foundation-mounted deployables load flush on their slab, fixtures upgrade on re-save; motorcycle/motorboat hulls, cart cargo and container remainders; tamed mounts (saddled chestnut horse, goat), ground bags, a labelled storage box with contents and worn/critical hulls load and re-save; tamed mounts survive the 5 s autosave and the tab-close save written while their models are still loading (models held back by request interception) |
| Save migration | `verify-save-migration` | a dedicated-server save written by the protocol v6 build (`076578a`) on the v7 build: structures and every hull's id, kind, hp, pose and fuel survive, the seat taken at save time is free, the fleet goes out in 23-byte v7 records with passenger 0, a v7 player boards and drives a migrated hull, a new minicopter takes the next id, the re-save keeps the fleet and loads again; handshake: v6 HELLO closed with 1002 and no player, v6 DESCRIBE rejected, v6 WORLD/WELCOME refused by the v7 decoders, v7 HELLO welcomed; the real `server/server.mjs` boots from the v6 save file, refuses a v6 client over a real WebSocket, serves a v7 client and writes a valid save back on shutdown |
| Memory / soak | `verify-soak` | 10 minutes of real play under churn (chunk streaming, fauna spawn/kill, build/damage/remove, door open/close, autosave): forced-GC heap growth stays under 24 MB after warmup, the last quarter stays flat, chunks/creatures/scene children/geometries/placed stay capped, no page errors; the heap/chunk/creature/scene/geometry/texture counters are printed every 15 s |
| Monuments / airdrops | `verify-monuments` | deterministic site mask, flattened pads, stamped layouts, tier-scaled loot, airdrop spawn/beacon/loot/expiry |
| Weather / atmosphere | `verify-atmosphere`, `verify-polish` | sky at four times of day, stars/moon, harvest particles, weather states, rain field, lightning/thunder, biome decoration |
| Input / movement / collision | `mechanics-test` | key/mouse/wheel mapping, walk/sprint/jump/fall/swim/fly, AABB collisions, step-up, slope walls |

### Gameplay domain coverage audit

The matrix above lists what is asserted. This table is the domain-level audit behind it: for each player-facing domain, the registered battery(s) plus the probes in `tools/`, and the biggest player-visible behaviour still uncovered.

| Domain | Existing coverage | Biggest uncovered player-visible behaviour |
| --- | --- | --- |
| Building / placement | `verify-building`, `building-test`, `mechanics-test`, `verify-vertical-world` | Ground alignment of stacked floors (foundation per-cell terrain height) is being fixed by the content lane; `verify-building` intentionally untouched. Ghost preview of multi-storey shapes is only partly covered. |
| Combat / weapons | `verify-weapons`, `damage-test`, `melee-contact-test`, `tool-sway-test`, `verify-tiers` | Melee contact is pinned per weapon type; projectile travel through walls/objects is not asserted. |
| Creatures / fauna | `creature-test`, `verify-flyers`, `verify-creature-ai`, `verify-net-creatures` | Spawns, protos, materials, damage, drops, detection, the AI modes, pack calls, attack timing, the HUD indicator and positional voices are covered. Server line of sight is heightfield only (no trees); loot-table distribution is not covered. |
| Vehicles | `vehicle-test`, `verify-land-vehicle`, `skiff-*`, `raft-*`, `handcart-test`, `cart-*` | Boarding, driving, collision, save/reload are covered per vehicle. Drowning/underwater state while swimming is not. |
| By-products | `verify-byproducts` | wool spins into cloth, sulfur into gunpowder then pistol rounds (Workbench 1) and shells (Workbench 2), slime gel salve on light and heavy wounds, eggs fried at the campfire panel, and the server's craft counts and salve rules |
| Mounts | `verify-mounts` | wild horse needs wheat, three feeds tame it, a saddle gates riding and is fitted from the bag, riding is faster with no stamina drain, breed coats and speed differences, feeding upkeep and the starving refusal, the gallop meter (drain, blown, recovery), the saddle-free goat mount and its slope climb, wild horse pairs and goat spawns, save and restore |
| Cooking | `verify-cooking` | campfire panel opens on E, recipes gated by ingredients and lit fire, all-or-nothing cook, fire-out refusal, meal effects, fish/porridge, the old meat shortcut |
| Trapping | `verify-trapping` | snare craft and placement, catch of small ground animals with rolled drops, flyers and predators ignored, E collection and re-arm, save/restore, pickup |
| Fishing | `verify-fishing` | rod hand-craft, cast only at open water, bite window, catch and both misses, line dropped on item switch |
| Inventory / crafting | `verify-inventory-crafting`, `verify-research`, `verify-batch-smelt`, `starter-journey-test`, `replay-progression` | Stack, overflow, atomic pay, gates and research are covered; dropping, splitting, quick-move and storage boxes are covered by `verify-hud` (solo, controller, client receipt flow) and `verify-net-inventory` (server authority). Locked boxes (code locks on storage) do not exist yet. |
| Water / swimming | `mechanics-test` (swim speed, Space rises), `shore-tool-test`, `deep-salvage-test`, `verify-flyers` (swimmers) | No battery asserts the underwater camera/fog/horizon state or breath/drowning (there is no breath meter yet). |
| Saves | `verify-save-load`, `verify-save-compat`, `generation-save-test`, `island-save-test`, `raft-save-*`, `research-resume-test`, `archive-*` | Round trip, old formats, generation selection and autosave journeys are covered. Container remainders (`containerRemainders`) are not asserted through a reload. |
| Multiplayer authority | `verify-net*` family, `verify-multiplayer-browser`, `verify-raft-multiplayer`, `net-smelt-menu-test`, `door-panel-test`, `clan-panel-test`, `shop-panel-test` | Server-owned bags, containers, clans, shops, doors, materials and creatures are covered. Reconnect/resume exists (`src/net/NetClient.ts` resume key) but only `net-reconnect-probe` exercises it, and it is not registered. |
| UI / menus | `verify-hud`, `verify-menu-sandbox`, `verify-graphics-settings`, `verify-mobile-input` | HUD, pause, Q menu, sandbox, graphics settings, audio/keybind tabs, inventory drag/sort and mobile input are covered. The door panel in solo is thin. |
| Armour | `verify-armour`, `verify-survival` | Vest mitigation, real creature hits, no stacking and save round trip are covered. |
| Memory / long play | `verify-soak` | 10 min of real play under churn with a forced-GC heap gate and object caps. GPU texture retention under churn is measured, not yet gated (see gaps). |

Gaps the audit surfaced, worth a lane:
- **Server creatures ignore placed structures and fire.** Solo creatures collide with walls, closed doors and stations, cannot see or strike past them (an exact segment test on the same footprint movement uses; `verify-confluence`, `verify-creature-ai`) and keep off lit campfires and torches; the dedicated server's fauna still walks through walls (its bites need a terrain line of sight) and has no fire input, because server campfires carry no lit state. Owner: creatures/multiplayer.
- **Underwater state is untested.** Camera, fog and horizon switch on submersion (`Game.frame`, `SUBMERGED_HOR`) but no battery asserts them.
- **Reconnect/resume is only probed.** The resume path is real but unregistered.
- **Renderer textures are retained under churn.** `verify-soak` measured the texture count climbing to ~3.5k over 10 minutes (chunk churn + creature spawn/kill): +1 per creature that is never released, a one-time +112 on the first creature death, and further growth with streaming. The heap and every other counter stay flat, so this is GPU-side retention, not a JS leak. Owner: creatures/world. Once fixed, tighten `CAPS.textures` in `verify-soak`.

The audit also classified every tool in `tools/`: the only unregistered ones with a pass/fail contract were `clan-panel-test` and `shop-panel-test`, both now registered. Everything else unregistered is a probe, screenshot tool, load test (`net-load`), server helper or generator, listed under Diagnostics.

Re-audited at master `076578a`: the only unregistered tool with a pass/fail contract was `verify-onboarding` (the rest are probes, screenshot tools, the documented load test, server helpers or generators). It was RED when first run - not a product regression: its eat step pressed E while the crosshair still aimed at the campfire the previous step had placed (E serviced the campfire), and its drink step teleported to a shallow spot without checking the body actually reported `inWater`. Both are setup fixes (look away before eating, accept a water candidate only once in water); every assertion is unchanged, and it is now 16/16 and registered.

Newest systems at this tip: controller support, accessibility settings, chat, damage numbers, craft queue and keybinds/audio are asserted by `verify-hud` (deep checks including a synthetic Gamepad API pad and Machado-2009 palette simulation), fishing by `verify-fishing`, the GPU backend by `verify-gpu-render`, and the shared day/night clock by `verify-net`, `verify-net-creatures` and `verify-multiplayer-browser`. Storage box, ground bags and the minicopter are on the `hud`/`vehicles` branches (`1e57a28`, `c92340b`), not master, so they get coverage when they land. `verify-save-compat` gained a fixture for the newest persisted data: motorcycle and motorboat hulls, cart cargo and container remainders.

Re-audited at master `1b45bf3`. The newest systems arrived with their lanes' own batteries, all registered and green here: the creature awareness contract in `verify-creature-ai` (suspicion, sight vs aggro, stalk, pack, search, forgive, leash, noise, fire, walls, night, attack reads, detection HUD) and `verify-hud` threat cues; vehicle damage states in `vehicle-damage-test` (bands, power and burn per state, helm/target/smoke/fire, wreck and repair) and `verify-net-vehicles`; mounts and the gallop meter in `verify-mounts`; server campfires (lit flag on the wire, burn-out, relight, cooking, warmth, burn state across a server save) in `verify-net`; hut sheltering in `verify-confluence` and the walls check in `verify-creature-ai`. `verify-terrain-prefetch` (worker-built chunks byte-identical to in-place builds) had a pass/fail contract but was unregistered; it is now registered (3/3 green).

`verify-confluence` under load: the solo page steps the game by hand, yet its shelter check flaked with every core busy (the wolf never started hunting). Two sources made the run depend on the machine: chunk streaming is budgeted by wall-clock time (`GEN_BUDGET_MS`), so a busy machine had built a different set of chunks at the same tick, and creature brains roll `Math.random`. The page now seeds `Math.random` and lets streaming finish around the player after boot and every teleport. Ten runs with 48 extra busy workers gave one identical shelter trace (`minD 0.84`, stalk, pursue, search), the same as on a quiet machine. The online section runs in real time, so it now waits per phase (load, boot, first snapshot) and names the phase that ran out. Its boot budget is 300 s (measured 26-39 s under that load, one outlier at 129 s), and receipt waits are 30 s. Nothing it asserts changed.

Save compatibility at `1b45bf3`: a save read before the horse and goat models load kept its tamed mounts only in memory, and the 5 s autosave or a tab close in that window wrote `mounts: []` (reproduced by holding the models back). `serializeTamed` now writes pending mounts back as they were read. A freshly tamed chestnut is saved with `hp 60` over `maxHp 54` (the wild hp is kept while the breed lowers the max); the first load clamps it. Reported to the Content lead and not asserted here.

Re-audited at master `44282c8` (protocol v6 to v7, minicopter on master). The minicopter is covered by `minicopter-test`, `verify-net-vehicles` (including the passenger seat) and `verify-vehicle-multiplayer`, all registered upstream. The bump changed no save shape, so `verify-save-migration` pins the cross-version path instead: a v6 dedicated-server save on the v7 build and the v6/v7 handshake. Solo saves across the bump are covered by `verify-save-compat`, whose `new-persisted-076578a.json` was written by the v6 build. A mutation check (dropping hull fuel on load) turns three of its checks red. The clan panel morph refresh (`hud`, `ce61cdd`), horse taming (`content`, `d13e637`..`2b52f05`), raid receipts (`multiplayer`, `85c054a`, `e211ffd`) and the storage box (`hud`, `1e57a28`, `9a9f9a9`) are not on master yet (`git cherry` shows none of them landed under another SHA), and no new creature AI has landed since `33a7234`; they get batteries when they land.

Flake hunt at `3b6733a`: `verify-creature-ai`, `verify-vertical-world`, `verify-keybinds`, `verify-save-compat`, `verify-net*`, `verify-upkeep`, `verify-audio`, `creature-test`, `damage-test` and `verify-fishing` were each run 10 times; 0 red runs, 0 flaky. `shop-panel-test` was hardened for a detached-node race and then passed 10 consecutive runs.

**Door open state does not reach clients through snapshots.** `placedFlags` carries only the material; a client that misses the open receipt (a late joiner, or one that reconnects) renders the door closed and predicts collision against it. The server is authoritative so it still lets the player through, but the mirror is wrong until a snapshot carries the open bit. Owner: multiplayer.

The largest gaps closed so far: `verify-creature-ai` (behaviour states), `verify-armour` (protection contract), `verify-vertical-world` (multi-storey support and clearance), `verify-soak` (long-play memory), `verify-keybinds` (device settings).

### Diagnostics (not batteries)

These are screenshot tools, not pass/fail batteries, so `verify:all` does not
run them:

- `verify-icon-ui.cjs` — captures HUD/inventory/crafting screenshots.
- `verify-weapon-poses.cjs` — captures first-person viewmodel poses.
- `perf-probe.cjs`, `fp-probe.cjs`, `ui-shots.cjs`, `world-map-shot.cjs` — probes and screenshots.
- `net-load.cjs` — multiplayer load test (`--bots N`), not a pass/fail battery.
- `item-sources-probe.mjs` — every recipe, meal and page ingredient with its sources, plus items nothing produces or consumes (`node --import ./server/resolve-ts.cjs tools/item-sources-probe.mjs`).
- `confluence-probe.cjs`, `confluence-net-probe.cjs` — the human-flow walk behind docs/CONFLUENCE-AUDIT.md: one screenshot and one JSON line of secondary effects per step, solo and online.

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
  historical shape; a new save field needs a fixture of its own. A protocol
  bump needs a dedicated-server fixture from the old build in
  `verify-save-migration`.
