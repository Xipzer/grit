# Popular FPS Viewmodel Catalog

**Date:** 2026-12-04
**Scout:** FPS viewmodel and weapon-handling research scout
**Scope:** popularity-ranked catalog of open-source FPS engines, FPS games and repos that expose weapon viewmodel / handling code, plus open-source survival titles with first-person held items.
**Method:** read-only. Repository metadata was read through the GitHub API and the ungh.cc API mirror on 2026-12-04; source files were fetched as raw text and searched, no code was executed and nothing was installed. Every star/fork number below is dated 2026-12-04 and moves over time.

**Sibling reports read first (not duplicated here):**
- [`viewmodel-research.md`](./viewmodel-research.md) - OSS viewmodel logic, deep constants for ioq3, GZDoom, dhewm3, AssaultCube, Warfork, Xonotic, Sauerbraten and the three.js references.
- [`aaa-viewmodel-reference.md`](./aaa-viewmodel-reference.md) - AAA and modern conventions, per class.
- [`grit-held-audit-before.md`](./grit-held-audit-before.md) - GRIT's held-item screenshots before placement changes.

> **Gap:** `oss-viewmodel-rigs.md` was **not present** in `docs/research/` at research time (only the three files above). It is referenced by the held audit, so its rig values could not be cross-checked. This catalog stands on its own and marks that gap rather than guessing.

**Ranking rule.** Ranked by GitHub stars among repos that are actually FPS engines, FPS games, or viewmodel references. `mrdoob/three.js` (120,194 stars) and `godotengine/godot-demo-projects` (9,871) are listed separately as adjacent engine references, not as FPS entries, because their FPS content is a small example and not a weapon system.

**Data caveats.**
- Contributor counts come from a top-30 API page and are **floors** ("30+"), not totals. The id Software source releases show 0 or 1 because they are mirrors of the original release, not because one person wrote them.
- Open-issue counts are included only where they were fetched; a blank cell means not fetched, not zero.
- Star counts differ by 1-3 between the GitHub API and the ungh mirror because of caching. The table uses one reading per repo and dates all of them.

---

## 1. Popularity-ranked catalog

