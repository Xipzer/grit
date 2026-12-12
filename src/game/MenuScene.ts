import * as THREE from 'three';
import { setHazeColors, updateCloudShadows } from '../world/atmosphere';
import { World } from '../world/World';
import { Assets } from '../world/assets';
import { Weather } from './Weather';
import { CHUNK, WATER_LEVEL } from '../world/terrain';
import { makeWaterSurface, WaterUniforms } from '../world/water';

/**
 * 3D main-menu backdrop: a slow, infinite camera pan over the island with
 * the living day/night cycle and weather progressing behind the menu.
 *
 * It reuses the real World (chunk streaming, vegetation, monuments) so the
 * menu shows the actual game world, not a painted backdrop. It owns its own
 * renderer/canvas; `stop()` tears it down before the Game starts.
 */

const DAY_LENGTH = 600;
const RENDER_DIST = 5; // chunks (320 m) around the flyover camera
const GEN_PER_FRAME = 3;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = `
uniform vec3 uSunDir;
uniform float uDay;
uniform float uSunY;
uniform float uCloud;
uniform float uGrey;
uniform float uTime;
varying vec3 vDir;

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);

  vec3 dayZen = vec3(0.20, 0.42, 0.72);
  vec3 dayHor = vec3(0.68, 0.80, 0.90);
  vec3 nightZen = vec3(0.008, 0.016, 0.045);
  vec3 nightHor = vec3(0.030, 0.050, 0.100);
  vec3 duskHor = vec3(0.95, 0.42, 0.20);
  vec3 duskZen = vec3(0.14, 0.17, 0.34);

  float day = uDay;
  vec3 zen = mix(nightZen, dayZen, day);
  vec3 hor = mix(nightHor, dayHor, day);

  // Warm band at sunrise/sunset.
  float dusk = exp(-abs(uSunY) * 5.0);
  hor = mix(hor, duskHor, dusk * 0.75);
  zen = mix(zen, duskZen, dusk * 0.45);

  vec3 col = mix(hor, zen, pow(h, 0.55));

  // Sun disc + glow by day, moon by night.
  float sd = max(dot(d, uSunDir), 0.0);
  col += vec3(1.0, 0.85, 0.6) * pow(sd, 96.0) * 0.55 * day;
  col += vec3(1.0, 0.95, 0.85) * smoothstep(0.9994, 0.99985, sd) * 2.0 * day;
  float md = max(dot(d, -uSunDir), 0.0);
  col += vec3(0.72, 0.82, 1.0) * smoothstep(0.9995, 0.9999, md) * 1.4 * (1.0 - day);

  // Soft procedural cloud bands.
  float band = sin(d.x * 3.1 + uTime * 0.02) * sin(d.z * 2.3 - uTime * 0.013);
  float cl = smoothstep(0.15, 0.9, band * 0.5 + 0.5) * smoothstep(0.0, 0.18, h);
  vec3 cloudCol = mix(vec3(0.92, 0.94, 0.97), vec3(0.42, 0.45, 0.50), uGrey);
  col = mix(col, cloudCol, cl * uCloud * 0.55);

  gl_FragColor = vec4(col, 1.0);
}
`;

