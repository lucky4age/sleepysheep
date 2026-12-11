/// <reference types="vite/client" />

import './style.css';
import * as THREE from 'three';
import { Engine } from './core/engine';
import { PastureCamera } from './core/camera';
import { PastureNavGrid } from './core/pathfinding';
import { PastureDiorama } from './world/diorama';
import { DayNightSystem, type DayNightFrame, type TimeMode } from './world/dayNight';
import { PastureProps } from './world/props';
import { WindTrails } from './world/windTrails';
import { PastureDecorations, createDefaultWorldProps } from './world/decorations';
import { PastureFarmland, createDefaultWorldFarmlands } from './world/farmland';
import { PastureFences, createDefaultWorldFences } from './world/fences';
import { PropFactory } from './world/propFactory';
import { SheepFlock } from './entities/sheepAI';
import { setSheepSunDirection } from './entities/sheepMesh';
import { WoolBallSystem } from './entities/woolBall';
import { PasturePointerController } from './interaction/pointer';
import { DecorationPlacementController } from './interaction/placement';
import { FarmlandPlacementController } from './interaction/farmlandPlacement';
import { FencePlacementController } from './interaction/fencePlacement';
import { CornerControls } from './ui/cornerControls';
import { BreedCodexPanel } from './ui/breedCodex';
import { DebugConsole } from './ui/debugConsole';
import { EcologyInspector } from './ui/ecologyInspector';
import { ColliderDebugOverlay } from './ui/colliderDebugOverlay';
import { PathDebugOverlay } from './ui/pathDebugOverlay';
import { PropToolbar } from './ui/propToolbar';
import { SheepToolbar } from './ui/sheepToolbar';
import { TransientWoolHud } from './ui/transientHud';
import { WorldPanels, type WorldPanelKind } from './ui/worldPanels';
import type { SheepTraitId } from './entities/sheepBreeds';
import {
  WOOL_TO_COINS_RATE,
  canFulfillWoolWish,
  createDecorationSeed,
  createInitialWishes,
  evaluateExpansion,
  findEligibleSheepForWish,
  getDecorationCatalogItem,
  getStageConfig,
  isFarmlandDecorationType,
  isLinearDecorationType,
  isPlantDecorationType,
  replenishWishes,
  type DecorationType,
  type ExpansionStage,
  type PropAssetType,
  type ResidentWish,
} from './systems/progression';
import {
  SaveSystem,
  MIN_OFFLINE_SECONDS,
  settleOfflineProgress,
  type OfflineSettlementSummary,
  type PastureSaveData,
  type SavedDecoration,
  type SavedSheep,
} from './systems/saveSystem';
import {
  ECOLOGY_BOUNDS,
  EcologyField,
  type EcologyFenceSegment,
  type EcologySpot,
} from './systems/ecologyField';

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
  setShowColliders(enabled: boolean): void;
  isShowColliders(): boolean;
  setShowSheepPaths(enabled: boolean): void;
  isShowSheepPaths(): boolean;
  setShowNavMesh(enabled: boolean): void;
  isShowNavMesh(): boolean;
  setShowEcologyInspector(enabled: boolean): void;
  isShowEcologyInspector(): boolean;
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
  openWorldPanel: (kind: WorldPanelKind, wishTab?: 'wishes' | 'expansion') => void;
  setExpansionStage: (stage: ExpansionStage, instant?: boolean) => void;
  addCoins: (amount: number) => void;
  addWool: (amount: number) => void;
  getEconomyState: () => {
    woolCount: number;
    coins: number;
    expansionStage: ExpansionStage;
    completedWishCount: number;
    placedDecorationCount: number;
    inventory: Partial<Record<DecorationType, number>>;
  };
  setPlantGrowth: (progress: number) => void;
  advancePlantGrowth: (seconds: number) => void;
  placeDecoration: (
    type: DecorationType,
    x: number,
    z: number,
    opts?: { seed?: number; growthProgress?: number; yaw?: number },
  ) => string | null;
  getDecorations: () => SavedDecoration[];
  addFarmlandPlot: (
    x: number,
    z: number,
    halfWidth: number,
    halfDepth: number,
    opts?: { yaw?: number; growthProgress?: number },
  ) => string | null;
  removeFarmlandPlot: (id: string) => boolean;
  setFarmlandGrowth: (progress: number) => void;
  getFarmlands: () => ReturnType<PastureFarmland['exportSaveData']>;
  /** 摇响第一座可见的小木铃铛并唤羊，返回被唤动的小羊数。 */
  ringBell: () => number;
  getEcologySummary: () => {
    averageGrassLush: number;
    sheep: ReturnType<typeof flock.getEcologySummary>;
  };
  sampleEcology: (x: number, z: number) => ReturnType<typeof ecologyField.sample>;
  consumeGrass: (x: number, z: number, amount?: number) => number;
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
let expansionStage: ExpansionStage = loadedSave?.expansionStage ?? 1;
let grassHealth = loadedSave?.grassHealth ?? 1;
let totalPlaySeconds = loadedSave?.totalPlaySeconds ?? 0;
let completedWishCount = loadedSave?.completedWishCount ?? 0;
const decorationInventory: Partial<Record<DecorationType, number>> = {
  ...(loadedSave?.decorationInventory ?? {}),
};
const discoveredBreeds = new Set<string>(
  loadedSave?.discoveredBreeds?.length ? loadedSave.discoveredBreeds : ['meadow_classic'],
);
let activeWishes: ResidentWish[] = loadedSave?.wishes?.length
  ? loadedSave.wishes.map((w) => ({ ...w }))
  : createInitialWishes();
const cloudPasture: SavedSheep[] = (loadedSave?.cloudPasture ?? []).map((sheep) => ({
  ...sheep,
  environmentSeconds: { ...sheep.environmentSeconds },
}));
const initialStageConfig = getStageConfig(expansionStage);

