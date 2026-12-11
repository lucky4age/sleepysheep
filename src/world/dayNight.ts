import * as THREE from 'three';

export type DayPeriod = 'dawn' | 'noon' | 'dusk' | 'night';
export type TimeMode = 'auto' | DayPeriod;

/** 2 小时（7200 秒）= 1 游戏日（24 游戏小时），即 1 游戏小时 = 5 现实分钟。 */
export const GAME_DAY_SECONDS = 7200;

const rgb = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
const tint = (hex: number, gain = 1) => new THREE.Color(hex).multiplyScalar(gain);
const vec = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// RGB triples are already scene-linear HDR. Hex swatches are authored in sRGB.
const noon = {
  paperColor: rgb(2.7781, 2.1842, 1.2473), lightPosition: vec(-13, 8.5, 6.5),
  sunColor: tint(0xffe0b2), sunIntensity: 3.1, hemiSkyColor: tint(0xc8dff5),
  hemiGroundColor: tint(0x4c6838), hemiIntensity: 0.34, environmentIntensity: 0.36,
  fogDensity: 0.011, bloomThreshold: 2.95,
  cloudLit: rgb(2.48, 2.32, 2.06), cloudShade: rgb(1.16, 1.26, 1.44),
  cloudRim: rgb(2.82, 2.54, 2.08), cloudShadowTint: tint(0x889ab3),
  waterSkyColor: tint(0xdcf0ff), waterSunGlint: tint(0xffefd6, 4.2),
  waterDeepBlue: tint(0x1b6d96), waterShallowBlue: tint(0x5ec2cf),
  sunbeamColor: tint(0xffe7bd), sunbeamOpacity: 1, moteColor: rgb(1, 0.96, 0.82),
  moteIntensity: 1, lampGlow: 0, nightFactor: 0,
  cool: rgb(1.4634, 1.7968, 2.2423), warm: rgb(1.8756, 1.1884, 0.5486),
  halo: rgb(0.18, 0.09, 0.025), haloStrength: 1,
};
type Palette = typeof noon;
export interface DayNightFrame extends Readonly<Omit<Palette, 'cool' | 'warm' | 'halo' | 'haloStrength'>> {
  readonly hour: number;
  readonly mode: TimeMode;
  readonly period: DayPeriod;
  readonly lightDirection: THREE.Vector3;
}
const palettes: Record<DayPeriod, Palette> = {
  noon,
  dawn: {
    paperColor: rgb(2.62, 1.88, 1.28), lightPosition: vec(-15.5, 5.2, -5.5),
    sunColor: tint(0xffc99e), sunIntensity: 2.35, hemiSkyColor: tint(0xc8d2f4),
    hemiGroundColor: tint(0x556b45), hemiIntensity: 0.38, environmentIntensity: 0.32,
    fogDensity: 0.0145, bloomThreshold: 2.75,
    cloudLit: rgb(2.45, 1.98, 1.72), cloudShade: rgb(1.05, 1.02, 1.28),
    cloudRim: rgb(2.85, 2.15, 1.55), cloudShadowTint: tint(0xa294aa),
    waterSkyColor: tint(0xf0dae0), waterSunGlint: tint(0xffd6ae, 3.6),
    waterDeepBlue: tint(0x406987), waterShallowBlue: tint(0x88bdc3),
    sunbeamColor: tint(0xffd6b0), sunbeamOpacity: 1.25, moteColor: tint(0xffeacb),
    moteIntensity: 1, lampGlow: 0, nightFactor: 0,
    cool: rgb(1.52, 1.49, 2.05), warm: rgb(2.1, 1.27, 0.92),
    halo: rgb(0.38, 0.17, 0.09), haloStrength: 1.15,
  },
  dusk: {
    paperColor: rgb(2.25, 1.42, 0.88), lightPosition: vec(15.2, 4.8, 6.2),
    sunColor: tint(0xff9d5c), sunIntensity: 2.65, hemiSkyColor: tint(0xc99bb8),
    hemiGroundColor: tint(0x4d432a), hemiIntensity: 0.32, environmentIntensity: 0.26,
    fogDensity: 0.0135, bloomThreshold: 2.45,
    cloudLit: rgb(2.45, 1.52, 1.08), cloudShade: rgb(0.76, 0.68, 0.96),
    cloudRim: rgb(3.2, 1.85, 0.92), cloudShadowTint: tint(0x897488),
    waterSkyColor: tint(0xf5b89e), waterSunGlint: tint(0xffbe7d, 2.8),
    waterDeepBlue: tint(0x264b6e), waterShallowBlue: tint(0x639ca8),
    sunbeamColor: tint(0xffb478), sunbeamOpacity: 1.35, moteColor: tint(0xffdaa1),
    moteIntensity: 1.15, lampGlow: 0.45, nightFactor: 0,
    cool: rgb(1.05, 0.88, 1.36), warm: rgb(2.24, 1.07, 0.54),
    halo: rgb(0.56, 0.21, 0.055), haloStrength: 1.3,
  },
  night: {
    paperColor: rgb(0.022, 0.036, 0.078), lightPosition: vec(10.5, 11.5, -7),
    sunColor: tint(0xa8c8ff), sunIntensity: 0.92, hemiSkyColor: tint(0x4a699e),
    hemiGroundColor: tint(0x1b2b28), hemiIntensity: 0.42, environmentIntensity: 0.20,
    fogDensity: 0.012, bloomThreshold: 1.35,
    cloudLit: rgb(0.36, 0.44, 0.62), cloudShade: rgb(0.11, 0.15, 0.26),
    cloudRim: rgb(0.68, 0.80, 1.08), cloudShadowTint: tint(0x1c2740),
    waterSkyColor: tint(0x334d7a), waterSunGlint: tint(0x9fc2f2, 0.95),
    waterDeepBlue: tint(0x0c243d), waterShallowBlue: tint(0x224c6b),
    sunbeamColor: tint(0xa8c8ff), sunbeamOpacity: 0, moteColor: tint(0xffe28a),
    moteIntensity: 1.8, lampGlow: 1, nightFactor: 1,
    cool: rgb(0.011, 0.018, 0.053), warm: rgb(0.032, 0.039, 0.071),
    halo: rgb(0.09, 0.14, 0.26), haloStrength: 0.6,
  },
};

