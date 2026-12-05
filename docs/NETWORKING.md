# GRIT networking

Server-authoritative multiplayer for GRIT. The simulation core is
isomorphic TypeScript: the same world generation and movement code runs in
the browser and in Node, so client prediction and server authority agree
exactly.

## Running

```bash
# server (Node 24+; TypeScript is stripped natively, no build step)
node server/server.mjs

# env
GRIT_PORT=8080          # HTTP + WebSocket port
GRIT_SEED=12345         # world seed for this wipe
GRIT_ADMIN_TOKEN=...    # HELLO token that grants admin actions (never logged)
GRIT_MAX_PLAYERS=128
GRIT_SPAWN_SPREAD=0     # ring radius in metres (load tests spread bots)
GRIT_STATS_MS=5000      # stats log interval, 0 to silence

# health / stats
curl http://127.0.0.1:8080/health
```

The client connects to `ws://<host>:<port>/` and speaks the binary protocol
via `src/net/NetClient.ts`.

Verification and load:

```bash
node tools/verify-net.cjs                     # 29 checks: protocol, movement, prediction, interest, sim
node tools/net-load.cjs --bots 128 --duration 15            # spread over 2 km
node tools/net-load.cjs --bots 128 --duration 12 --spread 0 # worst case: everyone in one spot
```

## Architecture

```
browser                                   node
┌───────────────────────┐                ┌──────────────────────────────┐
│ Game (render)         │                │ server/server.mjs  (HTTP+WS) │
│  └ NetClient          │  WebSocket     │  └ GameServer (sessions)     │
│     ├ Predictor ──────┼── binary ─────►│     └ Simulation (20 Hz)     │
│     └ Interpolator    │◄── binary ─────│        ├ SimWorld (gen+placed)│
└───────────────────────┘                │        ├ SimPlayer (movement)│
                                         │        └ SpatialGrid interest│
                                         └──────────────────────────────┘
```

- `src/net/protocol.ts` — wire format, quantisation, encode/decode.
- `src/net/sim/SimWorld.ts` — headless world: deterministic resources
  (`src/world/gen.ts`), placed structures, wipe seed.
- `src/net/sim/SimPlayer.ts` / `Simulation.ts` — authoritative players,
  combat, building, clans, wipe, per-client snapshots.
- `src/net/prediction.ts` / `interpolation.ts` — client-side smoothing.
- `src/net/Interest.ts` — chunk-grid interest management.
- `src/game/movement.ts` — the single movement step shared by the browser
  `Player` and the server `SimPlayer`.
- `src/net/server/GameServer.ts` — transport-agnostic sessions and tick.
- `server/ws.mjs` — dependency-free RFC 6455 WebSocket server.

No runtime dependencies are added: the WebSocket server is implemented in
`server/ws.mjs` and the load bots use Node's built-in `WebSocket`.

## Tick model

The server ticks at a fixed **20 Hz** (`TICK_RATE`, 50 ms). Each tick:

1. Apply queued inputs per player. Clients send input at their own cadence
   with the elapsed `dtMs`; the server simulates each input with that dt
   (clamped to 1–100 ms) up to 100 ms of simulated time per player per tick,
   so 20 Hz and 60 Hz clients move at the same speed.
2. Resolve held fire / place buttons.
3. Route reliable events (hits, deaths, builds, clan, chat).
4. Build and send one interest-filtered snapshot per player.

Player positions are the server's; the client can never set them.

## Wire protocol

One binary WebSocket frame per message, little-endian. Positions are
quantised at 1/64 m (`int32`), angles as `u16` over 0..2π, unit axes as
`int8`.

| Op | Dir | Message | Body |
| --- | --- | --- | --- |
| `0x01` | C→S | HELLO | `u16 version, str name, str authToken` |
| `0x02` | C→S | INPUT | `u32 seq, u8 dtMs, i8 strafe, i8 forward, u16 yaw, i16 pitch(×10⁴), u16 buttons` |
| `0x03` | C→S | ACTION | `u32 actionId, str type, str json payload` |
| `0x04` | C→S | PING | `u32 t` |
| `0x81` | S→C | WELCOME | `u16 version, u16 playerId, i32 seed, u8 tickRate, u32 tick, 3×i32 spawn, u16 maxPlayers` |
| `0x82` | S→C | SNAPSHOT | `u32 tick, u32 ackedSeq, u32 ackedAction, self(3×i32, i16 vy, u16 yaw, u8 flags, u8 hp, u8 stamina), u16 n, n×entity` |
| `0x83` | S→C | EVENT | `u32 eventId, str type, str json payload` |
| `0x84` | S→C | PONG | `u32 t, u32 serverTimeMs` |

