# Open-source viewmodel rigs: per-weapon values

**Date:** 2026-12-04
**Companion to:** `docs/research/viewmodel-research.md` (first pass: GodotFPS-Template, Xonotic, AssaultCube, ioquake3, Warfork, GZDoom, Sauerbraten, dhewm3, three.js examples, ASHFALL, call-of-duty-opus5, VoidStrike, Unity FPSController, Lyra).
**Method:** read-only source review through the GitHub API (`gh api`) and raw file fetches. No repository was cloned, no code was executed, nothing was installed. Constants are quoted from the files at research time.
**Conventions used below:**
- GRIT camera space: `+x` right, `+y` up, `-z` forward.
- Godot camera space is the same handedness (`-z` forward), so Godot values are quoted as-is.
- Unity is left-handed with `+z` forward. Unity values are quoted raw and then converted to GRIT space by `(x, y, z) -> (x, y, -z)`.
- Quake/Qfusion units are inches: `1 unit = 0.0254 m`.
- Doom units are also treated as inches (the player is 56 units tall).
- Radians in opus5 are converted to degrees for comparison, with the raw value quoted.

The most useful new finding is that **Warfork ships a per-weapon `handOffset` table** (10 weapons, six numbers each), and **Godot/Unity templates ship per-weapon hip and aim transforms** for rifle, pistol, shotgun, sniper, LMG and knife. Those give an actual cross-section of values rather than a single generic pose.

---

# 1. Warfork / Qfusion

- **Repo:** https://github.com/TeamForbiddenLLC/warfork-qfusion
- **Engine:** Qfusion (idTech 2/3 derivative)
- **License:** engine GPL-2.0 (README: "Engine License (GPLv2)"); assets have their own license (`assets/README.md`)
- **Key files:**
  - `source/cgame/cg_vweap.cpp` - view weapon placement, FOV, bob
  - `assets/data0_21pure/models/weapons/<weapon>/<weapon>.cfg` - per-weapon model config

## 1.1 Per-weapon `handOffset`

Each weapon model config has one line:

```ini
handOffset <fwd> <right> <up> <pitch> <yaw> <roll>
```

The exact parser was not located in the source tree, so the axis order is **inferred** from the values and from Qfusion's Quake-style axes (`x` forward, `y` right, `z` up). Values are Quake units and degrees. Treat the mapping as a strong inference, not a quoted fact.

| Weapon | `handOffset` (raw) | metres (fwd, right, up) | rotation (pitch, yaw, roll) | Class |
|---|---|---|---|---|
| machinegun | `2.2 0.0 -6.0 0 0 0` | `(0.056, 0.000, -0.152)` | `(0°, 0°, 0°)` | rifle/SMG |
| electrobolt | `6.2 -0.25 -5.1 0 0.0 0.0` | `(0.157, -0.006, -0.130)` | `(0°, 0°, 0°)` | SMG |
| riotgun | `2.5 -0.03 -5.5 0.2 0.5 0` | `(0.064, -0.001, -0.140)` | `(0.2°, 0.5°, 0°)` | shotgun |
| lasergun | `6.9 -0.02 -6.0 -6.5 0.8 0.0` | `(0.175, -0.001, -0.152)` | `(-6.5°, 0.8°, 0°)` | sniper |
| gunblade | `3.9 -0.10 -3.2 -3.0 0.8 0.0` | `(0.099, -0.003, -0.081)` | `(-3.0°, 0.8°, 0°)` | melee |
| glauncher | `5.6 0.3 -2.9 4.0 0.7 1.5` | `(0.142, 0.008, -0.074)` | `(4.0°, 0.7°, 1.5°)` | launcher |
| instagun | `2.5 -0.26 -3.2 1.2 0.0 0.0` | `(0.064, -0.007, -0.081)` | `(1.2°, 0°, 0°)` | rifle |
| plasmagun | `3.4 0.0 -4.6 0 0 0` | `(0.086, 0.000, -0.117)` | `(0°, 0°, 0°)` | SMG |
| rlauncher | `5.0 0.0 -4.5 0 0 0` | `(0.127, 0.000, -0.114)` | `(0°, 0°, 0°)` | launcher |
| shockwave | `2 0 -1.5 0 0 0` | `(0.051, 0.000, -0.038)` | `(0°, 0°, 0°)` | shotgun |

Hand-relative range across all 10 weapons: forward `0.051-0.175 m`, right `-0.007 to +0.008 m`, up `-0.038 to -0.152 m` (all weapons sit **below** the hand attachment), pitch `-6.5° to +4.0°`, yaw `0° to 0.8°`, roll `0° to 1.5°`.

## 1.2 Muzzle flash and animation timing

Every weapon config also defines flash and animation frames. Example (`electrobolt.cfg`):

```ini
flash 150 300 yes // [time] [radius] [fade]
flashColor 0.5 0.7 0.8

0  29  0  15 // IDLE
31  40  0  15 // ATTACK WEAK
41 50  0  15 // ATTACK STRONG
51  54  1  35 // DOWN
55  59  0  35 // UP
```

Per weapon flash time/radius:

| Weapon | flash time (ms) | radius |
|---|---|---|
| machinegun | 200 | 200 |
| plasmagun | 200 | 250 |
| lasergun | 75 | 150 |
| all others | 150 | 300 |

Animation timing (frames at the stated fps):
- Idle: 30 frames at 15 fps = **2.0 s loop**.
- Attack weak: 10 frames at 15 fps = **0.667 s**, or at 30 fps = **0.333 s** (machinegun, lasergun, plasmagun).
- Attack strong: same durations.
- Holster/down: 4 frames at 35 fps = **0.114 s**.
- Draw/up: 5 frames at 35 fps = **0.143 s**.

## 1.3 FOV, bob and hand offset code

`cg_vweap.cpp`:

```c
gunOffset[FORWARD] = gunOffset[FORWARD] * cgs.vidWidth / ( cgs.vidHeight * cg.view.fracDistFOV ) ;
```

Separate gun FOV by scaling the forward axis (no second pass):

```c
float gun_fov_x = bound( 20, cg_gun_fov->value, 160 );
...
fracWeapFOV = tan( gun_fov_x * ( M_PI/180 ) * 0.5f ) / cg.view.fracDistFOV;
VectorScale( &viewweapon->ent.axis[AXIS_FORWARD], fracWeapFOV, &viewweapon->ent.axis[AXIS_FORWARD] );
```

Bob (odd cycle shown):

```c
angles[ROLL] -= cg.xyspeed * cg.bobFracSin * 0.012;
angles[YAW]  -= cg.xyspeed * cg.bobFracSin * 0.006;
```

The `cg_handOffset` cvar shifts the gun right/left by `gunOffset[RIGHT] += handOffset` (for left-handed players it is negated).

