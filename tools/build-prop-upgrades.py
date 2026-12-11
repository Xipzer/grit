# Headless Blender: rebuild the low-fidelity world props from better sources.
# Usage: blender -b -P tools/build-prop-upgrades.py -- [campfire] [bush] [workbench]
#        (no arguments builds every prop)
# Sources are staged by tools/fetch-art-sources.py (tools/staging/polyhaven)
# or already shipped under public/assets/models/ph. Outputs replace the
# catalog GLBs in public/assets/models.
import bpy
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
WANT = set(argv) or {'campfire', 'bush', 'workbench'}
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


def bush():
    """Berry bush: Poly Haven shrub cluster plus berries, one atlas."""
    reset()
    src = os.path.join(ROOT, 'public', 'assets', 'models', 'ph', 'shrub_04', 'shrub_04_1k.gltf')
    objs = import_gltf(src)
    # Cluster three copies so the silhouette reads as a rounded bush.
    seed = random.Random(7)
    parts = list(objs)
    for i in range(2):
        for o in objs:
            c = o.copy()
            c.data = o.data.copy()
            bpy.context.scene.collection.objects.link(c)
            c.rotation_euler.z = seed.uniform(0, math.tau)
            c.location.x += seed.uniform(-0.25, 0.25)
            c.location.y += seed.uniform(-0.25, 0.25)
            c.scale = tuple(s * seed.uniform(0.65, 0.85) for s in c.scale)
            parts.append(c)
    bpy.context.view_layer.update()
    joined = join(parts, 'bushberries')
    scale_to([joined], height=0.90)
    drop_to_floor([joined])
    dst = os.path.join(OUT, 'bushberries_1.glb')
    size = export([joined], dst)
    report['bush'] = {'src': 'ph/shrub_04', 'tris': tri_count(joined), 'bytes': size}


def workbench():
    """A proper bench: table, shelf, vice and a tool, two materials."""
    reset()
    wood = bpy.data.materials.new('BenchWood')
    wood.use_nodes = True
    bsdf = wood.node_tree.nodes['Principled BSDF']
    img = bpy.data.images.load(os.path.join(ROOT, 'public', 'assets', 'textures', 'planks_diffuse.jpg'))
    tex = wood.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = img
    wood.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.85
    metal = bpy.data.materials.new('BenchMetal')
    metal.use_nodes = True
    mb = metal.node_tree.nodes['Principled BSDF']
    mb.inputs['Base Color'].default_value = (0.18, 0.19, 0.2, 1)
    mb.inputs['Metallic'].default_value = 0.9
    mb.inputs['Roughness'].default_value = 0.45

    parts = []

    def box(name, size, loc, mat):
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
        o = bpy.context.active_object
        o.name = name
        o.scale = size
        o.data.materials.append(mat)
        parts.append(o)
        return o

    # Top, apron, legs, lower shelf (1.4 x 0.65 x 1.0 m).
    box('top', (1.4, 0.65, 0.08), (0, 0, 0.96), wood)
    box('apron_f', (1.3, 0.05, 0.12), (0, 0.3, 0.87), wood)
    box('apron_b', (1.3, 0.05, 0.12), (0, -0.3, 0.87), wood)
    for x in (-0.62, 0.62):
        for y in (-0.27, 0.27):
            box('leg', (0.09, 0.09, 0.92), (x, y, 0.46), wood)
    box('shelf', (1.25, 0.5, 0.05), (0, 0, 0.28), wood)
    # Vice on the front edge.
    box('vice_body', (0.16, 0.12, 0.14), (0.38, 0.36, 0.9), metal)
    box('vice_jaw', (0.18, 0.04, 0.1), (0.38, 0.45, 0.9), metal)
    box('vice_screw', (0.04, 0.18, 0.04), (0.38, 0.52, 0.86), metal)
    # A hammer lying on the top.
    box('hammer_head', (0.16, 0.06, 0.06), (-0.35, 0.05, 1.03), metal)
    box('hammer_handle', (0.04, 0.04, 0.3), (-0.35, 0.2, 1.0), wood)

    objs = parts
    bpy.context.view_layer.update()
    scale_to(objs, max_xy=0.95)
    strip_textures(objs, 512)
    dst = os.path.join(OUT, 'workbench.glb')
    size = export(objs, dst)
    report['workbench'] = {'tris': sum(tri_count(o) for o in objs), 'bytes': size}


if 'campfire' in WANT:
    campfire()
if 'bush' in WANT:
    bush()
if 'workbench' in WANT:
    workbench()

print('GRIT_PROP_REPORT ' + json.dumps(report))
