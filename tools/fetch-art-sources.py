#!/usr/bin/env python3
"""
Fetch the CC0 Poly Haven sources used by the art-fidelity prop upgrades.

Output: tools/staging/polyhaven/<id>/<gltf + bin + textures> (git-ignored).
The Blender build script tools/build-prop-upgrades.py reads them from there.

Poly Haven assets are CC0 1.0 (https://polyhaven.com/license).
Safe to re-run: existing files are skipped.
"""
import json
import os
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, 'tools', 'staging', 'polyhaven')
API = 'https://api.polyhaven.com'
UA = {'User-Agent': 'grit-asset-fetch'}

MODELS = [
    'stone_fire_pit',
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
