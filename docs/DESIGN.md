# GRIT — Design

A Rust-style survival game for the browser. Three.js + Vite + TypeScript.
Realistic-leaning rendering (heightfield terrain, PBR CC0 textures from
Poly Haven, instanced vegetation, procedural trees), first-person, single
player for now.

The loop is Rust's: **spawn with nothing → gather → craft → base →
farm resources → better tools/weapons → expand into biomes.**

## The loop

1. **Spawn.** You have a rock. Trees and stone nodes are everywhere.
2. **Gather.** Chop trees (wood), mine stone, strip stumps, cut hemp
   (cloth), harvest bushes (food). Barrels, crates and ammo boxes on the
   map give early loot (metal fragments, scrap, ammo, food).
3. **Craft.** Stone hatchet and pickaxe unlock faster harvesting.
   Spear, campfire, torch, sleeping bag.
4. **Base.** Foundations, walls, roof, door. A campfire for warmth and
   light. A workbench (needs metal fragments) and a furnace (smelts
   metal ore → fragments).
5. **Farm.** Plant saplings (they grow into harvestable trees), grow
   hemp, mine metal nodes. Sustainable loops replace one-off loot.
6. **Progress.** Metal hatchet/pickaxe → machete → bow → pistol → rifle.
   Higher workbench levels unlock higher tiers.
7. **Survive.** Hunger, thirst, temperature (nights are cold), stamina.
   Day/night cycle. (PvP/raids: later.)

## Tiers and crafting levels

Crafting level is enforced: you can only craft a recipe at the level you
have, and higher levels require a **placed** workbench of that level
within reach **and** the tier's blueprint book (Blueprint research,
below). Loot can skip ahead (a crate can hand you a machete, or a whole
book), crafting cannot — the book is always the gate.

| Level | Unlocked by | Examples |
|---|---|---|
| 0 — Hands | always | rock, stone hatchet, stone pickaxe, spear, campfire, torch, sleeping bag, sapling, building items |
| 1 — Workbench 1 + Tier 1 book | placed WB1 (500 wood + 100 metal fragments) | metal hatchet, metal pickaxe, machete, combat knife, bow, pistol |
| 2 — Workbench 2 + Tier 2 book | placed WB2 (1000 wood + 1000 metal + 50 scrap) | fire axe, AK-47, rifle, Uzi |
| 3 — Workbench 3 + Tier 3 book | placed WB3 (2000 wood + 2000 metal + 100 scrap) | katana, battle axe, sledgehammer, Suomi KP, Luger, M16A2 |

### Blueprint research (roadmap 1.1)

The Rust 2026 "Printed and Polished" progression: a **Fragment → Page →
Book** research tree, one linear chain (Tier 1 → 2 → 3).

- **Fragment** — research material. Loot (barrels, crates, milcrates,
  ammo boxes) and higher-tier creatures (wolf, skeleton, dragon).
- **Page** — researched at any placed workbench: stand next to it, pay
  the fragment/material cost, wait out the page time. One page at a time;
  research pauses (no refund) when you walk away or open a menu.
  - Tier 1: 2 pages × 45 s, each costing 8 fragments + 200 wood.
  - Tier 2: 3 pages × 150 s, cost 20 fragment + 150 metal + 8 scrap. Requires the Tier 1 book.
  - Tier 3: 4 pages × 360 s, cost 40 fragment + 400 metal + 25 scrap + 2 DNA. Requires the Tier 2 book.
- **Book** — assemble the full page set at the tier's workbench. The book
  is a **permanent unlock** (saved separately from inventory): a lost
  book item never re-locks a tier. Finding a book in loot grants the
  unlock directly (skip-ahead).

Furnace (200 stone + 100 wood, level 0) smelts: metal ore → metal
fragment (1:1), sulfur ore → sulfur. Smelting requires standing near a
placed furnace.

## Items (v0.2)

### Resources
| Item | Source | Notes |
|---|---|---|
| Wood | trees, stumps, saplings | primary early resource |
| Stone | stone nodes, boulders | |
| Metal ore | metal nodes (gray rocks with veins) | smelted → fragments |
| Metal fragment | furnace, loot | building + tools |
| Scrap | loot (crates, barrels) | workbench 2+ |
| Cloth | hemp plants | |
| Sulfur | sulfur nodes, loot | |
| Food (canned) | loot, bushes | eat: +40 hunger |
| Ammo (9mm / 5.56) | loot, ammo boxes | |

### Tools
| Item | Tier | Harvests | Recipe |
|---|---|---|---|
| Rock | 0 | slow at everything | spawn item |
| Stone hatchet | 0 | wood ×3 | 200 wood + 100 stone |
| Metal hatchet | 1 | wood ×5 | 100 wood + 40 metal (WB1) |
| Stone pickaxe | 0 | stone ×3, ore ×2 | 200 wood + 100 stone |
| Metal pickaxe | 1 | stone ×5, ore ×4 | 100 wood + 40 metal (WB1) |
| Machete | 1 | hemp/bushes ×4 | 100 wood + 40 metal (WB1) |

