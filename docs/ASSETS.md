# GRIT third-party assets

Every asset shipped under `public/assets/` with its source and licence.
Only CC0 or royalty-free assets are allowed. Raw downloads are staged in
`tools/staging/` (git-ignored); the build scripts in `tools/` turn them into
the shipped GLBs, so every shipped file can be regenerated.

## First-person viewmodel set (`public/assets/models/fp/`)

Built by `tools/build-fp-body.py` (body) and `tools/build-fp-guns.py`
(manifests `tools/fp-guns.json`, `tools/fp-tools.json`) in headless Blender
5.3. The scripts normalise each model (grip at the origin, business end -Z,
real-world size), split moving parts into named nodes (`mag`, `slide`,
`pump`, `bolt`, `head`, `string`) and add socket empties (`muzzle`, `sight`,
`grip_l`, `eject`, `tip`, `nock`, `tip_t`, `tip_b`).

| File | Source asset | Author | Licence | Source URL |
|---|---|---|---|---|
| `fp_body.glb` | Universal Animation Library, `UAL1_Standard` mannequin (rigged, 65-bone UE-style skeleton with fingers; head/neck/legs removed, jacket/glove materials added) | Quaternius | CC0 1.0 | https://quaternius.com/packs/universalanimationlibrary.html (GLB mirror: https://hydecogames.com/art/models/data/glb/quaternius-universal-animation-library/ual1_standard.glb) |
| `pistol.glb` | Ultimate Gun Pack, `Pistol_1` | Quaternius | CC0 1.0 | https://opengameart.org/content/low-poly-guns-pack |
| `luger.glb` | Ultimate Gun Pack, `Pistol_5` | Quaternius | CC0 1.0 | same |
| `uzi.glb` | Ultimate Gun Pack, `SubmachineGun_1` | Quaternius | CC0 1.0 | same |
| `suomi.glb` | Ultimate Gun Pack, `SubmachineGun_2` | Quaternius | CC0 1.0 | same |
| `rifle.glb` | Ultimate Gun Pack, `AssaultRifle2_1` | Quaternius | CC0 1.0 | same |
| `m16.glb` | Ultimate Gun Pack, `AssaultRifle2_2` | Quaternius | CC0 1.0 | same |
| `ak47.glb` | Ultimate Gun Pack, `AssaultRifle_2` | Quaternius | CC0 1.0 | same |
| `shotgun.glb` | Ultimate Gun Pack, `Shotgun_1` | Quaternius | CC0 1.0 | same |
| `sniper.glb` | Ultimate Gun Pack, `SniperRifle_1` | Quaternius | CC0 1.0 | same |
| `hatchet.glb` (stone + metal hatchet) | Survival Pack, `Axe_Small` | Quaternius | CC0 1.0 | https://opengameart.org/content/lowpoly-survival-pack |
| `fireaxe.glb` | Survival Pack, `Axe` | Quaternius | CC0 1.0 | same |
| `knife.glb` | Survival Pack, `Knife` | Quaternius | CC0 1.0 | same |
| `torch.glb` | Survival Pack, `WoodenTorch_Fire` | Quaternius | CC0 1.0 | same |
| `pickaxe.glb` (stone + metal pickaxe) | Pickaxe | CreativeTrio | CC0 1.0 | https://poly.pizza/m/cJp88qPPLc |
| `machete.glb` | Machete | CreativeTrio | CC0 1.0 | https://poly.pizza/m/SMBU5kBYtZ |
| `sledge.glb` | Sledge Hammer | CreativeTrio | CC0 1.0 | https://poly.pizza/m/yfAhQ8PECT |
| `bow.glb` | Bow (static string hidden; the string is drawn live) | CreativeTrio | CC0 1.0 | https://poly.pizza/m/H6vbuPvWtg |
| `arrow.glb` | Arrow | CreativeTrio | CC0 1.0 | https://poly.pizza/m/dZVjrxZdaB |
| `katana.glb` | Low Poly Medieval Weapons, `katana` | Quaternius | CC0 1.0 | https://opengameart.org/content/low-poly-medieval-weapons (GLB mirror: hydecogames.com) |
| `battleaxe.glb` | Low Poly Medieval Weapons, `doubleaxe` | Quaternius | CC0 1.0 | same |
| `spear.glb` | Low Poly Medieval Weapons, `spear` | Quaternius | CC0 1.0 | same |

### Animation

The packs above ship no first-person clips (the UAL clips are third-person
and were dropped from `fp_body.glb`; the full 86-clip UAL1+UAL2 set stays
available under CC0 for third-person / multiplayer bodies). All first-person
motion is authored in code on the rigged body: two-bone IK onto grip sockets,
per-grip finger curls, and keyframed timelines in `src/game/fp/reload.ts`
(reload, pump, bolt, slide) and `src/game/fp/defs.ts` (melee swings, bow).