| # | Repo | URL | Stars | Forks | Community signal (2026-12-04) | Engine / license | Viewmodel relevance |
|---:|---|---|---:|---:|---|---|---|
| 1 | id-Software/DOOM | https://github.com/id-Software/DOOM | 19,974 | 3,614 | 1 contributor on the mirror's graph; last push 2024-05-24; 15 open issues | Doom engine / GPL-2.0 | The original 2D psprite weapon layer: `WEAPONTOP`, `WEAPONBOTTOM`, circular bob, screen-space anchor. |
| 2 | luanti-org/luanti | https://github.com/luanti-org/luanti | 13,927 | 2,551 | 30+ contributors; last push 2026-12-01; 1,495 open issues | Luanti (ex-Minetest) / metadata NOASSERTION | Survival voxel platform with a first-person wield item drawn in its own scene manager; offsets, bob amplitudes, arm inertia. |
| 3 | ValveSoftware/source-sdk-2013 | https://github.com/ValveSoftware/source-sdk-2013 | 10,180 | 3,123 | 30+ contributors (capped); last push 2026-11-20; 1,204 open issues | Source / metadata NOASSERTION | The clearest documented dual-FOV viewmodel: `viewmodel_fov 54`, `zNearViewmodel 1`, and a tan-ratio position compensation. |
| 4 | id-Software/Quake-III-Arena | https://github.com/id-Software/Quake-III-Arena | 8,354 | 2,224 | 0 on the mirror's graph; last push 2024-08-02; 3 open issues | idTech 3 / GPL-2.0 | `CG_CalculateWeaponPosition` bob and landing dip, `cg_gun_x/y/z`, `RF_DEPTHHACK`, FOV compensation. |
| 5 | id-Software/Quake | https://github.com/id-Software/Quake | 6,147 | 1,090 | 0 on the mirror's graph; last push 2024-06-15; 5 open issues | Quake / GPL-2.0 | `V_CalcBob` (`cl_bob 0.02`, `cl_bobcycle 0.6`, `cl_bobup 0.5`), `CalcGunAngle` view-follow plus kick and idle sine. |
| 6 | id-Software/DOOM-3-BFG | https://github.com/id-Software/DOOM-3-BFG | 5,413 | 1,474 | 1 contributor on the mirror's graph; last push 2024-08-21; 4 open issues | idTech 4 / GPL-3.0 | Per-weapon muzzle kick (time, max time, angles, offset) and a 250 ms default flash light, driven from the weapon def. |
| 7 | ValveSoftware/halflife | https://github.com/ValveSoftware/halflife | 4,426 | 729 | 10 contributors; last push 2024-10-02; 2,118 open issues | GoldSrc / metadata NOASSERTION | `V_CalcBob` (0.3 constant + 0.7 sine, clamped -7..4) and `V_CalcGunAngle` (gun follows view, crosshair pitch at 0.25, idle pitch at 0.5). |
| 8 | id-Software/Quake-2 | https://github.com/id-Software/Quake-2 | 3,381 | 767 | 0 on the mirror's graph; last push 2023-12-05 | idTech 2 / GPL-2.0 | Server-sent `gunoffset`/`gunangles` interpolated onto the view origin; `RF_DEPTHHACK` + `RF_WEAPONMODEL`; gun hidden above 90 FOV. |
| 9 | ZDoom/gzdoom | https://github.com/ZDoom/gzdoom | 3,131 | 665 | 30+ contributors; last push 2026-08-10; 186 open issues | GZDoom / GPL-3.0 | Weapon bob interpolation between 35 Hz tics; covered in depth in the sibling report. |
| 10 | ioquake/ioq3 | https://github.com/ioquake/ioq3 | 2,878 | 629 | 30+ contributors; last push 2026-11-04; 156 open issues | idTech 3 / GPL-2.0 | `RF_DEPTHHACK`, `fovOffset = -0.2*(fov-90)`, 20 ms muzzle flash; covered in the sibling report. |
| 11 | chocolate-doom/chocolate-doom | https://github.com/chocolate-doom/chocolate-doom | 2,463 | 760 | 30+ contributors; last push 2026-10-25; 342 open issues | Doom / GPL-2.0 | Historically accurate Doom psprite behaviour; same weapon layer as DOOM. |
| 12 | JACoders/OpenJK | https://github.com/JACoders/OpenJK | 2,351 | 756 | 30+ contributors; last push 2026-12-01; 294 open issues | idTech 3 (Jedi Academy) / GPL-2.0 | `cg_fovViewmodel` override, `cg_fovViewmodelAdjust`, `fovOffset = -0.1*(FOV-80)`, lean/peek offset, extra per-weapon offset. |
| 13 | nillerusr/source-engine | https://github.com/nillerusr/source-engine | 2,343 | 454 | 19 contributors; last push 2026-11-21; 132 open issues | Source 2017 / metadata NOASSERTION | Leaked Source tree, same viewmodel architecture as Source SDK. Reference only; not a reusable license. |
| 14 | Novum/vkQuake | https://github.com/Novum/vkQuake | 2,331 | 299 | 30+ contributors; last push 2026-11-28; 16 open issues | Quake / GPL-2.0 | Quake family; same `V_CalcBob` / `CalcGunAngle` lineage. |
| 15 | dhewm/dhewm3 | https://github.com/dhewm/dhewm3 | 2,202 | 435 | 30+ contributors; last push 2026-11-09; 129 open issues | idTech 4 / GPL-3.0 | Flash joint and linear muzzle kick; covered in the sibling report. |
| 16 | ClassiCube/ClassiCube | https://github.com/ClassiCube/ClassiCube | 2,101 | 356 | 30+ contributors; last push 2026-11-26; 585 open issues | Custom voxel client / metadata NOASSERTION | Survival voxel held block in a separate projection: base offset, break animation, camera-bob subtraction, third-person hide. |
| 17 | RobertBeckebans/RBDOOM-3-BFG | https://github.com/RobertBeckebans/RBDOOM-3-BFG | 1,871 | 288 | 30+ contributors; last push 2026-08-07; 78 open issues | idTech 4 / GPL-3.0 | Doom 3 BFG fork; same weapon-def kick and flash model as DOOM-3-BFG. |
| 18 | freedoom/freedoom | https://github.com/freedoom/freedoom | 1,388 | 247 | 30+ contributors; last push 2026-11-23; 100 open issues | Doom-compatible assets / metadata NOASSERTION | Free Doom-compatible weapon sprites and definitions; content reference, not engine code. |
| 19 | NVIDIA/Q2RTX | https://github.com/NVIDIA/Q2RTX | 1,319 | 216 | 30+ contributors; last push 2025-12-11; 0 open issues | idTech 2 + RTX / metadata NOASSERTION | Quake 2 family; same gun entity and depth-hack path. |
| 20 | andrei-drexler/ironwail | https://github.com/andrei-drexler/ironwail | 1,164 | 108 | 30+ contributors; last push 2026-11-17; 272 open issues | Quake / GPL-2.0 | Quake family; high-performance QuakeSpasm fork. |
| 21 | Unvanquished/Unvanquished | https://github.com/Unvanquished/Unvanquished | 1,133 | 189 | 30+ contributors; last push 2026-12-01; 677 open issues | Daemon / metadata NOASSERTION | 350 ms weapon-inertia filter, bob 0.005/0.01, `fovOffset = -0.03*fov_y`, per-weapon position offsets. |
| 22 | assaultcube/AC | https://github.com/assaultcube/AC | 1,106 | 291 | 29 contributors; last push 2026-02-20; 191 open issues | Cube / metadata null | Fixed 40 degree HUD-gun FOV, 1.28 scale, sway/kick curves; covered in the sibling report. |
| 23 | fabiangreffrath/crispy-doom | https://github.com/fabiangreffrath/crispy-doom | 972 | 167 | 30+ contributors; last push 2026-11-16 | Doom / GPL-2.0 | Doom family; same psprite weapon layer with widescreen fixes. |
| 24 | openmoh/openmohaa | https://github.com/openmoh/openmohaa | 887 | 99 | 30+ contributors; last push 2026-04-23; 106 open issues | MoHAA / GPL-2.0 | idTech 3 lineage; cgame view weapon code. |
| 25 | Interrupt/delverengine | https://github.com/Interrupt/delverengine | 824 | 87 | 9 contributors; last push 2026-11-16; 72 open issues | Custom Java / Zlib | First-person roguelike with explicit hand/offhand offsets, head bob and hand-lag strengths. |
| 26 | iortcw/iortcw | https://github.com/iortcw/iortcw | 775 | 108 | 13 contributors; last push 2024-06-27; 50 open issues | idTech 3 (RTCW) / GPL-3.0 | Return to Castle Wolfenstein; same cgame view-weapon path as Q3A. |
| 27 | etlegacy/etlegacy | https://github.com/etlegacy/etlegacy | 737 | 150 | 30+ contributors; last push 2026-12-02; 471 open issues | idTech 3 (ET) / GPL-3.0 | Enemy Territory; same cgame view-weapon path. |
| 28 | TurningWheel/Barony | https://github.com/TurningWheel/Barony | 726 | 216 | 18 contributors; last push 2026-02-21; 154 open issues | Custom / metadata NOASSERTION | First-person dungeon crawler; HUD weapon sprite parented to the player arm with a fixed depth offset. |
| 29 | redeclipse/base | https://github.com/redeclipse/base | 545 | 124 | 30+ contributors; last push 2026-11-22; 219 open issues | Cube 2 / metadata null | Cube 2 lineage; HUD gun follows the Sauerbraten model. |
| 30 | DarkPlacesEngine/darkplaces | https://github.com/DarkPlacesEngine/darkplaces | 460 | 67 | 30+ contributors; last push 2026-11-05 | Quake / GPL-2.0 | Quake family; advanced renderer, same viewent model. |
| 31 | sezero/quakespasm | https://github.com/sezero/quakespasm | 418 | 203 | 30+ contributors; last push 2026-11-19; 17 open issues | Quake / GPL-2.0 | Quake family; reference Quake port. |
| 32 | TeamForbiddenLLC/warfork-qfusion | https://github.com/TeamForbiddenLLC/warfork-qfusion | 148 | 57 | Contributor count not fetched; last push 2026-12-03 | Qfusion / GPL-2.0 | Forward-axis gun FOV scale; covered in the sibling report. |
| 33 | bukkbeek/GodotFPS-Template | https://github.com/bukkbeek/GodotFPS-Template | 78 | 15 | Contributor count not fetched; last push 2026-03-31 | Godot 4 / MIT per repository | Marker-based aim poses, SubViewport viewmodel. Below the popularity bar; covered in the sibling report. |
| 34 | xonotic/xonotic-data.pk3dir | https://github.com/xonotic/xonotic-data.pk3dir | 14 | 15 | GitHub mirror only; last push 2026-12-04 | DarkPlaces / GPL-2.0-or-later | Xonotic is a known game but is developed on GitLab, so GitHub stars do not measure it. Sibling report covers the code. |

### Adjacent engine references (not FPS entries)

| Repo | URL | Stars | Forks | Why it is here |
|---|---|---:|---:|---|
| mrdoob/three.js | https://github.com/mrdoob/three.js | 120,194 | 37,138 | GRIT's renderer. The official FPS example is a movement/collision demo with no viewmodel, no ADS and no recoil; everything weapon-related comes from elsewhere. |
| godotengine/godot-demo-projects | https://github.com/godotengine/godot-demo-projects | 9,871 | 2,316 | Contains a 3D IK FPS example with a pistol (`3d/ik/fps`), but it is an IK demonstration, not a viewmodel rig. |

### Sibling-cited repos that fail the popularity bar

These are used for exact modern constants in the sibling reports. They are honest code references but have no community validation, so their values should be treated as hypotheses to test, not proven conventions.

| Repo | URL | Stars | Forks | Status |
|---|---|---:|---:|---|
| erekjiang/call-of-duty-opus5 | https://github.com/erekjiang/call-of-duty-opus5 | 0 | 0 | No license detected; reference only |
| acherm/ashfall | https://github.com/acherm/ashfall | 0 | 0 | No license detected; reference only |
| rizdigico/VoidStrike-FPS | https://github.com/rizdigico/VoidStrike-FPS | 0 | 0 | No license detected; reference only |
| JakeeUp/carnage | https://github.com/JakeeUp/carnage | 0 | 0 | No license detected; reference only |
| uruskan/Hollow-Universe | https://github.com/uruskan/Hollow-Universe | 1 | 0 | No license detected; reference only |
| Jonathon-A/FPSController | https://github.com/Jonathon-A/FPSController | 8 | 0 | No license detected; reference only |
| cktang88/3d-fps | https://github.com/cktang88/3d-fps | 8 | 3 | Measured AAA framing doc; no license detected |

