#!/usr/bin/env python3
"""
Fetch the CC0 sources used by the art-fidelity prop upgrades.

Output (git-ignored):
  tools/staging/polyhaven/<id>/<gltf + bin + textures>   Poly Haven models
  tools/staging/ambientcg/<id>/<id>_1K-PNG_<map>.png       ambientCG maps
  tools/staging/quaternius-nature/<name>.glb              Quaternius originals
The build scripts (tools/build-prop-upgrades.py, tools/author-bush.py,
tools/texture-decor.py) read
them from there.

Poly Haven and ambientCG assets are CC0 1.0
(https://polyhaven.com/license, https://docs.ambientcg.com/license/).
Safe to re-run: existing files are skipped.
"""
import io
import json
import os
import urllib.request
import zipfile

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGE = os.path.join(BASE, 'tools', 'staging')
OUT = os.path.join(STAGE, 'polyhaven')
ACG = os.path.join(STAGE, 'ambientcg')
API = 'https://api.polyhaven.com'
UA = {'User-Agent': 'grit-asset-fetch'}

MODELS = [
    'stone_fire_pit',
]

# ambientCG materials: only the listed maps are extracted from each zip.
ACG_MATERIALS = {
    'Leaf001': ['Color', 'Opacity'],   # broadleaf cut-outs for bush sprays
    'Fabric030': ['Color'],            # woven canvas for the tent
    'Planks012': ['Color'],            # weathered planks for fence and tent
    'Rock058': ['Color'],              # grey stone for the decor rocks
    'Moss002': ['Color'],              # moss patches on rocks, stumps, logs
    'Bark014': ['Color'],              # bark for logs and stumps
    'Plaster001': ['Color'],           # bone grain for the skeleton
    'Leather030': ['Color'],           # pebbled hide for the dragon and bat
}


# Quaternius Ultimate Nature originals (HydeCo CC0 GLB mirror, the same files
# tools/download-assets-v2.py shipped), re-textured by tools/texture-decor.py.
HYDECO = 'https://hydecogames.com/art/models/data/glb/quaternius-ultimate-nature/'
NATURE = os.path.join(STAGE, 'quaternius-nature')
NATURE_MODELS = ['rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4',
                 'woodlog', 'woodlog_moss', 'treestump_moss']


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
    print('  got', os.path.relpath(dest, STAGE))


def get_acg(aid: str, maps: list) -> None:
    d = os.path.join(ACG, aid)
    want = {m: os.path.join(d, f'{aid}_1K-PNG_{m}.png') for m in maps}
    if all(os.path.exists(p) for p in want.values()):
        return
    url = f'https://ambientcg.com/get?file={aid}_1K-PNG.zip'
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=300) as r:
        data = r.read()
    os.makedirs(d, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for m, dest in want.items():
            name = os.path.basename(dest)
            with z.open(name) as src, open(dest, 'wb') as f:
                f.write(src.read())
            print('  got', os.path.relpath(dest, STAGE))


def main() -> None:
    for mid in MODELS:
        info = api_json(f'/files/{mid}')
        g = info['gltf']['1k']['gltf']
        d = os.path.join(OUT, mid)
        get(g['url'], os.path.join(d, os.path.basename(g['url'])))
        for rel, inc in g.get('include', {}).items():
            get(inc['url'], os.path.join(d, rel))
    for aid, maps in ACG_MATERIALS.items():
        get_acg(aid, maps)
    for name in NATURE_MODELS:
        get(HYDECO + name + '.glb', os.path.join(NATURE, name + '.glb'))


if __name__ == '__main__':
    main()