**Takeaway for GRIT:** the handOffset table is the closest thing to an authored per-weapon hip pose in an old-school engine, and the draw/holster durations (0.14 s / 0.11 s) are a good baseline for a snappy survival FPS. The gun sits 4-15 cm below the hand pivot, which is exactly why pinning the muzzle to the crosshair looks wrong.

---

# 2. Godot FPS templates

## 2.1 bukkbeek/GodotFPS-Template

- **Repo:** https://github.com/bukkbeek/GodotFPS-Template
- **Engine:** Godot 4.6 (GDScript)
- **License:** MIT
- **Key files:**
  - `weapons/pistol.tscn`, `weapons/assualt_rifle.tscn`, `weapons/lmg.tscn`, `weapons/knife.tscn`
  - `common/weapon/weapon.gd`
  - `player/player.gd`

### Per-weapon aim markers

The arms root (`fps_demo_arms`) is tweened between `StandardAimPosition` and `FocusedAimPosition`. The marker transforms (Godot space, metres) are:

| Weapon | StandardAimPosition | FocusedAimPosition |
|---|---|---|
| pistol | `(0.15, -0.02, -0.1)` | (no focused marker in the scene) |
| assault rifle | `(0.25, -0.05, 0.05)` | `(0, -0.01, 0.05)` |
| LMG | `(0.4, -0.05, 0.2)` | `(0, 0, 0.05)` |
| knife | `(-0.05, 0, 0.25)` | `(-0.05, 0, 0.25)` (no ADS movement) |

Godot's `-z` is forward, so the positive `z` values mean the arms root sits slightly **behind** the camera; the gun geometry extends forward from it. The knife is the only weapon parented to `Holder_L` / `hand_L`; all firearms are children of `hand_R`. That is a concrete melee-specific hierarchy decision: **melee in the left hand, guns in the right**.

`weapon.gd`:

```gdscript
const AIM_TRANSITION_DURATION: float = 0.2
aim_tween.set_ease(Tween.EASE_IN_OUT)
aim_tween.set_trans(Tween.TRANS_CUBIC)
var target_transform = focused_aim_position.transform if aim_mode else standard_aim_position.transform
aim_tween.tween_property(fps_arms_root, "transform", target_transform, AIM_TRANSITION_DURATION)
```

Also `@export var focused_aim_fov: float = 60.0`, `standard_aim_angle: 2.0`, `focused_aim_angle: 0.0`; the rifle overrides `focused_aim_angle = 0.5`, the LMG `standard_aim_angle = 4.0`.

The viewmodel is rendered in a dedicated `SubViewport` whose camera copies the main camera every frame (`player/player.gd` / `sub_viewport.gd`), so the gun has its own depth buffer and near plane.

## 2.2 AxelReviron/Godot-FPS-Template

- **Repo:** https://github.com/AxelReviron/Godot-FPS-Template
- **Engine:** Godot 4.4.1
- **License:** MIT
- **Key files:**
  - `objects/weapons/ak47/ak47_resource.tres`
  - `objects/weapons/pistol/pistol_resource.tres`
  - `objects/weapons/weapon_controller.gd`
  - `objects/weapons/weapon_recoil.gd`
  - `objects/weapons/weapons_base_resource.gd`

### Per-weapon resource values

AK-47 (`ak47_resource.tres`):

```ini
position = Vector3(0.134, -0.143, -0.261)
rotation = Vector3(0, 89.1, 0)
scale = Vector3(1, 1, 1)
aim_position = Vector3(0, -0.069, -0.216)
aim_rotation = Vector3(0, 90, 0)
aim_speed = 8.0
aim_fov = 50.0
sway_speed_position = 0.07
sway_speed_rotation = 0.1
sway_amount_position = 0.1
sway_amount_rotation = 30.0
idle_sway_rotation_strength = 300.0
aim_recoil_amount_x = 0.06
aim_recoil_amount_y = 0.03
muzzle_flash_position = Vector3(0.491, 0.026, 0.011)
```

Pistol (`pistol_resource.tres`):

```ini
position = Vector3(0.155, -0.183, -0.53)
rotation = Vector3(0, 96.9, 0)
scale = Vector3(2, 2, 2)
aim_position = Vector3(0, -0.095, -0.334)
aim_rotation = Vector3(0, 90, 0)
aim_speed = 10.0
aim_fov = 50.0
sway_min = Vector2(-20, -20)
sway_max = Vector2(20, 20)
recoil_amount_x = 0.08
recoil_amount_y = 0.04
recoil_snap_amount = 3.0
recoil_speed = 7.0
aim_recoil_amount_x = 0.02
aim_recoil_amount_y = 0.01
muzzle_flash_position = Vector3(0.061, 0.037, 0)
```

The `rotation.y = 89-97°` is a **model-axis correction**, not a hip pose: the GLB's barrel points along Godot `+x`, so the resource yaws it onto `-z`. GRIT should keep this correction in the gun's local transform, not in the hip pose.

### Recoil curve

`weapon_recoil.gd`:

```gdscript
const MAX_RECOIL_X: float = 0.0015
const MAX_RECOIL_Y: float = 0.0020
...
target_position = lerp(target_position, Vector3.ZERO, weapon.recoil_speed * delta)
current_position = lerp(current_position, target_position, weapon.recoil_snap_amount * delta)
...
target_position += Vector3(
    -weapon.recoil_amount_x * 0.5, # Weapon goes close to the player
    weapon.recoil_amount_y  * 0.5, # Weapon goes up
    ...
)
```

So recoil is a two-stage exponential: the target returns at `recoil_speed` (7 for the pistol), the current position chases it at `recoil_snap_amount` (3). The kick is `-x` (toward the player) and `+y` (up), at half the authored amount.

## 2.3 KenneyNL/Starter-Kit-FPS

- **Repo:** https://github.com/KenneyNL/Starter-Kit-FPS
- **Engine:** Godot 4.6
- **License:** MIT
- **Files:** `scripts/weapon.gd`, `weapons/blaster.tres`, `weapons/blaster-repeater.tres`

`weapons/blaster.tres`:

```ini
rotation = Vector3(0, 180, 0)
muzzle_position = Vector3(0.1, -0.4, 1.5)
cooldown = 0.25
spread = 1.0
shot_count = 3
knockback = 40
min_knockback = Vector2(0.025, 0.025)
max_knockback = Vector2(0.045, 0.04)
```

No `position` is set, so the gun sits at the parent origin; the `rotation.y = 180°` again corrects the model axis, and the muzzle is at `+z 1.5` in the *uncorrected* model space (i.e. 1.5 m forward after the 180° yaw). Muzzle position is authored per weapon in the same resource as the pose.

---

# 3. Unity

## 3.1 YugG0/Unity-FPS-Weapon-Contoller

