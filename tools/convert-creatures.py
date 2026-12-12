# Blender headless script: FBX -> GLB (with animations), one clean scene per model.
# Usage: blender -b -P convert-creatures.py -- manifest.json
# manifest.json: [ {"src": "/abs/path/Model.fbx", "dst": "/abs/path/model.glb"}, ... ]
# Optional per-entry material keys (used by tools/creature-materials.json):
#   texture:    path to a CC0 detail texture (fur/hide grain)
#   detail:     0..1 strength of the texture grain over the baked base colour
#   tint:       "#rrggbb" multiplier applied to the baked base colour
#   colors:     {material name: "#rrggbb"} for packs that ship default grey
#   basemap:    palette texture sampled through the source UVs instead
#   shade:      [belly, back] "#rrggbb" multipliers ramped over height
#   resolution: texture size (default 512)
# The base colour (material colours x vertex colours) is baked to a UV atlas,
# multiplied with the detail texture and exported as the GLB base-colour map.
# Emits a JSON report to stdout: [{name, ok, size:[w,h,d] m, baseY, animations:[...], bytes}]

import bpy
import json
import math
import mathutils
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from blender_gpu import use_cycles_gpu  # noqa: E402

argv = sys.argv
idx = argv.index('--')
manifest_path = argv[idx + 1]
with open(manifest_path) as f:
    manifest = json.load(f)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c):
    return c * 12.92 if c <= 0.0031308 else 1.055 * (c ** (1 / 2.4)) - 0.055


def hex_rgb(value):
    v = value.lstrip('#')
    return tuple(srgb_to_linear(int(v[i:i + 2], 16) / 255) for i in (0, 2, 4))


def material_base_color(mat):
    """Flat base colour of a material (falls back to white for odd graphs)."""
    if mat is None or not mat.use_nodes:
        return (0.8, 0.8, 0.8, 1.0)
    for n in mat.node_tree.nodes:
        if n.type == 'BSDF_PRINCIPLED':
            c = n.inputs['Base Color'].default_value
            return (c[0], c[1], c[2], c[3])
    return (0.8, 0.8, 0.8, 1.0)


def basemap_colors(obj, path):
    """Per-corner colour sampled from a palette texture through the source
    UVs (nearest texel). The UV layers are dropped afterwards so the bake
    gets a fresh, non-overlapping unwrap."""
    img = bpy.data.images.load(path, check_existing=True)
    w, h = img.size
    px = list(img.pixels)
    me = obj.data
    uv = me.uv_layers.active
    out = []
    for loop in me.loops:
        u, v = uv.data[loop.index].uv
        x = min(w - 1, max(0, int((u % 1.0) * w)))
        y = min(h - 1, max(0, int((v % 1.0) * h)))
        i = (y * w + x) * 4
        # Image pixels are sRGB-encoded floats; the bake works in linear.
        out.append(tuple(srgb_to_linear(c) for c in px[i:i + 3]) + (1.0,))
    for layer in list(me.uv_layers):
        me.uv_layers.remove(layer)
    return out


def wedge_colors(obj, colors=None):
    """Per-corner colour = material base colour x existing vertex colour.
    `colors` maps source material names to "#rrggbb": some packs ship every
    material as the default 0.8 grey, so the colours are authored here."""
    me = obj.data
    src = me.color_attributes.get('Col')
    if src is None:
        for c in me.color_attributes:
            if c.domain == 'CORNER':
                src = c
                break
    baked = []
    for poly in me.polygons:
        mat = me.materials[poly.material_index] if poly.material_index < len(me.materials) else None
        base = material_base_color(mat)
        if colors and mat is not None:
            key = mat.name.split('.')[0] if mat.name.split('.')[0] in colors else mat.name
            if key in colors:
                base = (*hex_rgb(colors[key]), 1.0)
        for li in poly.loop_indices:
            v = src.data[li].color if src is not None else (1.0, 1.0, 1.0, 1.0)
            baked.append((base[0] * v[0], base[1] * v[1], base[2] * v[2], 1.0))
    return baked


def uv_unwrap(obj):
    # Always a fresh unwrap: some packs ship degenerate (all-zero) or
    # out-of-range UV layers, which would bake the whole atlas to one texel.
    for layer in list(obj.data.uv_layers):
        obj.data.uv_layers.remove(layer)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')


def bake_color(obj, image, corner_colors, shade=None):
    """Bake corner colours into `image` through an emission shader.

    `shade` is (belly, back) multiplier colours ramped over the object's
    height, so a flat-coloured animal gets a readable coat: lighter underside,
    darker back.
    """
    me = obj.data
    attr = me.color_attributes.new('GritBake', 'FLOAT_COLOR', 'CORNER')
    for i, c in enumerate(corner_colors):
        attr.data[i].color = c

    mat = bpy.data.materials.new('GritBakeMat')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    emit = nt.nodes.new('ShaderNodeEmission')
    col = nt.nodes.new('ShaderNodeAttribute')
    col.attribute_name = 'GritBake'
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = image
    tex.select = True
    color_out = col.outputs['Color']
    if shade:
        zs = [v.co.z for v in me.vertices]
        coord = nt.nodes.new('ShaderNodeTexCoord')
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        rng = nt.nodes.new('ShaderNodeMapRange')
        rng.inputs['From Min'].default_value = min(zs)
        rng.inputs['From Max'].default_value = max(zs)
        ramp = nt.nodes.new('ShaderNodeValToRGB')
        ramp.color_ramp.elements[0].color = (*shade[0], 1.0)
        ramp.color_ramp.elements[1].color = (*shade[1], 1.0)
        mul = nt.nodes.new('ShaderNodeMixRGB')
        mul.blend_type = 'MULTIPLY'
        mul.inputs['Fac'].default_value = 1.0
        nt.links.new(coord.outputs['Object'], sep.inputs['Vector'])
        nt.links.new(sep.outputs['Z'], rng.inputs['Value'])
        nt.links.new(rng.outputs['Result'], ramp.inputs['Fac'])
        nt.links.new(col.outputs['Color'], mul.inputs['Color1'])
        nt.links.new(ramp.outputs['Color'], mul.inputs['Color2'])
        color_out = mul.outputs['Color']
    nt.links.new(color_out, emit.inputs['Color'])
    nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])
    nt.nodes.active = tex

    me.materials.clear()
    me.materials.append(mat)
    for poly in me.polygons:
        poly.material_index = 0

    scene = bpy.context.scene
    use_cycles_gpu(scene)
    scene.cycles.samples = 1
    scene.render.bake.margin = 8
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type='EMIT', use_clear=True)
    me.color_attributes.remove(attr)


