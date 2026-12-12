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
| H | Onboarding hint | "Press Q to craft · a campfire needs 100 wood" was still shown after the first craft with 200+ wood in the bag (`05-door-toggle.jpg`). Not investigated. | HUD |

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