### Candidates reviewed and rejected

| Asset | Why not |
|---|---|
| Godot FPS Template arms (bukkbeek, MIT) | replaced: arms only, no hands that wrap a grip, untextured; previous viewmodel |
| WRAD ARMS (wriks, CC0) | bare skin, Half-Life style, no sleeves or gloves |
| Low Poly Arms Rigged (DevMops, CC0) | bare arms, FBX ships without the armature |
| PSX First Person Arms (Drillimpact, CC0) | PS1 pixel texture, clashes with the flat-colour world |
| CuiGames animated guns (royalty-free) | photoreal PBR, ~400 MB per pack, no-redistribution clause |
| Riclmbr 100 animated low-poly guns (CC0) | paid ($5.19): needs Xipz's OK to buy; would add authored mechanical clips |
| Quaternius Toon Shooter kit (CC0) | cartoon proportions |

## Creatures (`public/assets/models/creatures/`)

Converted from Quaternius FBX packs (CC0) by `tools/convert-creatures.sh`
(headless Blender, `tools/convert-creatures.py`). The packs are staged in
`tools/staging/creatures/` (git-ignored); the script keeps each rig, skin
weights and animation clips.

The upgraded species below also get a material pass: the material and
vertex colours are baked to a 512 px UV atlas, multiplied with a CC0 fur
grain and a height-ramped coat shade (per-species settings in
`tools/creature-materials.json`), and exported as one textured material.
The fur texture is fetched by `tools/fetch-creature-textures.py`.

| File | Source asset | Author | Licence | Source URL |
|---|---|---|---|---|
| `wolf.glb` | Animated Animals Vol. 2, `Wolf` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `cow.glb`, `pig.glb`, `sheep.glb`, `horse.glb` | Farm Animals, same names | Quaternius | CC0 1.0 | https://quaternius.com/packs/farmanimal.html (also https://opengameart.org/content/lowpoly-animated-farm-animal-pack) |
| `redfox.glb` | Low Poly Animals, `Red Fox` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `dog.glb`, `cat.glb` | Animated Animals Vol. 2, `Dog`, `Cat` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `pug.glb` | Farm Animals, `Pug` | Quaternius | CC0 1.0 | https://quaternius.com/packs/farmanimal.html |
| `eagle.glb` | Animated Animals Vol. 2, `Eagle` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `chick.glb`, `bird.glb` | Animals Pack (5 low-poly animals), `Chick`, `bird` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `piranha.glb` | Animated Animals Vol. 2, `Piranha` | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `whale.glb`, `fish.glb` | Animals Pack (5 low-poly animals), `Whale`, `Fish` (fish colours from the pack's `FishTexture.png`) | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimateanimatedanimals.html |
| `skeleton.glb`, `dragon.glb`, `bat.glb` | Animated Monsters, same names | Quaternius | CC0 1.0 | https://opengameart.org/content/lowpoly-animated-monsters |
| grain baked into the monsters above | `Plaster001` (skeleton bone), `Leather030` (dragon and bat hide) | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Plaster001, https://ambientcg.com/view?id=Leather030 |

The eagle, chick, bird, piranha, whale, fish and cat sources ship every
material as the default grey
(FBX, OBJ and .blend alike), so their colours are authored in
`tools/creature-materials.json` (`colors`, by source material name): the
eagle follows the pack's own preview render (brown wings, white head and
tail, yellow beak and claws), the chick is yellow with an orange beak and
feet, the bird a brown songbird with a yellow beak. The piranha follows the
same preview (rose body, cream belly), the whale is slate blue over a pale
belly, and the cat is black and white with pink ears as in the preview. The
fish keeps the pack's own palette: `basemap` samples `FishTexture.png`
through the source UVs before the fresh unwrap. The monsters' source materials ship
with alpha 0 (the game forced them opaque) and colours so dark that the
dragon and bat read black in game; they are re-authored from the pack's
preview render (maroon dragon and violet bat with yellow bellies, ivory
skeleton), with a per-species grain texture (`texture` in
`tools/creature-materials.json`). Every creature gets a fresh UV unwrap
before the bake: some sources ship all-zero UV layers. The bake runs on the GPU
(Cycles on CUDA, `tools/blender_gpu.py`).

Fur grain: Poly Haven `Faux Fur Geometric` diffuse (1K), photography by
colormass, processing by Rico Cilliers, CC0 1.0,
https://polyhaven.com/a/faux_fur_geometric.

The other creatures share the same Quaternius sources and pipeline without
the material pass. Before/after captures are in `docs/captures/creatures/`.

