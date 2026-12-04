# Second-reviewer pass: v0.26 - v0.32 (ec1bdd1..0817f3c)

Reviewed by the FPS viewmodel research scout. Batteries were green but do not
test the conventions below.

## Blockers

1. **v0.32 headshot line is chest, not shoulder; x2 is flat across classes.**
   `CreatureRef.y` is the body centre and `radius` the hit radius, so
   `y + radius*0.3` is ~0.14 m above centre on a 1.3 m sheep, well below the
   head. Flat x2 also contradicts `viewmodel-research` S10 (AR 1.5, SMG 1.4,
   sniper 2.0, pistol 1.3). Use a head sphere/height fraction and a per-class
   multiplier.

2. **v0.27/v0.28 spear is a chop, not a thrust; knife is a slash, not a stab.**
   Both arcs only rotate `rightArm.x/z`; the spear contact is x -0.25 (downward)
   with no forward extension. The `aaa` report says the spear thrusts along the
   view axis and the knife is a thrust/stab. Add an arm-extension/position
   channel for the spear and a forward knife key.

3. **v0.31 + v0.26 reload does not cancel ADS/scope.** `adsTarget` in
   `Weapon.update` ignores `reloading`, so at full ADS the scope overlay stays
   up while `RELOAD_ARC` swings the root. `viewmodel-research` S9 says cancel
   ADS during reload.

4. **v0.29 tool sway is layered on top of the contact frame.** The commit's own
   `tool-sway-test` reports 0.116 m fireaxe sway vs 0.004 m rifle. At contact
   the tool can be ~11 cm off the crosshair while the hit is crosshair-raycast.
   Damp sway near `contactTime` or apply it before the arc. The bow also gets
   different sway on the left (x,z) and right (x,y,z) arms, which can desync
   string and draw hand.

5. **v0.26 scope is an overlay mask, not PiP, and the transition shows a ghost
   gun.** The lens is transparent over the same zoomed world (no second world
   render); the gun fade starts at ads 0.45 while `solveAdsPos` is only exact at
   ads 1, so from 0.45-0.9 the gun is partly visible through the lens. Fade the
   gun earlier or keep the lens opaque during the transition. `scopeEye` is
   sway state, not an eye offset; there is no eyebox tolerance/parallax.

6. **v0.30 all four hatchet/pickaxe variants at -1.57 is only correct if their
   GLB local frames match.** No automated forward-orientation assertion exists;
   `hatchet-roll-probe` is manual. Add a numeric check (e.g.
   dot(headDir, cameraForward) > 0.9) to the suite and quote the probe values.

## High

7. **v0.32 falloff ranges too long.** Full damage to 40% of range gives pistol
   48 m, rifle 100 m, sniper 160 m, shotgun 24 m; S10 suggests pistol 15-40,
   rifle 30-65, sniper 80-150, shotgun 8-25. Shorten the range stats or move the
   falloff start. Falloff also applies to objects/placed; if ranged harvesting
   should not weaken, gate it to creatures.

8. **v0.27 per-tool arcs:** pickaxe is more lateral than hatchet (z 0.4 vs
   0.25), contrary to the sagittal spike rule; katana is a generic diagonal, not
   horizontal; sledge contact 0.58 is late vs the ~40% guidance (heavy sledge
   may justify it). Render-check the spike and blade at contact.

9. **v0.31 clip damping:** shotgun 0.35 / sniper 0.15 suppresses the hand
   animation that pumps/charges; the root pose is not a hand animation. The
   rifle curve has no charge beat (mag out 0.42, mag in 0.62, recover 0.85) and
   mag-in is 0.1 before the 0.72 ammo transfer. `playReload` sets
   `fireAction.time = 0`, snapping a mid-fire clip to frame 0; blend instead.

10. **v0.28 `prevSwing` is not reset on swing start or weapon swap.** A swap
    mid-swing can leave `prevSwing > contactTime`, so the next hit fires late or
    not at all. Reset on swingT 0 -> >0 and on `Weapon.set`.

11. **v0.26 `applyVmFade` mutates material instances.** Verify no world or
    inventory mesh shares viewmodel materials; toggling `transparent` may need
    `needsUpdate`.

## Nice-to-haves
- v0.29: document why the tool is 29x the rifle sway; if intentional, fine.
- v0.30: commit the probe output, not just screenshots.
- v0.28: `arcAtContact` silently clamps if `contactTime` is outside the
  neighbouring keys; assert or test.
- v0.32: `pendingEdge` fires after trigger release; decide if intended. Stagger
  is not reset on weapon swap.

## Defensible
- v0.29 fixed substeps + angular bob address the v0.23 findings.
- v0.28's single-source-of-truth design (`items.ts contactTime` -> clamped
  getter -> `arcAtContact`) is right; current values match the arc keys.
- v0.32's falloff formula (1.0 -> 0.4 linear from 40% to 100%) is a clean
  standard curve; the range inputs are the issue.
- v0.26 lens radius 0.34 screen-height (~38% width at 16:9) is inside the 28-40%
  reference and the shader aspect handling is correct.
- v0.31's per-class keyframe architecture and camera-space premultiply are the
  right approach; the clip-weight/mag-beat details are the issue.
