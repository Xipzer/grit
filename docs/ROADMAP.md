# GRIT — Roadmap

North star: **parity with the confluence of Rust / ARK / The Forest**, then
our own direction heavily inspired by the **latest Rust (2026)** — with the
creature/ecosystem layer of **No Man's Sky** and **Star Citizen**: every
biome has its own non-human fauna, creatures are loot, and the world feels
alive independent of other players. Single server, up to **128 players**,
browser-based, no install.

Everything below builds on the v0.2 foundation: deterministic
pure-function-of-(coords, seed) world gen, heightfield terrain, instanced
vegetation, tiered crafting with enforced progression, survival stats, and
a Rust-style HUD.

---

## Phase 1 — Rust 2026 parity (single-player first)

The 2026 Rust content pillars, mapped to GRIT. Each is a self-contained
slice that ships playable.

### 1.1 Blueprint-tier tech tree (the "Printed and Polished" rework)
Rust's 2026 progression is driven by **blueprint tiers**, not just
workbench levels. Adopt the three-tier blueprint chain:

- **Fragment → Page → Book.** Crafting a higher-tier item consumes a
  *blueprint page*; researching the page consumes *fragments*; the page
  unlocks the *book* entry that gates the tier.
- Replace the flat workbench level gate with a **blueprint tree**:
  each weapon/tool tier needs its blueprint researched (time + materials),
  and blueprints drop from monuments/loot (loot can skip ahead, crafting
  cannot — the existing rule, now expressed as blueprints).
- New weapons to match: **Uzi (9mm)**, M16A2-class rifle, and the tier
  chain spear → bow → pistol → SMG → rifle → shotgun → sniper.
- **Why:** this is the single biggest 2026 change and it reshapes the
  whole progression loop. It reuses the existing tier system; we're adding
  a research layer on top.

**Status (v0.45–v0.49, done):** fragment/page/book data model, workbench
research mechanic (pause/resume, HUD indicator), book-gated crafting,
loot drops + book skip-ahead, and the Uzi (tier 2) + M16A2 (tier 3) with
procedural viewmodels. The shotgun and sniper are loot-only (military
crates and airdrops); monument drops arrive with 1.5.

### 1.2 Base upkeep & decay (the "Breach and Clear" scaling)
- Placed buildings **decay** over time; repair with wood/metal. Decay rate
  scales with base size (bigger base = more upkeep), so sprawling bases are
  a real commitment.
- **Monument blockers / upkeep:** certain structures (generator, recycler)
  need periodic fuel to stay active.
- **Why:** gives raiding a reason (destroy upkeep sources) and makes bases
  feel alive.

**Status (v0.58, done):** all placed structures decay, faster as the base
grows (capped 6x); right-click repairs with wood or metal fragments;
generators burn wood to halve nearby decay; recyclers turn scrap into
fragments while fuelled; `tools/verify-upkeep.cjs`.

### 1.3 Power grid (the "Power Trip" update)
- **Generator** (fuel → AC power), **battery** (storage), **wiring**
  (connects nodes), and powered structures: **recycler** (items →
  fragments), **furnace** (faster when powered), **workbench** (unlocks
  when powered).
- A per-base power graph: nodes + edges, power flows from generators
  through wiring to consumers. Overdraw = brownout (structures go offline).
- **Why:** power is a core Rust loop and a natural multiplayer sink.

**Status (v0.63–v0.65, done):** wire-linked power grids with generators
(10 kW), batteries (1000 kJ storage), brownout sharing, powered recycler /
furnace / workbench effects, and `tools/verify-power.cjs`.

### 1.4 Livestock & farming (the "Livestock" update)
- **Cows** (milk → food, hide → leather) and **sheep** (wool → cloth,
  meat). Animals spawn in grassland/forest, wander, and can be bred.
- **Milk** is a new food/drink with its own stat effects.
- **Farming:** crop plots (wheat, hemp) that grow over time and are
  harvested repeatedly — sustainable resource loops replace one-off loot.
- **Why:** a sustainable mid-game economy, and a reason to defend a base.

**Status (v0.59, done):** crop plots plant wheat/hemp seeds, grow on the
world clock and regrow after each harvest; cow/sheep pens produce
milk/wool while fed and breed up to 4 animals; milk restores thirst,
hunger and health; `tools/verify-farming.cjs`.

### 1.5 Monuments with guaranteed loot
- Procedural **monuments** (airdrop pads, oil rigs, space centers) placed
  by the existing road/monument noise mask, each with a **guaranteed loot
  table** scaled by distance from spawn (farther = better).
