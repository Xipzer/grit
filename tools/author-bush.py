"""Build GRIT's bushes: the plain leafy bushes and the berry bushes.

Each bush is a rounded cluster of leaf-spray cards plus (berry bushes) small
berry clusters, all in ONE primitive on ONE material: the catalog merges a
GLB into a single geometry with its first material, so a second material
would be dropped in game.

The atlas public/assets/models/bush-atlas.png is composed here from the
CC0 ambientCG `Leaf001` cut-out (staged by tools/fetch-art-sources.py):
leaves are graded to several greens and arranged along a twig into a spray,
with a berry patch and a bark patch in the right-hand strip.

Run with Python 3, numpy and Pillow. No game-time work.
Output: public/assets/models/{bush_1,bush_2,bushberries_1,bushberries_2}.glb
        public/assets/models/bush-atlas.png
"""
from pathlib import Path
import json
import math
import random
import struct
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / 'public/assets/models'
LEAF = ROOT / 'tools/staging/ambientcg/Leaf001'
ATLAS = 'bush-atlas.png'
S = 512
TAU = 2 * math.pi

# Atlas regions in UV space (glTF: v grows downwards).
SPRAY_U = (0 / S, 440 / S)
SPRAY_V = (506 / S, 6 / S)        # base of the twig at the bottom
BERRY_UV = (480 / S, 64 / S)      # centre of the berry patch
BARK_UV = (480 / S, 400 / S)      # centre of the bark patch


