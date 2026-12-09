/// <reference types="vite/client" />

import './style.css';
import * as THREE from 'three';
import { Engine } from './core/engine';
import { PastureCamera } from './core/camera';
import { PastureDiorama } from './world/diorama';
import { DayNightSystem, type DayNightFrame, type TimeMode } from './world/dayNight';
import { PastureLanterns } from './world/lanterns';
import { PastureProps } from './world/props';
import { WindTrails } from './world/windTrails';
import { SheepFlock } from './entities/sheepAI';
import { setSheepSunDirection } from './entities/sheepMesh';
import { WoolBallSystem } from './entities/woolBall';
import { PasturePointerController } from './interaction/pointer';
import { CornerControls } from './ui/cornerControls';
import { BreedCodexPanel } from './ui/breedCodex';
import { SheepToolbar } from './ui/sheepToolbar';
import { TransientWoolHud } from './ui/transientHud';
import type { SheepTraitId } from './entities/sheepBreeds';
import {
  SaveSystem,
  MIN_OFFLINE_SECONDS,
  settleOfflineProgress,
  type OfflineSettlementSummary,
  type PastureSaveData,
  type SavedSheep,
} from './systems/saveSystem';

const DEFAULT_SUN_DIRECTION = new THREE.Vector3(-13, 8.5, 6.5).normalize();

/** 程序化暖天光环境（IBL）：淡蓝天顶 + 米白地平线 + 暖绿地表 + 柔和太阳高光。 */
function createEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const geometry = new THREE.SphereGeometry(1, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSky: { value: new THREE.Color(0xb2d4f0) },
      uHorizon: { value: new THREE.Color(0xeee5d6) },
      uGround: { value: new THREE.Color(0x4c6838) },
      uSunDir: { value: DEFAULT_SUN_DIRECTION },
      uSun: { value: new THREE.Color(0xffd6a5) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSky, uHorizon, uGround, uSun, uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(uHorizon, uSky, smoothstep(0.0, 0.75, d.y));
        col = mix(uGround, col, smoothstep(-0.5, 0.06, d.y));
        float sun = pow(max(dot(d, uSunDir), 0.0), 42.0);
        col += uSun * sun * 2.4;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.04);
  pmrem.dispose();
  geometry.dispose();
  material.dispose();
  return target;
}

/** 极淡斜射暖阳光晕层：顺太阳方向轻洒在牧场上空，边缘与掠射角自动柔隐、夜晚平滑隐去。 */
function createSunbeams(timeUniform: { value: number }) {
  const group = new THREE.Group();
  group.name = 'Warm sunbeams';
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(0xffe7bd) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vViewFade;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
        vec3 viewDir = normalize(cameraPosition - worldPos.xyz);
        // Grazing angles fade out cleanly so beam cards never show hard edges while orbiting.
        vViewFade = smoothstep(0.16, 0.72, abs(dot(worldNormal, viewDir)));
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vViewFade;
      void main() {
        float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
        across = smoothstep(0.0, 1.0, across);
        across *= across;
        float vertical = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.35, vUv.y);
        float streak = 0.72 + 0.28 * sin(vUv.x * 16.0 + uTime * 0.22);
        float breath = 0.84 + 0.16 * sin(uTime * 0.42 + vUv.x * 3.1);
        float alpha = across * vertical * streak * breath * vViewFade * 0.052 * uOpacity;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });

  const up = new THREE.Vector3(0, 1, 0);
  const shaftQuat = new THREE.Quaternion();
  const spinQuat = new THREE.Quaternion();
  const geometry = new THREE.PlaneGeometry(4.8, 10.5);
  const placements: Array<[number, number, number, number]> = [
    [-2.4, 3.3, -1.2, 0.15],
    [1.6, 3.5, 0.4, 0.95],
    [-0.4, 3.1, 2.1, -0.65],
  ];
  const shafts: Array<{ mesh: THREE.Mesh; spin: number }> = [];
  for (const [x, y, z, spin] of placements) {
    const shaft = new THREE.Mesh(geometry, material);
    shaft.position.set(x, y, z);
    shaft.userData.skipAO = true;
    shaft.renderOrder = 2;
    group.add(shaft);
    shafts.push({ mesh: shaft, spin });
  }

  const setLighting = (dir: THREE.Vector3, color: THREE.Color, opacity: number) => {
    material.uniforms.uColor.value.copy(color);
    material.uniforms.uOpacity.value = opacity;
    group.visible = opacity > 0.01;
    if (!group.visible) return;
    shaftQuat.setFromUnitVectors(up, dir);
    for (const { mesh, spin } of shafts) {
      spinQuat.setFromAxisAngle(up, spin);
      mesh.quaternion.copy(shaftQuat).multiply(spinQuat);
    }
  };
  setLighting(DEFAULT_SUN_DIRECTION, new THREE.Color(0xffe7bd), 1);

  return { group, setLighting };
}

