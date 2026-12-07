<!-- xipzer -->
# Architecture

GRIT is a browser game plus an optional Node server. Both run the same
TypeScript simulation, so the server is authoritative and the client predicts
locally.

```
index.html + src/main.ts     browser entry, menu and boot
src/game/                   the game itself
src/world/                  the world
src/net/ + server/          multiplayer
src/ui/                     HUD and menus
tools/                      checks and probes
docs/                       design and reference documentation
```

## src/world

The world is a pure function of coordinates and a seed, which is what lets
the client and server agree without syncing terrain.

- `terrain.ts`: height, slope, biomes, radiation fields, water level.
- `worldgen.ts`: the finite island chain, spawn point and world definitions.
- `gen.ts`: per-chunk objects (trees, ore, loot containers) and their ids.
- `meshing.ts`: terrain geometry, splat weights and normals.
- `World.ts`: streaming chunks, placed structures, raycasts and collision.
- `monuments.ts`, `radTown.ts`: monument pads and the irradiated space centre.
- `diveSite.ts`, `diveMarker.ts`: the offshore salvage site and survey buoy.
- `meadow.ts`, `batching.ts`, `assets.ts`: grass geometry, instancing and assets.
- `generation.ts`: version 1 legacy worlds and version 2 worlds.

Two world generations exist. Saves without a generation keep generation 1;
new worlds use generation 2. Never change terrain meaning for an existing
generation.

## src/game

`Game.ts` owns the loop and wires everything: the player, input, interaction
(`Interact.ts`), inventory, survival stats, crafting (`recipes.ts`,
`blueprints.ts`, `smelting.ts`), creatures, vehicles, particles, audio,
weather, HUD and menus. Player movement and collision live in `movement.ts`.

Saves are local JSON in `localStorage`, versioned by seed and generation.

## src/net and server

- `protocol.ts`: the binary wire format.
- `NetClient.ts`: prediction, reconciliation and interpolation on the client.
- `server/GameServer.ts`: sessions, snapshots and authoritative actions.
- `server/sim/`: the server-side player and world simulation.
- `server/server.mjs`: the process, with `ws.mjs` as the WebSocket layer.
- `server/resolve-ts.cjs`: loads TypeScript directly in Node.

Inventory, crafting, building and damage are reliable and server-owned.
Movement is latest-state. See docs/NETWORKING.md for the contract.

## src/ui

`Hud.ts` draws the in-game readouts. `Menus.ts` renders crafting, research and
inventory, and is refreshed from authoritative state rather than optimistic
values.

## tools

Every check is a standalone script listed in `tools/verify-all.cjs`, which
builds the production bundle and serves it on a free port before running each
battery. Focused runs use `--only <name>`.

## Conventions

- No private state between systems: pass what you need.
- Preserve saves, world generations and the survival/sandbox boundary.
- Player-facing changes need a real interaction replay, not a synthetic hit.
- Keep secrets out of the tree.