- **Repo:** https://github.com/YugG0/Unity-FPS-Weapon-Contoller
- **Engine:** Unity (C#)
- **License:** MIT
- **Key files:**
  - `FPS_Weapon_Controller/Data/AutomaticRifle.asset`, `Pistol.asset`, `Shotgun.asset`, `SniperRifle.asset`
  - `FPS_Weapon_Controller/Scripts/SwayAndBobbingController.cs`
  - `FPS_Weapon_Controller/Scripts/AimController.cs`
  - `FPS_Weapon_Controller/Scripts/RecoilController.cs`

### Per-weapon values (Unity space, metres/degrees)

| Weapon | defaultPosition | aimPosition | recoilRotation | recoilPosition | reducedRecoilAiming |
|---|---|---|---|---|---|
| AutomaticRifle | `(0.25, 0.05, 0.2)` | `(0, 0.15, 0)` | `(-7, 0.5, 0.5)` | `(0.05, 0, -0.3)` | 5 |
| Pistol | `(0.25, 0.05, 0.1)` | `(0, 0.167, 0)` | `(1, 0.5, 0.5)` | `(0.05, 0, -0.4)` | 5 |
| Shotgun | `(0.25, 0.05, -0.2)` | `(0, 0.16, 0)` | `(-23, 0, 0)` | `(0, 0, -0.5)` | 5 |
| SniperRifle | `(0.25, 0.1, 0.06)` | `(0, 0.25, -0.2)` | `(-16, 3, 3)` | `(0.05, 0.05, -0.5)` | 5 |

Converted to GRIT space (`z` negated):

| Weapon | hip (GRIT) | aim (GRIT) |
|---|---|---|
| rifle | `(0.25, 0.05, -0.2)` | `(0, 0.15, 0)` |
| pistol | `(0.25, 0.05, -0.1)` | `(0, 0.167, 0)` |
| shotgun | `(0.25, 0.05, 0.2)` | `(0, 0.16, 0)` |
| sniper | `(0.25, 0.1, -0.06)` | `(0, 0.25, 0.2)` |

The shotgun's hip `z` is positive in GRIT space (gun behind the camera) which is likely an authoring quirk; the rifle/pistol/sniper values are the credible ones. Recoil pitch ranges from `+1°` (pistol) through `-7°` (rifle) to `-23°` (shotgun), which is a useful per-class spread: the shotgun should kick about three times as hard as the rifle.

### Sway and bob constants

`SwayAndBobbingController.cs`:

```csharp
[SerializeField] private float swayAmount = 0.2f;
[SerializeField] private float maxSwayAmount = 0.2f;
[SerializeField] private float swaySmoothness = 4.0f;
[SerializeField] private float bobbingSpeed = 0.18f;
[SerializeField] private float bobbingVerticalAmount = 0.2f;
[SerializeField] private float bobbingHorizontalAmount = 0.05f;
[SerializeField] private float bobbingTiltAmount = 2.0f;
[SerializeField] private float shareAimingOn = 5;
```

ADS divides sway amount and max by `shareAimingOn` (5) and multiplies smoothness by 5:

```csharp
if (isAim) {
    currentSwayAmount /= shareAimingOn;
    currentMaxSwayAmount /= shareAimingOn;
    currentSwaySmoothness *= shareAimingOn;
}
```

`AimController.cs` uses `rateChange = 10f` with `Vector3.Lerp` toward the aim position.

`RecoilController.cs` applies camera rotation and viewmodel position separately, and divides recoil by `reducedRecoilAiming` while aiming.

## 3.2 Jonathon-A/FPSController

Covered in the first-pass doc (`Assets/Scripts/WeaponSway.cs`, `WeaponRecoil.cs`, `WeaponAim.cs`). It adds a wall-stow behaviour:

```csharp
transform.localRotation = Quaternion.Euler(0, (StowDistance - hit.distance) * -90 / StowDistance, 0);
```

That is worth keeping for GRIT's tight interiors.

---

# 4. three.js

## 4.1 call-of-duty-opus5

- **Repo:** https://github.com/erekjiang/call-of-duty-opus5
- **License:** no license file detected; reference only
- **Files:** `src/weapons/WeaponDefs.js`, `src/weapons/ViewModel.js`, `src/render/passes/ViewModelPass.js`

Per-weapon values (quoted from `WeaponDefs.js`):

| Weapon | hip `{x,y,z,rx,ry,rz}` | adsTime | adsFov (world) | adsVmFov | adsSightZ | kickPitch / kickYaw | recoilFreq / damp |
|---|---|---|---|---|---|---|---|
| M4A1 (AR) | `{0.118, -0.098, -0.415, -0.062, 0.056, 0.052}` | 0.19 | 55 | 44 | -0.168 | 0.72 / 0.34 | 27 / 0.62 |
| MPX-9 (SMG) | `{0.112, -0.092, -0.382, -0.060, 0.058, 0.056}` | 0.145 | 62 | 45 | -0.162 | 0.46 / 0.32 | 31 / 0.58 |
| SR-7 (sniper) | `{0.126, -0.116, -0.470, -0.058, 0.052, 0.046}` | 0.40 | 19 | 31 | -0.090 | 2.60 / 0.42 | 17 / 0.72 |

Hip rotation in degrees: AR `(-3.55, 3.21, 2.98)`, SMG `(-3.44, 3.32, 3.21)`, sniper `(-3.32, 2.98, 2.64)`. The values are remarkably consistent across classes: about `-3.5°` pitch, `+3°` yaw, `+3°` roll.

Sprint pose (AR): `{0.126, -0.166, -0.352, -0.320, -0.430, 0.560}`.

The ADS rule is stated directly in ASHFALL and implemented here as `adsSightZ`:

```js
adsSightZ: -0.168, // eye relief: how far in front of the eye the sight sits
```

## 4.2 ASHFALL

- **Repo:** https://github.com/acherm/ashfall
- **License:** not stated
- **File:** `src/weapons/weapon.js`

```js
const HIP_POS = new THREE.Vector3(0.16, -0.14, -0.34);
const HIP_ROT = { x: -0.015, y: 0.085, z: -0.05 };
const ADS_Y = -SIGHT_Y * SCALE;   // puts the optic axis on camera -Z
const SPRINT_POS = new THREE.Vector3(-0.055, -0.028, 0.045);
```

Hip rotation in degrees: `(-0.86, 4.87, -2.86)`. This is the cleanest statement of the ADS rule: **derive the ADS offset from the sight height, do not hand-tune the gun**.

---

# 5. idTech family

## 5.1 OpenJK

- **Repo:** https://github.com/JACoders/OpenJK
- **Engine:** idTech 3 / Jedi Academy
- **License:** GPL-2.0
- **Files:** `code/cgame/cg_weapons.cpp`, `code/game/weapons.h`

`CG_AddViewWeapon()` positions the hand entity, then attaches the gun to the hands model by tag:

```c
CG_CalculateWeaponPosition( hand.origin, angles );
...
VectorMA( hand.origin, cg_gun_x.value+extraOffset[0], cg.refdef.viewaxis[0], hand.origin );
VectorMA( hand.origin, (cg_gun_y.value+leanOffset+extraOffset[1]), cg.refdef.viewaxis[1], hand.origin );
VectorMA( hand.origin, (cg_gun_z.value+fovOffset+extraOffset[2]), cg.refdef.viewaxis[2], hand.origin );
...
CG_PositionEntityOnTag( &gun, &hand, weapon->handsModel, "tag_weapon");
```

Per-weapon extra offset (only three weapons):

```c
if( ps->weapon == WP_TUSKEN_RIFLE || ps->weapon == WP_NOGHRI_STICK || ps->weapon == WP_TUSKEN_STAFF )
{
    extraOffset[0] = 2;
    extraOffset[1] = -3;
    extraOffset[2] = -6;
}
```

That is `(forward +2, right -3, up -6)` in view axes, i.e. **2 units forward, 3 units left, 6 units down** for those weapons. Viewmodel FOV is explicit:

```c
if ( cg_fovViewmodel.integer )
{
    float fracDistFOV = tanf( cg_fov.value  * ( M_PI/180 ) * 0.5f );
    float fracWeapFOV = (1.0f / fracDistFOV) * tanf( cg_fovViewmodel.value * (M_PI / 180) * 0.5f );
    VectorScale( hand.axis[0], fracWeapFOV, hand.axis[0] );
}
```

FOV drop and lean:

```c
if ( cg_fovViewmodelAdjust.integer && actualFOV > 90 )
    fovOffset = -0.1 * ( actualFOV - 80 );
...
leanOffset = ps->leanofs * 0.25f;
fovOffset += abs(ps->leanofs) * -0.1f;
```

Muzzle: the flash is driven by `CG_DoMuzzleFlash(cent, org, dir, wData)`, using the weapon's `mMuzzleEffect` from `weaponData[]` and the gun model's `tag_flash` (the tagged flash call is commented out in the source, but the tag naming convention is still visible: `CG_PositionEntityOnTag( &flash, &gun, gun.hModel, "tag_flash")`).

## 5.2 ioquake3

Covered in the first pass: `CG_AddViewWeapon` uses `cg_gun_x/y/z`, `fovOffset = -0.2 * (fov - 90)`, `RF_DEPTHHACK`, bob angles `0.005/0.01/0.005`, and `MUZZLE_FLASH_TIME 20`.

## 5.3 Quake II (Yamagi)

- **Repo:** https://github.com/yquake2/yquake2
- **Engine:** idTech 2
- **License:** GPL-2.0 (GitHub metadata: NOASSERTION, but the project is GPL-2.0)
- **Files:** `src/game/player/view.c`, `src/game/player/weapon.c`

Gun bob angles (`view.c`):

```c
ent->client->ps.gunangles[ROLL] = xyspeed * bobfracsin * 0.005;
ent->client->ps.gunangles[YAW] = xyspeed * bobfracsin * 0.01;
...
if (bobcycle & 1)
{
    ent->client->ps.gunangles[ROLL] = -ent->client->ps.gunangles[ROLL];
    ent->client->ps.gunangles[YAW] = -ent->client->ps.gunangles[YAW];
}

ent->client->ps.gunangles[PITCH] = xyspeed * bobfracsin * 0.005;
```

Gun offset:

```c
VectorClear(ent->client->ps.gunoffset);
...
ent->client->ps.gunoffset[i] += forward[i] * (gun_y->value);
ent->client->ps.gunoffset[i] += right[i] * gun_x->value;
ent->client->ps.gunoffset[i] += up[i] * (-gun_z->value);
```

`gun_x/y/z` default to 0. Bob timing:

```c
bobmove = 0.25;   // selected by speed/state
bobmove = 0.125;
bobmove = 0.0625;
bobtime = (current_client->bobtime += bobmove);
bobcycle = (int)bobtime;
bobfracsin = fabs(sin(bobtime * M_PI));
```

Weapon kick is a single pitch value per shot (`weapon.c`):

```c
ent->client->kick_angles[0] = -1;
```

## 5.4 dhewm3

Covered in the first pass: per-weapon `muzzle_kick_angles`, `muzzle_kick_offset`, `muzzle_kick_time/maxtime` and `flashTime` are authored in the entity def; the flash comes from the `flash` joint. `flashTime` defaults to 250 ms.

---

# 6. Quake-derived arena engines

## 6.1 Xonotic

Covered in the first pass (`qcsrc/client/view.qc`): `cl_gunoffset` global offset, `cl_gunalign` 1/3/4, bob `gunorg.y = bspeed * cl_bobmodel_side * sin(s)`, `gunorg.z = bspeed * cl_bobmodel_up * cos(s * 2)`, defaults side 0.2, up 0.1, speed 10. There is **no per-weapon viewmodel offset table**; every weapon shares the same hands rig and the same global offset.

## 6.2 Unvanquished

- **Repo:** https://github.com/Unvanquished/Unvanquished
- **Engine:** idTech 3 derivative (Daemon)
- **License:** code GPL; assets CC (GitHub metadata: NOASSERTION)
- **Files:** `src/cgame/cg_weapons.cpp`, `src/cgame/cg_local.h`

`CG_CalculateWeaponPosition()`:

```c
filter.SetWidth( 350 );
...
float scale = ( cg.bobcycle & 1 ? -1 : 1 ) * cg.xyspeed;
VectorSet( offsets.bob,
    cg.xyspeed * cg.bobfracsin * 0.005f,
    scale * cg.bobfracsin * 0.005f,
    scale * cg.bobfracsin * 0.01f );
...
const float limitX = 1.5f;
const float scaleX = -2e-3;
const float limitY = 1.5f;
const float scaleY = 2e-3;

VectorAdd( angles, offsets.bob, angles );
VectorMA( cg.refdef.vieworg, atanf( offsets.angvel[ 0 ] * scaleY ) * limitY, cg.refdef.viewaxis[ 2 ], out_origin );
VectorMA( out_origin, atanf( offsets.angvel[ 1 ] * scaleX ) * limitX, cg.refdef.viewaxis[ 1 ], out_origin );
```

So the inertia offset is `atan(angvel * 2e-3) * 1.5` units, clamped by the `atan` and the 1.5 limit, smoothed with a 350 ms Gaussian moving average. The weapon configs (`configs/weapon/*.attr.cfg`) contain gameplay values only (spread, damage, reload), **no viewmodel offsets**.

## 6.3 Red Eclipse

- **Repo:** https://github.com/redeclipse/base
- **Engine:** Cube 2 derivative
- **License:** zlib-style Cube engine license (GitHub metadata: none)
- **Files checked:** `src/game/weapons.cpp`, `src/game/weapons.h`

No `hudgun`, `gunoffset` or viewmodel offset constants were found in the game code; the HUD gun is engine-side and driven by the model config. **No concrete rig values could be extracted.** Recorded rather than guessed.

## 6.4 OpenArena and Urban Terror

- OpenArena: https://github.com/OpenArena/legacy - shares the ioquake3 cgame, so the ioquake3 `cg_weapons.c` values apply.
- Urban Terror: https://github.com/FrozenSand/ioq3-for-UrbanTerror-4 - the public repository is the **engine only**; the cgame/weapon code is not published there. No per-weapon values available.

---

# 7. Doom

## 7.1 GZDoom

- **Repo:** https://github.com/ZDoom/gzdoom
- **License:** GPL-3.0
- **Files:** `wadsrc/static/zscript/actors/player/player.zs`, `wadsrc/static/zscript/actors/doom/weapon*.zs`

The bob curve is in `player.zs` (`BobWeapon`), already quoted in the first pass: `bobx = bobVal * BobIntensity * Rangex * ViewBob`, `r.X = bobx * cos(angle)`, `r.Y = boby * abs(sin(angle))`, with defaults `Weapon.BobSpeed 1.0`, `Weapon.BobRangeX 1.0`, `Weapon.BobRangeY 1.0`.

Per-weapon overrides are sparse. `Weapon.Kickback` is 100 for the fist and 0 for the chainsaw (`weaponfist.zs`, `weaponchainsaw.zs`); most weapons inherit the base class. There is **no per-weapon hip/ADS table** in Doom - the psprite is the weapon.

## 7.2 DSDA-Doom

- **Repo:** https://github.com/kraflab/dsda-doom
- **License:** GPL-2.0 (Doom lineage)
- **Files:** `prboom2/src/d_items.c`, `prboom2/src/d_items.h`, `prboom2/src/p_pspr.c`

`weaponinfo_t doom_weaponinfo[]` contains, per weapon: ammo type, up/down/ready/attack/flash states, ammo per shot and flags. It has **no positional fields**; the psprite position is state/sprite driven:

```c
#define WEAPONBOTTOM (FRACUNIT*128)
#define WEAPONTOP    (FRACUNIT*32)
...
psp->sx = FRACUNIT + FixedMul(player->bob, finecosine[angle]);
psp->sy = WEAPONTOP + FixedMul(player->bob, finesine[angle]);
```

Weapon raise/lower speed is `FRACUNIT*6` per tic, i.e. 6 units per 1/35 s. The full 96-unit travel from `WEAPONTOP` (32) to `WEAPONBOTTOM` (128) therefore takes 16 tics = **~0.46 s**. That is a useful draw/holster timing reference for a slow, heavy weapon.

---

# 8. Cube engines

## 8.1 AssaultCube

Covered in the first pass (`source/src/weapon.cpp`, `source/src/hudgun.h`): HUD gun rendered at a fixed **40° FOV** and `1.28` scale, kick `k_rot = mdl_kick_rot * kick`, `k_back = mdl_kick_back * kick / 10`, reload dip `-90 * sin(progress * PI)`. The per-weapon `guns[]` table could not be located in the public source during this pass, so the per-weapon kick values are not quoted here.

## 8.2 Sauerbraten

Covered in the first pass (`src/fpsgame/render.cpp`): `swaystep 35`, `swayside 0.04`, `swayup 0.05`, distance-driven phase, `hudgunorigin()` offset `-camup*1.0 + camright*0.8`.

---

# 9. Source SDK 2013

- **Repo:** https://github.com/ValveSoftware/source-sdk-2013
- **Engine:** Source
- **License:** Source SDK license (not OSI; GitHub metadata: NOASSERTION)
- **Key files:** `src/game/shared/hl2/basehlcombatweapon_shared.cpp`, `src/game/shared/baseviewmodel_shared.cpp`, `src/game/client/viewrender.cpp`, `src/game/client/clientmode_shared.cpp`

## 9.1 Viewmodel bob

```c
g_verticalBob = speed*0.005f;
g_verticalBob = g_verticalBob*0.3 + g_verticalBob*0.7*sin(cycle);
g_verticalBob = clamp( g_verticalBob, -7.0f, 4.0f );

g_lateralBob = speed*0.005f;
g_lateralBob = g_lateralBob*0.3 + g_lateralBob*0.7*sin(cycle);
g_lateralBob = clamp( g_lateralBob, -7.0f, 4.0f );
```

Applied:

```c
VectorMA( origin, g_verticalBob * 0.1f, forward, origin );
origin[2] += g_verticalBob * 0.1f;
angles[ ROLL ]  += g_verticalBob * 0.5f;
angles[ PITCH ] -= g_verticalBob * 0.4f;
angles[ YAW ]   -= g_lateralBob  * 0.3f;
VectorMA( origin, g_lateralBob * 0.8f, right, origin );
```

This is a good, cheap model: a 30/70 blend of constant and sine, clamped asymmetrically, with per-axis gains.

## 9.2 Viewmodel lag

```c
float g_fMaxViewModelLag = 1.5f;
...
float flSpeed = 5.0f;
...
VectorMA( origin, 5.0f, vDifference * -1.0f, origin );
...
VectorMA( origin, -pitch * 0.035f, forward, origin );
VectorMA( origin, -pitch * 0.03f,  right,   origin );
VectorMA( origin, -pitch * 0.02f,  up,      origin );
```

So the gun lags the view by up to 1.5 units, catches up at 5 units/s, and pitches back by 3.5%/3%/2% of the view pitch per axis. That is a very simple spring substitute.

## 9.3 Separate viewmodel pass

`viewrender.cpp`:

```cpp
viewModelSetup.zNear = viewRender.zNearViewmodel;
viewModelSetup.zFar  = viewRender.zFarViewmodel;
viewModelSetup.fov   = viewRender.fovViewmodel;
...
pRenderContext->DepthRange( 0.0f, 0.1f );
```

`clientmode_shared.cpp`:

```cpp
float ClientModeShared::GetViewModelFOV( void )
{
    return v_viewmodel_fov.GetFloat();
}
```

The `DepthRange(0, 0.1)` is the Source equivalent of ioquake3's `RF_DEPTHHACK`: compress the viewmodel into the near 10% of the depth buffer so it never clips into walls.

---

# 10. Inaccessible or no numeric data

| Target | URL | Result |
|---|---|---|
| Unreal SimpleFPSTemplate | https://github.com/tomlooman/SimpleFPSTemplate | The repository tree contains only `Content/Weapon` (binary `.uasset` content); no readable C++ rig constants. |
| OpenMW first-person bow | https://github.com/OpenMW/openmw | First-person weapons are animation-controller driven (`apps/openmw/mwrender/weaponanimation.cpp`); no numeric hip/ADS offsets were found. |
| Red Eclipse | https://github.com/redeclipse/base | No HUD-gun/viewmodel offset constants located in the game code. |
| Urban Terror cgame | https://github.com/FrozenSand/ioq3-for-UrbanTerror-4 | Public repo is engine-only; weapon code not published. |
| Unity FPS Sample | https://github.com/UnityTechnologies/FPS_Sample | 404 (removed), as recorded in the first-pass doc. |
| Unreal Lyra | Epic account required | Source private, as recorded in the first-pass doc. |

---

# 11. PER-WEAPON-TYPE RIG SPEC TABLE

## 11.1 Hip pose, camera space (metres, GRIT convention)

Only sources that author a **camera-space hip pose** are aggregated here: opus5, ASHFALL, Godot bukkbeek, Godot AxelReviron, Unity YugG0. Warfork is hand-relative and is kept separate in 11.2.

| Class | Sources (n) | x min / median / max | y min / median / max | z min / median / max |
|---|---|---|---|---|
| Rifle | 5 | 0.118 / **0.160** / 0.250 | -0.143 / **-0.098** / 0.050 | -0.415 / **-0.261** / 0.050 |
| SMG | 1 | 0.112 | -0.092 | -0.382 |
| Pistol | 3 | 0.150 / **0.155** / 0.250 | -0.183 / **-0.020** / 0.050 | -0.530 / **-0.100** / -0.100 |
| Shotgun | 1 | 0.250 | 0.050 | 0.200 |
| Sniper | 2 | 0.126 / **0.188** / 0.250 | -0.116 / **-0.008** / 0.100 | -0.470 / **-0.265** / -0.060 |
| Melee (knife) | 1 | -0.050 | 0.000 | 0.250 |
| Bow | 0 | - | - | - |

Caveats: the Godot bukkbeek rifle value `(0.25, -0.05, 0.05)` is an arms-root marker, not a gun position, and the Unity shotgun `z = +0.2` is behind the camera. The medians are therefore indicative, not a solved pose. The **most consistent** values across sources are the rifle `x ≈ 0.12-0.16`, `y ≈ -0.10 to -0.14`, `z ≈ -0.34 to -0.42`, which is exactly the opus5/ASHFALL cluster.

## 11.2 Hip pose, hand-relative (Warfork, metres)

| Class | Weapons | forward | right | up | pitch |
|---|---|---|---|---|---|
| SMG | electrobolt, plasmagun | 0.086-0.157 | -0.006-0 | -0.130 to -0.117 | 0° |
| Rifle | machinegun, instagun | 0.056-0.064 | -0.007-0 | -0.152 to -0.081 | 0-1.2° |
| Shotgun | riotgun, shockwave | 0.051-0.064 | -0.001-0 | -0.140 to -0.038 | 0.2° |
| Sniper | lasergun | 0.175 | -0.001 | -0.152 | -6.5° |
| Melee | gunblade | 0.099 | -0.003 | -0.081 | -3.0° |
| Launcher | glauncher, rlauncher | 0.127-0.142 | 0-0.008 | -0.114 to -0.074 | 0-4.0° |

Hand-relative median across all 10: `(0.093, 0.000, -0.116)`, rotation `(0°, 0°, 0°)`.

## 11.3 Hip rotation (camera space)

| Source | Class | Pitch | Yaw | Roll |
|---|---|---|---|---|
| opus5 | AR | -3.55° | +3.21° | +2.98° |
| opus5 | SMG | -3.44° | +3.32° | +3.21° |
| opus5 | sniper | -3.32° | +2.98° | +2.64° |
| ASHFALL | rifle | -0.86° | +4.87° | -2.86° |
| Warfork | sniper (hand) | -6.5° | +0.8° | 0° |
| Warfork | melee (hand) | -3.0° | +0.8° | 0° |

Range for camera-space rifle poses: pitch `-3.6° to -0.9°`, yaw `+3.0° to +4.9°`, roll `-2.9° to +3.2°`.

## 11.4 ADS / aim

| Source | Class | Aim pose or sight distance | Viewmodel FOV | World FOV | Notes |
|---|---|---|---|---|---|
| opus5 | AR | `adsSightZ -0.168` | 44 | 55 | base vm FOV 50 |
| opus5 | SMG | `adsSightZ -0.162` | 45 | 62 | |
| opus5 | sniper | `adsSightZ -0.090` | 31 | 19 | ocular close to eye |
| Godot bukkbeek | rifle | focused `(0, -0.01, 0.05)` | - | `focused_aim_fov 60` | 0.2 s cubic tween |
| Godot bukkbeek | LMG | focused `(0, 0, 0.05)` | - | 60 | |
| Godot Axel | AK | aim `(0, -0.069, -0.216)` | `aim_fov 50` | - | `aim_speed 8` |
| Godot Axel | pistol | aim `(0, -0.095, -0.334)` | `aim_fov 50` | - | `aim_speed 10`, scale 2 |
| Unity | rifle | aim `(0, 0.15, 0)` | - | - | `rateChange 10` |
| Unity | pistol | aim `(0, 0.167, 0)` | - | - | |
| Unity | shotgun | aim `(0, 0.16, 0)` | - | - | |
| Unity | sniper | aim `(0, 0.25, 0.2)` | - | - | |
| AssaultCube | all | - | 40 | world FOV | fixed narrow overlay |

**Eye relief** (distance from the eye to the sight plane), the only comparable ADS number across rigs: `0.090 m` (sniper) to `0.334 m` (pistol), with rifle values `0.168-0.216 m`. Viewmodel FOV range: **31-50°**; world FOV at ADS range: **19-62°**.

## 11.5 Muzzle definition

| Source | How the muzzle/flash point is defined | Lifetime |
|---|---|---|
| Warfork | `flash <time> <radius>` in the weapon cfg plus a flash tag on the MD3 | 75-200 ms |
| Godot bukkbeek | `MuzzleFlashPosition` node under `fps_demo_arms`, e.g. pistol `(0, -0.0079, -0.4548)`, rifle `(0, -0.1187, -1.1621)` | VFX scene |
| Godot Axel | `muzzle_flash_position` in the weapon resource, e.g. AK `(0.491, 0.026, 0.011)`, pistol `(0.061, 0.037, 0)` | VFX scene |
| Unity | muzzle transform on the weapon prefab | VFX prefab |
| OpenJK | `tag_flash` on the gun model, effect from `weaponData[].mMuzzleEffect` | effect-driven |
| ioquake3 | muzzle flash sprite on the weapon model | 20 ms |
| dhewm3 | `flash` joint on the viewmodel, plus a real light | 250 ms default |
| VoidStrike | camera-attached sphere at `(0.25, -0.2, -0.95)` | **anti-pattern** |

## 11.6 Motion and animation parameters

| Parameter | Values by source |
|---|---|
| Idle sway | Warfork idle 2.0 s loop; Axel `idle_sway_rotation_strength 300`, `random_sway_amount 5`; Unity sway amount 0.2 m, smooth 4 |
| Walk bob amplitude | Source SDK `speed*0.005` in, clamp `[-7, +4]`; Quake II `0.005/0.01/0.005` deg; Unvanquished `0.005/0.005/0.01`; Xonotic side 0.2/up 0.1; Sauerbraten side 0.04/up 0.05; opus5 stride 2.9 m |
| Bob shape | Xonotic `sin(s)` / `cos(2s)`; Doom `cos(angle)` / `abs(sin(angle))`; Source 30% constant + 70% sine |
| Aim transition | Godot bukkbeek 0.2 s cubic; Axel `aim_speed` 8 (rifle) / 10 (pistol); Unity `rateChange 10`; opus5 0.19 s (AR) / 0.145 s (SMG) / 0.40 s (sniper) |
| Recoil kick | Unity rotation `+1°` (pistol), `-7°` (rifle), `-16°` (sniper), `-23°` (shotgun); position `0.05/0/-0.3` to `0/0/-0.5` |
| Recoil recovery | Axel `recoil_speed 7`, `recoil_snap_amount 3`; opus5 spring `freq 27, damp 0.62` (AR), `31/0.58` (SMG), `17/0.72` (sniper) |
| Draw / holster | Warfork down 0.114 s, up 0.143 s; Doom raise/lower ~0.46 s |
| Attack duration | Warfork 0.333-0.667 s per attack animation |
| Reload | opus5 2.10/2.62 s (AR), 1.92/2.44 (SMG), 3.05 (sniper) |

## 11.7 Melee and bow

**Melee.**
- Warfork gunblade: hand-relative `(0.099, -0.003, -0.081) m`, pitch `-3.0°`, yaw `+0.8°`; attack animation 0.333-0.667 s.
- Godot bukkbeek knife: parented to **`Holder_L` / `hand_L`** (left hand), standard/focused pose `(-0.05, 0, 0.25)`; no ADS movement.
- OpenJK: the saber is attached with `tag_weapon` to the hands model; the swing is entirely animation-driven, no numeric arc in code.
- Doom: fist/chainsaw are psprite states; `Weapon.Kickback 100` for the fist, 0 for the chainsaw.

**Bow.**
No accessible open-source FPS with a numeric first-person bow rig was found. OpenMW's bow is animation-controller driven, and the Source bow in `surf5726/ReFoF` is a Source viewmodel with no published hip/ADS constants. The values in the GRIT application table are therefore **extrapolated**, not sourced.

---

# 12. GRIT application

GRIT conventions: camera `+x` right, `+y` up, `-z` forward; gun-local grip at origin, barrel `-z`, `+y` through the sights; arms rig parented to the camera; guns children of `handR`.

## 12.1 Hierarchy

Keep the proven structure: **arms root carries the hip/ADS pose, the gun is a fixed child of `handR`** (Godot bukkbeek, OpenJK `tag_weapon`, opus5 view-space rig). Do not animate the gun and the arms independently; one pose on the arms root plus one recoil spring on the gun is enough.

## 12.2 Recommended per-weapon values

These are a synthesis of the medians above, snapped to round numbers. They are **recommendations**, not quoted constants.

| Weapon | Hip pos (m) | Hip rot (deg) | ADS FOV (vm/world) | Eye relief (m) | Muzzle flash (sprite/light) | Recoil pitch/yaw (deg) |
|---|---|---|---|---|---|---|
| Pistol | `(0.15, -0.12, -0.33)` | `(-2, 4, 2)` | 48 / 60 | 0.22 | 30 ms / 120 ms | 0.5 / 0.25 |
| Rifle | `(0.14, -0.10, -0.36)` | `(-3.5, 3.2, 3.0)` | 44 / 55 | 0.18 | 35 ms / 150 ms | 0.72 / 0.34 |
| SMG | `(0.12, -0.10, -0.34)` | `(-3.4, 3.3, 3.2)` | 45 / 62 | 0.16 | 30 ms / 120 ms | 0.46 / 0.32 |
| Shotgun | `(0.14, -0.11, -0.30)` | `(-3.0, 2.5, 1.5)` | 46 / 60 | 0.20 | 35 ms / 150 ms | 1.5 / 0.4 |
| Sniper | `(0.13, -0.11, -0.42)` | `(-3.3, 3.0, 2.6)` | 31 / 19 | 0.10 | 30 ms / 150 ms | 2.60 / 0.42 |
| Melee | `(0.10, -0.15, -0.28)` | `(-10, 0, 12)` | none | - | - | - |
| Bow | `(0.10, -0.14, -0.32)` | `(-5, 8, -5)` | 44 / 55 | 0.25 | 30 ms / 120 ms | 0.6 / 0.2 |

The rifle/SMG/sniper rows are directly supported by opus5's per-weapon hip poses and ADS FOVs; the pistol and shotgun rows are interpolations between the pistol sources and the rifle cluster; the melee and bow rows are extrapolated.

## 12.3 ADS: align the sight, not the muzzle

Keep the rule from the first pass and ASHFALL:

```
ADS_Y = -sightHeight * gunScale
```

For the full 3D solve, with `sightLocal` the sight centre in gun-local space and `eyeRelief` the distance from the camera:

```
R_des = R_cam * R_align
P_des = P_cam + R_cam * (0, 0, -eyeRelief) - R_des * sightLocal
```

Then convert to an arms-root pose once per weapon and store it (the Godot `FocusedAimPosition` marker pattern). Eye relief by class: pistol 0.22, rifle 0.18, SMG 0.16, shotgun 0.20, sniper 0.10, bow 0.25.

## 12.4 Motion stack

Recommended layering, cheapest first:

```
armsRoot = hipPose (lerp to adsPose with smootherstep, 0.15-0.20 s)
         + bob (stride-locked, scaled by 1 - 0.8*ads)
         + sway spring (w = 13 + 9*ads, z = 0.74 + 0.14*ads)
gun      = gunLocal + recoil spring (w = 27, z = 0.62 AR; 31/0.58 SMG; 17/0.72 sniper)
muzzle   = child of gun muzzle bone
```

Bob amplitudes (metres/radians), from the Xonotic/Source/opus5 blend in the first pass:

```
x  = 0.012 * weight * sin(phase)
y  = 0.008 * weight * cos(2 * phase)
rx = 0.004 * weight * cos(2 * phase)
rz = 0.010 * weight * sin(phase)
stride = 2.9 m; weight = clamp(speed / 4.4, 0, 1.45)
```

The Source SDK gains are a good sanity check for the angular part: roll 0.5, pitch -0.4, yaw -0.3 per unit of bob.

## 12.5 Draw, holster and attack

Use Warfork's timings as the default because they are short and readable: **holster 0.11 s, draw 0.14 s, attack 0.33-0.67 s**. Scale the attack duration per weapon class (pistol fastest, shotgun/sniper slower) and drive reload from the gameplay timer, not the animation (first-pass S9).

## 12.6 Melee and bow

- **Melee:** GRIT has only `handR`, so keep the knife in the right hand but author the swing as an arc around the grip, not a translation: pitch `-10°` at rest, `+25°` at the top of the swing, `-35°` at impact, with 10-12° of roll. The Godot knife's left-hand parenting is the one structural difference worth noting; if GRIT later gets a left hand, move melee there.
- **Bow:** parent the bow to `handR`, keep the arrow nock on the sight line, and use the ADS solve with a longer eye relief (0.25 m) because the string hand comes to the face. Draw the string with a separate bone/constraint, not by moving the whole bow. These values are extrapolated; there is no open-source numeric bow rig to copy.

## 12.7 What to copy from where

| Need | Copy from |
|---|---|
| Per-weapon hip table | Warfork `handOffset` structure + opus5 hip poses |
| Aim marker authoring | Godot bukkbeek `StandardAimPosition` / `FocusedAimPosition` |
| Recoil split | Unity YugG0 `recoilRotation` vs `recoilPosition`; opus5 camera vs viewmodel |
| Cheap bob | Source SDK 30/70 sine blend with asymmetric clamp |
| Inertia without a spring | Unvanquished `atan(angvel * 2e-3) * 1.5` |
| Viewmodel pass | Source SDK `DepthRange(0, 0.1)`; Godot `SubViewport`; opus5 `ViewModelPass` |
| Draw/holster timing | Warfork 35 fps down/up frames |

---

# 13. Source index

| Project | Engine | License | Key files |
|---|---|---|---|
| [Warfork](https://github.com/TeamForbiddenLLC/warfork-qfusion) | Qfusion | GPL-2.0 (engine) | `source/cgame/cg_vweap.cpp`, `assets/data0_21pure/models/weapons/*/*.cfg` |
| [GodotFPS-Template](https://github.com/bukkbeek/GodotFPS-Template) | Godot 4.6 | MIT | `weapons/*.tscn`, `common/weapon/weapon.gd` |
| [Godot-FPS-Template](https://github.com/AxelReviron/Godot-FPS-Template) | Godot 4.4.1 | MIT | `objects/weapons/*/*_resource.tres`, `weapon_controller.gd`, `weapon_recoil.gd` |
| [Starter-Kit-FPS](https://github.com/KenneyNL/Starter-Kit-FPS) | Godot 4.6 | MIT | `scripts/weapon.gd`, `weapons/blaster.tres` |
| [Unity-FPS-Weapon-Contoller](https://github.com/YugG0/Unity-FPS-Weapon-Contoller) | Unity | MIT | `Data/*.asset`, `Scripts/SwayAndBobbingController.cs`, `AimController.cs`, `RecoilController.cs` |
| [FPSController](https://github.com/Jonathon-A/FPSController) | Unity | not stated | `Assets/Scripts/WeaponSway.cs`, `WeaponRecoil.cs`, `WeaponAim.cs` |
| [call-of-duty-opus5](https://github.com/erekjiang/call-of-duty-opus5) | three.js | not stated | `src/weapons/WeaponDefs.js`, `ViewModel.js`, `src/render/passes/ViewModelPass.js` |
| [ASHFALL](https://github.com/acherm/ashfall) | three.js | not stated | `src/weapons/weapon.js` |
| [OpenJK](https://github.com/JACoders/OpenJK) | idTech 3 | GPL-2.0 | `code/cgame/cg_weapons.cpp`, `code/game/weapons.h` |
| [ioquake3](https://github.com/ioquake/ioq3) | idTech 3 | GPL-2.0 | `code/cgame/cg_weapons.c`, `cg_local.h` |
| [Yamagi Quake II](https://github.com/yquake2/yquake2) | idTech 2 | GPL-2.0 | `src/game/player/view.c`, `weapon.c` |
| [Unvanquished](https://github.com/Unvanquished/Unvanquished) | Daemon/idTech 3 | GPL (code) | `src/cgame/cg_weapons.cpp`, `cg_local.h` |
| [Xonotic](https://github.com/xonotic/xonotic-data.pk3dir) | DarkPlaces | GPL-2.0-or-later | `qcsrc/client/view.qc`, `xonotic-client.cfg` |
| [AssaultCube](https://github.com/assaultcube/AC) | Cube | GPL-2.0 / zlib | `source/src/weapon.cpp`, `hudgun.h` |
| [Sauerbraten](https://github.com/embeddedc/sauerbraten) | Cube 2 | zlib | `src/fpsgame/render.cpp` |
| [GZDoom](https://github.com/ZDoom/gzdoom) | Doom-derived | GPL-3.0 | `wadsrc/static/zscript/actors/player/player.zs`, `weapon*.zs` |
| [DSDA-Doom](https://github.com/kraflab/dsda-doom) | Doom | GPL-2.0 | `prboom2/src/d_items.c`, `p_pspr.c` |
| [dhewm3](https://github.com/dhewm/dhewm3) | idTech 4 | GPL-3.0 | `neo/game/Weapon.cpp` |
| [Source SDK 2013](https://github.com/ValveSoftware/source-sdk-2013) | Source | Source SDK license | `src/game/shared/hl2/basehlcombatweapon_shared.cpp`, `baseviewmodel_shared.cpp`, `src/game/client/viewrender.cpp` |
| [Red Eclipse](https://github.com/redeclipse/base) | Cube 2 | zlib-style | `src/game/weapons.cpp` (no rig constants found) |
| [OpenArena](https://github.com/OpenArena/legacy) | idTech 3 | GPL-2.0 | shares ioquake3 cgame |
| [Urban Terror](https://github.com/FrozenSand/ioq3-for-UrbanTerror-4) | idTech 3 | GPL-2.0 | engine only |
| [OpenMW](https://github.com/OpenMW/openmw) | OpenMW | GPL-3.0 | `apps/openmw/mwrender/weaponanimation.cpp` |
| [SimpleFPSTemplate](https://github.com/tomlooman/SimpleFPSTemplate) | Unreal | - | `Content/Weapon` (binary assets only) |

**License caution:** constants and formulas are facts, but code snippets are copyrighted. MIT/GPL/zlib projects can be reused under their terms. The "not stated" three.js/Unity repositories should be treated as reading material only unless a license is confirmed.