const hours = { dawn: 6.5, noon: 12.5, dusk: 18.25, night: 22.5 };
const stops: readonly [number, DayPeriod][] = [
  [2.5, 'night'], [hours.dawn, 'dawn'], [hours.noon, 'noon'],
  [hours.dusk, 'dusk'], [hours.night, 'night'], [26.5, 'night'],
];
type KeysOf<T> = { [K in keyof Palette]: Palette[K] extends T ? K : never }[keyof Palette];
const keys = Object.keys(noon) as (keyof Palette)[];
const colors = keys.filter((k): k is KeysOf<THREE.Color> => noon[k] instanceof THREE.Color);
const scalars = keys.filter((k): k is KeysOf<number> => typeof noon[k] === 'number');
function createFrame(mode: TimeMode) {
  const frame = { ...noon, hour: 0, mode, period: 'noon' as DayPeriod,
    lightPosition: new THREE.Vector3(), lightDirection: new THREE.Vector3() };
  for (const k of colors) frame[k] = noon[k].clone();
  return frame;
}

function createSky(f: ReturnType<typeof createFrame>) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthTest: false, depthWrite: false,
    uniforms: {
      uPaper: { value: f.paperColor }, uCool: { value: f.cool }, uWarm: { value: f.warm },
      uSunDir: { value: f.lightDirection }, uHaloColor: { value: f.halo }, uHaloStrength: { value: 1 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uPaper, uCool, uWarm, uSunDir, uHaloColor;
      uniform float uHaloStrength;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(uPaper, uCool, smoothstep(0.28, 0.78, d.y) * 0.7);
        col = mix(col, uWarm, smoothstep(0.45, 0.88, -d.y) * 0.4);
        // 高俯视看四周梦境边缘时，给下半球轻抹一层柔和的星梦渐变雾晕，避免死黑虚空感。
        float dreamMist = smoothstep(-0.08, -0.78, d.y) * (0.65 + 0.35 * sin(d.x * 2.6 + d.z * 2.1));
        col = mix(col, mix(uPaper, uCool, 0.45) * 1.15, dreamMist * 0.34);
        float halo = pow(max(dot(d, uSunDir), 0.0), 12.0) * smoothstep(0.0, 0.2, d.y);
        gl_FragColor = vec4(col + uHaloColor * (halo * uHaloStrength), 1.0);
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), material);
  dome.name = 'Paper sky dome';
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  dome.userData.skipAO = true;
  return dome;
}