const engine = new Engine({ container: app, powerSave: initialPowerSave });
let pointerController: PasturePointerController | null = null;
let codexPanel: BreedCodexPanel | null = null;
let worldPanels: WorldPanels | null = null;
let debugConsole: DebugConsole | null = null;
let dioramaRef: PastureDiorama | null = null;
const clampCameraTargetToPasture = (x: number, z: number): { x: number; z: number } => {
  const field = dioramaRef?.field;
  if (!field) return { x, z };
  const MIN_MASK = 0.48;
  if (field.getIslandMask(x, z) >= MIN_MASK) return { x, z };
  // 指向当前阶段实心草地中心做 8 次二分投影，保证镜头注视点永不漂出岛外看到空白。
  const anchorX = expansionStage === 1 ? 2.4 : expansionStage === 2 ? 3.2 : -3.2;
  const anchorZ = expansionStage === 1 ? -2.4 : expansionStage === 2 ? 1.2 : 0.2;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) * 0.5;
    const mx = THREE.MathUtils.lerp(anchorX, x, mid);
    const mz = THREE.MathUtils.lerp(anchorZ, z, mid);
    if (field.getIslandMask(mx, mz) >= MIN_MASK) lo = mid;
    else hi = mid;
  }
  return {
    x: THREE.MathUtils.lerp(anchorX, x, lo),
    z: THREE.MathUtils.lerp(anchorZ, z, lo),
  };
};
const pastureCamera = new PastureCamera({
  domElement: engine.domElement,
  aspect: Math.max(1, app.clientWidth) / Math.max(1, app.clientHeight),
  defaultDistance: initialStageConfig.defaultCameraDistance,
  minDistance: 3.2,
  onUserPan: () => {
    if (followedSheepId !== null) {
      followedSheepId = null;
      ecologyInspector?.refreshNow();
    }
  },
  maxDistance: 30,
  minElevationDeg: 8,
  panBounds: initialStageConfig.panBounds,
  clampTarget: clampCameraTargetToPasture,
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
sun.shadow.camera.top = 15;
sun.shadow.camera.bottom = -15;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.022;
sun.shadow.radius = 2.8;
engine.scene.add(sun);
engine.scene.add(sun.target);

const diorama = new PastureDiorama({
  paperColor: initialFrame.paperColor,
  sunDirection: initialFrame.lightDirection,
  initialStage: expansionStage,
});
dioramaRef = diorama;
engine.setStageClipUniform(diorama.getExpansionProgressUniform());
engine.scene.add(diorama.group);

const props = new PastureProps(
  diorama.field,
  environmentTarget.texture,
  diorama.getExpansionProgressUniform(),
  diorama.getFarmlandUniforms(),
);
props.setPaperColor(initialFrame.paperColor);
props.setSunDirection(initialFrame.lightDirection);
if (initialPowerSave) props.setGrassDensityScale(0.55);
diorama.setCloudShadows(props.getCloudShadows());
props.setWaterSplashHandler((x, z, strength) => diorama.addWaterRipple(x, z, strength));
engine.scene.add(props.group);

// 动态耕地/麦田系统（Step 2.3e）：初始 Stage 2 东南谷地保留由 5 块小麦田拼成的原生示范麦田，每小块均可自由退田或另辟新田。
const initialFarmlands = (() => {
  const saved = loadedSave?.farmlands ?? [];
  if (!loadedSave || !loadedSave.worldFarmlandsSeeded) {
    const defaults = createDefaultWorldFarmlands();
    const existingIds = new Set(saved.map((p) => p.id));
    return [...saved, ...defaults.filter((p) => !existingIds.has(p.id))];
  }
  // 将旧版单一大块原生示范麦田平滑迁移为 5 块可单独退田的小麦田拼块
  if (saved.some((p) => p.id === 'native-se-wheat-field')) {
    const rest = saved.filter((p) => p.id !== 'native-se-wheat-field');
    const defaults = createDefaultWorldFarmlands();
    const existingIds = new Set(rest.map((p) => p.id));
    return [...rest, ...defaults.filter((p) => !existingIds.has(p.id))];
  }
  return saved;
})();

const farmland = new PastureFarmland(
  diorama.field,
  props.getFieldWindUniforms(),
  diorama.getFarmlandUniforms(),
  (slots) => diorama.setFarmlandSlots(slots),
  diorama.getExpansionProgressUniform(),
  environmentTarget.texture,
);
farmland.setPaperColor(initialFrame.paperColor);
farmland.loadFromSave(initialFarmlands);
engine.scene.add(farmland.group);

// 高精共享资产工厂：全场景可动实体共用同一套几何体与材质。
const propFactory = new PropFactory({ environment: environmentTarget.texture });

// 首次开局或旧存档升级时，将原生樱花树/绿树/路灯/河石/雏菊/心愿看板/园艺推车统一实体化入库。
const initialDecorations: SavedDecoration[] = (() => {
  if (!loadedSave?.worldPropsSeeded) {
    return [
      ...createDefaultWorldProps(diorama.field),
      ...(loadedSave?.decorations ?? []),
    ];
  }
  const savedList = loadedSave.decorations ?? [];
  let result: SavedDecoration[];
  // 西岸北部樱花林 + 南部开阔空地布景迁移：仅刷新西岸原生植物/河石（保留东岸布局与玩家全部自购装饰）。
  if (!savedList.some((d) => d.id === 'native-sakura-n1')) {
    const freshDefaults = createDefaultWorldProps(diorama.field);
    const keepSaved = savedList.filter((d) => !(d.id.startsWith('native-') && d.x < -4.2));
    const existingIds = new Set(keepSaved.map((d) => d.id));
    const freshWest = freshDefaults.filter(
      (d) => d.id.startsWith('native-') && d.x < -4.2 && !existingIds.has(d.id),
    );
    result = [...keepSaved, ...freshWest];
  } else {
    result = savedList;
  }
  // 牧场小木铃铛为 2 阶推车解锁道具；玩家已摆放或库存中的铃铛原样保留，不再为旧存档自动补塞。
  return result;
})();

const decorations = new PastureDecorations(diorama.field, propFactory, initialDecorations);
engine.scene.add(decorations.group);

const initialFences = (() => {
  const saved = loadedSave?.fences ?? [];
  if (!loadedSave || !loadedSave.worldFencesSeeded) {
    const defaults = createDefaultWorldFences(diorama.field);
    const existingIds = new Set(saved.map((f) => f.id));
    return [...saved, ...defaults.filter((f) => !existingIds.has(f.id))];
  }
  return saved;
})();

const fences = new PastureFences(
  diorama.field,
  propFactory,
  initialFences,
  loadedSave?.gates ?? [],
);
engine.scene.add(fences.group);

const colliderOverlay = new ColliderDebugOverlay({
  field: diorama.field,
  getBridgeSurfaceHeight: (x, z) => props.getBridgeSurfaceHeight(x, z),
  getSolidObstacles: () => [
    ...decorations.getSolidObstacles(),
    ...fences.getSolidObstacles(),
    ...props.getSheepStaticObstacles().filter((o) => o.kind === 'box' || o.radius > 0.12),
  ],
  getFlowerObstacles: () => decorations.getVisibleAll()
    .filter((d) => d.type === 'flower_patch')
    .map((d) => ({ kind: 'circle' as const, x: d.x, z: d.z, radius: 0.22 })),
  getBridgeRailObstacles: () => props.getBridgeRailObstacles(),
  getBridgeWaypoints: () => props.getBridgeWaypoints(),
  getSheep: () => flock.agents.map((a) => ({ x: a.x, z: a.z, yaw: a.yaw, lifeStage: a.lifeStage })),
});
engine.scene.add(colliderOverlay.group);

const pathOverlay = new PathDebugOverlay({
  field: diorama.field,
  getBridgeSurfaceHeight: (x, z) => props.getBridgeSurfaceHeight(x, z),
  getPaths: () => flock.getDebugPaths(),
});
engine.scene.add(pathOverlay.group);

const syncWishNotes = () => {
  decorations.setWishNoteTints(activeWishes.map((w) => w.noteTint));
};
syncWishNotes();

const getAllLanternSpots = () => decorations.getLanternSpots();
const getAllSakuraSpots = () => decorations.getSakuraSpots();
const getAllDaisySpots = () => decorations.getDaisySpots();

const windTrails = new WindTrails(diorama.field);
if (initialPowerSave) windTrails.setPowerSave(true);
engine.scene.add(windTrails.group);

// 启动时先做一次离线结算：得到新的羊群快照与草地恢复后的健康度。
let startupSettlement: OfflineSettlementSummary | null = null;
if (loadedSave) {
  startupSettlement = settleOfflineProgress(loadedSave, {
    field: diorama.field,
    lanternSpots: getAllLanternSpots(),
    sakuraSpots: getAllSakuraSpots(),
    daisySpots: getAllDaisySpots(),
    cloudActive: true,
    timeMode: initialTimeMode,
  });
  if (startupSettlement.applied) {
    grassHealth = startupSettlement.grassHealthAfter;
    for (const breedId of startupSettlement.maturedBreeds) discoveredBreeds.add(breedId);
    decorations.applyOfflineState(startupSettlement.updatedDecorations);
    farmland.loadFromSave(startupSettlement.updatedFarmlands);
  }
}

setSheepSunDirection(initialFrame.lightDirection);
const flock = new SheepFlock(
  diorama.field,
  initialStageConfig.maxSheep,
  loadedSave
    ? (startupSettlement?.applied ? startupSettlement.updatedSheep : loadedSave.sheep)
    : undefined,
);
engine.scene.add(flock.group);
flock.setBridgeHeightSampler((x, z) => props.getBridgeSurfaceHeight(x, z));
flock.setBridgeWaypointsProvider(() => props.getBridgeWaypoints());
const getAllSolidObstacles = () => [
  ...decorations.getSolidObstacles(),
  ...fences.getSolidObstacles(),
  ...props.getSheepStaticObstacles(),
];

// 寻路动态障碍层：仅含玩家可增删/移动/开关锁的物件；桥护栏与村口路牌已随真实静态 Mesh 喂给 threeToTileCache，不再重复注入。
const getDynamicNavObstacles = () => [
  ...decorations.getSolidObstacles(),
  ...fences.getSolidObstacles(),
];

const navGrid = new PastureNavGrid({
  field: diorama.field,
  getStaticMeshes: () => [diorama.terrainMesh, ...props.getNavStaticMeshes()],
  getObstacles: getDynamicNavObstacles,
  getBridgeSurfaceHeight: (x, z) => props.getBridgeSurfaceHeight(x, z),
});
navGrid.attachDebugHelper(engine.scene);

flock.setObstacleProvider(getAllSolidObstacles);
flock.setNavGrid(navGrid);

// Step 2.4a：活生态感知场，桥接草海局部啃食贴图与小羊的 Utility AI / 饮水涟漪。
const ecologyField = new EcologyField(diorama.field);
props.setGrassLushMap(ecologyField.getGrassLushTexture(), ECOLOGY_BOUNDS);
diorama.setGrassLushMap(ecologyField.getGrassLushTexture(), ECOLOGY_BOUNDS);
flock.setEcologyField(ecologyField);
flock.setWaterSipHandler((x, z, strength) => diorama.addWaterRipple(x, z, strength));
if (startupSettlement?.applied) {
  ecologyField.applyOfflineRecovery(startupSettlement.elapsedSeconds);
}

// 开发期「小羊生态属性观察面板」：平时 0 HUD，仅在调试开关打开时显示。
const ecologyInspector = new EcologyInspector({
  container: app,
  getData: () => ({
    hour: dayNight.frame.hour,
    period: dayNight.frame.period,
    averageGrassLush: ecologyField.getAverageGrassLush(),
    sheep: flock.getInspectorSnapshots(),
    selectedSheepId,
    followedSheepId,
  }),
  onSelectSheep: (id) => {
    if (id === null) {
      sheepToolbar.hide();
      setSelectedSheep(null);
    } else {
      setSelectedSheep(id);
    }
  },
  onFocusSheep: (id) => {
    if (followedSheepId === id) {
      followedSheepId = null;
      ecologyInspector.refreshNow();
      return;
    }
    const agent = flock.agents.find((s) => s.id === id);
    if (!agent) return;
    followedSheepId = id;
    pastureCamera.focusOn(agent.x, agent.z, 7.6, agent.mesh.root.position.y + 0.32);
    ecologyInspector.refreshNow();
  },
  onRosterChange: () => debugConsole?.refresh(),
  onClose: () => debugConsole?.refresh(),
});

// Step 2.4a 精修：点选小羊 ↔ 左侧生态面板的双向同步（脚底光环 + 原地展开 + 跟踪镜头）。
let selectedSheepId: number | null = null;
let followedSheepId: number | null = null;
const setSelectedSheep = (id: number | null): void => {
  selectedSheepId = id;
  if (followedSheepId !== null && followedSheepId !== id) {
    followedSheepId = null;
  }
  flock.setSelectedSheepId(id);
  // 即使花名册收起，也要立刻弹出或收起单羊浮卡。
  ecologyInspector.refreshNow();
};

// 复用的每帧生态快照（避免重型分配），在 flock.update 之前刷新。
const ecologySnapshot = {
  nightFactor: 0,
  noonFactor: 0,
  sakuraTrees: [] as EcologySpot[],
  greenTrees: [] as EcologySpot[],
  lanterns: [] as EcologySpot[],
  daisies: [] as EcologySpot[],
  riverStones: [] as EcologySpot[],
  windmills: [] as EcologySpot[],
  farmlands: [] as EcologySpot[],
  fences: [] as EcologyFenceSegment[],
  sheep: [] as Array<{ id: number; x: number; z: number }>,
};
/** 新摆件/篱笆/木门/麦田落位时，唤醒附近好奇小羊并刷新静态生态场。 */
const notifyPlacementNovelty = (x: number, z: number): void => {
  ecologyField.notifyNovelty(x, z);
  ecologyField.markStaticDirty();
};

const syncEnvironmentSpots = () => {
  navGrid.markDirty();
  flock.setEnvironmentSpots({
    sakura: getAllSakuraSpots(),
    daisy: getAllDaisySpots(),
    cloudShadows: props.getCloudShadows(),
  });
  props.setSakuraCanopies(decorations.getSakuraCanopies());
  ecologyField.markStaticDirty();
};
syncEnvironmentSpots();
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

const propToolbar = new PropToolbar({
  container: app,
  onToggleRotate: (handle) => {
    placementController.startRotateMode(handle.id);
  },
  onOpenEntry: (handle) => {
    if (handle.type !== 'wish_board' && handle.type !== 'garden_cart') return;
    placementController.stopRotateMode();
    decorations.triggerTapBounce(handle.id);
    sheepToolbar.hide();
    setSelectedSheep(null);
    codexPanel?.close();
    worldPanels?.open(handle.type);
  },
  onRecall: (handle) => {
    if (!handle.removable || handle.type === 'wish_board' || handle.type === 'garden_cart') return;
    placementController.stopRotateMode();
    const removed = decorations.removeDecoration(handle.id);
    if (!removed) return;
    decorationInventory[handle.type] = (decorationInventory[handle.type] ?? 0) + 1;
    props.addGrassImpulse(handle.x, handle.z, 0.85);
    syncEnvironmentSpots();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
  },
  onToggleGateSwing: (handle) => {
    if (handle.kind !== 'gate') return;
    fences.toggleGateSwing(handle.id);
  },
  onToggleGateLock: (handle) => {
    if (handle.kind !== 'gate') return;
    fences.toggleGateLock(handle.id);
    navGrid.markDirty();
    ecologyField.markStaticDirty();
    // 同步头顶动作条的上锁 / 解锁按钮状态。
    propToolbar.showFence(handle, () => fences.getEntityAnchor(handle.id));
    scheduleSave();
  },
  onRingBell: (handle) => {
    const pos = decorations.ringBell(handle.id);
    if (!pos) return;
    props.addGrassImpulse(pos.x, pos.z, 0.95);
    flock.callToPoint(pos.x, pos.z);
  },
  onRecallFence: (handle) => {
    const removed = fences.removeEntity(handle.id);
    if (!removed) return;
    decorationInventory[removed.type] = (decorationInventory[removed.type] ?? 0) + 1;
    props.addGrassImpulse(handle.midX, handle.midZ, 0.8);
    navGrid.markDirty();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
  },
  onRetireFarmland: (handle) => {
    farmlandPlacement.setSelectedPlot(null);
    const result = farmland.removePlot(handle.id);
    if (!result.removed) return;
    if (!result.wasNative) {
      decorationInventory.wheat_field = (decorationInventory.wheat_field ?? 0) + 1;
    }
    props.addGrassImpulse(handle.x, handle.z, 1.05);
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
  },
});

let nextDecoSeq = 1;
const createDecorationId = (type: DecorationType): string =>
  `${type}-${Date.now().toString(36)}-${nextDecoSeq++}`;

const placementController = new DecorationPlacementController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  scene: engine.scene,
  field: diorama.field,
  decorations,
  getFixedObstacles: () => props.getPlacementObstacles(),
  onTapExisting: (handle) => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    farmlandPlacement.setSelectedPlot(null);
    decorations.triggerTapBounce(handle.id);
    propToolbar.show(handle);
    propToolbar.setRotating(placementController.getRotatingId() === handle.id);
  },
  onDoubleTapExisting: (handle) => {
    if (handle.type !== 'wish_board' && handle.type !== 'garden_cart') return;
    placementController.stopRotateMode();
    propToolbar.hide();
    sheepToolbar.hide();
    setSelectedSheep(null);
    codexPanel?.close();
    decorations.triggerTapBounce(handle.id);
    worldPanels?.open(handle.type);
  },
  onRotateModeChange: (rotatingId) => {
    propToolbar.setRotating(rotatingId !== null && propToolbar.getTargetId() === rotatingId);
  },
  onFinishRotate: () => {
    scheduleSave();
  },
  onBeginLiftExisting: () => {
    placementController.stopRotateMode();
    propToolbar.hide();
  },
  onPlaceNew: (type, x, z, yaw) => {
    const owned = decorationInventory[type] ?? 0;
    if (owned <= 0) return;
    if (owned <= 1) delete decorationInventory[type];
    else decorationInventory[type] = owned - 1;
    // 每株新植物绑定独立随机种子，并从幼苗开始平滑生长。
    const seed = createDecorationSeed();
    const growthProgress = isPlantDecorationType(type) ? 0 : 1;
    decorations.addDecoration({
      id: createDecorationId(type),
      type,
      x,
      z,
      yaw,
      seed,
      growthProgress,
      removable: true,
    }, true);
    props.addGrassImpulse(x, z, 1.05);
    notifyPlacementNovelty(x, z);
    syncEnvironmentSpots();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
  },
  onMoveExisting: (_id, x, z) => {
    props.addGrassImpulse(x, z, 0.95);
    syncEnvironmentSpots();
    scheduleSave();
  },
  onRecallExisting: (_id, type) => {
    decorationInventory[type] = (decorationInventory[type] ?? 0) + 1;
    syncEnvironmentSpots();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
  },
});

