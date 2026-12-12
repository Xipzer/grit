<!-- xipzer -->
# Confluence audit: one player, end to end

Audit of where GRIT's systems fail to connect when a person plays the loop
in order. Base: master `44282c8`. Every chain was walked in a GPU browser
with real keys, clicks, raycasts and the inventory and craft panels; no
synthetic hits. A fresh seed-123 survivor was given raw materials where the
economy itself is already covered by `starter-journey-test`.

- Walk: `tools/confluence-probe.cjs` (solo) and `tools/confluence-net-probe.cjs`
  (one browser on a loopback server at the normal spawn). Each step writes a
  screenshot and one JSON line of secondary effects.
- Regression battery: `tools/verify-confluence.cjs`, registered in
  `verify-all`. 15 checks. Against untouched `44282c8` it fails 13 of them
  (the two that pass are the hut placement and the wolf control); after the
  fixes it passes 3 runs in a row. On `44282c8` the online inventory check is
  skipped because the craft check before it fails; defects 7 and 8 were
  measured by hand in the same harness.
- Selected screenshots: `docs/captures/confluence/`.

## Ranked defects

Ranked by how early a new player meets the defect and how much it costs them.

### Fixed here

| # | Chain | What happened on `44282c8` | Fix |
| --- | --- | --- | --- |
| 1 | Build a hut, walk in | Walls and doors are edge pieces for building and aiming, but movement treated every tall piece as a solid 1x1 cell. A cell with any wall could not be entered: walking through an open doorway stopped 0.8 m from the cell centre, the same as against the shut door. | `movement.ts` collides with the edge slab, the same box the aim ray uses (one `placedFootprint` helper). Server pieces have no edge, so the server and client prediction are unchanged. Now 0.02 m (inside) open, 0.8 m shut. |
| 2 | Shelter against fauna | A wolf walked into a closed 4-wall hut (distance 0) and landed 8 bites in 10 s, killing the player inside. | Solo ground creatures collide with walls, closed doors and stations, and a strike needs a clear line past them. Wolf now stops at 0.82 m with 0 bites; the same wolf still bites a player outside. |
| 3 | Move an item from the backpack to the hotbar (solo) | Click-to-swap did nothing. Since `a5ab491` the game always passed the online intent callback, so a solo swap was sent to a network that does not exist. The armour Wear button failed the same way. Drag still worked. | The callback reports whether it went online; solo falls back to the local bag. Click-swap, drag and Wear share one path. |
| 4 | Wear armour from the inventory | The Wear button was drawn only for the hide vest, and it disappeared the moment the vest's slot was selected (the detail strip was redrawn without it). Bone and metal armour had no button. | Every armour item shows Wear/Remove wherever its detail is shown. |
| 5 | Craft a sleeping bag | It cost 30 cloth and did nothing: not placeable, no respawn, description "coming soon". Right-click with it was silent. | Placeable on ground or a foundation; a death wakes the player at the newest standing bag, which survives save and reload. With no bag, the world spawn as before. |
| 6 | Online: gather, then craft | The Q panel judged ordinary recipes against the local bag and only smelting against the server's counts (the smelt-only rule predates server crafting). With 100 wood on the server it showed `14/100` and kept Campfire disabled. | Every recipe is judged against the server's counts online. Now `100/100`, enabled. |
| 7 | Online: rearrange the inventory | The panel rebuilt its grid from the server's count map in insertion order, not from the bag's slot layout. Panel slot 5 and bag slot 5 held different items, a swap was applied to the wrong items, and the panel never showed a move. | The panel keeps the bag's layout and corrects only the counts. |
| 8 | Close Q, open Tab | Closing a menu asks for pointer lock; if the next menu opened before the lock landed, the cursor stayed captured over the open inventory and no click or drag reached it. | When a lock lands with a menu open it is handed straight back. |
| 9 | Close the hut from inside | Standing in the cell, the wall edge came from the player's position (arbitrary at the centre) and the overlap test used the whole cell, so the last wall could not be placed from inside. | Inside the cell, the aimed spot picks the edge; the overlap test uses the slab. |
| 10 | Cook at the campfire | The receipt read "Cooked Cooked Meat". | "Cooked Meat ready", one name per receipt. |