---

## 2. Per-repo details, top 20 by engagement

### 2.1 id-Software/DOOM - 19,974 stars, 3,614 forks

- **URL:** https://github.com/id-Software/DOOM
- **Engine/license:** Doom / GPL-2.0.
- **Community:** original id source release mirror; last push 2024-05-24; 15 open issues. The 19,974 stars measure the historical importance of the code, not active development.
- **Files:** https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_pspr.c, https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_pspr.h, https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/r_things.c, https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_user.c

**What it teaches about placement.** Doom's weapon is not a 3D viewmodel. It is a screen-space "psprite" layer with two fixed anchors and a circular bob:

```c
#define WEAPONBOTTOM 128*FRACUNIT
#define WEAPONTOP    32*FRACUNIT
```

```c
// bob the weapon based on movement speed
angle = (128*leveltime)&FINEMASK;
psp->sx = FRACUNIT + FixedMul (player->bob, finecosine[angle]);
angle &= FINEANGLES/2-1;
psp->sy = WEAPONTOP + FixedMul (player->bob, finesine[angle]);
```

The bob radius is the player's momentum magnitude, not a time sine:

```c
// 16 pixels of bob
#define MAXBOB 0x100000
...
player->bob = FixedMul(mo->momx, mo->momx) + FixedMul(mo->momy, mo->momy);
player->bob >>= 2;
```

`R_DrawPSprite` then maps `psp->sx`/`sy` into the 320x200 view with `pspritescale` and `BASEYCENTER` (https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/r_things.c).

**Placement lesson for GRIT:** the anchor is a constant in weapon-layer space, and the bob is a circle around it, clamped by a maximum. The modern equivalent is: define a weapon anchor, add a bounded circular bob, and clamp it. Do not let bob move the aim point.

### 2.2 luanti-org/luanti - 13,927 stars, 2,551 forks

- **URL:** https://github.com/luanti-org/luanti
- **Engine/license:** Luanti (formerly Minetest); metadata NOASSERTION, see repository license files.
- **Community:** 30+ contributors; last push 2026-12-01; 1,495 open issues. This is the most popular open-source survival voxel platform in the catalog.
- **Files:** https://github.com/luanti-org/luanti/blob/master/src/client/camera.cpp, https://github.com/luanti-org/luanti/blob/master/src/client/content_cao.cpp

**What it teaches about placement.** Luanti draws the wielded item in its **own scene manager**, after the world and before the GUI:

```cpp
// This needs to be in its own scene manager. It is drawn after
// all other 3D scene nodes and before the GUI.
m_wieldmgr = smgr->createNewSceneManager();
m_wieldmgr->addCameraSceneNode();
m_wieldnode = new WieldMeshSceneNode(m_wieldmgr, -1);
```

The wield mesh has explicit screen-space offsets and bob amplitudes:

```cpp
#define WIELDMESH_OFFSET_X 55.0f
#define WIELDMESH_OFFSET_Y -35.0f
#define WIELDMESH_AMPLITUDE_X 7.0f
#define WIELDMESH_AMPLITUDE_Y 10.0f
```

The settings exposed to players are `view_bobbing_amount`, `fov` and `arm_inertia` (same file), so the held item has independent bob and inertia controls.

**Placement lesson for GRIT:** a separate scene for the held item is not a AAA-only pattern; the most popular open-source survival game does it. It gives the item its own FOV and depth without world clipping, and it makes per-item bob/inertia settings trivial. This is the same architecture the sibling report recommends for GRIT's gun pass.

### 2.3 ValveSoftware/source-sdk-2013 - 10,180 stars, 3,123 forks

- **URL:** https://github.com/ValveSoftware/source-sdk-2013
- **Engine/license:** Source; metadata NOASSERTION (Valve SDK license).
- **Community:** 30+ contributors (capped); last push 2026-11-20; 1,204 open issues.
- **Files:** https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/view.cpp, https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/c_baseviewmodel.cpp, https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/viewrender.cpp

**What it teaches about placement.** Source renders viewmodels with a **separate FOV and a separate near plane**:

```cpp
// 54 degrees approximates a 35mm camera - we determined that this makes the viewmodels
// and motions look the most natural.
ConVar v_viewmodel_fov( "viewmodel_fov", "54", ... );
...
viewEye.zNearViewmodel = 1;
```

The position compensation is the important part. `FormatViewModelAttachment` converts the attachment into view space and rescales it by the ratio of the two projection coefficients, so a viewmodel authored at 54 degrees stays put on screen when the world FOV changes:

```cpp
float worldx = tan( pViewSetup->fov * M_PI/360.0 );
float viewx  = tan( pViewSetup->fovViewmodel * M_PI/360.0 );
// aspect ratio cancels out, so only need one factor
float factorX = viewx ? ( worldx / viewx ) : 0.0f;
```

`CViewRender::DrawViewModels` draws the viewmodel after the world (https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/viewrender.cpp).

**Placement lesson for GRIT:** the two-FOV viewmodel is the industry default, and the tan ratio is the exact math to compensate positions when the world FOV changes. GRIT's world FOV is fixed today, but the same ratio is needed the moment ADS changes FOV.

### 2.4 id-Software/Quake-III-Arena - 8,354 stars, 2,224 forks

- **URL:** https://github.com/id-Software/Quake-III-Arena
- **Engine/license:** idTech 3 / GPL-2.0.
- **Community:** original release mirror; last push 2024-08-02; 3 open issues.
- **File:** https://github.com/id-Software/Quake-III-Arena/blob/master/code/cgame/cg_weapons.c

**What it teaches about placement.** `CG_CalculateWeaponPosition` copies the view origin and angles, then adds a speed-scaled bob and a landing dip:

```c
VectorCopy( cg.refdef.vieworg, origin );
VectorCopy( cg.refdefViewAngles, angles );

if ( cg.bobcycle & 1 ) scale = -cg.xyspeed; else scale = cg.xyspeed;

angles[ROLL]  += scale * cg.bobfracsin * 0.005;
angles[YAW]   += scale * cg.bobfracsin * 0.01;
angles[PITCH] += cg.xyspeed * cg.bobfracsin * 0.005;
```

`CG_AddViewWeapon` then offsets the hand along the view axes:

```c
VectorMA( hand.origin, cg_gun_x.value, cg.refdef.viewaxis[0], hand.origin );
VectorMA( hand.origin, cg_gun_y.value, cg.refdef.viewaxis[1], hand.origin );
VectorMA( hand.origin, (cg_gun_z.value+fovOffset), cg.refdef.viewaxis[2], hand.origin );
```

and sets `hand.renderfx = RF_DEPTHHACK | RF_FIRST_PERSON | RF_MINLIGHT;`.

**Placement lesson for GRIT:** the gun pose is a small delta from the exact camera pose. The base is always the view, never an independent world transform. The sibling report covers the ioq3 continuation of this code, including the 20 ms flash and the `-0.2*(fov-90)` compensation.

### 2.5 id-Software/Quake - 6,147 stars, 1,090 forks

- **URL:** https://github.com/id-Software/Quake
- **Engine/license:** Quake / GPL-2.0.
- **Community:** original release mirror; last push 2024-06-15; 5 open issues.
- **Files:** https://github.com/id-Software/Quake/blob/master/WinQuake/view.c, https://github.com/id-Software/Quake/blob/master/WinQuake/r_alias.c

