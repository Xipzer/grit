# Headless Blender: build the first-person weapon GLBs (Quaternius Ultimate Gun
# Pack, Survival Pack, Medieval Weapons, CreativeTrio; all CC0).
#
# For every entry in the manifest the model is
#   1. joined into one mesh with transforms applied,
#   2. rotated so the barrel / business end points along Blender +Y
#      (glTF -Z) with +Z up (glTF +Y), via `rot` (degrees XYZ),
#   3. scaled so its long axis is `len` metres,
#   4. translated so `origin` (normalised, metres, Blender Y/Z after
#      scaling from the rear-bottom corner) is at the origin: the grip
#      point the right hand wraps,
#   5. split into named moving parts: every loose island whose centre lies
#      inside one of the part's boxes (normalised Y/Z ranges, before the
#      origin shift) becomes that part (`mag`, `slide`, `pump`, `bolt`...),
#   6. given socket empties (`sockets`, same normalised Y/Z frame, X = 0)
#      for muzzle / sight / grip_l etc.,
# and exported as a GLB of named nodes: `body` + parts + sockets.
#
# Usage: blender -b -P tools/build-fp-guns.py -- manifest.json outdir [--probe]
#   --probe: print each island (centre, size, verts) in the normalised frame
#            instead of exporting.
import bpy
import bmesh
import json
import math
import sys
import mathutils

args = sys.argv[sys.argv.index('--') + 1:]
manifest, outdir = json.load(open(args[0])), args[1]
probe = '--probe' in args
only = [a for a in args[2:] if not a.startswith('--')]


def load(src):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.endswith('.fbx'):
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    for o in list(bpy.context.scene.objects):
        if o.type not in ('MESH',):
            bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
        o.modifiers.clear()
    bpy.context.view_layer.objects.active = meshes[0]
    for o in meshes:
        o.parent = None
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def bounds(o):
    vs = [v.co for v in o.data.vertices]
    return (mathutils.Vector([min(v[i] for v in vs) for i in range(3)]),
            mathutils.Vector([max(v[i] for v in vs) for i in range(3)]))


def hit(b, cy, cz):
    # [cy, cz] = island centre match (2 mm); [y0, y1, z0, z1] = centre in box.
    if len(b) == 2:
        return abs(b[0] - cy) < 0.002 and abs(b[1] - cz) < 0.002
    return b[0] <= cy <= b[1] and b[2] <= cz <= b[3]


