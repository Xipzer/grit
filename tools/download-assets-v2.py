#!/usr/bin/env python3
"""
Download the GRIT v2 premium CC0 asset set.

Sources (all CC0 1.0, no credit required):
  - HydeCo GLB mirror of Quaternius / Kenney / skywolf packs:
      https://hydecogames.com/art/models/data/<glb path from index.json>
  - 3dmodelscc0 "Free CC0 Guns & Explosives Pack" (realistic firearms):
      https://github.com/BoQsc/cc0-guns-explosives-pack-glb/releases/download/0/Guns.Explosives_glb.zip

Output: public/assets/models/<name>.glb (self-contained GLBs)
Safe to re-run: existing files are skipped.
"""
import os
import sys
import time
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(BASE, 'public', 'assets', 'models')
HYDECO = 'https://hydecogames.com/art/models/data/'

# name -> glb path (from hydecogames.com/art/models/data/index.json)
GLBS = {
    # ---- Quaternius Ultimate Nature (consistent stylized environment) ----
    # Broadleaf trees (oak family)
    'commontree_1': 'glb/quaternius-ultimate-nature/commontree_1.glb',
    'commontree_2': 'glb/quaternius-ultimate-nature/commontree_2.glb',
    'commontree_3': 'glb/quaternius-ultimate-nature/commontree_3.glb',
    'commontree_4': 'glb/quaternius-ultimate-nature/commontree_4.glb',
    'commontree_5': 'glb/quaternius-ultimate-nature/commontree_5.glb',
    'birchtree_1': 'glb/quaternius-ultimate-nature/birchtree_1.glb',
    'birchtree_2': 'glb/quaternius-ultimate-nature/birchtree_2.glb',
    'birchtree_3': 'glb/quaternius-ultimate-nature/birchtree_3.glb',
    'birchtree_4': 'glb/quaternius-ultimate-nature/birchtree_4.glb',
    'birchtree_5': 'glb/quaternius-ultimate-nature/birchtree_5.glb',
    'willow_1': 'glb/quaternius-ultimate-nature/willow_1.glb',
    'willow_2': 'glb/quaternius-ultimate-nature/willow_2.glb',
    'willow_3': 'glb/quaternius-ultimate-nature/willow_3.glb',
    'willow_4': 'glb/quaternius-ultimate-nature/willow_4.glb',
    'willow_5': 'glb/quaternius-ultimate-nature/willow_5.glb',
    # Pines
    'pinetree_1': 'glb/quaternius-ultimate-nature/pinetree_1.glb',
    'pinetree_2': 'glb/quaternius-ultimate-nature/pinetree_2.glb',
    'pinetree_3': 'glb/quaternius-ultimate-nature/pinetree_3.glb',
    'pinetree_4': 'glb/quaternius-ultimate-nature/pinetree_4.glb',
    'pinetree_5': 'glb/quaternius-ultimate-nature/pinetree_5.glb',
    # Dead trees (atmosphere + wood)
    'commontree_dead_1': 'glb/quaternius-ultimate-nature/commontree_dead_1.glb',
    'commontree_dead_2': 'glb/quaternius-ultimate-nature/commontree_dead_2.glb',
    'commontree_dead_3': 'glb/quaternius-ultimate-nature/commontree_dead_3.glb',
    'willow_dead_1': 'glb/quaternius-ultimate-nature/willow_dead_1.glb',
    'willow_dead_2': 'glb/quaternius-ultimate-nature/willow_dead_2.glb',
    # Bushes (berry bushes = loot)
    'bush_1': 'glb/quaternius-ultimate-nature/bush_1.glb',
    'bush_2': 'glb/quaternius-ultimate-nature/bush_2.glb',
    'bushberries_1': 'glb/quaternius-ultimate-nature/bushberries_1.glb',
    'bushberries_2': 'glb/quaternius-ultimate-nature/bushberries_2.glb',
    # Rocks
    'rock_1': 'glb/quaternius-ultimate-nature/rock_1.glb',
    'rock_2': 'glb/quaternius-ultimate-nature/rock_2.glb',
    'rock_3': 'glb/quaternius-ultimate-nature/rock_3.glb',
    'rock_4': 'glb/quaternius-ultimate-nature/rock_4.glb',
    'rock_5': 'glb/quaternius-ultimate-nature/rock_5.glb',
    'rock_6': 'glb/quaternius-ultimate-nature/rock_6.glb',
    'rock_7': 'glb/quaternius-ultimate-nature/rock_7.glb',
    'rock_moss_1': 'glb/quaternius-ultimate-nature/rock_moss_1.glb',
    'rock_moss_2': 'glb/quaternius-ultimate-nature/rock_moss_2.glb',
    'rock_moss_3': 'glb/quaternius-ultimate-nature/rock_moss_3.glb',
    'rock_moss_4': 'glb/quaternius-ultimate-nature/rock_moss_4.glb',
    # Grass
    'grass': 'glb/quaternius-ultimate-nature/grass.glb',
    'grass_2': 'glb/quaternius-ultimate-nature/grass_2.glb',
    'grass_short': 'glb/quaternius-ultimate-nature/grass_short.glb',
    # Stumps + logs
    'treestump': 'glb/quaternius-ultimate-nature/treestump.glb',
    'treestump_moss': 'glb/quaternius-ultimate-nature/treestump_moss.glb',
    'woodlog': 'glb/quaternius-ultimate-nature/woodlog.glb',
    'woodlog_moss': 'glb/quaternius-ultimate-nature/woodlog_moss.glb',
    # Plants + flowers
    'plant_1': 'glb/quaternius-ultimate-nature/plant_1.glb',
    'plant_2': 'glb/quaternius-ultimate-nature/plant_2.glb',
    'plant_3': 'glb/quaternius-ultimate-nature/plant_3.glb',
    'flowers': 'glb/quaternius-ultimate-nature/flowers.glb',
    # ---- skywolf CC0 props (stylized, consistent with Quaternius) ----
    'oil_barrel': 'glb/skywolf-cc0tree/oil_barrel.glb',
    'wooden_box': 'glb/skywolf-cc0tree/wooden_box.glb',
    'ammo_box_sk': 'glb/skywolf-cc0tree/ammo_box.glb',
    'jerry_can': 'glb/skywolf-cc0tree/jerry_can.glb',
    'medkit': 'glb/skywolf-cc0tree/medkit.glb',
    'dead_pine_tree': 'glb/skywolf-cc0tree/dead_pine_tree.glb',
    'sm_pine_tree': 'glb/skywolf-cc0tree/sm_pine_tree.glb',
    'tree_1': 'glb/skywolf-cc0tree/tree_1.glb',
    'trash_can': 'glb/skywolf-cc0tree/trash_can.glb',
    'combat_knife': 'glb/skywolf-cc0tree/combat_knife.glb',
    'crowbar': 'glb/skywolf-cc0tree/crowbar.glb',
    'fire_axe': 'glb/skywolf-cc0tree/fire_axe.glb',
    'flashlight': 'glb/skywolf-cc0tree/flashlight.glb',
    'molotov': 'glb/skywolf-cc0tree/molotov.glb',
    'grenade': 'glb/skywolf-cc0tree/grenade_-_pineapple.glb',
    'handgun_clip': 'glb/skywolf-cc0tree/handgun_clip.glb',
    # ---- Kenney Survival Kit (tools, campfire, workbench, crates) ----
    'campfire_pit': 'glb/kenney-survival-kit/campfire-pit.glb',
    'workbench': 'glb/kenney-survival-kit/workbench.glb',
    'box_large': 'glb/kenney-survival-kit/box-large.glb',
    'tent': 'glb/kenney-survival-kit/tent.glb',
    'fence': 'glb/kenney-survival-kit/fence.glb',
    'tool_axe': 'glb/kenney-survival-kit/tool-axe.glb',
    'tool_axe_up': 'glb/kenney-survival-kit/tool-axe-upgraded.glb',
    'tool_pickaxe': 'glb/kenney-survival-kit/tool-pickaxe.glb',
    'tool_pickaxe_up': 'glb/kenney-survival-kit/tool-pickaxe-upgraded.glb',
    'tool_hammer': 'glb/kenney-survival-kit/tool-hammer.glb',
    'tool_hammer_up': 'glb/kenney-survival-kit/tool-hammer-upgraded.glb',
    'tool_shovel': 'glb/kenney-survival-kit/tool-shovel.glb',
    'tool_shovel_up': 'glb/kenney-survival-kit/tool-shovel-upgraded.glb',
}