const fencePlacement = new FencePlacementController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  scene: engine.scene,
  field: diorama.field,
  fences,
  getBlockingObstacles: () => [
    ...decorations.getSolidObstacles(),
    ...props.getSheepStaticObstacles(),
  ],
  onPlaceFence: (x1, z1, x2, z2) => {
    const owned = decorationInventory.wooden_fence ?? 0;
    if (owned <= 0) return false;
    if (owned <= 1) delete decorationInventory.wooden_fence;
    else decorationInventory.wooden_fence = owned - 1;
    fences.addFence(x1, z1, x2, z2, { animate: true });
    props.addGrassImpulse((x1 + x2) * 0.5, (z1 + z2) * 0.5, 0.9);
    notifyPlacementNovelty((x1 + x2) * 0.5, (z1 + z2) * 0.5);
    navGrid.markDirty();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
    return (decorationInventory.wooden_fence ?? 0) > 0;
  },
  onPlaceGate: (x1, z1, x2, z2) => {
    const owned = decorationInventory.wooden_gate ?? 0;
    if (owned <= 0) return false;
    if (owned <= 1) delete decorationInventory.wooden_gate;
    else decorationInventory.wooden_gate = owned - 1;
    fences.addGate(x1, z1, x2, z2, { animate: true });
    props.addGrassImpulse((x1 + x2) * 0.5, (z1 + z2) * 0.5, 0.95);
    notifyPlacementNovelty((x1 + x2) * 0.5, (z1 + z2) * 0.5);
    navGrid.markDirty();
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
    return (decorationInventory.wooden_gate ?? 0) > 0;
  },
  onTapExisting: (handle) => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    farmlandPlacement.setSelectedPlot(null);
    placementController.stopRotateMode();
    propToolbar.showFence(handle, () => fences.getEntityAnchor(handle.id));
  },
  onCancel: () => {
    debugConsole?.refresh();
  },
});

