# Blender headless script: melee weapon FBX -> GLB (geometry only, no textures).
# Usage: blender -b -P convert-weapons.py -- manifest.json
# manifest.json: [ {"src": "/abs/path/Weapon.fbx", "dst": "/abs/path/weapon.glb",
#                   "rot": [rx, ry, rz] degrees applied before export}, ... ]
# Emits a JSON report to stdout: [{name, ok, size:[x,y,z] (glTF axes), bytes}]

import bpy
import json
import math
import mathutils
import os
import sys

argv = sys.argv
idx = argv.index('--')
manifest_path = argv[idx + 1]
with open(manifest_path) as f:
    manifest = json.load(f)

report = []

for entry in manifest:
    src, dst = entry['src'], entry['dst']
    name = os.path.splitext(os.path.basename(dst))[0]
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

        rot = entry.get('rot', [0, 0, 0])
        if any(rot):
            euler = mathutils.Euler([math.radians(a) for a in rot], 'XYZ')
            quat = euler.to_quaternion()
            for o in imported:
                o.matrix_world = (
                    mathutils.Matrix.Translation(-o.matrix_world.translation)
                    @ quat.to_matrix().to_4x4()
                    @ mathutils.Matrix.Translation(o.matrix_world.translation)
                    @ o.matrix_world
                )

        # The pack's FBX materials point at a shared C4d TIF that is not
        # shipped; the per-weapon Base_Color PNG is the real texture.
        tex = entry.get('tex')
        if tex and os.path.exists(tex):
            img = bpy.data.images.load(tex)
            for m in bpy.data.materials:
                if not m.node_tree:
                    continue
                bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
                if not bsdf:
                    continue
                node = m.node_tree.nodes.new('ShaderNodeTexImage')
                node.image = img
                m.node_tree.links.new(node.outputs['Color'], bsdf.inputs['Base Color'])

        bpy.context.view_layer.update()
        mins = [1e9, 1e9, 1e9]
        maxs = [-1e9, -1e9, -1e9]
        for o in imported:
            for corner in o.bound_box:
                wc = o.matrix_world @ mathutils.Vector(corner)
                for i in range(3):
                    mins[i] = min(mins[i], wc[i])
                    maxs[i] = max(maxs[i], wc[i])
        # Blender is Z-up; the glTF exporter (export_yup) maps
        # (x, y, z) -> (x, z, -y), so report sizes in glTF axes.
        size_gltf = [maxs[0] - mins[0], maxs[2] - mins[2], maxs[1] - mins[1]]
        row['size'] = [round(v, 4) for v in size_gltf]

        bpy.ops.object.select_all(action='DESELECT')
        for o in imported:
            o.select_set(True)
        bpy.context.view_layer.objects.active = imported[0]
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=dst,
            export_format='GLB',
            use_selection=True,
            export_animations=False,
            export_yup=True,
            export_image_format='AUTO',
        )
        row['ok'] = True
        row['bytes'] = os.path.getsize(dst)
    except Exception as e:  # noqa: BLE001
        row['error'] = f'{type(e).__name__}: {e}'
    report.append(row)

print('GRIT_WEAPON_REPORT ' + json.dumps(report))
