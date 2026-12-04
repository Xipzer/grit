# AAA Viewmodel Reference — per-class presentation and numbers

**Date:** 2026-12-04
**Scope:** how modern AAA first-person shooters present the weapon viewmodel, per weapon class, with focus on Battlefield 6 (BF6) and Call of Duty: Modern Warfare (MW2019 / MW2 / MW3 / Warzone), plus context from Escape from Tarkov, Rust, Apex Legends, Valorant and CS2.
**Method:** read-only review of public material. No game was run, no code or asset was downloaded. Where a source was inaccessible it is recorded in [Coverage notes](#coverage-notes).

**How to read this document.** Every concrete observation is tagged:

- **[FACT]** measured, quoted or directly documented in a linked public source.
- **[INFERENCE]** my interpretation, extrapolation or recommendation. It is not a measurement.
- **[GRIT]** a recommendation for GRIT specifically. It is an inference unless it restates a [FACT].

Screen percentages are `x` from the left and `y` from the top of a 1920×1080 frame with the crosshair at (50%, 50%). Metres are metres. Degrees are degrees. The distinction matters: most public "viewmodel numbers" are either screen-space measurements or engine constants, and very few are true camera-space transforms.

---

## 1. Conventions used in this document

**[INFERENCE] Camera space** (matches GRIT and the Hollow-Universe docs):

- `+x` = right
- `+y` = up
- `-z` = forward
- Offset is the **bore point above the web of the firing hand** (the grip), in metres, relative to the eye, unless stated otherwise.

**[INFERENCE] Rotation:** `pitch` about x (positive raises the muzzle), `yaw` about y (positive turns the muzzle right), `roll` about z (positive rotates the top of the weapon to the shooter's right, i.e. clockwise as the shooter sees it).

Several sources use different conventions. In particular, the cktang88 FP rig doc uses `+x` right, `+y` forward, `+z` up, and its `(0,0,5)` roll is described as "top to the left" — which is **-5°** in this document's convention. Conversions are called out wherever they occur.

---

## 2. Cross-title findings: the viewmodel is a separate, fixed-FOV layer

**[FACT]** Valve's Source engine renders first-person viewmodels at a default **54° FOV** while the world is rendered at **75°**: "By default Viewmodels are drawn with a 54° field of view, which approximates a 35mm camera lens. This is considerably lower than the world view's default of 75°." (https://developer.valvesoftware.com/wiki/Viewmodel) The same page notes viewmodels are purpose-distorted models: unseen parts removed, seen parts detailed, "the model as a whole is distorted to look its best from the one viewing angle."

**[FACT]** Source's dual-FOV setup is also documented in the XSI viewmodel tutorial: world 75°, weapons 54°. (https://developer.valvesoftware.com/wiki/Viewmodels_in_XSI)

**[FACT]** An Unreal Engine write-up explains *why* the split exists: animators author first-person animation at a specific FOV, so letting the world FOV change would change the animation's look; the viewmodel therefore gets its own fixed projection. (https://sahildhanju.com/posts/render-first-person-fov)

**[FACT]** A measured AAA framing reference set (34 hip-fire and ADS screenshots from CoD MWII/MWIII, Battlefield 4/2042/6, Insurgency, Ready or Not, Squad, Hell Let Loose, CS2, Hunt: Showdown, R6 Siege, Arma Reforger, Gray Zone Warfare, Delta Force) uses a viewmodel camera of **vertical FOV 52°** (85° horizontal at 16:9), **near plane 0.01 m**, with the menu "Viewmodel FOV" slider moving it 40–70°. World FOV defaults to 100° horizontal. ADS drops the viewmodel vFOV by 10°. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)

**[FACT]** CS2 exposes `viewmodel_fov` over a tracked range of **60–68** (default 60), plus lateral/depth/height offsets. The "Classic" preset is FOV 68, x 2.5, y 0, z -1.5. (https://bo5.gg/blog/best-cs2-viewmodel/ ; https://reskins.gg/news/articles/cs2-viewmodel-settings) Other sources quote 54–68; the range has been reported inconsistently across CS2 builds (https://liquipedia.net/counterstrike/Viewmodel). The disagreement is itself worth noting: treat the exact min as build-dependent.

**[FACT]** BF6 has a separate **Weapon Field of View** setting with Narrow/Wide behaviour: "Selecting NARROW will make the weapon appear bigger on screen, while WIDER will make it appear smaller." (https://linnetshowto.com/how-to-adjust-weapon-field-of-view-battlefield-6/) EA's own settings page lists Field of View, Vehicle 3rd Person FOV and Weapon FOV separately and recommends starting Weapon FOV on Wide. (https://help.ea.com/en/articles/battlefield/battlefield-6/pc-and-controller-settings-guide/)

**[FACT]** BF6 has a hidden config flag for scaling the ADS viewmodel with FOV: `GstRender.FieldOfViewScaleADS` in `PROFSAVE_profile`, reported set to 0 by default; users in the thread report mixed success changing it. (https://steamcommunity.com/app/2807960/discussions/0/591784592221230395/) This is a user report, not an EA statement.

**[FACT]** CoD MW2 exposes three weapon-FOV options (Default / Narrow / Wide) plus an ADS Field of View option (Independent / Affected). Narrow makes the gun bigger; Wide makes it smaller. (https://www.setup.gg/game/modern-warfare-2/best-fov ; https://www.gamepur.com/guides/how-to-adjust-fov-settings-in-call-of-duty-modern-warfare-2)

**[FACT]** BF6's inspect mode lets the player free-rotate the weapon with the mouse/right stick, including tilt and flip. (https://shacknews.com/article/146376/how-to-inspect-weapon-bf6 ; https://insider-gaming.com/battlefield-6-free-look-weapon-mechanic-appears-youtubers-wild)

**[FACT]** A long-standing critique of FPS viewmodels is that guns are often held "too close to the camera" or at a neutral angle that hides the gun's form; the same thread notes modern games use low ready, high ready, canting, sprint and tactical sprint poses. (https://www.resetera.com/threads/at-the-risk-of-turning-this-thread-into-gun-fetishism-first-person-shooters-have-a-cool-gun-bad-viewmodel-problem.1468174/)

**[FACT]** A gamedev anecdote: in a commercial PS2 game the first-person gun model was "about twelve meters long" and nowhere near the character's hands, because that is what looked right on screen. (https://gamedev.stackexchange.com/questions/55621/perfect-fps-camera-angle) This is the clearest statement that viewmodel geometry is presentation, not simulation.

**[INFERENCE]** The cross-title pattern is: world FOV is player-controlled; viewmodel FOV is fixed or separately controlled; the gun is authored at real-ish scale but placed for screen composition; and ADS aligns the sight, not the muzzle. BF6 and CoD both expose weapon-FOV presets precisely because the viewmodel is authored for one framing.

---

## 3. Per-class observations

### 3.1 Pistol

**Measured / quoted**

- **[FACT]** Hip framing across Hunt: Showdown, Delta Force and CS2: slide rear at x 62–70%, y 55–65%; muzzle at x 60–66%, y 52–57%; both hands visible with wrists rising from the bottom (x 58–80%, y 70–100%); thumbs-forward two-hand grip; "slight inward cant". (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Reference rig bore point: `(0.050, 0.220, -0.035)` m in their (right, forward, up) axes, rotation `(1, 1, 2)`°, matched to Hunt: Showdown and Delta Force pistol references. This is the furthest-forward grip of all classes (22 cm). (same)
- **[FACT]** Pistol ADS eye relief in that project is **0.5 m**; the support hand tucks about 1.5 cm lower and inboard at ADS, and both hands drop under the frame so the slide and sights stay clear. (same)
- **[FACT]** Visual pistol recoil: about **9°** (P226) and **13°** (M1911) flip at the hip, about half that aimed, plus wrist roll and a push back; every shot runs a **0.11 s** slide cycle (fast back, slower return), and the slide locks back on the last round. (same)
- **[FACT]** In CoD MW2019, "All handguns are held with a compressed ready stance except the revolver and the Desert Eagle which are held in a conventional stance." The Glock 21's idle is described as "low, centered, and slightly tilted"; adding a shoulder stock returns it to a conventional pose. (https://www.imfdb.org/wiki/Call_of_Duty:_Modern_Warfare_(2019))

**Interpretation**

- **[INFERENCE]** The pistol is the one class that is *not* a miniature rifle. It sits close and centred, with both arms doing the framing, and its sight radius is short, so the sight-line error from a bad ADS pose is much larger in angular terms.
- **[INFERENCE]** "Compressed ready" means the gun is pulled in near the chest with the muzzle slightly up and the elbows bent, not extended toward the target. It reads as a carry pose, not an aiming pose.
- **[GRIT]** Keep the pistol's hip pose more centred and higher than the long guns, give it the largest ADS eye relief, and let the support hand dominate the lower frame. A small inward cant (roll toward the centreline) is the reference look.

---

### 3.2 SMG

**Measured / quoted**

- **[FACT]** Hip framing: rear sight/optic at x 60–66%, y 52–60%; muzzle at x 56–60%, y 50–54%; the shorter silhouette means more of the support hand shows than with a rifle; support hand/forearm x 48–62%, y 62–80%; bore converges on the crosshair. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Reference rig bore point `(0.072, 0.180, -0.056)` m, roll 5° (their sign, top-left), with the note "SMG sights sit right over the grip, so the gun goes further out". (same)
- **[FACT]** CoD MW2019 treats calibers and classes as different weights; the animation team "assimilated that data", with an LMG "a little stiffer, not as flimsy as an [assault rifle]". (https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity)

**Interpretation**

- **[INFERENCE]** The SMG is the rifle pose with a shorter, lighter object: same sight picture, less stock on screen, more support hand, and faster ADS/reload. The visual identity comes from the hand placement, not from a different cant.
- **[GRIT]** Reuse the rifle hip pose with a slightly shorter forward offset and a faster ADS blend.

---

### 3.3 Assault rifle

**Measured / quoted**

- **[FACT]** Hip framing (Sandstorm, Insurgency, BF4, R6, Arma, Gray Zone): rear sight/optic x 60–68%, y 52–62%; front sight/muzzle x 55–63%, y 50–55%; gun silhouette occupies the right ~40% of the screen and is cut by the bottom-right corner; firing hand partly visible at bottom-right (x 70–100%, y 80–100%) or just off-screen; support glove/wrist under the handguard at x 45–65%, y 62–85%, forearm entering from the bottom edge; bore converges on the crosshair (muzzle within ~5% of centre). (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Reference rig bore point `(0.068, 0.144, -0.052)` m, rotation `(0, 0, 5)`° (top-left). (same)
- **[FACT]** Free FPS Template rifle idle: grip at 5.8 cm right, 14.4 cm forward, 9.8 cm down from the eye; gun parallel to the view axis with about 5° cant (top to the left); rear sight lands near (72%, 50%), front sight near (57%, 52%). ADS grip: 0 right, 9.6 forward, 9.9 down, gun exactly on axis. Support hand 4.6 cm left, 14.5 cm ahead of the grip. (same)
- **[FACT]** Template rifle animation amplitudes: idle breathing 0.32 cm / 0.5°; walk 0.44 cm / 0.5°; run/sprint carry 43° rotation / 7.3 cm; fire peak at frame 1 (33 ms) 1.8 cm / 2.7° at hip and 2.2 cm / 0.7° aimed, then a slow settle; reload rolls the gun up to 64°. (same)
- **[FACT]** Hipfire is a cone whose size depends on stance and movement; **viewkick** moves the camera (and therefore the point of aim), while **gunkick** moves the gun within the screen. Hipfire is affected by viewkick, not gunkick. (https://sym.gg/games/mw3/game-mechanics)
- **[FACT]** CoD MW2019 added an ADS reload: "if you reload, it stays on the target, so you can stay in the battle", where older CoDs moved the weapon off to the side. (https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity)
- **[FACT]** MW2019's "Active Idle" deliberately makes the gun lead and then travel behind the head when looking around, "so it's not bolted to the camera". (same)
- **[FACT]** In CS2, `viewmodel_offset_x` moves the weapon laterally, but "the stock shifts the most while the barrel stays nearly in place". (https://lis-skins.com/blog/nastrojka-ruk-v-cs-go/)

**Interpretation**

- **[INFERENCE]** The AR is the baseline every other class is described against. The stock is deliberately clipped by the bottom-right corner; the muzzle sits near the centre; the support forearm enters from the bottom edge rather than crossing the frame.
- **[INFERENCE]** Because the stock is the part that moves most under lateral offsets, hip aiming reads as rotating the whole gun about the muzzle area. That is why a small roll (≈5°) is enough to make the gun look "held" rather than "mounted".
- **[GRIT]** Treat the rifle as the default rig. Hip: ≈7 cm right, 5 cm down, 14 cm forward at the web; 5° roll top-left; muzzle near centre. ADS: sight axis on the camera axis, not the muzzle.

---

### 3.4 Shotgun

**Measured / quoted**

- **[FACT]** Hip framing: rib or bead at x 60–66%, y 55–60%; muzzle x 55–60%, y 50–54%; support hand on the pump at x 50–60%, y 62–78%; otherwise like the rifle. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Reference rig bore point `(0.068, 0.144, -0.054)` m, roll 5° (their sign). (same)
- **[FACT]** MW2019's pump shotgun is described by the animation director as visceral, with a fire, reach, pump and reload sequence intended to read as an operator who "works and sleeps with this weapon". (https://www.youtube.com/watch?v=qmRp58sePT4)

**Interpretation**

- **[INFERENCE]** The shotgun's sight line is a rib/bead, lower and less precise than rifle irons, so the gun can sit slightly flatter and lower. The pump hand is the readable element: it should be visible on the fore-end in hip and reload.
- **[GRIT]** Keep the bead near centre, put the support hand on the pump, and give the class the largest camera pitch kick with a slow pump-cycle recovery.

---

### 3.5 Sniper / marksman

**Measured / quoted**

- **[FACT]** Hip framing: scope body at x 62–85%, y 35–55% (Gray Zone, Sandstorm); barrel x 52–60%, y 48–53%; the long barrel reaches close to the crosshair; support hand further forward and smaller (x 50–60%, y 60–75%). (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Reference rig bore point `(0.070, 0.150, -0.058)` m, roll 4° (their sign). (same)
- **[FACT]** ADS conventions: a magnified scope ring spans 28–40% of screen width (Squad: 28%); a red dot/holo housing spans 10–20% (R6: 17%); irons place the rear aperture or notch 0.26–0.34 m from the eye. (same)
- **[FACT]** Real riflescope eye relief is about 8 cm; a VR project models 12 cm because a headset cannot get to 8. (https://github.com/dnehring/MEVR/blob/main/research/21-sights-and-scopes.md) Another project sizes the eyepiece so the lens fills about half the screen height, which works out to roughly 16° half-angle at a 75° setting. (https://github.com/LootJunkieAzza/NVForever/blob/main/docs/design/scope-3d-lens.md)
- **[FACT]** A Godot picture-in-picture scope shader exposes an "eyebox position" of 0.15 m with a tolerance, plus scope shadow that darkens as the eye leaves the box. (https://godotshaders.com/shader/3d-realistic-picture-in-picture-scope-with-eyebox-reticle-scope-shadow-and-fake-parallax)
- **[FACT]** s&box's M700 sniper: `ScopedFov = 20`, `ScopeSensitivity = 0.3`, hides the viewmodel after the ADS animation and renders a scope overlay instead. (https://sbox.game/facepunch/sandbox/source?file=Weapons%2FSniper%2FSniperWeapon.cs)
- **[FACT]** MW2019 gives scopes a slight magnification even at the hip, and the highest scopes use a separate rendering path. (https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity)

**Interpretation**

- **[INFERENCE]** The sniper is two presentations: a long hip model whose barrel nearly reaches the crosshair, and a scoped view that is effectively a different camera. The viewmodel should be hidden or heavily faded once the scope is up.
- **[INFERENCE]** Eye relief is a *game feel* dial, not a physical constant: 8 cm is realistic, 12–28 cm is what games use to keep the optic readable and avoid near-plane clipping.
- **[GRIT]** Use a PiP scope camera with an eyebox/scope-shadow shader, hide the gun at full scope, and keep the hip pose long and low with the scope body occupying the upper-right.

---

### 3.6 Bow

This is the class where "ours is reportedly backwards" matters, so the facts are separated carefully.

**Measured / quoted**

- **[FACT]** Handedness: "A right-hand bow is actually held in the LEFT hand and drawn back with the right hand. Likewise, a left-hand bow is held in the RIGHT hand and drawn back with the left hand. The drawing hand is the factor that dictates whether a bow is right-handed or left-handed." (https://shakespearearchery.blogspot.com/p/blog-page_24.html)
- **[FACT]** For a right-handed bow the sight and arrow rest sit on the **left** side of the riser; for a left-handed bow they sit on the right. (https://www.deerhuntingguide.net/right-or-left-handed-bow.html)
- **[FACT]** A bow strung backwards curves the limbs the wrong way and can make a right-handed bow look left-handed; it is a common mistake and is unsafe to draw. (https://shakespearearchery.blogspot.com/p/blog-page_24.html)
- **[FACT]** A game forum thread documents exactly the "backwards" complaint: the character is right-handed but holds the bow in the right hand and pulls the string with the left. Another archer replies that a bow held in the left hand and drawn with the right is typically canted with the **top limb to the right**, while a bow held in the right hand and drawn with the left is canted to the left. A third poster argues the original is fine because handedness should follow eye dominance. (https://www.vintagestory.at/forums/topic/11509-the-character-is-holding-the-bow-wrong)
- **[FACT]** The same thread contains disagreement: one archer says a left-handed player holds the bow in the left hand and tilts the top to the left, "the arm you're holding it with". The community mod that followed moves the bow to the left hand because the character is right-handed. (https://mods.vintagestory.at/correctedbowanimation)
- **[FACT]** Apex Legends' Bocek: "Your character will tilt the bow vertically to indicate it is fully drawn." (https://primagames.com/featured/apex-legends-bocek-guide)
- **[FACT]** A frame-by-frame Rust bow reference is described as: "low sideways carry, a raised right-canted aim with the left arm extended, the string hand drawn toward the face, then release and recovery toward the next arrow." (https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md) The same study notes "Left arm and canted bow leave the target line open." (https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md)
- **[FACT]** Standard archery form: anchor under the jaw beside the chin, draw the string at least ~35 cm, keep the draw hand on the string, and let the loose snap. The bow arm stays long (elbow bend under ~25°) and the bow rolls about its stave so the string faces the anchor. (https://github.com/MengTo/Skills/blob/main/agent-skills/game-combat/game-dev-combat-animation/references/rules.md)

**Interpretation**

- **[INFERENCE]** "Backwards" in a game bow usually means one of five things, in order of likelihood:
  1. **Hands swapped** for the character's handedness: bow in the right hand, string drawn with the left (the Vintage Story complaint).
  2. **String on the wrong side of the riser**, i.e. the bow is strung backwards, so the limbs curve away from the archer and the string sits on the far side.
  3. **Arrow rest on the wrong side**: for a right-handed archer the arrow should sit on the left side of the riser.
  4. **Draw hand goes to the shoulder or ear instead of the jaw**, which reads as pulling the bow apart rather than drawing it.
  5. **Bow canted the wrong way**: top limb tilted away from the draw hand, so the string plane does not face the anchor.
- **[INFERENCE]** The cleanest rule set for a right-handed first-person archer is: left hand grips the bow, right hand draws; arrow on the left of the riser; bow canted top-toward-the-draw-side (right) at full draw; string hand anchors under the jaw; the arrow shaft points at the crosshair.
- **[GRIT]** Build the bow from these rules and add a debug view that draws (a) the string plane, (b) the arrow axis and (c) the anchor point. If any of the five failure modes above is present, it will show immediately.

---

### 3.7 Melee axe / hatchet

**Measured / quoted**

- **[FACT]** Rust axe carry, from a 10,462-frame frame-by-frame study: one right hand supports the lower handle; the broad head is high/right of the central traversal view; small pitch/yaw changes alter the background much more than the settled grip. (https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md)
- **[FACT]** Rust chop stroke, same study: the head exits high/right, the forearm crosses, the head travels into the trunk; at contact the handle is nearly vertical; the head recoils up/right and leaves the centre clear during recovery. Visible impact spacing is about **0.93 s**. The motion is "fast travel and a slower return; it is not a constant-speed pendulum." (same)
- **[FACT]** Traversal carry differs from the working stance: the tool drops low and substantially clears the forward view. (same)
- **[FACT]** In another project's accepted hatchet rig, first-person placement is position `(-0.04, -0.14, -0.25)` m and rotation `(25, 0, 0)`° in camera axes (+X right, +Y up, −Z forward); the metal hatchet's data value is a **0.28 s** strike, and the source clip's contact is around 0.1667 s of a 0.43 s cycle. (https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md)
- **[FACT]** s&box first-person weapon tags include `melee_swing`, `melee_hit` (the actual contact time at screen centre) and `melee_plant` (freeze the viewmodel relative to the view and soft-clamp look to ±10°). Its camera bone animation is automatically weakened by 50% while moving. (https://sbox.game/dev/doc/first-person-weapons)

**Interpretation**

- **[INFERENCE]** An axe is read almost entirely by its silhouette: the head must be the brightest, most identifiable shape, and the handle must connect it to the hand without crossing the face. The Rust study's key insight is that the swing is a fast inward travel followed by a slower recovery, not a uniform arc.
- **[GRIT]** Contact should occur near screen centre with the handle near vertical. Recovery should move the head up/right and out of the central aiming box. Keep the carry pose low enough that the head does not block the crosshair.

---

### 3.8 Pickaxe

**Measured / quoted**

- **[FACT]** Rust's first-person tool models are client-side: "the stone hatchet along with the pickaxe appear as a metal hatchet when held and viewed by another player... the developers never animated tools individually." (https://rust.fandom.com/wiki/Stone_Hatchet_(Legacy))
- **[FACT]** A commercial first-person pickaxe animation pack is "46 animations, all hand keyed on the Unreal Epic Skeleton", with the camera attached to the head bone so the head animation carries camera shakes, and the reference model attached to the left hand. (https://www.fab.com/listings/1e53b0bf-ce80-4d79-b954-15e7bd9a3885)
- **[FACT]** The same Hatchet rig numbers above apply to the pickaxe family in that project: they were repaired together as a six-tool set with separate carry and wind-up/contact/recovery poses. (https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md)

**Interpretation**

- **[INFERENCE]** A pickaxe differs from an axe mainly in the head: the spike is long and perpendicular to the handle, so it reads as a line rather than a wedge. At carry, the spike should point forward/up, not across the body. At contact, the spike axis should lie in the swing plane and point at the impact point.
- **[GRIT]** Use the axe rig as the base, reduce the pitch, and rotate the head so the spike leads the arc. Judge the strike by whether the spike tip, the impact effect and the target all agree spatially.

---

### 3.9 Knife

**Measured / quoted**

- **[FACT]** Counter-Strike's knife has a fast low-damage primary attack and a slow high-damage secondary. In CS:GO the primary thrust with the tip and the secondary was a backhand stab; in CS: Source the slash and stab animations were switched. (https://counterstrike.fandom.com/wiki/Knife)
- **[FACT]** CS2 has 19 knife models with distinct draw, inspect and attack animations; many share animation rigs. (https://critfeed.com/cs2-knife-animations)
- **[FACT]** Bungie's GDC 2015 first-person animation talk includes a dedicated chapter on animating the knife melee (chapter marker 19:26). (https://www.youtube.com/watch?v=CXFLu8cityA)
- **[FACT]** Overwatch's GDC talk notes that melee actions are deliberately exaggerated, to the point where a punch visibly stretches like rubber. (https://www.4gamer.net/games/280/G028066/20170228101/)

**Interpretation**

- **[INFERENCE]** A knife is the shortest readable arc in the game, so it is mostly wrist and forearm: a slash is a diagonal inward sweep across the centre, and a stab is a forward thrust along the view axis. The hand should stay below the crosshair so the blade crosses it at contact.
- **[GRIT]** Give the knife two attacks with distinct silhouettes (slash and stab), contact at screen centre, and a quick recovery. Do not reuse the axe's overhead arc.

---

## 4. Hip-fire vs ADS posture, sight line and eye relief

**FACT:** ADS in the measured AAA references puts the sight axis exactly at screen centre, computed per optic. The muzzle is *not* at screen centre: it sits below the sight line by the sight height. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)

**FACT:** In a documented three.js-style UE project, ADS is solved so the weapon's sight frame lands on the camera axis: `S_m * ADS = Target` where `Target` is `(EyeRelief, 0, 0)` in camera space. The sight frame convention is `+X` down the sight line, `+Z` up, origin at the rear sight. Eye relief is 28 cm there, clamped so it stays beyond the near clip. (https://github.com/JakeeUp/carnage/blob/main/Docs/Systems/ADS.md)

**FACT:** The same project cancels arm animation at full ADS and supplies motion procedurally: "with the full alpha, arms animation (idle breathing, fire montage) is cancelled at the sight. Procedural kick and sway supply the motion instead." (same)

**FACT:** Tarkov currently functions as a high-ready posture; high ready keeps the weapon raised for an instant shot, low ready relaxes it to save stamina at a slower reaction. Low ready is confirmed as planned but not live. (https://allthings.how/escape-from-tarkov-ready-stances-high-ready-and-low-ready-explained/) Tarkov also has a real shoulder transition with a shifting stance and hitbox, unlike CS2's purely cosmetic mirror. (https://techarthub.com/ambidexterity-in-tactical-shooters/)

**FACT:** Reported Tarkov bug: when FOV changes, the viewmodel gun and the barrel laser diverge, which produces a gap between red dot and laser. The author's diagnosis is that the viewmodel and the world are using inconsistent FOV/projection. (https://www.reddit.com/r/EscapefromTarkov/comments/clligd/more_information_on_weapons_not_firing_where_they/)

**Interpretation**

- **[INFERENCE]** "Cheek weld" does not exist in a first-person viewmodel: the camera is the eye, so there is no head-to-stock contact to show. What reads as cheek weld is the *stock passing under and to the right of the camera*, plus the rear sight sitting at the right eye relief.
- **[INFERENCE]** Eye-relief conventions worth separating:
  - iron sights: 0.26–0.34 m (measured AAA reference set);
  - pistol: ~0.5 m in one project, effectively "arm's length";
  - red dot/holo: whatever keeps the housing 10–20% of screen width;
  - magnified scope: a virtual 12–28 cm with an eyebox and scope shadow.
- **[GRIT]** Solve ADS from the sight point and sight direction. If the viewmodel FOV and world FOV can change independently, make sure the sight solve runs in the same space as the viewmodel projection, or the Tarkov FOV bug will reappear.

---

## 5. Recoil handling

**FACT:** Recoil is split conceptually into **viewkick** (moves the camera and therefore the point of aim) and **gunkick** (moves the gun within the screen without changing the aim). Hipfire is affected by viewkick, not gunkick. (https://sym.gg/games/mw3/game-mechanics)

**FACT:** In the carnage ADS project, recoil has three channels: aim recoil (rotates control rotation and recovers the part the player did not pull down), view punch (camera-only spring, k=65, c=9, never changes aim), and viewmodel kick (velocity impulses on a positional spring k=350 and a rotational spring k=180; in ADS the kick pivots about the sight). At the hip the viewmodel follows the punch; in ADS the follow drops to zero so the sight keeps showing true aim while the view kicks around it. (https://github.com/JakeeUp/carnage/blob/main/Docs/Systems/ADS.md)

**FACT:** The rifle template's fire peak is 1.8 cm / 2.7° at the hip and 2.2 cm / 0.7° aimed, then a slow settle. Pistol flip is 9–13° at the hip and about half aimed. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)

**FACT:** MW2019 gives different classes different weight: an LMG is "a little stiffer, not as flimsy as an [assault rifle]". (https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity)

**Interpretation**

- **[INFERENCE]** Per-class recoil ordering, from lightest to heaviest viewmodel motion: SMG ≈ AR < pistol (fast flip, small mass) < shotgun (large pitch, slow cycle) < sniper (single huge pitch, bolt cycle). Melee has no recoil; it has a contact stop.
- **[INFERENCE]** The important split is not "camera vs gun" but "aim vs presentation". Aim recoil must recover exactly to the pre-shot aim (or to where the player pulled it). Viewmodel kick can be under-damped and overshoot because it never affects where bullets go.
- **[GRIT]** Use a camera spring for aim punch, a separate under-damped spring for the gun, and scale the gun kick down at ADS while pivoting it about the sight.

---

## 6. What "held parallel to the body" means for melee tools

**[INFERENCE]** "Body-parallel" means the tool's long axis (the handle) lies in a plane parallel to the body's midsagittal plane, not across the chest. In practice, with the tool in the right hand:

- the handle runs along the forearm line, from the little-finger side of the fist back toward the elbow, so it foreshortens and exits the lower-right of frame;
- the head sits above and forward of the fist, just right of the screen centre;
- the tool's working plane (the plane the blade/spike sweeps through) is the sagittal/parasagittal plane, so the swing is an overhead or diagonal chop, not a horizontal cross-body swipe;
- the wrist does not twist the tool independently of the hand: the hand, wrist, forearm and tool read as one assembly.

This matches the Rust observation that one right hand supports the lower handle with the broad head high/right, and that at contact the handle is nearly vertical. (https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md)

For a pickaxe, the same rule applies to the handle; the spike is perpendicular to it, so "parallel to the body" means the handle is parallel and the spike points forward along the view direction at carry, then rotates into the swing plane.

---

## 7. Reference spec tables

### 7.1 Firearms and bow

Values in the first five rows are converted from the measured AAA reference set (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md) into this document's camera space and sign convention. They are **[FACT]-derived placements of the bore point above the web**, not full weapon transforms. Note that the source's *position* tuple is in camera axes (right, forward, up) while its *rotation* tuple is in gun-local glTF axes (pitch x, yaw y, roll z); only the roll has been converted here, so pitch/yaw signs are not reliable across conventions. Bow and melee rows are **[INFERENCE]** unless noted.

| Class | Hip offset x,y,z (m) | Hip rotation pitch,yaw,roll (deg) | ADS posture | Sight / eye relief | Muzzle placement | Status |
|---|---|---|---|---|---|---|
| Pistol | (0.050, -0.035, -0.220) | (~1, ~1, -2) | Compressed ready at hip; at ADS both hands drop under the frame, support hand tucks 1.5 cm lower/inboard | Short sight radius; 0.5 m eye relief in the reference project; sight axis on screen centre | x 60–66%, y 52–57% at hip | [FACT]-derived position; rotation signs source-specific |
| SMG | (0.072, -0.056, -0.180) | (0, 0, -5) | Rifle-like; faster blend; more support hand visible | Same as rifle | x 56–60%, y 50–54% | [FACT]-derived |
| Assault rifle | (0.068, -0.052, -0.144) | (0, 0, -5) | Sight line on axis at full ADS; ADS reload stays on target | Irons 0.26–0.34 m from eye; red dot housing 10–20% screen width | x 55–63%, y 50–55%; bore within ~5% of centre | [FACT]-derived |
| Shotgun | (0.068, -0.054, -0.144) | (0, 0, -5) | Rib/bead sight line; support hand on pump | Bead lower than irons | x 55–60%, y 50–54% | [FACT]-derived |
| Sniper | (0.070, -0.058, -0.150) | (0, 0, -4) | Hide/fade gun at full scope; PiP scope with eyebox | Scope ring 28–40% screen width; virtual 12–28 cm eye relief | Barrel x 52–60%, y 48–53% | [FACT]-derived |
| Bow (right-handed) | Carry ≈ (-0.12, -0.18, -0.30); aim ≈ (-0.08, -0.04, -0.35) | Carry roll ≈ +40; aim roll ≈ +20 (top to the draw side) | No sight line: arrow shaft is the aim reference; string hand anchors under jaw | Anchor under jaw; draw ≥35 cm; arrow rest left of riser | Arrow tip at screen centre at full draw | [INFERENCE]; orientation rules are [FACT] |

**Bow orientation rules [FACT]:** left hand holds the bow, right hand draws (right-handed archer); arrow rest on the left of the riser; the bow is canted with the top toward the draw side at aim; the string hand comes to the face, not the shoulder. (https://shakespearearchery.blogspot.com/p/blog-page_24.html ; https://www.deerhuntingguide.net/right-or-left-handed-bow.html ; https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md)

### 7.2 Melee tools

| Tool | Hold / hip offset | Rotation | Body-parallel meaning | Swing arc | Timing |
|---|---|---|---|---|---|
| Axe / hatchet | Right hand on lower handle; documented rig `(-0.04, -0.14, -0.25)` m | `(25, 0, 0)`° documented | Handle along forearm; head high/right; tool plane sagittal | High-right → down-left through centre; handle near vertical at contact; recover up/right | Strike 0.28 s data value; contact ≈0.17 s of 0.43 s cycle; visible impacts ≈0.93 s apart |
| Pickaxe | Same family as axe; slightly smaller pitch | ≈(15–20, 0, 0)° recommended | Handle along forearm; spike forward at carry, in swing plane at contact | Overhead chop; spike leads; contact at centre | Same family as axe; [INFERENCE] |
| Knife | Right hand, close to camera; ≈(0.06, -0.08, -0.20) m recommended | ≈(0, 0, -20)° recommended (blade inward) | Blade along forearm, edge outward; hand below crosshair | Slash: diagonal inward sweep; stab: forward thrust along view axis | Short, wrist-led; contact at centre; [INFERENCE] from CS2 slash/stab |

Axe and pickaxe numbers are [FACT] from https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md and https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md. Knife arc direction is [INFERENCE]; the slash/stab distinction is [FACT] from https://counterstrike.fandom.com/wiki/Knife.

---

## 8. Per-title summary of what is actually documented

### Battlefield 6

- **[FACT]** Separate Weapon FOV setting (Narrow/Wide), EA recommends Wide. (https://help.ea.com/en/articles/battlefield/battlefield-6/pc-and-controller-settings-guide/)
- **[FACT]** Hidden `GstRender.FieldOfViewScaleADS` config flag; mixed user reports. (https://steamcommunity.com/app/2807960/discussions/0/591784592221230395/)
- **[FACT]** Free-look weapon inspect. (https://shacknews.com/article/146376/how-to-inspect-weapon-bf6)
- **[FACT]** BF6 screenshots are part of the measured AAA framing reference set, but the published class rows aggregate BF6 with BF4/2042 and other titles, so no BF6-only per-class numbers are public in that document. (https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md)
- **[FACT]** Community weapon showcases exist as video, e.g. "BF6 all 44 updated weapons showcase". (https://www.reddit.com/r/Battlefield/comments/1nhgw13/bf6_all_44_updated_weapons_showcase/)

### Call of Duty: Modern Warfare

- **[FACT]** Hand-keyed first-person animation, no mocap; separate tactical and empty reloads; ADS reload; Active Idle; class-dependent weight; slight scope magnification at hip. (https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity ; https://www.youtube.com/watch?v=qmRp58sePT4)
- **[FACT]** Pistols use compressed ready except revolver/Desert Eagle. (https://www.imfdb.org/wiki/Call_of_Duty:_Modern_Warfare_(2019))
- **[FACT]** MW2 adds Weapon FOV (Default/Narrow/Wide) and ADS FOV (Independent/Affected). (https://www.setup.gg/game/modern-warfare-2/best-fov)
- **[FACT]** Viewkick/gunkick definitions. (https://sym.gg/games/mw3/game-mechanics)

### Escape from Tarkov

- **[FACT]** Current stance reads as high ready; low ready is planned. (https://allthings.how/escape-from-tarkov-ready-stances-high-ready-and-low-ready-explained/)
- **[FACT]** Real shoulder transition with stance/hitbox shift. (https://techarthub.com/ambidexterity-in-tactical-shooters/)
- **[FACT]** Reported viewmodel/world FOV mismatch producing red-dot/laser divergence. (https://www.reddit.com/r/EscapefromTarkov/comments/clligd/more_information_on_weapons_not_firing_where_they/)

### Rust

- **[FACT]** First-person tool models are client-side and can differ from what other players see. (https://rust.fandom.com/wiki/Stone_Hatchet_(Legacy))
- **[FACT]** Frame-by-frame axe and bow presentation, quoted in §3.6 and §3.7. (https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md)

### Apex Legends

- **[FACT]** FOV slider 70–110, no viewmodel position controls; players request them. (https://apexlegends.wiki.gg/wiki/Settings ; https://forums.ea.com/discussions/apex-legends-feedback-en/quality-of-life-settings-viewmodel-fov/8680791)
- **[FACT]** Players observe the weapon does not scale with FOV. (https://forums.ea.com/discussions/apex-legends-feedback-en/viewmodels-should-scale-with-fov/8540723)
- **[FACT]** Bocek tilts the bow vertically at full draw. (https://primagames.com/featured/apex-legends-bocek-guide)

### Valorant

- **[FACT]** Fixed 103° FOV; no viewmodel position setting; left/right handedness is the only viewmodel option. (https://earlygame.com/valorant/valorant-how-to-change-fov ; https://asapguide.com/how-to-unlock-and-obtain-the-left-handed-gun-viewmodel-in-valorant)

### CS2

- **[FACT]** `viewmodel_fov` 60–68 tracked, offsets x/y/z, Desktop/Classic presets, handedness. (https://bo5.gg/blog/best-cs2-viewmodel/)
- **[FACT]** Lateral offset moves the stock most, the barrel least. (https://lis-skins.com/blog/nastrojka-ruk-v-cs-go/)
- **[FACT]** Knife primary slash, secondary stab; animation families shared across models. (https://counterstrike.fandom.com/wiki/Knife ; https://critfeed.com/cs2-knife-animations)

---

## 9. Coverage notes

Attempted but not usable, recorded rather than guessed:

- **YouTube gameplay footage and frame breakdowns:** the YouTube pages were searchable and their descriptions/transcripts sometimes indexed, but I could not watch video. All video-derived claims above come from text descriptions, transcripts or third-party frame studies, not from my own viewing.
- **Steam screenshots / screenshot galleries:** images are downloads, and this task forbids downloading. Class framing numbers therefore come from the published text measurements of a source that did view them (cktang88), not from my own pixel measurements.
- **s&box first-person weapons documentation** (https://sbox.game/dev/doc/first-person-weapons): returned HTTP 404 on direct fetch. The melee tag and camera-bone details quoted in §3.7 come from the search index excerpt and are marked accordingly.
- **GDC Vault talks** (Destiny first-person animation, Battlefield 1 weapon handling, Overwatch first-person animation): the vault pages are gated; only summaries, the public GDC YouTube video and third-party write-ups were available.
- **Reddit threads:** some pages returned only the opening post and a subset of comments. Where a comment is quoted, it is the portion that was visible.
- **BF6 per-class viewmodel measurements:** no public per-class numeric breakdown was found. BF6 information is settings-level plus its inclusion in the measured reference set. This is a real gap, not an omission.

---

## 10. Source index

| Source | What it is | Used for |
|---|---|---|
| https://github.com/cktang88/3d-fps/blob/main/docs/FP_FRAMING.md | Measured AAA screenshot framing + rig contract | Per-class screen positions, bore points, eye relief, recoil amplitudes |
| https://github.com/JakeeUp/carnage/blob/main/Docs/Systems/ADS.md | ADS/recoil implementation doc | Sight-frame solve, eye relief, recoil channels |
| https://developer.valvesoftware.com/wiki/Viewmodel | Valve developer docs | 54° viewmodel FOV, world 75° |
| https://developer.valvesoftware.com/wiki/Viewmodels_in_XSI | Valve tutorial | Dual-FOV camera setup |
| https://sahildhanju.com/posts/render-first-person-fov | UE technical blog | Why viewmodel FOV is separate |
| https://help.ea.com/en/articles/battlefield/battlefield-6/pc-and-controller-settings-guide/ | EA help | BF6 FOV settings |
| https://linnetshowto.com/how-to-adjust-weapon-field-of-view-battlefield-6/ | Guide | BF6 Weapon FOV Narrow/Wide |
| https://steamcommunity.com/app/2807960/discussions/0/591784592221230395/ | Steam discussion | BF6 hidden ADS viewmodel scale flag |
| https://shacknews.com/article/146376/how-to-inspect-weapon-bf6 | Article | BF6 free-look inspect |
| https://blog.activision.com/call-of-duty/2019-07/Modern-Warfare-Initial-Intel-Detailing-Advancements-in-Animation-and-Authenticity | Activision blog | MW2019 animation philosophy, ADS reload, Active Idle, class weight |
| https://www.imfdb.org/wiki/Call_of_Duty:_Modern_Warfare_(2019) | IMFDB | MW2019 pistol compressed ready, details |
| https://www.setup.gg/game/modern-warfare-2/best-fov | Guide | MW2 Weapon FOV / ADS FOV options |
| https://sym.gg/games/mw3/game-mechanics | Stats site | Viewkick vs gunkick |
| https://allthings.how/escape-from-tarkov-ready-stances-high-ready-and-low-ready-explained/ | Guide | Tarkov high/low ready |
| https://techarthub.com/ambidexterity-in-tactical-shooters/ | Article | Tarkov shoulder transition, CS2 cosmetic mirror |
| https://rust.fandom.com/wiki/Stone_Hatchet_(Legacy) | Rust wiki | Client-side first-person tool models |
| https://github.com/uruskan/Hollow-Universe/blob/main/docs/REFERENCE_STUDY_TOOLS_WORLD.md | Frame-by-frame study | Rust axe carry/chop, bow presentation |
| https://github.com/uruskan/Hollow-Universe/blob/main/docs/HELD_ITEMS.md | Dev doc | Bow sequence, hatchet rig numbers |
| https://shakespearearchery.blogspot.com/p/blog-page_24.html | Archery reference | Bow handedness, backward stringing |
| https://www.deerhuntingguide.net/right-or-left-handed-bow.html | Archery reference | Arrow rest side |
| https://www.vintagestory.at/forums/topic/11509-the-character-is-holding-the-bow-wrong | Game forum | "Backwards bow" complaint, cant disagreement |
| https://primagames.com/featured/apex-legends-bocek-guide | Guide | Bocek vertical tilt at full draw |
| https://counterstrike.fandom.com/wiki/Knife | CS wiki | Slash/stab, animation history |
| https://critfeed.com/cs2-knife-animations | Article | CS2 knife animation families |
| https://bo5.gg/blog/best-cs2-viewmodel/ | Guide | CS2 viewmodel commands and ranges |
| https://lis-skins.com/blog/nastrojka-ruk-v-cs-go/ | Guide | CS2 offset behaviour (stock moves most) |
| https://apexlegends.wiki.gg/wiki/Settings | Wiki | Apex FOV range |
| https://forums.ea.com/discussions/apex-legends-feedback-en/viewmodels-should-scale-with-fov/8540723 | EA forum | Apex viewmodel does not scale with FOV |
| https://forums.ea.com/discussions/apex-legends-feedback-en/quality-of-life-settings-viewmodel-fov/8680791 | EA forum | Apex viewmodel customization requests |
| https://earlygame.com/valorant/valorant-how-to-change-fov | Article | Valorant fixed FOV |
| https://asapguide.com/how-to-unlock-and-obtain-the-left-handed-gun-viewmodel-in-valorant | Guide | Valorant handedness only |
| https://www.wolfire.com/blog/2013/04/GDC13-Summary-Animation-Bootcamp-Part-5-6 | GDC summary | Golden-ratio staging, first-person philosophy |
| https://media.gdcvault.com/gdc2013/slides/822362Duffin_Ryan_Giving%20Purpose%20To.pdf | GDC slides | First-person animation principles |
| https://www.youtube.com/watch?v=CXFLu8cityA | GDC talk | Destiny first-person animation, knife melee chapter |
| https://www.4gamer.net/games/280/G028066/20170228101/ | GDC write-up | Overwatch first-person/melee exaggeration |
| https://www.invenglobal.com/articles/1187/how-overwatchs-first-person-animation-breathed-life-into-heroes | GDC write-up | Overwatch visibility constraints |
| https://www.fab.com/listings/1e53b0bf-ce80-4d79-b954-15e7bd9a3885 | Asset listing | First-person pickaxe animation conventions |
| https://github.com/dnehring/MEVR/blob/main/research/21-sights-and-scopes.md | Research doc | Real vs virtual scope eye relief |
| https://github.com/LootJunkieAzza/NVForever/blob/main/docs/design/scope-3d-lens.md | Design doc | Scope eyepiece sizing |
| https://godotshaders.com/shader/3d-realistic-picture-in-picture-scope-with-eyebox-reticle-scope-shadow-and-fake-parallax | Shader | Eyebox/scope shadow parameters |
| https://sbox.game/facepunch/sandbox/source?file=Weapons%2FSniper%2FSniperWeapon.cs | Engine source | Scoped FOV, viewmodel hiding |
| https://gamedev.stackexchange.com/questions/55621/perfect-fps-camera-angle | Q&A | "12-metre gun" presentation anecdote |
| https://www.resetera.com/threads/at-the-risk-of-turning-this-thread-into-gun-fetishism-first-person-shooters-have-a-cool-gun-bad-viewmodel-problem.1468174/ | Forum | Viewmodel-too-close critique |