const farmlandPlacement = new FarmlandPlacementController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  scene: engine.scene,
  field: diorama.field,
  farmland,
  getBlockingObstacles: () => [
    ...decorations.getSolidObstacles(),
    ...fences.getSolidObstacles(),
    ...props.getSheepStaticObstacles(),
  ],
  onPlacePlot: (x, z, halfWidth, halfDepth, yaw) => {
    const owned = decorationInventory.wheat_field ?? 0;
    if (owned <= 0) return false;
    const added = farmland.addPlot({ x, z, halfWidth, halfDepth, yaw, growthProgress: 0 });
    if (!added) return false;
    if (owned <= 1) delete decorationInventory.wheat_field;
    else decorationInventory.wheat_field = owned - 1;
    props.addGrassImpulse(x, z, 1.15);
    notifyPlacementNovelty(x, z);
    worldPanels?.refresh();
    debugConsole?.refresh();
    scheduleSave();
    return (decorationInventory.wheat_field ?? 0) > 0;
  },
  onTapExisting: (handle) => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    placementController.stopRotateMode();
    farmlandPlacement.setSelectedPlot(handle);
    propToolbar.showFarmland(handle, () => {
      const fresh = farmland.getPlotById(handle.id);
      if (!fresh) return null;
      const p = fresh.getWorldAnchor();
      return { x: p.x, y: p.y, z: p.z };
    });
  },
  onCancel: () => {
    debugConsole?.refresh();
  },
});

pointerController = new PasturePointerController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  scene: engine.scene,
  field: diorama.field,
  flock,
  woolBalls,
  onSelectAgent: (agent, reason) => {
    propToolbar.hide();
    farmlandPlacement.setSelectedPlot(null);
    sheepToolbar.show(agent);
    // 与当前小羊撸毛/剪毛/拎起互动时仅收起头顶操作条，保持左侧生态观察的选中焦点与脚底光环。
    if (agent) {
      setSelectedSheep(agent.id);
    } else if (reason !== 'interact') {
      setSelectedSheep(null);
    }
  },
  onSheepLand: (x, z, biome) => {
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.72);
    else props.addGrassImpulse(x, z, 1.15);
    scheduleSave();
  },
  onGroundTap: (x, z, biome) => {
    propToolbar.hide();
    farmlandPlacement.setSelectedPlot(null);
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.58);
    else props.addGrassImpulse(x, z, 0.85);
  },
  isExternalBusy: () =>
    placementController.isBusy()
    || fencePlacement.isBusy()
    || farmlandPlacement.isActive(),
  tryExternalPointerDown: (event, ray) =>
    placementController.tryBeginExistingPointerDown(event, ray)
    || fencePlacement.tryBeginExistingPointerDown(event, ray)
    || farmlandPlacement.tryBeginExistingPointerDown(event, ray),
  hasExternalHover: (ray) =>
    placementController.hitDecorationAtRay(ray) !== null
    || fencePlacement.hitFenceAtRay(ray) !== null
    || farmlandPlacement.hitPlotAtRay(ray) !== null,
  getBridgeSurfaceHeight: (x, z) => props.getBridgeSurfaceHeight(x, z),
  getSolidObstacles: () => [
    ...decorations.getSolidObstacles(),
    ...fences.getSolidObstacles(),
    ...props.getSheepStaticObstacles(),
  ],
});

const applyExpansionStage = (nextStage: ExpansionStage, instant = false): void => {
  const prevStage = expansionStage;
  expansionStage = nextStage;
  const cfg = getStageConfig(nextStage);
  diorama.setExpansionStage(nextStage, instant);
  pastureCamera.setPanBounds(cfg.panBounds);
  pastureCamera.setDefaultDistance(cfg.defaultCameraDistance, !instant);
  codexPanel?.setMaxPasture(cfg.maxSheep);
  activeWishes = replenishWishes(activeWishes, expansionStage, completedWishCount, discoveredBreeds);
  syncWishNotes();
  syncEnvironmentSpots();
  worldPanels?.refresh();

  if (!instant && nextStage > prevStage) {
    if (nextStage === 2) {
      pastureCamera.focusOn(4.2, 3.8, 13.4);
      woolHud.showNotice('东南麦田谷地已苏醒 · 牧场上限提升至 8 只小羊');
    } else if (nextStage === 3) {
      const bc = props.getBridgeCenter();
      pastureCamera.focusOn(bc.x - 3.2, bc.z - 0.4, 14.8);
      woolHud.showNotice('小木桥已落成 · 西北樱花丘陵开放 · 上限 12 只小羊');
    }
  }
};

const applyPowerSave = (enabled: boolean) => {
  engine.setPowerSave(enabled);
  props.setGrassDensityScale(enabled ? 0.55 : 1);
  windTrails.setPowerSave(enabled);
  cornerControls.setPowerSave(enabled);
};