## Structures and foliage upgrades (`public/assets/models/`)

Built by `tools/build-prop-upgrades.py` (headless Blender) and
`tools/author-bush.py` (Python, numpy, Pillow) from CC0 sources staged by
`tools/fetch-art-sources.py`. The scripts write the final GLBs, so every
shipped file is reproducible. Before/after captures are in
`docs/captures/props/`.

The catalog merges each GLB into one geometry drawn with its first
material, so these props use one material each: the tent, fence and
workbench share a 512 px atlas (canvas, planks, rope, metal) composed in
Blender, and the bushes share `bush-atlas.png` (leaf spray, berries, bark).

| File | Source asset | Author | Licence | Source URL |
|---|---|---|---|---|
| `campfire-pit.glb` | Stone Fire Pit (decimated to 1.6k tris, 512 px diffuse) | Poly Haven | CC0 1.0 | https://polyhaven.com/a/stone_fire_pit |
| `tent.glb` | Ridge tent authored in Blender (sagging fly, flaps, poles, guy ropes, pegs; 281 tris); canvas from `Fabric030`, wood from `Planks012` | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Fabric030, https://ambientcg.com/view?id=Planks012 |
| `fence.glb` | Palisade section authored in Blender (posts, rails, uneven boards; 132 tris); wood from `Planks012` | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Planks012 |
| `workbench.glb` | Bench authored in Blender (top, shelf, vice, hammer; 156 tris) on the same atlas | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Planks012 |
| `bush_1.glb`, `bush_2.glb`, `bushberries_1.glb`, `bushberries_2.glb`, `bush-atlas.png` | Leaf-spray bushes authored by `tools/author-bush.py`; leaves from the `Leaf001` cut-out (colour + opacity), graded and arranged into a spray | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Leaf001 |

The old Kenney campfire, workbench, tent and fence GLBs are removed;
`src/world/assets.ts` no longer overrides their paths or scale, and the
bush scale (0.75) is baked into the new bush GLBs.

## Textured nature decor (`public/assets/models/`)

The flat-coloured Quaternius Ultimate Nature decor the world scatters most
(mossy rocks, fallen logs, mossy stump) is re-textured by
`tools/texture-decor.py` in headless Blender. Each model keeps its original
geometry, size and colours; the script smart-UV-projects a 512 px atlas and
bakes, with Cycles on the GPU (CUDA, `tools/blender_gpu.py`), each material's
own colour times the luminance grain of a CC0 ambientCG map, ambient
occlusion and a darker ground line. Originals and maps are staged by
`tools/fetch-art-sources.py`; the originals are byte-identical to the files
`tools/download-assets-v2.py` shipped. Captures: `docs/captures/decor/`.

| File | Source asset | Author | Licence | Source URL |
|---|---|---|---|---|
| `rock_moss_1.glb` to `rock_moss_4.glb`, `woodlog.glb`, `woodlog_moss.glb`, `treestump_moss.glb` | Ultimate Nature pack, same names (HydeCo CC0 GLB mirror) | Quaternius | CC0 1.0 | https://quaternius.com/packs/ultimatenature.html (mirror: https://hydecogames.com/art/models/data/glb/quaternius-ultimate-nature/) |
| grain maps baked into the above | `Rock058` (rock), `Moss002` (moss), `Bark014` (bark) | ambientCG | CC0 1.0 | https://ambientcg.com/view?id=Rock058, https://ambientcg.com/view?id=Moss002, https://ambientcg.com/view?id=Bark014 |

## Vehicles (`public/assets/models/`)

Naval Update. Loaded through the GLB catalog (`src/world/assets.ts`), which
bakes the scale (`GLB_SCALE`) and centres the base at y = 0 like every other
prop. The source raft is barge-scale (23.6 m); `raft: 0.2` brings it to a
4.7 x 2.4 x 0.86 m paddleable raft. The hull is symmetric, so forward is -z
by convention.

| File | Source asset | Author | Licence | Source URL |
|---|---|---|---|---|
| `raft.glb` | Raft (Low Poly Transport) | Quaternius | CC0 1.0 | https://poly.pizza/m/Hgf0R8s4Uo |

## Older assets

The world, creature, audio and icon assets predate this file; their sources
are listed in `tools/download-assets.py`, `tools/download-assets-v2.py`,
`tools/convert-creatures.sh` and `public/assets/audio/LICENSES.md`. The
realistic firearm GLBs in `public/assets/models/` (3dmodelscc0 Guns &
Explosives pack, CC0) and melee GLBs (3dmodelscc0 Melee Weapons pack, CC0)
are still used for world/loot display and icon baking, not for the
first-person view.