export class MenuScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private frustum = new THREE.Frustum();
  private viewProj = new THREE.Matrix4();
  private world: World;
  private weather: Weather;
  private skyMat: THREE.ShaderMaterial;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private sun: THREE.DirectionalLight;
  private moon: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private water: THREE.Mesh;
  private waterUniforms: WaterUniforms;
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private clock = new THREE.Clock();
  private time: number;
  private raf = 0;
  private running = false;
  private sunDir = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private look = new THREE.Vector3();

  constructor(
    canvas: HTMLCanvasElement,
    seed: number,
    assets: Assets,
    startT = 0.18,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    // three r187 removed PCFSoftShadowMap and swaps in PCFShadowMap on the
    // first shadow render. Ask for it directly: same image, and shaders
    // compiled before that first render (the load warm-up) get the right key.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 4000);
    this.scene.add(this.camera);

    this.time = DAY_LENGTH * startT;
    this.weather = new Weather(seed);
    this.weather.update(this.time);

    // Sky dome.
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uDay: { value: 1 },
        uSunY: { value: 1 },
        uCloud: { value: 0.2 },
        uGrey: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), this.skyMat);
    this.sky.renderOrder = -2;
    this.scene.add(this.sky);

    // Stars.
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(700 * 3);
    for (let i = 0; i < 700; i++) {
      const a = Math.random() * Math.PI * 2;
      const y = Math.random() * 0.95 + 0.05;
      const r = Math.sqrt(1 - y * y);
      starPos[i * 3] = Math.cos(a) * r * 2600;
      starPos[i * 3 + 1] = y * 2600;
      starPos[i * 3 + 2] = Math.sin(a) * r * 2600;
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xcfd8ff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false }),
    );
    this.scene.add(this.stars);

    // Lights.
    this.hemi = new THREE.HemisphereLight(0x87c7eb, 0x5a4a3a, 0.55);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.8);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90;
    sc.near = 10; sc.far = 500;
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.moon = new THREE.DirectionalLight(0x8899cc, 0);
    this.scene.add(this.moon);

    // Ocean plane (follows the camera like the game's).
    const water = makeWaterSurface(900, 160);
    this.water = water.mesh;
    this.waterUniforms = water.uniforms;
    this.water.position.y = WATER_LEVEL + 0.35;
    this.scene.add(this.water);

    // Rain field.
    const N = 420;
    this.rainPos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * 70;
      const y = Math.random() * 45;
      const z = (Math.random() - 0.5) * 70;
      this.rainPos[i * 6] = x; this.rainPos[i * 6 + 1] = y; this.rainPos[i * 6 + 2] = z;
      this.rainPos[i * 6 + 3] = x; this.rainPos[i * 6 + 4] = y - 0.7; this.rainPos[i * 6 + 5] = z;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({
      color: 0x9fb4c8, transparent: true, opacity: 0, depthWrite: false,
    }));
    this.scene.add(this.rain);

    this.world = new World(seed, assets, this.scene);
    this.scene.fog = new THREE.Fog(0x9fb4c8, 160, 360);
    this.scene.background = new THREE.Color(0x9fb4c8);
    window.addEventListener('resize', this.onResize);
  }

  private onResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    this.clock.start();
    const frame = (): void => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(frame);
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this.update(dt);
      this.renderer.render(this.scene, this.camera);
    };
    frame();
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    this.renderer.dispose();
  }

  /** Flyover camera: a slow looping orbit with a gentle vertical drift. */
  private updateCamera(): void {
    const t = this.time * 0.01;
    const radius = 540 + Math.sin(t * 0.6) * 160;
    const alt = 64 + Math.sin(t * 1.3) * 16;
    const x = Math.cos(t) * radius;
    const z = Math.sin(t) * radius;
    this.camera.position.set(x, alt, z);
    // Look ahead along the orbit, slightly down: a landscape/skyline view.
    const ahead = t + 0.55;
    this.look.set(Math.cos(ahead) * radius * 0.72, alt - 8, Math.sin(ahead) * radius * 0.72);
    this.camera.lookAt(this.look);
    this.camera.updateMatrixWorld();
  }

  private update(dt: number): void {
    // Menu time runs faster than gameplay so weather and day/night move
    // visibly while the player is choosing.
    this.time += dt * 6;
    this.weather.update(this.time);
    this.updateCamera();
    this.updateSkyAndLight();
    this.updateChunks();
    this.updateRain(dt);

    const cam = this.camera.position;
    this.sky.position.copy(cam);
    this.stars.position.copy(cam);
    this.water.position.x = Math.round(cam.x);
    this.water.position.z = Math.round(cam.z);
  }

  private updateSkyAndLight(): void {
    const t = (this.time / DAY_LENGTH) % 1;
    const angle = t * Math.PI * 2;
    const sunY = Math.sin(angle);
    this.sunDir.set(Math.cos(angle), sunY, 0.35).normalize();

    const day = smoothstep(-0.12, 0.2, sunY);
    const night = 1 - day;
    const wp = this.weather.profile;

    this.sun.position.copy(this.camera.position).addScaledVector(this.sunDir, 180);
    this.sun.target.position.copy(this.camera.position);
    this.moon.position.copy(this.camera.position).addScaledVector(this.sunDir, -180);

    this.sun.intensity = 1.8 * day * (1 - wp.darken * 0.7);
    const warmth = 1 - Math.max(0, Math.min(1, sunY * 3));
    this.sun.color.setRGB(1, 1 - 0.45 * warmth, 1 - 0.75 * warmth);
    this.moon.intensity = 0.45 * night;
    this.hemi.intensity = (0.16 + 0.55 * day) * (1 - wp.darken * 0.5);

    updateCloudShadows(this.time, day, wp.cloudCover, wp.darken, wp.wind, true);

    const u = this.skyMat.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(this.sunDir);
    u.uDay.value = day;
    u.uSunY.value = sunY;
    u.uCloud.value = wp.cloudCover;
    u.uGrey.value = wp.darken;
    u.uTime.value = this.time;

    (this.stars.material as THREE.PointsMaterial).opacity = Math.pow(night, 1.5);

    // Horizon colour drives fog + background, matching the sky.
    const fogDay = smoothstep(0.02, 0.35, sunY);
    const hor = this.tmpColor
      .setRGB(0.030, 0.050, 0.100)
      .lerp(new THREE.Color(0.66, 0.79, 0.89), fogDay);
    if (wp.darken > 0) hor.lerp(new THREE.Color(0.42, 0.45, 0.50), wp.darken * 0.7);
    if (this.weather.lightning > 0.01) hor.lerp(new THREE.Color(0.72, 0.78, 0.95), this.weather.lightning * 0.5);
    (this.scene.background as THREE.Color).copy(hor);
    (this.scene.fog as THREE.Fog).color.copy(hor);
    // The menu sky has its own gradient; keep its flat fog look exactly.
    setHazeColors(hor, hor);

    const wu = this.waterUniforms;
    wu.uTime.value = this.time;
    wu.uSunDir.value.copy(this.sunDir);
    wu.uDay.value = day;
    wu.uSky.value.copy(hor);
    wu.uCamPos.value.copy(this.camera.position);
  }

  private updateChunks(): void {
    const pcx = Math.floor(this.camera.position.x / CHUNK);
    const pcz = Math.floor(this.camera.position.z / CHUNK);
    const R = RENDER_DIST;
    const queue: { cx: number; cz: number; d: number }[] = [];
    for (let dx = -R; dx <= R; dx++) {
      for (let dz = -R; dz <= R; dz++) {
        const d = dx * dx + dz * dz;
        if (d > R * R) continue;
        const cx = pcx + dx, cz = pcz + dz;
        if (!this.world.getChunk(cx, cz)) queue.push({ cx, cz, d });
      }
    }
    queue.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(GEN_PER_FRAME, queue.length); i++) {
      this.world.ensureChunk(queue[i].cx, queue[i].cz, this.scene);
    }
    const maxD = (R + 1) * (R + 1);
    for (const c of [...this.world.entries()]) {
      const dx = c.cx - pcx, dz = c.cz - pcz;
      if (dx * dx + dz * dz > maxD) this.world.removeChunk(c.cx, c.cz, this.scene);
    }
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj);
    this.world.updateBatches(pcx, pcz, 2, 2, this.frustum);
  }

  private updateRain(dt: number): void {
    const intensity = this.weather.profile.rain;
    (this.rain.material as THREE.LineBasicMaterial).opacity = intensity * 0.5;
    if (intensity <= 0) return;
    const fall = 28 * dt;
    for (let i = 0; i < this.rainPos.length; i += 6) {
      this.rainPos[i + 1] -= fall;
      this.rainPos[i + 4] -= fall;
      if (this.rainPos[i + 1] < 0) {
        this.rainPos[i + 1] += 45;
        this.rainPos[i + 4] += 45;
      }
    }
    (this.rain.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.rain.position.copy(this.camera.position);
  }
}
