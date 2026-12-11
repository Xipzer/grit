# GRIT — World model

GRIT is a **finite island world**, not an infinite plane. Everything the
world contains is a pure function of `(x, z, seed)` plus a `WorldDef`
generated once per seed, so the client and a server derive identical
worlds (the isomorphic-sim requirement for multiplayer).

Source of truth: `src/world/worldgen.ts`.

## WorldDef

```ts
interface WorldDef {
  seed: number;
  extent: number;                 // half-size, metres (9500)
  islands: IslandDef[];           // main + 2-4 broken-off fragments
  monuments: MonumentDef[];       // one per fragment + a main starter pad
  spawn: { x: number; z: number }; // preferred spawn (height from terrain)
  oceanFloor: number;             // -8
}
```

`generateWorld(seed)` is pure and DOM-free. `worldFor(seed)` caches the
result. `src/world/terrain.ts` imports it; nothing in `worldgen.ts` touches
the DOM, so the multiplayer lane can run it on a server.

## One island, broken apart

The world is not a primary island with unrelated satellites. A single
large **parent island** is generated first (nominal radius 2300 m, ~4.6 km
across), then **2-4 bites** are taken out of its coast. Each fragment is a
much larger disc of the parent land (1000-2250 m radius, variable) centred on
its bite, translated just offshore by `socket + fragment + gap`. The main
island keeps the matching bay and each fragment carries the parent
coastline and terrain style.

- **Main island**: the parent minus every socket.
- **2-4 fragments**: 1000-2250 m land radius (some almost main-island size,
  some much smaller), sitting just off their bays.
- Each fragment hosts one monument (`oil_rig`, `space_center` or
  `airdrop_pad`); the main island has a starter airdrop pad at half radius.
- **World extent**: ±9500 m. Every piece fits inside it. Beyond it is open
  ocean in every direction.

### Land mask

The parent coastline is a circle of radius

```
r(angle) = 2300 * (1 + (fbm - 0.5) * 0.30)      // ±15%
```

where the fBm is sampled on the unit circle (so the coastline is continuous
all the way round). The mask ramps from 1 to 0 across a 160 m coastline band:

```
mask = 1 - smoothstep(r - 80, r + 80, distance)
```

A socket is a disc of noisy radius (`±22%`) around its centre, breaching
the coast so it reads as a bay. The main mask is the parent mask multiplied
by `(1 - socket)` for every fragment; a fragment's mask is the parent mask
times a larger disc around the socket, evaluated in parent space and
translated to its world position. The combined mask is the
maximum over pieces. Outside the bounding ring no coastline noise is
evaluated, so open ocean is cheap.

### Height

`baseHeight(x, z, seed)` in `terrain.ts`:

1. Compute the normal fBm hills, ridged detail and fine detail.
2. Add the mountain mask **multiplied by an inland factor**
   (`smoothstep(0.62R, 0.34R, distance from centre)`), so mountains only
   rise in the central third of the main island.
3. Clamp inland ground to just above the waterline
   (`WATER_LEVEL + 1.6`) so inland lows are never underwater.
4. Carve **rivers and lakes** (`src/world/hydro.ts`) below the waterline:
   rivers follow the zero contour of a low-frequency field, lakes are broad
   basins where another field is high. The ocean plane fills the result.
5. Blend to the deep ocean floor (`-8` plus gentle relief) by the land
   mask, biased toward land: `t = land²(3-2·land)`.

The result is a natural beach where the blend crosses `WATER_LEVEL = 12`,
then deep water. No land ever exists outside the mask.

### Biomes

`biomeAt` combines elevation, coarse slope and low-frequency masks into
`grass`, `forest`, `desert`, `snow` and `rock`. The parent island is large
enough that all five appear, and rivers/lakes add wet lowland variation.

Fragments also carry a **biome theme** (`desert`, `snow` or `forest`):
`themeWeightAt` is strong across a themed fragment and fades around the
matching bay on the main island, so the coast near a desert island turns
arid too. The boundary is dithered with fBm so the transition is organic
rather than a clean arc. When there are at least two fragments, one is
desert and one is snow by construction.

