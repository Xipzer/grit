# GRIT

**Survive the wild.** A voxel survival sandbox for the browser — Rust/Minecraft-style
open world, built with [three.js](https://threejs.org), [Vite](https://vite.dev) and TypeScript.

## Why "GRIT"

One word, four letters. Grit is the stubbornness to keep going when the world is
trying to kill you — exactly the feeling a survival game should sell. No fire, no
water, no shelter in the name; just the attitude of the survivor.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts: `npm run build` (typecheck + production build), `npm run preview`,
`npm run typecheck`.

Use `?seed=123` in the URL for a reproducible world; without it a random seed is used.

## Controls

| Key | Action |
| --- | --- |
| WASD | move |
| Mouse | look |
| Space | jump / fly up |
| Shift | sprint / fly down |
| F | toggle fly |
| Left click | break block |
| Right click | place block |
| 1–7 | select block |
| Esc | release mouse |

## What's in the box (v0.1)

- Infinite procedural terrain: fBm hills, masked mountains, beaches, lakes,
  deterministic per-column trees (seeded, chunk-independent)
- Chunked voxel engine (16×64×16): face-culled meshing with per-vertex
  ambient occlusion, streamed around the player (5-chunk radius)
- First-person controller: pointer lock, AABB voxel collision, gravity, jump,
  sprint, fly mode
- Block breaking/placing with DDA voxel raycast, 7-block hotbar
- Day/night cycle: moving sun, warm horizon light, sky/fog colour blending
- HUD: crosshair, FPS/position/clock/seed readout, hotbar

## Architecture

```
src/
  main.ts            entry: canvas, seed, boot
  game/
    Game.ts          loop, chunk streaming, day/night, interactions
    Player.ts        physics + collision
    Input.ts         pointer lock, keys, mouse
    blocks.ts        block IDs, colours, hotbar list
  world/
    World.ts         chunk map, voxel get/set, DDA raycast, generation
    Chunk.ts         16x64x16 voxel data + mesh handle
    meshing.ts       face culling + AO → BufferGeometry
    terrain.ts       height function (fBm + ridged)
    noise.ts         seeded value noise / fBm / ridged (pure integer math)
  ui/
    Hud.ts           stats readout + hotbar
```

Design notes:

- **Generation is a pure function of (world coords, seed).** Any chunk can be
  generated on demand; neighbours always agree, trees included (placed from
  world-column hashes with a 3-block margin scan).
- **Meshing is per-chunk with face culling + vertex AO.** One draw call per
  chunk; vertex colours bake tint × face shade × occlusion, so the scene uses a
  single `MeshLambertMaterial` and one directional sun light.
- **Physics is per-axis AABB resolution** against solid voxels — simple,
  robust, and fast enough for a browser.

## Roadmap (survival loop)

- [ ] Hunger / thirst / health bars
- [ ] Crafting (wood → planks → tools)
- [ ] Inventory with gathered resources (breaking gives items)
- [ ] Campfires, shelters, night threats
- [ ] Weather (rain, fog, storms)
- [ ] Save/load world edits (seed + edit list)
- [ ] Mobile / touch controls
