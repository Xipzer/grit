# Headless Blender: give the flat-coloured Quaternius decor (mossy rocks,
# fallen logs, mossy stump) baked texture detail and contact shading.
# Usage: blender -b -P tools/texture-decor.py -- [name ...]   (default: all)
#
# For each model: join its meshes, smart-UV-project a fresh atlas, then bake
# (Cycles on the GPU, see blender_gpu.py) each material's own colour times
# the normalised grain of a CC0 ambientCG map (box-projected in object
# space), times baked ambient occlusion and a darker ground line. The result
# ships as one textured material on the original geometry, so sizes,
# palette tints and placement in the game are unchanged.
# Sources: tools/staging/quaternius-nature (originals) and
# tools/staging/ambientcg (maps), both staged by tools/fetch-art-sources.py.
import bpy
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from blender_gpu import use_cycles_gpu  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'assets', 'models')
SRC = os.path.join(ROOT, 'tools', 'staging', 'quaternius-nature')
ACG = os.path.join(ROOT, 'tools', 'staging', 'ambientcg')
RES = 512

MODELS = ['rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4',
          'woodlog', 'woodlog_moss', 'treestump_moss']

# Source material name -> (ambientCG map, grain strength, metres per tile).
# Unlisted materials (mushroom caps) keep their flat colour.
GRAIN = {
    'Rock': ('Rock058', 0.85, 1.4),
    'Green': ('Moss002', 0.95, 1.6),
    'DarkGreen': ('Moss002', 0.95, 1.6),
    'Wood': ('Bark014', 1.0, 2.2),
    'LightWood': ('Bark014', 0.4, 2.2),
}

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
WANT = argv or MODELS
report = []


def mean_lum(img):
    a = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(a)
    a = a.reshape(-1, 4)[:, :3]
    # pixels are the stored sRGB values; the shader samples linear colour.
    a = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    return float((a @ np.array([0.2126, 0.7152, 0.0722])).mean())


def base_color(mat):
    if mat.use_nodes:
        p = mat.node_tree.nodes.get('Principled BSDF')
        if p:
            return tuple(p.inputs['Base Color'].default_value)
    return tuple(mat.diffuse_color)


