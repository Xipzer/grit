# Headless Blender: orthographic side renders of gun/tool models with a 5 cm
# grid, one PNG per file, in the model's NORMALISED frame (Blender: +Y = barrel,
# +Z = up; glTF: -Z = barrel, +Y = up). Used to read socket coordinates.
# Usage: blender -b -P tools/blender-gunsheet.py -- <outdir> file1 [file2 ...]
import bpy
import sys
import math
import mathutils

args = sys.argv[sys.argv.index('--') + 1:]
outdir, files = args[0], args[1:]

for src in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.endswith('.fbx'):
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)
    sc = bpy.context.scene
    meshes = [o for o in sc.objects if o.type == 'MESH']
    # Normalised models run along +Y: turn them so the long axis is +X
    # (muzzle to the right of the side view).
    if src.endswith('.glb'):
        piv = bpy.data.objects.new('piv', None)
        sc.collection.objects.link(piv)
        for o in sc.objects:
            if o.parent is None and o is not piv:
                o.parent = piv
        piv.rotation_euler = (0, 0, -math.pi / 2)
        bpy.context.view_layer.update()
    mn = mathutils.Vector((1e9,) * 3)
    mx = -mn
    for o in meshes:
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            mn = mathutils.Vector(map(min, mn, w))
            mx = mathutils.Vector(map(max, mx, w))
    ctr = (mn + mx) / 2
    size = max(mx - mn)
    # Grid lines every 5 cm in the X=0 plane (side view looks along -X).
    gm = bpy.data.meshes.new('grid')
    verts, edges = [], []
    step = 0.05
    alongX = (mx.x - mn.x) > (mx.y - mn.y)
    # long axis a (screen right), view axis b (looked along)
    la, lb = (0, 1) if alongX else (1, 0)
    def P(a, z):
        v = [0.0, 0.0, z]
        v[la] = a
        v[lb] = mx[lb] + 0.01 if not alongX else mn[lb] - 0.01
        return tuple(v)
    y0, y1 = math.floor(mn[la] / step) * step, math.ceil(mx[la] / step) * step
    z0, z1 = math.floor(mn.z / step) * step, math.ceil(mx.z / step) * step
    y = y0
    while y <= y1 + 1e-6:
        verts += [P(y, z0), P(y, z1)]
        edges.append((len(verts) - 2, len(verts) - 1))
        y += step
    z = z0
    while z <= z1 + 1e-6:
        verts += [P(y0, z), P(y1, z)]
        edges.append((len(verts) - 2, len(verts) - 1))
        z += step
    gm.from_pydata(verts, edges, [])
    go = bpy.data.objects.new('grid', gm)
    sc.collection.objects.link(go)
    mod = go.modifiers.new('w', 'WIREFRAME')
    mod.thickness = 0.0015
    cam_d = bpy.data.cameras.new('c')
    cam_d.type = 'ORTHO'
    cam_d.ortho_scale = size * 1.15
    cam = bpy.data.objects.new('c', cam_d)
    sc.collection.objects.link(cam)
    if alongX:
        cam.location = (ctr.x, ctr.y - 5, ctr.z)
        cam.rotation_euler = (math.pi / 2, 0, 0)
    else:
        cam.location = (ctr.x + 5, ctr.y, ctr.z)
        cam.rotation_euler = (math.pi / 2, 0, math.pi / 2)
    sc.camera = cam
    w = bpy.data.worlds.new('w')
    w.color = (0.55, 0.58, 0.62)
    sc.world = w
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'MATERIAL'
    sc.render.resolution_x = 1000
    sc.render.resolution_y = 500
    name = src.split('/')[-1].rsplit('.', 1)[0]
    sc.render.filepath = f'{outdir}/{name}.png'
    bpy.ops.render.render(write_still=True)
    print('SHEET', name, [round(v, 3) for v in mn], [round(v, 3) for v in mx])
