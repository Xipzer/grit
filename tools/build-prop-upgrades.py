# Headless Blender: rebuild the low-fidelity world props from better sources.
# Usage: blender -b -P tools/build-prop-upgrades.py -- [campfire] [workbench] [tent] [fence]
#        (no arguments builds every prop)
# Sources are staged by tools/fetch-art-sources.py (tools/staging/polyhaven,
# tools/staging/ambientcg). Outputs replace the catalog GLBs in
# public/assets/models. Bushes are built by tools/author-bush.py.
#
# The catalog merges each GLB into one geometry drawn with its FIRST
# material, so the authored props use one material on a shared atlas
# (canvas, planks, rope, metal) built here from CC0 ambientCG maps.
import bmesh
import bpy
import numpy as np
import json
import math
import mathutils
import os
import random
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'assets', 'models')
STAGE = os.path.join(ROOT, 'tools', 'staging')

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
WANT = set(argv) or {'campfire', 'workbench', 'tent', 'fence'}
report = {}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def imported_meshes():
    return [o for o in bpy.context.scene.objects if o.type == 'MESH']


def import_gltf(path):
    bpy.ops.import_scene.gltf(filepath=path)
    return imported_meshes()


def world_bounds(objs):
    mn = mathutils.Vector((1e9, 1e9, 1e9))
    mx = -mn
    bpy.context.view_layer.update()
    for o in objs:
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            mn = mathutils.Vector(map(min, mn, w))
            mx = mathutils.Vector(map(max, mx, w))
    return mn, mx


def scale_to(objs, max_xy=None, height=None):
    """Scale the whole selection about the world origin to a target size."""
    mn, mx = world_bounds(objs)
    size = mx - mn
    f = 1.0
    if max_xy:
        f = max_xy / max(size.x, size.y)
    elif height:
        f = height / size.z
    for o in objs:
        o.scale = tuple(s * f for s in o.scale)
        o.location = tuple(l * f for l in o.location)
    bpy.context.view_layer.update()
    return f


def drop_to_floor(objs):
    mn, _ = world_bounds(objs)
    for o in objs:
        o.location.z -= mn.z
    bpy.context.view_layer.update()


def tri_count(o):
    me = o.data
    return sum(max(1, len(p.vertices) - 2) for p in me.polygons)


def decimate(objs, target):
    total = sum(tri_count(o) for o in objs)
    ratio = min(1.0, target / max(1, total))
    for o in objs:
        if ratio >= 1.0:
            break
        m = o.modifiers.new('dec', 'DECIMATE')
        m.ratio = ratio
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)
    return sum(tri_count(o) for o in objs)


def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    return o


def export(objs, path):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_yup=True,
        export_apply=True, export_image_format='JPEG', export_jpeg_quality=86,
    )
    return os.path.getsize(path)


def strip_textures(objs, keep_size):
    """Keep only the base-colour image, resized; drop normal/roughness maps."""
    for o in objs:
        for m in o.data.materials:
            if not m or not m.use_nodes:
                continue
            nt = m.node_tree
            keep = None
            for n in nt.nodes:
                if n.type != 'TEX_IMAGE':
                    continue
                links = [l for l in nt.links if l.from_node == n]
                if any(l.to_socket.name == 'Base Color' for l in links):
                    keep = n
            for n in [n for n in nt.nodes if n.type == 'TEX_IMAGE' and n != keep]:
                nt.nodes.remove(n)
            if keep and keep.image:
                keep.image.scale(keep_size, keep_size)


def campfire():
    """Poly Haven stone fire pit, decimated to the prop budget."""
    reset()
    src = os.path.join(STAGE, 'polyhaven', 'stone_fire_pit', 'stone_fire_pit_1k.gltf')
    objs = import_gltf(src)
    before = sum(tri_count(o) for o in objs)
    scale_to(objs, max_xy=0.90)
    drop_to_floor(objs)
    tris = decimate(objs, 1600)
    strip_textures(objs, 512)
    dst = os.path.join(OUT, 'campfire-pit.glb')
    size = export(objs, dst)
    report['campfire'] = {'src': 'polyhaven/stone_fire_pit', 'tris_before': before, 'tris': tris, 'bytes': size}


# ---- shared camp atlas ------------------------------------------------------
# Blender UV space (v up). Each region: (u0, v0, u1, v1, metres_u, metres_v):
# how many metres of surface the region covers at its native texel density.
ATLAS_PX = 512      # composed at 1024 from the 1K maps, then halved
ACG = os.path.join(STAGE, 'ambientcg')
R_CANVAS = (0.0, 0.375, 1.0, 1.0, 2.4, 1.5)
R_PLANKS = (0.0, 0.0, 0.875, 0.375, 1.9, 0.8)
R_ROPE = (0.875, 0.0, 0.9375, 0.375, 0.05, 0.6)
R_METAL = (0.9375, 0.0, 1.0, 0.375, 0.05, 0.3)
_atlas = None


