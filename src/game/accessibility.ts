/**
 * Accessibility options: UI scale, a colour-blind safe palette and
 * on-screen captions for important sounds. Like the graphics, key and
 * volume options they describe the player and the device, so they live in
 * localStorage rather than the world save.
 */

export type PaletteId = 'default' | 'redgreen' | 'blueyellow';

export interface AccessibilitySettings {
  /** HUD and menu scale, 0.8 .. 1.4. */
  uiScale: number;
  /** Colours for rarity, hit markers and health/threat cues. */
  palette: PaletteId;
  /** Show captions for gunshots, creature alerts, low health and thunder. */
  captions: boolean;
  /** Threat cues: creature awareness markers / off-screen pings and
   *  damage-direction arcs. On by default. */
  threatCues: boolean;
}

export const ACCESSIBILITY_STORAGE_KEY = 'grit-a11y-v1';
export const UI_SCALE_MIN = 0.8;
export const UI_SCALE_MAX = 1.4;

export const PALETTES: { id: PaletteId; label: string; note: string }[] = [
  { id: 'default', label: 'Default', note: 'The standard look.' },
  { id: 'redgreen', label: 'Red-green safe', note: 'Protanopia and deuteranopia: sky / amber / violet rarity, orange threats.' },
  { id: 'blueyellow', label: 'Blue-yellow safe', note: 'Tritanopia: teal / yellow / vermillion rarity, red-pink threats.' },
];

export function defaultAccessibilitySettings(): AccessibilitySettings {
  return { uiScale: 1, palette: 'default', captions: false, threatCues: true };
}

/** Coerce anything (a saved entry, a UI value) into a valid setting. */
export function normalizeAccessibilitySettings(raw: Partial<AccessibilitySettings> | null | undefined): AccessibilitySettings {
  const d = defaultAccessibilitySettings();
  const scale = Number(raw?.uiScale);
  return {
    uiScale: Number.isFinite(scale)
      ? Math.round(Math.max(UI_SCALE_MIN, Math.min(UI_SCALE_MAX, scale)) * 20) / 20
      : d.uiScale,
    palette: PALETTES.some((p) => p.id === raw?.palette) ? raw!.palette! : d.palette,
    captions: typeof raw?.captions === 'boolean' ? raw.captions : d.captions,
    threatCues: typeof raw?.threatCues === 'boolean' ? raw.threatCues : d.threatCues,
  };
}

/** Saved settings, or null when this device has no valid choice yet. */
export function loadAccessibilitySettings(): AccessibilitySettings | null {
  try {
    const raw = localStorage.getItem(ACCESSIBILITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccessibilitySettings> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeAccessibilitySettings(parsed);
  } catch {
    return null;
  }
}

export function saveAccessibilitySettings(s: AccessibilitySettings): void {
  try {
    localStorage.setItem(ACCESSIBILITY_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode / storage full: the choice lives for this session.
  }
}

/**
 * Apply the visual part to the document: the scale variable the HUD,
 * menus and touch layer zoom by, and the palette attribute the CSS keys on.
 */
export function applyAccessibilityToDocument(s: AccessibilitySettings): void {
  document.documentElement.style.setProperty('--ui-scale', String(s.uiScale));
  if (s.palette === 'default') delete document.body.dataset.palette;
  else document.body.dataset.palette = s.palette;
}

/** The live UI scale (1 when unset), for code that positions in px. */
export function currentUiScale(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'));
  return Number.isFinite(v) && v > 0 ? v : 1;
}