### Weapons
| Item | Tier | Damage | Ammo | Recipe |
|---|---|---|---|---|
| Spear | 0 | 10 | — | 300 wood |
| Bow | 1 | 15 (arrow) | arrows | 300 wood + 300 cloth (WB1) |
| Pistol | 1 | 14 | 9mm | 1000 wood + 1000 metal + 400 cloth (WB1) |
| AK-47 | 2 | 26 | 7.62 | 1500 wood + 1500 metal + 400 cloth (WB2) |
| Rifle | 2 | 22 | 5.56 | 1500 wood + 1500 metal + 500 cloth (WB2) |
| Uzi | 2 | 10 | 9mm | 1200 wood + 1200 metal + 300 cloth (WB2) |
| Suomi KP | 3 | 12 | 9mm | 1800 wood + 1800 metal + 60 scrap (WB3) |
| Luger | 3 | 20 | 9mm | 600 wood + 900 metal + 30 scrap (WB3) |
| M16A2 | 3 | 24 | 5.56 | 1800 wood + 1800 metal + 50 scrap (WB3) |

Melee tiers: combat knife (1), fire axe (2), katana / battle axe /
sledgehammer (3). Shotgun and sniper are loot-only: the shotgun from
military crates and airdrops, the sniper from airdrops. Shotgun shells
come in ammo boxes, military crates and airdrops, and craft at WB2.

### Building (level 0)
Wood foundation (100 wood), wood wall (100 wood), wood roof (100 wood),
wood door (300 wood). Placed on a 1×1 grid snapped to the terrain.
Campfire (100 wood), workbench 1 (500 wood + 100 metal), furnace
(200 stone + 100 wood), sapling (10 wood + 1 cloth).

Build mode (`V`) places these straight from materials: no crafted item or
mallet is needed, and the selected piece is paid and placed on the spot. Each
piece can be built wood, stone or metal (keys 5–7), costing the same amount
of that material instead of wood. Materials scale durability (stone ×3,
metal ×5 HP) and resist damage differently: hand tools barely scratch stone
or metal, bullets are reduced by stone and metal, and explosives hit every
material hardest. There is no structural stability; anchors and support
rules decide what can be built where, and durability decides how long it
stands. Placed pieces keep their material in the save, and old saves load
as wood.

## Survival stats

- **Health** 100. Regens 1/s when hunger and thirst > 50.
- **Hunger** 100, drains ~1 per 30 s (2× while sprinting). At 0: −1 hp/s.
- **Thirst** 100, drains ~1 per 20 s. At 0: −1.5 hp/s. Drink with `R`
  while standing in water.
- **Temperature**: drifts toward 30° by day, 10° at night; 40° near a
  lit campfire. Below 20°: −0.5 hp/s (cold).
- **Stamina**: sprinting drains it; regenerates when resting.
- Death: respawn with your inventory (v0.2 is forgiving), at your newest
  placed sleeping bag, or at the world spawn when none is standing. Solo
  only for now: the dedicated server does not place sleeping bags.

## Creatures & enemies (non-human)

GRIT's signature layer, inspired by **No Man's Sky** (biome-specific
fauna, creature parts as crafting resources, a living world) and
**Star Citizen** (distinct alien-feeling species, regions with their own
ecosystems). The world has a fauna layer: enemies are creatures, not
just other players. Rust has no native fauna; this is what makes GRIT
its own game.

### Principles

- **Every biome has its own species** (NMS's core trick). Species are
  assigned to biomes by the same noise masks that assign the biomes, so a
  forest has wolves and bats, the desert has scavengers, the water has
  fish and piranhas, and monuments have skeleton guards.
- **Threat tiers match the travel curve.** Early-game creatures are weak
  so a new player is not crushed; apex predators guard the high-value
  zones (monuments, distant biomes), creating the risk/reward travel
  incentive that Rust gets from PvP.
- **Creatures are loot.** NMS-style creature parts feed crafting and
  research: meat, hide/fur, bone, and rare DNA/organs.
- **Deterministic and multiplayer-ready.** Creature spawns are a pure
  function of (chunk, seed) like everything else; they are simulated
  only inside the player's render distance (the same interest
  management multiplayer uses). The server owns them in Phase 2.

### Species roster (all CC0, Quaternius animated packs)