GUNS_ZIP = 'https://github.com/BoQsc/cc0-guns-explosives-pack-glb/releases/download/0/Guns.Explosives_glb.zip'
STAGING = os.path.join(BASE, 'tools', 'staging')


def fetch(url: str, dest: str) -> None:
    tmp = dest + '.part'
    req = urllib.request.Request(url, headers={'User-Agent': 'grit-assets/1.0'})
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, 'wb') as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
    os.replace(tmp, dest)


def main() -> int:
    os.makedirs(MODELS, exist_ok=True)
    os.makedirs(STAGING, exist_ok=True)
    ok = skip = fail = 0
    for name, path in GLBS.items():
        dest = os.path.join(MODELS, name + '.glb')
        if os.path.exists(dest) and os.path.getsize(dest) > 1000:
            skip += 1
            continue
        try:
            fetch(HYDECO + path, dest)
            print(f'OK   {name:22s} {os.path.getsize(dest) // 1024} KB')
            ok += 1
        except Exception as e:  # noqa: BLE001
            print(f'FAIL {name:22s} {e}')
            fail += 1
        time.sleep(0.15)

    # Guns zip (kept in staging; extracted by a follow-up step).
    gz = os.path.join(STAGING, 'Guns.Explosives_glb.zip')
    if not (os.path.exists(gz) and os.path.getsize(gz) > 100_000_000):
        print('downloading guns zip...')
        try:
            fetch(GUNS_ZIP, gz)
            print(f'OK   guns zip {os.path.getsize(gz) // (1 << 20)} MB')
        except Exception as e:  # noqa: BLE001
            print(f'FAIL guns zip {e}')
            fail += 1
    else:
        print(f'skip guns zip ({os.path.getsize(gz) // (1 << 20)} MB)')

    print(f'done: {ok} downloaded, {skip} skipped, {fail} failed')
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
