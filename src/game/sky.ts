import * as THREE from 'three';

/**
 * Layered daylight sky: horizon-to-zenith gradient, a sun disc and glow lit
 * with the directional light's own colour, three drifting cloud banks and the
 * existing night gradient/moon blend. Weather drives cloud uniforms; the
 * shader writes linear colour for the HDR post stack and converts to sRGB
 * only when the direct path is active.
 */
export function makeSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    depthWrite: false,
    uniforms: {
      time: { value: 0 },
      sunPosition: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uHorizon: { value: new THREE.Color(0.66, 0.79, 0.89) },
      uZenith: { value: new THREE.Color(0.10, 0.28, 0.58) },
      uNightMix: { value: 0 },
      uNightZenith: { value: new THREE.Color(0.010, 0.020, 0.055) },
      uNightHorizon: { value: new THREE.Color(0.030, 0.050, 0.100) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uMoonI: { value: 0 },
      cloudCoverage: { value: 0.3 },
      cloudDensity: { value: 0.45 },
      cloudElevation: { value: 0.55 },
      uDarken: { value: 0 },
      uLinear: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vDir = world.xyz - cameraPosition;
        vec4 p = projectionMatrix * viewMatrix * world;
        // The dome always sits on the far plane, so it never clips props.
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float time;
      uniform vec3 sunPosition;
      uniform vec3 uSunColor;
      uniform vec3 uHorizon;
      uniform vec3 uZenith;
      uniform float uNightMix;
      uniform vec3 uNightZenith;
      uniform vec3 uNightHorizon;
      uniform vec3 uMoonDir;
      uniform float uMoonI;
      uniform float cloudCoverage;
      uniform float cloudDensity;
      uniform float cloudElevation;
      uniform float uDarken;
      uniform float uLinear;
      varying vec3 vDir;

      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float a = 0.5, s = 0.0;
        for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
        return s;
      }
      vec3 toSRGB(vec3 c) {
        c = clamp(c, 0.0, 1.0);
        return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
      }

      void main() {
        vec3 d = normalize(vDir);
        vec3 sunDir = normalize(sunPosition);
        // Mirror the gradient below the horizon. Only the planar water
        // reflection sees that hemisphere, and it needs the sky it is
        // reflecting rather than a flat sheet. Clouds already fade out
        // there, so the mirror stays smooth.
        float h = clamp(abs(d.y), 0.0, 1.0);
        float horizonMix = pow(h, 0.36);

        // Day gradient. The warm band low in the sky is strongest when the
        // sun is near the horizon, so dawn and dusk get their own colour.
        vec3 col = mix(uHorizon, uZenith, horizonMix);
        float sunLow = 1.0 - smoothstep(0.0, 0.38, abs(sunDir.y));
        float toward = pow(max(dot(normalize(vec3(d.x, 0.0, d.z) + 1e-5),
                          normalize(vec3(sunDir.x, 0.0, sunDir.z) + 1e-5)), 0.0), 3.0);
        col += vec3(0.20, 0.075, 0.015) * toward * (1.0 - horizonMix) * sunLow * (1.0 - uNightMix);

        col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.12);

        // Sun disc and glow, coloured by the directional light itself.
        float mu = dot(d, sunDir);
        float disc = smoothstep(0.99975, 0.99992, mu);
        float glow = pow(max(mu, 0.0), 10.0) * 0.16 + pow(max(mu, 0.0), 120.0) * 0.5;
        col += uSunColor * (disc * 4.0 + glow) * (1.0 - uNightMix) * (1.0 - uDarken * 0.55);

        // Three cloud banks at different scales and drift speeds. Higher
        // coverage lowers every threshold, so a storm closes as one overcast
        // instead of fading separate blobs.
        float cover = clamp(cloudCoverage, 0.0, 1.0);
        float dens = clamp(cloudDensity, 0.0, 1.0);
        vec2 cuv = d.xz / max(d.y + 0.16, 0.08);
        float n1 = fbm(cuv * 0.42 + vec2(time * 0.0018, 0.0));
        float n2 = fbm(cuv * 1.13 - vec2(time * 0.0031, time * 0.0007) + 4.3);
        float n3 = fbm(cuv * 2.75 + vec2(time * 0.0053, -time * 0.0011) + 9.1);
        float th = mix(0.60, 0.24, cover);
        float c1 = smoothstep(th, th + 0.23, n1);
        float c2 = smoothstep(th + 0.05, th + 0.29, n2);
        float c3 = smoothstep(th + 0.12, th + 0.34, n3);
        float alpha = clamp((c1 * 0.62 + c2 * 0.46 + c3 * 0.28) * (0.55 + dens * 0.65), 0.0, 0.96);
        alpha *= smoothstep(-0.02, 0.10, d.y);
        vec3 lit = mix(vec3(0.80, 0.81, 0.82), uSunColor * 0.45 + vec3(0.24, 0.22, 0.19),
                      0.30 + 0.70 * pow(max(mu, 0.0), 3.0));
        vec3 shade = mix(vec3(0.30, 0.33, 0.39), uHorizon * 0.52, 0.4);
        vec3 cloud = mix(shade, lit, 0.35 + 0.65 * c2);
        cloud *= 1.0 - uDarken * 0.55;
        col = mix(col, cloud, alpha * (1.0 - uNightMix));

        // Night: the original gradient + moon disc, blended over the day sky.
        if (uNightMix > 0.001) {
          vec3 nightSky = mix(uNightHorizon, uNightZenith, pow(h, 0.6));
          float m = dot(d, uMoonDir);
          float moonDisc = smoothstep(0.99985, 0.99995, m);
          float moonHalo = pow(clamp(m, 0.0, 1.0), 96.0) * 0.12;
          nightSky += vec3(0.78, 0.85, 1.0) * (moonDisc * 1.3 + moonHalo) * uMoonI;
          col = mix(col, nightSky, uNightMix);
        }

        gl_FragColor = vec4(uLinear > 0.5 ? col : toSRGB(col), 1.0);
      }
    `,
  });
}
