#!/usr/bin/env python3
"""
Fetch the CC0 fur detail texture used by the creature material pass.

Poly Haven "Faux Fur Geometric" (CC0):
https://polyhaven.com/a/faux_fur_geometric
Photography by colormass, processing by Rico Cilliers.

Output: tools/staging/textures/fur/faux_fur_geometric_diff_1k.jpg
The staged file is git-ignored; tools/convert-creatures.sh reads it when
rebuilding the textured creature GLBs.

Safe to re-run: existing files are skipped.
"""
import os
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, 'tools', 'staging', 'textures', 'fur')
URL = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/faux_fur_geometric/faux_fur_geometric_diff_1k.jpg'
DEST = os.path.join(OUT, 'faux_fur_geometric_diff_1k.jpg')


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    if os.path.exists(DEST) and os.path.getsize(DEST) > 0:
        print('  skip', DEST)
        return
    print('  get ', URL)
    req = urllib.request.Request(URL, headers={'User-Agent': 'grit-asset-fetch'})
    with urllib.request.urlopen(req, timeout=120) as r, open(DEST, 'wb') as f:
        f.write(r.read())


if __name__ == '__main__':
    main()
