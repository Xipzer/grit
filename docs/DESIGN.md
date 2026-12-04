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
within reach. Loot can skip ahead (a crate can hand you a machete),
crafting cannot.

| Level | Unlocked by | Examples |
|---|---|---|
| 0 — Hands | always | rock, stone hatchet, stone pickaxe, spear, campfire, torch, sleeping bag, sapling, building items |
| 1 — Workbench 1 | placed WB1 (500 wood + 100 metal fragments) | metal hatchet, metal pickaxe, machete, bow, pistol |
| 2 — Workbench 2 | placed WB2 (1000 wood + 1000 metal + 50 scrap) | rifle, shotgun, armor vest |
| 3 — Workbench 3 | placed WB3 (2000 wood + 2000 metal + 100 scrap) | SMG, sniper, armor plates |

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
| Rifle | 2 | 22 | 5.56 | 1500 wood + 1500 metal + 500 cloth (WB2) |

### Building (level 0)
Wood foundation (100 wood), wood wall (100 wood), wood roof (100 wood),
wood door (300 wood). Placed on a 1×1 grid snapped to the terrain.
Campfire (100 wood), workbench 1 (500 wood + 100 metal), furnace
(200 stone + 100 wood), sapling (10 wood + 1 cloth).

## Survival stats

- **Health** 100. Regens 1/s when hunger and thirst > 50.
- **Hunger** 100, drains ~1 per 30 s (2× while sprinting). At 0: −1 hp/s.
- **Thirst** 100, drains ~1 per 20 s. At 0: −1.5 hp/s. Drink with `R`
  while standing in water.
- **Temperature**: drifts toward 30° by day, 10° at night; 40° near a
  lit campfire. Below 20°: −0.5 hp/s (cold).
- **Stamina**: sprinting drains it; regenerates when resting.
- Death: respawn at spawn with your inventory (v0.2 is forgiving).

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

## Controls

| Key | Action |
|---|---|
| WASD / mouse | move / look |
| Space / Shift | jump / sprint |
| Left click (hold) | harvest the node you're aiming at |
| Right click | place selected building item |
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
- Biome monuments with guaranteed loot
- Armor, pain, bleeding, radiation
- Save to server, wipe cycle