def compose(image, texture_path, detail, tint, tile=1):
    """Multiply the baked atlas with the detail texture's normalised grain."""
    tex = bpy.data.images.load(texture_path)
    tw, th = tex.size
    tp = list(tex.pixels)
    w, h = image.size
    ip = list(image.pixels)

    # Mean luminance of the detail texture, so it adds grain, not brightness.
    total = 0.0
    count = 0
    for i in range(0, len(tp), 4):
        total += 0.2126 * tp[i] + 0.7152 * tp[i + 1] + 0.0722 * tp[i + 2]
        count += 1
    mean = total / max(1, count) or 1.0

    tr, tg, tb = tint
    k = detail
    for y in range(h):
        for x in range(w):
            i = (y * w + x) * 4
            tx = int(x * tw * tile / w) % tw
            ty = int(y * th * tile / h) % th
            j = (ty * tw + tx) * 4
            luma = (0.2126 * tp[j] + 0.7152 * tp[j + 1] + 0.0722 * tp[j + 2]) / mean
            f = 1.0 - k + k * luma
            ip[i] = min(1.0, ip[i] * f * tr)
            ip[i + 1] = min(1.0, ip[i + 1] * f * tg)
            ip[i + 2] = min(1.0, ip[i + 2] * f * tb)
            ip[i + 3] = 1.0
    image.pixels = ip


def final_material(obj, image):
    me = obj.data
    mat = bpy.data.materials.new('GritCreature')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = image
    nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.9
    bsdf.inputs['Metallic'].default_value = 0.0
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    me.materials.clear()
    me.materials.append(mat)
    for poly in me.polygons:
        poly.material_index = 0


report = []

for entry in manifest:
    src, dst = entry['src'], entry['dst']
    name = os.path.splitext(os.path.basename(dst))[0]  # normalized name matches the manifest
    row = {'name': name, 'ok': False}
    try:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        before = set(bpy.data.objects.keys())
        bpy.ops.import_scene.fbx(filepath=src)
        imported = [o for o in bpy.data.objects if o.name not in before]
        if not imported:
            row['error'] = 'no objects imported'
            report.append(row)
            continue

        # World-space bounds of everything imported.
        bpy.context.view_layer.update()
        mins = [1e9, 1e9, 1e9]
        maxs = [-1e9, -1e9, -1e9]
        for o in imported:
            for corner in o.bound_box:
                wc = o.matrix_world @ mathutils.Vector(corner)
                for i in range(3):
                    mins[i] = min(mins[i], wc[i])
                    maxs[i] = max(maxs[i], wc[i])
        row['size'] = [round(maxs[i] - mins[i], 3) for i in range(3)]
        row['baseY'] = round(mins[1], 3)

        actions = [a.name for a in bpy.data.actions]
        row['animations'] = actions

        material = entry.get('material')
        if material:
            res = int(material.get('resolution', 512))
            tint = hex_rgb(material['tint']) if material.get('tint') else (1.0, 1.0, 1.0)
            shade = material.get('shade')
            shade_cols = (hex_rgb(shade[0]), hex_rgb(shade[1])) if shade else None
            tile = int(material.get('tile', 1))
            for o in imported:
                if o.type != 'MESH':
                    continue
                image = bpy.data.images.new(f'{name}_basecolor', res, res, alpha=False)
                image.colorspace_settings.name = 'sRGB'
                corners = (basemap_colors(o, material['basemap']) if material.get('basemap')
                           else wedge_colors(o, material.get('colors')))
                uv_unwrap(o)
                bake_color(o, image, corners, shade_cols)
                compose(image, material['texture'], float(material.get('detail', 0.35)), tint, tile)
                final_material(o, image)
            row['material'] = {'texture': material['texture'], 'detail': material.get('detail', 0.35),
                               'tint': material.get('tint'), 'shade': shade, 'colors': material.get('colors'), 'basemap': material.get('basemap'), 'tile': tile, 'resolution': res}

        bpy.ops.object.select_all(action='DESELECT')
        for o in imported:
            o.select_set(True)
        bpy.context.view_layer.objects.active = imported[0]
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=dst,
            export_format='GLB',
            use_selection=True,
            export_animations=True,
            export_optimize_animation_size=True,
            export_yup=True,
            export_image_format='JPEG' if material else 'AUTO',
            export_jpeg_quality=88,
        )
        row['ok'] = True
        row['bytes'] = os.path.getsize(dst)
    except Exception as e:  # noqa: BLE001
        row['error'] = f'{type(e).__name__}: {e}'
    report.append(row)

print('GRIT_CREATURE_REPORT ' + json.dumps(report))