def load_px(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    a = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(h, w, 4)


def camp_atlas():
    """Canvas (ambientCG Fabric030), planks (Planks012), rope and metal."""
    global _atlas
    N = ATLAS_PX
    if _atlas is None:
        full = compose_atlas(N * 2)
        _atlas = full.reshape(N, 2, N, 2, 4).mean(axis=(1, 3))
    # reset() wipes Blender data between props; rebuild the image each time.
    img = bpy.data.images.new('camp_atlas', N, N, alpha=False)
    img.pixels.foreach_set(_atlas.ravel())
    img.filepath_raw = os.path.join(STAGE, 'camp-atlas.png')
    img.file_format = 'PNG'
    img.save()
    return img


def compose_atlas(N):
    out = np.ones((N, N, 4), np.float32)
    rng = np.random.default_rng(9)
    split = int(N * 0.375)
    # Canvas: grey weave graded to a weathered khaki, darker toward the ground
    # (region bottom = eave/ground edge) with soft low-frequency staining.
    fab = load_px(os.path.join(ACG, 'Fabric030', 'Fabric030_1K-PNG_Color.png'))[:N - split, :N, :3]
    lum = fab.mean(axis=2, keepdims=True)
    canvas = lum / lum.mean() * np.array([0.70, 0.64, 0.48])
    ramp = np.linspace(0.72, 1.0, N - split)[:, None, None]
    coarse = rng.normal(0, 1, (6, 12))
    ys = np.linspace(0, coarse.shape[0] - 1, N - split)
    xs = np.linspace(0, coarse.shape[1] - 1, N)
    rows = np.array([np.interp(xs, np.arange(coarse.shape[1]), r) for r in coarse])
    stain = np.array([np.interp(ys, np.arange(coarse.shape[0]), c) for c in rows.T]).T
    canvas = canvas * ramp * (1 + 0.05 * stain[..., None])
    out[split:, :, :3] = canvas
    # Planks: weathered boards, grain along u.
    pl = load_px(os.path.join(ACG, 'Planks012', 'Planks012_1K-PNG_Color.png'))
    pw = int(N * 0.875)
    # Lifted toward a sun-bleached grey-brown: the source reads near-black
    # on the shaded side of a prop in game.
    boards = pl[:split, :pw, :3]
    out[:split, :pw, :3] = boards * 1.45 + 0.04
    # Rope: twisted fibre stripes; metal: dark worn steel.
    rw = int(N * 0.0625)
    yy = np.arange(split)[:, None]
    xx = np.arange(rw)[None, :]
    twist = 0.75 + 0.25 * np.sin(yy * 0.9 + xx * 1.4)
    out[:split, pw:pw + rw, :3] = twist[..., None] * np.array([0.50, 0.44, 0.32])
    steel = 0.24 + rng.normal(0, 0.025, (split, N - pw - rw, 1))
    out[:split, pw + rw:, :3] = steel * np.array([1.0, 1.03, 1.08])
    out[..., :3] = np.clip(out[..., :3], 0, 1)
    out[..., 3] = 1
    return out


def atlas_material(name, double_sided=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes['Principled BSDF']
    tex = m.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = camp_atlas()
    m.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.9
    m.use_backface_culling = not double_sided
    return m


# ---- mesh builder: boxes and sheets with per-face atlas UVs -----------------
BOX_FACES = [  # (axis, sign, corners as (x, y, z) bits), wound outward
    (0, -1, [(0, 0, 0), (0, 0, 1), (0, 1, 1), (0, 1, 0)]),
    (0, 1, [(1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1)]),
    (1, -1, [(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)]),
    (1, 1, [(0, 1, 0), (0, 1, 1), (1, 1, 1), (1, 1, 0)]),
    (2, -1, [(0, 0, 0), (0, 1, 0), (1, 1, 0), (1, 0, 0)]),
    (2, 1, [(0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)]),
]


class Builder:
    def __init__(self, seed):
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        self.rng = random.Random(seed)

    def region_uv(self, region, us, vs):
        """Map face-local metre coords into a region at its texel density,
        shrinking only when the face is larger than the region."""
        u0, v0, u1, v1, mu, mv = region
        su, sv = max(us) - min(us), max(vs) - min(vs)
        ku = min(1.0, mu / max(su, 1e-6))
        kv = min(1.0, mv / max(sv, 1e-6))
        ou = self.rng.uniform(0, max(0.0, mu - su * ku))
        ov = self.rng.uniform(0, max(0.0, mv - sv * kv))
        return [(u0 + (ou + (u - min(us)) * ku) / mu * (u1 - u0),
                 v0 + (ov + (v - min(vs)) * kv) / mv * (v1 - v0)) for u, v in zip(us, vs)]

    def box(self, size, matrix, region, grain=2):
        """Box of `size` (local x, y, z) placed by `matrix`; texture grain
        (the region's u direction) runs along local axis `grain`."""
        for axis, _, corners in BOX_FACES:
            local = [mathutils.Vector(((b[0] - .5) * size[0], (b[1] - .5) * size[1], (b[2] - .5) * size[2]))
                     for b in corners]
            plane = [a for a in range(3) if a != axis]
            ua = grain if grain in plane else max(plane, key=lambda a: size[a])
            va = plane[0] if plane[1] == ua else plane[1]
            uvs = self.region_uv(region, [p[ua] for p in local], [p[va] for p in local])
            verts = [self.bm.verts.new(matrix @ p) for p in local]
            f = self.bm.faces.new(verts)
            for loop, uv in zip(f.loops, uvs):
                loop[self.uv].uv = uv

    def beam(self, a, b, thick, region):
        """Square-section beam from point a to point b (grain along it)."""
        a, b = mathutils.Vector(a), mathutils.Vector(b)
        d = b - a
        rot = mathutils.Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
        m = mathutils.Matrix.Translation((a + b) / 2) @ rot
        self.box((thick, thick, d.length), m, region, grain=2)

    def grid(self, pts, uvs, nu, nv):
        """Sheet from (nu+1) x (nv+1) points (row-major along u) and UVs."""
        verts = [self.bm.verts.new(p) for p in pts]
        for j in range(nv):
            for i in range(nu):
                k = j * (nu + 1) + i
                quad = [k, k + 1, k + nu + 2, k + nu + 1]
                f = self.bm.faces.new([verts[q] for q in quad])
                for loop, q in zip(f.loops, quad):
                    loop[self.uv].uv = uvs[q]

    def tri(self, pts, uvs):
        f = self.bm.faces.new([self.bm.verts.new(p) for p in pts])
        for loop, uv in zip(f.loops, uvs):
            loop[self.uv].uv = uv

    def finish(self, name, mat):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.materials.append(mat)
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        bpy.context.view_layer.update()
        return o


def T(x, y, z):
    return mathutils.Matrix.Translation((x, y, z))


def R(axis, deg):
    return mathutils.Matrix.Rotation(math.radians(deg), 4, axis)


def workbench():
    """Bench with shelf, vice and hammer on the shared planks/metal atlas."""
    reset()
    b = Builder(3)
    W, M = R_PLANKS, R_METAL
    b.box((1.4, 0.65, 0.08), T(0, 0, 0.96), W, grain=0)
    b.box((1.3, 0.05, 0.12), T(0, 0.3, 0.87), W, grain=0)
    b.box((1.3, 0.05, 0.12), T(0, -0.3, 0.87), W, grain=0)
    for x in (-0.62, 0.62):
        for y in (-0.27, 0.27):
            b.box((0.09, 0.09, 0.92), T(x, y, 0.46), W)
    b.box((1.25, 0.5, 0.05), T(0, 0, 0.28), W, grain=0)
    b.box((0.16, 0.12, 0.14), T(0.38, 0.36, 0.9), M)
    b.box((0.18, 0.04, 0.1), T(0.38, 0.45, 0.9), M)
    b.box((0.04, 0.18, 0.04), T(0.38, 0.52, 0.86), M)
    b.box((0.16, 0.06, 0.06), T(-0.35, 0.05, 1.03), M)
    b.box((0.04, 0.3, 0.04), T(-0.35, 0.2, 1.02), W, grain=1)
    o = b.finish('workbench', atlas_material('camp'))
    scale_to([o], max_xy=0.95)
    drop_to_floor([o])
    size = export([o], os.path.join(OUT, 'workbench.glb'))
    report['workbench'] = {'tris': tri_count(o), 'bytes': size}


def tent():
    """Ridge tent: sagging canvas fly, closed back, tied-back door flaps,
    ground sheet, poles, guy ropes and pegs. Length along y."""
    reset()
    b = Builder(17)
    L, HW, H, EAVE = 1.0, 1.0, 1.72, 0.08     # half length, half width, ridge, skirt
    nu, nv = 6, 4
    u0, v0, u1, v1, mu, mv = R_CANVAS
    for side in (-1, 1):
        pts, uvs = [], []
        for j in range(nv + 1):
            t = j / nv                               # 0 eave .. 1 ridge
            for i in range(nu + 1):
                s = i / nu                           # along the tent
                y = -L + 2 * L * s
                x = side * HW * (1 - t)
                z = EAVE + (H - EAVE) * t
                sag = 0.08 * math.sin(math.pi * s) * math.sin(math.pi * t)
                # Sag pulls the panel inward and down between the poles.
                pts.append(mathutils.Vector((x - side * sag * 0.6, y, z - sag)))
                uu = s if side > 0 else 1 - s
                uvs.append((u0 + uu * (2 * L / mu) * (u1 - u0), v0 + t * (v1 - v0)))
        b.grid(pts, uvs, nu, nv)
    # End walls: canvas triangles. Back closed; front split into flaps tied
    # back to the poles so the dark interior reads.
    def cuv(x, z):
        return (u0 + (x + HW) / (2 * HW) * (2 * HW / mu) * (u1 - u0),
                v0 + (z - EAVE) / (H - EAVE) * (v1 - v0))
    back = [(-HW, -L, EAVE), (0, -L, H), (HW, -L, EAVE)]
    b.tri([mathutils.Vector(p) for p in back], [cuv(p[0], p[2]) for p in back])
    for side in (-1, 1):
        flap = [(side * HW, L, EAVE), (side * 0.32, L + 0.02, EAVE), (0, L, H)]
        if side < 0:
            flap = flap[::-1]
        b.tri([mathutils.Vector(p) for p in flap], [cuv(p[0], p[2]) for p in flap])
    # Ground sheet, a darker strip of the same canvas.
    gs = [(-HW + 0.05, -L, 0.01), (HW - 0.05, -L, 0.01), (HW - 0.05, L, 0.01), (-HW + 0.05, L, 0.01)]
    gs_uv = [(u0 + 0.02, v0 + 0.01), (u0 + 0.3, v0 + 0.01), (u0 + 0.3, v0 + 0.06), (u0 + 0.02, v0 + 0.06)]
    b.grid([mathutils.Vector(p) for p in [gs[0], gs[1], gs[3], gs[2]]],
           [gs_uv[0], gs_uv[1], gs_uv[3], gs_uv[2]], 1, 1)
    # Poles and ridge.
    for y in (-L - 0.02, L + 0.02):
        b.beam((0, y, 0), (0, y, H + 0.12), 0.045, R_PLANKS)
    b.beam((0, -L - 0.08, H + 0.02), (0, L + 0.08, H + 0.02), 0.04, R_PLANKS)
    # Guy ropes from the pole tops to pegs, and from the eave corners.
    for sy in (-1, 1):
        top = (0, sy * (L + 0.02), H + 0.08)
        peg = (0, sy * (L + 0.55), 0.04)
        b.beam(top, peg, 0.014, R_ROPE)
        b.box((0.035, 0.035, 0.16), T(peg[0], peg[1], 0.06), R_PLANKS)
        for sx in (-1, 1):
            corner = (sx * HW * 0.98, sy * L * 0.98, EAVE + 0.02)
            peg2 = (sx * (HW + 0.18), sy * (L + 0.12), 0.04)
            b.beam(corner, peg2, 0.012, R_ROPE)
            b.box((0.03, 0.03, 0.12), T(peg2[0], peg2[1], 0.05), R_PLANKS)
    o = b.finish('tent', atlas_material('camp', double_sided=True))
    drop_to_floor([o])
    size = export([o], os.path.join(OUT, 'tent.glb'))
    report['tent'] = {'tris': tri_count(o), 'bytes': size}


def fence():
    """Palisade section: two posts, two rails and uneven vertical boards.
    1.75 m long (x), 1.85 m tall, like the catalog fence it replaces."""
    reset()
    b = Builder(29)
    for x in (-0.82, 0.82):
        b.box((0.11, 0.11, 1.85), T(x, 0, 0.925) @ R('Y', b.rng.uniform(-1, 1)), R_PLANKS)
    for z in (0.42, 1.38):
        b.box((1.66, 0.05, 0.09), T(0, -0.05, z), R_PLANKS, grain=0)
    n = 7
    w = 1.5 / n
    for i in range(n):
        x = -0.75 + w * (i + 0.5)
        h = b.rng.uniform(1.58, 1.76)
        m = T(x, 0.0, 0.04 + h / 2) @ R('Y', b.rng.uniform(-1.6, 1.6))
        b.box((w - 0.012, 0.026, h), m, R_PLANKS)
    o = b.finish('fence', atlas_material('camp'))
    drop_to_floor([o])
    size = export([o], os.path.join(OUT, 'fence.glb'))
    report['fence'] = {'tris': tri_count(o), 'bytes': size}


if 'campfire' in WANT:
    campfire()
if 'workbench' in WANT:
    workbench()
if 'tent' in WANT:
    tent()
if 'fence' in WANT:
    fence()

print('GRIT_PROP_REPORT ' + json.dumps(report))