| Species | Biome | Threat | Behavior | Drops |
|---|---|---|---|---|
| Slime | grassland/forest | 1 | wanders, slow, weak | slime gel, little meat |
| Chicken / bird | grassland | 0 | passive, flees | feathers, egg, meat |
| Fish | water | 0 | passive | fish meat |
| Red fox | grassland | 2 | opportunistic; steals unattended loot | fur, meat |
| Bat | forest, night | 2 | swarms after dark, fast weak bites | fur, DNA (rare) |
| Piranha | water | 2 | attacks swimmers | fish meat |
| Eagle | rocky/mountain | 2 | scavenger; takes food left on the ground | feathers, meat |
| Wolf | forest/snow | 3 | packs of 2–5, hunt at night | fur, meat, bone |
| Skeleton | monuments/ruins | 3 | undead guard; aggressive in range | bone, scrap |
| Dragon | far biomes (apex) | 5 | territorial; guards the best zones | hide, bone, DNA (rare) |
| Cow / sheep / pig / horse / llama / zebra | grassland | 0–1 | passive livestock (Phase 1.4) | milk, wool, meat, hide |

Assets: `quaternius-animated-monsters` (bat, dragon, skeleton, slime),
`quaternius-animated-animals-vol2` (cat, dog, eagle, piranha, wolf),
`quaternius-5-low-poly-animals` (bird, chick, fish, red fox, whale),
`quaternius-farm-animals` (cow, horse, llama, pig, pug, sheep, zebra) —
all CC0, shipped as FBX **with animations** (idle/walk/attack). Pipeline:
convert to GLB with animations via Blender (headless) for the asset
pipeline; three.js FBXLoader is the fallback if Blender is not installed.

### AI

- One decision layer for solo and server (`src/game/creatureBrain.ts`).
  Design goal: predators are readable and escapable. A suspicion meter
  fills, then `idle/patrol → alert (stop, face, bark) → stalk (pack
  hunters circle in, growling) → pursue (a straight run) → attack (windup,
  strike at the midpoint) → search the last known spot → return home`.
  Passive species go `alert → flee`; a badly hurt predator flees too.
- **Seeing is not attacking** (sight vs aggro, as in Veloren). A wolf sees
  30 m in daylight (75% against a still player, 130% against a sprinting
  one, 115% at night) but only commits inside 16 m; further out it
  watches, barks and growls, and the player can back away.
- **Suspicion takes time:** the meter fills in 0.5 s point blank and
  1.5 s at the edge of sight, through a field of view and a line of sight
  (terrain, trees, rocks and walls block it). A short "feel" radius works
  in any direction, but not through a wall.
- **Hearing** needs no sight line: footsteps (walk 4 m, sprint 12 m),
  harvesting 22 m, melee 10 m, gunshots 50 m, scaled per species. A noise
  gives a position to investigate, never certainty. Bows are quiet and
  the blowpipe silent.
- **Escape and forgiveness:** a hunt ends when the player gets 40 m away,
  when it has been out of sight for 4 s and a short search finds nothing,
  past a leash from home, or after a patience timer. A wolf that gave up
  will not start a new hunt for 15 s unless it is hit.
- **Fire:** wolves, foxes, cats and bats will not hunt a player standing by
  a lit campfire or holding a torch; they circle outside the firelight and
  back off from any flame within 6 m.
- **Walls:** creatures cannot walk through placed structures and nothing
  bites without a clear line, so a walled-in player is safe.
- **Pack behavior:** wolves spawn and hunt as a pack. The first to commit
  howls; at most two mates within 40 m answer, without seeing the player.
  Bats swarm.
- **Attacks read:** species whose GLB only has a walk cycle as "attack"
  (wolf) stand in their idle pose, coil back during the windup and lunge
  out at the strike; the lunge is presentation only and never drifts the
  body.
- **Night:** wolves see further (115%) and keep hunting; diurnal prey and
  hunters see less (45%). A calm pack 25-90 m out howls now and then.
- **Player feedback:** positional (HRTF) barks, growls (watching, stalking
  and chasing), howls, snarls, yelps and whines, synthesized per species; a detection indicator around
  the crosshair (filling while a creature decides, `?` when alerted, `!`
  while hunting) and a DETECTED call-out when a hunt starts.
- **Day/night activity:** each species has an activity curve (bats and
  wolves peak at night, eagles by day).
- **Damage:** melee and ranged hit creatures; they drop loot on death
  (ground pickup, same as other drops).
- **Performance:** creatures are chunk-scoped entities; only creatures in
  the player's `RENDER_DIST` chunks are simulated. Instanced rendering
  where possible; animated creatures are individual meshes (small
  per-chunk counts).

### New resources

| Resource | Source | Use |
|---|---|---|
| Meat (raw) | all fauna | cook at campfire/furnace → food |
| Hide / fur | wolves, foxes, dragon, livestock | armor (WB2+), crafting |
| Bone | wolves, skeletons, dragon | tier-0 tools (bone spear/knife) |
| Slime gel | slimes | adhesive in crafting |
| DNA / organ | bats, dragon (rare) | blueprint research (1.1), high-tier crafting |

