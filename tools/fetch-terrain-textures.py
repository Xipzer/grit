#!/usr/bin/env python3
"""
Fetch the GRIT terrain texture set (Poly Haven, CC0) at 2K.

Each terrain layer gets a diffuse and an OpenGL normal map:
  public/assets/terrain/<layer>_diff.jpg
  public/assets/terrain/<layer>_nor.jpg

Safe to re-run: existing files are skipped.
"""
import json
import os
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, 'public', 'assets', 'terrain')
API = 'https://api.polyhaven.com'
RES = '2k'

# terrain layer -> Poly Haven texture id
LAYERS = {
    'grass': 'rocky_terrain_02',      # lush meadow grass
    'forest': 'forrest_ground_01',    # mossy forest floor with twigs
    'dirt': 'brown_mud_leaves_01',    # wet earth, leaf litter
    'rock': 'aerial_rocks_02',        # broken rock / cliff
    'gravel': 'gray_rocks',           # scree and stony slopes
    'sand': 'aerial_beach_01',        # rippled beach / dune sand
    'snow': 'snow_02',                # packed snow
    'dry': 'withered_grass',          # dry steppe at biome edges
}


def api_json(path: str) -> dict:
    req = urllib.request.Request(API + path, headers={'User-Agent': 'grit-asset-fetch'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def get(url: str, dest: str) -> None:
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print('  skip', dest)
        return
    print('  get ', url)
    req = urllib.request.Request(url, headers={'User-Agent': 'grit-asset-fetch'})
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, 'wb') as f:
        f.write(r.read())


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    for layer, tid in LAYERS.items():
        info = api_json(f'/files/{tid}')
        diff = info['Diffuse'][RES]['jpg']['url']
        nor = info['nor_gl'][RES]['jpg']['url']
        get(diff, os.path.join(OUT, f'{layer}_diff.jpg'))
        get(nor, os.path.join(OUT, f'{layer}_nor.jpg'))


if __name__ == '__main__':
    main()


def shrink(size: int = 1024) -> None:
    """Resample the 2K sources to the runtime layer size (smaller download)."""
    from PIL import Image
    for f in os.listdir(OUT):
        if not f.endswith('.jpg'):
            continue
        p = os.path.join(OUT, f)
        im = Image.open(p)
        if im.size[0] == size:
            continue
        im.convert('RGB').resize((size, size), Image.LANCZOS).save(p, quality=90)
        print('  shrink', f)


if __name__ == '__main__':
    shrink()