Tests that pinned the old full-cell rule were updated to keep their meaning
(a wall that would close over the player's body is refused): the player now
stands on the edge the wall takes (`verify-building`, `building-test`,
`mechanics-test`).

### Open

| # | Chain | Finding | Owner |
| --- | --- | --- | --- |
| A | Online gathering | Two economies that do not meet. Holding LMB on a tree online runs the solo harvest locally: 15 wood appeared in the hotbar, the server granted none. The server harvests only on E (nearest node within 3 m, 10 items when the node is depleted). The client ignores the server's `harvested` event, and the local bag only reconciles on a craft, inventory or vehicle receipt, so a joining player holds a rock while the server's bag is a pistol, 40 ammo, 100 wood and 100 stone. Fix 6 stops the craft panel from lying; the hotbar still shows phantom items until the first receipt. | Multiplayer |
| B | Storage box | There is no storage container in the solo game at all. Online, the only storage is the clan box, which is session state: it is not in `Simulation.save()`, so a restart loses it, and it is deleted with the clan. | Design / multiplayer |
| C | Decay against a play session | Decay runs while the player is present and has no upkeep store. Measured with an 8-piece base: 35 hp per hour per piece. A wood foundation (15 hp) is gone in about 25 minutes of play; a sleeping bag (5 hp) in about 8. Repair is by hand, per piece. The bag now matters, so this is the next thing a player will feel. | Design decision for Xipz |
| D | Online survival verbs | Cooking is refused online ("Cooking is available in solo worlds") and the E-on-meat shortcut finds no fire, so raw meat cannot be cooked in multiplayer. A sleeping bag online is refused as an unknown structure. | Multiplayer |
| E | Server fauna and structures | `SimCreatures` still walks through walls online (fix 2 is solo). | Multiplayer |
| F | Furnace fuel | The furnace smelts with no fuel (10 ore to 10 fragments, 0 wood spent). The campfire burns 10 minutes and relights for 5 wood. | Design |
| G | Book gate online | The blueprint-book gate is client-side online (documented in NETWORKING.md). A book that reaches the bag online other than from a container roll, for example a trade, does not grant the unlock. | Multiplayer |
| H | Onboarding hint | Fixed on `hud`: starter-chain tips (gather, craft, build) now go stale once the player has done that step: a queued one is dropped unseen and one on screen leaves at once. The craft tip queued after the first harvest used to run its full seven seconds after the first craft. Need tips (eat, drink) recur and are unchanged. | HUD (done) |

## Against a Rust first hour

The integration lane's reference flow, link by link. "Solo" is the browser
world; "online" is a dedicated server.

| Rust link | GRIT equivalent | Holds? |
| --- | --- | --- |
| Spawn on the beach with a rock and a torch | Solo: inland, rock only. Online: a new join gets a pistol, 40 ammo, 100 wood and 100 stone on the server, but the client shows a rock until its first receipt; a respawn online gets a rock. | Partly: see R1, R2 |
| Gather wood and stone with the rock | Solo: hold LMB, per-hit drops. Online: E only, 10 items when the node breaks; LMB gives the client phantom items. | Solo yes; online no (open A) |
| Spear, building plan, tool cupboard, door, lock | Spear 300 wood; build mode (V) replaces the plan; door 300 wood; online doors take a lock code (O). No tool cupboard: no building privilege and no upkeep store. | No TC: see R3 |
| 2x1 starter base, TC, furnace, box, sleeping bag | Base now enterable and shelters from fauna; furnace yes; sleeping bag now solo; no box. | Box missing (open B) |
| Smelt metal, cook meat, store loot | Smelt and cook commit and match their receipts; no storage. | Storage missing |
| Workbench, scrap runs, hunting, PvP, raids | Workbench 1 reachable (100 smelted fragments); scrap from barrels and crates; every ground species reacts; PvP, raids, clans and trade posts online. | Yes |

Every recipe ingredient, campfire meal input and blueprint page cost has a
reachable source (`tools/item-sources-probe.mjs`). Every ground species
reacts to a sprinting player: the 10 passive ones flee, the 7 hostile ones
alert, pursue and attack. Gated craft rows always name the missing step
(workbench level, furnace, or the blueprint book), so no tier gate blocks
silently.

### Broken links, by how early a new player meets them

| # | When | Link | Reproduction | Owner |
| --- | --- | --- | --- | --- |
| R1 | 2.5 to 7 min | The first night kills a new survivor | Solo, `?fresh=1&seed=123`, do nothing near spawn. Night falls 150 s in; body temperature reaches 4 and health drains from 95 to 0 between 180 s and 420 s; the player dies before the first dawn. Spawn gives no torch and the only warmth is a 100-wood campfire. In Rust the first night is dark, not lethal. | Design decision for Xipz |
| R2 | First minute online | Start kit and bag disagree | Join a server: the hotbar shows a rock; the server holds a pistol, 40 ammo, 100 wood and 100 stone. Hold LMB on a tree: the hotbar gains wood the server never grants (open A). After a death the server kit is a rock. | Multiplayer |
| R3 | First base | No tool cupboard | There is no building privilege and no upkeep store, so decay runs on every piece while you play: about 25 minutes for a wood foundation, 8 for a sleeping bag (open C). | Design |
| R4 | First loot | Nowhere to store it | No storage item exists in solo (`__iconList` has no box). Online, the clan box is the only storage and the player's bag lives only in a 5-minute in-memory reconnect window (`ReconnectCache`) keyed to the browser tab: close the tab or wait 5 minutes and the bag is gone; a server restart drops every bag and clan box (`Simulation.save()` keeps structures, nodes, trade posts and the fleet only). The base survives; the progress carried in it does not. | Multiplayer / design |
| R5 | First death online | No way back to the base | Online death drops the bag as loot and respawns at the world spawn with a rock; sleeping bags are refused by the server (open D). Solo now wakes at the bag with the inventory. | Multiplayer |
| R6 | Workbench 2 and 3 | Promised items with no source | The shotgun ("Workbench 2") and sniper ("Workbench 3") have no recipe and no loot entry, and shotgun shells have no source: only the sandbox kit holds them. | Weapons |
| R7 | First furnace | Outputs with no use | The furnace smelts sulfur ore into sulfur that no recipe consumes. Wool ("cloth and bedding"), eggs and slime gel are dropped or produced and also unused. **Addressed on the content lane:** sulfur makes gunpowder for pistol rounds and shotgun shells, wool spins into cloth, slime gel makes a gel salve, eggs fry at the campfire (`verify-byproducts`). Shells now have a source; the shotgun and sniper in R6 still have none. | Content |

## Chains that held

Measured in the same walk, nothing to fix:

- Gather: three rock swings on an oak gave 15 wood; the node depleted.
- Craft receipts: 7 crafts from Q, each toast matched the item added; wood,
  stone and cloth spent matched the recipe table exactly (800 / 200 / 30).
- Door: E opens and closes, the save keeps the open state.
- Campfire: E opens the cook panel; one meat became one Cooked Meat; standing
  2.2 m from the fire raised body temperature from 12 to 27.6 in one second.
- Furnace: E opens the craft panel at "near furnace"; one batch spent 10 ore
  and added 10 fragments, matching its toast.
- Tier gate: Workbench 1 placed and opened with E; a tier-1 recipe stays
  disabled without the tier-1 book.
- Animals: a pig flees from a sprinting player; chased and struck with the
  rock it died and paid 3 meat and 1 hide. A wolf alerts, pursues and bites.
- Death: inventory kept; respawn at the bag (now) or the world spawn.
- Day/night: away from fire, temperature fell to 5.6 at night and health
  drained from 100 to 90.8 over two game hours.
- Save and reload: 9 placed pieces, open door, campfire fuel, bag counts and
  clock all came back.
- Loot: E on a barrel paid its roll and depleted it.
- Vehicles: a buggy kit deployed, boarded with E, drove 20.6 m and exited.
- Sailing: a moored raft boarded from the water, paddled 19.7 m, exited into
  the water.
- Clan and trade post (online): `clan-panel-test` and `shop-panel-test`
  drive both panels end to end and pass.

## Checks run

On the final tree, one focused `verify-all` run (not the full gate):
`verify-gpu-render`, `verify-build`, `verify-confluence`, `verify-building`,
`building-test`, `mechanics-test`, `verify-vertical-world`, `creature-test`,
`verify-creature-ai`, `verify-flyers`, `verify-trapping`, `verify-monuments`,
`verify-cooking`, `verify-survival`, `verify-save-load`, `verify-save-compat`,
`verify-upkeep`, `verify-armour`, `verify-hud`, `verify-inventory-crafting`,
`starter-journey-test`, every `verify-net*`, `verify-multiplayer-browser`,
`door-panel-test`, `clan-panel-test`, `shop-panel-test`,
`net-smelt-menu-test`, `verify-menu-sandbox`, `verify-mobile-input`,
`verify-soak`: 41 batteries green. `verify-confluence` was also run 3 times
(0 red) and once against `44282c8` (13 of 15 checks red).
