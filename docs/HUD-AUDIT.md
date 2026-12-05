# HUD & UI audit (baseline v0.61)

Files audited: `index.html` (all HUD/menu CSS inline), `src/ui/Hud.ts`,
`src/ui/Menus.ts`, `src/game/icons.ts`, `src/game/Interact.ts` (placement
ghost). Baseline screenshots: `/tmp/opencode/grit-ui/before-*.png`.

## Summary

The layout is sound and already Rust-inspired, but the surface language is
web: system-font fallback, rounded cards, flat fills, default buttons, emoji
fallbacks and a debug-box placement ghost. Nothing here needs a rewrite of the
information architecture; it needs a consistent instrument-panel vocabulary.

## index.html / CSS

| Element | Current | Reads as web because | Game treatment |
|---|---|---|---|
| Global type | Google Fonts `<link>` + `'Segoe UI', system-ui` | Network font, browser stack | Self-host Rajdhani woff2, display fallback stack, `font-display: swap` |
| Hotbar `.slot` | 48px, `border-radius: 2px`, flat 42% black | Plain bordered divs, no depth | Cut-corner plate, inset shadow, index numeral, selected notch + glow, item-name strip |
| Vitals `.ci-row` | 170x19 rounded bars, icon inside | Generic progress bars | Segmented instrument gauges, micro-label, icon medallion, danger pulse |
| HP `#ci-hp` | heart glyph `♥` + number | Emoji/glyph | SVG heart stencil + big numeral + "VITALS" micro-label |
| Compass `#compass` | solid grey gradient band, plain ticks | Generic strip | Faded-edge ruler, cardinal emphasis, bearing readout, needle |
| Ammo `#ammo` | plain text stack | Web type | Instrument plate with "MAG"/"RES" labels, big tabular number |
| Target `#target` | rounded 2px pill | Tooltip | Bracket-framed readout with HP pips |
| Toasts `.toast` | 2px radius, left border | Notification chip | Angular plate, rarity edge + corner tick, slide-in |
| Damage `#dmg-flash` | radial red gradient | Simple overlay | Layered vignette + edge scratches, quick double pulse |
| Crosshair | 4 lines + dot | Fine (Rust-like) | Add spread/hit/blocked states, hit marker |
| `#menu-craft` / `#menu-inv` `.menu-body` | 680px rounded card, blur | Modal dialog | Cut-corner instrument panel, header bar, corner ticks, scanline |
| Recipe rows `.recipe` | flex row, hover fill | Table row | Tier band with label, slot icon plate, cost chips, angular CTA |
| Craft button | flat `#3a6ea5` blue | Web button | Beveled amber/gunmetal button with clipped corners, press state |
| Inventory `.inv-slot` | flat square, `outline` selection | CSS grid demo | Inset cell, hover lift, rarity edge, selected brackets, hotbar divider |
| Main menu `.menu-shell` | 6px radius card, gradient title | Landing page card | Beveled command console, brand mark with hazard rule, angular mode cards |
| Play button | flat red rounded | Web CTA | Cut-corner amber/red plate with edge light |
| `.mode-btn` / `.gender-btn` | rounded 4px | Web cards | Angular selectable plates with corner bracket on selected |
| `#overlay` | flat dark gradient | Website hero | Vignette + scanlines + corner frame, animated boot line |
| Controls grid | plain text grid | Footer links | Keycap chips, grouped rows |

## Hud.ts

- Hotbar has no slot index, no selected item name, no rarity hint on the
  selected slot, no "empty" treatment.
- Vitals set only `width`; no low/critical state, no numeric readout except HP.
- Compass has no bearing number and no centre card; the tape background is a
  solid band rather than an edge fade.
- Ammo has no low-mag/reload state beyond the blinking word.
- Crosshair has no spread, hit-marker or blocked state.
- Toasts are generic; rarity only tints the left border.
- Research indicator is a plain bar.
- Damage flash is a single opacity fade.

## Menus.ts

- Crafting is one long undifferentiated list; tier headings are plain text
  rules, research rows look identical to recipe rows, no lock/gate icon.
- No item detail/description on hover or selection.
- Inventory has no item name/count readout, no rarity, no hotbar/backpack
  separation, no tooltip.
- Menus have no open/close motion, no focus state, no scrollbar treatment.

## Interact.ts (build ghost)

`updateGhost()` shows a single unit `BoxGeometry` scaled to the structure
height, flat green/red `MeshBasicMaterial`, no edges, no footprint, no grid,
no range indicator, no rotation. It reads as a debug collider, not a builder.

Game treatment:
- Footprint grid on the ground cell (1x1 / multi-cell), corner posts and an
  edge wireframe (LineSegments), translucent fill.
- Valid = amber/cyan edges; invalid = red with a pulsing X or hatch.
- Vertical ghost with a base ring and a top cap so height reads.
- HUD tag "BUILD · Wood Wall" with range/validity text, and a snap tick.
- Keep it cheap: one mesh + one line object, updated per frame.

## What to keep

- `src/game/icons.ts` 3D-rendered icons (good; do not replace).
- Rarity colour scheme (grey/green/blue/purple).
- Existing layout anchors (compass top, hotbar bottom-centre, vitals
  bottom-right, toasts bottom-left) - familiar and readable.
- `pointer-events: none` on `#hud`.
