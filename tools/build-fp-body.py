# Headless Blender: build the first-person body (arms + hands + upper torso)
# from the Quaternius Universal Animation Library mannequin (CC0).
#
#  - drops every action (first-person motion is IK-driven in code),
#  - deletes the head, neck, pelvis and leg geometry (the camera is the head),
#  - splits the single mannequin material into GLOVE (hand + finger bones),
#    SLEEVE (forearm / upper arm) and VEST (clavicle / spine) materials by each
#    vertex's dominant bone, so the arms read as a jacket + tactical gloves,
#  - exports a skinned GLB with no animations.
#
# Usage: blender -b -P tools/build-fp-body.py -- <ual1_standard.glb> <out.glb>
import bpy
import sys

src, out = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)

for a in list(bpy.data.actions):
    bpy.data.actions.remove(a)

arm = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
arm.animation_data_clear()
mesh = next(o for o in bpy.context.scene.objects if o.type == 'MESH' and o.name.startswith('Mannequin'))
for o in list(bpy.context.scene.objects):
    if o.type == 'MESH' and o is not mesh:
        bpy.data.objects.remove(o)

DROP = ('Head', 'neck_01', 'pelvis', 'thigh_', 'calf_', 'foot_', 'ball_', 'spine_01')
GLOVE = ('hand_', 'index_', 'middle_', 'ring_', 'pinky_', 'thumb_')
SLEEVE = ('lowerarm_', 'upperarm_')

names = {g.index: g.name for g in mesh.vertex_groups}


def dominant(v):
    best, w = None, 0.0
    for g in v.groups:
        if g.weight > w:
            best, w = names.get(g.group), g.weight
    return best or ''


def mat(name, rgb, rough):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = 0.0
    return m


me = mesh.data
me.materials.clear()
me.materials.append(mat('fp_glove', (0.045, 0.047, 0.05), 0.85))
me.materials.append(mat('fp_sleeve', (0.16, 0.17, 0.12), 0.95))
me.materials.append(mat('fp_vest', (0.10, 0.11, 0.085), 0.9))

dom = [dominant(v) for v in me.vertices]
for p in me.polygons:
    ds = [dom[i] for i in p.vertices]
    if any(d.startswith(GLOVE) for d in ds) and sum(d.startswith(GLOVE) for d in ds) * 2 >= len(ds):
        p.material_index = 0
    elif any(d.startswith(SLEEVE) for d in ds):
        p.material_index = 1
    else:
        p.material_index = 2

# Slim the mannequin's chunky limbs: pull arm vertices toward their bone
# axis (sleeve 0.8, forearm 0.78) so the arms read as a jacketed soldier, not
# a bodybuilder, at 30 cm from the eye.
SLIM = {'upperarm_': 0.8, 'lowerarm_': 0.78}
bones = arm.data.bones
mw = mesh.matrix_world
amw = arm.matrix_world
for i, v in enumerate(me.vertices):
    d = dom[i]
    f = next((k for pre, k in SLIM.items() if d.startswith(pre)), None)
    if f is None:
        continue
    b = bones[d]
    h = amw @ b.head_local
    t = amw @ b.tail_local
    w = mw @ v.co
    ax = (t - h)
    L = ax.length
    u = max(0.0, min(1.0, (w - h).dot(ax) / (L * L)))
    p = h + ax * u
    if d.startswith('lowerarm_'):
        f = f + (0.97 - f) * u  # taper back to full width at the cuff
    w2 = p + (w - p) * f
    v.co = mw.inverted() @ w2

import bmesh
bm = bmesh.new()
bm.from_mesh(me)
bm.verts.ensure_lookup_table()
kill = [bm.verts[i] for i, d in enumerate(dom) if d.startswith(DROP)]
bmesh.ops.delete(bm, geom=kill, context='VERTS')
bm.to_mesh(me)
bm.free()

# The glTF import stored custom split normals; after moving vertices they are
# stale (striped shading). Clear them and shade smooth.
bpy.context.view_layer.objects.active = mesh
mesh.select_set(True)
try:
    bpy.ops.mesh.customdata_custom_splitnormals_clear()
except Exception as ex:  # older/newer API
    print('normals clear failed', ex)
for p in me.polygons:
    p.use_smooth = True

bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    export_animations=False,
    export_skins=True,
    export_morph=False,
    export_apply=False,
    export_yup=True,
)
print('BODY_OK verts', len(me.vertices))
