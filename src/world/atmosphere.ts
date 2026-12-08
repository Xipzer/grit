import * as THREE from 'three';

/**
 * Atmosphere-driven light shared by the terrain material and the post
 * stack: soft cloud shadows drifting over the ground, and the strength of
 * the dawn/dusk sun-shaft pass. Everything here follows the existing sky
 * and weather state; nothing touches collision or save data.
 */
export const atmosphereUniforms = {
  uCloudShadow: { value: 0 },
  uCloudDrift: { value: new THREE.Vector2() },
  /** Sky gradient at the horizon and zenith, so far terrain hazes into the
   *  sky behind it instead of one flat fog colour. */
  uHazeHorizon: { value: new THREE.Color(0.66, 0.79, 0.89) },
  uHazeZenith: { value: new THREE.Color(0.1, 0.28, 0.58) },
};

/** Match the terrain haze to the sky gradient the scene draws behind it. */
export function setHazeColors(horizon: THREE.Color, zenith: THREE.Color): void {
  atmosphereUniforms.uHazeHorizon.value.copy(horizon);
  atmosphereUniforms.uHazeZenith.value.copy(zenith);
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Weather + daylight -> cloud-shadow strength and wind-driven drift. Pure
 *  apart from writing the shared uniforms. */
export function updateCloudShadows(
  time: number, day: number, cloudCover: number, darken: number, wind: number, enabled: boolean,
): void {
  // Broken cloud casts the strongest shadows; a clear sky or a solid
  // overcast both go soft.
  const broken = cloudCover * (1 - cloudCover * 0.55)
    * (1 - smoothstep(0.75, 1, cloudCover) * 0.7) * (1 - darken * 0.25);
  atmosphereUniforms.uCloudShadow.value = enabled ? Math.min(0.55, day * broken * 1.25) : 0;
  atmosphereUniforms.uCloudDrift.value.set(
    time * (0.004 + wind * 0.008),
    time * (0.002 + wind * 0.004),
  );
}