report = {}
for name, e in manifest.items():
    if only and name not in only:
        continue
    ob = load(e['src'])
    ob.name = name
    me = ob.data
    r = [math.radians(a) for a in e.get('rot', [0, 0, 90])]
    me.transform(mathutils.Euler(r, 'XYZ').to_matrix().to_4x4())
    mn, mx = bounds(ob)
    ax = e.get('lenAxis', 1)
    s = e['len'] / (mx[ax] - mn[ax])
    # Centre on X, rear-bottom corner at Y=0/Z=0 (the normalised frame).
    me.transform(mathutils.Matrix.Scale(s, 4))
    mn, mx = bounds(ob)
    me.transform(mathutils.Matrix.Translation((-(mn.x + mx.x) / 2, -mn.y, -mn.z)))
    me.transform(mathutils.Matrix.Diagonal((e.get('xs', 1.0), 1, 1, 1)))
    for p in me.polygons:
        p.use_smooth = False

    # Islands.
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    seen, islands = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, isl = [v], []
        seen.add(v.index)
        while stack:
            c = stack.pop()
            isl.append(c.index)
            for ed in c.link_edges:
                o = ed.other_vert(c)
                if o.index not in seen:
                    seen.add(o.index)
                    stack.append(o)
        islands.append(isl)
    info = []
    for isl in islands:
        cs = [bm.verts[i].co for i in isl]
        lo = [min(c[k] for c in cs) for k in range(3)]
        hi = [max(c[k] for c in cs) for k in range(3)]
        info.append({'c': [round((lo[k] + hi[k]) / 2, 4) for k in range(3)],
                     'sz': [round(hi[k] - lo[k], 4) for k in range(3)], 'n': len(isl)})
    bmx = bounds(ob)[1]
    if probe:
        bz = [v.co.z for v in me.vertices if v.co.y < 0.12 * bmx.y]
        butt = round((min(bz) + max(bz)) / 2, 4) if bz else None
        print('PROBE', name, json.dumps({'size': [round(v, 4) for v in bmx], 'butt': butt, 'islands': info}))
        bm.free()
        continue

    # Assign islands to parts by centre-in-box (Y/Z, normalised frame).
    parts = e.get('parts', {})
    owner = {}
    for pi, isl in enumerate(islands):
        cy, cz = info[pi]['c'][1], info[pi]['c'][2]
        for pname, boxes in parts.items():
            if any(hit(b, cy, cz) for b in boxes):
                owner[pi] = pname
                break
    bm.free()
    origin = mathutils.Vector((0, e['origin'][0], e['origin'][1]))
    objs = {}
    for pname in parts:
        idx = [i for i, isl in enumerate(islands) if owner.get(i) == pname]
        if not idx:
            print('WARN', name, 'part', pname, 'empty')
            continue
        vset = set(v for i in idx for v in islands[i])
        bpy.ops.object.select_all(action='DESELECT')
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='DESELECT')
        bpy.ops.object.mode_set(mode='OBJECT')
        for v in me.vertices:
            v.select = v.index in vset
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.separate(type='SELECTED')
        bpy.ops.object.mode_set(mode='OBJECT')
        part = next(o for o in bpy.context.selected_objects if o is not ob)
        part.name = pname
        # The vertex indices shift after a separate: rebuild the island map.
        objs[pname] = part
        # Recompute islands for the remaining body.
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.verts.ensure_lookup_table()
        seen, islands = set(), []
        for v in bm.verts:
            if v.index in seen:
                continue
            stack, isl = [v], []
            seen.add(v.index)
            while stack:
                c = stack.pop()
                isl.append(c.index)
                for ed in c.link_edges:
                    o = ed.other_vert(c)
                    if o.index not in seen:
                        seen.add(o.index)
                        stack.append(o)
            islands.append(isl)
        owner = {}
        for pi, isl in enumerate(islands):
            cs = [bm.verts[i].co for i in isl]
            cy = (min(c[1] for c in cs) + max(c[1] for c in cs)) / 2
            cz = (min(c[2] for c in cs) + max(c[2] for c in cs)) / 2
            for pn, boxes in parts.items():
                if pn in objs:
                    continue
                if any(hit(b, cy, cz) for b in boxes):
                    owner[pi] = pn
                    break
        bm.free()

    # Move everything so the grip origin is at 0; each part pivots at its
    # own bbox centre (so a mag can be pulled and rotated about itself).
    ob.name = 'body'
    me.transform(mathutils.Matrix.Translation(-origin))
    for pname, part in objs.items():
        part.data.transform(mathutils.Matrix.Translation(-origin))
        lo, hi = bounds(part)
        c = (lo + hi) / 2
        piv = e.get('pivots', {}).get(pname)
        if piv:
            c = mathutils.Vector((0, piv[0], piv[1])) - origin
        part.data.transform(mathutils.Matrix.Translation(-c))
        part.location = c
    root = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(root)
    ob.parent = root
    for part in objs.values():
        part.parent = root
    for sname, sp in e.get('sockets', {}).items():
        em = bpy.data.objects.new(sname, None)
        bpy.context.scene.collection.objects.link(em)
        em.location = mathutils.Vector((0, sp[0], sp[1])) - origin
        em.parent = root
    for m in bpy.data.materials:
        m.use_backface_culling = False
        # FBX import leaves alpha 0 (alphaMode MASK): force opaque.
        if m.node_tree:
            for nd in m.node_tree.nodes:
                if nd.type == 'BSDF_PRINCIPLED':
                    nd.inputs['Alpha'].default_value = 1.0
        if hasattr(m, 'surface_render_method'):
            m.surface_render_method = 'DITHERED'
        m.blend_method = 'OPAQUE' if hasattr(m, 'blend_method') else None
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(filepath=f'{outdir}/{name}.glb', export_format='GLB',
                              export_animations=False, export_yup=True, export_apply=True)
    report[name] = {'parts': list(objs.keys()), 'size': [round(v, 3) for v in bmx]}
print('BUILD ' + json.dumps(report))
