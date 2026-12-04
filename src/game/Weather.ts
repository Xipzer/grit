import { hash2, fbm2 } from '../world/noise';

export type WeatherState = 'clear' | 'cloudy' | 'rain' | 'storm';

export interface WeatherProfile {
  /** Sky cloud coverage uniform (0..1). */
  cloudCover: number;
  /** Sky cloud density uniform (0..1). */
  cloudDensity: number;
  /** 0..1: dims the sun/hemi and greys the fog. */
  darken: number;
  /** 0..1: rain particle intensity. */
  rain: number;
  /** 0..1: vegetation sway amplitude. */
  wind: number;
  /** Temperature offset applied to the survival ambient target. */
  tempMod: number;
}

const PROFILE: Record<WeatherState, WeatherProfile> = {
  clear: { cloudCover: 0.15, cloudDensity: 0.2, darken: 0, rain: 0, wind: 0.25, tempMod: 0 },
  cloudy: { cloudCover: 0.55, cloudDensity: 0.5, darken: 0.35, rain: 0, wind: 0.55, tempMod: -2 },
  rain: { cloudCover: 0.8, cloudDensity: 0.7, darken: 0.55, rain: 0.8, wind: 0.75, tempMod: -6 },
  storm: { cloudCover: 0.95, cloudDensity: 0.9, darken: 0.7, rain: 1, wind: 1, tempMod: -10 },
};

export const WEATHER_GLYPH: Record<WeatherState, string> = {
  clear: '☀', cloudy: '☁', rain: '🌧', storm: '⛈',
};

const PERIOD = 300; // seconds per weather segment
const BLEND = 0.18; // fraction of a segment used to cross-fade from the previous one

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Deterministic weather: time is divided into 300 s segments and each
 * segment's state is hashed from (segment index, seed), so every client
 * on the same seed sees the same weather at the same time. The first
 * BLEND fraction of a segment cross-fades from the previous segment's
 * profile. Storms add thresholded lightning flashes.
 */
export class Weather {
  readonly seed: number;
  /** The state the current segment belongs to. */
  state: WeatherState = 'clear';
  /** Blended profile (what renderers and survival consume). */
  readonly profile: WeatherProfile = { ...PROFILE.clear };
  /** 0..1 lightning flash envelope (storm only). */
  lightning = 0;
  /** True on the frame a flash begins (thunder trigger). */
  lightningEdge = false;

  constructor(seed: number) {
    this.seed = seed;
  }

  private stateAt(idx: number): WeatherState {
    const r = hash2(idx, 1, this.seed ^ 0x5150);
    if (r < 0.45) return 'clear';
    if (r < 0.72) return 'cloudy';
    if (r < 0.88) return 'rain';
    return 'storm';
  }

  update(time: number): void {
    const idx = Math.floor(time / PERIOD);
    const frac = (time % PERIOD) / PERIOD;
    const cur = this.stateAt(idx);
    const prev = this.stateAt(idx - 1);
    this.state = cur;

    const pc = PROFILE[cur];
    const pp = PROFILE[prev];
    // Cross-fade during the first BLEND fraction of the segment.
    const t = frac < BLEND ? 1 - frac / BLEND : 0;
    const p = this.profile;
    p.cloudCover = lerp(pc.cloudCover, pp.cloudCover, t);
    p.cloudDensity = lerp(pc.cloudDensity, pp.cloudDensity, t);
    p.darken = lerp(pc.darken, pp.darken, t);
    p.rain = lerp(pc.rain, pp.rain, t);
    p.wind = lerp(pc.wind, pp.wind, t);
    p.tempMod = lerp(pc.tempMod, pp.tempMod, t);

    // Lightning: thresholded smooth noise, storm only. The envelope decays
    // fast so a flash reads as a strike, not a grey sky.
    this.lightningEdge = false;
    if (cur === 'storm') {
      const v = fbm2(time * 0.55, 7.3, this.seed ^ 0x7777, 3);
      const flash = v > 0.68 ? (v - 0.68) / 0.32 : 0;
      if (flash > 0.05 && this.lightning <= 0.05) this.lightningEdge = true;
      this.lightning = Math.max(flash, this.lightning * 0.8);
    } else {
      this.lightning *= 0.8;
    }
  }
}
