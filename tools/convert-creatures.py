# Blender headless script: FBX -> GLB (with animations), one clean scene per model.
# Usage: blender -b -P convert-creatures.py -- manifest.json
# manifest.json: [ {"src": "/abs/path/Model.fbx", "dst": "/abs/path/model.glb"}, ... ]
# Emits a JSON report to stdout: [{name, ok, size:[w,h,d] m, baseY, animations:[...], bytes}]

import bpy
import json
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
        )
        row['ok'] = True
        row['bytes'] = os.path.getsize(dst)
    except Exception as e:  # noqa: BLE001
        row['error'] = f'{type(e).__name__}: {e}'
    report.append(row)

print('GRIT_CREATURE_REPORT ' + json.dumps(report))
