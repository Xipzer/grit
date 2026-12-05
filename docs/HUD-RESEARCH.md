# HUD & UI research: what makes an interface read as a game

Research pass for the GRIT HUD/menu redesign. Sources: game UI principles
(Fagerholt & Lorentzon "Beyond the HUD" taxonomy, uichallenges.design game UI
guide, generalistprogrammer game UI best practices), Rust HUD discussions, and
direct observation of the reference games' interfaces.

## The core test: game vs webapp

A webapp primitive reads as a *document*: a white-ish card, a rounded
rectangle, a system font, a blue text button, a flat list, a browser-style
dialog. A game interface reads as an *instrument*: it is part of the fiction's
machinery, it is darker than the world it overlays, it is angular, it is
sparse, and every element has a job.

Concrete differences observed across Rust, ARK, No Man's Sky, Star Citizen,
Battlefield/COD and Skyrim:

| Axis | Webapp | Game |
|---|---|---|
| Panel shape | 4-8px rounded card, drop shadow | Beveled / cut-corner plate, 1px inner hairline, hard edges |
| Surface | Solid light fill | Near-black translucent (55-92%), subtle noise/gradient, blurred world behind |
| Type | System UI font, sentence case | Display/condensed type, ALL CAPS for labels, wide tracking, tabular numerals |
| Colour | Brand blue buttons | Desaturated gunmetal base + one signal accent (amber/red/cyan); rarity hues reserved for items |
| Icons | Generic line icons | Item-specific rendered icons, stencil glyphs, silhouette-first |
| Hierarchy | Headings + paragraphs | One hero number (HP, ammo) and tiny uppercase labels |
| Interaction | Hover underline / blue link | Plate lights up, corner brackets appear, scale/offset nudge, tick sound |
| Motion | Fade | Snap in with overshoot, pulse on danger, scanline sweep, tape scroll |
| Lists | Rows in a table | Grid of slots, tier bands, locked rows dimmed with a padlock/gate label |
| Chrome | Browser chrome, scrollbar | Custom thin scrollbar, corner ticks, hazard stripes, section rules |

## Reference breakdowns

### Rust (industrial minimal)
- Vitals bottom-left: a small stack of icon+number rows (heart, food, water,
  radiation). Icons are monochrome, ~14px, left-aligned. Numbers are bold and
  tabular; the bar is a thin underlay, not a fat pill.
- Hotbar bottom-centre: six to eight square slots, 2px gap, 1px hairline
  border, selected slot brighter with a corner notch and item name above.
- Compass top-centre: a scrolling ruler tape. Ticks only, cardinal letters,
  centre needle. No box, no background plate - the tape fades at the edges.
- Panels: near-black, 1px border, header strip with an uppercase title and a
  thin accent rule; item rows are dense, icon left, count right.
- Key lesson: almost no rounded corners, almost no colour; colour is a signal
  (red = damage, green = crafted/ready, rarity on item borders only).

### ARK (gamey gauges, grid inventory)
- Vitals are big glossy gauges with icon medallions - more literal "game" than
  Rust, but the same corner discipline.
- Inventory is an icon grid with weight bars and a hotbar strip; tooltips are
  dark plates with colour-coded stat lines.
- Key lesson: the grid is the interface. Slots must feel like physical cells
  (inset shadow, hover lift), not divs.

### No Man's Sky (sci-fi angular)
- Hexagonal/angular frames, thin glowing edges (cyan/white), scanline and
  hologram textures, lots of empty space inside plates.
- Key lesson: glow is an *edge* treatment, never a fill. Angular geometry plus
  edge light reads as "instrument panel".

### Star Citizen (dense sci-fi instruments)
- Dense readouts, tiny uppercase labels, segmented bars, bracket corners,
  monochrome + one accent, animated boot text.
- Key lesson: micro-labels ("MAG", "RES", "H2O") make numbers feel like
  instruments; but density must be curated - GRIT only has a handful of stats.

### Battlefield 6 / COD Warzone (clean military)
- Kill feed top-right, ammo bottom-right with a huge magazine number and a
  small reserve, compass strip top, subtle low-opacity plates.
- Key lesson: one hero number per corner. Motion is restrained: hit markers,
  200ms slide-ins, no bouncing.

### Skyrim (minimal, diegetic)
- Compass at top with quest markers, health/magicka/stamina bars bottom-centre
  that fade when full, radial favourites menu.
- Key lesson: HUD elements can fade when not needed; a radial/quick menu is a
  game-native interaction.

## Design principles adopted for GRIT

1. **Dark instrument plates, never cards.** Backgrounds 55-92% black, 1px
   hairline borders at 10-18% white, cut corners via `clip-path`.
2. **One display face.** Rajdhani (already loaded) is a squarish techno face
   with good numerals; keep it but self-host so headless runs never wait on
   Google Fonts. Fallback stack must already look right.
3. **Uppercase micro-labels, huge numerals.** `label` 9-10px / 0.18em
   tracking; hero numbers 28-40px tabular.
4. **Signal colour only.** Amber `#e8a33d` = attention/selected, red
   `#e06050` = danger, green `#6f9e58` = positive, cyan `#38b8c8` = research.
   Rarity hues stay reserved for item borders.
5. **Angular geometry.** `clip-path: polygon(...)` corner cuts (6-10px) on
   panels, slots, buttons. No `border-radius` above 2px anywhere in the game UI.
6. **Space in 4px increments** (4/8/12/16/24/32).
7. **Motion with intent.** 120-180ms ease-out slide/scale on open, 80ms press,
   pulse only for danger/reload, no infinite animations except deliberate
   blink states.
8. **Diegetic touches.** Corner brackets, scanline overlays at 2-4% opacity,
   hazard stripes on build-mode, ruler ticks on the compass, slot index
   numerals, a "BUILD MODE" tag when a placeable is selected.
9. **Keep the world visible.** HUD plates stay under 60% opacity unless they
   are menus; the centre of the screen stays clear.
10. **No emoji as UI icons.** Use the existing 3D item icons; for vitals use
    inline SVG stencils.

## Typography decision

Use **Rajdhani** as the display face, self-hosted as woff2 in
`public/assets/fonts/` with `font-display: swap`, plus a local fallback stack
(`'Rajdhani', 'Bahnschrift', 'DIN Alternate', 'Arial Narrow', system-ui`).
Reasons: it already ships in the project's look, it is condensed and squarish
(reads "HUD", not "web page"), its numerals are tabular-friendly, and
self-hosting removes the Google Fonts request that can stall headless Chrome.
Body/micro text uses the same face at small sizes with wide tracking.

## Anti-patterns to remove

- Google Fonts `<link>` (network dependency in headless).
- `border-radius` on slots, bars, buttons, menus (except 1-2px hairlines).
- Solid blue `#3a6ea5` craft buttons and red `#c0392b` Play button as flat
  fills without geometry.
- Emoji item icons in the hotbar/inventory fallback (keep only as a last
  resort behind the 3D icon).
- Plain flex-row recipe lists with no tier band, no lock affordance.
- Default `<button>` styling and default focus rings.
- Flat dark overlay with no vignette/scanline/edge treatment.