Entity record: `u16 id, u8 kind, u8 flags, 3×i32 pos, u16 yaw, u16 hp, u16 aux`.
`kind`: 0 player, 1 placed, 2 resource, 3 creature. `aux` is the placed-type
index for structures.

Buttons: jump `1`, sprint `2`, fire `4`, aim `8`, reload `16`, use `32`,
place `64`. Entity flags: on-ground `1`, in-water `2`, flying `4`, dead `8`,
sprinting `16`, firing `32`.

### Reliability split

- **Movement** (INPUT) is latest-state: unreliable by nature; the snapshot's
  `ackedSeq` tells the client what the server simulated.
- **Actions** (ACTION) are reliable: each has an `actionId`, is resent by
  `NetClient` every second until the snapshot's `ackedAction` or an
  `action` event acknowledges it.
- **Events** are ordered per connection and carry a monotonic `eventId`.
  A client that reconnects resyncs from the next WELCOME.

## Client prediction & reconciliation

`Predictor` applies local input immediately, keeps the unacknowledged
inputs, and on each snapshot rewinds to the authoritative state and replays
everything after `ackedSeq`. Because both sides call the same
`stepMovement`, the replay lands on the server's trajectory (verified in
`tools/verify-net.cjs`). `lastCorrection` exposes the snap distance so the
renderer can smooth it.

Remote entities are rendered ~100 ms in the past through `Interpolator`:
blend between the two snapshots bracketing the render tick, extrapolate at
most two tick intervals when the buffer runs dry.

## Interest management

`SpatialGrid` buckets entities into 64 m chunks. Each snapshot includes only
entities within `INTEREST_CHUNKS = 4` chunks (~256 m, the client's
`RENDER_DIST`) of the viewer, so per-client bandwidth and per-tick work are
bounded by the local neighbourhood instead of the player count.

Measured on a laptop (128 bots, 12–15 s, Node 24):

| Scenario | tick p50 | tick p95 | ack p95 | RTT p95 | down per client |
| --- | --- | --- | --- | --- | --- |
| 128 spread over 2 km | 2.8 ms | 6.8 ms | 53 ms | 1 ms | 0.9 KB/s |
| 128 stacked at spawn (worst case) | 5.1 ms | 9.6 ms | 53 ms | 4 ms | 56 KB/s |

Budget is 50 ms per tick; measured p95 stays under 10 ms even in the worst
case. The stacked case is the bandwidth ceiling (everyone sees everyone);
spreading players out drops it by ~60×.

## World definition boundary

The world lane's `generateWorld(seed)` (`src/world/worldgen.ts`) is pure and
DOM-free, so the server runs it **once at init** and treats the resulting
`WorldDef` as authoritative state:

- `SimWorld` stores the `WorldDef` (structurally: `extent`, `spawn`).
- Spawn comes from `WorldDef.spawn`; the height is resolved from the same
  terrain function the client uses.
- World bounds are `±WorldDef.extent`. Movement is clamped inside them and
  building placement outside is rejected.
- A wipe regenerates the `WorldDef` for the new seed (`worldDefFor`).
- Clients derive the same `WorldDef` from the seed, so nothing about the
  island layout is sent over the wire.

`server/server.mjs` imports `worldgen.ts` when present (with a small Node
resolve hook for the world lane's extensionless imports) and falls back to
an endless test world when the module is absent.

## Security & limits

- The server owns positions, health, inventory, structures and clans;
  clients only send intent.
- Inputs are dt-clamped (1–100 ms, 100 ms simulated per tick) so a client
  cannot speed-hack by lying about frame time.
- 400 messages/s per connection, 1 MiB max frame, 30 s input timeout.
- HELLO names are truncated to 32 chars. Admin actions require the HELLO
  token to match `GRIT_ADMIN_TOKEN`.
- Friendly fire inside a clan is rejected server-side.

## Scaling beyond one process

The world is already deterministic per (seed, chunk), so region sharding is
the next step: assign chunks to worker processes, hand players across region
boundaries, and keep interest local to each region. Snapshot delta encoding
(only changed fields, cell batching) is the other lever for the stacked
worst case. Both are laid out in `docs/ROADMAP.md` Phase 2.3.
