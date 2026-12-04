# GRIT — Roadmap

North star: **parity with the confluence of Rust / ARK / The Forest**, then
our own direction heavily inspired by the **latest Rust (2026)**. Single
server, up to **128 players**, browser-based, no install.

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

### 1.2 Base upkeep & decay (the "Breach and Clear" scaling)
- Placed buildings **decay** over time; repair with wood/metal. Decay rate
  scales with base size (bigger base = more upkeep), so sprawling bases are
  a real commitment.
- **Monument blockers / upkeep:** certain structures (generator, recycler)
  need periodic fuel to stay active.
- **Why:** gives raiding a reason (destroy upkeep sources) and makes bases
  feel alive.

### 1.3 Power grid (the "Power Trip" update)
- **Generator** (fuel → AC power), **battery** (storage), **wiring**
  (connects nodes), and powered structures: **recycler** (items →
  fragments), **furnace** (faster when powered), **workbench** (unlocks
  when powered).
- A per-base power graph: nodes + edges, power flows from generators
  through wiring to consumers. Overdraw = brownout (structures go offline).
- **Why:** power is a core Rust loop and a natural multiplayer sink.

### 1.4 Livestock & farming (the "Livestock" update)
- **Cows** (milk → food, hide → leather) and **sheep** (wool → cloth,
  meat). Animals spawn in grassland/forest, wander, and can be bred.
- **Milk** is a new food/drink with its own stat effects.
- **Farming:** crop plots (wheat, hemp) that grow over time and are
  harvested repeatedly — sustainable resource loops replace one-off loot.
- **Why:** a sustainable mid-game economy, and a reason to defend a base.

### 1.5 Monuments with guaranteed loot
- Procedural **monuments** (airdrop pads, oil rigs, space centers) placed
  by the existing road/monument noise mask, each with a **guaranteed loot
  table** scaled by distance from spawn (farther = better).
- **Airdrops:** periodic supply drops with a beacon; high-risk, high-reward.
- **Why:** gives the map structure and a reason to travel.

### 1.6 Jungle biome & predators
- A **jungle biome** (dense vegetation, darker light, humidity) with
  **predators** (tiger-class big cat, crocodile in water) and new flora.
- New tools: **boomerang**, **blowpipe** (silent ranged).
- **Why:** biome diversity + a predator threat is a signature Rust/ARK
  feature and tests the instancing/vegetation pipeline at higher density.

### 1.7 Animals & predators (general)
- **Deer, chickens, wolves** (passive/aggressive), with simple AI
  (wander, flee, hunt). Wolves pack and hunt at night.
- **Why:** a living world, and the AI layer is reused by livestock.

---

## Phase 2 — Multiplayer (128 players, one server)

The hard goal: **128 players on a single server, local play, no issues.**
The architecture is designed so the existing deterministic world gen and
client-side simulation become the foundation, not a rewrite.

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
6. **1.4 Livestock/farming** (sustainable economy)
7. **1.6 Jungle + predators**, **1.7 Animals** (world density + threat)
8. **2.4 PvP/raiding/clans** (on top of the multiplayer core)
9. **Phase 3** polish + unique direction

Each phase ships playable and is verified with headless screenshots and,
for multiplayer, a local 2–4 client test harness.