**Jungle zone (roadmap 1.7).** The main island carries one Valheim-style
jungle zone instead of scattered patches. `jungleZoneAngle(seed)` picks
the bearing farthest from every fragment bay (so it never meets a themed
coast), and `jungleZoneAt(x, z, seed)` is a sector of
`±JUNGLE_HALF_ANGLE` (0.75 rad) across the radial band
`JUNGLE_R_IN..JUNGLE_R_OUT` (0.42R to 1.1R: mountain foothills out to the
beach). `biomeAt` returns `jungle` inside it on dry lowland
(`WATER_LEVEL < h < 34`, slope < 0.7), dithered at the edge by
`humidityAt`. Themes, snow and rock still win; fragments and ocean are
never jungle. Typically 12-16% of main-island land.

### Spawn

`pickSpawn` scans the main island near the centre and scores candidates by
low ground, low mountain-mask value, close-in distance and a gentle land
gradient. `World.findSpawn()` resolves the y from the terrain, validates
height/slope, and falls back to a nearby scan if needed.

## Chunks

Streaming is unchanged: `CHUNK = 64`, `SEG = 32`, `RENDER_DIST = 4`
chunks. A chunk that is entirely ocean (land mask < 0.02 at its sample
points) still renders its terrain mesh (the sea floor) but generates no
objects, trees, grass or decoration. Chunks near or on an island generate
normally.

## Monuments

Generation-2 solo islands have one offshore survey buoy. Look for the orange
spar with a white stripe and flag. Stop alongside, press E to leave the skiff,
and follow its line down to the survey cache. Open it for salvage including
8 blueprint fragments and 5 scrap. A piranha patrols the cache, so bring a
weapon. Hold Space to swim up and E to reboard.
Items that do not fit stay in the cache, including after reload.

`monumentSites(seed)` maps the WorldDef monuments to `MonumentSite`s.
`monumentSiteAt(x, z, seed)` searches them (there are only a handful).
Pads flatten the heightfield inside their radius and blend back over 10 m.
Loot tier rises with distance from the origin, so the satellite monuments
pay the best loot.

### Space-centre rad-town encounter

On generation 2 islands three roofed annexes surround the original plaza.
The seed picks lots, entrance handedness and cache sockets. Each has two
containers drawn from ordinary loot tables. Look in receiving for a bandage,
the service depot for scrap, or the partitioned security archive for research
fragments. A wolf and a skeleton spawn near the higher-value entrances using
the streamed fauna system. The space-centre radiation field (2 dose/s)
covers all three. The oil rig carries its own hotter field (4 dose/s): dose
lowers max stamina and recovers at 4/s once the player is clear.

## Building anchors (Part B)

Source: `src/world/building.ts`. Structures live at `(cell, level)` plus an
`edge` for walls and doors:

| Piece | Anchor |
|---|---|
| Foundation | ground cell at level 0; stacked at level N+1 on a level-N foundation |
| Wall / door | a cell edge; level 0 on the ground, or level N on a level-N foundation |
| Roof | level N+1 on top of a level-N wall (or a foundation that already has walls) |

One level is one storey (`STOREY = 2 m`), so a stacked foundation sits a
storey above the one below it and a roof caps the walls under it. The cell
key gains the level and edge (`x:z:level:edge`); level-0 full-cell pieces
keep the legacy `x:z` key so old saves load.

A floor has one Y. The first foundation of a floor sets it: aiming up can
raise it by at most `MAX_FOUNDATION_RAISE` (1.5 m), and the base is clamped to
the ground under its footprint so it never floats over the whole cell. Every
foundation attached to that structure snaps to the same floor Y instead of
the local terrain, and an attached foundation that would hang detached from
the ground (`Would float`) or rise more than one piece height (`Too high`) is
refused. Walls, doors and roofs then share that floor level.

The placement ghost reuses the real structure mesh (transparent, green when
valid, red when invalid) at the resolved anchor. Anchoring comes from the
raycast hit: a top face stacks, a side face picks that edge, and the player's
direction picks the edge when aiming at a foundation top.

