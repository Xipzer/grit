# Live tree sources

These live tree files are original GRIT geometry, not decimated downloads.
`tools/author-trees.py` builds every mesh and paints `live-tree-atlas.png`
from seeded curves, bark marks, individual lobed leaves and needle strokes.
There are no input images or third-party mesh parts. Run it from any directory
with Python 3, Pillow and NumPy. The generator writes:

| Files (one GLB per numbered variant) | Source construction |
|---|---|
| `commontree_1.glb` through `commontree_5.glb` | Buttressed stem, forked scaffold limbs and broadleaf sprays |
| `pinetree_1.glb` through `pinetree_5.glb` | Tapered leader, staggered whorls and needle sprays attached along each bough |
| `birchtree_1.glb` through `birchtree_5.glb` | Pale, lenticel-marked bark, rising forks and a narrow crown |
| `willow_1.glb` through `willow_5.glb` | Arching limbs with hanging shoots |

The existing IDs, ground origin and per-variant bounding dimensions come
from `f819470`. The generator is an offline authoring tool. It does not
participate in world generation, harvest rolls, collision or streaming.
Deadwood and photoscanned desert props have separate sources.

## Source diagnosis and review

`GRIT_URL=<vite-dev-url> node tools/tree-shots.cjs <output-prefix>` captures
the nearest live common oak and pine at seed 123. For each it renders the raw
GLB through an independent GLTFLoader (all processing and simplification
bypassed), the normalised and tinted runtime instance, and the world stand.
The side camera is at half tree height, 1.6 or 5.5 tree heights away. Each
raw/runtime pair shares the instance's rotation, scale, lights and camera.

On `f819470` the oak at (-66,-250) already had solid faceted lobes in its
source and the pine at (-74,-230) had separate solid skirts. Raw/runtime
triangle counts were 2952/2952 and 1920/1920. Neither live model went through
the photoscan simplifier. The replacement pair is 2840/2840 and 3508/3508.