def bake_tree(mat, target, size, zmin):
    """Emission = colour x grain x AO x ground line, into `target`."""
    col = base_color(mat)
    nt = mat.node_tree
    nt.nodes.clear()
    n = nt.nodes.new
    out = n('ShaderNodeOutputMaterial')
    emit = n('ShaderNodeEmission')
    nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])

    rgb = n('ShaderNodeRGB')
    rgb.outputs[0].default_value = col
    shade = rgb.outputs[0]

    key = next((k for k in GRAIN if mat.name == k or mat.name.startswith(k + '.')), None)
    coord = n('ShaderNodeTexCoord')
    if key:
        aid, strength, metres = GRAIN[key]
        img = bpy.data.images.load(os.path.join(ACG, aid, f'{aid}_1K-PNG_Color.png'), check_existing=True)
        mapping = n('ShaderNodeMapping')
        mapping.inputs['Scale'].default_value = (1 / metres,) * 3
        nt.links.new(coord.outputs['Object'], mapping.inputs['Vector'])
        tex = n('ShaderNodeTexImage')
        tex.image = img
        tex.projection = 'BOX'
        tex.projection_blend = 0.3
        nt.links.new(mapping.outputs['Vector'], tex.inputs['Vector'])
        # grain = 1 - k + k * lum(tex) / mean: luminance detail only, so the
        # game's palette (and its per-instance tints) keep their hue.
        bw = n('ShaderNodeRGBToBW')
        nt.links.new(tex.outputs['Color'], bw.inputs['Color'])
        scale = n('ShaderNodeVectorMath')
        scale.operation = 'SCALE'
        scale.inputs['Scale'].default_value = 1 / max(mean_lum(img), 1e-3)
        nt.links.new(bw.outputs['Val'], scale.inputs[0])
        grain = n('ShaderNodeMix')
        grain.data_type = 'RGBA'
        grain.inputs['Factor'].default_value = strength
        grain.inputs['A'].default_value = (1, 1, 1, 1)
        nt.links.new(scale.outputs['Vector'], grain.inputs['B'])
        mul = n('ShaderNodeMix')
        mul.data_type = 'RGBA'
        mul.blend_type = 'MULTIPLY'
        mul.inputs['Factor'].default_value = 1.0
        nt.links.new(shade, mul.inputs['A'])
        nt.links.new(grain.outputs['Result'], mul.inputs['B'])
        shade = mul.outputs['Result']

    # Contact shading: ambient occlusion within a fraction of the model.
    ao = n('ShaderNodeAmbientOcclusion')
    ao.samples = 16
    ao.inputs['Distance'].default_value = 0.25 * size
    ao_mix = n('ShaderNodeMix')
    ao_mix.data_type = 'RGBA'
    ao_mix.inputs['Factor'].default_value = 0.5
    ao_mix.inputs['A'].default_value = (1, 1, 1, 1)
    nt.links.new(ao.outputs['AO'], ao_mix.inputs['B'])
    # Ground line: the lowest 15% of the model darkens toward the soil.
    sep = n('ShaderNodeSeparateXYZ')
    nt.links.new(coord.outputs['Object'], sep.inputs['Vector'])
    rng = n('ShaderNodeMapRange')
    rng.inputs['From Min'].default_value = zmin
    rng.inputs['From Max'].default_value = zmin + 0.15 * size
    rng.inputs['To Min'].default_value = 0.7
    rng.inputs['To Max'].default_value = 1.0
    nt.links.new(sep.outputs['Z'], rng.inputs['Value'])
    m1 = n('ShaderNodeMix')
    m1.data_type = 'RGBA'
    m1.blend_type = 'MULTIPLY'
    m1.inputs['Factor'].default_value = 1.0
    nt.links.new(shade, m1.inputs['A'])
    nt.links.new(ao_mix.outputs['Result'], m1.inputs['B'])
    m2 = n('ShaderNodeMix')
    m2.data_type = 'RGBA'
    m2.blend_type = 'MULTIPLY'
    m2.inputs['Factor'].default_value = 1.0
    nt.links.new(m1.outputs['Result'], m2.inputs['A'])
    nt.links.new(rng.outputs['Result'], m2.inputs['B'])
    nt.links.new(m2.outputs['Result'], emit.inputs['Color'])

    node = n('ShaderNodeTexImage')
    node.image = target
    nt.nodes.active = node


def build(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, name + '.glb'))
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    # Bake in the model's own space: object coordinates drive the grain.
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    me = obj.data
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    zs = [v.co.z for v in me.vertices]
    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    size = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))

    for uv in list(me.uv_layers):
        me.uv_layers.remove(uv)
    me.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')

    target = bpy.data.images.new(name + '_baked', RES, RES, alpha=False)
    for m in me.materials:
        m.use_nodes = True
        bake_tree(m, target, size, min(zs))

    scene = bpy.context.scene
    devices = use_cycles_gpu(scene)
    scene.cycles.samples = 32
    scene.render.bake.margin = 6
    bpy.ops.object.bake(type='EMIT', use_clear=True)

    # One shipped material: the baked atlas.
    final = bpy.data.materials.new(name)
    final.use_nodes = True
    bsdf = final.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.92
    tex = final.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = target
    final.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    me.materials.clear()
    me.materials.append(final)
    for p in me.polygons:
        p.material_index = 0

    dst = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(
        filepath=dst, export_format='GLB', use_selection=True, export_yup=True,
        export_apply=True, export_image_format='JPEG', export_jpeg_quality=86,
    )
    report.append({'name': name, 'tris': tris, 'bytes': os.path.getsize(dst),
                   'device': 'CUDA' if devices else 'CPU'})


for name in WANT:
    build(name)
print('GRIT_DECOR_REPORT ' + json.dumps(report))