Ground-cell deployables (campfire, workbench, generator, crop plot, ...)
can be mounted on a foundation top: they inherit the foundation floor Y so
they sit flush, share the cell under an `x:z:mount:level:type` key (so a fire
and a bench can share one floor), save and restore like any placed piece, and
a foundation takes its mounts with it when it is destroyed.

The Rust economy is unchanged: one item per placement, `PLACED_HP`, decay
(`upkeep.ts`), tier gating, and the 8 m build range. Foundations cannot be
placed in water (ground must be at least `WATER_LEVEL + 0.5`). Right-click
stays the placement input; E keeps its service actions.

## Main-menu backdrop

The title screen renders the real world behind the menu (`src/game/MenuScene.ts`):
a looping flyover camera over the island, chunk streaming, the full
day/night cycle and the weather system, all advancing faster than gameplay
so the scene visibly changes while you choose a mode. The HUD is hidden and
the overlay is translucent; pressing Play tears the menu scene down and
starts the Game on the same seed.

## Coasts, beaches and connectivity

The coastline blends over a wide band and flattens into a beach shelf, so
islands rise out of the sea gradually instead of ending in cliffs. Sand
texture follows the shore band, and vegetation stays off the sand. Every
fragment is connected to the main island by a walkable sandbar across its
bay gap, so no island is unreachable on foot. Terrain uses matching normal
maps for real surface relief.

## Terrain and props (realistic assets)

Terrain is splat-mapped from eight Poly Haven ground textures (CC0) packed
into 2D array textures (`public/assets/terrain`, fetched by
`tools/fetch-terrain-textures.py`): grass, forest floor, mud, rock, gravel,
sand, snow and dry grass. Each vertex carries eight weights from biome,
slope, shore and altitude rules (`splatWeights` in `meshing.ts`). The shader
samples in world space at two rotated scales (no tiling grid, no seams),
uses triplanar projection on rock, and applies the matching normal maps.
The sampling position is domain-warped by low-frequency noise and a sine
ripple, and a broad colour drift is layered on top, so no tile period is
readable at walking distance even on a flat pad or a wide beach. Steep faces
switch the fine projection to the plane facing the viewer: cliffs get
triplanar rock normals, warped strata banding, crevice darkening and a
per-biome rock tint instead of vertically stretched detail.

Rocks, stumps, logs, ground cover, desert plants and loot containers are
Poly Haven photoscans (`tools/fetch-polyhaven-models.py`). Rocks and wood
are decimated at load with meshoptimizer to a game triangle budget; alpha
foliage keeps its source mesh and is only drawn within two chunks of the
viewer through `World.updateBatches`, shared with the menu flyover.

Grass shells (`World.buildShells`, Citadel Downhill-style layering): three
terrain-following rings at small vertical offsets carry the same patch
density and colour as the near blades, with a distance fade and translucent
alpha. They are front-facing only, drawn only inside the detail ring, and
never enter collision or save data.

The sea surface can reflect the live scene (`Game.renderReflection`): the
world is mirrored across the sea plane and drawn at quarter resolution with an
oblique near plane, then sampled at the water's own screen position alongside
depth absorption and shore foam. The sky dome is double-sided and mirrors its
gradient below the horizon, so the reflection is never a blank sheet, and the
water weights it by Schlick Fresnel, decays its ripple distortion and fades it
into the analytic sky with distance. Toggle it at runtime with
`__waterReflection(true|false)`; it is visual only and never saved.

Atmosphere-driven light (`Game.updateDayNight`, `PostFX` shaft pass): two
octaves of drifting value noise darken the terrain under broken cloud
(strength from the weather's cover and the daylight level), and at dawn/dusk a
half-resolution radial march scatters open-sky light toward the sun, with
terrain silhouettes cutting the beams. Both follow the existing sky/weather
state and are toggled together with `__atmoLight(true|false)`; visual only,
never saved. Far terrain hazes toward that same sky gradient rather than a
flat fog tint, and its relief flattens with distance, so a distant island
keeps its silhouette but dissolves into the atmosphere instead of reading
as a card.

Asset provenance: the fetch scripts above list each original Poly Haven ID.
The source page for each is `https://polyhaven.com/a/<id>`; both texture and
model sets use [Poly Haven's CC0 licence](https://polyhaven.com/license).
