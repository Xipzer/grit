/**
 * Player-facing volume options: master, effects and music/ambience.
 *
 * Like the graphics options these describe the device, not the world, so
 * they live in localStorage. The Audio engine reads the defaults of its
 * three buses from the same numbers, so 100% is today's loudness.
 */

export interface AudioSettings {
  /** Master bus, 0..1. */
  master: number;
  /** One-shot effects (guns, harvest, UI), 0..1. */
  sfx: number;
  /** Music and ambience beds, 0..1. */
  music: number;
}

export const AUDIO_STORAGE_KEY = 'grit-audio-v1';

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

export function defaultAudioSettings(): AudioSettings {
  return { master: 0.8, sfx: 0.9, music: 1 };
}

/** Coerce anything (a saved entry, a UI slider) into a valid setting. */
export function normalizeAudioSettings(raw: Partial<AudioSettings> | null | undefined): AudioSettings {
  const d = defaultAudioSettings();
  const n = (v: unknown, fallback: number): number => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.round(clamp01(x) * 100) / 100 : fallback;
  };
  return {
    master: n(raw?.master, d.master),
    sfx: n(raw?.sfx, d.sfx),
    music: n(raw?.music, d.music),
  };
}

/** Saved settings, or null when this device has no valid choice yet. */
export function loadAudioSettings(): AudioSettings | null {
  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AudioSettings> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeAudioSettings(parsed);
  } catch {
    return null;
  }
}

export function saveAudioSettings(s: AudioSettings): void {
  try {
    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode / storage full: the choice lives for this session.
  }
}