**What it teaches about placement.** Quake separates the viewmodel into a `viewent` whose **angles follow the view plus a lag**, and whose bob is velocity-driven:

```c
cvar_t cl_bob      = {"cl_bob","0.02", false};
cvar_t cl_bobcycle = {"cl_bobcycle","0.6", false};
cvar_t cl_bobup    = {"cl_bobup","0.5", false};
cvar_t v_kicktime  = {"v_kicktime", "0.5", false};
cvar_t v_kickroll  = {"v_kickroll", "0.6", false};
cvar_t v_kickpitch = {"v_kickpitch", "0.6", false};
```

`CalcGunAngle` sets the gun angles from the view, then subtracts idle sine motion:

```c
cl.viewent.angles[YAW]   = r_refdef.viewangles[YAW] + yaw;
cl.viewent.angles[PITCH] = -(r_refdef.viewangles[PITCH] + pitch);
cl.viewent.angles[ROLL] -= v_idlescale.value * sin(cl.time*v_iroll_cycle.value) * v_iroll_level.value;
cl.viewent.angles[PITCH] -= v_idlescale.value * sin(cl.time*v_ipitch_cycle.value) * v_ipitch_level.value;
cl.viewent.angles[YAW]   -= v_idlescale.value * sin(cl.time*v_iyaw_cycle.value) * v_iyaw_level.value;
```

`R_DrawViewModel` in `r_alias.c` draws `cl.viewent` with a depth scale three times the normal alias model (`ziscale = ... * 3.0`), the ancestor of the depth hack.

**Placement lesson for GRIT:** the gun should inherit the view angles and then add a small, bounded lag/kick. The idle motion is a separate low-amplitude sine, not part of the aim.

### 2.6 id-Software/DOOM-3-BFG - 5,413 stars, 1,474 forks

- **URL:** https://github.com/id-Software/DOOM-3-BFG
- **Engine/license:** idTech 4 / GPL-3.0.
- **Community:** original release mirror; last push 2024-08-21; 4 open issues.
- **File:** https://github.com/id-Software/DOOM-3-BFG/blob/master/neo/d3xp/Weapon.cpp

**What it teaches about placement.** The muzzle kick is fully data-driven per weapon:

```cpp
muzzle_kick_time    = SEC2MS( weaponDef->dict.GetFloat( "muzzle_kick_time" ) );
muzzle_kick_maxtime = SEC2MS( weaponDef->dict.GetFloat( "muzzle_kick_maxtime" ) );
muzzle_kick_angles  = weaponDef->dict.GetAngles( "muzzle_kick_angles" );
muzzle_kick_offset  = weaponDef->dict.GetVector( "muzzle_kick_offset" );
```

and the flash light defaults to a quarter of a second:

```cpp
flashTime = SEC2MS( weaponDef->dict.GetFloat( "flashTime", "0.25" ) );
```

**Placement lesson for GRIT:** kick angles, kick offset and kick duration belong in the weapon definition, not in code. The sibling report covers dhewm3's linear ramp implementation and the flash-joint positioning.

### 2.7 ValveSoftware/halflife - 4,426 stars, 729 forks

- **URL:** https://github.com/ValveSoftware/halflife
- **Engine/license:** GoldSrc; metadata NOASSERTION.
- **Community:** 10 contributors; last push 2024-10-02; 2,118 open issues.
- **File:** https://github.com/ValveSoftware/halflife/blob/master/cl_dll/view.cpp

**What it teaches about placement.** The bob mixes a constant offset with a sine, then clamps:

```c
bob = sqrt( vel[0]*vel[0] + vel[1]*vel[1] ) * cl_bob->value;
bob = bob * 0.3 + bob * 0.7 * sin(cycle);
bob = min( bob, 4.0f );
bob = max( bob, -7.0f );
```

`V_CalcGunAngle` makes the gun follow the view, but the crosshair pitch only moves the gun a quarter as much, and idle pitch is halved to avoid showing unseen parts of the model:

```c
viewent->angles[YAW]   = pparams->viewangles[YAW] + pparams->crosshairangle[YAW];
viewent->angles[PITCH] = -pparams->viewangles[PITCH] + pparams->crosshairangle[PITCH] * 0.25;
...
// don't apply all of the v_ipitch to prevent normally unseen parts of viewmodel from coming into view.
viewent->angles[PITCH] -= v_idlescale * sin(...) * (v_ipitch_level.value * 0.5);
```

**Placement lesson for GRIT:** asymmetric clamps are normal (`+4/-7` here). The viewmodel is allowed to dip further than it rises. The 0.25 crosshair factor is a useful reminder that the gun does not need to exactly mirror the aim.

### 2.8 id-Software/Quake-2 - 3,381 stars, 767 forks

- **URL:** https://github.com/id-Software/Quake-2
- **Engine/license:** idTech 2 / GPL-2.0.
- **Community:** original release mirror; last push 2023-12-05.
- **File:** https://github.com/id-Software/Quake-2/blob/master/client/cl_ents.c

**What it teaches about placement.** The gun offset and angles are **server state**, interpolated by the client:

```c
gun.origin[i] = cl.refdef.vieworg[i] + ops->gunoffset[i]
    + cl.lerpfrac * (ps->gunoffset[i] - ops->gunoffset[i]);
gun.angles[i] = cl.refdef.viewangles[i] + LerpAngle(ops->gunangles[i], ps->gunangles[i], cl.lerpfrac);
...
gun.flags = RF_MINLIGHT | RF_DEPTHHACK | RF_WEAPONMODEL;
```

It also hides the gun above 90 degrees FOV:

```c
if (!cl_gun->value) return;
if (ps->fov > 90) return;
```

**Placement lesson for GRIT:** separating the gameplay weapon offset (server) from the presentation interpolation (client) is the cleanest way to keep recoil deterministic while the viewmodel stays smooth. GRIT currently keeps both in `Weapon.ts`; splitting them is the same idea.

### 2.9 ZDoom/gzdoom - 3,131 stars, 665 forks

- **URL:** https://github.com/ZDoom/gzdoom
- **Engine/license:** GZDoom / GPL-3.0.
- **Community:** 30+ contributors; last push 2026-08-10; 186 open issues.
- **Relevance:** the most actively developed Doom-family engine. The sibling report quotes `PlayerPawn.BobWeapon` in `wadsrc/static/zscript/actors/player/player.zs` and `P_BobWeapon` in `src/playsim/p_pspr.cpp`: `cos(angle)` horizontal, `abs(sin(angle))` vertical, interpolated between tics with `ticfrac`.

**Placement lesson for GRIT:** if weapon bob is computed at a fixed simulation tick, interpolate it for rendering. A 35 Hz bob stepping at 144 fps is visible.

### 2.10 ioquake/ioq3 - 2,878 stars, 629 forks

- **URL:** https://github.com/ioquake/ioq3
- **Engine/license:** idTech 3 / GPL-2.0.
- **Community:** 30+ contributors; last push 2026-11-04; 156 open issues.
- **Relevance:** the living idTech 3 codebase. The sibling report quotes `CG_AddViewWeapon` and `CG_CalculateWeaponPosition` from `code/cgame/cg_weapons.c`: `RF_DEPTHHACK`, `fovOffset = -0.2 * (cg_fov.integer - 90)`, `MUZZLE_FLASH_TIME 20`, and the landing dip.

**Placement lesson for GRIT:** the depth hack and the FOV compensation are two separate mechanisms. The first stops clipping; the second keeps screen size stable. Do not conflate them.