DNA ties the creature layer into progression: researching higher
blueprint tiers consumes fragments **and** DNA, so hunting is a
progression activity, not just survival.

## World

- Heightfield terrain: seeded fBm hills + mountain mask + ridged detail,
  continuous (no block steps). Water level at y=12.
- **Biomes** (low-frequency noise + elevation): grassland, forest,
  desert (sand), snow (high elevation), rocky (steep). Terrain texture
  blends per-vertex from a runtime atlas of Poly Haven 1K textures;
  steep slopes take rock.
- **Vegetation** is deterministic per chunk (hash of chunk coords +
  seed): procedural low-poly trees (oak blobs / pine cones, bark + leaf
  textures), instanced grass, shrubs, ferns, hemp, stumps, stone nodes,
  metal nodes, boulders, and roadside loot (barrels, crates, ammo
  boxes) placed by a road/monument noise mask.
- Everything is a pure function of (coords, seed): chunks stream in and
  out around the player like in v0.1.
- Placed objects (buildings, workbenches, saplings) persist in
  `localStorage` with inventory and stats (`?fresh=1` resets).

### Monuments & airdrops (roadmap 1.5)

- **Monuments** sit on a 512 m cell grid: 55% of cells hold one (airdrop
  pad, oil rig or space center). Each flattens a flat pad into the
  heightfield (smooth blend ring) and stamps a deterministic compound:
  fence rings, tents, campfires and workbenches around barrels, crates,
  military crates and ammo boxes. Vegetation stays off the plaza.
- **Guaranteed loot scales with distance from spawn** (tier 1–3, +1 per
  400 m): monument containers add fragments and ammo (more per tier),
  metal fragments from tier 2, scrap at tier 3, and a chance at that
  tier's blueprint page or a whole book.
- **Airdrops** drop every 6 minutes 60–100 m from the player, marked by
  a pulsing red beacon. They pay military-grade loot with two weighted
  rolls plus rare pages/books. Unlooted drops despawn after 5 minutes.

### Power grid (roadmap 1.3)

Placed stations are power nodes; **Wire** (WB1) links two nodes into one
grid (12 m per link, one wire per link, right-click node A then B).

| Node | Role |
|---|---|
| Generator | source: 10 kW while fuelled with wood |
| Battery | storage: holds 1000 kJ, charges from surplus, covers deficits |
| Recycler | consumer: 5 kW |
| Furnace | consumer: 4 kW |
| Workbench 1/2/3 | consumer: 1/2/3 kW |

Every tick each grid balances supply against demand: batteries charge
from the surplus and discharge into a deficit; any remaining shortfall
browns the grid out (every consumer gets the same fraction of its draw).
Powered structures get real benefits: the recycler runs without its own
fuel at a faster interval (3 s vs 5 s), the furnace smelts double, and
research at a workbench runs at 2× page speed. Battery charge and wire
links persist in the save.

## Controls

| Key | Action |
|---|---|
| WASD / mouse | move / look |
| Space / Shift | jump / sprint |
| Left click (hold) | harvest the node you're aiming at |
| Right click | place the selected building item or build-mode piece |
| V | toggle build mode (1–4 piece, 5–7 material, wheel cycles) |
| 1–8 | hotbar |
| Q | crafting menu |
| Tab | inventory |
| E | eat selected food |
| R | drink (in water) |
| F | toggle fly (debug) |
| Esc | release mouse |

URL params: `?seed=123`, `?time=14` (hour), `?menu=0` (skip overlay),
`?gender=m|f`, `?fresh=1` (wipe save).

## Rendering

- Terrain: 64 m chunks, 32×32 segment heightfield mesh, per-vertex
  texture-atlas UVs + tint, normals from the height function.
- Vegetation: `InstancedMesh` per chunk per type; trees are procedural
  (cylinder trunk + icosahedron/cone canopy) with Poly Haven bark/leaf
  textures.
- Props: Poly Haven 1K glTF models (rock, boulder, barrel, crates,
  ammo box, grass clumps, shrub, hemp, fern, stump) loaded with
  GLTFLoader, instanced.
- Character: procedural white humanoid (male/female), first-person
  visible arms + held item (procedural low-poly tools/weapons).
- Day/night: existing v0.1 cycle (sun + ambient + sky/fog color).

## Assets

All CC0 1.0 from Poly Haven (no credit required). Downloaded by
`tools/download-assets.py` into `public/assets/` (re-runnable, skips
existing files). 11 terrain texture pairs (1K JPG diffuse + normal) and
13 glTF models. Trees and the character are procedural because Poly
Haven's tree models are 60–900 MB.

## Not in v0.2 (next)

- Animals (deer, chickens, wolves) and predators
- PvP / other players, raiding, decay & upkeep
- Armor, pain, bleeding, radiation
- Save to server, wipe cycle
