"""Build GRIT's berry bushes. Original mesh and atlas reuse.

The bush is a cluster of broadleaf sprays mapped to the live tree atlas
(public/assets/models/live-tree-atlas.png) plus berry clusters on a second
material. Run with Python 3 and numpy. No downloads or game-time work.

Output: public/assets/models/bushberries_1.glb, bushberries_2.glb
"""
from pathlib import Path
import json
import math
import random
import struct
import numpy as np

DIR = Path(__file__).resolve().parents[1] / 'public/assets/models'
TAU = 2 * math.pi
# Broadleaf spray region of live-tree-atlas.png (see author-trees.py).
U0, U1 = 128 / 1024, 554 / 1024
V0, V1 = 505 / 512, 15 / 512


def v(x, y, z):
    return np.array((x, y, z), dtype=float)


def unit(x):
    return x / max(np.linalg.norm(x), 1e-12)


UP = v(0, 1, 0)


class Bush:
    def __init__(self, seed, width, height):
        self.r = random.Random(seed)
        self.width, self.height = width, height
        self.pos, self.normal, self.uv, self.indices = [], [], [], []
        self.bpos, self.bnormal, self.bindices = [], [], []

    def spray(self, p, d, length, width):
        """One bent, tapered broadleaf spray card."""
        along = unit(d)
        right = unit(np.cross(along, UP))
        if np.linalg.norm(right) < 1e-6:
            right = v(1, 0, 0)
        lift = unit(np.cross(right, along))
        roll = self.r.uniform(-1.1, 1.1)
        side = right * math.cos(roll) + lift * math.sin(roll)
        start = len(self.pos)
        for t, span in [(0, .78), (.54, 1), (1, .68)]:
            center = p + along * length * t + lift * (.13 * length * math.sin(math.pi * t))
            for k in [-1, 1]:
                self.pos.append(center + side * k * span * width * .5 - lift * (width * .13))
                self.normal.append(unit(UP * .85 + side * k * .32 + along * .35))
                self.uv.append((U0 + (k + 1) / 2 * (U1 - U0), V0 + (V1 - V0) * t))
        for j in [0, 1]:
            q = start + j * 2
            self.indices.extend((q, q + 2, q + 1, q + 1, q + 2, q + 3))

    def berry(self, p, size):
        """Octahedron berry, a second material."""
        start = len(self.bpos)
        for d in [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]:
            self.bpos.append(p + v(*d) * size)
            self.bnormal.append(v(*d))
        for a, b, c in [(0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4),
                       (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5)]:
            self.bindices.extend((start + a, start + b, start + c))

    def shape(self):
        r = self.r
        # Woody core: a few stems from the base.
        for i in range(5):
            a = TAU * i / 5 + r.uniform(-.4, .4)
            d = v(math.cos(a) * .55, r.uniform(.7, 1.0), math.sin(a) * .55)
            base = v(0, 0, 0)
            tip = unit(d) * self.height * r.uniform(.45, .7)
            for k in range(3):
                p = base + (tip - base) * (k / 3)
                self.spray(p, d, self.width * .34, self.width * .3)
        # Body sprays over a rounded volume.
        for i in range(64):
            a = r.uniform(0, TAU)
            y = r.uniform(.08, 1.0) ** 0.8
            rad = math.sqrt(max(0, 1 - y * y)) * (.42 + .08 * r.random())
            p = v(math.cos(a) * rad * self.width, y * self.height, math.sin(a) * rad * self.width)
            out = v(math.cos(a), r.uniform(.15, .95), math.sin(a))
            self.spray(p, out + v(0, .35, 0), r.uniform(.2, .34) * self.width, r.uniform(.22, .34) * self.width)
        # Berries sit proud of the surface.
        for i in range(14):
            a = r.uniform(0, TAU)
            y = r.uniform(.15, .95)
            rad = math.sqrt(max(0, 1 - y * y)) * .44 * self.width
            self.berry(v(math.cos(a) * rad, y * self.height, math.sin(a) * rad), .022 + .012 * r.random())

    def write(self, name):
        pts = np.array(self.pos)
        off = np.array([(pts[:, 0].min() + pts[:, 0].max()) / 2, pts[:, 1].min(),
                        (pts[:, 2].min() + pts[:, 2].max()) / 2])
        pts -= off
        bpts = np.array(self.bpos) - off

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
        bpa = add(bpts.astype('<f4'), 'VEC3', 5126, extra=dict(min=bpts.min(axis=0).tolist(), max=bpts.max(axis=0).tolist()))
        bna = add(np.array(self.bnormal, dtype='<f4'), 'VEC3', 5126)
        bia = add(np.array(self.bindices, dtype='<u2'), 'SCALAR', 5123)

        mat = dict(name='leaf_sprays_and_berries', doubleSided=True, alphaMode='MASK', alphaCutoff=.30,
                   pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicFactor=0, roughnessFactor=.92))
        berry = dict(name='berries', pbrMetallicRoughness=dict(
            baseColorFactor=[.42, .03, .04, 1], metallicFactor=0, roughnessFactor=.5))
        doc = dict(asset=dict(version='2.0', generator='GRIT berry bush author'), scene=0, scenes=[dict(nodes=[0])],
                   nodes=[dict(mesh=0, name=name)],
                   meshes=[dict(primitives=[
                       dict(attributes=dict(POSITION=pa, NORMAL=na, TEXCOORD_0=ua), indices=ia, material=0),
                       dict(attributes=dict(POSITION=bpa, NORMAL=bna), indices=bia, material=1),
                   ])],
                   materials=[mat, berry], textures=[dict(source=0)],
                   images=[dict(uri='live-tree-atlas.png')],
                   buffers=[dict(byteLength=len(buf))], bufferViews=views, accessors=acc)
        data = json.dumps(doc, separators=(',', ':')).encode()
        data += b' ' * (-len(data) % 4)
        blob = struct.pack('<4sIIII', b'glTF', 2, 28 + len(data) + len(buf), len(data), 0x4E4F534A) + data
        blob += struct.pack('<II', len(buf), 0x004E4942) + bytes(buf)
        (DIR / (name + '.glb')).write_bytes(blob)
        return dict(name=name, bytes=len(blob), tris=(len(self.indices) + len(self.bindices)) // 3)


if __name__ == '__main__':
    out = []
    b1 = Bush(31, .73, .69)
    b1.shape()
    out.append(b1.write('bushberries_1'))
    b2 = Bush(77, .68, .78)
    b2.shape()
    out.append(b2.write('bushberries_2'))
    print('GRIT_BUSH ' + json.dumps(out))
