#!/usr/bin/env python3
"""
Download the GRIT asset set from Poly Haven (all CC0 / public domain).

Usage: python3 tools/download-assets.py
Output: public/assets/textures/*.jpg, public/assets/models/<name>/...
Safe to re-run: existing files are skipped.

Sources (CC0 1.0, no credit required):
  Textures: https://polyhaven.com/textures  (1K JPG, diffuse + normal)
  Models:   https://polyhaven.com/models    (1K glTF + bin + textures)
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(BASE, 'public', 'assets')
DL = 'https://dl.polyhaven.org/file/ph-assets'
API = 'https://api.polyhaven.com'

# id -> (diffuse file, normal file) — 1K JPG
TEXTURES = {
    'leafy_grass': 'grass',
    'forest_floor': 'forest_floor',
    'dirt': 'dirt',
    'gray_rocks': 'rock',
    'rocky_terrain_02': 'rock_terrain',
    'coast_sand_01': 'sand',
    'snow_02': 'snow',
    'bark_brown_01': 'bark',
    'forest_leaves_02': 'leaves',
    'oak_wood_planks': 'planks',
    'rough_wood': 'raw_wood',
}

# Poly Haven model ids (1K glTF)
MODELS = [
    'rock_09',            # stone / ore node
    'stone_01',           # small rock
    'boulder_01',         # large boulder
    'Barrel_01',          # red oil barrel (roadside loot)
    'wooden_crate_01',    # wooden crate
    'old_military_crate', # military crate
    'ammo_box',           # ammo box
    'grass_medium_01',    # grass clump
    'grass_bermuda_01',   # grass clump (alt)
    'shrub_02',           # bush
    'nettle_plant',       # hemp-like plant
    'fern_02',            # fern
    'tree_stump_01',      # tree stump (wood source)
]


def get(url: str, dest: str) -> None:
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print(f'  skip {dest}')
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for attempt in range(4):
        try:
            print(f'  get  {url}')
            req = urllib.request.Request(url, headers={'User-Agent': 'grit-assets/0.1'})
            with urllib.request.urlopen(req, timeout=120) as r, open(dest, 'wb') as f:
                f.write(r.read())
            print(f'       -> {os.path.getsize(dest) // 1024} KB')
            time.sleep(0.6)  # be polite to the CDN
            return
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) and attempt < 3:
                wait = 3 * (attempt + 1)
                print(f'       rate limited ({e.code}), retrying in {wait}s')
                time.sleep(wait)
                continue
            raise


def api_json(path: str) -> dict:
    """GET an API JSON endpoint with retry/backoff (the API rate-limits)."""
    url = f'{API}{path}'
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'grit-assets/0.1'})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) and attempt < 4:
                wait = 4 * (attempt + 1)
                print(f'  api rate limited ({e.code}), retrying in {wait}s')
                time.sleep(wait)
                continue
            raise
        except urllib.error.URLError as e:
            if attempt < 4:
                wait = 4 * (attempt + 1)
                print(f'  api network error ({e.reason}), retrying in {wait}s')
                time.sleep(wait)
                continue
            raise


def texture_url(tid: str, kind: str) -> str:
    """Resolve the real 1K JPG URL from the API (naming varies per asset)."""
    info = api_json(f'/files/{tid}')
    key = 'Diffuse' if kind == 'diffuse' else 'nor_gl'
    try:
        return info[key]['1k']['jpg']['url']
    except KeyError:
        # fall back to the common naming convention
        suffix = 'diff' if kind == 'diffuse' else 'nor_gl'
        return f'{DL}/Textures/jpg/1k/{tid}/{tid}_{suffix}_1k.jpg'


def main() -> None:
    print('== Textures (1K JPG) ==')
    for tid, name in TEXTURES.items():
        for kind in ('diffuse', 'normal'):
            dest = os.path.join(ASSETS, 'textures', f'{name}_{kind}.jpg')
            if os.path.exists(dest) and os.path.getsize(dest) > 0:
                print(f'  skip {dest}')
                continue
            url = texture_url(tid, kind)
            get(url, dest)

    print('== Models (1K glTF) ==')
    for mid in MODELS:
        info = api_json(f'/files/{mid}')
        g = info['gltf']['1k']['gltf']
        dest_dir = os.path.join(ASSETS, 'models', mid)
        # main gltf
        rel = os.path.basename(g['url'])
        get(g['url'], os.path.join(dest_dir, rel))
        # includes (bin + textures) — they reference relative paths
        for inc, meta in g.get('include', {}).items():
            if not isinstance(meta, dict) or 'url' not in meta:
                continue
            get(meta['url'], os.path.join(dest_dir, inc))

    total = 0
    for root, _, files in os.walk(ASSETS):
        for f in files:
            total += os.path.getsize(os.path.join(root, f))
    print(f'\nDone. {total // (1024 * 1024)} MB total in {ASSETS}')


if __name__ == '__main__':
    sys.exit(main())
