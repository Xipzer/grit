# Held viewmodel audit — BEFORE

Captured with `tools/held-shots.cjs` (before any placement changes).
Each row: what the screenshot shows and why it is wrong.

| Item | Before (observed) | Problem |
|---|---|---|
| stone/metal hatchet | handle diagonal across the view, head at the far end with the blade facing sideways | head perpendicular to the swing, not body-parallel; reads like carrying a hammer |
| stone/metal pickaxe | head is a horizontal bar across the top, handle diagonal | spike axis perpendicular to the swing direction; not body-parallel |
| machete | blade across the view | same diagonal carry |
| spear | shaft crosses the view diagonally from bottom-right | acceptable hold, but tip is off-centre and low |
| torch | flame at the far end | acceptable |
| bow | bow at the right screen edge, grip at the bottom corner, arc opening right | held in the wrong hand/side, held at the bottom limb, not centred; "backwards" |
| bow drawn | string pulled, arrow points up-left away from the crosshair | draw hand/bow side wrong, arrow not on the aim line |
| knife | tiny, bottom-right corner | barely visible, not a ready stance |
| fireaxe | head up, handle down-right | carried, not ready |
| katana | blade crosses the whole view like a fishing rod | not a ready stance |
| sledge | head at the top, handle like a walking stick | carried, not ready |
| battleaxe | same family | carried, not ready |
| rock | small, low-right | acceptable |
| food | can, low-right | acceptable |

## Root causes
1. Every tool is parented to the right arm at a fixed wrist offset with the handle along -z and a single `rotation.x = -0.15`; there is no per-item pose.
2. Melee GLBs are normalized grip-first but held with the same flat pose as tools.
3. The bow is parented to the right arm although a real archer holds the bow in the non-dominant hand and draws with the dominant one.
4. No reference for how modern FPS titles present each class.

## Next
Apply the reference spec from `docs/research/aaa-viewmodel-reference.md` and
`docs/research/oss-viewmodel-rigs.md` via a per-item pose table, then re-shoot
with the same tool and diff against these images.
