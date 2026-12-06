#!/usr/bin/env python3
"""
Fetch the realistic Poly Haven nature props (CC0) as 1K glTF.

Output: public/assets/models/ph/<id>/<files>  (gltf + bin + textures,
relative paths preserved). The runtime decimates each mesh to a game
triangle budget (src/world/assets.ts, PH_MODELS).

Safe to re-run: existing files are skipped.
"""
import json
import os
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, 'public', 'assets', 'models', 'ph')
API = 'https://api.polyhaven.com'
UA = {'User-Agent': 'grit-asset-fetch'}

MODELS = [
    # rocks
    'rock_07', 'rock_09', 'stone_01', 'rock_moss_set_01',
    'namaqualand_boulder_02', 'namaqualand_boulder_05',
    # wood
    'tree_stump_01', 'tree_stump_02', 'dead_tree_trunk', 'dry_branches_medium_01',
    # plants
    'fern_02', 'shrub_02', 'shrub_03', 'shrub_04', 'nettle_plant',
    'dandelion_01', 'shrub_sorrel_01',
    # arid
    'quiver_tree_02', 'dead_quiver_trunk', 'crystalline_iceplant', 'wild_rooibos_bush',
    'dead_quiver_branch_01',
    # loot containers
    'Barrel_01', 'wooden_crate_01', 'old_military_crate', 'ammo_box',
]


def api_json(path: str) -> dict:
    req = urllib.request.Request(API + path, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def get(url: str, dest: str) -> None:
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=180) as r, open(dest, 'wb') as f:
        f.write(r.read())
    print('  got', os.path.relpath(dest, OUT))


def main() -> None:
    for mid in MODELS:
        info = api_json(f'/files/{mid}')
        g = info['gltf']['1k']['gltf']
        d = os.path.join(OUT, mid)
        get(g['url'], os.path.join(d, os.path.basename(g['url'])))
        for rel, inc in g.get('include', {}).items():
            get(inc['url'], os.path.join(d, rel))


if __name__ == '__main__':
    main()
