# Viewmodel & Weapon-Handling Research for GRIT

**Date:** 2026-12-04
**Scope:** first-person viewmodel anchoring, ADS alignment, sway/bob, recoil, muzzle flash, reload sync, spread/falloff/headshots.
**Method:** read-only source review of public repositories (raw source fetched, no code executed, nothing installed). Constants below are quoted from the linked files at the time of research. Where a repository was inaccessible it is listed in [Coverage notes](#coverage-notes).

GRIT's current implementation lives in `src/game/Character.ts` (`ARM_GUN_LOCAL`, `MUZZLE_LOCAL`, `GUN_POSE`, `HIP_POS`/`HIP_QUAT`, ADS lerp, sway) and `src/game/Weapon.ts` (fire interval, recoil, ADS blend, reload timer, spread). The central finding of this research is that **ADS must align the sight line, not the muzzle**. A muzzle is offset below/right of the sight line by the sight height, so pinning it to the crosshair guarantees the iron sights sit off-centre. Every mature FPS codebase reviewed here either uses an explicit sight/optic reference point or a per-weapon aim pose.

---

## 1. GodotFPS-Template

- **Repo:** https://github.com/bukkbeek/GodotFPS-Template
- **Engine:** Godot 4.6 (GDScript)
- **License:** MIT (GitHub API metadata)
- **Relevant files:**
  - https://github.com/bukkbeek/GodotFPS-Template/blob/main/player/player.gd
  - https://github.com/bukkbeek/GodotFPS-Template/blob/main/common/weapon/weapon.gd
  - https://github.com/bukkbeek/GodotFPS-Template/blob/main/common/utils/weapon_sub_viewport.gd

### Viewmodel anchoring / ADS
- The weapon rig has two `Marker3D` poses per weapon, `StandardAimPosition` and `FocusedAimPosition` (`weapon.gd`). ADS is a tween of `fps_arms_root.transform` between those markers:
  ```gdscript
  const AIM_TRANSITION_DURATION: float = 0.2
  aim_tween.set_ease(Tween.EASE_IN_OUT)
  aim_tween.set_trans(Tween.TRANS_CUBIC)
  var target_transform = focused_aim_position.transform if aim_mode else standard_aim_position.transform
  aim_tween.tween_property(fps_arms_root, "transform", target_transform, AIM_TRANSITION_DURATION)
  ```
- ADS also changes world FOV: `@export var focused_aim_fov: float = 60.0`, emitted on entering ADS (`Global.active_camera_fov_changed.emit(focused_aim_fov)`), with `standard_aim_angle: 2.0` / `focused_aim_angle: 0.0` for the rig angles.
- The viewmodel is rendered through a dedicated `SubViewport` with its own `Camera3D`; the camera copies the main camera transform every frame:
  ```gdscript
  func _process(_delta: float) -> void:
      camera.global_transform = main_camera.global_transform
  ```
  This is the "separate viewmodel pass" pattern: the gun cannot clip into world geometry because it has its own depth buffer.

### Bob
`player.gd`:
```gdscript
const BOB_FREQ = 2.0
const BOB_AMP = 0.08
t_bob += velocity.length() * float(is_on_floor()) * delta
camera_holder.transform.origin = _headbob(t_bob)

func _headbob(time) -> Vector3:
    var pos = Vector3.ZERO
    pos.y = sin(time * BOB_FREQ) * BOB_AMP
    pos.x = cos(time * BOB_FREQ / 2) * BOB_AMP
    return pos
```
This is camera bob, not viewmodel bob, but it gives a useful baseline: 8 cm amplitude at walk speed is very strong for a camera and far too strong for a gun.

### Muzzle flash / reload
- Flash VFX is instantiated as a child of `muzzle_flash_position` at the moment of firing (`weapon.gd`).
- `reload_time: float = 1.5`, `cooldown: float = 1.0`, `mag_capacity: int = 30`, driven by `Timer` nodes (`CooldownTimer`, `ReloadTimer`).

**Takeaway for GRIT:** the marker-based aim pose is a clean authoring model, and the `SubViewport` is a ready-made way to give the viewmodel its own FOV and near plane. The weakness is that nothing verifies the marker actually puts the sights on the crosshair; GRIT needs a sight-point solve, not just an authored pose.

---

## 2. Xonotic (QuakeC)

- **Repo:** https://github.com/xonotic/xonotic-data.pk3dir (data/code mirror); project: https://gitlab.com/xonotic/xonotic
- **Engine:** DarkPlaces (QuakeC, CSQC)
- **License:** GPL-2.0-or-later (Xonotic code); media under mixed licenses
- **Relevant files:**
  - https://github.com/xonotic/xonotic-data.pk3dir/blob/master/qcsrc/client/view.qc
  - https://github.com/xonotic/xonotic-data.pk3dir/blob/master/xonotic-client.cfg

### Viewmodel anchoring
- `viewmodel_draw()` adds `cl_gunoffset` to the viewmodel origin and supports `cl_gunalign` ("1 = center, 3 = right, 4 = left", per `xonotic-client.cfg`).
- Weapon raise/lower is a quadratic pitch: `this.angles_x = (-90 * f * f);` where `f` is derived from the remaining weapon-switch time (`WS_RAISE`/`WS_DROP`/`WS_CLEAR` in `view.qc`). That is a 90° dip at the start of a switch, easing out.

### Sway (`followmodel`)
`calc_followmodel_ofs()` turns view velocity into a lagged offset with a low-pass/high-pass pair:
```c
frac = avg_factor(autocvar_cl_followmodel_velocity_lowpass);
lowpass3(vel, frac, vel_average, gunorg);
gunorg *= -autocvar_cl_followmodel_speed * 0.042;
frac = avg_factor(autocvar_cl_followmodel_highpass);
highpass3(gunorg, frac, gunorg_adjustment_highpass, gunorg);
frac = avg_factor(autocvar_cl_followmodel_lowpass);
lowpass3(gunorg, frac, gunorg_adjustment_lowpass, gunorg);
```
Defaults (`xonotic-client.cfg`): `cl_followmodel_speed 0.3`, `cl_followmodel_limit 135`, `cl_followmodel_velocity_lowpass 0.05`, `cl_followmodel_highpass 0.05`, `cl_followmodel_lowpass 0.03`.

### Look sway (`leanmodel`)
`leanmodel_ofs()` high-passes the view angles and maps them to gun angles with `cl_leanmodel_speed 0.3`, `cl_leanmodel_limit 30`, `cl_leanmodel_highpass1 0.2`, `cl_leanmodel_highpass 0.2`, `cl_leanmodel_lowpass 0.05`.

### Bob (`bobmodel_ofs`)
```c
float xyspeed = bound(0, vlen(vec2(view.velocity)), 400);
float bspeed = xyspeed * 0.01 * autocvar_cl_viewmodel_scale * bobmodel_scale;
float s = (time - time_ofs) * autocvar_cl_bobmodel_speed;
gunorg.y = bspeed * autocvar_cl_bobmodel_side * sin(s);
gunorg.z = bspeed * autocvar_cl_bobmodel_up * cos(s * 2);
```
Defaults: `cl_bobmodel_side 0.2`, `cl_bobmodel_speed 10`, `cl_bobmodel_up 0.1`. The vertical component runs at **twice** the horizontal frequency (`cos(s * 2)`), which is the classic figure-eight walk bob. Bob fades out in the air (`bobmodel_scale` decreases at 5/s) and in over 0.2 s after landing.

**Takeaway for GRIT:** the `sin(s)` / `cos(2s)` pair with speed-scaled amplitude is a compact, proven bob. The low-pass velocity sway is a good alternative to raw mouse-delta sway because it responds to movement, not just look.

---

## 3. AssaultCube (Cube engine)

- **Repo:** https://github.com/assaultcube/AC
- **Engine:** Cube
- **License:** GPL-2.0 for the game code; Cube engine portions zlib (see repository)
- **Relevant files:**
  - https://github.com/assaultcube/AC/blob/master/source/src/hudgun.h
  - https://github.com/assaultcube/AC/blob/master/source/src/weapon.cpp
  - https://github.com/assaultcube/AC/blob/master/source/src/weapon.h

### Viewmodel anchoring / FOV
`weapon::renderhudmodel()` renders the HUD gun with a **separate 40° FOV** and a 1.28 scale, independent of world FOV:
```cpp
rendermodel(path, wm.anim|ANIM_DYNALLOC|(righthanded==index ? ANIM_MIRROR : 0)|(emit ? ANIM_PARTICLE : 0),
            0, -1, wm.pos, 0, p->yaw+90, p->pitch+wm.k_rot, 40.0f, wm.basetime, NULL, NULL, 1.28f);
```
This is the low-tech version of a viewmodel pass: narrow FOV makes the gun look bigger without moving it into the world.

### Sway and kick (`weaponmove::calcmove`)
```cpp
float k = pow(0.7f, (lastmillis-lastsway)/10.0f);
swaydir.mul(k);
vec dv(p->vel);
dv.mul((1-k)/max(p->vel.magnitude(), p->maxspeed));
dv.x *= 1.5f; dv.y *= 1.5f; dv.z *= 0.4f;
swaydir.add(dv);
pos.add(swaydir);
```
Walk sway:
```cpp
float swayspeed = sinf((float)swaymillis/swayspeeddiv)/(swaymovediv/10.0f);
float swayupspeed = cosf((float)swaymillis/swayupspeeddiv)/(swayupmovediv/10.0f);
float plspeed = min(1.0f, sqrtf(p->vel.x*p->vel.x + p->vel.y*p->vel.y));
swayspeed *= plspeed/2;
swayupspeed *= plspeed/2;
...
pos.x -= aimdir.x*k_back+sway.x;
pos.y -= aimdir.y*k_back+sway.y;
pos.z -= aimdir.z*k_back+sway.z;
```
Defaults: `swayspeeddiv 105`, `swaymovediv 200`, `swayupspeeddiv 105`, `swayupmovediv 200`.
Kick (per shot):
```cpp
progress = max(0.0f, min(1.0f, timediff/(float)animtime));
kick = -sinf(pow((1.5f*progress)-1.5f,3));
if(p->crouching) kick *= 0.75f;
k_rot = p->weaponsel->info.mdl_kick_rot*kick;
k_back = p->weaponsel->info.mdl_kick_back*kick/10;
```
Reload/switch dip uses `k_rot = -90*sinf(progress*PI)`, i.e. a 90° rotation at mid-reload. That is dramatic by modern standards but shows the "dip out and back" curve.

### Shooting logic
- Assault rifle dynamic spread: `shots > 2 ? 55 : (info.spread + (shots > 0 ? (shots == 1 ? 5 : 15) : 0))` and `dynrecoil() = info.recoil + (rnd(8)*-0.01f)` (`weapon.cpp`).
- Headshot: only the sniper gets a zone multiplier: `case GUN_SNIPER: if(d==player1 && hitzone==2) { dam *= 3; gib = true; };`.
- Spread is distance-scaled in `attackphysics`: `float f = dist/1000; #define RNDD (rnd(spread)-spread/2)*f`.

**Takeaway for GRIT:** a fixed narrow viewmodel FOV (40°) plus a per-shot sinusoidal kick is simple and effective. The 90° reload dip is too much for a modern arms rig; use 10-20°.

---

## 4. ioquake3 / Quake III Arena (idTech 3)

- **Repo:** https://github.com/ioquake/ioq3
- **Engine:** idTech 3
- **License:** GPL-2.0
- **Relevant files:**
  - https://github.com/ioquake/ioq3/blob/main/code/cgame/cg_weapons.c
  - https://github.com/ioquake/ioq3/blob/main/code/cgame/cg_local.h

### Viewmodel anchoring
`CG_AddViewWeapon()` positions the hand/weapon relative to the view:
```c
// drop gun lower at higher fov
if ( cg_fov.integer > 90 ) {
    fovOffset = -0.2 * ( cg_fov.integer - 90 );
} else {
    fovOffset = 0;
}
...
VectorMA( hand.origin, cg_gun_x.value, cg.refdef.viewaxis[0], hand.origin );
VectorMA( hand.origin, cg_gun_y.value, cg.refdef.viewaxis[1], hand.origin );
VectorMA( hand.origin, (cg_gun_z.value+fovOffset), cg.refdef.viewaxis[2], hand.origin );
...
hand.renderfx = RF_DEPTHHACK | RF_FIRST_PERSON | RF_MINLIGHT;
```
`RF_DEPTHHACK` is the near-plane trick: the viewmodel is drawn with a compressed depth range so it never clips into walls. `fovOffset = -0.2 * (fov - 90)` pushes the gun away/down as world FOV widens, which keeps its screen size roughly constant.

### Bob, landing dip, idle drift (`CG_CalculateWeaponPosition`)
```c
if ( cg.bobcycle & 1 ) { scale = -cg.xyspeed; } else { scale = cg.xyspeed; }

// gun angles from bobbing
angles[ROLL]  += scale * cg.bobfracsin * 0.005;
angles[YAW]   += scale * cg.bobfracsin * 0.01;
angles[PITCH] += cg.xyspeed * cg.bobfracsin * 0.005;

// drop the weapon when landing
delta = cg.time - cg.landTime;
if ( delta < LAND_DEFLECT_TIME ) {
    origin[2] += cg.landChange*0.25 * delta / LAND_DEFLECT_TIME;
} else if ( delta < LAND_DEFLECT_TIME + LAND_RETURN_TIME ) {
    origin[2] += cg.landChange*0.25 *
        (LAND_DEFLECT_TIME + LAND_RETURN_TIME - delta) / LAND_RETURN_TIME;
}

// idle drift
scale = cg.xyspeed + 40;
fracsin = sin( cg.time * 0.001 );
angles[ROLL]  += scale * fracsin * 0.01;
angles[YAW]   += scale * fracsin * 0.01;
angles[PITCH] += scale * fracsin * 0.01;
```
Note the alternating sign on odd bob cycles, and that the landing dip is a triangular (not spring) curve over `LAND_DEFLECT_TIME + LAND_RETURN_TIME`.

### Muzzle flash
`#define MUZZLE_FLASH_TIME 20` in `cg_local.h`; the flash is drawn only while `cg.time - cent->muzzleFlashTime <= MUZZLE_FLASH_TIME` (`cg_weapons.c`). That is **20 ms**, roughly one frame at 50 Hz.

**Takeaway for GRIT:** `RF_DEPTHHACK` has a direct three.js analogue (render the viewmodel in a second pass after `clearDepth`), and 20 ms is a good default flash lifetime.

---

## 5. Warfork (Qfusion)

- **Repo:** https://github.com/TeamForbiddenLLC/warfork-qfusion
- **Engine:** Qfusion (idTech 2/3 derivative)
- **License:** GPL-2.0
- **Relevant file:** https://github.com/TeamForbiddenLLC/warfork-qfusion/blob/master/source/cgame/cg_vweap.cpp

### Viewmodel anchoring
```c
gunOffset[FORWARD] = cg_gunz->value + weaponInfo->handpositionOrigin[FORWARD];
gunOffset[RIGHT]   = cg_gunx->value + weaponInfo->handpositionOrigin[RIGHT];
gunOffset[UP]      = cg_guny->value + weaponInfo->handpositionOrigin[UP];

// scale forward gun offset depending on fov and aspect ratio
gunOffset[FORWARD] = gunOffset[FORWARD] * cgs.vidWidth / ( cgs.vidHeight * cg.view.fracDistFOV ) ;
```
Per-weapon `handpositionOrigin`/`handpositionAngles` come from the weapon config, so the pose is data, not code.

### Separate gun FOV
```c
if( cg_gun_fov->integer && !cg.predictedPlayerState.pmove.stats[PM_STAT_ZOOMTIME] )
{
    float gun_fov_x = bound( 20, cg_gun_fov->value, 160 );
    float gun_fov_y = CalcFov( gun_fov_x, cg.view.refdef.width, cg.view.refdef.height );
    AdjustFov( &gun_fov_x, &gun_fov_y, cgs.vidWidth, cgs.vidHeight, false );
    fracWeapFOV = tan( gun_fov_x * ( M_PI/180 ) * 0.5f ) / cg.view.fracDistFOV;
    VectorScale( &viewweapon->ent.axis[AXIS_FORWARD], fracWeapFOV, &viewweapon->ent.axis[AXIS_FORWARD] );
}
```
This is the **same-camera** way to get viewmodel FOV: scale the gun along the view forward axis by `tan(gunFov/2) / tan(worldFov/2)`. No second render pass required. It also disables the effect while zoomed.

### Bob
`CG_ViewWeapon_AddAngleEffects()` (same file):
```c
if( cg.bobCycle & 1 ) {
    angles[ROLL] -= cg.xyspeed * cg.bobFracSin * 0.012;
    angles[YAW]  -= cg.xyspeed * cg.bobFracSin * 0.006;
}
```
The even cycle presumably adds the same magnitudes.

**Takeaway for GRIT:** the forward-axis FOV scale is the cheapest way to get a viewmodel FOV in the existing single-camera three.js render, and it is mathematically exact (see synthesis).

---

## 6. GZDoom (Doom / idTech 1 lineage)

- **Repo:** https://github.com/ZDoom/gzdoom
- **Engine:** GZDoom (Doom-derived)
- **License:** GPL-3.0
- **Relevant files:**
  - https://github.com/ZDoom/gzdoom/blob/master/src/playsim/p_pspr.cpp
  - https://github.com/ZDoom/gzdoom/blob/master/wadsrc/static/zscript/actors/player/player.zs
  - https://github.com/ZDoom/gzdoom/blob/master/wadsrc/static/actors/shared/inventory.txt

### Bob (`PlayerPawn.BobWeapon`)
`P_BobWeapon()` in `p_pspr.cpp` is a virtual dispatch to ZScript; the actual curve is in `player.zs`:
```c
double angle = (BobSpeed * player.GetWBobSpeed() * 35 / TICRATE * (player.BobTimer - 1 + i)) * (360. / 8192.);
...
double bobx = (bobVal * BobIntensity * Rangex * ViewBob);
double boby = (bobVal * BobIntensity * Rangey * ViewBob);
switch (bobstyle)
{
case Bob_Normal:
    r.X = bobx * cos(angle);
    r.Y = boby * abs(sin(angle));
    break;
case Bob_Inverse:
    r.X = bobx*cos(angle);
    r.Y = boby * (1. - abs(sin(angle)));
    break;
...
}
return p1 * (1. - ticfrac) + p2 * ticfrac;
```
Default weapon properties (`inventory.txt`): `Weapon.BobSpeed 1.0`, `Weapon.BobRangeX 1.0`, `Weapon.BobRangeY 1.0`. The bob is interpolated between tics using `ticfrac`, which is important: at 60+ fps the weapon must not step at the 35 Hz tic rate.

**Takeaway for GRIT:** interpolating the bob between simulation steps is worth copying if GRIT ever runs weapon logic at a fixed tick separate from render.

---

## 7. Sauerbraten (Cube 2)

- **Repo:** https://github.com/embeddedc/sauerbraten
- **Engine:** Cube 2
- **License:** zlib (source), per repository README
- **Relevant file:** https://github.com/embeddedc/sauerbraten/blob/master/src/fpsgame/render.cpp

### Sway
```c
FVAR(swaystep, 1, 35.0f, 100);
FVAR(swayside, 0, 0.04f, 1);
FVAR(swayup, -1, 0.05f, 1);

swayspeed = min(sqrtf(d->vel.x*d->vel.x + d->vel.y*d->vel.y), d->maxspeed);
swaydist += swayspeed*curtime/1000.0f;
swaydist = fmod(swaydist, 2*swaystep);
...
float steps = swaydist/swaystep*M_PI;
sway.mul(swayside*cosf(steps));
sway.z = swayup*(fabs(sinf(steps)) - 1);
sway.add(swaydir).add(d->o);
```
So horizontal sway is `0.04 * cos(π·distance/35)` and vertical is `0.05 * (|sin(...)| - 1)` (always downward). The phase is driven by **distance travelled**, not time, so it syncs with footsteps.

### Viewmodel placement / animation
`hudgunorigin()` offsets the muzzle origin by `-camup*1.0 + camright*0.8` when the HUD gun is drawn. `drawhudgun()` plays the shoot animation at `rtime/17.0` speed for the weapon's attack delay, otherwise idle loop.

**Takeaway for GRIT:** distance-driven sway phase is the right model for a survival FPS with variable speed (walk/sprint/crouch); it automatically matches footstep cadence.

---

## 8. dhewm3 (Doom 3, idTech 4)

- **Repo:** https://github.com/dhewm/dhewm3
- **Engine:** idTech 4
- **License:** GPL-3.0
- **Relevant file:** https://github.com/dhewm/dhewm3/blob/master/neo/game/Weapon.cpp

### Muzzle flash
- `flashTime = SEC2MS( weaponDef->dict.GetFloat( "flashTime", "0.25" ) );` (default **250 ms**, unlike Quake 3's 20 ms sprite).
- Flash position comes from an explicit `flash` joint: `flashJointView = animator.GetJointHandle( "flash" );`, then `GetGlobalJointTransform( true, flashJointView, muzzleFlash.origin, muzzleFlash.axis )` in `UpdateFlashPosition()`. The code also backs the flash out of walls by tracing from `origin - viewAxis*16` to `origin + viewAxis*8`.
- The flash light is a real render light (`gameRenderWorld->AddLightDef(&muzzleFlash)`), freed when `muzzleFlashEnd` passes.

### Muzzle kick
```c
muzzle_kick_time   = SEC2MS( weaponDef->dict.GetFloat( "muzzle_kick_time" ) );
muzzle_kick_maxtime= SEC2MS( weaponDef->dict.GetFloat( "muzzle_kick_maxtime" ) );
muzzle_kick_angles = weaponDef->dict.GetAngles( "muzzle_kick_angles" );
muzzle_kick_offset = weaponDef->dict.GetVector( "muzzle_kick_offset" );
...
amount = ( float )time / ( float )muzzle_kick_maxtime;
ang    = muzzle_kick_angles * amount;
offset = muzzle_kick_offset * amount;
origin = origin - axis * offset;
axis   = ang.ToMat3() * axis;
```
The kick is a **linear ramp** over `muzzle_kick_maxtime`, applied to the gun's origin/axis, with all values authored per weapon in the entity def.

**Takeaway for GRIT:** separate the flash **sprite** lifetime (short, ~30-50 ms) from the flash **light** lifetime (~250 ms), and back the flash out of nearby geometry with a short raycast.

---

## 9. three.js official FPS example

- **Repo:** https://github.com/mrdoob/three.js
- **Engine:** three.js
- **License:** MIT
- **Relevant file:** https://github.com/mrdoob/three.js/blob/dev/examples/games_fps.html

The official example is a movement/collision demo, not a weapon demo:
```js
const camera = new THREE.PerspectiveCamera( 70, window.innerWidth / window.innerHeight, 0.1, 1000 );
camera.rotation.order = 'YXZ';
...
camera.rotation.y -= event.movementX / 500;
camera.rotation.x -= event.movementY / 500;
```
There is **no viewmodel, no ADS, no recoil** in the official example. It establishes the baseline conventions GRIT already follows: `YXZ` Euler order, pointer-lock mouse look, 70° FOV, 0.1 near plane. Everything viewmodel-related has to come from elsewhere.

---

## 10. ASHFALL (three.js)

- **Repo:** https://github.com/acherm/ashfall
- **Engine:** three.js r185, procedural assets
- **License:** not stated in the repository metadata retrieved; verify before copying code
- **Relevant file:** https://github.com/acherm/ashfall/blob/main/src/weapons/weapon.js

### Viewmodel anchoring (the important idea)
```js
const HIP_POS = new THREE.Vector3(0.16, -0.14, -0.34);
const HIP_ROT = { x: -0.015, y: 0.085, z: -0.05 };
// Every optic sits on the rifle-local axis (0, SIGHT_Y, z). With uniform
// SCALE the scaled offset is SIGHT_Y*SCALE = 0.0525, so an ADS position of
// (0, ADS_Y, z) puts the sight exactly on the camera -Z axis => exact screen
// center at full ADS for every weapon type (only the z distance varies).
const ADS_Y = -SIGHT_Y * SCALE;
const SPRINT_POS = new THREE.Vector3(-0.055, -0.028, 0.045);
const SPRINT_ROT = { x: 0.38, y: 0.42, z: 0.28 };
```
This is the cleanest statement of the correct ADS rule: **put the optic/sight axis on the camera -Z axis**, and derive the ADS offset from the sight height rather than hand-tuning the gun position. The sight axis is shared by rifle optics and pistol iron sights (`const SY = SIGHT_Y; // 0.0656 — sight axis, shared with rifle`).

### Per-weapon numbers (MK4 carbine)
```js
auto: true, rpm: 720, dmg: 26,
spreadHip: 1.4, spreadAds: 0.12,
bloomAdd: 0.35, bloomMax: 1.6, bloomDecay: 4.5,
magSize: 30, reserveStart: 150, reloadTime: 2.1,
adsSpeed: 14, adsZ: -0.22,
kickPitch: 0.0072, kickPitchRand: 0.0026, kickYawRand: 0.0056,
vmKick: 1.0, vmKickMaxZ: 0.055, vmKickMaxP: 0.09,
```
Note the separation of `kickPitch` (camera) from `vmKick` (viewmodel), and the bloom model: add 0.35° per shot, cap 1.6°, decay 4.5°/s.

**Takeaway for GRIT:** adopt `ADS_Y = -sightHeight * scale` (or the full 3D version) as the ADS rule. It is exactly the fix for GRIT's muzzle-pinning bug.

---

## 11. call-of-duty-opus5 / "Operation Blackout" (three.js)

- **Repo:** https://github.com/erekjiang/call-of-duty-opus5
- **Engine:** three.js
- **License:** no license file detected in the repository metadata retrieved; reference only
- **Relevant files:**
  - https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/ViewModel.js
  - https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/render/passes/ViewModelPass.js
  - https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js

This is the most directly applicable three.js reference for GRIT: a real viewmodel rig with hip/ADS/sprint poses, spring sway, stride-locked bob, a recoil pattern, and a separate viewmodel render pass.

### Viewmodel pass / FOV
`ViewModelPass.js` renders the weapon into its own `RGBA16F + depth` target and composites it with premultiplied alpha:
- The weapon "still cannot be occluded by world geometry (its own depth buffer)", is not smeared by camera motion blur, and shares the world's exposure.
- Camera near plane in the pass is `0.01` (`cameraNear: { value: 0.01 }`), versus a typical world near plane of 0.1.
- `ViewModel.js` keeps the weapon in its own `THREE.Scene`, positioned in **view space** ("the camera sits at the origin looking down -Z").
- Weapon FOV is explicit: base viewmodel FOV 50, `adsVmFov: 44` for the AR, 45 for the SMG, 31 for the sniper (`WeaponDefs.js`). World FOV at ADS is 55 / 62 / 19 respectively.

### Hip / sprint poses (`WeaponDefs.js`, AR)
```js
hip:    { x: 0.118, y: -0.098, z: -0.415, rx: -0.062, ry: 0.056, rz: 0.052 },
sprint: { x: 0.126, y: -0.166, z: -0.352, rx: -0.320, ry: -0.430, rz: 0.560 },
```
ADS: `adsTime: 0.19`, `adsSightZ: -0.168` ("eye relief: how far in front of the eye the sight sits"), `adsSensitivity: 0.62`.

### Sway springs
```js
const g = 1 - 0.80 * this.adsBlend;       // ADS clamps sway hard
this.swayYaw.x   += -dYaw * 0.62 * g;
this.swayPitch.x +=  dPitch * 0.52 * g;
this.swayX.x     += -dYaw * 0.035 * g;
this.swayY.x     +=  dPitch * 0.030 * g;
const lim = 0.34;
...
const w = 13 + 9 * this.adsBlend;         // spring frequency rad/s
const z = 0.74 + 0.14 * this.adsBlend;    // damping ratio
```
The comment explains why a spring rather than a lerp: "Under a sustained turn it reaches a steady offset proportional to angular velocity ... and when the turn stops it overshoots slightly on the way home. That overshoot is the whole effect."

### Bob
```js
const walk = 4.4;
this.bobPhase += ((speed * dt) / 2.9) * Math.PI * 2;   // stride length 2.9 m
const moving = grounded && speed > 0.4;
this.moveWeight = expApproach(this.moveWeight, moving ? clamp(speed / walk, 0, 1.45) : 0, 0.11, dt);
this.breath = expApproach(this.breath, moving || !grounded ? 0 : 1, 0.5, dt);
```
Bob is phase-locked to the player's stride (`player._bobPhase`) so it matches footstep audio.

### Recoil pattern (`WeaponDefs.js`)
```js
recoilFreq: 27, recoilDamp: 0.62,
pattern: { rampShots: 3.2, vMin: 0.45, vMax: 1.0, drift: 0.17, driftShots: 7, jitter: 0.09 },
kickPitch: 0.72, kickYaw: 0.34,          // degrees of view kick per unit of pattern
```
SMG: `rampShots 2.4, vMin 0.38, vMax 0.86, drift 0.24, jitter 0.14`, `recoilFreq 31, recoilDamp 0.58`. Sniper: `rampShots 1.0, vMin 1.0, vMax 1.0, drift 0.05, jitter 0.10`, `kickPitch 2.60`.

### Spread / damage / reload
```js
spreadMax: 3.40, spreadRecover: 3.4,   // degrees, degrees per second
spreadADS: 0.06,
damage: 34, headMultiplier: 1.5,
reloadTactical: 2.10, reloadEmpty: 2.62,
```
SMG: `headMultiplier 1.4`, `limbMultiplier 0.90`, `reloadTactical 1.92`, `reloadEmpty 2.44`. Sniper: `headMultiplier 2.0`, `limbMultiplier 0.80`, `reloadTactical 3.05`. The AR damage comment says "5.56 out of a carbine: strong to 30 m, meaningfully weaker past 65 m."

**Takeaway for GRIT:** this is the reference architecture to copy at a smaller scale: view-space rig, separate pass with near 0.01, spring sway with ADS stiffening, stride-locked bob, recoil pattern separate from viewmodel kick, tactical/empty reload split.

---

## 12. VoidStrike (three.js)

- **Repo:** https://github.com/rizdigico/VoidStrike-FPS
- **Engine:** three.js r128
- **License:** no license file detected in the repository metadata retrieved
- **Relevant file:** https://github.com/rizdigico/VoidStrike-FPS/blob/master/js/viewmodel.js

```js
const flashGeo = new THREE.SphereGeometry(0.06, 4, 4);
const flashMat = new THREE.MeshBasicMaterial({ color: 0xccffff });
const muzzleFlash = new THREE.Mesh(flashGeo, flashMat);
muzzleFlash.visible = false;
camera.add(muzzleFlash);
muzzleFlash.position.set(0.25, -0.2, -0.95);
```
A camera-space muzzle flash attached directly to the camera, not to a muzzle bone. It is simple but wrong for moving guns: the flash will not follow the barrel during sway/recoil.

**Takeaway for GRIT:** attach the flash to the muzzle bone/empty, never to the camera, or it will detach visually during sway and reload.

---

## 13. Unity FPSController (Jonathon-A)

- **Repo:** https://github.com/Jonathon-A/FPSController
- **Engine:** Unity
- **License:** no license file detected in the repository metadata retrieved
- **Relevant files:**
  - https://github.com/Jonathon-A/FPSController/blob/main/FPSController/Assets/Scripts/WeaponSway.cs
  - https://github.com/Jonathon-A/FPSController/blob/main/FPSController/Assets/Scripts/WeaponRecoil.cs
  - https://github.com/Jonathon-A/FPSController/blob/main/FPSController/Assets/Scripts/WeaponAim.cs

### Sway
```csharp
InputX = -Input.GetAxis("Mouse X");
InputY = -Input.GetAxis("Mouse Y");
float MovementX = Mathf.Clamp(InputX * HipAmount, -HipMaxAmount, HipMaxAmount);
...
transform.localPosition = Vector3.Lerp(transform.localPosition, InitialPosition + FinalPosition, Time.deltaTime * HipSmoothAmount);
Quaternion FinalRotation = Quaternion.Euler(new Vector3(-TiltY, HipTiltY ? TiltX : 0, TiltX));
transform.localRotation = Quaternion.Slerp(transform.localRotation, InitialRotation * FinalRotation, Time.deltaTime * HipSmoothTiltAmount);
```
Separate hip and aim parameter sets (`AimAmount`, `AimMaxAmount`, `AimSmoothAmount`, etc.).

### Recoil
```csharp
FireRate = 60f / FireRateRPM;
CameraScript.AddRotation(new Vector2(-Random.Range(MinRecoilX, MaxRecoilX), Random.Range(MinRecoilY, MaxRecoilY)));
transform.localPosition = Vector3.Lerp(transform.localPosition, InitialPosition + new Vector3(0,0, -RecoilAmount), Time.deltaTime * RecoilSmoothAmount);
MuzzleFlash.Play();
...
transform.localPosition = Vector3.Lerp(transform.localPosition, InitialPosition, Time.deltaTime * ReturnSmoothAmount);
```
Camera recoil and viewmodel recoil are applied together but to different targets.

### Aim
```csharp
transform.localPosition = Vector3.Lerp(transform.localPosition, AimPosition, Time.deltaTime * AimTime);
```
Plus a "stow" behaviour that yaws the gun away when a wall is closer than `StowDistance`:
```csharp
transform.localRotation = Quaternion.Euler(0, (StowDistance - hit.distance) * -90 / StowDistance, 0);
```

**Takeaway for GRIT:** the wall-stow idea is worth copying for a survival FPS with tight interiors; it prevents the gun from poking through walls without a full IK solve.

---

## 14. Unreal Lyra (source not publicly accessible)

- **Project:** https://dev.epicgames.com/documentation/en-us/unreal-engine/lyra-sample-game-in-unreal-engine
- **Engine:** Unreal Engine 5
- **License:** Epic Games EULA; source requires an Epic account linked to GitHub
- **Source access:** the Lyra repository on GitHub is private to Epic-account holders, so no source could be fetched for this report. The weapon module layout is documented as `Source/LyraGame/Weapons/` (`LyraWeaponInstance`, `LyraRangedWeaponInstance`, `LyraGameplayAbility_RangedWeapon`, etc.) in a community analysis: https://jishuzhan.net/article/2083839465436364801

Community documentation of the first-person/ADS approach:
- First-person camera is a `LyraCameraMode` subclass returning the head socket (`GetMesh()->GetSocketLocation("head")`): https://forums.unrealengine.com/t/how-to-make-lyra-starter-game-first-person/526210
- ADS is a second camera mode with a smaller FOV, driven by the `GA_ADS` ability: same thread.
- For a true viewmodel FOV, the camera view is adjusted in `ULyraCameraComponent::GetCameraView`:
  ```cpp
  DesiredView.FirstPersonFOV = 30.f;
  DesiredView.bUseFirstPersonParameters = true;
  ```
  https://forums.unrealengine.com/t/5-5-first-person-rendering-fov-with-cameramanager-lyra-or-gasp/2224698

**Takeaway for GRIT:** even Unreal's flagship sample treats viewmodel FOV as a separate first-person parameter rather than the world FOV. That reinforces the two-FOV design.

---

## Coverage notes

The following targets were attempted but not usable, and are recorded here rather than guessed at:

- **Unity FPS Sample** (`https://github.com/UnityTechnologies/FPS_Sample`): returns HTTP 404 at research time; the repository appears to have been removed. The Unity FPSController above is the substitute.
- **Red Eclipse** (`https://github.com/redeclipse/base`): the repository tree returned no matching `weapon.cpp`/`hudgun` paths in the filtered search; not covered.
- **Warsow** (`https://github.com/Warsow/Warsow`): repository info returned 404; Warfork (a Qfusion fork) was used instead.
- **OpenArena / Urban Terror / other ioquake3-based games:** these share the ioquake3 cgame, so the `cg_weapons.c` findings apply.
- **Xonotic** is mirrored on GitHub but developed on GitLab; the `view.qc` source was fetched from the GitHub mirror.

---

# Synthesis: recommended values and formulas for GRIT

The recommendations below assume GRIT's conventions: right-handed camera space, `+x` right, `+y` up, `-z` forward, arms root at the camera origin, gun parented into the `handR` bone.

## S1. Coordinate convention and rig hierarchy

Use one explicit convention everywhere and document it in `Character.ts`:

- **Camera/view space:** `+x` right, `+y` up, `-z` forward.
- **Gun local space:** origin at the grip, barrel along `-z`, `+y` up through the sights.
- **Arms root:** at the camera origin. Hip/ADS poses are applied to the arms root; the gun is a child of `handR` with a fixed local transform.

This matches the Godot template's structure (arms root carries the pose, gun parented to `handR`) and the view-space rig in `call-of-duty-opus5` ("the camera sits at the origin looking down -Z", https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/ViewModel.js).

**Hip pose recommendation** (camera space, metres/radians), derived from the AR poses in opus5 and ASHFALL:

| Parameter | GRIT current | Recommended hip | Source |
|---|---|---|---|
| position | `(0.15, -0.10, -0.25)` | `(0.12, -0.10, -0.40)` | opus5 AR `hip {x:0.118,y:-0.098,z:-0.415}`; ASHFALL `(0.16,-0.14,-0.34)` |
| pitch | ≈ -0.087 (from quat) | `-0.06` | opus5 `rx:-0.062` |
| yaw | ≈ -0.087 | `+0.056` | opus5 `ry:0.056` |
| roll | ≈ 0 | `+0.052` | opus5 `rz:0.052` |

GRIT's current hip quaternion is about 7° of pitch and yaw; opus5 uses about 3.5° pitch, 3.2° yaw, 3° roll. The current pose is plausible but more extreme than the reference. Pull the gun back to `z ≈ -0.40` so the muzzle is not so close to the near plane.

**Sprint pose** (blend in with `tau 0.13 s`, out `tau 0.10 s`, from opus5 `_updateBlends`):
```
position (0.126, -0.166, -0.352)
rotation (-0.320, -0.430, 0.560)
```
Add `+5°` world FOV and `~2°` camera roll while sprinting.

## S2. ADS: align the sight line, not the muzzle

This is the main fix. GRIT currently pins `MUZZLE_LOCAL` to the crosshair. A muzzle is below the sight line by the sight height (typically 2.5-4 cm on a rifle), so the sights end up above the crosshair. ASHFALL states the correct rule directly: every optic sits on `(0, SIGHT_Y, z)`, and `ADS_Y = -SIGHT_Y * SCALE` puts the sight on the camera `-Z` axis (https://github.com/acherm/ashfall/blob/main/src/weapons/weapon.js).

### Data to add per weapon
```ts
interface SightSpec {
  /** Sight/optic centre in gun-local (unscaled) space. */
  sightLocal: [number, number, number];
  /** Direction the sight looks, gun-local. Iron sights/red dot: (0,0,-1). */
  sightForward: [number, number, number];
  /** Sight up vector, gun-local. */
  sightUp: [number, number, number];
  /** Eye relief: distance from the camera to the sight plane, metres. */
  eyeRelief: number;
  /** Viewmodel FOV at full ADS for this weapon. */
  adsFov: number;
}
```
Examples: `eyeRelief` 0.15-0.25 for a rifle red dot; opus5 uses `adsSightZ: -0.168` for the AR and `-0.090` for the sniper (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js). `adsFov`: 44-45 for rifle/SMG, 31 for a scoped sniper; world FOV 55-62 (same file).

### Runtime solve
For a full ADS, the desired gun world transform is:

```
R_des = R_cam * R_align
P_des = P_cam + R_cam * (0, 0, -eyeRelief) - R_des * sightLocal
```

where `R_align` is the fixed rotation that maps the gun's sight frame (`sightForward`, `sightUp`) onto the camera frame (`-z`, `+y`). Then, because the gun is a child of `handR`:

```
handDesired = P_des, R_des * inverse(gunLocal)
armsRootDelta = handDesired * inverse(handCurrent)
```

In practice, do the inverse once per weapon in a calibration step and store `adsPos`/`adsQuat` per weapon (exactly what the Godot template does with `FocusedAimPosition` markers, https://github.com/bukkbeek/GodotFPS-Template/blob/main/common/weapon/weapon.gd). The important part is that the calibration target is the **sight**, not the muzzle.

A simpler 2D version is enough for iron sights: at full ADS, the gun's sight point should project to screen centre. Given the gun's ADS pose, compute the sight point in camera space and shift the arms root by `(-sight.x, -sight.y, 0)` (ASHFALL's `ADS_Y` logic). But the full 3D solve also fixes the sight **direction**, which matters for tall sights and scopes.

### ADS blend
- Use `smootherstep(t)` rather than a linear lerp; opus5 notes "the ADS transition is very visible, so it wants this" (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/ViewModel.js).
- AR `adsTime 0.19 s`, SMG `0.145 s`, sniper `0.40 s` (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js). Godot uses `0.2 s` with cubic ease (https://github.com/bukkbeek/GodotFPS-Template/blob/main/common/weapon/weapon.gd).
- GRIT currently uses `ads += (target - ads) * min(1, dt*14)`; that is an exponential with time constant ~71 ms, which reaches 95% in ~0.21 s. That is fine, but a timed smootherstep is easier to reason about per weapon.
- Scale mouse sensitivity while ADS: `0.62` AR, `0.70` SMG, `0.36` sniper (opus5).

## S3. Viewmodel FOV, near plane, and render order

Three viable options, in order of quality for GRIT:

1. **Separate viewmodel scene + camera + render pass** (best). Use `near = 0.01`, FOV 50 base / 44 ADS. Render the world, then `renderer.clearDepth()`, then render the viewmodel scene. This is what opus5 does with its own `RGBA16F + depth` target (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/render/passes/ViewModelPass.js) and what Godot does with a `SubViewport` (https://github.com/bukkbeek/GodotFPS-Template/blob/main/common/utils/weapon_sub_viewport.gd).
2. **Same camera, forward-axis scale** (cheap, exact). Scale the gun along the view forward axis by `tan(gunFov/2) / tan(worldFov/2)`; Warfork does exactly this (`fracWeapFOV = tan(gun_fov_x * M_PI/180 * 0.5f) / cg.view.fracDistFOV`, https://github.com/TeamForbiddenLLC/warfork-qfusion/blob/master/source/cgame/cg_vweap.cpp). No second pass, but the gun can still clip into walls.
3. **Fixed narrow-FOV overlay** (simplest). AssaultCube renders the HUD gun at 40° regardless of world FOV (https://github.com/assaultcube/AC/blob/master/source/src/weapon.cpp).

Also copy ioquake3's FOV compensation: when world FOV exceeds 90°, push the gun down by `-0.2 * (fov - 90)` (https://github.com/ioquake/ioq3/blob/main/code/cgame/cg_weapons.c), so a wide FOV does not make the gun huge.

For near-plane clipping, `RF_DEPTHHACK` (ioquake3) is the conceptual model: the viewmodel depth is compressed so it always draws in front of the world. In three.js, `clearDepth()` between passes is the direct equivalent.

## S4. Sway: spring-damped look lag

Use a semi-implicit spring per axis, not a lerp. Recommended constants (from opus5 `_updateSprings` and `_trackLook`, https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/ViewModel.js):

```
w = 13 + 9 * ads          // natural frequency, rad/s
z = 0.74 + 0.14 * ads     // damping ratio
```

Per frame, with look deltas `dYaw`, `dPitch` (radians):

```
g = 1 - 0.80 * ads
swayYaw   += -dYaw   * 0.62  * g
swayPitch +=  dPitch * 0.52  * g
swayX     += -dYaw   * 0.035 * g
swayY     +=  dPitch * 0.030 * g
clamp sway offsets to ±0.34
```

Then integrate each spring toward zero with `w`, `z` and a fixed sub-step (e.g. 1/240 s) for stability. Add the resulting angles to the gun rotation (`rz += swayYaw * 0.30`) and positions to the gun position.

For movement-driven sway, Xonotic's low-pass/high-pass velocity filter is a good alternative (`cl_followmodel_speed 0.3`, `highpass 0.05`, `lowpass 0.03`, https://github.com/xonotic/xonotic-data.pk3dir/blob/master/qcsrc/client/view.qc). AssaultCube's `pow(0.7, dt_ms/10)` decay is a cheap approximation (https://github.com/assaultcube/AC/blob/master/source/src/hudgun.h).

## S5. Bob: stride-locked figure-eight

Use distance-driven phase so the bob matches footsteps:

```
stride = 2.9            // metres per full cycle (opus5)
phase += (speed * dt / stride) * 2 * PI
weight = expApproach(weight, clamp(speed / 4.4, 0, 1.45), 0.11, dt)
```

Apply (viewmodel-local, metres/radians):

```
x = 0.012 * weight * sin(phase)
y = 0.008 * weight * cos(2 * phase)      // vertical at twice the frequency
rx = 0.004 * weight * cos(2 * phase)
rz = 0.010 * weight * sin(phase)
```

Scale the whole bob by `(1 - 0.8 * ads)` so ADS is nearly still. This is a blend of Xonotic's `sin(s)`/`cos(2s)` (https://github.com/xonotic/xonotic-data.pk3dir/blob/master/qcsrc/client/view.qc), GZDoom's `cos`/`abs(sin)` interpolation (https://github.com/ZDoom/gzdoom/blob/master/wadsrc/static/zscript/actors/player/player.zs), and opus5's stride phase (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/ViewModel.js).

For **camera** bob (separate from the gun), keep it much smaller than Godot's 0.08 m: 0.01-0.02 m vertical at walk, with the same phase. Godot's `BOB_AMP = 0.08` is a strong camera shake, not a weapon bob (https://github.com/bukkbeek/GodotFPS-Template/blob/main/player/player.gd).

Idle breathing: `breath = expApproach(breath, stationary ? 1 : 0, 0.5, dt)` (opus5), amplitude ~0.002 m and ~0.2° at 0.25 Hz.

## S6. Landing dip and jump

On landing, feed a downward impulse into a soft spring rather than a triangular curve:

```
joltVelocity -= clamp(fallSpeed * 0.02, 0, 0.12)   // metres
spring: w = 18, z = 0.80
```

ioquake3's triangular dip uses `landChange * 0.25` over `LAND_DEFLECT_TIME + LAND_RETURN_TIME` (https://github.com/ioquake/ioq3/blob/main/code/cgame/cg_weapons.c); a spring gives a more natural overshoot. Xonotic's `cl_bobfall 0.05`, `cl_bobfallcycle 3`, `cl_bobfallminspeed 200` are the equivalent tunables (https://github.com/xonotic/xonotic-data.pk3dir/blob/master/xonotic-client.cfg).

## S7. Recoil: separate aim punch from viewmodel kick

GRIT currently has one `recoil` scalar driving both camera and viewmodel with `recoil *= exp(-6.5 * dt)` (`Weapon.ts`). Split it:

**A. Camera (aim punch)** — affects where bullets go:
```
per shot: pitchKick = -kickPitch * pattern[shotIndex]
          yawKick   = random(-kickYaw, +kickYaw)
recovery: spring back at 8-12 deg/s after a 0.10-0.15 s delay
```
Per-weapon `kickPitch`/`kickYaw` (degrees per pattern unit, opus5): AR `0.72/0.34`, SMG `0.46/0.32`, sniper `2.60/0.42` (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js).

**B. Viewmodel kick** — cosmetic only:
```
per shot: z += 0.012, pitch += 0.02 rad  (AR; scale by vmKick)
spring: w = 27, z = 0.62                 (AR; SMG 31/0.58, sniper 17/0.72)
```

**C. Pattern design.** Use a ramp-then-plateau vertical curve with alternating horizontal drift:
```
v(i) = vMin + (vMax - vMin) * (1 - exp(-i / rampShots))
yaw(i) = drift * sin(i / driftShots * PI) + jitter * random()
```
AR: `rampShots 3.2, vMin 0.45, vMax 1.0, drift 0.17, driftShots 7, jitter 0.09`. SMG: `2.4, 0.38, 0.86, 0.24, 6, 0.14`. Sniper: `1.0, 1.0, 1.0, 0.05, 2, 0.10` (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js). Reset the pattern index after ~0.25 s without firing.

This separation matters: the camera punch is gameplay (it moves the crosshair), while the viewmodel kick is presentation (it must not move the crosshair).

## S8. Muzzle flash timing

Recommended timeline, on the exact shot frame **before** applying recoil:

| Element | Lifetime | Notes |
|---|---|---|
| Flash sprite/mesh | 30-40 ms (2 frames at 60 fps) | ioquake3 uses 20 ms (`MUZZLE_FLASH_TIME`, https://github.com/ioquake/ioq3/blob/main/code/cgame/cg_local.h) |
| Point light | 50-80 ms with decay | dhewm3 defaults to 250 ms for the light (`flashTime`, https://github.com/dhewm/dhewm3/blob/master/neo/game/Weapon.cpp) |
| Smoke | 0.2-0.4 s | separate particle |

Implementation:
- Attach the flash to the **muzzle bone/empty**, not the camera (VoidStrike's camera-attached flash at `(0.25,-0.2,-0.95)` is a cautionary example, https://github.com/rizdigico/VoidStrike-FPS/blob/master/js/viewmodel.js).
- Use 2-3 flash meshes with random roll and scale 0.8-1.2, additive blending, `depthWrite: false`.
- Spawn before recoil so the flash and kick read as one event.
- Back the flash out of walls with a short raycast, as dhewm3 does (`origin - viewAxis*16` to `origin + viewAxis*8`).

## S9. Reload synchronization

Make the **gameplay timer authoritative** and drive the animation from its normalized progress, never the reverse.

```
reloadDuration = empty ? reloadEmpty : reloadTactical
progress = 1 - reloadT / reloadDuration
animation.time = progress * clip.duration
```

- Ammo transfer event at `progress 0.65-0.8` (mag inserted), not at the start or end.
- Tactical vs empty: empty adds a bolt/charging-handle stage. Reference values: AR `2.10 / 2.62 s`, SMG `1.92 / 2.44 s`, sniper `3.05 s` (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js). GRIT's default is `1.5 s` (`Weapon.ts`).
- Viewmodel dip: use a smooth `-sin(progress * PI)` curve, but 10-20° rather than AssaultCube's `-90°` (https://github.com/assaultcube/AC/blob/master/source/src/hudgun.h).
- Cancel ADS during reload; if the mag is empty, keep the bolt/slide back pose until the reload completes.
- Do not allow firing during the reload, but allow reload cancel (sprint) only if the ammo transfer has not happened.

## S10. Spread bloom, falloff, headshots

**Spread bloom** (degrees, half-angle):
```
base = ads ? spreadADS : spreadHip
bloom += bloomAdd per shot
bloom = min(bloom, bloomMax)
bloom = max(0, bloom - bloomDecay * dt)   // after a 0.15 s delay
final = base + bloom + movementPenalty
```
Reference numbers: ASHFALL `spreadHip 1.4`, `spreadAds 0.12`, `bloomAdd 0.35`, `bloomMax 1.6`, `bloomDecay 4.5` (https://github.com/acherm/ashfall/blob/main/src/weapons/weapon.js); opus5 `spreadMax 3.40`, `spreadRecover 3.4`, `spreadADS 0.06` (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js).
Movement penalty: `+0.5°` walk, `+1.5°` sprint, `+2.0°` airborne. First shot always uses base spread (no bloom).

**Damage falloff:** full damage to 30 m, linearly down to `0.6x` at 65 m (opus5's AR comment: "strong to 30 m, meaningfully weaker past 65 m", https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js). For a survival FPS, use per-class ranges: pistol 15-40 m, rifle 30-65 m, sniper 80-150 m, shotgun 8-25 m.

**Headshot multipliers:** AR `1.5`, SMG `1.4`, sniper `2.0`, limb `0.9/0.8` (opus5). AssaultCube's sniper headshot is `dam *= 3` (https://github.com/assaultcube/AC/blob/master/source/src/weapon.cpp). For GRIT, `1.5` for rifles, `2.0` for the sniper, `1.3` for pistols is a reasonable spread.

## S11. Suggested per-weapon table for GRIT

| Weapon | Hip pos (m) | Hip rot (rad) | ADS FOV (vm/world) | Sight height | RPM | Recoil pitch/yaw | Reload tac/empty | Spread hip/ads | Headshot |
|---|---|---|---|---|---|---|---|---|---|
| Pistol | (0.10, -0.12, -0.30) | (-0.03, 0.04, 0.02) | 48 / 65 | 0.02 | 400 | 0.5 / 0.25 | 1.4 / 1.7 | 1.2 / 0.15 | 1.3 |
| Rifle | (0.118, -0.098, -0.415) | (-0.062, 0.056, 0.052) | 44 / 55 | 0.035 | 720 | 0.72 / 0.34 | 2.10 / 2.62 | 1.4 / 0.12 | 1.5 |
| Shotgun | (0.13, -0.12, -0.38) | (-0.05, 0.05, 0.04) | 46 / 60 | 0.03 | 80 | 1.5 / 0.4 | 2.4 / 2.8 | 4.0 / 3.0 | 1.2 |
| Sniper | (0.126, -0.116, -0.470) | (-0.058, 0.052, 0.046) | 31 / 19 | 0.04 | 55 | 2.60 / 0.42 | 3.05 / 3.05 | 5.6 / 0.006 | 2.0 |

Hip poses from opus5 (https://github.com/erekjiang/call-of-duty-opus5/blob/main/src/weapons/WeaponDefs.js); sight heights are typical rifle/pistol values and should be measured from the actual GLB geometry.

## S12. Implementation order in GRIT

1. **Fix ADS first.** Add `SightSpec` per gun, replace the `MUZZLE_LOCAL` pin in `Character.ts` with the sight solve, and re-derive `ARM_GUN_LOCAL` from it. This is the highest-impact change.
2. **Add the viewmodel pass.** A second scene/camera with `near 0.01`, FOV 50/44, rendered after `clearDepth()`. This removes near-plane clipping and lets the gun be scaled independently of world FOV.
3. **Replace the single `recoil` scalar** in `Weapon.ts` with camera punch + viewmodel spring, and add the per-weapon pattern array.
4. **Add stride-locked bob** and the spring sway (S4/S5), with ADS scaling.
5. **Split reload into tactical/empty** with the ammo-transfer event at 65-80% progress.
6. **Tune spread/falloff/headshots** last, once the feel of the gun is right.

---

## Source index

| Project | Engine | License | Key file(s) |
|---|---|---|---|
| [GodotFPS-Template](https://github.com/bukkbeek/GodotFPS-Template) | Godot 4.6 | MIT | `player/player.gd`, `common/weapon/weapon.gd`, `common/utils/weapon_sub_viewport.gd` |
| [Xonotic](https://github.com/xonotic/xonotic-data.pk3dir) | DarkPlaces/QuakeC | GPL-2.0-or-later | `qcsrc/client/view.qc`, `xonotic-client.cfg` |
| [AssaultCube](https://github.com/assaultcube/AC) | Cube | GPL-2.0 (engine zlib) | `source/src/hudgun.h`, `source/src/weapon.cpp` |
| [ioquake3](https://github.com/ioquake/ioq3) | idTech 3 | GPL-2.0 | `code/cgame/cg_weapons.c`, `code/cgame/cg_local.h` |
| [Warfork](https://github.com/TeamForbiddenLLC/warfork-qfusion) | Qfusion | GPL-2.0 | `source/cgame/cg_vweap.cpp` |
| [GZDoom](https://github.com/ZDoom/gzdoom) | Doom-derived | GPL-3.0 | `src/playsim/p_pspr.cpp`, `wadsrc/static/zscript/actors/player/player.zs` |
| [Sauerbraten](https://github.com/embeddedc/sauerbraten) | Cube 2 | zlib | `src/fpsgame/render.cpp` |
| [dhewm3](https://github.com/dhewm/dhewm3) | idTech 4 | GPL-3.0 | `neo/game/Weapon.cpp` |
| [three.js](https://github.com/mrdoob/three.js) | three.js | MIT | `examples/games_fps.html` |
| [ASHFALL](https://github.com/acherm/ashfall) | three.js | not stated | `src/weapons/weapon.js` |
| [call-of-duty-opus5](https://github.com/erekjiang/call-of-duty-opus5) | three.js | not stated | `src/weapons/ViewModel.js`, `src/weapons/WeaponDefs.js`, `src/render/passes/ViewModelPass.js` |
| [VoidStrike](https://github.com/rizdigico/VoidStrike-FPS) | three.js | not stated | `js/viewmodel.js` |
| [Unity FPSController](https://github.com/Jonathon-A/FPSController) | Unity | not stated | `Assets/Scripts/WeaponSway.cs`, `WeaponRecoil.cs`, `WeaponAim.cs` |
| [Lyra](https://dev.epicgames.com/documentation/en-us/unreal-engine/lyra-sample-game-in-unreal-engine) | Unreal 5 | Epic EULA | source private; community docs linked in §14 |

**License caution:** constants and formulas are facts, but code snippets are copyrighted. The MIT/GPL/zlib projects above can be reused under their terms; the "not stated" three.js/Unity repositories should be treated as reading material only unless a license is confirmed.
