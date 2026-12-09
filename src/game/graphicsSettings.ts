/**
 * Player-facing graphics options: resolution scale, shadows, SSAO, bloom
 * and a render-distance ceiling, with Low/Medium/High presets.
 *
 * These describe the machine, not the world, so they live per device in
 * localStorage instead of the world save. High is today's full look; Low is
 * the automatic fallback when the measured frame time stays over budget.
 */
export type GraphicsPreset = 'low' | 'medium' | 'high' | 'custom';

export interface GraphicsSettings {
  preset: GraphicsPreset;
  /** Multiplier on min(devicePixelRatio, 2): 0.5 .. 1. */
  resolutionScale: number;
  shadows: boolean;
  ssao: boolean;
  bloom: boolean;
  /** Adaptive render-distance ceiling in chunks of 64 m: 2 .. 4. */
  renderDistance: number;
}

export const GRAPHICS_STORAGE_KEY = 'grit-graphics-v1';
export const RENDER_DIST_FLOOR = 2;
export const RENDER_DIST_CEIL = 4;

export const GRAPHICS_PRESETS: Record<'low' | 'medium' | 'high', GraphicsSettings> = {
  low: { preset: 'low', resolutionScale: 0.5, shadows: false, ssao: false, bloom: false, renderDistance: RENDER_DIST_FLOOR },
  medium: { preset: 'medium', resolutionScale: 0.75, shadows: true, ssao: false, bloom: true, renderDistance: 3 },
  high: { preset: 'high', resolutionScale: 1, shadows: true, ssao: true, bloom: true, renderDistance: RENDER_DIST_CEIL },
};

export function defaultGraphicsSettings(): GraphicsSettings {
  return { ...GRAPHICS_PRESETS.high };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Coerce anything (a saved entry, a UI value) into a valid setting. */
export function normalizeGraphicsSettings(raw: Partial<GraphicsSettings> | null | undefined): GraphicsSettings {
  const s = { ...defaultGraphicsSettings(), ...(raw ?? {}) };
  return {
    preset: s.preset === 'low' || s.preset === 'medium' || s.preset === 'high' ? s.preset : 'custom',
    resolutionScale: Math.round(clamp(Number(s.resolutionScale) || 1, 0.5, 1) * 20) / 20,
    shadows: !!s.shadows,
    ssao: !!s.ssao,
    bloom: !!s.bloom,
    renderDistance: Math.round(clamp(Number(s.renderDistance) || RENDER_DIST_CEIL, RENDER_DIST_FLOOR, RENDER_DIST_CEIL)),
  };
}

/** The preset whose values match exactly, else 'custom'. */
export function matchGraphicsPreset(s: GraphicsSettings): GraphicsPreset {
  for (const id of ['low', 'medium', 'high'] as const) {
    const p = GRAPHICS_PRESETS[id];
    if (s.resolutionScale === p.resolutionScale && s.shadows === p.shadows
      && s.ssao === p.ssao && s.bloom === p.bloom && s.renderDistance === p.renderDistance) return id;
  }
  return 'custom';
}

/** Saved settings, or null when this device has no valid choice yet. */
export function loadGraphicsSettings(): GraphicsSettings | null {
  try {
    const raw = localStorage.getItem(GRAPHICS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GraphicsSettings> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    // A preset id alone (older entry) expands to that preset's values.
    if ((parsed.preset === 'low' || parsed.preset === 'medium' || parsed.preset === 'high')
      && parsed.resolutionScale === undefined) {
      return { ...GRAPHICS_PRESETS[parsed.preset] };
    }
    return normalizeGraphicsSettings(parsed);
  } catch {
    return null;
  }
}

export function saveGraphicsSettings(s: GraphicsSettings): void {
  try {
    localStorage.setItem(GRAPHICS_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode / storage full: the choice lives for this session.
  }
}