const captureCleanScreenshot = (): string | null => {
  sheepToolbar.hide();
  propToolbar.hide();
  codexPanel?.close();
  worldPanels?.close();
  placementController.stopRotateMode();
  placementController.cancelPlacement();
  fencePlacement.cancel();
  farmlandPlacement.cancel();
  farmlandPlacement.setSelectedPlot(null);
  cornerControls.setHiddenForCapture(true);
  debugConsole?.setHiddenForCapture(true);
  ecologyInspector.setCaptured(true);
  // 截图同步渲染一帧，必须在 render 前立即隐藏光环（仅视觉隐藏，保留选中状态）。
  flock.setSelectionRingHidden(true);
  const wasColliderVisible = colliderOverlay.isEnabled();
  const wasPathVisible = pathOverlay.isEnabled();
  const wasNavMeshVisible = navGrid.isDebugMeshVisible();
  if (wasColliderVisible) colliderOverlay.setEnabled(false);
  if (wasPathVisible) pathOverlay.setEnabled(false);
  if (wasNavMeshVisible) navGrid.setDebugMeshVisible(false);
  const dataUrl = engine.captureScreenshot();
  if (wasColliderVisible) colliderOverlay.setEnabled(true);
  if (wasPathVisible) pathOverlay.setEnabled(true);
  if (wasNavMeshVisible) navGrid.setDebugMeshVisible(true);
  flock.setSelectionRingHidden(false);
  cornerControls.setHiddenForCapture(false);
  debugConsole?.setHiddenForCapture(false);
  ecologyInspector.setCaptured(false);
  return dataUrl;
};

const cornerControls = new CornerControls({
  container: app,
  initialTimeMode: dayNight.getMode(),
  initialPowerSave: engine.isPowerSave(),
  onTimeModeChange: (mode) => {
    dayNight.setCustomHour(null);
    dayNight.setMode(mode);
    debugConsole?.refresh();
    scheduleSave();
  },
  onPowerSaveChange: (enabled) => {
    applyPowerSave(enabled);
    debugConsole?.refresh();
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
  onOpenCodex: () => {
    setSelectedSheep(null);
    codexPanel?.open('codex');
  },
  onToggleDebug: () => debugConsole?.toggle(),
});

codexPanel = new BreedCodexPanel({
  container: app,
  maxPasture: initialStageConfig.maxSheep,
  getAgents: () => flock.agents,
  getCloudPasture: () => cloudPasture,
  getDiscoveredBreeds: () => discoveredBreeds,
  onSendToCloud: (id) => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    const snapshot = flock.removeSheepById(id);
    if (!snapshot) return false;
    cloudPasture.push(snapshot);
    codexPanel?.refresh();
    worldPanels?.refresh();
    scheduleSave();
    return true;
  },
  onReturnFromCloud: (index) => {
    const stageLimit = getStageConfig(expansionStage).maxSheep;
    if (flock.agents.length >= stageLimit) return false;
    const saved = cloudPasture[index];
    if (!saved) return false;
    cloudPasture.splice(index, 1);
    flock.addSheepFromSave(saved);
    codexPanel?.refresh();
    worldPanels?.refresh();
    scheduleSave();
    return true;
  },
});

worldPanels = new WorldPanels({
  container: app,
  getState: () => ({
    woolCount: woolHud.getCount(),
    coins,
    expansionStage,
    wishes: activeWishes,
    completedWishCount,
    discoveredBreedCount: discoveredBreeds.size,
    placedDecorationCount: decorations.getCount(),
    inventory: decorationInventory,
    sheepList: flock.agents.map((a) => ({
      id: a.id,
      lifeStage: a.lifeStage,
      breedId: a.breedId,
      woolGrowth: a.woolGrowth,
    })),
  }),
  onFulfillWoolWish: (wishId) => {
    const idx = activeWishes.findIndex((w) => w.id === wishId);
    if (idx < 0) return false;
    const wish = activeWishes[idx];
    if (!canFulfillWoolWish(wish, woolHud.getCount())) return false;
    const req = wish.woolRequired ?? 0;
    if (!woolHud.spendWool(req)) return false;
    coins += wish.rewardCoins;
    completedWishCount += 1;
    activeWishes.splice(idx, 1);
    activeWishes = replenishWishes(activeWishes, expansionStage, completedWishCount, discoveredBreeds);
    syncWishNotes();
    scheduleSave();
    return true;
  },
  onFulfillAdoptWish: (wishId, sheepId) => {
    const idx = activeWishes.findIndex((w) => w.id === wishId);
    if (idx < 0) return false;
    const wish = activeWishes[idx];
    const eligible = findEligibleSheepForWish(
      wish,
      flock.agents.map((a) => ({ id: a.id, lifeStage: a.lifeStage, breedId: a.breedId })),
    );
    if (!eligible.some((e) => e.id === sheepId)) return false;
    sheepToolbar.hide();
    setSelectedSheep(null);
    const removed = flock.removeSheepById(sheepId);
    if (!removed) return false;
    coins += wish.rewardCoins;
    completedWishCount += 1;
    activeWishes.splice(idx, 1);
    activeWishes = replenishWishes(activeWishes, expansionStage, completedWishCount, discoveredBreeds);
    syncWishNotes();
    codexPanel?.refresh();
    scheduleSave();
    return true;
  },
  onExpandPasture: () => {
    const check = evaluateExpansion(expansionStage, {
      completedWishCount,
      discoveredBreedCount: discoveredBreeds.size,
      placedDecorationCount: decorations.getCount(),
      coins,
    });
    if (!check.canExpand || !check.requirement) return false;
    coins -= check.requirement.coinCost;
    applyExpansionStage(check.requirement.targetStage, false);
    scheduleSave();
    return true;
  },
  onSellWool: (amount) => {
    const sell = Math.max(0, Math.floor(amount));
    if (sell <= 0 || !woolHud.spendWool(sell)) return false;
    coins += sell * WOOL_TO_COINS_RATE;
    scheduleSave();
    return true;
  },
  onBuyDecoration: (type) => {
    const item = getDecorationCatalogItem(type);
    if (item.minStage > expansionStage) return false;
    if (coins < item.price) return false;
    coins -= item.price;
    decorationInventory[type] = (decorationInventory[type] ?? 0) + 1;
    scheduleSave();
    return true;
  },
  onStartPlaceDecoration: (type) => {
    if ((decorationInventory[type] ?? 0) <= 0) return;
    sheepToolbar.hide();
    setSelectedSheep(null);
    propToolbar.hide();
    farmlandPlacement.setSelectedPlot(null);
    codexPanel?.close();
    if (isFarmlandDecorationType(type)) {
      placementController.cancelPlacement();
      fencePlacement.cancel();
      farmlandPlacement.startPlantMode();
      return;
    }
    if (isLinearDecorationType(type)) {
      placementController.cancelPlacement();
      farmlandPlacement.cancel();
      if (type === 'wooden_fence') fencePlacement.startFenceMode();
      else fencePlacement.startGateMode();
      return;
    }
    fencePlacement.cancel();
    farmlandPlacement.cancel();
    placementController.startPlacement(type);
  },
});