- **Airdrops:** periodic supply drops with a beacon; high-risk, high-reward.
- **Why:** gives the map structure and a reason to travel.

**Status (v0.54–v0.57, done):** monuments on a 512 m grid with flattened
pads and stamped compounds, bonus loot scaled by tier (1–3 by distance),
beacon-marked airdrops every 6 min, and `tools/verify-monuments.cjs`.
Monument guard creatures arrive with the fauna expansion.

### 1.6 Fauna layer — biome creatures (NMS / Star Citizen)
GRIT's signature layer, detailed in DESIGN.md §Creatures. Every biome has
its own species assigned by the biome noise masks; threat tiers match the
travel curve; creatures drop parts (meat, hide, bone, slime gel, DNA) that
feed crafting and blueprint research (1.1).

- **Species roster (all CC0, Quaternius animated packs, FBX with
  animations):** slime, bird, fish, red fox, bat, piranha, eagle, wolf,
  skeleton, dragon (apex), plus farm animals (cow, sheep, pig, horse,
  llama, zebra) shared with 1.4.
- **AI:** per-creature state machine (idle/wander → alert → pursue →
  attack → flee → rest), sight/hearing senses (gunshots draw predators),
  pack behavior (wolves), day/night activity curves.
- **Pipeline:** FBX → GLB conversion via headless Blender (install) or
  three.js FBXLoader fallback; creatures are chunk-scoped entities
  simulated only inside `RENDER_DIST` — the same interest management the
  multiplayer phase uses.
- **Why:** a living world with non-human enemies is what makes GRIT its
  own game, and the AI/entity layer is reused by livestock (1.4) and
  multiplayer (2.x).

**Status (done, verified in verify-all):** 22 species across the biome
roster (the 10 core + farm animals + extras), state-machine AI with
sight/hearing senses, pack behavior, day/night activity, and DNA drops
feeding blueprint research. Covered by `tools/creature-test.cjs`.

### 1.7 Jungle biome
- A **jungle biome** (dense vegetation, darker light, humidity) with its
  own flora and fauna (jungle species join the 1.6 roster) and new tools:
  **boomerang**, **blowpipe** (silent ranged).
- **Why:** biome diversity + a predator threat is a signature Rust/ARK
  feature and tests the instancing/vegetation pipeline at higher density.

**Status (v0.60, done):** humidity-masked jungle biome with denser
trees/undergrowth/ferns, canopy shade and closed-in fog, jungle fauna
entries, and the boomerang + silent blowpipe (darts); `tools/verify-jungle.cjs`.
v0.63: the jungle is now one Valheim-style zone on the finite island (a
sector of the main island's lowland ring facing away from the fragment
bays) instead of scattered patches; see docs/WORLD.md.

---

## Phase 2 — Multiplayer (128 players, one server)

The hard goal: **128 players on a single server, local play, no issues.**
The architecture is designed so the existing deterministic world gen and
client-side simulation become the foundation, not a rewrite.

**Status (merged to master, v0.62):** 2.1–2.4 core delivered and
merged: isomorphic sim core (shared world gen + movement),
authoritative Node WebSocket server at 20 Hz, client prediction +
reconciliation, interpolation, chunk-grid interest management, PvP deaths
and respawns, building/raiding damage, clans, wipe, and a 128-bot load
harness. Measured: 128 bots at 20 Hz, tick p95 6.8 ms spread / 9.6 ms
stacked (50 ms budget), input-to-ack p95 53 ms. Protocol in
`docs/NETWORKING.md`.

**Status (multiplayer branch, after v0.62):** WorldDef boundary (spawn and
bounds from the finite island), protocol v3 with 12-byte relative entity
records (stacked bandwidth 56 → 31 KB/s per client), allocation-free
snapshot encoder, budgeted chunk pregeneration, lag-compensated hitscan
(250 ms cap), death loot bags, server-side recipe payment on build, and
world persistence across restarts. Fixed on the way: the server could not
boot on master (Vite-style imports in shared modules; now a Node load hook)
and actions arriving between ticks lost their ack/chat events. Measured on
the island world: 128 bots, tick p95 18.7 ms spread / 11.7 ms stacked, ack
p95 ≤ 58 ms. Remaining: region sharding, creatures and the full
inventory/crafting UI under server authority.

### 2.1 Server-authoritative simulation
- A **server** (Node.js + a shared simulation core) owns the source of
  truth: player positions, inventories, placed objects, resource nodes,
  animals, and the day/night clock.