function createStars() {
  const pos = [], seeds = [];
  let state = 108;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  // 上半球 260 颗夜空星辰（低视角抬头可见）
  for (let i = 0; i < 260; i++) {
    const y = 0.08 + 0.92 * random(), azimuth = 2 * Math.PI * random();
    const r = 260 * Math.sqrt(1 - y * y);
    pos.push(r * Math.cos(azimuth), 260 * y, r * Math.sin(azimuth));
    seeds.push(random(), random(), random());
  }
  // 下半球 140 颗极柔和的梦境星河微尘（高俯视看牧场四周时，呈现温柔星梦云海而非死黑虚空）
  for (let i = 0; i < 140; i++) {
    const y = -0.94 + 1.02 * random(), azimuth = 2 * Math.PI * random();
    const r = 260 * Math.sqrt(Math.max(0.01, 1 - y * y));
    pos.push(r * Math.cos(azimuth), 260 * y, r * Math.sin(azimuth));
    // aSeed.y 偏小使下半球星尘更细腻克制，不喧宾夺主
    seeds.push(random(), random() * 0.42, random());
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 3));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uNight: { value: 0 } },
    vertexShader: `
      attribute vec3 aSeed;
      uniform float uTime;
      varying float vBreath;
      varying vec3 vColor;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = 3.0 + 4.0 * aSeed.y;
        vBreath = 0.85 + 0.15 * sin(uTime * (0.5 + aSeed.y) + aSeed.x * 6.283);
        vColor = mix(vec3(1.0, 0.79, 0.50), vec3(1.0, 0.96, 0.87), smoothstep(0.0, 0.5, aSeed.z));
        vColor = mix(vColor, vec3(0.64, 0.81, 1.0), smoothstep(0.5, 1.0, aSeed.z));
      }`,
    fragmentShader: `
      uniform float uNight;
      varying float vBreath;
      varying vec3 vColor;
      void main() {
        vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
        float r = length(p);
        float ray = exp(-8.0 * min(p.x, p.y)) * 0.36;
        float ink = (exp(-5.0 * r*r) + ray) * (1.0 - smoothstep(0.58, 1.0, r));
        gl_FragColor = vec4(1.8 * vColor, min(ink, 1.0) * vBreath * uNight);
      }`,
  });
  const stars = new THREE.Points(geometry, material);
  stars.name = 'Painted stars';
  stars.renderOrder = -999;
  stars.userData.skipAO = true;
  return stars;
}

const wrap = (hour: number) => THREE.MathUtils.euclideanModulo(hour, 24);
export class DayNightSystem {
  readonly group = new THREE.Group();
  private readonly state: ReturnType<typeof createFrame>;
  readonly frame: DayNightFrame;
  readonly skyDome: ReturnType<typeof createSky>;
  readonly starfield = createStars();
  private customHour: number | null = null;
  /** 加速游戏时钟：开局从明媚清晨 7:30 晨牧时刻起步。 */
  private gameHour = 7.5;

  constructor(initialMode: TimeMode = 'auto') {
    this.state = createFrame(initialMode);
    this.frame = this.state;
    this.skyDome = createSky(this.state);
    this.group.add(this.skyDome, this.starfield);
    this.sample(this.targetHour(), 0);
  }

  setMode(mode: TimeMode): void { this.state.mode = mode; }
  getMode(): TimeMode { return this.state.mode; }
  setCustomHour(hour: number | null): void {
    this.customHour = hour !== null && Number.isFinite(hour) ? wrap(hour) : null;
  }

  private targetHour(): number {
    if (this.customHour !== null) return this.customHour;
    if (this.state.mode !== 'auto') return hours[this.state.mode];
    return this.gameHour;
  }

  update(dt: number, elapsed: number): DayNightFrame {
    if (this.customHour === null && this.state.mode === 'auto') {
      this.gameHour = wrap(this.gameHour + Math.max(0, dt) * (24 / GAME_DAY_SECONDS));
    }
    const target = this.targetHour();
    const diff = wrap(target - this.state.hour + 12) - 12;
    const remaining = diff * Math.exp(-6 * Math.max(0, dt));
    this.sample(Math.abs(remaining) < 0.0001 ? target : wrap(target - remaining), elapsed);
    return this.frame;
  }

  private sample(hour: number, elapsed: number): void {
    const h = hour < stops[0][0] ? hour + 24 : hour;
    let i = 0;
    while (i < stops.length - 2 && h >= stops[i + 1][0]) i++;
    const [start, first] = stops[i], [end, next] = stops[i + 1];
    const a = palettes[first], b = palettes[next];
    const t = (1 - Math.cos(Math.PI * (h - start) / (end - start))) / 2;
    const f = this.state;
    f.hour = hour;
    f.period = t < 0.5 ? first : next;
    for (const k of colors) f[k].lerpColors(a[k], b[k], t);
    for (const k of scalars) f[k] = THREE.MathUtils.lerp(a[k], b[k], t);
    // Keep the path unlit all afternoon, then light it in the last part of dusk.
    if (first === 'noon') f.lampGlow = b.lampGlow * THREE.MathUtils.smoothstep(h, 16.75, end);
    f.lightPosition.lerpVectors(a.lightPosition, b.lightPosition, t);
    f.lightDirection.copy(f.lightPosition).normalize();
    if (t > 0 && t < 1) f.lightPosition.copy(f.lightDirection).multiplyScalar(
      THREE.MathUtils.lerp(a.lightPosition.length(), b.lightPosition.length(), t));
    this.skyDome.material.uniforms.uHaloStrength.value = f.haloStrength;
    this.starfield.visible = f.nightFactor > 0;
    this.starfield.material.uniforms.uNight.value = f.nightFactor;
    this.starfield.material.uniforms.uTime.value = elapsed;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.clear();
    this.skyDome.geometry.dispose();
    this.skyDome.material.dispose();
    this.starfield.geometry.dispose();
    this.starfield.material.dispose();
  }
}
