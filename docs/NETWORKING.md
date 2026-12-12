# GRIT networking

Server-authoritative multiplayer for GRIT. The simulation core is
isomorphic TypeScript: the same world generation and movement code runs in
the browser and in Node, so client prediction and server authority agree
exactly.

## Running

```bash
# server (Node 24+, no build step; server/resolve-ts.cjs compiles src/ TS on load)
node server/server.mjs

# env
GRIT_PORT=8080          # HTTP + WebSocket port
GRIT_SEED=12345         # world seed for this wipe
GRIT_ADMIN_TOKEN=...    # HELLO token that grants admin actions (never logged)
GRIT_MAX_PLAYERS=128
GRIT_SPAWN_SPREAD=0     # ring radius in metres (load tests spread bots)
GRIT_STATS_MS=5000      # stats log interval, 0 to silence
GRIT_SAVE=data/grit-world.json  # world save ('' disables); its seed wins over GRIT_SEED
GRIT_SAVE_MS=60000      # autosave interval (also saved on SIGINT/SIGTERM)

# health / stats
curl http://127.0.0.1:8080/health
```

The client connects to `ws://<host>:<port>/` and speaks the binary protocol
via `src/net/NetClient.ts`.

Verification and load:

```bash
node tools/verify-net.cjs                     # protocol, movement, prediction, interest, sim, raft authority,
                                              # WorldDef, lag compensation, loot bags, persistence, sessions
node tools/verify-multiplayer-browser.cjs     # two headless Chrome clients (needs npm run build)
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
| `0x01` | C→S | HELLO | `u16 version, str name, str authToken, i32 seed, u8 generationVersion` |
| `0x02` | C→S | INPUT | `u32 seq, u8 dtMs, i8 strafe, i8 forward, u16 yaw, i16 pitch(×10⁴), u16 buttons, u32 renderTick, u8 raftId` |
| `0x03` | C→S | ACTION | `u32 actionId, str type, str json payload` |
| `0x04` | C→S | PING | `u32 t` |
| `0x05` | C→S | DESCRIBE | `u16 protocolVersion` (no player allocation) |
| `0x85` | S→C | WORLD | `u16 protocolVersion, i32 seed, u8 generationVersion` |
| `0x81` | S→C | WELCOME | `u16 version, u16 playerId, i32 seed, u8 generationVersion, u8 tickRate, u32 tick, 3×i32 spawn, u16 maxPlayers` |
| `0x82` | S→C | SNAPSHOT | `u32 tick, u32 ackedSeq, u32 ackedAction, self(3×i32, i16 vy, u16 yaw, u8 flags, u8 hp, u8 stamina), u16 n, n×entity, u8 raftCount, raftCount×raft` |
| `0x83` | S→C | EVENT | `u32 eventId, str type, str json payload` |
| `0x84` | S→C | PONG | `u32 t, u32 serverTimeMs` |

Protocol version **7**. Entity record (12 bytes): `u16 id, u8 kind|flags<<2,
3×i16 pos (offset from the viewer's own position, 1/64 m), u8 yaw (256 bins),
u8 hp, u8 aux`. Offsets fit because interest management bounds every
entity to ~362 m (i16 covers ±512 m). `kind`: 0 player, 1 placed,
2 resource (aux 0 = loot bag), 3 creature. `aux` is the placed-type index
for structures. v1 used 20-byte absolute records; v2→v3 added `renderTick`.

Buttons: jump `1`, sprint `2`, fire `4`, aim `8`, reload `16`, use `32`,
place `64`, descend `128` (aircraft collective down; jump is up). Entity flags: on-ground `1`, in-water `2`, flying `4`, dead `8`,
sprinting `16`, firing `32`. For **placed** entities the flag byte is a
separate namespace: bits 0-1 are the structure material (0 wood, 1 stone,
2 metal, see `placedFlags`/`materialFromFlags`). Movement flags are
player-only and old clients ignore placed flags, so `aux` stays the plain
type index and an old client still renders the right structure in wood.

For **creature** entities (kind 3) `aux` is the species index
(`SPECIES_INDEX`) and the flag byte holds the high bits of hp
(`creatureFlags`/`creatureHp`: (flags & 7) << 8 | hp), because hp is a u8
and apex species exceed 255. Flag bits 3-5 carry the AI mode as 1 + its
index in `MODE_LIST` (`creatureMode`; 0 = none, an older server), so
clients play the right clip, voice and detection indicator. Creature ids live in 20000..39999, between
placed structures (1000+) and loot bags (40000+).

### Vehicles (rafts, buggies, motorcycles, motorboats)

Each snapshot carries the complete visible hull list within the normal chunk
interest radius. Each 23-byte record is `u8 hullId, u16 driver, u8 grounded,
3×i32 absolute position (1/64 m), u16 heading, u8 kind, u8 hp, u8 fuel,
u16 passenger`.
`kind` indexes `KIND_CODES` (0 raft, 1 skiff, 2 motorboat, 3 buggy,
4 motorcycle, 5 minicopter); `fuel` is whole seconds in a powered boat's tank. v6 added
kind, hp and fuel (v5 records were 18 bytes, rafts only); v7 added the
aircraft passenger seat (0 when free). Hull IDs 1-4 are the
`raftSites(seed)` rafts; kit-deployed hulls take the next IDs up to 255;
driver 0 means empty. The world clock advances each shared `VehicleState`
once per tick using `stepVehicle`, even when coasting. Land hulls collide
with placed structures, other hulls and the seeded trees, stumps, rocks and
boulders on the server (`vehicleObstacleRadius`, shared with the client:
trunks only, bushes and hemp are driven through), with the same face-normal
contact and wall slide as solo.

**Damage and wrecks.** `stepVehicle` returns the impact speed lost to an
obstacle or shore; above 5 m/s the hull loses 3 per m/s of excess
(`collisionDamage`). Server shots test each hull as a sphere (never the
shooter's own seat) in the same nearest-hit pass as players, structures and
creatures. Every loss is broadcast as `vehicleHit {id, kind, dmg, hp, wrecked,
cause: collision|weapon, ejected, by}`. At 0 the hull is a wreck: its rider
is thrown out, it cannot be boarded and takes no more damage, `hp` 0 on the
wire draws it burnt and listing, and it stays in the world and the save.
`vehicle {op: 'repair', hullId}` with a Repair Kit, from the seat or within
boarding reach, restores 20 up to 40 (a wreck comes back at 20).

**Aircraft.** The minicopter flies on the driver's ordinary INPUT: `forward`
pitches, `strafe` rolls, jump/descend set the collective, and the INPUT
`yaw` (the pilot's view) is the heading the nose turns toward, so no new
field is needed. Powered (a pilot and fuel) it holds altitude hands-off;
without either it falls. Its `y` on the wire is its altitude; clients tilt
the model from the pose velocity (attitude is not sent). A touchdown or a
hillside returns an impact speed to the same `collisionDamage`, so a
full-sink landing (4 m/s) is free and a fall wrecks it. G refuels only on
the ground. The rotor speed (`VehicleState.rpm`) spools up before lift-off;
with a pilot and an empty tank in the air it autorotates: the descent keeps
the rotor windmilling, the sink holds near 6 m/s (a light scuff on landing)
and jump flares it, spending rotor speed, to land clean. With no pilot it
falls. A second player's E takes the passenger seat (`passenger` on the
record); the passenger's INPUT never flies it, and a wreck throws both out.
Kit deploys apply the landing pad rule (`heliPadProblem`): the whole rotor
disc dry, within 0.9 m of relief and clear of tree canopies, structures and
other hulls. The client estimates rotor speed for rendering (pilot and fuel:
running; pilot, dry, airborne: windmilling).

Fleet upkeep (`upkeepStep`, shared with solo, real seconds, once a second
on the server): a deployed hull nobody has ridden for 30 min decays quietly
(a full hull over 4 h; the wire hp shows it) unless a roof piece sits over it
within 3 m (`vehicleSheltered`, a garage). A wreck left unrepaired for an
hour is cleared from the fleet and the save. Riding, refuelling and repairing
reset the clocks; seed rafts never decay. The clocks are saved (`idle`,
`wreckAge` on each hull). The owner list carries `upkeep`: '', 'Decaying',
'Sheltered' or 'Cleared in N min'. Hull ids stay fresh while the one-byte
range lasts; once it is spent, a deploy reuses the lowest freed id (never a
seed raft's), so a long-running server never fills up for good.

Trees block aircraft at any height (`heliTreeContact`, shared through
`VehicleWorld.treesNear`): a tree is a trunk plus a crown from 30 % of its
height to the top (3 m per unit of scale, crown 0.95 m per unit; from the
authored models). The airframe strikes trunk and crown, the rotor disc the
crown; moving into one stops the aircraft and costs collisionDamage of the
speed, at least a rotor strike (8 m/s, 9 hull) with the rotor turning.
Down on open sea an aircraft is ditched (`VehicleState.ditched`, saved; the
client derives it from the pose: grounded over water): the engine is
flooded for good, the hull floods at 3 hull/s without hit events, and the
flooding wreck (`cause: 'flood'`, everyone thrown out) sinks at 0.8 m/s and
is removed on the seabed (`sunk`), from the fleet, the save and the owner
list.

Passenger seats (`hasPassengerSeat`): the minicopter's bench and the
motorboat's stern bench (`seatPoint`, 0.62 m behind the helm) take a second
player's E. The passenger's movement INPUT never drives, and a boat passenger
exits over the far gunwale. The passenger seat is the shooter seat: a
seated player's INPUT FIRE (or `shoot` action) fires the held weapon only
from a passenger seat, never from a driver's or pilot's seat, and never hits
a player in the same hull. The client sends no FIRE from a driver's seat
either. Seated players' fire cooldown runs on the tick and their render tick
still feeds lag compensation.

Damage states (`hullCondition`, shared): intact (75 %+ of 40), worn (50 %+),
damaged (25 %+), critical (above 0) and wrecked (0). The fleet passes the
hull fraction to the shared sim each tick (`VehicleInput.hull`): damaged
costs 15 % of thrust, acceleration, top speed and climb and draws 15 % more
fuel; critical 40 % and 35 %. The wire needs nothing new: `hp` is already on
the record, so clients derive the state (helm, target, engine smoke and
fire, map). Solo follows the same rules, wrecks included: a solo hull at 0 is
a wreck that stays in the world and the save until a repair kit patches it,
and solo crashes cost hull like the server's.

Fuel (`fuelBurnRate`, fuel-seconds per second, shared): the skiff burns 1 at
full throttle and the motorboat 1.5, in proportion to the throttle and
nothing at idle; the minicopter idles at 0.4 on the skids, 1 in a hover, up
to 1.5 at full collective and 0.8 descending, and nothing unpiloted. A
passenger adds 15 %, damage as above. The helm shows the draw and warns
below 20 s left at it.

Owners: a kit deploy records the deployer's name on the hull (`owner`,
persisted in the fleet save; seed rafts have none). The name is the only
identity a HELLO carries, and ownership grants nothing but the map marker.
Every 2 s (`OWNED_HULLS_TICKS`) each owner gets a private `ownedVehicles`
event, `{ hulls: [{ id, kind, x, z, heading, hp, inUse }] }`, listing every
hull they deployed wherever it is (one empty list after the last is gone).
It is a JSON event: no protocol change.

The world map draws a parking indicator per hull (`MapPanelHooks.vehicles`):
every hull in the snapshot (parked, in use, wreck) plus the hulls this client
deployed or rode, kept at their last seen pose once they leave the interest
radius ("last seen"; session memory, dropped if the spot is in view and the
hull is gone). Owned hulls are drawn from the owner list wherever they are,
ringed and tagged YOURS, with their damage state.

A vehicle kit is a reliable `vehicle {op: 'deploy', kit, yaw}` action
(`buggy_kit`, `motorcycle_kit`, `motorboat_kit`, `minicopter_kit`): the server applies the solo
park/launch site rules (`landParkSite`, `waterLaunchSite`), clears structures
and other hulls, spawns the hull and spends the kit. `vehicle {op: 'fuel'}`
at a stopped powered boat's helm loads one wood (60 s). Both answer with a
private receipt (`action: vehicle, ok, reason, message, hullId, inventory`)
that the client mirrors like a craft receipt. Skiffs and handcarts stay
solo-only.

E sends a reliable `boardRaft` or `exitRaft` action with `{raftId}` for any
kind. The server checks the live player's horizontal/vertical reach and grants
a single seat in arrival order. Only the confirmed driver's matching INPUT
axes steer it; four ticks without input return it to neutral. The client
suspends walking prediction aboard. Exit places the player to starboard (a
land vehicle prefers the dry side). Death, disconnect, timeout and wipe
release seats before an ID can be reused. The network renderer never inserts
hulls in the solo fleet, and the wire protocol never reads or writes a local
vehicle save.

The server save carries the fleet (`vehicles: {nextId, hulls: [{id, hp,
state}]}`, at rest, no seats, wrecks at hp 0 included). A save without it
keeps the seed rafts; a hull with an impossible kind, hp or fuel is dropped
on load; a wipe resets to the seed rafts.

The fixture spawns clients beside a real seeded hull on loopback:

```sh
node tools/verify-raft-multiplayer.cjs        # after build: two Chrome tabs, same-tick agreement
node tools/verify-vehicle-multiplayer.cjs     # after build: kit-deployed buggy, one seat, shared pose
node tools/verify-net-vehicles.cjs            # headless: deploy, seats, driving, refuel, wire, save
node tools/net-load.cjs --raft --bots 128 --duration 15
```

### Reliability split

**Furnace transactions.** `ACTION smelt {recipeId, batches}` selects the nearest
live furnace within 8 horizontal metres of the server player, using placed cell
coordinates. `batches` is the requested number of complete input units, a
positive integer; the server smelts at most `SMELT_BATCH_LIMIT` (100, one ore
stack) per request and clamps a bigger request to that instead of refusing it,
so a newer client with a larger limit still works. The reverse rollout is
handled by the client: an older server answers an over-limit request with
`Choose 1 to N batches`, and `NetClient` resends once at N and hides that
refusal. Tests read the limit from `SMELT_BATCH_LIMIT` or the button label, never
a literal. Crafting has its own `CRAFT_BATCH_LIMIT` (10). Metal ore makes fragments and sulfur ore makes sulfur.
Each unit pays its cost before checking whether the full yield fits the 24-slot
bag. The server commits the longest successful prefix; zero leaves the bag unchanged.
A furnace marked powered by the server yields two output items per unit; ordinary
placements yield one. The client never supplies the power state. Only the requester gets the `action`
receipt (`actionId, action, ok, reason, recipeId, produced, inventory`). The private
`inventory` event supplies current `counts` at join and on change. Network furnace
buttons read this mirror and the latest station snapshot.

**Container transactions.** `ACTION openContainer {id, openedWithE}` opens one
loot container (barrel, crate, military crate or ammo box) within 6 metres.
The server validates the object, owns the weighted roll (including an archive
socket's authored manifest and the salvage cache's guaranteed fragment/scrap),
and keeps whatever a full bag could not carry in
`SimWorld.containerRemainders`. The flag only gates the same monument bonus
solo pays for opening with E rather than smashing; every inventory effect is
derived server-side. The server packs its counts into the same 24 slots as the
browser, commits the longest fitting prefix once, and depletes the container
only when nothing remains. The private receipt carries
`containerId, loot, produced, remaining, books, depleted, inventory`; books go
to the client's research unlock instead of the bag, as in solo. The browser
uses the same `planContainerLoot` locally, so one ledger serves both paths,
and `tools/verify-net-container.cjs` covers a full bag, duplicate delivery,
the archive manifest and the in-water salvage gate.

**Shared depletion.** Every client sees the same felled, mined and emptied
world objects. An emptied container is broadcast as `depleted {id}` (only the
id; the loot stays in the looter's private receipt), from both the E-open and
the hit path; a felled tree or mined node is the existing broadcast
`harvested {id, ...}`. Clients hide the object (`World.depleteById`, hp 0 and
`objHp` 0, so a chunk reload keeps it gone). On every join and resume the
server sends its whole depleted set as `depletedSync {part, parts, ids}`,
1000 ids per part (`DEPLETED_SYNC_PART`) to stay inside the u16 payload
length; part 0 always goes, also for an empty set. When all parts are in,
the client makes its set match (`World.syncDepleted`): it hides what the
server lists and draws again what its own network save still hides, so a
stale save cannot keep a refilled container invisible. Partial damage is not
synced. The set grows with a wipe (no node regrowth), about 30 bytes per id.
`hideObject` keeps the drawn matrices, so a refill or sync redraws the exact
instance (tree variants are not a plain position, rotation and scale).
`tools/net-depletion-test.cjs` covers this with two browser clients.

**Container refill (policy).** A dedicated world refills its loot containers;
solo worlds keep one-time loot. Island scrap is finite (about 1670) and one
player's tiers 1-3 use about 274, so a shared 128-player world would run dry
within the first players' progress. Per-player instancing was rejected (it
removes the contest over loot that makes raiding and roaming matter) and so
was keeping it scarce (the economy would stop for late joiners). When a
container is emptied the server starts a deterministic timer
(`respawnDelay`: 30 minutes plus 0-10 minutes of per-id spread, so a street
does not refill in one tick). A due container waits another minute while a
player is within 24 m, so loot never appears in front of someone. On refill
the server clears the depletion and any remainder and broadcasts
`containerRespawn {id}`; clients draw it again (`World.restoreObject`).
Timers are saved as seconds left; an older save without them schedules every
looted container fresh. The salvage cache and harvested nodes do not refill.
At the stated totals this is roughly 2,500 to 3,300 scrap per hour island-wide
(the full table per 30 to 40 minutes), which a full server still contests. A projectile or melee hit
on a container (raid damage) runs the same transaction with `openedWithE`
false, so the shooter gets the private receipt and the server still owns the
roll; the shot ray tests world objects within 32 m and only the nearest hit
takes the damage.

**Loot bag pickups.** `E` (harvest with a bag in reach) or `ACTION loot` takes
every stack from the nearest bag within 2.5 m. The contents ride in a private
receipt `{action: loot, actionId, ok, reason, bag, items, inventory}` (kept as
the player's last loot receipt and replayed once on a short reconnect); the
broadcast `looted` event carries only `{bag, by}`, so peers never see what a
bag held. The second looter gets `ok: false` because the bag is already gone.

**Clan storage.** `ACTION clan {op, ...}` is the only way to touch membership
or the shared box. `create {name}` makes a clan (the founder is the first
member), `invite {target}` / `accept` add a player, and `leave` returns the box
to no one: the clan is deleted when its last member leaves. `deposit {items}`
and `withdraw {items}` move stacks between the caller's bag and the clan's one
shared 24-slot box (`Simulation.clanStorage`), all-or-nothing: every stack is
staged on detached bags and committed only when all of them fit. `storage`
reads the box. A non-member is refused with no bag or box change. The receipt
is private to the caller (`action: clan, op, ok, reason, clan, members, storage,
moved, inventory`); other members get a roster/box update event, never the
receipt. Reconnect within the grace window restores membership, the roster and
the same box; a clan parked with no members is dropped after the window. The
roster lists online member names. `tools/verify-net-clan.cjs` covers create,
join, shared deposit/withdraw, non-member refusal and reconnect.

**Trade posts.** `ACTION shop {op, ...}` owns player-run shops. `place {x, z}`
raises a `trade_post` placed structure for 100 wood (within 8 m, one per
cell); the placer is the owner. `list {postId, item, count, price}` escrows the
stack out of the owner's bag at a scrap price, `cancel` returns it when the
owner's bag has room, `browse` shows the listings, `buy {postId, listingId}`
stages the delivery into the buyer's 24-slot bag and only then charges the
scrap, and `collect` moves the held scrap to the owner. Buyers' scrap is held
by the shop until collection. Every op needs the actor within 6 m of the post.
The receipt is private to the actor (`op, postId, listings, pendingScrap,
moved, price, inventory`); nothing about a listing is broadcast. A full bag
refuses the whole purchase (no charge, listing kept), a stale action id never
pays twice, and a sold listing cannot be bought again. A dead player cannot
trade, and a listing whose count exceeds the item's stack limit (it could
never be delivered) is refused at list time. Listings, escrow and held scrap
are part of `Simulation.save`; a raided post drops them in a loot bag.
`tools/verify-net-shop.cjs` covers place, list, browse, buy, held payment,
full bag, duplicate purchase, validation and resume replay.

**Door locks.** `ACTION door {op, placedId, code?}` is owner-gated door state
within 6 m. `lock` sets a 4-12 digit code (owner only, closes the door),
`clear` removes it (owner only), and `open {code}` / `close` are available to
anyone in reach. A locked door refuses `open` without the exact code
(`Wrong code`); three wrong codes start a 5 s lockout (`Too many attempts`)
during which even the right code waits, so a short code cannot be brute
forced. The code never leaves the server: the private receipt is
`{op, ok, reason, placedId, locked, open, inventory}` and snapshots carry only
the placed type, hp and the door's open/locked bits in the placed flags
(`PLACED_FLAG.DOOR_OPEN`, `DOOR_LOCKED`; old clients mask them off and keep the
material). The open state lives on the placed door and is saved with the
world; an opened door no longer blocks movement or shots because
`placedHeight(type, id)` returns zero for it, and remote clients render it as
a thin open slab. Destroying the door (10 hp) removes the structure, so
raiders still get through, and the owner receives the `structureHit` event.
`tools/verify-net-door.cjs` covers owner lock, wrong-code refusal, right-code
open and destroy bypass; `verify-net-raid` adds the lockout and the open state
reaching both clients.

**Crafting.** `ACTION craft {recipeId, count}` is the only way a dedicated
client creates an item from a recipe. The server checks the recipe exists
(unknown ids, smelt recipes and the solo-only kits are refused), that the
player stands within 8 m of a workbench of the recipe's level or higher
(computed over the server's own placed structures), and that every unit's
cost is affordable and its output fits the 24-slot bag. Units are staged on
detached bags and committed together; a refused unit leaves neither cost nor
output behind (up to `CRAFT_BATCH_LIMIT`, 10, per request). The private receipt
(`action: craft, ok, reason, recipeId, produced, inventory`) goes only to the
requester, and the client's item bag mirrors `inventory` from it. The
blueprint-book gate is client research state and stays client-side; the
server cannot be tricked into creating an item because it always charges the
recipe cost from its own counts.

**Inventory intents.** `ACTION inventory {op, ...}` covers `move`, `merge`
and `split` (stack layout) and `equip` (armour). None of them can change
counts: the server validates slots and item references against its own
counts, tracks the worn armour, and acks with the same counts plus
`equippedArmour`. A client may rearrange its view, but only the server can
create, consume or transfer an item. Consumables go through `ACTION consume`
(see Survival below).

later authority slice and stays local for now.

The same action carries the ops that do move items (`src/net/sim/storage.ts`):
`drop {item, count}` takes the items out of the bag into a loot bag 1.1 m in
front of the player (a later drop joins the player's own bag within 1.5 m;
`harvest`/E loots it back), and the storage-box ops `boxView`, `boxPut`,
`boxTake {box, item, count}`, `boxPutAll {box, items?}` ("Deposit all": the
client names its backpack stacks, so the hotbar stays) and `boxTakeAll`
("Loot all"). The server checks reach (3.5 m), that the player or box really
holds the count, and capacity by packing both sides into slots (bag 24, box
18); a partial fit moves what fits and reports it in `moved`. Box contents
live in the placed structure's `extra.items`, persist with the world save, are
returned to the requester in the receipt's `box` (never in snapshots), and
spill as a loot bag when the box is shot apart. `boxLabel {box, label}` names
a box: only its owner may, the server cleans the text (no markup characters,
spaces collapsed, 24 characters; empty clears it) and keeps it in
`extra.label`, and every box receipt carries it as `box.label`. The crosshair
preview asks with a quiet `boxView` at most every 1.5 s per box while the
crosshair rests on one (`BoxPeeks`, src/game/storageBox.ts): its refusals do
not toast, it never replaces `lastInventoryAction` (so reconnect recovery
still replays the last real action), and an answer older than 4 s shows as
"last seen".

**Threat cues.** Awareness comes from the creature AI only: solo its
brain, online the creature mode the server packs into snapshot flag bits
3-5 (see above), read through `CreatureManager.detection()` and
`onAlertState`. The HUD (src/ui/ThreatOverlay.ts) draws, never decides.
`hit` events carry `fx/fz`, the attacker's position (creature or player),
so the victim's HUD can draw a damage-direction arc; when absent the client
falls back to the attacker it sees. The `death` event also carries `x/z`
(where the victim fell, so its bag can be marked) and `respawnIn` (seconds
the server holds the victim), which the death screen counts down; its "Wake
now" sends the existing `respawn` action. `tools/verify-net-creatures.cjs` checks
that a creature bite names its source.
`tools/verify-net-inventory.cjs` covers two clients crafting independently,
the pre-ack mirror, over-cost and forged refusals, the workbench gate,
duplicate suppression, validated intents, reconnect recovery, drop (merge,
forged drops refused, loot back) and the storage box (forged stacks, reach per
player, slot capacity, exact partial Loot all, conservation, persistence).

The browser's inventory and crafting panels follow the same split. In a
dedicated session the inventory panel shows the local slot layout after
reconciling it with the authoritative counts (`Inventory.applyCounts`, which
keeps stacks in their slots) on open, on every count push while open and on
every receipt. Layout changes (drag, merge, right-drag or control split,
shift-click hotbar/backpack) send `move`/`merge`/`split` and apply only on an
ok receipt; drops and box moves send their op and the receipt decides how
much left which slot (so a drop from slot 7 empties slot 7, not the first
matching stack). Loot from a box opens new stacks in the backpack first. The
armour button sends `equip`, and a craft button sends `craft`. The local bag
is never mirrored eagerly from a snapshot while the panel is closed, because
replacing it mid-frame would change the held item and start a holster the
player did not ask for.

**Survival and consumables.** The server owns hunger, thirst, temperature,
wounds and radiation. `Simulation` runs the browser's own `advanceStats`
(`src/game/Survival.ts`) at 4 Hz with the server clock, its own campfires
(5 m), the radiation field and the player's water state; weather is
presentation, so the server uses its neutral temperature offset. Health is
the one authoritative `SimPlayer.health`, so PvP, creature and exposure damage
share it, and starving or freezing to death is a normal server death (bag,
`death` event with `byName: exposure`). A private `stats` event carries the
numbers once a second; a dedicated client displays them instead of running its
own model and resets on its own `respawn` event. `ACTION consume {item}` eats a
food (`CONSUME_FOOD` or a campfire meal from `COOK_BY_ID`), uses a bandage or
medical kit (a bandage cannot close a heavy wound) or, with `item: 'water'`,
drinks while standing in water. The server checks the bag, the need and the
wound, charges one item and answers with a private receipt
(`action: consume, ok, reason, item, effect, stats, inventory`) kept as the
last inventory action for reconnect replay.

**Campfires and cooking.** A placed `campfire` starts lit (`extra.lit` = 1)
and burns down over 10 minutes on the server at 4 Hz, as in solo; a fire that
goes out is announced as `campfireOut {id}` and the lit state rides in the
placed flags (`PLACED_FLAG.CAMPFIRE_LIT`, bit 2, which campfires reuse because
placed flags are per type). Only a lit fire warms the survival model.
`ACTION campfire {op: 'relight', placedId}` pays 5 wood within 6 m;
`{op: 'cook', recipeId}` pays one campfire meal (`COOK_BY_ID`) next to a lit
fire within 3 m, staged on a detached bag so a missing ingredient or a full
bag changes nothing. Both answer with a private receipt
(`action: campfire, ok, reason, op, placedId, recipeId, lit, produced,
inventory`) kept for reconnect replay. In a dedicated session E next to a
fire opens the cooking panel (its lit state comes from the snapshot) and
right-click relights it. The burn state is saved with the world.

**Raiding upkeep.** The server decays placed structures at 4 Hz with the
browser's own rate (`decayPerSecond`, scaled by base size) and material
resistance for the `decay` kind. A piece at zero hp is removed and announced
as `structureHit {id, by: 0, destroyed: true, decay: true}`. Fuelled
generators do not slow decay yet because fuel is not server-owned.
`ACTION repair {placedId}` within 8 m charges the shared `repairCost` for the
structure's material from the caller's bag, all-or-nothing, and restores
`repairAmount`. Its private receipt is
`{action: repair, ok, reason, placedId, hp, maxHp, cost, inventory}` and it is
replayed on reconnect. In a dedicated session right-click targets the nearest
snapshot structure when no building item is held and sends the intent; solo
keeps its crosshair path. `tools/verify-net-raid.cjs` covers shot damage,
paid repair, the private receipt, a refused repair and server decay.

**Fauna.** `SimCreatures` (src/net/sim/SimCreatures.ts) owns creatures on the
dedicated server. Chunk populations come from the browser's own deterministic
`spawnForChunk` table, spawned for the two-chunk ring around each player and
capped at 256. Each tick the server runs the same decision layer as solo
(`src/game/creatureBrain.ts`: awareness, alert, stalk, pursue, telegraphed
attack, search, return; sight uses a heightfield line of sight, hearing uses
this tick's shots, harvests and footfalls; a pack call rallies mates; a hit
turns the creature on the shooter), applies bites to players through the same death path as PvP
(`by: 0`, no kill credit) and expires corpses 30 ticks after death. Players
damage creatures only through the validated `shoot`/fire path: the shot ray
tests server creature spheres alongside players and structures, nearest hit
wins. The killing blow rolls the species drop table once and drops one loot
bag, which is then consumed by the first looter (the normal bag rules), so
loot is paid exactly once. Clients render creature entities from snapshots
through the same interest grid and interpolator as players; a dedicated
client runs no local fauna AI and its local bag never gains creature drops.
`tools/verify-net-creatures.cjs` covers shared visibility, one applied shot,
death seen by both clients, one bag and one loot payout, and the AI mode
reaching the client.

**Day/night clock.** `Simulation.timeOfDay` (0..1 over a 600 s cycle,
`src/world/dayCycle.ts`) is the one clock for every player. The server
advances it every tick and broadcasts a `time` event once a second; a
dedicated client renders the sky from that phase instead of its own tab clock
(the local clock keeps running only when no server value is known). Fauna
sight uses the same phase, so nocturnal species hunt at night and diurnal
ones sleep. The clock is session state, not saved: a restart begins at
morning (0.25). `verify-net` checks the tick math and the one-per-second
broadcast; `verify-net-creatures` checks both clients follow it and that a
nocturnal creature ignores prey by day and hunts at night.

**Structure materials.** `ACTION place {type, x, z, material?}` accepts
`wood` (default), `stone` or `metal`. A carried crafted wood item is spent
first; otherwise the server pays the piece's cost in the chosen material
(the recipe total, so a 100 wood wall is 100 stone or 100 metal fragments).
The material is stored on the placed structure's `extra` and saved with the
world; old saves load as wood. It scales the HP pool (stone ×3, metal ×5) and
resists damage by kind: `melee` from hand tools, `bullet` from firearms and
arrows, `explosive`, and `decay` upkeep. Metal is nearly immune to melee,
stone halves bullets, and explosives are strongest against every material.
Snapshots still carry only type and hp, never the material's server-side
state. `tools/verify-net.cjs` covers material cost, scaled HP and the
melee-versus-bullet resistance split.

**Reconnect.** HELLO can append `str resumeKey` after the world identity. The
server issues a rotated key and action watermark via a private `session` event.
The browser stores the key per server and world in tab-scoped session storage.
During a five-minute grace period (up to 256 disconnected players), a reconnect
can recover the bag, player state and the last smelt or container receipt.
Recovered receipts have `recovered: true`. Replays at or below the watermark do
not repeat a transaction. Restart or wipe ends the grace period. Names do not
identify a bag.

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

## Lag compensation

Each INPUT carries `renderTick`: the server tick the client is drawing
remote players at (its interpolation delay, 2 ticks ≈ 100 ms behind). The
server keeps a 32-tick (1.6 s) position ring per player and tests hitscan
shots against the targets **where the shooter saw them**. The rewind is
clamped to 5 ticks (250 ms) so a client cannot claim an old world; with no
`renderTick` the live positions are used.

## Death, loot bags, persistence

- PvP death drops the victim's whole inventory into a **loot bag** at the
  body (kind 2 in snapshots). `E` (harvest) next to a bag loots it; bags
  expire after 5 minutes. Respawn after 3 s with a rock.
- Building with no crafted item pays the hand recipe from `recipes.ts`
  on the spot (wall/foundation 100 wood), server-side.
- The server saves placed structures, harvested nodes and container
  remainders to `GRIT_SAVE` every minute and on shutdown (write to `.tmp`,
  then rename, so a crash never leaves half a file). On boot the save's seed
  is the live wipe's seed; delete the file (or admin-wipe) to start over.
  Players and clans are session state and are not saved.

## Interest management

`SpatialGrid` buckets entities into 64 m chunks. Each snapshot includes only
entities within `INTEREST_CHUNKS = 4` chunks (~256 m, the client's
`RENDER_DIST`) of the viewer, so per-client bandwidth and per-tick work are
bounded by the local neighbourhood instead of the player count.

Measured (128 bots, 20 s, Node 24, island world seed 12345, host shared
with other jobs at load average ~20 on 32 cores; the previous baseline was
taken at load ~40):

| Scenario | tick p50 | tick p95 | ack p95 | RTT p95 | down per client |
| --- | --- | --- | --- | --- | --- |
| 128 spread over 1.5 km, sprinting | 11.5 ms | 15.6 ms | 60 ms | 11 ms | 1.27 KB/s |
| 128 stacked at spawn (worst case) | 3.5 ms | 6.5 ms | 52 ms | 1 ms | 30.7 KB/s |

Re-measured after inventory events, reconnect grace and smelt authority:
no regression against 12.0/18.7 ms and 4.7/11.7 ms tick p95, 58/51 ms ack p95
and 1.5/30.9 KB/s. Tick p95 is lower, partly because the host was less busy;
ack p95 moved by at most 2 ms, within run-to-run noise.

A client reconnect while 128 bots were connected recovered its private bag
in 442 ms (`tools/net-reconnect-probe.cjs`, run beside `net-load.cjs --url`):
resumed on a fresh session, with a rotated key, and a duplicate claim on the
live key was rejected with 1008.

The spread p50 includes up to 8 ms/tick of budgeted chunk pregeneration
(players sprinting into new chunks). On the island terrain one chunk of
resources costs ~2 ms to generate, up to ~40 ms on busy chunks, so
`SimWorld.pregenerate` builds a 2-chunk ring around every player in the
background within that budget, and movement collision only touches the
1–4 chunks its query circle overlaps. The stacked worst case halved from
56 KB/s after the v2/v3 compact entity records.

Budget is 50 ms per tick; measured p95 stays under 10 ms even in the worst
case. The stacked case is the bandwidth ceiling (everyone sees everyone);
spreading players out drops it by ~60×.

## World definition boundary

The server selects the generator before constructing the world, chunk cache or
fleet. A valid existing save without `world.generationVersion` is generation 1;
a new server or an explicit wipe is generation 2. Saves persist the version
with the seed. Unknown versions fail startup without touching the save.

A network page uses `discoverServerWorld(wsUrl)` before `new Game`. The server
seed and generation override the URL and local storage. Discovery does not
join the session. HELLO echoes that identity; if a wipe intervened, the join
is refused. WELCOME must agree before prediction starts. On a live wipe the
browser reloads and discovers the new identity. Solo selection remains local.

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
- Inputs are dt-clamped (1–100 ms) and spend simulated-time credit: each
  tick grants one tick of credit (capped at 100 ms), and a frame applies
  whole only when its dt fits. A client lying about frame time cannot run
  the world faster than real time, while a backlog drains at real time
  instead of being dropped.
- Every applied step is checked against the fastest speed for its dt plus
  2.5 m of collision slack (`guardMovement`): a step that would outrun that
  is pulled back and counted in `SimPlayer.anomalies`. At most 4 input
  frames apply per player per tick (a 1 ms frame costs a full movement
  step); the rest wait in the queue, so a frame flood cannot amplify CPU.
- Harvest intents are limited by the held tool's swing time; a spam of
  harvest actions lands one swing.
- Build placement is bounded: the dead cannot build, one player owns at most
  512 structures, and a token bucket allows a burst of 8 then 20 per second
  (`Too fast`). The per-owner count is kept with the placed map, so destroying
  a structure frees its slot.
- 400 messages/s per connection, 1 MiB max frame. Socket liveness uses
  WebSocket control pings every 10 s with a 30 s pong deadline. Idle,
  menu and background clients do not need movement input to keep their slot.
- A new player starts with the solo starter kit (a rock). HELLO names are
  truncated to 32 chars. Admin actions require the HELLO
  token to match `GRIT_ADMIN_TOKEN`.
- Friendly fire inside a clan is rejected server-side.

## Scaling beyond one process

The world is already deterministic per (seed, chunk), so region sharding is
the next step: assign chunks to worker processes, hand players across region
boundaries, and keep interest local to each region. Snapshot delta encoding
(only changed fields, cell batching) is the other lever for the stacked
worst case. Both are laid out in `docs/ROADMAP.md` Phase 2.3.

### Sharding plan (not built)

Not needed yet: one process holds 128 players at a tick p95 well inside the
50 ms budget (table above), so sharding is a capacity plan, not a fix. The
shape it would take, in the order it would be built:

1. **Region map.** A pure `regionOf(chunkX, chunkZ)` over the finite island
   (strips of chunks along x, sized by measured player density). Both the
   gateway and the workers compute it, so ownership never needs a message.
2. **Gateway and workers.** `GameServer` stays the only socket owner and
   becomes the gateway: sessions, handshake, rate limits and reconnect stay
   there. Each region runs one `Simulation` in a `worker_threads` worker that
   owns the players, placed structures, creatures, bags and depleted nodes
   whose positions fall in its region. INPUT and ACTION frames are forwarded
   to the owning worker by player id; snapshots come back already encoded.
3. **Shared, region-free state.** The clock, clans and their boxes, shops'
   listings and the wipe live in the gateway and are pushed to workers as
   small updates; actions that touch them (`clan`, `shop` listing ops) run
   in the gateway, which already owns the private receipt path.
4. **Boundary handoff.** A player crossing a region edge is frozen for one
   tick, serialised with the `ReconnectCache` shape (inventory, stats, last
   receipts, ack counters, history ring) and adopted by the neighbour; the
   gateway swaps its routing entry. Seats release before the handoff, as on
   disconnect.
5. **Cross-region interest.** Each worker publishes a read-only ghost list
   (players, placed, creatures within `INTEREST_CHUNKS` of its edge) to its
   neighbours every tick, so snapshots and lag-compensated shots see across
   the line. Damage to a ghost is forwarded to the owner as an action.
6. **Persistence.** Each worker serialises its region; the gateway merges the
   parts into the existing `SimulationSave` shape, so a save made sharded
   still loads unsharded and the reverse.

The unknowns to measure first are handoff latency, ghost bandwidth at a
busy edge, and whether a shot across the edge (step 5) stays inside the
250 ms rewind window. Until then the single process is the supported shape.