flock.setBreedMatureHandler((_agent, breedId) => {
  discoveredBreeds.add(breedId);
  scheduleSave();
  codexPanel?.refresh();
  worldPanels?.refresh();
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
  // 距离自适应轻空气透视：近处保留极轻空气感，拉远看全景时按距离反比柔和衰减，避免灰白发朦。
  const camTarget = pastureCamera.getTarget();
  const camPos = pastureCamera.camera.position;
  const camDist = Math.hypot(camPos.x - camTarget.x, camPos.y, camPos.z - camTarget.z);
  const fogDistScale = Math.min(1, 11.5 / Math.max(11.5, camDist)) * 0.58;
  fog.density = frame.fogDensity * fogDistScale;

  // 动态阴影相机跟随镜头观察中心（按 0.25m 纹素步进对齐防抖），大地图任何角落阴影都刀锋高清。
  const snapX = Math.round(camTarget.x * 4) / 4;
  const snapZ = Math.round(camTarget.z * 4) / 4;
  sun.target.position.set(snapX, 0, snapZ);
  sun.position.set(
    snapX + frame.lightPosition.x,
    frame.lightPosition.y,
    snapZ + frame.lightPosition.z,
  );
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

  props.setPaperColor(frame.paperColor);
  farmland.setPaperColor(frame.paperColor);
  props.setSunDirection(frame.lightDirection);
  cloudPalettePayload.lit = frame.cloudLit;
  cloudPalettePayload.shade = frame.cloudShade;
  cloudPalettePayload.rim = frame.cloudRim;
  props.setCloudPalette(cloudPalettePayload);

  setSheepSunDirection(frame.lightDirection);
  sunbeams.setLighting(frame.lightDirection, frame.sunbeamColor, frame.sunbeamOpacity);
  sunMotes.setAppearance(frame.moteColor, frame.moteIntensity);
  flock.setNightContext(frame.nightFactor, getAllLanternSpots());
  flock.setPeriodContext(frame.period);
  cornerControls.setNightTheme(frame.nightFactor > 0.45);
  codexPanel?.setNightTheme(frame.nightFactor > 0.45);
  worldPanels?.setNightTheme(frame.nightFactor > 0.45);
  debugConsole?.setNightTheme(frame.nightFactor > 0.45);
  ecologyInspector.setNightTheme(frame.nightFactor > 0.45);
  propToolbar.setNightTheme(frame.nightFactor > 0.45);
};

const findDebugSpotForDecoration = (
  type: PropAssetType,
  avoid: ReadonlyArray<{ x: number; z: number; minGap: number }> = [],
): { x: number; z: number } | null => {
  const cx = expansionStage === 1 ? 2.4 : expansionStage === 2 ? 4.8 : 0;
  const cz = expansionStage === 1 ? -1.0 : expansionStage === 2 ? 1.5 : 0;
  const radius = expansionStage === 1 ? 5.6 : expansionStage === 2 ? 9.6 : 13.8;
  for (let attempt = 0; attempt < 220; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * radius;
    const x = cx + Math.cos(angle) * r;
    const z = cz + Math.sin(angle) * r * 0.82;
    if (!placementController.isValidPlacement(type, x, z)) continue;
    let ok = true;
    for (const a of avoid) {
      if (Math.hypot(x - a.x, z - a.z) < a.minGap) {
        ok = false;
        break;
      }
    }
    if (ok) return { x, z };
  }
  return null;
};

debugConsole = new DebugConsole({
  container: app,
  getSnapshot: () => {
    const allDecos = decorations.getAll();
    const plants = allDecos.filter((d) => isPlantDecorationType(d.type));
    const avgPlantGrowth = plants.length > 0
      ? plants.reduce((sum, p) => sum + p.growthProgress, 0) / plants.length
      : null;
    return {
      woolCount: woolHud.getCount(),
      coins,
      expansionStage,
      placedDecorationCount: allDecos.length,
      sheepCount: flock.agents.length,
      timeMode: dayNight.getMode(),
      hour: dayNight.frame.hour,
      powerSave: engine.isPowerSave(),
      postProcessing: engine.isPostProcessingEnabled(),
      showColliders: colliderOverlay.isEnabled(),
      showSheepPaths: pathOverlay.isEnabled(),
      showNavMesh: navGrid.isDebugMeshVisible(),
      showEcologyInspector: ecologyInspector.isVisible(),
      avgPlantGrowth,
      placingType:
        farmlandPlacement.getActiveType()
        ?? fencePlacement.getActiveType()
        ?? placementController.getPlacingType(),
    };
  },
  onSetPlantGrowth: (progress) => {
    decorations.setAllPlantGrowth(progress);
    farmland.setAllGrowth(progress);
    syncEnvironmentSpots();
    scheduleSave();
  },
  onAdvancePlantGrowth: (seconds) => {
    decorations.advancePlantGrowth(seconds);
    farmland.advanceGrowth(seconds);
    syncEnvironmentSpots();
    scheduleSave();
  },
  onTogglePlaceDecoration: (type) => {
    if (isFarmlandDecorationType(type)) {
      if (farmlandPlacement.getActiveType() === type) {
        farmlandPlacement.cancel();
        return '已退出测试划块种麦田模式';
      }
      sheepToolbar.hide();
      setSelectedSheep(null);
      propToolbar.hide();
      farmlandPlacement.setSelectedPlot(null);
      codexPanel?.close();
      worldPanels?.close();
      placementController.cancelPlacement();
      fencePlacement.cancel();
      farmlandPlacement.startPlantMode({
        continuous: true,
        onPlace: (x, z, halfWidth, halfDepth, yaw) => {
          const added = farmland.addPlot({ x, z, halfWidth, halfDepth, yaw, growthProgress: 0 });
          if (!added) return false;
          props.addGrassImpulse(x, z, 1.15);
          notifyPlacementNovelty(x, z);
          worldPanels?.refresh();
          debugConsole?.refresh();
          scheduleSave();
          return true;
        },
        onEnd: () => debugConsole?.refresh(),
      });
      return '种小麦田模式：左键点一下或轻拖连续铺开（相邻自动融合），右键或 Esc 退出';
    }
    if (isLinearDecorationType(type)) {
      if (fencePlacement.getActiveType() === type) {
        fencePlacement.cancel();
        return '已退出测试拉墙/木门模式';
      }
      sheepToolbar.hide();
      setSelectedSheep(null);
      propToolbar.hide();
      farmlandPlacement.setSelectedPlot(null);
      codexPanel?.close();
      worldPanels?.close();
      placementController.cancelPlacement();
      farmlandPlacement.cancel();
      if (type === 'wooden_fence') {
        fencePlacement.startFenceMode({
          continuous: true,
          onPlace: (x1, z1, x2, z2) => {
            fences.addFence(x1, z1, x2, z2, { animate: true });
            props.addGrassImpulse((x1 + x2) * 0.5, (z1 + z2) * 0.5, 0.9);
            notifyPlacementNovelty((x1 + x2) * 0.5, (z1 + z2) * 0.5);
            navGrid.markDirty();
            worldPanels?.refresh();
            debugConsole?.refresh();
            scheduleSave();
            return true;
          },
          onEnd: () => debugConsole?.refresh(),
        });
        return '拉墙模式：左键选起点与终点连续拉木篱笆，右键松开起点或退出';
      }
      fencePlacement.startGateMode({
        continuous: true,
        onPlace: (x1, z1, x2, z2) => {
          fences.addGate(x1, z1, x2, z2, { animate: true });
          props.addGrassImpulse((x1 + x2) * 0.5, (z1 + z2) * 0.5, 0.95);
          notifyPlacementNovelty((x1 + x2) * 0.5, (z1 + z2) * 0.5);
          navGrid.markDirty();
          worldPanels?.refresh();
          debugConsole?.refresh();
          scheduleSave();
          return true;
        },
        onEnd: () => debugConsole?.refresh(),
      });
      return '小木门模式：移近两段篱笆空隙自动吸附，左键落锁';
    }

    if (placementController.getPlacingType() === type) {
      placementController.cancelPlacement();
      return '已退出测试摆放模式';
    }
    fencePlacement.cancel();
    farmlandPlacement.cancel();
    farmlandPlacement.setSelectedPlot(null);
    sheepToolbar.hide();
    setSelectedSheep(null);
    codexPanel?.close();
    worldPanels?.close();
    const item = getDecorationCatalogItem(type);
    placementController.startPlacement(type, {
      continuous: true,
      hintText: `摆放「${item.name}」· 左键点击草地连续放置 · 右键或 Esc 退出`,
      onPlace: (placedType, x, z, yaw) => {
        const seed = createDecorationSeed();
        const growthProgress = isPlantDecorationType(placedType) ? 0 : 1;
        decorations.addDecoration({
          id: createDecorationId(placedType),
          type: placedType,
          x,
          z,
          yaw,
          seed,
          growthProgress,
          removable: true,
        }, true);
        props.addGrassImpulse(x, z, 1.0);
        notifyPlacementNovelty(x, z);
        syncEnvironmentSpots();
        worldPanels?.refresh();
        debugConsole?.refresh();
        scheduleSave();
      },
      onEnd: () => {
        debugConsole?.refresh();
      },
    });
    return `摆放中：${item.name}（在左侧草地点击即可放置，右键或 Esc 退出）`;
  },
  onSpawnThreeSakuraSaplings: () => {
    const placed: Array<{ x: number; z: number; minGap: number }> = [];
    for (let i = 0; i < 3; i++) {
      const spot = findDebugSpotForDecoration('sakura_tree', placed)
        ?? findDebugSpotForDecoration('sakura_tree', placed.map((p) => ({ ...p, minGap: 1.05 })));
      if (!spot) break;
      placed.push({ x: spot.x, z: spot.z, minGap: 1.55 });
      decorations.addDecoration({
        id: createDecorationId('sakura_tree'),
        type: 'sakura_tree',
        x: spot.x,
        z: spot.z,
        yaw: Math.random() * Math.PI * 2,
        seed: createDecorationSeed(),
        growthProgress: 0,
        removable: true,
      }, true);
      props.addGrassImpulse(spot.x, spot.z, 1.0);
      notifyPlacementNovelty(spot.x, spot.z);
    }
    syncEnvironmentSpots();
    worldPanels?.refresh();
    scheduleSave();
    return placed.length > 0
      ? `已种下 ${placed.length} 棵不同种子的樱花树苗，拖滑块可看成长与形态差异`
      : '当前草地空间不足，请先切到 2 阶或 3 阶再试';
  },
  onSetExpansionStage: (stage) => {
    applyExpansionStage(stage, false);
    scheduleSave();
  },
  onAddWool: (amount) => {
    woolHud.onWoolArrived(amount);
    worldPanels?.refresh();
    scheduleSave();
  },
  onAddCoins: (amount) => {
    coins = Math.max(0, Math.round(coins + amount));
    worldPanels?.refresh();
    scheduleSave();
  },
  onOpenWorldPanel: (kind) => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    codexPanel?.close();
    worldPanels?.open(kind);
  },
  onOpenCodex: () => {
    sheepToolbar.hide();
    setSelectedSheep(null);
    worldPanels?.close();
    codexPanel?.open('codex');
  },
  onSetAllWoolGrowth: (growth) => flock.setAllWoolGrowth(growth),
  onSpawnWoolBurst: () => {
    const first = flock.agents[0];
    if (!first) return;
    const origin = new THREE.Vector3(
      first.x,
      diorama.field.getGroundHeight(first.x, first.z) + 0.45,
      first.z,
    );
    woolBalls.spawnBurst(origin, 4, first.woolColor);
  },
  onSpawnLamb: () => {
    const agent = flock.spawnLamb();
    discoveredBreeds.add(agent.breedId);
    codexPanel?.refresh();
    worldPanels?.refresh();
    scheduleSave();
  },
  onPreviewAllBreeds: () => {
    flock.previewAllBreeds();
    codexPanel?.refresh();
  },
  onSetTimeMode: (mode) => {
    dayNight.setCustomHour(null);
    dayNight.setMode(mode);
    cornerControls.setTimeMode(mode);
    scheduleSave();
  },
  onSetHour: (hour) => {
    dayNight.setCustomHour(hour);
  },
  onSimulateOffline: (seconds) => {
    const summary = settleAndApply(seconds);
    persistSaveNow();
    const hours = (seconds / 3600).toFixed(1);
    return `模拟离线 ${hours}h：新掉毛 ${summary.newDrops.length}、成熟植物 ${summary.maturedDecorationIds.length}`;
  },
  onSetPostProcessing: (enabled) => engine.setPostProcessing(enabled),
  onSetPowerSave: (enabled) => {
    applyPowerSave(enabled);
    scheduleSave();
  },
  onSetShowColliders: (enabled) => colliderOverlay.setEnabled(enabled),
  onSetShowSheepPaths: (enabled) => pathOverlay.setEnabled(enabled),
  onSetShowNavMesh: (enabled) => navGrid.setDebugMeshVisible(enabled),
  onSetShowEcologyInspector: (enabled) => ecologyInspector.setVisible(enabled),
  onResetView: () => pastureCamera.resetView(),
  onSaveNow: () => persistSaveNow(),
  onResetSaveAndReload: () => {
    window.__sheepDebug?.resetSave();
    window.location.reload();
  },
});

