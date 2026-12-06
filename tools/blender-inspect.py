# Headless Blender: list objects/parts of FBX/GLB/blend files (glTF axes: x right, y up, z = -blender y).
# Usage: blender -b -P tools/blender-inspect.py -- file1 [file2 ...]
import bpy
import json
import sys
import mathutils

for src in sys.argv[sys.argv.index('--') + 1:]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.endswith('.fbx'):
        bpy.ops.import_scene.fbx(filepath=src)
    elif src.endswith('.blend'):
        bpy.ops.wm.open_mainfile(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)
    rows = []
    for o in bpy.context.scene.objects:
        row = {'n': o.name, 't': o.type, 'parent': o.parent.name if o.parent else None}
        if o.type == 'MESH':
            ws = [o.matrix_world @ mathutils.Vector(c) for c in o.bound_box]
            mn = [min(v[i] for v in ws) for i in range(3)]
            mx = [max(v[i] for v in ws) for i in range(3)]
            row['min'] = [round(x, 3) for x in mn]
            row['max'] = [round(x, 3) for x in mx]
            row['v'] = len(o.data.vertices)
            row['mats'] = [m.name for m in o.data.materials if m]
        rows.append(row)
    acts = [(a.name, round(a.frame_range[1] - a.frame_range[0])) for a in bpy.data.actions]
    print('INSPECT ' + src.split('/')[-1] + ' ' + json.dumps({'objs': rows, 'actions': acts}))