- The simulation core is **isomorphic TypeScript**: the same
  `World`/`Player`/`Survival`/`Inventory` modules run on the server (headless,
  no rendering) and the client (with rendering). World gen is already a
  pure function of (coords, seed), so the server and every client agree on
  terrain/vegetation without syncing it.
- The server ticks at a fixed rate (e.g. 20 Hz) and applies input commands
  (move, harvest, place, craft, shoot) authoritatively.

### 2.2 Networking
- **WebSocket** transport (one socket per client) with a compact binary
  protocol (structured-clone or a flat binary schema).
- **Client-side prediction + server reconciliation** for movement: the
  client simulates its own player immediately and reconciles against server
  snapshots, so local play feels instant.
- **Interest management:** each client only receives entities within its
  render distance (the existing `RENDER_DIST` chunk radius). The server
  partitions the world into cells and routes each entity's updates only to
  interested clients. This is what makes 128 players feasible — a player
  only sees/simulates their local neighborhood.
- **Entity interpolation:** remote players/animals are interpolated between
  server snapshots (render at the last two known states, extrapolate
  briefly) to hide network jitter.
- **Reliability split:** movement is unreliable (latest-wins); inventory,
  crafting, building, and damage are reliable (ordered, acked).

### 2.3 Scaling to 128
- **Interest management** (above) bounds per-client bandwidth and
  per-tick entity count.
- **Chunked authority:** the server can shard simulation by region if a
  single process becomes the bottleneck (each region simulated by a worker,
  with boundary handoff). The deterministic world gen makes regions
  independent.
- **Snapshot compression:** delta-encode entity snapshots (only changed
  fields), quantize positions, and batch per-cell.
- **Target:** 128 concurrent players at 20 Hz with < 100 ms effective
  latency for local play.

### 2.4 PvP, raiding & economy
- **PvP:** damage, knockback, death → drop inventory (or keep it, per
  server setting). Respawn at spawn.
- **Raiding:** destroy bases, loot containers, fight defenders. Upkeep/decay
  (1.2) gives raiding targets.
- **Clans & shops** (the "Common Ground" update): player groups with shared
  storage, and player-run shops (trade posts) at bases.
- **Wipe cycle:** periodic server resets (the Rust "wipe") with a fresh
  seed, so the economy restarts.

---

## Phase 3 — Polish & unique direction

- **Armor, pain, bleeding, radiation** (the full Rust survival stat set).
  Bleeding is playable: a creature hit of 10 HP or more starts a single
  wound (0.5 HP/s). The HP readout shows **BLEEDING**. Hand-craft a cloth
  bandage (4 cloth), equip it and press E to stop the loss. Respawn clears it.
  The hide vest costs 4 hide and 8 cloth to hand-craft. Select it and press E
  to wear or remove it; protection persists when switching tools. It blocks
  1 HP per full 4 points of creature damage. The 10 HP bleeding threshold
  uses the remaining damage; equipping a vest cannot stop an existing wound.
  Radiation at the space centre builds at 2 dose/s (maximum 40), reducing
  maximum stamina by the same amount. Leave the pad to shed 4 dose/s.
  The stamina row warns while dose remains; radiation causes no HP damage.
- **Vehicles** (the "Naval Update"): boats, then land vehicles; deep-sea
  areas.
- **Sound:** ambient biome audio, weapon/impact SFX, wind.
- **Performance:** GPU instancing for all vegetation, frustum culling,
  adaptive render distance, texture atlases for props.
- **Our own twist:** a signature mechanic that isn't in Rust (to be
  designed once the parity loop is solid — candidate: a **reputation/
  faction** system where how you treat other players and the world shapes
  what the world gives back).

---

## Sequencing

1. **1.1 Blueprint tech tree** (reshapes progression; highest leverage)
2. **1.5 Monuments + airdrops** (map structure; enables loot scaling)
3. **1.2 Upkeep/decay** (base commitment; enables raiding)
4. **2.1–2.3 Multiplayer core** (server sim + networking + interest mgmt)
5. **1.3 Power grid** (multiplayer sink)
6. **1.6 Fauna layer** (creature AI + entity layer; DNA feeds blueprints)
7. **1.4 Livestock/farming** (sustainable economy; reuses the 1.6 AI layer)
8. **1.7 Jungle biome** (world density + threat)
9. **2.4 PvP/raiding/clans** (on top of the multiplayer core)
10. **Phase 3** polish + unique direction

Each phase ships playable and is verified with headless screenshots and,
for multiplayer, a local 2–4 client test harness.