def build_atlas():
    col = Image.open(LEAF / 'Leaf001_1K-PNG_Color.png').convert('RGB')
    op = Image.open(LEAF / 'Leaf001_1K-PNG_Opacity.png').convert('L')
    leaf = col.copy()
    leaf.putalpha(op)
    leaf = leaf.crop((49, 106, 471, 884))          # one leaf, tip up, stalk down
    rng = random.Random(5)
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0))

    def graded(tint, size, angle):
        a = np.asarray(leaf).astype(float)
        a[..., :3] *= np.array(tint)[None, None, :]
        im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), 'RGBA')
        im = im.resize((int(size * 422 / 778), int(size)), Image.LANCZOS)
        return im.rotate(angle, resample=Image.BICUBIC, expand=True)

    greens = [(.55, .78, .42), (.47, .70, .36), (.62, .80, .40), (.42, .62, .33), (.58, .74, .34)]
    # Twig up the middle of the spray region.
    d = ImageDraw.Draw(out)
    cx = 220
    d.line([(cx, 505), (cx - 6, 300), (cx + 4, 120), (cx, 30)], fill=(74, 54, 36, 255), width=7)
    # Leaves alternate along the twig, angled outward, largest near the base.
    for i in range(11):
        t = i / 10
        y = 470 - t * 420
        side = -1 if i % 2 else 1
        size = 210 - 70 * t + rng.uniform(-15, 15)
        ang = -side * (58 - 30 * t + rng.uniform(-8, 8))
        im = graded(greens[rng.randrange(len(greens))], size, ang)
        # Stalk end of the rotated leaf sits on the twig.
        sx = cx + side * (im.width * .42) - im.width / 2
        sy = y - im.height * .62
        out.alpha_composite(im, (int(max(0, min(S - 72 - im.width, sx))), int(max(0, sy))))
    tip = graded(greens[0], 150, rng.uniform(-6, 6))
    out.alpha_composite(tip, (int(cx - tip.width / 2), 0))

    # Right strip: berries (top) and bark (bottom), fully opaque.
    strip = Image.new('RGBA', (64, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(strip)
    sd.rectangle([0, 0, 63, 127], fill=(96, 8, 14, 255))
    for k in range(8, 0, -1):
        c = (int(96 + 120 * (1 - k / 8)), int(8 + 40 * (1 - k / 8)), int(14 + 30 * (1 - k / 8)), 255)
        sd.ellipse([32 - k * 4 - 6, 52 - k * 4, 32 + k * 4 - 6, 52 + k * 4], fill=c)
    noise = np.random.default_rng(3).normal(0, 10, (S - 256, 64, 1))
    bark = np.clip(np.array([78, 58, 40])[None, None, :] + noise, 0, 255).astype(np.uint8)
    strip.paste(Image.fromarray(bark, 'RGB').convert('RGBA'), (0, 256))
    out.alpha_composite(strip, (S - 64, 0))

    # Bleed colour into transparent texels so mipmaps keep green edges.
    a = np.asarray(out).astype(float)
    alpha = a[..., 3:] / 255
    rgb = a[..., :3] * alpha
    w = alpha.copy()
    for _ in range(6):
        rgb_b = np.asarray(Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(4))).astype(float)
        w_b = np.asarray(Image.fromarray((w[..., 0] * 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(4))).astype(float)[..., None] / 255
        rgb = np.where(w > 0.01, rgb, rgb_b)
        w = np.maximum(w, (w_b > 0.01).astype(float))
    fill = np.where(alpha > 0.01, a[..., :3], rgb / np.maximum(w, 1e-3) * np.where(w > 0, 1, 0))
    final = np.dstack([np.clip(fill, 0, 255), a[..., 3]]).astype(np.uint8)
    Image.fromarray(final, 'RGBA').save(DIR / ATLAS, optimize=True)


def v(x, y, z):
    return np.array((x, y, z), dtype=float)


def unit(x):
    return x / max(np.linalg.norm(x), 1e-12)


UP = v(0, 1, 0)


class Bush:
    def __init__(self, seed, width, height, sprays, berries=0):
        self.r = random.Random(seed)
        self.width, self.height = width, height
        self.sprays, self.berries = sprays, berries
        self.pos, self.normal, self.uv, self.indices = [], [], [], []
        self.centre = v(0, height * .42, 0)

    def round_normal(self, p, bias):
        """Normals from the bush centre: the cluster shades as one volume."""
        return unit(unit(p - self.centre) + bias)

    def spray(self, p, d, length, width):
        """One bent, tapered leaf-spray card, randomly mirrored."""
        along = unit(d)
        right = unit(np.cross(along, UP))
        if np.linalg.norm(right) < 1e-6:
            right = v(1, 0, 0)
        lift = unit(np.cross(right, along))
        roll = self.r.uniform(-1.1, 1.1)
        side = right * math.cos(roll) + lift * math.sin(roll)
        flip = self.r.random() < .5
        start = len(self.pos)
        for t, span in [(0, .8), (.55, 1), (1, .8)]:
            center = p + along * length * t + lift * (.12 * length * math.sin(math.pi * t))
            for k in [-1, 1]:
                q = center + side * k * span * width * .5 - lift * (width * .1)
                self.pos.append(q)
                self.normal.append(self.round_normal(q, UP * .35))
                u = (k + 1) / 2
                if flip:
                    u = 1 - u
                self.uv.append((SPRAY_U[0] + u * (SPRAY_U[1] - SPRAY_U[0]), SPRAY_V[0] + (SPRAY_V[1] - SPRAY_V[0]) * t))
        # Both windings, sharing the outward round normals, on a single-sided
        # material: three.js flips the normal on back faces of a double-sided
        # material, which shades half the leaves as the dark interior.
        for j in [0, 1]:
            q = start + j * 2
            self.indices.extend((q, q + 2, q + 1, q + 1, q + 2, q + 3))
            self.indices.extend((q, q + 1, q + 2, q + 1, q + 3, q + 2))

    def berry(self, p, size):
        """Octahedron berry on the opaque berry patch of the atlas."""
        start = len(self.pos)
        for dd in [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]:
            self.pos.append(p + v(*dd) * size)
            self.normal.append(v(*dd))
            self.uv.append(BERRY_UV)
        for a, b, c in [(0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4),
                        (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5)]:
            self.indices.extend((start + a, start + b, start + c))

    def shape(self):
        r = self.r
        core = max(3, self.sprays // 12)
        # Woody core: sprays rising from the base.
        for i in range(core):
            a = TAU * i / core + r.uniform(-.4, .4)
            d = v(math.cos(a) * .5, r.uniform(.75, 1.0), math.sin(a) * .5)
            tip = unit(d) * self.height * r.uniform(.45, .65)
            for k in range(2):
                self.spray(tip * (k / 2), d, self.height * .5, self.width * .4)
        # Body sprays over a rounded volume, facing outward.
        for i in range(self.sprays - core * 2):
            a = r.uniform(0, TAU)
            y = r.uniform(.12, 1.0) ** .75
            rad = math.sqrt(max(0, 1 - y * y)) * (.36 + .08 * r.random())
            p = v(math.cos(a) * rad * self.width, y * self.height * .78, math.sin(a) * rad * self.width)
            out = v(math.cos(a), r.uniform(.2, 1.0), math.sin(a))
            self.spray(p, out + v(0, .3, 0), r.uniform(.3, .44) * self.height, r.uniform(.3, .42) * self.width)
        for i in range(self.berries):
            a = r.uniform(0, TAU)
            y = r.uniform(.25, .9)
            rad = math.sqrt(max(0, 1 - y * y)) * .42 * self.width
            base = v(math.cos(a) * rad, y * self.height * .8, math.sin(a) * rad)
            # Clusters of three so berries read at a distance.
            for _ in range(3):
                self.berry(base + v(r.uniform(-.03, .03), r.uniform(-.03, .03), r.uniform(-.03, .03)),
                           .02 + .01 * r.random())

    def write(self, name, footprint, height):
        pts = np.array(self.pos)
        off = np.array([(pts[:, 0].min() + pts[:, 0].max()) / 2, pts[:, 1].min(),
                        (pts[:, 2].min() + pts[:, 2].max()) / 2])
        pts -= off
        # Fit the catalog envelope exactly (the game does not rescale these).
        span = pts.max(axis=0) - pts.min(axis=0)
        pts *= np.array([footprint / max(span[0], span[2]), height / span[1], footprint / max(span[0], span[2])])
        views, acc, buf = [], [], bytearray()

        def add(arr, kind, comp, extra=None):
            offset = len(buf)
            raw = arr.tobytes()
            buf.extend(raw)
            buf.extend(b'\0' * (-len(buf) % 4))
            views.append(dict(buffer=0, byteOffset=offset, byteLength=len(raw)))
            a = dict(bufferView=len(views) - 1, componentType=comp, count=len(arr), type=kind)
            if extra:
                a.update(extra)
            acc.append(a)
            return len(acc) - 1

        pa = add(pts.astype('<f4'), 'VEC3', 5126, extra=dict(min=pts.min(axis=0).tolist(), max=pts.max(axis=0).tolist()))
        na = add(np.array(self.normal, dtype='<f4'), 'VEC3', 5126)
        ua = add(np.array(self.uv, dtype='<f4'), 'VEC2', 5126)
        ia = add(np.array(self.indices, dtype='<u2'), 'SCALAR', 5123)
        mat = dict(name='bush_leaves', doubleSided=False, alphaMode='MASK', alphaCutoff=.4,
                   pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicFactor=0, roughnessFactor=.9))
        doc = dict(asset=dict(version='2.0', generator='GRIT bush author'), scene=0, scenes=[dict(nodes=[0])],
                   nodes=[dict(mesh=0, name=name)],
                   meshes=[dict(primitives=[dict(attributes=dict(POSITION=pa, NORMAL=na, TEXCOORD_0=ua), indices=ia, material=0)])],
                   materials=[mat], textures=[dict(source=0)], images=[dict(uri=ATLAS)],
                   buffers=[dict(byteLength=len(buf))], bufferViews=views, accessors=acc)
        data = json.dumps(doc, separators=(',', ':')).encode()
        data += b' ' * (-len(data) % 4)
        blob = struct.pack('<4sIIII', b'glTF', 2, 28 + len(data) + len(buf), len(data), 0x4E4F534A) + data
        blob += struct.pack('<II', len(buf), 0x004E4942) + bytes(buf)
        (DIR / (name + '.glb')).write_bytes(blob)
        size = (pts.max(axis=0) - pts.min(axis=0)).round(2).tolist()
        return dict(name=name, bytes=len(blob), tris=len(self.indices) // 3, size=size)


# name: (seed, width, height, sprays, berry clusters, footprint m, height m).
# Envelopes match the shipped catalog sizes (bush_1/bush_2 at their old
# 0.75 scale, now baked in).
BUSHES = {
    'bush_1': (11, .86, 1.0, 56, 0, 1.15, .93),
    'bush_2': (23, .86, .80, 44, 0, 1.0, .83),
    'bushberries_1': (31, .80, .80, 48, 6, 1.05, .91),
    'bushberries_2': (77, .76, .86, 48, 6, 1.03, .98),
}

if __name__ == '__main__':
    build_atlas()
    out = []
    for name, (seed, w, h, n, b, fp, fh) in BUSHES.items():
        bush = Bush(seed, w, h, n, b)
        bush.shape()
        out.append(bush.write(name, fp, fh))
    print('GRIT_BUSH ' + json.dumps(out))
