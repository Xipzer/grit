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
  extent: number;                 // half-size, metres (3500)
  islands: IslandDef[];           // main + 2-4 satellites
  monuments: MonumentDef[];       // one per satellite + a main starter pad
  spawn: { x: number; z: number }; // preferred spawn (height from terrain)
  oceanFloor: number;             // -8
}
```

`generateWorld(seed)` is pure and DOM-free. `worldFor(seed)` caches the
result. `src/world/terrain.ts` imports it; nothing in `worldgen.ts` touches
the DOM, so the multiplayer lane can run it on a server.

## Islands

- **Main island**: nominal land radius 1900 m (~3.8 km across).
- **2-4 satellite islands**: radius 260-600 m, centred 2.45-2.9 km out.
- Each satellite hosts one monument (`oil_rig`, `space_center` or
  `airdrop_pad`); the main island has a starter airdrop pad at half radius.
- **World extent**: ±3500 m. Every island fits inside it. Beyond it is open
  ocean in every direction.

### Land mask

Each island's coastline is a circle of radius

```
r(angle) = radius * (1 + (fbm - 0.5) * 0.30)      // ±15%
```

where the fBm is sampled on the unit circle (so the coastline is continuous
all the way round). The mask ramps from 1 to 0 across a 160 m coastline band:

```
mask = 1 - smoothstep(r - 80, r + 80, distance)
```

The combined mask is the maximum of every island's mask. Outside the
bounding ring the coastline noise is never evaluated, so open ocean is
cheap.

### Height

`baseHeight(x, z, seed)` in `terrain.ts`:

1. Compute the normal fBm hills, ridged detail and fine detail.
2. Add the mountain mask **multiplied by an inland factor**
   (`smoothstep(0.62R, 0.34R, distance from centre)`), so mountains only
   rise in the central third of the main island.
3. Clamp inland ground to just above the waterline
   (`WATER_LEVEL + 1.6`) so inland lows are never underwater.
4. Blend to the deep ocean floor (`-8` plus gentle relief) by the land
   mask, biased toward land: `t = land²(3-2·land)`.

The result is a natural beach where the blend crosses `WATER_LEVEL = 12`,
then deep water. No land ever exists outside the mask.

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

`monumentSites(seed)` maps the WorldDef monuments to `MonumentSite`s.
`monumentSiteAt(x, z, seed)` searches them (there are only a handful).
Pads flatten the heightfield inside their radius and blend back over 10 m.
Loot tier rises with distance from the origin, so the satellite monuments
pay the best loot.