window.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null;
  const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
  if (!typing && (event.code === 'Backquote' || event.key === 'F9')) {
    event.preventDefault();
    debugConsole?.toggle();
    return;
  }
  if (event.key === 'Escape') {
    setSelectedSheep(null);
    if (placementController.getRotatingId() !== null) {
      placementController.stopRotateMode();
      return;
    }
    if (placementController.isPlacing()) {
      placementController.cancelPlacement();
      return;
    }
    if (debugConsole?.isOpen()) {
      debugConsole.close();
      return;
    }
    if (worldPanels?.isOpen()) {
      worldPanels.close();
      return;
    }
    if (codexPanel?.isOpen()) {
      codexPanel.close();
      return;
    }
    sheepToolbar.hide();
    propToolbar.hide();
    farmlandPlacement.setSelectedPlot(null);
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
    decorations: decorations.exportState(),
    ...fences.getSnapshot(),
    farmlands: farmland.exportSaveData(),
    decorationInventory: { ...decorationInventory },
    wishes: activeWishes.map((w) => ({ ...w })),
    completedWishCount,
    worldPropsSeeded: true,
    worldFencesSeeded: true,
    worldFarmlandsSeeded: true,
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
  grassHealth = ecologyField.getAverageGrassLush();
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
    lanternSpots: getAllLanternSpots(),
    sakuraSpots: getAllSakuraSpots(),
    daisySpots: getAllDaisySpots(),
    cloudActive: true,
    elapsedSecondsOverride: elapsedSeconds,
    timeMode: dayNight.getMode(),
  });
  if (summary.applied) {
    flock.applyOfflineState(summary.updatedSheep);
    grassHealth = summary.grassHealthAfter;
    ecologyField.applyOfflineRecovery(summary.elapsedSeconds);
    for (const breedId of summary.maturedBreeds) discoveredBreeds.add(breedId);
    for (const drop of summary.newDrops) {
      woolBalls.spawnResting(drop.x, drop.z, drop.color);
    }
    decorations.applyOfflineState(summary.updatedDecorations);
    farmland.loadFromSave(summary.updatedFarmlands);
    syncEnvironmentSpots();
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

window.addEventListener('pagehide', (event) => {
  persistSaveNow();
  // 页面真正卸载时释放生态场贴图；bfcache 恢复时保留。
  if (!event.persisted) ecologyField.dispose();
});
window.addEventListener('beforeunload', () => persistSaveNow());

engine.onResize((width, height) => pastureCamera.resize(width, height));
let lastBridgeNavReady = props.isBridgeNavReady();
let lastStageNavBucket = Math.round(diorama.field.expansionProgress * 2);
engine.onUpdate((dt, elapsed) => {
  autoSaveElapsed += dt;
  totalPlaySeconds += dt;
  if (autoSaveElapsed >= AUTO_SAVE_INTERVAL_SECONDS) persistSaveNow();

  const bridgeNavReady = props.isBridgeNavReady();
  const stageNavBucket = Math.round(diorama.field.expansionProgress * 2);
  if (bridgeNavReady !== lastBridgeNavReady || stageNavBucket !== lastStageNavBucket) {
    lastBridgeNavReady = bridgeNavReady;
    lastStageNavBucket = stageNavBucket;
    navGrid.markTerrainDirty();
  }

  motesTime.value = elapsed;
  const dnFrame = dayNight.update(dt, elapsed);
  applyDayNightFrame(dnFrame);
  propFactory.update(elapsed);
  decorations.update(dt, elapsed, dnFrame.lampGlow);
  fences.update(dt, elapsed, flock.agents);
  farmland.update(dt);
  placementController.update(dt, elapsed);
  fencePlacement.update(dt, elapsed);
  farmlandPlacement.update(dt, elapsed);

  if (followedSheepId !== null) {
    const followed = flock.agents.find((s) => s.id === followedSheepId);
    if (followed) {
      pastureCamera.followPoint(followed.x, followed.z, followed.mesh.root.position.y + 0.32);
    } else {
      followedSheepId = null;
    }
  }

  pastureCamera.update(dt);
  diorama.update(dt, elapsed);

  // 生态感知场：复用快照容器，收集当前可见的静态场物件、麦田、篱笆与羊群位置。
  const eco = ecologySnapshot;
  eco.nightFactor = dnFrame.nightFactor;
  eco.noonFactor = dnFrame.period === 'noon' ? 1
    : dnFrame.period === 'dawn' || dnFrame.period === 'dusk' ? 0.35 : 0;
  eco.sakuraTrees.length = 0;
  eco.greenTrees.length = 0;
  eco.lanterns.length = 0;
  eco.daisies.length = 0;
  eco.riverStones.length = 0;
  eco.windmills.length = 0;
  eco.farmlands.length = 0;
  eco.fences.length = 0;
  eco.sheep.length = 0;
  for (const d of decorations.getVisibleAll()) {
    const spot = { x: d.x, z: d.z, strength: d.growthProgress };
    switch (d.type) {
      case 'sakura_tree': eco.sakuraTrees.push(spot); break;
      case 'green_tree': eco.greenTrees.push(spot); break;
      case 'warm_lantern':
      case 'stone_lantern': eco.lanterns.push(spot); break;
      case 'flower_patch': eco.daisies.push(spot); break;
      case 'river_stone': eco.riverStones.push(spot); break;
      case 'windmill': eco.windmills.push(spot); break;
      default: break;
    }
  }
  for (const plot of farmland.exportSaveData()) {
    eco.farmlands.push({ x: plot.x, z: plot.z, strength: plot.growthProgress });
  }
  const fenceSnapshot = fences.getSnapshot();
  for (const f of fenceSnapshot.fences) {
    eco.fences.push({ x1: f.x1, z1: f.z1, x2: f.x2, z2: f.z2 });
  }
  for (const g of fenceSnapshot.gates) {
    eco.fences.push({ x1: g.x1, z1: g.z1, x2: g.x2, z2: g.z2 });
  }
  for (const a of flock.agents) {
    eco.sheep.push({ id: a.id, x: a.x, z: a.z });
  }
  ecologyField.update(dt, eco);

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
  propToolbar.update(dt, pastureCamera.camera);
  colliderOverlay.update();
  pathOverlay.update();
  ecologyInspector.update(dt);
});
engine.start(pastureCamera.camera);
applyDayNightFrame(initialFrame);
decorations.update(0, 0, initialFrame.lampGlow);
// 启动离线结算完成后立即静默落盘一次，刷新 savedAt 基准。
persistSaveNow();

// 开发期控制台调试入口（0 HUD，不创建任何界面 DOM）
window.__sheepDebug = {
  setPowerSave: (enabled) => applyPowerSave(enabled),
  isPowerSave: () => engine.isPowerSave(),
  isPaused: () => engine.isPaused(),
  setPostProcessing: (enabled) => engine.setPostProcessing(enabled),
  isPostProcessing: () => engine.isPostProcessingEnabled(),
  setShowColliders: (enabled) => {
    colliderOverlay.setEnabled(enabled);
    debugConsole?.refresh();
  },
  isShowColliders: () => colliderOverlay.isEnabled(),
  setShowSheepPaths: (enabled) => {
    pathOverlay.setEnabled(enabled);
    debugConsole?.refresh();
  },
  isShowSheepPaths: () => pathOverlay.isEnabled(),
  setShowNavMesh: (enabled) => {
    navGrid.setDebugMeshVisible(enabled);
    debugConsole?.refresh();
  },
  isShowNavMesh: () => navGrid.isDebugMeshVisible(),
  setShowEcologyInspector: (enabled) => {
    ecologyInspector.setVisible(enabled);
    debugConsole?.refresh();
  },
  isShowEcologyInspector: () => ecologyInspector.isVisible(),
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
  openWorldPanel: (kind, wishTab) => worldPanels?.open(kind, wishTab),
  setExpansionStage: (stage, instant = false) => {
    applyExpansionStage(stage, instant);
    scheduleSave();
  },
  addCoins: (amount) => {
    coins = Math.max(0, Math.round(coins + amount));
    worldPanels?.refresh();
    scheduleSave();
  },
  addWool: (amount) => {
    woolHud.onWoolArrived(amount);
    worldPanels?.refresh();
    scheduleSave();
  },
  getEconomyState: () => ({
    woolCount: woolHud.getCount(),
    coins,
    expansionStage,
    completedWishCount,
    placedDecorationCount: decorations.getCount(),
    inventory: { ...decorationInventory },
  }),
  setPlantGrowth: (progress) => {
    decorations.setAllPlantGrowth(progress);
    farmland.setAllGrowth(progress);
    syncEnvironmentSpots();
    scheduleSave();
  },
  advancePlantGrowth: (seconds) => {
    decorations.advancePlantGrowth(seconds);
    farmland.advanceGrowth(seconds);
    syncEnvironmentSpots();
    scheduleSave();
  },
  placeDecoration: (type, x, z, opts = {}) => {
    const seed = opts.seed ?? createDecorationSeed();
    const growthProgress = opts.growthProgress ?? (isPlantDecorationType(type) ? 0 : 1);
    const id = createDecorationId(type);
    const handle = decorations.addDecoration({
      id,
      type,
      x,
      z,
      yaw: opts.yaw ?? 0,
      seed,
      growthProgress,
      removable: true,
    }, true);
    if (!handle) return null;
    props.addGrassImpulse(x, z, 1.0);
    notifyPlacementNovelty(x, z);
    syncEnvironmentSpots();
    worldPanels?.refresh();
    scheduleSave();
    return id;
  },
  getDecorations: () => decorations.exportState(),
  addFarmlandPlot: (x, z, halfWidth, halfDepth, opts = {}) => {
    const added = farmland.addPlot({
      x,
      z,
      halfWidth,
      halfDepth,
      yaw: opts.yaw ?? 0,
      growthProgress: opts.growthProgress ?? 0,
    });
    if (!added) return null;
    props.addGrassImpulse(x, z, 1.15);
    notifyPlacementNovelty(x, z);
    scheduleSave();
    return added.id;
  },
  removeFarmlandPlot: (id) => {
    const res = farmland.removePlot(id);
    if (!res.removed) return false;
    scheduleSave();
    return true;
  },
  setFarmlandGrowth: (progress) => {
    farmland.setAllGrowth(progress);
    scheduleSave();
  },
  getFarmlands: () => farmland.exportSaveData(),
  ringBell: () => {
    const bell = decorations.getVisibleAll().find((d) => d.type === 'pasture_bell');
    if (!bell) return 0;
    const pos = decorations.ringBell(bell.id);
    if (!pos) return 0;
    props.addGrassImpulse(pos.x, pos.z, 0.95);
    return flock.callToPoint(pos.x, pos.z);
  },
  getEcologySummary: () => ({
    averageGrassLush: ecologyField.getAverageGrassLush(),
    sheep: flock.getEcologySummary(),
  }),
  sampleEcology: (x, z) => ecologyField.sample(x, z),
  consumeGrass: (x, z, amount = 1) => ecologyField.consumeForage(x, z, amount),
};
