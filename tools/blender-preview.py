# Headless Blender preview: import a GLB/FBX/.blend, frame it, render a PNG and
# print the armature / bone / action / mesh summary as JSON.
# Usage: blender -b -P tools/blender-preview.py -- <in> <out.png> [view: front|side|fp]
import bpy
import json
import math
import sys
import mathutils

argv = sys.argv[sys.argv.index('--') + 1:]
src, out = argv[0], argv[1]
view = argv[2] if len(argv) > 2 else 'front'

if src.endswith('.blend'):
    bpy.ops.wm.open_mainfile(filepath=src)
else:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.endswith('.fbx'):
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)

scene = bpy.context.scene
info = {'armatures': [], 'meshes': [], 'actions': [a.name for a in bpy.data.actions]}
for o in scene.objects:
    if o.type == 'ARMATURE':
        info['armatures'].append({'name': o.name, 'bones': [b.name for b in o.data.bones]})
    elif o.type == 'MESH':
        info['meshes'].append({'name': o.name, 'verts': len(o.data.vertices),
                               'mats': [m.name for m in o.data.materials if m]})

# Bounds of visible meshes (evaluated, world space).
dg = bpy.context.evaluated_depsgraph_get()
mn = mathutils.Vector((1e9, 1e9, 1e9))
mx = -mn
for o in scene.objects:
    if o.type != 'MESH' or o.hide_render:
        continue
    for c in o.bound_box:
        w = o.matrix_world @ mathutils.Vector(c)
        mn = mathutils.Vector(map(min, mn, w))
        mx = mathutils.Vector(map(max, mx, w))
info['bounds'] = [list(mn), list(mx)]
ctr = (mn + mx) / 2
size = max((mx - mn).length, 0.01)

cam_data = bpy.data.cameras.new('cam')
cam = bpy.data.objects.new('cam', cam_data)
scene.collection.objects.link(cam)
if view == 'auto':
    ext = mx - mn
    i = min(range(3), key=lambda k: ext[k])
    d = [0.0, 0.0, 0.0]
    d[i] = 1.0
    d[(i + 2) % 3] += 0.15
else:
    d = {'front': (0, -1, 0.35), 'side': (1, 0, 0.2), 'fp': (0.0, 1.0, 0.25), 'back': (0, 1, 0.3)}[view]
dirv = mathutils.Vector(d).normalized()
cam.location = ctr + dirv * size * 1.1
world = bpy.data.worlds.new('w')
world.color = (0.5, 0.55, 0.6)
scene.world = world
cam.rotation_euler = (ctr - cam.location).to_track_quat('-Z', 'Y').to_euler()
cam_data.lens = 40
scene.camera = cam
light = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
light.rotation_euler = (0.7, 0.2, 0.5)
scene.collection.objects.link(light)
scene.render.engine = 'BLENDER_WORKBENCH'
scene.display.shading.light = 'STUDIO'
scene.display.shading.color_type = 'TEXTURE'
scene.render.resolution_x = 640
scene.render.resolution_y = 640
scene.render.filepath = out
bpy.ops.render.render(write_still=True)
print('PREVIEW_JSON ' + json.dumps(info))