### 2.11 chocolate-doom/chocolate-doom - 2,463 stars, 760 forks

- **URL:** https://github.com/chocolate-doom/chocolate-doom
- **Engine/license:** Doom / GPL-2.0.
- **Community:** 30+ contributors; last push 2026-10-25; 342 open issues.
- **Relevance:** the historically accurate Doom port. It preserves the psprite weapon layer described in 2.1, including the original bob and anchor behaviour, and is the reference when a Doom-family behaviour looks wrong (I did not re-verify the port's source in this sweep).

**Placement lesson for GRIT:** none beyond 2.1. It is useful as a correctness oracle for the Doom lineage, not as a modern rig.

### 2.12 JACoders/OpenJK - 2,351 stars, 756 forks

- **URL:** https://github.com/JACoders/OpenJK
- **Engine/license:** idTech 3 (Jedi Academy) / GPL-2.0.
- **Community:** 30+ contributors; last push 2026-12-01; 294 open issues.
- **File:** https://github.com/JACoders/OpenJK/blob/master/code/cgame/cg_weapons.cpp

**What it teaches about placement.** OpenJK adds a **dedicated viewmodel FOV cvar** and a FOV-dependent offset:

```c
actualFOV = cg_fovViewmodel.integer ? cg_fovViewmodel.value : cg_fov.value;
...
if ( cg_fovViewmodelAdjust.integer && actualFOV > 90 )
    fovOffset = -0.1 * ( actualFOV - 80 );
```

It also shifts the gun when leaning and adds a per-weapon extra offset:

```c
leanOffset = ps->leanofs * 0.25f;
fovOffset += abs(ps->leanofs) * -0.1f;
...
VectorMA( hand.origin, cg_gun_x.value+extraOffset[0], cg.refdef.viewaxis[0], hand.origin );
VectorMA( hand.origin, (cg_gun_y.value+leanOffset+extraOffset[1]), cg.refdef.viewaxis[1], hand.origin );
VectorMA( hand.origin, (cg_gun_z.value+fovOffset+extraOffset[2]), cg.refdef.viewaxis[2], hand.origin );
```

**Placement lesson for GRIT:** lean/peek should move the gun with the camera, and the FOV compensation should be a named, toggleable adjustment rather than a magic constant. A per-weapon extra offset is a cheap way to fix models with different pivots.

### 2.13 nillerusr/source-engine - 2,343 stars, 454 forks

- **URL:** https://github.com/nillerusr/source-engine
- **Engine/license:** Source 2017; metadata NOASSERTION. The repository description says it is a leaked Source tree, "not for commercial purposes".
- **Community:** 19 contributors; last push 2026-11-21; 132 open issues.
- **Relevance:** Source 2017 lineage. I did not re-verify each symbol in this tree, but the Source viewmodel architecture described in section 2.3 (separate viewmodel FOV, separate near plane, attachment compensation) is the lineage to expect.

**Placement lesson for GRIT:** none beyond 2.3. It is a reference for reading modern Source code, not a license-safe source to copy.

### 2.14 Novum/vkQuake - 2,331 stars, 299 forks

- **URL:** https://github.com/Novum/vkQuake
- **Engine/license:** Quake / GPL-2.0.
- **Community:** 30+ contributors; last push 2026-11-28; 16 open issues.
- **Relevance:** Quake family, Vulkan renderer. It inherits the Quake client viewmodel logic (`V_CalcBob` / `CalcGunAngle`); I did not re-verify it in this tree.

**Placement lesson for GRIT:** none beyond 2.5. Useful when checking how a modern renderer preserves the old viewmodel behaviour.

### 2.15 dhewm/dhewm3 - 2,202 stars, 435 forks

- **URL:** https://github.com/dhewm/dhewm3
- **Engine/license:** idTech 4 / GPL-3.0.
- **Community:** 30+ contributors; last push 2026-11-09; 129 open issues.
- **Relevance:** the sibling report quotes `neo/game/Weapon.cpp`: `flashTime` default 250 ms, the `flash` joint for the muzzle, a linear muzzle-kick ramp over `muzzle_kick_maxtime`, and a wall-trace that backs the flash out of geometry (`origin - viewAxis*16` to `origin + viewAxis*8`).

**Placement lesson for GRIT:** the flash belongs to a muzzle joint, not the camera, and it should be pushed out of nearby walls. The sibling report's S8 covers the timing split between sprite and light.

### 2.16 ClassiCube/ClassiCube - 2,101 stars, 356 forks

- **URL:** https://github.com/ClassiCube/ClassiCube
- **Engine/license:** custom voxel client; metadata NOASSERTION.
- **Community:** 30+ contributors; last push 2026-11-26; 585 open issues.
- **File:** https://github.com/ClassiCube/ClassiCube/blob/master/src/HeldBlockRenderer.c

**What it teaches about placement.** The held block is rendered with its **own projection matrix** at 70 degrees FOV, then the world projection is restored:

```c
float fov = 70.0f * MATH_DEG2RAD;
Gfx_CalcPerspectiveMatrix(&held_blockProj, fov, aspectRatio, (float)Game_ViewDistance);
...
Gfx_LoadMatrix(MATRIX_PROJ, &held_blockProj);
SetMatrix();
...
Gfx_LoadMatrix(MATRIX_PROJ, &Gfx.Projection);
```

The base offsets are explicit:

```c
Vec3 normalOffset = { 0.56f, -0.72f, -0.72f };
Vec3 spriteOffset = { 0.46f, -0.52f, -0.72f };
```

and the held block is **stabilised against camera bob**:

```c
held_entity.Position.x -= Camera.BobbingHor;
held_entity.Position.y -= Camera.BobbingVer;
held_entity.Position.z -= Camera.BobbingHor;
```

It also has a break animation that moves the block out and back (`x -= 0.4`, `y += 0.2`, `z -= 0.2`) and hides the held block in third person.

**Placement lesson for GRIT:** a held item can use its own FOV and still share the camera's view matrix. The bob subtraction is a design choice worth knowing: for a block, stabilising against camera bob avoids double motion. For a gun, a small amount of inherited bob usually reads better.

### 2.17 RobertBeckebans/RBDOOM-3-BFG - 1,871 stars, 288 forks

- **URL:** https://github.com/RobertBeckebans/RBDOOM-3-BFG
- **Engine/license:** idTech 4 / GPL-3.0.
- **Community:** 30+ contributors; last push 2026-08-07; 78 open issues.
- **Relevance:** modernised Doom 3 BFG. It shares the idTech 4 weapon-def kick and flash model of section 2.6; I did not re-verify the constants in this tree.

**Placement lesson for GRIT:** none beyond 2.6. It is the best modern idTech 4 code to read if the old Weapon.cpp is hard to follow.

### 2.18 freedoom/freedoom - 1,388 stars, 247 forks

- **URL:** https://github.com/freedoom/freedoom
- **Engine/license:** Doom-compatible assets; metadata NOASSERTION.
- **Community:** 30+ contributors; last push 2026-11-23; 100 open issues.
- **Relevance:** free weapon sprites and definitions for Doom-family games. It is the content side of the psprite layer, not engine code.

**Placement lesson for GRIT:** the weapon sprite's anchor and muzzle position are authored into the art. If GRIT uses 2D sprites for any held item, the same rule applies: the sprite origin is the anchor, and the muzzle is an authored point.

### 2.19 NVIDIA/Q2RTX - 1,319 stars, 216 forks

- **URL:** https://github.com/NVIDIA/Q2RTX
- **Engine/license:** idTech 2 plus RTX; metadata NOASSERTION.
- **Community:** 30+ contributors; last push 2025-12-11; 0 open issues.
- **Relevance:** Quake 2 family. It inherits Quake 2's client, so the gun entity, `gunoffset` interpolation and `RF_DEPTHHACK | RF_WEAPONMODEL` path should match section 2.8; I did not re-verify them in this tree.

**Placement lesson for GRIT:** none beyond 2.8. It is a useful check that a modern renderer can keep the old viewmodel contract.

### 2.20 andrei-drexler/ironwail - 1,164 stars, 108 forks

- **URL:** https://github.com/andrei-drexler/ironwail
- **Engine/license:** Quake / GPL-2.0.
- **Community:** 30+ contributors; last push 2026-11-17; 272 open issues.
- **Relevance:** high-performance QuakeSpasm fork. Expect the Quake family viewmodel lineage of section 2.5; I did not re-verify it in this tree.

**Placement lesson for GRIT:** none beyond 2.5.

---

## 3. Family references and next-tier repos

These share code with a detailed section. Their numbers are in the catalog table; only the extra lesson is noted.

- **Unvanquished** (1,133 stars, https://github.com/Unvanquished/Unvanquished) - the most interesting next-tier repo. `CG_CalculateWeaponPosition` runs the weapon offsets through a **350 ms filter** (`filter.SetWidth(350)`), so the gun lags the view instead of snapping. Bob is `0.005` pitch / `0.005` yaw / `0.01` roll. `CG_AddViewWeapon` uses `fovOffset = -0.03f * cg.refdef.fov_y` and per-weapon `posOffs`. File: https://github.com/Unvanquished/Unvanquished/blob/master/src/cgame/cg_weapons.cpp
- **AssaultCube** (1,106 stars, https://github.com/assaultcube/AC) - covered in the sibling report: 40 degree HUD-gun FOV, 1.28 scale, `pow(0.7, dt/10)` sway decay, sinusoidal kick.
- **Crispy Doom** (972 stars, https://github.com/fabiangreffrath/crispy-doom) - Doom family, widescreen-correct psprite rendering.
- **OpenMoHAA** (887 stars, https://github.com/openmoh/openmohaa) - idTech 3 lineage, cgame view weapon.
- **Delver** (824 stars, https://github.com/Interrupt/delverengine) - first-person roguelike with explicit hand constants in `core/src/main/java/com/interrupt/dungeoneer/entities/Player.java`: `eyeHeight = 0.12f`, `headBobSpeed = 0.319f`, `headBobHeight = 0.3f`, `handLagStrength = 0.6f`, `offhandLagStrength = 0.8f`, `handOffset = (-0.12f, -0.07f, 0.28f)`, `offhandOffset = (0.12f, -0.14f, 0.24f)`. It is the clearest small-game example of separate main-hand and off-hand lags.
- **iortcw** (775 stars, https://github.com/iortcw/iortcw), **ET: Legacy** (737, https://github.com/etlegacy/etlegacy), **OpenJK** (2,351) - all idTech 3 lineage. OpenJK's view-weapon code is verified in 2.12; the other two are family references.
- **Barony** (726 stars, https://github.com/TurningWheel/Barony) - the HUD weapon is a sprite parented to the player arm, with a fixed depth offset (`my->z = parent->z - 2.5;` in `src/acthudweapon.cpp`). It is a good example of the 2.5D middle ground between Doom psprite and a full 3D rig.
- **Red Eclipse** (545 stars, https://github.com/redeclipse/base) - Cube 2 lineage; compare its HUD gun with the Sauerbraten code in the sibling report.
- **DarkPlaces** (460, https://github.com/DarkPlacesEngine/darkplaces), **QuakeSpasm** (418, https://github.com/sezero/quakespasm) - Quake family.
- **Warfork** (148, https://github.com/TeamForbiddenLLC/warfork-qfusion) - covered in the sibling report: forward-axis FOV scale `tan(gunFov/2)/fracDistFOV`.
- **GodotFPS-Template** (78, https://github.com/bukkbeek/GodotFPS-Template) - covered in the sibling report: marker-based aim poses, SubViewport viewmodel.
- **Xonotic** (GitHub mirror 14 stars, https://github.com/xonotic/xonotic-data.pk3dir) - known game, developed on GitLab; GitHub stars are not a popularity measure here. Sibling report covers `view.qc`.

---

## 4. Synthesis: placement rules for GRIT

These rules combine the catalog with the sibling reports. Sibling sections are cited as `[viewmodel-research Sx]` or `[aaa §x]`, not re-derived.

### P1. Render the viewmodel in its own layer, with its own FOV and near plane

**Evidence.** Source uses a separate `viewmodel_fov 54` and `zNearViewmodel = 1` (https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/view.cpp). Luanti draws the wield item in a separate scene manager after the world (https://github.com/luanti-org/luanti/blob/master/src/client/camera.cpp). ClassiCube loads a separate 70 degree projection for the held block and restores the world matrix afterwards (https://github.com/ClassiCube/ClassiCube/blob/master/src/HeldBlockRenderer.c). Quake and Quake 2 use depth hacks instead (`RF_DEPTHHACK`, `RF_WEAPONMODEL`) because they had one camera.

**GRIT action.** Keep the viewmodel in a second scene/camera with `near = 0.01`, base FOV around 50-54, and ADS FOV around 44-45 for rifles (31 for a scoped sniper) `[viewmodel-research S3]`. Render after `renderer.clearDepth()`. This is the same recommendation as `[viewmodel-research S3]`, now backed by two of the most popular open-source implementations (Luanti and Source SDK).

### P2. Weapon origin is the camera origin plus a small authored delta

**Evidence.** Quake 3 copies `cg.refdef.vieworg` and then adds gun offsets along the view axes (https://github.com/id-Software/Quake-III-Arena/blob/master/code/cgame/cg_weapons.c). Quake 2 adds an interpolated server `gunoffset` to `cl.refdef.vieworg` (https://github.com/id-Software/Quake-2/blob/master/client/cl_ents.c). Source transforms the viewmodel attachment into view space from the eye origin (https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/c_baseviewmodel.cpp). Delver authors hand offsets directly in camera-ish space: `(-0.12, -0.07, 0.28)` main hand, `(0.12, -0.14, 0.24)` offhand.

**GRIT action.** Keep `armsRoot` at the camera origin and express hip/ADS as camera-space poses. GRIT's current `HIP_POS = (0.12, -0.1, -0.4)` in `src/game/Character.ts` already matches the recommended hip position `(0.12, -0.10, -0.40)` derived from opus5 and ASHFALL `[viewmodel-research S1]`. No change needed to the hip distance.

### P3. Hold angle: near-parallel to the view, with a small cant, never across the body

**Evidence.** Quake's `CalcGunAngle` makes the viewmodel angles equal the view angles plus a bounded kick, then subtracts idle sine (https://github.com/id-Software/Quake/blob/master/WinQuake/view.c). Half-Life does the same and deliberately applies only a quarter of the crosshair pitch to the gun (https://github.com/ValveSoftware/halflife/blob/master/cl_dll/view.cpp). The measured AAA reference set uses a 5 degree cant for rifles and a 4-5 degree cant for snipers `[aaa §7.1]`. For melee, "body-parallel" means the handle runs along the forearm line and the working plane is sagittal `[aaa §6]`.

**GRIT action.** For guns, keep pitch/yaw within a few degrees of the view axis and add 2-5 degrees of roll (top toward the left for a right-handed hip pose). For the held tools, use the per-item pose table from `[aaa §7.2]`; `docs/research/grit-held-audit-before.md` shows every tool sharing one flat wrist pose. Do not rotate a tool across the chest to make it visible.

### P4. ADS aligns the sight line, not the muzzle

**Evidence.** Source's `FormatViewModelAttachment` exists precisely because a viewmodel point projects differently under the viewmodel FOV than under the world FOV (https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/c_baseviewmodel.cpp). OpenJK exposes a separate `cg_fovViewmodel` for the same reason (https://github.com/JACoders/OpenJK/blob/master/code/cgame/cg_weapons.cpp). A documented Tarkov bug shows what happens when the two projections disagree: the red dot and the barrel laser diverge when FOV changes `[aaa §4]`. ASHFALL states the correct rule directly: `ADS_Y = -SIGHT_Y * SCALE`, putting the optic axis on the camera `-Z` axis `[viewmodel-research §10]`.

**GRIT action.** Add a per-weapon `SightSpec` (sight point, sight forward, sight up, eye relief, ADS FOV) and solve ADS so the sight frame lands on the camera axis `[viewmodel-research S2]`. GRIT currently pins `MUZZLE_LOCAL` to the crosshair (`Character.ts`, around the `adsShift.set(-v2.x, -v2.y, 0)` block), which puts the sights off-centre by the sight height. This is the highest-impact fix.

### P5. Muzzle and crosshair: the muzzle is near centre at hip, below centre at ADS

**Evidence.** The measured AAA references put the AR muzzle at 55-63% x, 50-55% y at hip, with the bore within about 5% of centre `[aaa §3.3]`. At ADS the sight is at centre and the muzzle sits below it by the sight height `[aaa §4]`. Half-Life deliberately moves the gun only 25% of the crosshair pitch, which keeps the muzzle readable without pretending the gun is the aim (https://github.com/ValveSoftware/halflife/blob/master/cl_dll/view.cpp).

**GRIT action.** Author the hip pose so the muzzle is just below/right of centre, not exactly on it. At ADS, centre the sight and let the muzzle fall below. This is the opposite of the current muzzle pin.

### P6. Split aim punch from gun kick

**Evidence.** Quake gives the viewmodel a kick (`v_kicktime 0.5`, `v_kickroll 0.6`, `v_kickpitch 0.6`) on top of the view angles (https://github.com/id-Software/Quake/blob/master/WinQuake/view.c). Quake 2 sends separate `gunangles` from the server and interpolates them (https://github.com/id-Software/Quake-2/blob/master/client/cl_ents.c). Unvanquished filters the gun offsets over 350 ms (https://github.com/Unvanquished/Unvanquished/blob/master/src/cgame/cg_weapons.cpp). The modern convention is explicit: viewkick moves the camera and the point of aim, gunkick moves the gun only `[aaa §5]`.

**GRIT action.** Replace the single `recoil` scalar with (a) a camera aim-punch spring that recovers to the pre-shot aim, and (b) a separate under-damped viewmodel kick. GRIT currently uses one scalar for both (`Weapon.ts`, `recoil *= exp(-6.5*dt)`). Use the per-weapon springs from `[viewmodel-research S7]`: AR viewmodel 27/0.62, SMG 31/0.58, sniper 17/0.72.

### P7. Bob: bounded, speed-driven, and damped at ADS

**Evidence.** Doom's bob is a circle of radius `player->bob`, itself momentum squared and shifted, clamped by `MAXBOB` (https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_pspr.c). Quake uses `cl_bob 0.02`, `cl_bobcycle 0.6`, `cl_bobup 0.5` (https://github.com/id-Software/Quake/blob/master/WinQuake/view.c). Half-Life mixes `0.3` constant with `0.7` sine and clamps to `[-7, 4]` (https://github.com/ValveSoftware/halflife/blob/master/cl_dll/view.cpp). Luanti exposes `view_bobbing_amount` with `WIELDMESH_AMPLITUDE_X 7`, `Y 10` (https://github.com/luanti-org/luanti/blob/master/src/client/camera.cpp).

**GRIT action.** Keep the stride-locked figure-eight from `[viewmodel-research S5]` (`x = 0.012*w*sin(phase)`, `y = 0.008*w*cos(2*phase)`), scale it by `(1 - 0.8*ads)`, and clamp the total. GRIT currently uses `sin(bobT)*0.012` on the group only; it has no vertical double-frequency component and no ADS damping (`Character.ts`).

### P8. Survival items need a per-item pose, not one wrist offset

**Evidence.** Luanti gives the wield item its own scene, offsets and bob settings (https://github.com/luanti-org/luanti/blob/master/src/client/camera.cpp). ClassiCube gives the held block its own projection, base offset and break animation (https://github.com/ClassiCube/ClassiCube/blob/master/src/HeldBlockRenderer.c). Delver separates main-hand and off-hand offsets and lag strengths (https://github.com/Interrupt/delverengine/blob/master/core/src/main/java/com/interrupt/dungeoneer/entities/Player.java). The AAA reference set gives per-tool rigs for axe, pickaxe and knife `[aaa §7.2]`, and the bow handedness rules `[aaa §3.6]`.

**GRIT action.** Move from one `rotation.x = -0.15` for every held item to a per-item table with position, rotation, contact time and recovery. Prioritise the bow (wrong hand and not on the aim line, per the audit), then the axe/pickaxe (head perpendicular to the swing), then the knife (too small and too low).

---

## 5. What the popularity ranking actually says

1. **The most engaged open-source FPS code is idTech lineage, not modern engine demos.** Doom (19,974), Quake 3 (8,354), Quake (6,147), Doom 3 BFG (5,413), Quake 2 (3,381), ioq3 (2,878), dhewm3 (2,202) and GZDoom (3,131) dominate. Source SDK 2013 (10,180) and Half-Life (4,426) cover the other major lineage.
2. **The modern three.js viewmodel references are not popular.** ASHFALL, opus5, VoidStrike, FPSController and the rest have 0-8 stars. They are useful because their code is small and readable, not because a community has validated their constants. Treat their numbers as hypotheses.
3. **Survival voxel games are popular but their held-item systems are simple.** Luanti (13,927) and ClassiCube (2,101) are the only open-source survival titles above a thousand stars with a first-person held item, and neither has a gun-style ADS rig. No popular open-source survival FPS with a modern weapon viewmodel was found. That is a real gap, not an omission.
4. **Contributor counts are misleading on source-release mirrors.** The id repositories show 0 or 1 contributors because they are mirrors of original source releases. Popularity there is historical, not active. For active development, ioq3, GZDoom, Luanti, OpenJK and Source SDK are the better signals.
5. **Xonotic is popular but its GitHub mirror is not.** It is developed on GitLab, so its 14 GitHub stars understate it. Do not rank it by that number.

---

## 6. Coverage notes

Attempted but not usable, recorded rather than guessed:

- **UnrealTournament/UnrealTournament** (https://github.com/UnrealTournament/UnrealTournament): HTTP 404 at research time; the repository is not available.
- **openarena/openarena** (https://github.com/openarena/openarena): 404 through the metadata mirror; not covered.
- **sauerbraten/sauerbraten**: 404 through the metadata mirror. The sibling report used the `embeddedc/sauerbraten` mirror (44 stars), which is a low-popularity mirror of a known game.
- **yamagi/yamagi-quake2**: 404 through the metadata mirror; Quake 2 is covered from the id release.
- **zandronum/zandronum**: 404 through the metadata mirror; GZDoom covers the Doom-family multiplayer branch indirectly.
- **eduke32/eduke32**: 404; the Build engine's 2D weapon sprites are lower relevance to a 3D rig.
- **ValveSoftware/source-sdk-2013**: the GitHub API returned 403 due to the unauthenticated rate limit on the first pass; metadata was filled through ungh and the search API.
- **Xonotic**: GitHub is a mirror; the real repository is https://gitlab.com/xonotic/xonotic. GitHub engagement numbers do not represent it.
- **Commercial titles**: BF6, MW, Tarkov, Valorant and Apex are covered in the sibling AAA report where public data exists. No new public per-class viewmodel numbers were found in this sweep.

---

## 7. Source index

### Repositories

| Repo | URL | Used for |
|---|---|---|
| id-Software/DOOM | https://github.com/id-Software/DOOM | psprite anchor, bob, `WEAPONTOP`/`WEAPONBOTTOM` |
| luanti-org/luanti | https://github.com/luanti-org/luanti | survival wield item, separate scene, offsets, bob |
| ValveSoftware/source-sdk-2013 | https://github.com/ValveSoftware/source-sdk-2013 | two-FOV viewmodel, near plane, tan-ratio compensation |
| id-Software/Quake-III-Arena | https://github.com/id-Software/Quake-III-Arena | view-relative gun origin, bob, depth hack |
| id-Software/Quake | https://github.com/id-Software/Quake | `V_CalcBob`, `CalcGunAngle`, kick cvars |
| id-Software/DOOM-3-BFG | https://github.com/id-Software/DOOM-3-BFG | per-weapon muzzle kick and flash time |
| ValveSoftware/halflife | https://github.com/ValveSoftware/halflife | GoldSrc bob and gun-angle coupling |
| id-Software/Quake-2 | https://github.com/id-Software/Quake-2 | server gunoffset interpolation, depth hack |
| ZDoom/gzdoom | https://github.com/ZDoom/gzdoom | Doom-family bob interpolation (sibling) |
| ioquake/ioq3 | https://github.com/ioquake/ioq3 | idTech 3 continuation (sibling) |
| chocolate-doom/chocolate-doom | https://github.com/chocolate-doom/chocolate-doom | Doom accuracy reference |
| JACoders/OpenJK | https://github.com/JACoders/OpenJK | viewmodel FOV cvar, lean offset |
| nillerusr/source-engine | https://github.com/nillerusr/source-engine | Source 2017 reference (leaked) |
| Novum/vkQuake | https://github.com/Novum/vkQuake | Quake family |
| dhewm/dhewm3 | https://github.com/dhewm/dhewm3 | flash joint, linear muzzle kick (sibling) |
| ClassiCube/ClassiCube | https://github.com/ClassiCube/ClassiCube | survival held block, separate projection |
| RobertBeckebans/RBDOOM-3-BFG | https://github.com/RobertBeckebans/RBDOOM-3-BFG | idTech 4 continuation |
| freedoom/freedoom | https://github.com/freedoom/freedoom | Doom-compatible weapon content |
| NVIDIA/Q2RTX | https://github.com/NVIDIA/Q2RTX | Quake 2 family |
| andrei-drexler/ironwail | https://github.com/andrei-drexler/ironwail | Quake family |
| Unvanquished/Unvanquished | https://github.com/Unvanquished/Unvanquished | 350 ms inertia filter, per-weapon offsets |
| assaultcube/AC | https://github.com/assaultcube/AC | HUD-gun FOV, sway, kick (sibling) |
| fabiangreffrath/crispy-doom | https://github.com/fabiangreffrath/crispy-doom | Doom family |
| openmoh/openmohaa | https://github.com/openmoh/openmohaa | idTech 3 lineage |
| Interrupt/delverengine | https://github.com/Interrupt/delverengine | hand/offhand offsets, lag, head bob |
| iortcw/iortcw | https://github.com/iortcw/iortcw | idTech 3 lineage |
| etlegacy/etlegacy | https://github.com/etlegacy/etlegacy | idTech 3 lineage |
| TurningWheel/Barony | https://github.com/TurningWheel/Barony | sprite HUD weapon |
| redeclipse/base | https://github.com/redeclipse/base | Cube 2 lineage |
| DarkPlacesEngine/darkplaces | https://github.com/DarkPlacesEngine/darkplaces | Quake family |
| sezero/quakespasm | https://github.com/sezero/quakespasm | Quake family |
| TeamForbiddenLLC/warfork-qfusion | https://github.com/TeamForbiddenLLC/warfork-qfusion | forward-axis FOV scale (sibling) |
| bukkbeek/GodotFPS-Template | https://github.com/bukkbeek/GodotFPS-Template | marker aim poses (sibling) |
| xonotic/xonotic-data.pk3dir | https://github.com/xonotic/xonotic-data.pk3dir | Xonotic mirror (sibling) |
| mrdoob/three.js | https://github.com/mrdoob/three.js | GRIT's renderer; FPS example |
| godotengine/godot-demo-projects | https://github.com/godotengine/godot-demo-projects | Godot IK FPS example |

### Key files quoted

| File | URL |
|---|---|
| Doom `p_pspr.c` | https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_pspr.c |
| Doom `p_user.c` | https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/p_user.c |
| Doom `r_things.c` | https://github.com/id-Software/DOOM/blob/master/linuxdoom-1.10/r_things.c |
| Luanti `camera.cpp` | https://github.com/luanti-org/luanti/blob/master/src/client/camera.cpp |
| Luanti `content_cao.cpp` | https://github.com/luanti-org/luanti/blob/master/src/client/content_cao.cpp |
| Source SDK `view.cpp` | https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/view.cpp |
| Source SDK `c_baseviewmodel.cpp` | https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/c_baseviewmodel.cpp |
| Source SDK `viewrender.cpp` | https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/viewrender.cpp |
| Quake 3 `cg_weapons.c` | https://github.com/id-Software/Quake-III-Arena/blob/master/code/cgame/cg_weapons.c |
| Quake `view.c` | https://github.com/id-Software/Quake/blob/master/WinQuake/view.c |
| Quake `r_alias.c` | https://github.com/id-Software/Quake/blob/master/WinQuake/r_alias.c |
| Doom 3 BFG `Weapon.cpp` | https://github.com/id-Software/DOOM-3-BFG/blob/master/neo/d3xp/Weapon.cpp |
| Half-Life `view.cpp` | https://github.com/ValveSoftware/halflife/blob/master/cl_dll/view.cpp |
| Quake 2 `cl_ents.c` | https://github.com/id-Software/Quake-2/blob/master/client/cl_ents.c |
| OpenJK `cg_weapons.cpp` | https://github.com/JACoders/OpenJK/blob/master/code/cgame/cg_weapons.cpp |
| Unvanquished `cg_weapons.cpp` | https://github.com/Unvanquished/Unvanquished/blob/master/src/cgame/cg_weapons.cpp |
| ClassiCube `HeldBlockRenderer.c` | https://github.com/ClassiCube/ClassiCube/blob/master/src/HeldBlockRenderer.c |
| Delver `Player.java` | https://github.com/Interrupt/delverengine/blob/master/core/src/main/java/com/interrupt/dungeoneer/entities/Player.java |
| Barony `acthudweapon.cpp` | https://github.com/TurningWheel/Barony/blob/master/src/acthudweapon.cpp |