/** 阳光光尘 / 夜间萤火虫微粒：纯 GPU 缓慢漂浮，不写深度并自动跳过 GTAO。 */
function createSunMotes(timeUniform: { value: number }) {
  const count = 110;
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3);
  let state = 0x91e10da5;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = Math.sqrt(rand()) * 7.8;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = 0.35 + rand() * 2.4;
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.82;
    seeds[i * 3] = rand() * Math.PI * 2;
    seeds[i * 3 + 1] = 0.55 + rand() * 0.9;
    seeds[i * 3 + 2] = 0.65 + rand() * 0.85;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(1, 0.96, 0.82) },
      uIntensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      varying float vAlpha;
      void main() {
        float t = uTime * 0.38 * aSeed.y + aSeed.x;
        vec3 p = position;
        p.x += sin(t) * 0.42 + cos(t * 0.43) * 0.18;
        p.y += sin(t * 0.72 + aSeed.x) * 0.18;
        p.z += cos(t * 0.86) * 0.32;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((24.0 * aSeed.z) / max(1.0, -mv.z), 1.8, 7.5);
        vAlpha = (0.24 + 0.24 * sin(t * 1.45)) * smoothstep(26.0, 6.0, -mv.z);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying float vAlpha;
      void main() {
        vec2 d = gl_PointCoord - vec2(0.5);
        float r2 = dot(d, d);
        if (r2 > 0.25) discard;
        float glow = exp(-r2 * 14.0);
        gl_FragColor = vec4(uColor * uIntensity, clamp(glow * vAlpha * min(uIntensity, 1.35), 0.0, 0.95));
      }
    `,
  });
  const points = new THREE.Points(geometry, material);
  points.name = 'Sunlight pollen motes';
  points.userData.skipAO = true;
  points.frustumCulled = false;
  return {
    points,
    setAppearance: (color: THREE.Color, intensity: number) => {
      material.uniforms.uColor.value.copy(color);
      material.uniforms.uIntensity.value = intensity;
    },
  };
}

function formatScreenshotFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `108-sheep-pasture-${stamp}.png`;
}

interface SheepDebug {
  setPowerSave(enabled: boolean): void;
  isPowerSave(): boolean;
  isPaused(): boolean;
  setPostProcessing(enabled: boolean): void;
  isPostProcessing(): boolean;
  resetView(): void;
  setAllWoolGrowth(growth: number): void;
  getWoolCount(): number;
  spawnWoolBurst(): void;
  setTimeMode(mode: TimeMode): void;
  getTimeMode(): TimeMode;
  setHour(hour: number | null): void;
  getHour(): number;
  captureScreenshot(): string | null;
  saveNow(): void;
  getSaveData(): PastureSaveData | null;
  simulateOffline(seconds: number): OfflineSettlementSummary;
  resetSave(): void;
  spawnLamb: (traitId?: SheepTraitId) => void;
  previewAllBreeds: () => void;
  openCodex: (tab?: 'codex' | 'cloud') => void;
  getDiscoveredBreeds: () => string[];
}

declare global {
  interface Window {
    __sheepDebug?: SheepDebug;
  }
}

const app = document.getElementById('app');
if (!app) {
  throw new Error('缺少 #app 容器');
}

// 启动首帧前同步读档：localStorage 主存储保证 0 HUD 静默恢复且不闪烁。
const saveSystem = new SaveSystem();
const loadedSave = saveSystem.loadSync();
const initialTimeMode: TimeMode = loadedSave?.settings.timeMode ?? 'auto';
const initialPowerSave = loadedSave?.settings.powerSave ?? false;
let coins = loadedSave?.coins ?? 0;
let expansionStage: 1 | 2 | 3 = loadedSave?.expansionStage ?? 1;
let grassHealth = loadedSave?.grassHealth ?? 1;
let totalPlaySeconds = loadedSave?.totalPlaySeconds ?? 0;
const savedDecorations = loadedSave?.decorations ? loadedSave.decorations.map((d) => ({ ...d })) : [];
const discoveredBreeds = new Set<string>(
  loadedSave?.discoveredBreeds?.length ? loadedSave.discoveredBreeds : ['meadow_classic'],
);
const cloudPasture: SavedSheep[] = (loadedSave?.cloudPasture ?? []).map((sheep) => ({
  ...sheep,
  environmentSeconds: { ...sheep.environmentSeconds },
}));

const engine = new Engine({ container: app, powerSave: initialPowerSave });
let pointerController: PasturePointerController | null = null;
let codexPanel: BreedCodexPanel | null = null;
const pastureCamera = new PastureCamera({
  domElement: engine.domElement,
  aspect: Math.max(1, app.clientWidth) / Math.max(1, app.clientHeight),
  defaultDistance: 17.5,
  minDistance: 3.2,
  maxDistance: 28,
  minElevationDeg: 8,
  panBounds: { minX: -7, maxX: 7, minZ: -5.5, maxZ: 5.5 },
  canStartOrbit: (event) => pointerController?.canStartOrbit(event) ?? true,
});

// IBL 环境光 + 同步系统时间的昼夜系统（读取存档时段或默认跟随本机时间）
const dayNight = new DayNightSystem(initialTimeMode);
const initialFrame = dayNight.frame;
const backgroundColor = initialFrame.paperColor.clone();
const fog = new THREE.FogExp2(backgroundColor, initialFrame.fogDensity);
const environmentTarget = createEnvironment(engine.renderer);
engine.scene.environment = environmentTarget.texture;
engine.scene.environmentIntensity = initialFrame.environmentIntensity;
engine.scene.background = backgroundColor;
engine.scene.fog = fog;
engine.scene.add(dayNight.group);
const motesTime = { value: 0 };
const sunMotes = createSunMotes(motesTime);
const sunbeams = createSunbeams(motesTime);
engine.scene.add(sunMotes.points);
engine.scene.add(sunbeams.group);

// 拉开主光与暗部反差：昼夜系统动态驱动天光、地面反射与太阳/月光主光
const hemisphere = new THREE.HemisphereLight(
  initialFrame.hemiSkyColor.getHex(),
  initialFrame.hemiGroundColor.getHex(),
  initialFrame.hemiIntensity,
);
engine.scene.add(hemisphere);

const sun = new THREE.DirectionalLight(initialFrame.sunColor.getHex(), initialFrame.sunIntensity);
sun.position.copy(initialFrame.lightPosition);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 50;
sun.shadow.camera.left = -16;
sun.shadow.camera.right = 16;
sun.shadow.camera.top = 14;
sun.shadow.camera.bottom = -14;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.022;
sun.shadow.radius = 2.8;
engine.scene.add(sun);
engine.scene.add(sun.target);

const diorama = new PastureDiorama({
  paperColor: initialFrame.paperColor,
  sunDirection: initialFrame.lightDirection,
});
engine.scene.add(diorama.group);

const props = new PastureProps(diorama.field, environmentTarget.texture);
props.setSunDirection(initialFrame.lightDirection);
if (initialPowerSave) props.setGrassDensityScale(0.55);
diorama.setCloudShadows(props.getCloudShadows());
props.setWaterSplashHandler((x, z, strength) => diorama.addWaterRipple(x, z, strength));
engine.scene.add(props.group);

const lanterns = new PastureLanterns(diorama.field);
engine.scene.add(lanterns.group);
const lanternSpots = lanterns.getLanternSpots();

const windTrails = new WindTrails(diorama.field);
if (initialPowerSave) windTrails.setPowerSave(true);
engine.scene.add(windTrails.group);

// 启动时先做一次离线结算：得到新的羊群快照与草地恢复后的健康度。
let startupSettlement: OfflineSettlementSummary | null = null;
if (loadedSave) {
  startupSettlement = settleOfflineProgress(loadedSave, {
    field: diorama.field,
    lanternSpots,
    sakuraSpots: props.getSakuraSpots(),
    daisySpots: props.getDaisySpots(),
    cloudActive: true,
    timeMode: initialTimeMode,
  });
  if (startupSettlement.applied) {
    grassHealth = startupSettlement.grassHealthAfter;
    for (const breedId of startupSettlement.maturedBreeds) discoveredBreeds.add(breedId);
  }
}

setSheepSunDirection(initialFrame.lightDirection);
const flock = new SheepFlock(
  diorama.field,
  7,
  loadedSave
    ? (startupSettlement?.applied ? startupSettlement.updatedSheep : loadedSave.sheep)
    : undefined,
);
engine.scene.add(flock.group);
flock.setEnvironmentSpots({
  sakura: props.getSakuraSpots(),
  daisy: props.getDaisySpots(),
  cloudShadows: props.getCloudShadows(),
});
if (!loadedSave) {
  // 首局：把默认在场成年羊的品种计入已发现图鉴。
  for (const agent of flock.agents) {
    if (agent.lifeStage === 'adult') discoveredBreeds.add(agent.breedId);
  }
}
const MAX_GRASS_CONTACTS = 12;
const grassContacts = Array.from({ length: MAX_GRASS_CONTACTS }, () => ({
  x: 0, y: 0, z: 0, weight: 0, centerY: 0, yaw: 0, shake: false,
}));
const wadeCooldown = new Float32Array(MAX_GRASS_CONTACTS);
const lastSheepXZ = Array.from({ length: MAX_GRASS_CONTACTS }, () => ({
  x: 0, z: 0, ready: false,
}));
const sheepWorldPosition = new THREE.Vector3();

const woolHud = new TransientWoolHud(app);
const woolBalls = new WoolBallSystem({
  field: diorama.field,
  getTargetViewportPoint: () => woolHud.getTargetViewportPoint(),
  onArrive: (amount) => {
    woolHud.onWoolArrived(amount);
    scheduleSave();
  },
});
engine.scene.add(woolBalls.group);

if (loadedSave) {
  woolHud.setInitialCount(loadedSave.woolCount);
  for (const ball of loadedSave.restingWoolBalls) {
    woolBalls.spawnResting(ball.x, ball.z, ball.color);
  }
  if (startupSettlement?.applied) {
    for (const ball of startupSettlement.newDrops) {
      woolBalls.spawnResting(ball.x, ball.z, ball.color);
    }
  }
}

flock.setNaturalDropHandler((agent, origin) => {
  woolBalls.spawnNaturalDrop(origin, agent.woolColor);
});

const sheepToolbar = new SheepToolbar({
  container: app,
  onPet: (agent) => pointerController?.petAgent(agent),
  onShear: (agent) => {
    pointerController?.shearAgent(agent);
    scheduleSave();
  },
});

pointerController = new PasturePointerController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  field: diorama.field,
  flock,
  woolBalls,
  onSelectAgent: (agent) => sheepToolbar.show(agent),
  onSheepLand: (x, z, biome) => {
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.72);
    else props.addGrassImpulse(x, z, 1.15);
    scheduleSave();
  },
  onGroundTap: (x, z, biome) => {
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.58);
    else props.addGrassImpulse(x, z, 0.85);
  },
});

const applyPowerSave = (enabled: boolean) => {
  engine.setPowerSave(enabled);
  props.setGrassDensityScale(enabled ? 0.55 : 1);
  windTrails.setPowerSave(enabled);
  cornerControls.setPowerSave(enabled);
};

const captureCleanScreenshot = (): string | null => {
  sheepToolbar.hide();
  codexPanel?.close();
  cornerControls.setHiddenForCapture(true);
  const dataUrl = engine.captureScreenshot();
  cornerControls.setHiddenForCapture(false);
  return dataUrl;
};

const cornerControls = new CornerControls({
  container: app,
  initialTimeMode: dayNight.getMode(),
  initialPowerSave: engine.isPowerSave(),
  onTimeModeChange: (mode) => {
    dayNight.setCustomHour(null);
    dayNight.setMode(mode);
    scheduleSave();
  },
  onPowerSaveChange: (enabled) => {
    applyPowerSave(enabled);
    scheduleSave();
  },
  onCaptureScreenshot: () => {
    const dataUrl = captureCleanScreenshot();
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = formatScreenshotFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
  },
  onOpenCodex: () => codexPanel?.open('codex'),
});

codexPanel = new BreedCodexPanel({
  container: app,
  maxPasture: MAX_GRASS_CONTACTS,
  getAgents: () => flock.agents,
  getCloudPasture: () => cloudPasture,
  getDiscoveredBreeds: () => discoveredBreeds,
  onSendToCloud: (id) => {
    sheepToolbar.hide();
    const snapshot = flock.removeSheepById(id);
    if (!snapshot) return false;
    cloudPasture.push(snapshot);
    codexPanel?.refresh();
    scheduleSave();
    return true;
  },
  onReturnFromCloud: (index) => {
    if (flock.agents.length >= MAX_GRASS_CONTACTS) return false;
    const saved = cloudPasture[index];
    if (!saved) return false;
    cloudPasture.splice(index, 1);
    flock.addSheepFromSave(saved);
    codexPanel?.refresh();
    scheduleSave();
    return true;
  },
});

flock.setBreedMatureHandler((_agent, breedId) => {
  discoveredBreeds.add(breedId);
  scheduleSave();
  codexPanel?.refresh();
});

// 启动时同步存档里的省电偏好到草地密度 / 风线 / 角落开关。
if (initialPowerSave) applyPowerSave(true);

const waterLightingPayload = {
  sunDirection: initialFrame.lightDirection,
  skyColor: initialFrame.waterSkyColor,
  sunGlint: initialFrame.waterSunGlint,
  deepBlue: initialFrame.waterDeepBlue,
  shallowBlue: initialFrame.waterShallowBlue,
};
const cloudPalettePayload = {
  lit: initialFrame.cloudLit,
  shade: initialFrame.cloudShade,
  rim: initialFrame.cloudRim,
};

const applyDayNightFrame = (frame: DayNightFrame) => {
  backgroundColor.copy(frame.paperColor);
  fog.color.copy(frame.paperColor);
  fog.density = frame.fogDensity;

  sun.position.copy(frame.lightPosition);
  sun.color.copy(frame.sunColor);
  sun.intensity = frame.sunIntensity;

  hemisphere.color.copy(frame.hemiSkyColor);
  hemisphere.groundColor.copy(frame.hemiGroundColor);
  hemisphere.intensity = frame.hemiIntensity;

  engine.scene.environmentIntensity = frame.environmentIntensity;
  engine.setBloomThreshold(frame.bloomThreshold);

  diorama.setPaperColor(frame.paperColor);
  diorama.setCloudShadowTint(frame.cloudShadowTint);
  waterLightingPayload.sunDirection = frame.lightDirection;
  waterLightingPayload.skyColor = frame.waterSkyColor;
  waterLightingPayload.sunGlint = frame.waterSunGlint;
  waterLightingPayload.deepBlue = frame.waterDeepBlue;
  waterLightingPayload.shallowBlue = frame.waterShallowBlue;
  diorama.setWaterLighting(waterLightingPayload);

  props.setSunDirection(frame.lightDirection);
  cloudPalettePayload.lit = frame.cloudLit;
  cloudPalettePayload.shade = frame.cloudShade;
  cloudPalettePayload.rim = frame.cloudRim;
  props.setCloudPalette(cloudPalettePayload);

  setSheepSunDirection(frame.lightDirection);
  sunbeams.setLighting(frame.lightDirection, frame.sunbeamColor, frame.sunbeamOpacity);
  sunMotes.setAppearance(frame.moteColor, frame.moteIntensity);
  flock.setNightContext(frame.nightFactor, lanternSpots);
  flock.setPeriodContext(frame.period);
  cornerControls.setNightTheme(frame.nightFactor > 0.45);
  codexPanel?.setNightTheme(frame.nightFactor > 0.45);
};

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (codexPanel?.isOpen()) {
      codexPanel.close();
      return;
    }
    sheepToolbar.hide();
  }
});

/* ------------------------------------------------------------------ */
/* 无感自动存档与离线结算                                                */
/* ------------------------------------------------------------------ */

const AUTO_SAVE_INTERVAL_SECONDS = 15;
const SAVE_DEBOUNCE_MS = 1500;

let autoSaveElapsed = 0;
let saveTimer: number | null = null;
let hiddenAtMs: number | null = null;
let saveSuspendedAfterReset = false;

function buildSaveSnapshot(): PastureSaveData {
  return {
    version: 1,
    savedAt: Date.now(),
    totalPlaySeconds,
    woolCount: woolHud.getCount(),
    coins,
    expansionStage,
    grassHealth,
    settings: {
      timeMode: dayNight.getMode(),
      powerSave: engine.isPowerSave(),
    },
    sheep: flock.exportState(),
    restingWoolBalls: woolBalls.exportResting(),
    decorations: savedDecorations,
    discoveredBreeds: Array.from(discoveredBreeds),
    cloudPasture: cloudPasture.map((sheep) => ({
      ...sheep,
      environmentSeconds: { ...sheep.environmentSeconds },
    })),
  };
}

/** 立即同步落盘；同时取消待执行的防抖任务，避免短时间内重复写入。 */
function persistSaveNow(): void {
  if (saveSuspendedAfterReset) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  autoSaveElapsed = 0;
  saveSystem.saveSync(buildSaveSnapshot());
}

/** 交互防抖存档：1.5s 内的连续剪毛 / 拾取 / 切换只合并为一次写入。 */
function scheduleSave(): void {
  if (saveSuspendedAfterReset) return;
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    persistSaveNow();
  }, SAVE_DEBOUNCE_MS);
}

/** 对当前牧场快照做一次离线结算，并把结果原地应用到羊群 / 毛球 / 草地。 */
function settleAndApply(elapsedSeconds: number): OfflineSettlementSummary {
  const summary = settleOfflineProgress(buildSaveSnapshot(), {
    field: diorama.field,
    lanternSpots,
    sakuraSpots: props.getSakuraSpots(),
    daisySpots: props.getDaisySpots(),
    cloudActive: true,
    elapsedSecondsOverride: elapsedSeconds,
    timeMode: dayNight.getMode(),
  });
  if (summary.applied) {
    flock.applyOfflineState(summary.updatedSheep);
    grassHealth = summary.grassHealthAfter;
    for (const breedId of summary.maturedBreeds) discoveredBreeds.add(breedId);
    for (const drop of summary.newDrops) {
      woolBalls.spawnResting(drop.x, drop.z, drop.color);
    }
    codexPanel?.refresh();
  }
  return summary;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAtMs = Date.now();
    persistSaveNow();
    return;
  }
  if (hiddenAtMs === null) return;
  const elapsedSeconds = (Date.now() - hiddenAtMs) / 1000;
  hiddenAtMs = null;
  if (elapsedSeconds >= MIN_OFFLINE_SECONDS) {
    settleAndApply(elapsedSeconds);
    persistSaveNow();
  }
});

window.addEventListener('pagehide', () => persistSaveNow());
window.addEventListener('beforeunload', () => persistSaveNow());

engine.onResize((width, height) => pastureCamera.resize(width, height));
engine.onUpdate((dt, elapsed) => {
  autoSaveElapsed += dt;
  totalPlaySeconds += dt;
  if (autoSaveElapsed >= AUTO_SAVE_INTERVAL_SECONDS) persistSaveNow();

  motesTime.value = elapsed;
  const dnFrame = dayNight.update(dt, elapsed);
  applyDayNightFrame(dnFrame);
  lanterns.update(dt, elapsed, dnFrame.lampGlow);

  pastureCamera.update(dt);
  diorama.update(dt, elapsed);
  flock.update(dt, elapsed);
  pointerController?.update(dt, elapsed);
  const sheepCount = Math.min(flock.agents.length, MAX_GRASS_CONTACTS);
  for (let i = 0; i < sheepCount; i++) {
    const agent = flock.agents[i];
    agent.mesh.bodyGroup.getWorldPosition(sheepWorldPosition);
    const { x, y, z } = sheepWorldPosition;
    const contact = grassContacts[i];
    contact.x = x;
    contact.y = y;
    contact.z = z;
    // Grass uses the hoof-level origin. Petals measure their contact band from the lower torso.
    contact.centerY = y + 0.20 * agent.mesh.bodyGroup.matrixWorld.elements[5];
    contact.yaw = agent.yaw;
    contact.shake = agent.state === 'hop' || agent.externalControl;
    contact.weight = THREE.MathUtils.clamp(1 - (y - diorama.field.getGroundHeight(x, z)) / 0.65, 0, 1);

    // 小羊涉水跨溪时轻轻荡出克制单圈水纹（仅迈步时触发，避免站立堆叠过多圈）
    const prev = lastSheepXZ[i];
    const moved = prev.ready ? Math.hypot(x - prev.x, z - prev.z) : 0;
    prev.x = x;
    prev.z = z;
    prev.ready = true;
    wadeCooldown[i] = Math.max(0, wadeCooldown[i] - dt);
    if (contact.weight > 0.72 && wadeCooldown[i] <= 0 && moved > 0.005
      && diorama.field.getStreamDistance(x, z) < diorama.field.streamHalfWidth * 0.92) {
      diorama.addWaterRipple(x, z, 0.42);
      wadeCooldown[i] = 0.85;
    }
  }
  // 云端草甸增删小羊后，空出来的槽位必须归零，防止残留幽灵压草。
  for (let i = sheepCount; i < MAX_GRASS_CONTACTS; i++) {
    grassContacts[i].weight = 0;
    grassContacts[i].shake = false;
  }
  props.setSheepPositions(grassContacts);
  props.update(dt, elapsed);
  diorama.setCloudShadows(props.getCloudShadows());
  windTrails.update(dt, elapsed);
  woolBalls.update(dt, elapsed, pastureCamera.camera);
  woolHud.update(dt);
  sheepToolbar.update(dt, pastureCamera.camera);
});
engine.start(pastureCamera.camera);
applyDayNightFrame(initialFrame);
lanterns.update(0, 0, initialFrame.lampGlow);
// 启动离线结算完成后立即静默落盘一次，刷新 savedAt 基准。
persistSaveNow();

// 开发期控制台调试入口（0 HUD，不创建任何界面 DOM）
window.__sheepDebug = {
  setPowerSave: (enabled) => applyPowerSave(enabled),
  isPowerSave: () => engine.isPowerSave(),
  isPaused: () => engine.isPaused(),
  setPostProcessing: (enabled) => engine.setPostProcessing(enabled),
  isPostProcessing: () => engine.isPostProcessingEnabled(),
  resetView: () => pastureCamera.resetView(),
  setAllWoolGrowth: (growth) => flock.setAllWoolGrowth(growth),
  getWoolCount: () => woolHud.getCount(),
  spawnWoolBurst: () => {
    const first = flock.agents[0];
    if (!first) return;
    const origin = new THREE.Vector3(
      first.x,
      diorama.field.getGroundHeight(first.x, first.z) + 0.45,
      first.z,
    );
    woolBalls.spawnBurst(origin, 4, first.woolColor);
  },
  setTimeMode: (mode) => {
    dayNight.setCustomHour(null);
    dayNight.setMode(mode);
    cornerControls.setTimeMode(mode);
  },
  getTimeMode: () => dayNight.getMode(),
  setHour: (hour) => dayNight.setCustomHour(hour),
  getHour: () => dayNight.frame.hour,
  captureScreenshot: () => captureCleanScreenshot(),
  saveNow: () => persistSaveNow(),
  getSaveData: () => saveSystem.loadSync(),
  simulateOffline: (seconds) => {
    const summary = settleAndApply(seconds);
    persistSaveNow();
    return summary;
  },
  resetSave: () => {
    saveSuspendedAfterReset = true;
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveSystem.clear();
  },
  spawnLamb: (traitId) => {
    const agent = flock.spawnLamb(traitId);
    discoveredBreeds.add(agent.breedId);
    codexPanel?.refresh();
    scheduleSave();
  },
  previewAllBreeds: () => {
    flock.previewAllBreeds();
    codexPanel?.refresh();
  },
  openCodex: (tab) => codexPanel?.open(tab ?? 'codex'),
  getDiscoveredBreeds: () => Array.from(discoveredBreeds),
};
