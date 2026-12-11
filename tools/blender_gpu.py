# Shared Blender render-device setup: every Cycles render or bake in tools/
# runs on the GPU (CUDA; OptiX is not available under WSL). CPU is only a
# fallback when Blender finds no CUDA device, and it says so loudly.
# Workbench/EEVEE paths already render through the GPU and need nothing here.
import bpy


def use_cycles_gpu(scene=None):
    """Switch `scene` to Cycles on CUDA. Returns the device names in use."""
    scene = scene or bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    names = []
    try:
        prefs.compute_device_type = 'CUDA'
        if hasattr(prefs, 'refresh_devices'):
            prefs.refresh_devices()
        else:
            prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == 'CUDA'
            if d.use:
                names.append(d.name)
    except TypeError:
        # This Blender build has no CUDA backend at all.
        names = []
    if names:
        scene.cycles.device = 'GPU'
        print('GRIT_CYCLES_DEVICE CUDA ' + ', '.join(names))
    else:
        prefs.compute_device_type = 'NONE'
        scene.cycles.device = 'CPU'
        print('GRIT_CYCLES_DEVICE CPU  WARNING: no CUDA device found, '
              'Cycles is falling back to the CPU')
    return names
