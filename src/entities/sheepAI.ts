import * as THREE from 'three';
import { SheepMesh, type SheepAppearance, type SheepExpression, type SheepPoseInput } from './sheepMesh';
import { SheepEmoteLayer, type SheepEmoteKind } from './sheepEmotes';
import type { DioramaField } from '../world/diorama';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import {
  SHEEP_CAPSULE_ADULT,
  SHEEP_CAPSULE_LAMB,
  obstacleBoundRadius,
  queryObstacle,
  resolveCapsuleObstacles,
  type ObstacleShape,
} from '../core/obstacles';
import type { CrowdAgent } from 'recast-navigation';
import {
  NAV_FILTER_DREAMY,
  NAV_FILTER_NORMAL,
  NAV_FILTER_PLAYFUL,
  type NavFilterType,
  type PastureNavGrid,
} from '../core/pathfinding';
import type { EcologyField, EcologyQueryWeights } from '../systems/ecologyField';
import {
  createEmptyExposure,
  cloneExposure,
  type SavedSheep,
  type SheepEnvironmentExposure,
  type SheepLifeStage,
} from '../systems/saveSystem';
import {
  LAMB_GROWTH_SECONDS,
  SHEEP_BREEDS,
  SHEEP_TRAITS,
  evaluateLambTint,
  getBreedById,
  getTraitById,
  pickTraitForSeed,
  resolveAdultBreed,
  type SheepBreedId,
  type SheepTraitId,
} from './sheepBreeds';

export type SheepAIState = 'idle' | 'graze' | 'walk' | 'wade' | 'hop' | 'drink' | 'nap' | 'socialize' | 'inspect';

export interface SheepNeeds {
  hunger: number;
  thirst: number;
  sleepiness: number;
  social: number;
}

/** 一只小羊的实时生理状态。所有值均为 0..1，越高越“满足”。 */
export interface SheepPhysiology {
  /** 饱腹度 0..1（1 = 吃饱，0 = 饥饿） */
  fullness: number;
  /** 水分/解渴度 0..1（1 = 解渴，0 = 口渴） */
  hydration: number;
  /** 精力值 0..1（1 = 精力充沛，0 = 困倦） */
  energy: number;
  /** 社交满足度 0..1（1 = 愉悦满足，0 = 想找同伴/好奇） */
  social: number;
  /** 待消化草料（反刍储备）0..1，吃草攒入，趴卧反刍消化长毛 */
  rumination: number;
}

/** 由 seed + 天生性格确定性派生的个体生理阈值。 */
export interface SheepPhysiologyProfile {
  eatStart: number;
  eatFull: number;
  drinkStart: number;
  drinkFull: number;
  sleepStart: number;
  sleepWake: number;
  socialStart: number;
  sunHeatSensitivity: number;
  darkFearSensitivity: number;
  metabolism: number;
}

/** 由上到下驱动小羊持续行为的“需求目标”，区别于单帧的动画状态。 */
export type SheepDriveGoal =
  | 'none'
  | 'meal'
  | 'hydrate'
  | 'rest'
  | 'socialize'
  | 'inspect'
  | 'bell';

/** 开发期「小羊生态属性观察面板」实时渲染用的只读快照。 */
export interface SheepInspectorSnapshot {
  id: number;
  breedId: string;
  traitId: SheepTraitId;
  lifeStage: SheepLifeStage;
  state: SheepAIState;
  goal: SheepDriveGoal;
  reason: string;
  woolGrowth: number;
  physiology: SheepPhysiology;
  profile: SheepPhysiologyProfile;
  localSample: {
    forage: number;
    moisture: number;
    shelter: number;
    enclosure: number;
    grassLush: number;
  } | null;
}

/** 调试台行动路线可视化用的只读路径快照。 */
export interface SheepDebugPath {
  id: number;
  goal: SheepDriveGoal;
  selected: boolean;
  points: Array<{ x: number; z: number }>;
}

type SheepIntent = 'none' | 'graze' | 'drink' | 'nap' | 'socialize' | 'inspect' | 'bell';
type EcologyActivity = Exclude<SheepIntent, 'none' | 'bell'>;
type PasturePoint = { x: number; z: number };

/** 精准 2D 实体障碍（支持圆形与 360° 旋转矩形 OBB）。 */
export type CircleObstacle = ObstacleShape;

/** 过桥导航路点结构（与 PastureProps.getBridgeWaypoints 同构，避免循环依赖）。 */
interface BridgeWaypointsLike {
  ready: boolean;
  east: { x: number; z: number };
  center: { x: number; z: number };
  west: { x: number; z: number };
}

export interface SheepEnvironmentSpots {
  sakura?: ReadonlyArray<{ x: number; z: number }>;
  daisy?: ReadonlyArray<{ x: number; z: number }>;
  cloudShadows?: ReadonlyArray<THREE.Vector4>;
}

export interface SheepAgent {
  readonly id: number;
  readonly mesh: SheepMesh;
  /** 兼容既有调用的派生需求，每帧由 physiology 同步。 */
  readonly needs: SheepNeeds;
  /** 真实生理状态，驱动吃/喝/睡的满额闭环。 */
  readonly physiology: SheepPhysiology;
  /** 个体随机阈值 + 天生性格修正，终生不变。 */
  readonly profile: SheepPhysiologyProfile;
  /** 成年定型后可变：剪毛 / 自然掉毛都会产出对应品种毛色 */
  woolColor: THREE.ColorRepresentation;
  /** 程序化外观种子与体型，存档时原样带回。 */
  readonly seed: number;
  readonly scale: number;
  x: number;
  z: number;
  yaw: number;
  state: SheepAIState;
  /** 0..1，吃草时增长；调用 mesh.setWoolGrowth 后毛团肉眼可见变蓬松。 */
  woolGrowth: number;
  /** true 时暂停 AI 的位置/状态更新，为 Step 1.4 的撸毛/拎起接管预留。 */
  externalControl: boolean;
  breedId: string;
  lifeStage: SheepLifeStage;
  growthProgress: number;
  traitId: SheepTraitId;
  /** 幼年羊的实时渐染进度 0..1 */
  tintProgress: number;
  environmentSeconds: SheepEnvironmentExposure;
}

const clamp = THREE.MathUtils.clamp;

/** 脚底暖金选中光环：贴地平面 + 柔羽化双层暖金圆环，随呼吸极轻起伏。 */
const SELECTION_RING_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SELECTION_RING_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uAlpha;
  uniform vec3 uColor;
  varying vec2 vUv;

  void main() {
    float r = length(vUv * 2.0 - 1.0);
    // 极温柔呼吸：主环半径随 sin(uTime * 3.2) 轻微起伏。
    float breath = 0.5 + 0.5 * sin(uTime * 3.2);
    float ringRadius = 0.68 + breath * 0.014;
    // 主环：柔羽暖金圆环。
    float ring = 1.0 - smoothstep(0.0, 0.09, abs(r - ringRadius));
    // 内圈极淡暖光晕。
    float halo = (1.0 - smoothstep(0.0, 0.66, r)) * 0.18;
    // 外缘平滑归零，杜绝方形边界。
    float edge = 1.0 - smoothstep(0.80, 1.0, r);
    float alpha = (ring * 0.9 + halo) * edge * uAlpha;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor * (1.0 + ring * 0.16), alpha);
  }
`;
const TAU = Math.PI * 2;
const WOOL_COLORS: readonly THREE.ColorRepresentation[] = [
  0xfaf5ea, 0xfcf7ee, 0xf6efe0, 0xfbf3e6,
];

/**
 * 真实散养绵羊生理基准（以 GAME_DAY_SECONDS = 7200s，即 5 分钟 = 1 游戏小时为标尺）：
 * - 吃草：约 40% 日间活动，饱腹后隔 ~7 分钟（1.4 游戏小时）再开吃，每顿专注吃草 ~35–42s；
 * - 饮水：绵羊耐渴，平时隔 ~15 分钟才渴，主要靠吃干草或正午晒太阳后去溪边慢啜 ~18–22s；
 * - 精力：绵羊深度睡眠极少，清晨/黄昏精力充沛（~11 分钟才小憩），正午避暑（~5 分钟），
 *         夜晚归巢抱团夜栖（~3.5 分钟入睡）；单次趴卧反刍/小憩 ~36–52s 消化草料并长毛；
 * - 社交：群居动物，身旁有同伴即安心满足，落单 ~4–5 分钟后主动贴近同伴碰鼻头。
 * 所有天生特质（Trait）仅在此基准上做相对倍率与阈值偏移。
 */
const SHEEP_PHYSIOLOGY_BASELINE = {
  grazeIntakePerSec: 0.013,
  grazeForageConsumePerSec: 0.16,
  grazeWoolGrowthPerSec: 0.0055,
  dewHydrationPerSec: 0.009,
  fullnessDrainPerSec: 0.00115,

  drinkIntakePerSec: 0.025,
  hydrationBaseDrainPerSec: 0.00055,
  hydrationGrazeDrainPerSec: 0.0028,
  hydrationNoonDrainPerSec: 0.00055,

  napRecoverPerSec: 0.0095,
  ruminationDigestPerSec: 0.016,
  energyBaseDrainPerSec: 0.00115,
  ruminationDrowsyPerSec: 0.00045,

  socialAloneDrainPerSec: 0.0018,
  socialCompanyGainPerSec: 0.0016,
  socialInteractGainPerSec: 0.055,
} as const;

/** 确定性伪随机，保证每次打开牧场布点一致。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 由 seed 与天生性格确定性派生一只羊独有的生理阈值（含性格修正与合理钳制）。 */
function makePhysiologyProfile(seed: number, traitId: SheepTraitId): SheepPhysiologyProfile {
  const random = mulberry32(seed ^ 0x9e3779b9);
  const spread = (base: number, range: number) => base + (random() * 2 - 1) * range;
  const profile: SheepPhysiologyProfile = {
    eatStart: spread(0.42, 0.08),
    eatFull: spread(0.90, 0.05),
    drinkStart: spread(0.42, 0.08),
    drinkFull: spread(0.92, 0.04),
    sleepStart: spread(0.38, 0.08),
    sleepWake: spread(0.88, 0.05),
    socialStart: spread(0.45, 0.08),
    sunHeatSensitivity: 0.78 + random() * 0.47,
    darkFearSensitivity: 0.78 + random() * 0.67,
    metabolism: 0.88 + random() * 0.26,
  };
  switch (traitId) {
    case 'foodie':
      profile.eatStart += 0.10;
      profile.eatFull += 0.06;
      profile.metabolism *= 1.12;
      break;
    case 'playful':
      profile.drinkStart += 0.08;
      profile.socialStart += 0.08;
      break;
    case 'gentle':
      profile.sleepStart += 0.07;
      profile.sunHeatSensitivity += 0.12;
      profile.socialStart -= 0.10;
      break;
    case 'clingy':
      profile.darkFearSensitivity += 0.28;
      profile.socialStart += 0.10;
      break;
    case 'curious':
      profile.socialStart += 0.12;
      profile.metabolism *= 1.06;
      break;
    case 'early_bird':
      profile.sleepStart -= 0.06;
      profile.sleepWake -= 0.05;
      break;
    case 'dreamy':
      profile.sleepStart += 0.05;
      profile.metabolism *= 0.92;
      break;
    case 'breezy':
      profile.sunHeatSensitivity -= 0.08;
      break;
  }
  const bound = (value: number) => clamp(value, 0.22, 0.98);
  profile.eatStart = bound(profile.eatStart);
  profile.eatFull = bound(Math.max(profile.eatFull, profile.eatStart + 0.25));
  profile.drinkStart = bound(profile.drinkStart);
  profile.drinkFull = bound(Math.max(profile.drinkFull, profile.drinkStart + 0.25));
  profile.sleepStart = bound(profile.sleepStart);
  profile.sleepWake = bound(Math.max(profile.sleepWake, profile.sleepStart + 0.25));
  profile.socialStart = bound(profile.socialStart);
  profile.sunHeatSensitivity = clamp(profile.sunHeatSensitivity, 0.55, 1.45);
  profile.darkFearSensitivity = clamp(profile.darkFearSensitivity, 0.55, 1.6);
  profile.metabolism = clamp(profile.metabolism, 0.8, 1.3);
  return profile;
}

/** 开局清晨按 seed 温和错开生理初值，让羊群陆续开吃而非整齐同步。 */
function makeInitialPhysiology(seed: number): SheepPhysiology {
  const random = mulberry32(seed ^ 0x1b873593);
  return {
    fullness: 0.28 + random() * 0.28,
    hydration: 0.55 + random() * 0.30,
    energy: 0.68 + random() * 0.27,
    social: 0.55 + random() * 0.30,
    rumination: 0.10 + random() * 0.20,
  };
}

function needsFromPhysiology(p: SheepPhysiology): SheepNeeds {
  return {
    hunger: 1 - p.fullness,
    thirst: 1 - p.hydration,
    sleepiness: 1 - p.energy,
    social: 1 - p.social,
  };
}

/** 每帧把真实生理值映射到既有 needs 视图，保证 getEcologySummary 等零破坏。 */
function syncNeeds(agent: SheepAgent): void {
  const { needs, physiology } = agent;
  needs.hunger = 1 - physiology.fullness;
  needs.thirst = 1 - physiology.hydration;
  needs.sleepiness = 1 - physiology.energy;
  needs.social = 1 - physiology.social;
}

function isStationary(state: SheepAIState): boolean {
  return state !== 'walk' && state !== 'wade' && state !== 'hop';
}

function approach(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/** 取到目标角度的最短转向差，避免 yaw 在 ±π 处绕远路。 */
function angleDelta(from: number, to: number): number {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

interface SheepRuntime {
  agent: SheepAgent;
  /** 0..1 的性格活泼度，影响散步速度。 */
  personality: number;
  stateTime: number;
  stateDuration: number;
  nextLook: number;
  lookYaw: number;
  lookRoll: number;
  targetX: number;
  targetZ: number;
  /** 过桥时剩余的路点队列；为空表示普通直接目标。 */
  waypoints: Array<{ x: number; z: number }>;
  /** 卡顿脱困检测：记录上次明显前进的锚点与停滞计时。 */
  stuckTimer: number;
  progressX: number;
  progressZ: number;
  wasOutside: boolean;
  sleepy: boolean;
  hopLanded: boolean;
  walkCycle: number;
  walkSpeed: number;
  earBounce: number;
  tailWag: number;
  liftHeight: number;
  inAirKick: number;
  woolTremble: number;
  fullWoolTimer: number;
  nextDropAt: number;
  /** 幼年渐染外观刷新节流计时 */
  breedSyncTimer: number;
  expression: SheepExpression;
  headPitch: Spring1D;
  headYaw: Spring1D;
  headRoll: Spring1D;
  squashY: Spring1D;
  pose: SheepPoseInput;
  pendingIntent: SheepIntent;
  lieDown: number;
  emoteCooldown: number;
  sipTimer: number;
  socialPartnerId: number | null;
  inspectTarget: PasturePoint | null;
  bellUrgency: boolean;
  /** 摇铃转场留驻期：铃铛坐标与剩余秒数，期间选点优先贴近铃铛周边新草坡/小院。 */
  bellAnchor: { x: number; z: number; ttl: number } | null;
  /** 当前持续追求的生理目标（与单帧 state 解耦，需求满足才结束）。 */
  goal: SheepDriveGoal;
  /** 实时中文原因，供开发期观察面板展示。 */
  reason: string;
  /** 本顿饭是否已经因脚下草短挪过步（仅影响文案）。 */
  mealMoved: boolean;
  /** 挪步找草失败后的节流，避免每帧重复全场搜索。 */
  grazeSearchCooldown: number;
  /** 夜晚续睡决策的节流；>0 时安心继续睡、不反复起身判断。 */
  nightStayTimer: number;
  /** 贴合草坡起伏的柔和俯仰 / 侧倾角（弧度）。 */
  slopePitch: number;
  slopeRoll: number;
  /** 当前生理目标中途受阻后的原地重算次数，避免反复卡死在不可达区域。 */
  goalRetryCount: number;
  /** Detour Crowd 群体避让与 NavMesh 走廊移动代理。 */
  crowdAgent: CrowdAgent | null;
  crowdDestX: number;
  crowdDestZ: number;
  crowdMoving: boolean;
  wasExternalControl: boolean;
}

export class SheepFlock {
  readonly group = new THREE.Group();
  readonly agents: SheepAgent[] = [];

  private readonly field: DioramaField;
  private readonly random = mulberry32(0x5eed);
  private readonly runtimes: SheepRuntime[] = [];
  private naturalDropHandler: ((agent: SheepAgent, origin: THREE.Vector3) => void) | null = null;
  /** 0..1 的夜晚强度，由昼夜系统每帧写入。 */
  private nightFactor = 0;
  /** 路灯坐标引用，避免每帧或每次规划散步时重新分配数组。 */
  private lanternSpots: ReadonlyArray<{ x: number; z: number }> = [];
  /** 当前昼夜时段，供环境浸润和作息使用。 */
  private period: 'dawn' | 'noon' | 'dusk' | 'night' = 'noon';
  /** 樱花树 / 雏菊花丛 / 云影锚点，供性格偏好与实时浸润使用。 */
  private envSpots: Required<SheepEnvironmentSpots> = {
    sakura: [],
    daisy: [],
    cloudShadows: [],
  };
  private breedMatureHandler: ((agent: SheepAgent, breedId: SheepBreedId) => void) | null = null;
  /** 桥面高度采样器；返回非空表示该点位于桥上，走桥不涉水。 */
  private bridgeHeightSampler: ((x: number, z: number) => number | null) | null = null;
  /** 过桥导航路点提供器；桥搭好后引导小羊沿东桥头 → 桥心 → 西桥头过溪。 */
  private bridgeWaypointsProvider: (() => BridgeWaypointsLike) | null = null;
  /** 实体障碍提供器；用于散步选点避让与每帧胶囊硬投影防穿模。 */
  private obstacleProvider: (() => ReadonlyArray<CircleObstacle>) | null = null;
  /** 2D 网格 A* / Recast Detour 导航系统。 */
  private navGrid: PastureNavGrid | null = null;
  private syncedNavGeneration = 0;
  private ecologyField: EcologyField | null = null;
  private waterSipHandler: ((x: number, z: number, strength: number) => void) | null = null;
  private readonly emotes = new SheepEmoteLayer();
  /** 是否存在可达溪岸饮水点（Stage 1 无溪时为 false，鲜草露水补水的依据）。 */
  private waterAvailable = true;
  private waterCheckTimer = 0;
  /** 点选小羊脚底暖金选中光环：全群复用一枚，跟随选中羊平滑浮现 / 淡出。 */
  private selectedSheepId: number | null = null;
  private readonly selectionRing: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly selectionRingSpring = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);
  /** 截图期间强制隐藏光环，保证无 UI 拍照依然纯净。 */
  private selectionRingHidden = false;

  constructor(field: DioramaField, count = 7, initialSheep?: readonly SavedSheep[]) {
    this.field = field;
    this.group.name = 'Sheep Flock';
    this.group.add(this.emotes.group);

    // 半透明贴地光环：遵守 GTAO skipAO 铁律，不写入深度、不参与色调映射。
    const ringGeometry = new THREE.PlaneGeometry(1.18, 1.18);
    ringGeometry.rotateX(-Math.PI / 2);
    const ringMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uAlpha: { value: 0 },
        uColor: { value: new THREE.Color('#f2be5c') },
      },
      vertexShader: SELECTION_RING_VERTEX_SHADER,
      fragmentShader: SELECTION_RING_FRAGMENT_SHADER,
    });
    this.selectionRing = new THREE.Mesh(ringGeometry, ringMaterial);
    this.selectionRing.userData.skipAO = true;
    this.selectionRing.renderOrder = 3;
    this.selectionRing.visible = false;
    this.group.add(this.selectionRing);

    if (initialSheep && initialSheep.length > 0) this.restoreFromSave(initialSheep);
    else this.spawnDefault(count);
  }

  /** 设置当前选中的小羊 id；null 表示取消选中，光环由弹簧平滑淡出。 */
  setSelectedSheepId(id: number | null): void {
    this.selectedSheepId = id;
    this.selectionRingSpring.setTarget(id !== null ? 1 : 0);
  }

  getSelectedSheepId(): number | null {
    return this.selectedSheepId;
  }

  /** 返回当前正在行走的小羊实时路径快照（使用 Detour 完整漏斗路径，绝不把局部拐点硬连终点造成穿墙假象）。 */
  getDebugPaths(): SheepDebugPath[] {
    const out: SheepDebugPath[] = [];
    for (const rt of this.runtimes) {
      const a = rt.agent;
      if (a.externalControl || (a.state !== 'walk' && a.state !== 'wade')) continue;
      const points: Array<{ x: number; z: number }> = [{ x: a.x, z: a.z }];
      if (rt.crowdAgent && rt.crowdMoving) {
        const filterType = this.getTraitNavFilter(a);
        const full = this.navGrid?.findPath(a.x, a.z, rt.crowdDestX, rt.crowdDestZ, {
          filterType,
          allowWater: this.canWadeStream(a),
        });
        if (full && full.length > 0) {
          for (const p of full) points.push({ x: p.x, z: p.z });
        } else {
          // 仅展示 Detour 真实的局部拐点，不再用假直线硬连终点
          const corners = rt.crowdAgent.corners();
          for (const c of corners) points.push({ x: c.x, z: c.z });
        }
      } else {
        points.push({ x: rt.targetX, z: rt.targetZ });
        for (const wp of rt.waypoints) points.push({ x: wp.x, z: wp.z });
      }
      if (points.length >= 2) {
        out.push({
          id: a.id,
          goal: rt.goal,
          selected: this.selectedSheepId === a.id,
          points,
        });
      }
    }
    return out;
  }

  /** 截图期间隐藏 / 恢复脚底光环（不改变选中状态）。 */
  setSelectionRingHidden(hidden: boolean): void {
    this.selectionRingHidden = hidden;
    if (hidden) this.selectionRing.visible = false;
  }

  /** 原有确定性初始生成逻辑：5 只成年原野羊 + 2 只圆滚滚幼年小羊羔。 */
  private spawnDefault(count: number): void {
    const total = Math.max(1, Math.floor(count));
    const placed: { x: number; z: number }[] = [];
    const lambTraits: readonly SheepTraitId[] = ['gentle', 'curious'];

    for (let i = 0; i < total; i++) {
      const point = this.findSpawn(placed, i < 2);
      placed.push(point);

      const woolColor = WOOL_COLORS[Math.floor(this.random() * WOOL_COLORS.length)];
      const seed = Math.floor(this.random() * 0xffffffff);
      const scale = 0.93 + this.random() * 0.14;
      const isLamb = i >= 5;
      const traitId: SheepTraitId = isLamb
        ? lambTraits[(i - 5) % lambTraits.length]
        : pickTraitForSeed(seed);
      const growthProgress = isLamb ? 0.15 + this.random() * 0.2 : 1;
      const appearance: SheepAppearance = {
        seed,
        scale,
        woolColor,
        initialWoolGrowth: 0.35 + this.random() * 0.55,
        lifeStage: isLamb ? 'lamb' : 'adult',
        growthProgress,
      };
      const mesh = new SheepMesh(appearance);
      mesh.root.position.set(point.x, this.field.getGroundHeight(point.x, point.z), point.z);
      mesh.root.rotation.y = this.random() * TAU;
      this.group.add(mesh.root);

      const physiology = makeInitialPhysiology(seed);
      const profile = makePhysiologyProfile(seed, traitId);
      const agent: SheepAgent = {
        id: i,
        mesh,
        needs: needsFromPhysiology(physiology),
        physiology,
        profile,
        woolColor,
        seed,
        scale,
        x: point.x,
        z: point.z,
        yaw: mesh.root.rotation.y,
        state: 'idle',
        woolGrowth: appearance.initialWoolGrowth ?? 0.55,
        externalControl: false,
        breedId: 'meadow_classic',
        lifeStage: isLamb ? 'lamb' : 'adult',
        growthProgress,
        traitId,
        tintProgress: 0,
        environmentSeconds: createEmptyExposure(),
      };
      this.agents.push(agent);
      this.runtimes.push(this.createRuntime(agent));
      this.syncSheepAppearance(agent);
    }
  }

  /** 从存档逐只恢复小羊；非法坐标静默回退到常规布点。 */
  private restoreFromSave(initialSheep: readonly SavedSheep[]): void {
    const placed: { x: number; z: number }[] = [];

    initialSheep.forEach((saved, index) => {
      let x = Number.isFinite(saved.x) ? saved.x : NaN;
      let z = Number.isFinite(saved.z) ? saved.z : NaN;
      if (!Number.isFinite(x) || !Number.isFinite(z) || !this.field.isInsidePasture(x, z, 1.05)) {
        const point = this.findSpawn(placed, false);
        x = point.x;
        z = point.z;
      }
      placed.push({ x, z });

      const woolColor = Number.isFinite(saved.woolColor) ? saved.woolColor : WOOL_COLORS[0];
      const woolGrowth = clamp(Number.isFinite(saved.woolGrowth) ? saved.woolGrowth : 0.55, 0, 1);
      const scale = Number.isFinite(saved.scale) ? saved.scale : 1;
      const seed = Number.isFinite(saved.seed) ? saved.seed : Math.floor(this.random() * 0xffffffff);
      const yaw = Number.isFinite(saved.yaw) ? saved.yaw : this.random() * TAU;
      const lifeStage: SheepLifeStage = saved.lifeStage === 'lamb' ? 'lamb' : 'adult';
      const growthProgress = clamp(
        Number.isFinite(saved.growthProgress) ? saved.growthProgress : 1,
        0,
        1,
      );
      const traitId = saved.traitId ?? pickTraitForSeed(seed);

      const mesh = new SheepMesh({
        seed,
        scale,
        woolColor,
        initialWoolGrowth: woolGrowth,
        lifeStage,
        growthProgress,
      });
      mesh.root.position.set(x, this.field.getGroundHeight(x, z), z);
      mesh.root.rotation.y = yaw;
      mesh.setWoolGrowth(woolGrowth);
      this.group.add(mesh.root);

      const personality = clamp(Number.isFinite(saved.personality) ? saved.personality : 0.5, 0, 1);
      const physiology = makeInitialPhysiology(seed);
      const profile = makePhysiologyProfile(seed, traitId);
      const agent: SheepAgent = {
        id: Number.isFinite(saved.id) ? Math.max(0, Math.round(saved.id)) : index,
        mesh,
        needs: needsFromPhysiology(physiology),
        physiology,
        profile,
        woolColor,
        seed,
        scale,
        x,
        z,
        yaw,
        state: 'idle',
        woolGrowth,
        externalControl: false,
        breedId: saved.breedId || 'meadow_classic',
        lifeStage,
        growthProgress,
        traitId,
        tintProgress: 0,
        environmentSeconds: cloneExposure(saved.environmentSeconds),
      };
      this.agents.push(agent);
      this.runtimes.push(this.createRuntime(agent, personality));
      this.syncSheepAppearance(agent);
    });
  }

  /** 导出当前每只小羊的存档快照。 */
  exportState(): SavedSheep[] {
    return this.agents.map((agent, index) => this.toSavedSheep(agent, this.runtimes[index]));
  }

  /** 单只小羊的存档快照（导出 / 云端收纳共用）。 */
  private toSavedSheep(agent: SheepAgent, runtime?: SheepRuntime): SavedSheep {
    return {
      id: agent.id,
      seed: agent.seed,
      scale: agent.scale,
      woolColor: new THREE.Color(agent.woolColor).getHex(),
      x: agent.x,
      z: agent.z,
      yaw: agent.yaw,
      woolGrowth: clamp(agent.woolGrowth, 0, 1),
      personality: runtime ? runtime.personality : 0.5,
      breedId: agent.breedId,
      lifeStage: agent.lifeStage,
      growthProgress: agent.growthProgress,
      traitId: agent.traitId,
      environmentSeconds: cloneExposure(agent.environmentSeconds),
    };
  }

  /** 原地区块应用离线结算结果：移动端不重建 mesh，保持画面与交互状态稳定。 */
  applyOfflineState(updatedSheep: readonly SavedSheep[]): void {
    const byId = new Map<number, SavedSheep>();
    for (const sheep of updatedSheep) byId.set(sheep.id, sheep);

    for (const agent of this.agents) {
      const saved = byId.get(agent.id);
      if (!saved) continue;
      const woolGrowth = clamp(saved.woolGrowth, 0, 1);
      agent.woolGrowth = woolGrowth;
      agent.mesh.setWoolGrowth(woolGrowth);
      agent.breedId = saved.breedId || 'meadow_classic';
      agent.lifeStage = saved.lifeStage === 'lamb' ? 'lamb' : 'adult';
      agent.growthProgress = clamp(saved.growthProgress, 0, 1);
      agent.traitId = saved.traitId ?? agent.traitId;
      agent.environmentSeconds = cloneExposure(saved.environmentSeconds);
      this.syncSheepAppearance(agent);
    }
  }

  /** 每帧由昼夜系统写入当前时段，供环境浸润秒数累计。 */
  setPeriodContext(period: 'dawn' | 'noon' | 'dusk' | 'night'): void {
    this.period = period;
  }

  update(dt: number, elapsed: number): void {
    const step = clamp(dt, 0, 0.1);
    this.waterCheckTimer = Math.max(0, this.waterCheckTimer - step);
    this.emotes.update(step, elapsed);
    this.syncCrowdBeforeStep();
    this.navGrid?.stepCrowd(step);
    for (const runtime of this.runtimes) this.updateAgent(runtime, step, elapsed);
    this.updateSelectionRing(step, elapsed);
  }

  /** 将小羊群同步到 Detour Crowd（处理 WASM 就绪、扩建/修桥重绑、拎起传送与静止占位）。 */
  private syncCrowdBeforeStep(): void {
    const nav = this.navGrid;
    if (!nav || !nav.isReady()) return;

    const gen = nav.getGeneration();
    if (gen !== this.syncedNavGeneration) {
      this.syncedNavGeneration = gen;
      for (const rt of this.runtimes) {
        rt.crowdAgent = null;
      }
    }

    for (const rt of this.runtimes) {
      const a = rt.agent;
      const filterType = this.getTraitNavFilter(a);
      if (!rt.crowdAgent) {
        rt.crowdAgent = nav.addCrowdAgent(a.x, a.z, {
          radius: a.lifeStage === 'lamb' ? 0.19 : 0.26,
          maxSpeed: 0.72,
          filterType,
        });
        if (rt.crowdAgent && (a.state === 'walk' || a.state === 'wade') && rt.crowdMoving) {
          const dest = nav.snapToNavMesh(rt.crowdDestX, rt.crowdDestZ, filterType);
          if (dest) rt.crowdAgent.requestMoveTarget(dest);
        }
      }
      const ca = rt.crowdAgent;
      if (!ca) continue;

      if (a.externalControl) {
        rt.wasExternalControl = true;
        if (rt.crowdMoving) {
          ca.resetMoveTarget();
          rt.crowdMoving = false;
        }
        continue;
      }

      // 幼羊成长为成羊后同步更新 Crowd 避让半径。
      const desiredRadius = a.lifeStage === 'lamb' ? 0.19 : 0.25;
      if (Math.abs(ca.radius - desiredRadius) > 0.02) {
        ca.radius = desiredRadius;
      }

      if (rt.wasExternalControl) {
        rt.wasExternalControl = false;
        const snapped = nav.snapToNavMesh(a.x, a.z, filterType)
          ?? { x: a.x, y: this.field.getGroundHeight(a.x, a.z), z: a.z };
        ca.teleport(snapped);
        ca.resetMoveTarget();
        rt.crowdMoving = false;
      }

      if (a.state !== 'walk' && a.state !== 'wade') {
        if (rt.crowdMoving) {
          ca.resetMoveTarget();
          rt.crowdMoving = false;
        }
        // 非行走态（如 hop 小跳落地、静态微调）若与 Crowd 内部位置产生偏差，立刻同步避免下次起步瞬移。
        const caPos = ca.position();
        if (Math.hypot(caPos.x - a.x, caPos.z - a.z) > 0.08) {
          const snapped = nav.snapToNavMesh(a.x, a.z, filterType)
            ?? { x: a.x, y: this.field.getGroundHeight(a.x, a.z), z: a.z };
          ca.teleport(snapped);
        }
      }
    }
  }

  /** 弹簧步进 + 光环跟随选中羊；无选中 / 淡出到底时隐藏。 */
  private updateSelectionRing(dt: number, elapsed: number): void {
    this.selectionRingSpring.step(dt);
    const s = Math.max(0, this.selectionRingSpring.value);
    const agent = this.selectedSheepId === null
      ? undefined
      : this.agents.find((a) => a.id === this.selectedSheepId);
    if (this.selectionRingHidden || !agent || s <= 0.02) {
      this.selectionRing.visible = false;
      return;
    }

    const bridgeY = this.bridgeHeightSampler ? this.bridgeHeightSampler(agent.x, agent.z) : null;
    const groundY = bridgeY !== null
      ? bridgeY
      : Math.max(this.field.getGroundHeight(agent.x, agent.z), this.field.waterLevel - 0.14);
    this.selectionRing.position.set(agent.x, groundY + 0.028, agent.z);
    // 幼羊随 root 缩放自动小一圈；弹簧浮现时由略小贴合到刚刚好的包覆尺寸。
    this.selectionRing.scale.setScalar(agent.mesh.root.scale.x * (0.86 + 0.14 * s));
    this.selectionRing.visible = true;
    const uniforms = this.selectionRing.material.uniforms;
    uniforms.uAlpha.value = clamp(s, 0, 1);
    uniforms.uTime.value = elapsed;
  }

  /** 全岛是否存在可达溪岸饮水点；每 2 秒重算一次，兼容阶段解锁后新增的小溪。 */
  private hasWaterAccess(): boolean {
    if (this.waterCheckTimer > 0) return this.waterAvailable;
    this.waterCheckTimer = 2;
    let found = false;
    for (let z = -15; z <= 15 && !found; z += 2) {
      for (let x = -18; x <= 18; x += 2) {
        if (!this.field.isInsidePasture(x, z)) continue;
        if (this.field.getBiomeAt(x, z) !== 'stream') continue;
        if (this.getSipPoint(x, z)) { found = true; break; }
      }
    }
    this.waterAvailable = found;
    return found;
  }

  setEcologyField(ecology: EcologyField | null): void {
    if (this.ecologyField && !ecology) {
      for (const rt of this.runtimes) {
        if (!rt.agent.externalControl && (rt.goal === 'meal' || rt.goal === 'hydrate' || rt.goal === 'rest'
          || rt.pendingIntent === 'graze' || rt.pendingIntent === 'nap'
          || rt.pendingIntent === 'drink' || rt.agent.state === 'nap' || rt.agent.state === 'drink'
          || rt.socialPartnerId !== null || rt.inspectTarget)) {
          rt.goal = 'none';
          this.enterIdle(rt);
        }
      }
    }
    this.ecologyField = ecology;
  }

  setWaterSipHandler(handler: ((x: number, z: number, strength: number) => void) | null): void {
    this.waterSipHandler = handler;
  }

  callToPoint(x: number, z: number, radius = 11.5): number {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !(radius > 0)) return 0;
    const bell = { x, z };
    const seats: PasturePoint[] = [];
    const obstacles = this.obstacleProvider?.() ?? [];
    // 铃铛自身的底座可占据中心，集合点仍须与铃铛处于同一侧。
    const barriers = obstacles.filter(obstacle => queryObstacle(x, z, obstacle).dist >= 0);
    const startAngle = this.random() * TAU;
    for (const rt of this.runtimes) {
      const a = rt.agent;
      if (a.externalControl || Math.hypot(a.x - x, a.z - z) > radius) continue;
      for (let i = 0; i < 24; i++) {
        const angle = startAngle + (seats.length * 0.618 + i * 0.382) * TAU;
        const distance = 2.1 - (i % 3) * 0.55;
        const seat = { x: x + Math.cos(angle) * distance, z: z + Math.sin(angle) * distance };
        if (seats.some(other => Math.hypot(other.x - seat.x, other.z - seat.z) < 0.72)) continue;
        if (this.agents.some(other => other !== a && Math.hypot(other.x - seat.x, other.z - seat.z) < 0.68)) continue;
        if (!this.isActivityPoint(seat.x, seat.z, obstacles)) continue;
        if (!this.isClearSegment(bell, seat, barriers)) continue;
        if (!this.navGrid && !this.isClearSegment(a, seat, obstacles)) continue;
        if (!this.startActivityWalk(rt, seat, 'bell')) continue;
        rt.goal = 'bell';
        rt.bellUrgency = true;
        // 摇铃留驻 32 秒：到达铃铛开心微跳后，顺势留在周边新草坡/小院活动，不立刻折返。
        rt.bellAnchor = { x, z, ttl: 32 };
        rt.emoteCooldown = 0.75;
        this.emitAboveSheep(a, 'bell', 0.82);
        seats.push(seat);
        break;
      }
    }
    return seats.length;
  }

  getEcologySummary(): { stateCounts: Record<SheepAIState, number>; avgNeeds: SheepNeeds } {
    const stateCounts: Record<SheepAIState, number> = {
      idle: 0, graze: 0, walk: 0, wade: 0, hop: 0, drink: 0, nap: 0, socialize: 0, inspect: 0,
    };
    const avgNeeds: SheepNeeds = { hunger: 0, thirst: 0, sleepiness: 0, social: 0 };
    const count = this.agents.length || 1;
    for (const agent of this.agents) {
      stateCounts[agent.state]++;
      avgNeeds.hunger += agent.needs.hunger / count;
      avgNeeds.thirst += agent.needs.thirst / count;
      avgNeeds.sleepiness += agent.needs.sleepiness / count;
      avgNeeds.social += agent.needs.social / count;
    }
    return { stateCounts, avgNeeds };
  }

  /**
   * 开发期「小羊生态属性观察面板」用的实时只读快照：生理、个体阈值、
   * 当前需求目标 / 中文原因，以及脚下生态场采样。
   */
  getInspectorSnapshots(): SheepInspectorSnapshot[] {
    const ecology = this.ecologyField;
    return this.agents.map((agent, index) => {
      const runtime = this.runtimes[index];
      const ground = ecology ? ecology.sample(agent.x, agent.z, agent.id) : null;
      return {
        id: agent.id,
        breedId: agent.breedId,
        traitId: agent.traitId,
        lifeStage: agent.lifeStage,
        state: agent.state,
        goal: runtime ? runtime.goal : 'none',
        reason: runtime ? runtime.reason : '静静发呆 · 享受牧场时光',
        woolGrowth: agent.woolGrowth,
        physiology: { ...agent.physiology },
        profile: { ...agent.profile },
        localSample: ground ? {
          forage: ground.forage,
          moisture: ground.moisture,
          shelter: ground.shelter,
          enclosure: ground.enclosure,
          grassLush: ground.grassLush,
        } : null,
      };
    });
  }

  /** 控制台一键测试：0 为刚剪完毛，1 为满毛。 */
  setAllWoolGrowth(growth: number): void {
    const g = clamp(growth, 0, 1);
    for (const agent of this.agents) {
      agent.woolGrowth = g;
      agent.mesh.setWoolGrowth(g);
    }
  }

  /**
   * 同步昼夜上下文：夜晚强度与路灯坐标。路灯数组会被直接引用而非拷贝，
   * 调用方应复用同一个数组实例，避免每帧分配。
   */
  setNightContext(
    nightFactor: number,
    lanternSpots: ReadonlyArray<{ x: number; z: number }>,
  ): void {
    this.nightFactor = clamp(Number.isFinite(nightFactor) ? nightFactor : 0, 0, 1);
    this.lanternSpots = lanternSpots;
  }

  /** 绑定满毛久未剪时的自然掉毛回调。 */
  setNaturalDropHandler(
    handler: ((agent: SheepAgent, origin: THREE.Vector3) => void) | null,
  ): void {
    this.naturalDropHandler = handler;
  }

  /** 同步樱花树 / 雏菊花丛 / 云影锚点；数组会被直接引用，调用方应复用同一实例。 */
  setEnvironmentSpots(spots: SheepEnvironmentSpots): void {
    this.envSpots = {
      sakura: spots.sakura ?? [],
      daisy: spots.daisy ?? [],
      cloudShadows: spots.cloudShadows ?? [],
    };
  }

  /** 绑定桥面高度采样器：命中桥面时脚底贴桥、不涉水、不触发水花。 */
  setBridgeHeightSampler(
    sampler: ((x: number, z: number) => number | null) | null,
  ): void {
    this.bridgeHeightSampler = sampler;
  }

  /** 绑定过桥路点提供器：跨溪散步会自动改走桥面。 */
  setBridgeWaypointsProvider(provider: (() => BridgeWaypointsLike) | null): void {
    this.bridgeWaypointsProvider = provider;
  }

  /** 绑定实体障碍提供器：散步选点避开树干、石头与桥栏，行走时胶囊硬投影防穿模。 */
  setObstacleProvider(provider: (() => ReadonlyArray<CircleObstacle>) | null): void {
    this.obstacleProvider = provider;
  }

  /** 绑定 2D 网格 A* 寻路器：让小羊在围栏前自动寻找小木门与过桥绕行。 */
  setNavGrid(grid: PastureNavGrid | null): void {
    this.navGrid = grid;
  }

  /** 幼年小羊羔长大定型时触发，供图鉴记录已发现品种。 */
  setBreedMatureHandler(
    handler: ((agent: SheepAgent, breedId: SheepBreedId) => void) | null,
  ): void {
    this.breedMatureHandler = handler;
  }

  /** 当前最大 id + 1，供云端草甸请回 / 迎新生成新羊使用。 */
  getNextId(): number {
    let max = -1;
    for (const agent of this.agents) max = Math.max(max, agent.id);
    return max + 1;
  }

  /** 把一只在场小羊送去云端草甸：移出场景并 dispose Mesh，返回存档快照。 */
  removeSheepById(id: number): SavedSheep | null {
    if (this.agents.length <= 1) return null;
    const index = this.agents.findIndex((agent) => agent.id === id);
    if (index < 0) return null;
    const agent = this.agents[index];
    const rt = this.runtimes[index];
    if (rt.crowdAgent) {
      this.navGrid?.removeCrowdAgent(rt.crowdAgent);
      rt.crowdAgent = null;
    }
    const snapshot = this.toSavedSheep(agent, rt);
    this.group.remove(agent.mesh.root);
    agent.mesh.dispose();
    this.agents.splice(index, 1);
    this.runtimes.splice(index, 1);
    return snapshot;
  }

  /** 从云端草甸请回一只小羊上场；坐标非法时静默回退到常规布点。 */
  addSheepFromSave(saved: SavedSheep): SheepAgent {
    const placed = this.agents.map((agent) => ({ x: agent.x, z: agent.z }));
    let x = Number.isFinite(saved.x) ? saved.x : NaN;
    let z = Number.isFinite(saved.z) ? saved.z : NaN;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !this.field.isInsidePasture(x, z, 1.05)) {
      const point = this.findSpawn(placed, false);
      x = point.x;
      z = point.z;
    }
    placed.push({ x, z });

    const seed = Number.isFinite(saved.seed) ? saved.seed : Math.floor(this.random() * 0xffffffff);
    const scale = Number.isFinite(saved.scale) ? saved.scale : 1;
    const woolGrowth = clamp(Number.isFinite(saved.woolGrowth) ? saved.woolGrowth : 0.55, 0, 1);
    const yaw = Number.isFinite(saved.yaw) ? saved.yaw : this.random() * TAU;
    const lifeStage: SheepLifeStage = saved.lifeStage === 'lamb' ? 'lamb' : 'adult';
    const growthProgress = clamp(
      Number.isFinite(saved.growthProgress) ? saved.growthProgress : 1,
      0,
      1,
    );
    const traitId = saved.traitId ?? pickTraitForSeed(seed);
    const woolColor = Number.isFinite(saved.woolColor) ? saved.woolColor : WOOL_COLORS[0];

    const mesh = new SheepMesh({
      seed,
      scale,
      woolColor,
      initialWoolGrowth: woolGrowth,
      lifeStage,
      growthProgress,
    });
    mesh.root.position.set(x, this.field.getGroundHeight(x, z), z);
    mesh.root.rotation.y = yaw;
    this.group.add(mesh.root);

    const personality = clamp(Number.isFinite(saved.personality) ? saved.personality : 0.5, 0, 1);
    let id = Number.isFinite(saved.id) ? Math.max(0, Math.round(saved.id)) : this.getNextId();
    if (this.agents.some((agent) => agent.id === id)) id = this.getNextId();
    const physiology = makeInitialPhysiology(seed);
    const profile = makePhysiologyProfile(seed, traitId);
    const agent: SheepAgent = {
      id,
      mesh,
      needs: needsFromPhysiology(physiology),
      physiology,
      profile,
      woolColor,
      seed,
      scale,
      x,
      z,
      yaw,
      state: 'idle',
      woolGrowth,
      externalControl: false,
      breedId: saved.breedId || 'meadow_classic',
      lifeStage,
      growthProgress,
      traitId,
      tintProgress: 0,
      environmentSeconds: cloneExposure(saved.environmentSeconds),
    };
    this.agents.push(agent);
    this.runtimes.push(this.createRuntime(agent, personality));
    this.syncSheepAppearance(agent);
    return agent;
  }

  /** 生成一只新幼年小羊羔落在牧场空地（调试 / 后续迎新奇遇使用）。 */
  spawnLamb(traitId?: SheepTraitId): SheepAgent {
    const placed = this.agents.map((agent) => ({ x: agent.x, z: agent.z }));
    const point = this.findSpawn(placed, placed.length < 2);
    const seed = Math.floor(this.random() * 0xffffffff);
    const scale = 0.93 + this.random() * 0.14;
    const trait = traitId ?? SHEEP_TRAITS[Math.floor(this.random() * SHEEP_TRAITS.length)].id;
    const woolGrowth = 0.32 + this.random() * 0.3;
    const woolColor = WOOL_COLORS[Math.floor(this.random() * WOOL_COLORS.length)];

    const mesh = new SheepMesh({
      seed,
      scale,
      woolColor,
      initialWoolGrowth: woolGrowth,
      lifeStage: 'lamb',
      growthProgress: 0,
    });
    mesh.root.position.set(point.x, this.field.getGroundHeight(point.x, point.z), point.z);
    const yaw = this.random() * TAU;
    mesh.root.rotation.y = yaw;
    this.group.add(mesh.root);

    const physiology = makeInitialPhysiology(seed);
    const profile = makePhysiologyProfile(seed, trait);
    const agent: SheepAgent = {
      id: this.getNextId(),
      mesh,
      needs: needsFromPhysiology(physiology),
      physiology,
      profile,
      woolColor,
      seed,
      scale,
      x: point.x,
      z: point.z,
      yaw,
      state: 'idle',
      woolGrowth,
      externalControl: false,
      breedId: 'meadow_classic',
      lifeStage: 'lamb',
      growthProgress: 0,
      traitId: trait,
      tintProgress: 0,
      environmentSeconds: createEmptyExposure(),
    };
    this.agents.push(agent);
    this.runtimes.push(this.createRuntime(agent));
    this.syncSheepAppearance(agent);
    return agent;
  }

  /** 调试快捷：在场小羊依次切换为不同成年品种外观，方便验收 9 品种颜值。 */
  previewAllBreeds(): void {
    this.agents.forEach((agent, index) => {
      const breed = SHEEP_BREEDS[index % SHEEP_BREEDS.length];
      agent.lifeStage = 'adult';
      agent.growthProgress = 1;
      agent.breedId = breed.id;
      if (breed.requiredTrait) agent.traitId = breed.requiredTrait;
      this.syncSheepAppearance(agent);
    });
  }

  /** 同步一只小羊的外观：成年取品种既定外观，幼年按性格契合度渐染。 */
  private syncSheepAppearance(agent: SheepAgent): void {
    if (agent.lifeStage === 'adult') {
      const visual = getBreedById(agent.breedId).visual;
      agent.growthProgress = 1;
      agent.tintProgress = 1;
      agent.mesh.setLifeStage('adult', 1);
      agent.mesh.applyBreedVisual(visual, 1);
      agent.mesh.setWoolGrowth(agent.woolGrowth);
      agent.woolColor = visual.woolColor;
      return;
    }
    const evalRes = evaluateLambTint(agent.traitId, agent.environmentSeconds);
    agent.tintProgress = evalRes.tintProgress;
    agent.mesh.setLifeStage('lamb', agent.growthProgress);
    agent.mesh.applyBreedVisual(
      getBreedById(evalRes.targetBreedId).visual,
      evalRes.tintProgress,
    );
    agent.mesh.setWoolGrowth(agent.woolGrowth);
  }

  /** 交互结束时顺滑归还 AI 控制权，衔接落地 Tactile Snap 回弹或开心余韵。 */
  releaseExternalControl(
    agent: SheepAgent,
    options?: {
      squashOnLand?: number;
      expression?: SheepExpression;
      idleSeconds?: number;
    },
  ): void {
    const rt = this.runtimes.find((item) => item.agent === agent);
    agent.externalControl = false;
    if (!rt) return;

    agent.mesh.setInteractionLieDown(0);
    rt.targetX = agent.x;
    rt.targetZ = agent.z;
    rt.waypoints.length = 0;
    rt.walkSpeed = 0;
    rt.liftHeight = 0;
    rt.inAirKick = 0;
    rt.woolTremble = 0;
    rt.earBounce = 0;
    rt.tailWag = 0.2;

    if (options?.squashOnLand !== undefined) {
      rt.squashY.snapTo(options.squashOnLand);
      rt.squashY.setTarget(1);
    }

    rt.goal = 'none';
    this.enterIdle(rt);
    rt.stateDuration = options?.idleSeconds ?? 1.4;
    rt.sleepy = false;
    rt.expression = options?.expression ?? 'normal';

    const bridgeY = this.bridgeHeightSampler ? this.bridgeHeightSampler(agent.x, agent.z) : null;
    const groundY = bridgeY !== null
      ? bridgeY
      : Math.max(this.field.getGroundHeight(agent.x, agent.z), this.field.waterLevel - 0.14);
    agent.mesh.root.position.set(agent.x, groundY, agent.z);
  }

  dispose(): void {
    for (const agent of this.agents) agent.mesh.dispose();
    this.emotes.dispose();
    this.selectionRing.geometry.dispose();
    this.selectionRing.material.dispose();
    this.agents.length = 0;
    this.runtimes.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }

  /** 在草甸上找布点：主岛内缩、远离小溪、彼此间距 >= 1.6；前两只优先落在中央草甸。 */
  private findSpawn(placed: readonly { x: number; z: number }[], preferCenter: boolean): { x: number; z: number } {
    const radius = Math.min(this.field.boundsRadius * 0.85, 12.5);
    for (let attempt = 0; attempt < 320; attempt++) {
      let x: number;
      let z: number;
      if (preferCenter && attempt < 70) {
        const angle = this.random() * TAU;
        const r = 0.4 + this.random() * 2.8;
        x = Math.cos(angle) * r + 3.6;
        z = Math.sin(angle) * r - 1.2;
      } else {
        const angle = this.random() * TAU;
        const r = Math.sqrt(this.random()) * radius;
        x = Math.cos(angle) * r + 2.0;
        z = Math.sin(angle) * r;
      }
      if (!this.field.isInsidePasture(x, z, 1.35)) continue;
      if (this.field.getStreamDistance(x, z) <= 1.0) continue;
      const biome = this.field.getBiomeAt(x, z);
      if (biome !== 'meadow' && biome !== 'wheat') continue;
      let clear = true;
      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < 1.6) {
          clear = false;
          break;
        }
      }
      if (clear) return { x, z };
    }
    // 极端情况下放宽生境与间距限制，但仍保证不在水里、不出岛。
    for (let attempt = 0; attempt < 400; attempt++) {
      const angle = this.random() * TAU;
      const r = Math.sqrt(this.random()) * radius;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;
      if (!this.field.isInsidePasture(x, z, 1.15)) continue;
      if (this.field.getStreamDistance(x, z) <= 0.95) continue;
      let clear = true;
      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < 1.15) {
          clear = false;
          break;
        }
      }
      if (clear) return { x, z };
    }
    return { x: 2.4, z: -1.0 };
  }

  private createRuntime(agent: SheepAgent, personalityOverride?: number): SheepRuntime {
    const runtime: SheepRuntime = {
      agent,
      personality: personalityOverride ?? this.random(),
      stateTime: 0,
      stateDuration: 0,
      nextLook: 0,
      lookYaw: 0,
      lookRoll: 0,
      targetX: agent.x,
      targetZ: agent.z,
      waypoints: [],
      stuckTimer: 0,
      progressX: agent.x,
      progressZ: agent.z,
      wasOutside: false,
      sleepy: false,
      hopLanded: false,
      walkCycle: this.random() * TAU,
      walkSpeed: 0,
      earBounce: 0,
      tailWag: 0,
      liftHeight: 0,
      inAirKick: 0,
      woolTremble: 0,
      fullWoolTimer: 0,
      nextDropAt: 22 + this.random() * 18,
      breedSyncTimer: 1.5 + this.random(),
      expression: 'normal',
      headPitch: new Spring1D(0, TACTILE_SNAP_PRESETS.gentle),
      headYaw: new Spring1D(0, TACTILE_SNAP_PRESETS.gentle),
      headRoll: new Spring1D(0, TACTILE_SNAP_PRESETS.gentle),
      squashY: new Spring1D(1, TACTILE_SNAP_PRESETS.snappy),
      pose: {
        dt: 0, elapsed: 0, walkCycle: 0, walkSpeed: 0,
        headPitch: 0, headYaw: 0, headRoll: 0,
        earBounce: 0, tailWag: 0, squashY: 1,
        liftHeight: 0, inAirKick: 0, expression: 'normal',
      },
      pendingIntent: 'none',
      lieDown: 0,
      emoteCooldown: 0,
      sipTimer: 0,
      socialPartnerId: null,
      inspectTarget: null,
      bellUrgency: false,
      bellAnchor: null,
      goal: 'none',
      reason: '静静发呆 · 享受牧场时光',
      mealMoved: false,
      grazeSearchCooldown: 0,
      nightStayTimer: 0,
      slopePitch: 0,
      slopeRoll: 0,
      goalRetryCount: 0,
      crowdAgent: null,
      crowdDestX: agent.x,
      crowdDestZ: agent.z,
      crowdMoving: false,
      wasExternalControl: false,
    };
    // 错开初始状态与计时器，避免整齐划一的机械感。
    const roll = this.random();
    if (roll < 0.38) this.enterIdle(runtime, true);
    else if (roll < 0.76) this.enterGraze(runtime, true);
    else this.enterWalk(runtime, true);
    return runtime;
  }

  private enterIdle(rt: SheepRuntime, initial = false): void {
    this.clearIntent(rt);
    rt.agent.state = 'idle';
    rt.stateTime = 0;
    // 夜晚靠近路灯时，小羊更安心：打盹概率显著提升，停留也更久一点。
    const dozingUnderLantern =
      this.nightFactor > 0.35 && this.isNearLantern(rt.agent.x, rt.agent.z, 2.5);
    rt.stateDuration = dozingUnderLantern
      ? 3.4 + this.random() * 3.2
      : 2.2 + this.random() * 2.6;
    if (initial) rt.stateTime = this.random() * rt.stateDuration;
    rt.sleepy = this.random() < (dozingUnderLantern ? 0.68 : 0.14);
    rt.expression = rt.sleepy ? 'sleepy' : 'normal';
    rt.nextLook = 0.3 + this.random() * 0.7;
    rt.lookYaw = (this.random() * 2 - 1) * 0.42;
    rt.lookRoll = this.random() < 0.32 ? (this.random() * 2 - 1) * 0.14 : 0;
  }

  private enterGraze(rt: SheepRuntime, initial = false): void {
    this.clearIntent(rt);
    rt.agent.state = 'graze';
    rt.stateTime = 0;
    // 真正吃饱才结束；这里仅保留极宽松的兜底上限，绝非短时硬切。
    rt.stateDuration = 85;
    rt.goal = 'meal';
    rt.goalRetryCount = 0;
    if (initial) rt.stateTime = this.random() * 6;
    rt.sleepy = false;
    rt.expression = 'normal';
    // 非初始首帧进入吃草立即冒芽，初始帧则等首轮冷却结束再冒。
    rt.emoteCooldown = 3.8;
    if (!initial) this.emitAboveSheep(rt.agent, 'graze', 0.78);
  }

  private enterWalk(rt: SheepRuntime, initial = false): void {
    this.clearIntent(rt);
    rt.agent.state = 'walk';
    rt.stateTime = 0;
    rt.stateDuration = 5 + this.random() * 4;
    if (initial) rt.stateTime = this.random() * 2;
    rt.sleepy = false;
    rt.expression = 'normal';
    if (!this.tryFollowCompanion(rt, 'none')) this.planWalkTarget(rt);
  }

  private enterWade(rt: SheepRuntime): void {
    rt.agent.state = 'wade';
    rt.sleepy = false;
    rt.expression = 'normal';
  }

  private enterHop(rt: SheepRuntime): void {
    this.clearIntent(rt);
    rt.agent.state = 'hop';
    rt.stateTime = 0;
    rt.stateDuration = 0.85;
    rt.hopLanded = false;
    rt.sleepy = false;
    rt.expression = 'normal';
    this.emitAboveSheep(rt.agent, 'sparkle', 0.82);
  }

  private clearIntent(rt: SheepRuntime): void {
    rt.pendingIntent = 'none';
    rt.socialPartnerId = null;
    rt.inspectTarget = null;
    rt.bellUrgency = false;
    rt.emoteCooldown = 0;
  }

  private startActivityWalk(
    rt: SheepRuntime,
    point: PasturePoint,
    intent: SheepIntent,
    precomputedRoute?: { path: PasturePoint[] | null; length: number },
  ): boolean {
    if (precomputedRoute) {
      this.applyComputedRoute(rt, point.x, point.z, precomputedRoute);
    } else if (!this.setWalkTarget(rt, point.x, point.z, false, true)) {
      return false;
    }
    this.clearIntent(rt);
    rt.pendingIntent = intent;
    rt.agent.state = 'walk';
    rt.stateTime = 0;
    const travelDist = precomputedRoute ? precomputedRoute.length : Math.hypot(point.x - rt.agent.x, point.z - rt.agent.z);
    rt.stateDuration = Math.max(rt.stateDuration, 8 + travelDist * 3);
    rt.sleepy = false;
    rt.expression = 'normal';
    // 长距离赴水/赴眠起步时轻提示一次，让玩家提前看懂它正往小溪或树荫走。
    if ((intent === 'drink' || intent === 'nap') && travelDist > 4) {
      this.emitAboveSheep(rt.agent, intent === 'drink' ? 'drink' : 'zzz', intent === 'drink' ? 0.72 : 0.62);
    }
    return true;
  }

  private isActivityPoint(x: number, z: number, obstacles: ReadonlyArray<CircleObstacle>): boolean {
    return this.field.isInsidePasture(x, z, 1.05)
      && this.field.getGroundHeight(x, z) > this.field.waterLevel
      && this.field.getBiomeAt(x, z) !== 'stream'
      && this.field.getHedgeMask(x, z) < 0.45
      && this.bridgeHeightSampler?.(x, z) == null
      && obstacles.every(obstacle => queryObstacle(x, z, obstacle).dist >= 0.38);
  }

  private isClearSegment(from: PasturePoint, to: PasturePoint, obstacles: ReadonlyArray<CircleObstacle>): boolean {
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.15);
    for (let i = 1; i <= steps; i++) {
      const x = THREE.MathUtils.lerp(from.x, to.x, i / steps);
      const z = THREE.MathUtils.lerp(from.z, to.z, i / steps);
      if (!this.field.isInsidePasture(x, z) || this.field.getBiomeAt(x, z) === 'stream'
        || this.field.getHedgeMask(x, z) >= 0.45
        || obstacles.some(obstacle => queryObstacle(x, z, obstacle).dist < 0.12)) return false;
    }
    return true;
  }

  private emitAboveSheep(agent: SheepAgent, kind: SheepEmoteKind, height: number, forward = 0): void {
    // 被拎起/撸毛等外部接管期间保持纯净，不冒气泡。
    if (agent.externalControl) return;
    const scale = agent.mesh.root.scale.y;
    this.emotes.emit(kind, agent.x + Math.sin(agent.yaw) * forward * scale,
      agent.mesh.root.position.y + height * scale, agent.z + Math.cos(agent.yaw) * forward * scale);
  }

  /** 一个目标结束后，按“饱 → 渴 → 困 → 玩”的优先级挑选下一个持续需求。 */
  private chooseNext(rt: SheepRuntime): void {
    const a = rt.agent;
    const p = a.physiology;
    const prof = a.profile;
    rt.goal = 'none';

    // 同伴已经约好碰鼻头时，安静等候，别打断社交。
    if (this.canApproachSocially(rt) && this.runtimes.some(peer =>
      peer.pendingIntent === 'socialize' && peer.socialPartnerId === a.id && !peer.agent.externalControl
      && Math.hypot(peer.agent.x - a.x, peer.agent.z - a.z) < 2.5)) {
      this.enterIdle(rt);
      rt.stateDuration = 1.2;
      return;
    }

    const peerGrazing = this.runtimes.some(peer => peer !== rt && !peer.agent.externalControl
      && peer.agent.state === 'graze' && Math.hypot(peer.agent.x - a.x, peer.agent.z - a.z) < 4);
    const hungry = p.fullness <= prof.eatStart
      || ((this.period === 'dawn' || this.period === 'dusk') && p.fullness <= prof.eatStart + 0.14)
      || (peerGrazing && p.fullness <= prof.eatStart + 0.18);
    if (hungry && this.beginMeal(rt)) return;

    const thirsty = p.hydration <= prof.drinkStart
      || (p.fullness > 0.78 && p.hydration <= prof.drinkStart + 0.16);
    if (thirsty && this.hasWaterAccess() && this.beginHydrate(rt)) return;

    const sleepy = p.energy <= prof.sleepStart
      || (this.period === 'noon' && p.energy <= prof.sleepStart + 0.25 && p.fullness > 0.55)
      || (this.nightFactor > 0.5 && p.fullness > 0.22);
    if (sleepy && this.beginRest(rt)) return;

    // 吃饱喝足精力充沛的自由时光。
    rt.goal = 'none';
    if (this.beginInspect(rt)) return;
    if (this.beginSocialize(rt)) return;
    if (this.random() < 0.45) this.enterIdle(rt);
    else this.enterWalk(rt);
  }

  /** 开饭：脚下方草够就原地开吃，否则奔向丰茂草地 / 同伴，吃饱才结束。 */
  private beginMeal(rt: SheepRuntime): boolean {
    const a = rt.agent;
    const ecology = this.ecologyField;
    const obstacles = this.obstacleProvider?.() ?? [];
    rt.mealMoved = false;
    rt.grazeSearchCooldown = 0;
    const biome = this.field.getBiomeAt(a.x, a.z);
    const onGrass = this.isActivityPoint(a.x, a.z, obstacles) && (biome === 'meadow' || biome === 'wheat');
    const lush = ecology ? ecology.sample(a.x, a.z, a.id).grassLush : 1;
    if (onGrass && lush >= 0.5) {
      this.enterGraze(rt);
      rt.goal = 'meal';
      return true;
    }
    if (ecology) {
      if (this.tryFollowCompanion(rt, 'graze')) { rt.goal = 'meal'; return true; }
      if (this.tryEcologySpot(rt, ecology, 'graze', { forage: 1.2, avoidCrowd: 0.24 },
        (x, z) => this.isForageSpot(ecology, x, z))) { rt.goal = 'meal'; return true; }
    }
    // 整片都短也留在原地啃，绝不饿着发呆。
    if (onGrass) {
      this.enterGraze(rt);
      rt.goal = 'meal';
      return true;
    }
    return false;
  }

  /** 饮水专用岸点判定：允许小羊踩上紧贴水面的湿润浅滩，只要不泡入深水、不撞障碍也不在桥下。 */
  private isDrinkStandPoint(x: number, z: number, obstacles: ReadonlyArray<CircleObstacle>): boolean {
    const groundY = this.field.getGroundHeight(x, z);
    return this.field.isInsidePasture(x, z, 1.05)
      && groundY >= this.field.waterLevel - 0.06
      && this.field.getHedgeMask(x, z) < 0.45
      && this.bridgeHeightSampler?.(x, z) == null
      && obstacles.every(obstacle => queryObstacle(x, z, obstacle).dist >= 0.30);
  }

  /**
   * 工业标准「目标槽位预约（Slot Reservation）」检查：
   * 判断 (x, z) 是否已被其他小羊正在占据（喝水/吃草/打盹/社交）或已被预约为行进终点，
   * 避免多只羊同时算出同一个坑位到达后互相顶牛。
   */
  private isSpotReservedByOther(rt: SheepRuntime, x: number, z: number, radius = 0.85): boolean {
    const r2 = radius * radius;
    for (const other of this.runtimes) {
      if (other === rt || other.agent.externalControl) continue;
      const b = other.agent;
      if (b.state === 'drink' || b.state === 'nap' || b.state === 'graze' || b.state === 'socialize' || b.state === 'inspect') {
        const dx = b.x - x;
        const dz = b.z - z;
        if (dx * dx + dz * dz < r2) return true;
      } else if (other.pendingIntent !== 'none') {
        const dest = other.crowdMoving
          ? { x: other.crowdDestX, z: other.crowdDestZ }
          : (other.waypoints.length > 0
            ? other.waypoints[other.waypoints.length - 1]
            : { x: other.targetX, z: other.targetZ });
        const dx = dest.x - x;
        const dz = dest.z - z;
        if (dx * dx + dz * dz < r2) return true;
      }
    }
    return false;
  }

  /** 判断行进中的活动终点是否已被其他静止小羊占领（用于临近终点时立刻换旁边空位）。 */
  private isDestinationOccupiedByStationary(rt: SheepRuntime, x: number, z: number, radius = 0.68): boolean {
    const r2 = radius * radius;
    for (const other of this.runtimes) {
      if (other === rt || other.agent.externalControl) continue;
      if (!isStationary(other.agent.state)) continue;
      const dx = other.agent.x - x;
      const dz = other.agent.z - z;
      if (dx * dx + dz * dz < r2) return true;
    }
    return false;
  }

  /** 将岸边候选点精准贴合到真实水岸交界线外 0.20m 处，确保低头喝水时鼻尖真正触及水面。 */
  private snapToWaterEdge(x: number, z: number, obstacles: ReadonlyArray<CircleObstacle>): PasturePoint | null {
    const center = this.field.getStreamCenterX(z);
    const dir = Math.sign(center - x);
    if (dir === 0) return null;
    // 沿指向溪心方向寻找水面边缘（groundY 刚低于 waterLevel 的位置）。
    let curX = x;
    let foundWater = false;
    for (let step = 0; step < 30; step++) {
      if (this.field.getGroundHeight(curX, z) < this.field.waterLevel - 0.015) {
        foundWater = true;
        break;
      }
      curX += dir * 0.06;
    }
    if (!foundWater) return null;
    // 从水岸线往岸侧退 0.20m 站稳：前蹄挨着水边、低头鼻尖正好亲到清澈水面。
    let stand = { x: curX - dir * 0.20, z };
    // 若 NavMesh 已就绪，将饮水落点贴合到 NavMesh 合法陆地表面，避免落点超出网格边缘导致无法到达。
    if (this.navGrid?.isReady()) {
      const snapped = this.navGrid.snapToNavMesh(stand.x, stand.z, NAV_FILTER_NORMAL);
      if (snapped && Math.hypot(snapped.x - stand.x, snapped.z - stand.z) <= 0.35) {
        stand = { x: snapped.x, z: snapped.z };
      }
    }
    if (!this.isDrinkStandPoint(stand.x, stand.z, obstacles)) return null;
    return this.getSipPoint(stand.x, stand.z) ? stand : null;
  }

  /** 口渴：已到溪边就低头慢啜，否则寻一处可达溪岸喝到解渴。 */
  private beginHydrate(rt: SheepRuntime): boolean {
    const a = rt.agent;
    const ecology = this.ecologyField;
    const obstacles = this.obstacleProvider?.() ?? [];
    if (this.getSipPoint(a.x, a.z)
      && this.isDrinkStandPoint(a.x, a.z, obstacles)
      && !this.isSpotReservedByOther(rt, a.x, a.z, 0.72)) {
      this.beginDrink(rt);
      return true;
    }
    if (ecology) {
      const selfSide = a.x - this.field.getStreamCenterX(a.z);
      const drinkWeights: EcologyQueryWeights = {
        moisture: 1,
        avoidCrowd: 0.08,
        distancePenalty: 0.14,
      };
      // 第一轮严格优先同岸（不用为了喝水特意过桥）；仅当同岸被围栏完全封死时才放开到全岛。
      for (const sameBankOnly of (Math.abs(selfSide) > 0.2 ? [true, false] : [false])) {
        const candidates = ecology.findTopSpots(a.x, a.z, drinkWeights, {
          excludeSheepId: a.id,
          maxDist: 26,
          requireDry: true,
          nearWaterBank: true,
          random: this.random,
          predicate: (x, z) => {
            if (sameBankOnly && (x - this.field.getStreamCenterX(z)) * selfSide <= 0) return false;
            const stand = this.snapToWaterEdge(x, z, obstacles);
            return stand !== null && !this.isSpotReservedByOther(rt, stand.x, stand.z, 0.85);
          },
        }, 4, 1.8);
        // 比较各候选岸点的真实 A* 步行路程，避免只看直线距离绕桥/绕篱笆跑远路。
        let bestPick: { stand: PasturePoint; route: { path: PasturePoint[] | null; length: number }; score: number } | null = null;
        for (const raw of candidates) {
          const stand = this.snapToWaterEdge(raw.x, raw.z, obstacles);
          if (!stand || this.isSpotReservedByOther(rt, stand.x, stand.z, 0.85)) continue;
          const route = this.computeRoute(rt, stand.x, stand.z, false, true);
          if (!route) continue;
          const score = raw.rawScore - 0.14 * route.length;
          if (!bestPick || score > bestPick.score) bestPick = { stand, route, score };
        }
        if (bestPick && this.startActivityWalk(rt, bestPick.stand, 'drink', bestPick.route)) {
          rt.goal = 'hydrate';
          return true;
        }
      }
    }
    const bank = this.findNearbyBank(rt);
    if (bank && this.startActivityWalk(rt, bank, 'drink')) { rt.goal = 'hydrate'; return true; }
    return false;
  }

  /** 没有生态场时，就近找个真正贴近水面的岸边落点。 */
  private findNearbyBank(rt: SheepRuntime): PasturePoint | null {
    const a = rt.agent;
    const obstacles = this.obstacleProvider?.() ?? [];
    for (let i = 0; i < 48; i++) {
      const angle = this.random() * TAU;
      const dist = 0.8 + this.random() * 12;
      const x = a.x + Math.cos(angle) * dist;
      const z = a.z + Math.sin(angle) * dist;
      const snapped = this.snapToWaterEdge(x, z, obstacles);
      if (snapped && !this.isSpotReservedByOther(rt, snapped.x, snapped.z, 0.85)) return snapped;
    }
    return null;
  }

  /** 困了 / 正午避暑 / 夜晚怕黑：去庇护处或同伴身旁睡到真正睡醒。 */
  private beginRest(rt: SheepRuntime): boolean {
    const a = rt.agent;
    const ecology = this.ecologyField;
    const obstacles = this.obstacleProvider?.() ?? [];
    const canStand = this.isActivityPoint(a.x, a.z, obstacles);
    const shelter = ecology ? ecology.sample(a.x, a.z, a.id).shelter : 0;
    if (canStand && (shelter >= 0.3 || this.nightFactor > 0.55)) {
      this.beginNap(rt);
      return true;
    }
    if (this.tryFollowCompanion(rt, 'nap')) { rt.goal = 'rest'; return true; }
    if (ecology && this.tryEcologySpot(rt, ecology, 'nap',
      { shelter: 1.45, enclosure: 0.42, avoidCrowd: 0.18 })) { rt.goal = 'rest'; return true; }
    if (canStand) { this.beginNap(rt); return true; }
    return false;
  }

  private beginDrink(rt: SheepRuntime): void {
    // 45s 仅作极端防卡死上限，正常 ~18-22s 慢啜喝满自动离开。
    this.beginActivity(rt, 'drink', 45);
    rt.goal = 'hydrate';
    rt.goalRetryCount = 0;
    rt.sipTimer = 0.9;
    this.emitAboveSheep(rt.agent, 'drink', 0.72);
    rt.emoteCooldown = 2.6;
  }

  private beginNap(rt: SheepRuntime): void {
    const a = rt.agent;
    const comfort = (1 - getTraitById(a.traitId).baseActivity + this.nightFactor) / 2;
    this.beginActivity(rt, 'nap', 75 + 15 * comfort);
    rt.goal = 'rest';
    rt.goalRetryCount = 0;
    rt.nightStayTimer = 0;
    this.emitAboveSheep(a, 'zzz', 0.62);
    rt.emoteCooldown = 2.6;
  }

  /** 新奇热点围观 4~6s。 */
  private beginInspect(rt: SheepRuntime): boolean {
    const ecology = this.ecologyField;
    if (!ecology) return false;
    const a = rt.agent;
    const novelty = ecology.getDynamicNoveltySpots()
      .map(spot => ({ spot, appeal: spot.strength - 0.045 * Math.hypot(a.x - spot.x, a.z - spot.z) }))
      .filter(({ appeal }) => appeal > 0.12)
      .sort((first, second) => second.appeal - first.appeal);
    for (const { spot } of novelty.slice(0, 3)) {
      if (this.tryEcologySpot(rt, ecology, 'inspect', { novelty: 0.8, avoidCrowd: 0.19 },
        (x, z) => {
          const distance = Math.hypot(x - spot.x, z - spot.z);
          return distance >= 0.75 && distance <= 2.5;
        })) {
        rt.inspectTarget = spot;
        rt.goal = 'inspect';
        return true;
      }
    }
    return false;
  }

  /** 闲适同伴碰鼻头 4.5~6.5s。 */
  private beginSocialize(rt: SheepRuntime): boolean {
    const a = rt.agent;
    if (a.physiology.social > a.profile.socialStart + 0.15 || !this.canApproachSocially(rt)) return false;
    const peers = this.getSocialPeers(rt);
    if (!peers.length || !this.tryPlanSocialize(rt, peers)) return false;
    rt.goal = 'socialize';
    return true;
  }

  /**
   * 脚下草被啃短但还没吃饱：保持 meal 目标，就近挪步到丰茂草地 / 麦田接着吃，
   * 直到真正吃饱；整片都短时留在原地啃短草茬，绝不饿死或报错。
   */
  private continueGrazingNearby(rt: SheepRuntime): boolean {
    const a = rt.agent;
    const ecology = this.ecologyField;
    if (!ecology) return false;
    const obstacles = this.obstacleProvider?.() ?? [];
    for (const [minDist, maxDist, lushMin] of [[1.1, 3.8, 0.52], [0.8, 13, 0.46]] as const) {
      const candidates: Array<{ x: number; z: number; lush: number }> = [];
      for (let i = 0; i < 26; i++) {
        const angle = this.random() * TAU;
        const dist = minDist + this.random() * (maxDist - minDist);
        const x = a.x + Math.cos(angle) * dist;
        const z = a.z + Math.sin(angle) * dist;
        if (!this.isActivityPoint(x, z, obstacles)) continue;
        const lush = ecology.sample(x, z).grassLush;
        if (lush >= lushMin) candidates.push({ x, z, lush });
      }
      candidates.sort((first, second) => second.lush - first.lush);
      for (const candidate of candidates) {
        if (!this.startActivityWalk(rt, { x: candidate.x, z: candidate.z }, 'graze')) continue;
        rt.goal = 'meal';
        rt.mealMoved = true;
        return true;
      }
    }
    return false;
  }

  /** 实时刷新中文原因文本，供开发期生态属性观察面板直接展示。 */
  private refreshReason(rt: SheepRuntime): void {
    const a = rt.agent;
    const p = a.physiology;
    const prof = a.profile;
    switch (a.state) {
      case 'graze':
        rt.reason = p.fullness < prof.eatStart
          ? '肚子饿了 · 正在吃草'
          : rt.mealMoved ? '脚下草短了 · 挪步吃旁边' : '悠闲啃嫩草 · 攒反刍';
        break;
      case 'walk':
      case 'wade':
        if (rt.goal === 'meal') rt.reason = rt.mealMoved ? '脚下草短了 · 挪步吃旁边' : '肚子饿了 · 去找丰茂草地';
        else if (rt.goal === 'hydrate') rt.reason = '吃饱口渴 · 去溪边喝水';
        else if (rt.goal === 'rest') {
          rt.reason = this.period === 'noon' ? '正午避暑 · 去树荫反刍'
            : this.nightFactor > 0.55 ? '入夜怕黑 · 灯下抱团睡' : '吃饱犯困 · 找窝打盹';
        } else if (rt.goal === 'bell') rt.reason = '摇铃集合 · 开心赴约';
        else rt.reason = '惬意散步 · 看看牧场';
        break;
      case 'drink': rt.reason = '溪边低头慢啜 · 慢慢解渴'; break;
      case 'nap':
        rt.reason = this.nightFactor > 0.55 ? '入夜怕黑 · 灯下抱团睡'
          : this.period === 'noon' ? '正午避暑 · 树荫反刍'
            : p.rumination > 0.2 ? '吃饱犯困 · 趴卧反刍长毛' : '暖阳下打盹 · 养足精神';
        break;
      case 'socialize': rt.reason = '碰到同伴 · 碰鼻头打招呼'; break;
      case 'inspect': rt.reason = '好奇围观 · 新摆件真好玩'; break;
      case 'hop': rt.reason = rt.goal === 'bell' ? '摇铃集合 · 开心赴约'
        : a.woolGrowth >= 0.98 ? '毛儿蓬松 · 开心小跳' : '精神不错 · 轻快跳一步'; break;
      default: rt.reason = '静静发呆 · 享受牧场时光'; break;
    }
  }

  private tryEcologySpot(
    rt: SheepRuntime, ecology: EcologyField, activity: EcologyActivity, weights: EcologyQueryWeights,
    predicate?: (x: number, z: number) => boolean, intent: SheepIntent = activity,
  ): boolean {
    const a = rt.agent;
    const obstacles = this.obstacleProvider?.() ?? [];
    const anchor = rt.bellAnchor;
    // 摇铃留驻期先只在铃铛周边 4.5m 选点；实在找不到再放开全岛，绝不把小羊卡住。
    const distWeight = weights.distancePenalty ?? 0.04;
    for (const limited of (anchor ? [true, false] : [false])) {
      const candidates = ecology.findTopSpots(a.x, a.z, weights, {
        excludeSheepId: a.id,
        maxDist: activity === 'drink' ? 26 : 13,
        requireDry: true,
        nearWaterBank: activity === 'drink',
        random: this.random,
        predicate: (x, z) => this.isActivityPoint(x, z, obstacles)
          && !this.isSpotReservedByOther(rt, x, z, activity === 'nap' ? 0.72 : 0.82)
          && (!predicate || predicate(x, z))
          && (!limited || this.withinBellAnchor(anchor, x, z)),
      }, 4, 1.5);
      // 用真实 A* 步行路程替代直线距离做最终择优，避免隔着篱笆或小溪选到绕远路的点。
      let bestPick: { spot: PasturePoint; route: { path: PasturePoint[] | null; length: number }; score: number } | null = null;
      for (const spot of candidates) {
        const route = this.computeRoute(rt, spot.x, spot.z, false, true);
        if (!route) continue;
        const score = spot.rawScore - distWeight * route.length;
        if (!bestPick || score > bestPick.score) bestPick = { spot, route, score };
      }
      if (bestPick && this.startActivityWalk(rt, bestPick.spot, intent, bestPick.route)) return true;
    }
    return false;
  }

  private isForageSpot(ecology: EcologyField, x: number, z: number): boolean {
    const biome = this.field.getBiomeAt(x, z);
    return (biome === 'meadow' || biome === 'wheat') && ecology.sample(x, z).grassLush >= 0.45;
  }

  /** 摇铃留驻期内选点优先贴近铃铛 4.5m 的新草坡/小院；无锚点时不限制。 */
  private withinBellAnchor(anchor: { x: number; z: number } | null, x: number, z: number, radius = 4.5): boolean {
    return !anchor || Math.hypot(x - anchor.x, z - anchor.z) <= radius;
  }

  private tryFollowCompanion(rt: SheepRuntime, intent: 'none' | 'graze' | 'nap'): boolean {
    const a = rt.agent;
    const ecology = this.ecologyField;
    if (!ecology) return false;
    if (intent === 'none') {
      // 原有散步跟屁虫行为（幼羊 / 粘人性格）保持不变。
      if ((a.lifeStage !== 'lamb' && a.traitId !== 'clingy') || a.needs.social <= 0.35
        || this.random() >= 0.7) return false;
    } else {
      // 真实羊群效应：所有成年羊也会跟群吃草 / 抱团打盹，夜晚抱团更积极。
      const chance = intent === 'graze' ? 0.55 : (this.period === 'night' ? 0.8 : 0.68);
      if (this.random() >= chance) return false;
    }
    const companions = this.runtimes
      .filter(peer => peer !== rt && !peer.agent.externalControl
        && (intent === 'none' || peer.agent.state === intent))
      .map(peer => ({ peer: peer.agent, distance: Math.hypot(peer.agent.x - a.x, peer.agent.z - a.z) }))
      .filter(({ distance }) => distance > 0.4 && distance <= (intent === 'none' ? 7 : 6.5))
      .sort((first, second) => first.distance - second.distance);
    const obstacles = this.obstacleProvider?.() ?? [];
    for (const { peer } of companions) {
      const bearing = Math.atan2(a.x - peer.x, a.z - peer.z);
      for (const offset of [0.65, -0.65, 1.6, -1.6]) {
        const distance = intent === 'none' ? 1 + this.random() * 0.8 : 1 + this.random();
        const x = peer.x + Math.sin(bearing + offset) * distance;
        const z = peer.z + Math.cos(bearing + offset) * distance;
        if (!this.isActivityPoint(x, z, obstacles)) continue;
        if (intent === 'graze' && !this.isForageSpot(ecology, x, z)) continue;
        if (intent === 'nap' && (peer.state !== 'nap' || ecology.sample(x, z).shelter < 0.18)) continue;
        if (!this.withinBellAnchor(rt.bellAnchor, x, z)) continue;
        if (this.startActivityWalk(rt, { x, z }, intent)) return true;
      }
    }
    return false;
  }

  private getSocialPeers(rt: SheepRuntime): Array<{ peer: SheepRuntime; distance: number }> {
    const a = rt.agent;
    const reserved = new Set(this.runtimes
      .filter(peer => peer !== rt && peer.pendingIntent === 'socialize' && !peer.agent.externalControl)
      .map(peer => peer.socialPartnerId));
    return this.runtimes
      .filter(peer => peer !== rt && !reserved.has(peer.agent.id) && this.canApproachSocially(peer))
      .map(peer => ({ peer, distance: Math.hypot(peer.agent.x - a.x, peer.agent.z - a.z) }))
      .filter(({ distance }) => distance > 0.05 && distance <= 5)
      .sort((first, second) => first.distance - second.distance);
  }

  private tryPlanSocialize(rt: SheepRuntime, peers: ReadonlyArray<{ peer: SheepRuntime; distance: number }>): boolean {
    const a = rt.agent;
    const obstacles = this.obstacleProvider?.() ?? [];
    for (const { peer, distance } of peers) {
      const b = peer.agent;
      const x = b.x + (a.x - b.x) / distance * 0.78;
      const z = b.z + (a.z - b.z) / distance * 0.78;
      if (!this.isActivityPoint(x, z, obstacles) || !this.isClearSegment({ x, z }, b, obstacles)) continue;
      if (this.startActivityWalk(rt, { x, z }, 'socialize')) {
        rt.socialPartnerId = b.id;
        return true;
      }
    }
    return false;
  }

  private canApproachSocially(rt: SheepRuntime): boolean {
    const a = rt.agent;
    return !a.externalControl && (a.state === 'idle' || a.state === 'graze');
  }

  private finishActivityWalk(rt: SheepRuntime): boolean {
    const a = rt.agent;
    const { pendingIntent: intent, socialPartnerId, inspectTarget } = rt;
    const ecology = this.ecologyField;
    if (intent === 'bell') {
      rt.goal = 'bell';
      this.enterHop(rt);
      return true;
    }
    if (intent === 'none' || !ecology) return false;
    const obstacles = this.obstacleProvider?.() ?? [];
    if (intent === 'drink') {
      if (!this.isDrinkStandPoint(a.x, a.z, obstacles) || !this.getSipPoint(a.x, a.z)) return false;
    } else if (!this.isActivityPoint(a.x, a.z, obstacles)) {
      return false;
    }
    if (intent === 'graze') {
      if (!this.isForageSpot(ecology, a.x, a.z)) return false;
      this.enterGraze(rt);
      return true;
    }
    if (intent === 'inspect' && !inspectTarget) return false;
    if (intent === 'socialize') {
      const peer = this.runtimes.find(other => other.agent.id === socialPartnerId);
      if (!peer || !this.canApproachSocially(peer)) return false;
      const b = peer.agent;
      const distance = Math.hypot(a.x - b.x, a.z - b.z);
      if (distance < 0.62 || distance > 0.95 || !this.isClearSegment(a, b, this.obstacleProvider?.() ?? [])) return false;
      const duration = 4.5 + this.random() * 2.0;
      this.beginActivity(rt, 'socialize', duration);
      this.beginActivity(peer, 'socialize', duration);
      rt.goal = 'socialize';
      peer.goal = 'socialize';
      rt.socialPartnerId = b.id;
      peer.socialPartnerId = a.id;
      // 碰鼻头社交：两羊各冒一颗暖粉爱心。
      this.emitAboveSheep(a, 'social', 0.78);
      this.emitAboveSheep(b, 'social', 0.78);
      return true;
    }

    if (intent === 'drink') {
      this.beginDrink(rt);
    } else if (intent === 'nap') {
      this.beginNap(rt);
    } else {
      this.beginActivity(rt, 'inspect', 4 + this.random() * 2);
      rt.goal = 'inspect';
      rt.inspectTarget = inspectTarget;
      this.emitAboveSheep(a, 'inspect', 0.78);
      rt.emoteCooldown = 0;
    }
    return true;
  }

  private beginActivity(rt: SheepRuntime, state: 'drink' | 'nap' | 'socialize' | 'inspect', duration: number): void {
    this.clearIntent(rt);
    rt.agent.state = state;
    rt.stateTime = 0;
    rt.stateDuration = duration;
    rt.sleepy = state === 'nap';
    rt.expression = state === 'nap' ? 'sleepy' : state === 'socialize' ? 'happy' : 'normal';
  }

  private getSipPoint(x: number, z: number): PasturePoint | null {
    const center = this.field.getStreamCenterX(z);
    const direction = Math.sign(center - x);
    if (direction === 0) return null;
    // 优先朝溪心水平探，再补一对微斜探针以适配弯曲河岸。
    for (const reach of [0.20, 0.30, 0.40, 0.50]) {
      for (const dz of [0, 0.14, -0.14]) {
        const sip = { x: x + reach * direction, z: z + dz };
        if (this.field.getBiomeAt(sip.x, sip.z) === 'stream'
          && this.field.getGroundHeight(sip.x, sip.z) < this.field.waterLevel - 0.012
          && this.bridgeHeightSampler?.(sip.x, sip.z) == null) return sip;
      }
    }
    return null;
  }

  /** 若目标点与任一实体障碍重叠（精确表面距离 < pad），则跳过该候选点。 */
  private isBlockedByObstacle(x: number, z: number, pad = 0.22): boolean {
    const obstacles = this.obstacleProvider?.();
    if (!obstacles || obstacles.length === 0) return false;
    for (const o of obstacles) {
      if (queryObstacle(x, z, o).dist < pad) return true;
    }
    return false;
  }

  /** 特质通行权：仅「爱玩水（playful）」特质的小羊可直接涉水跨溪，普通羊必须过小木桥。 */
  private canWadeStream(agent: SheepAgent): boolean {
    return agent.traitId === 'playful';
  }

  /** 将小羊特质映射到对应的 Detour QueryFilter（原生支持区域通行权与路径偏好）。 */
  private getTraitNavFilter(agent: SheepAgent): NavFilterType {
    if (agent.traitId === 'playful') return NAV_FILTER_PLAYFUL;
    if (agent.traitId === 'dreamy') return NAV_FILTER_DREAMY;
    return NAV_FILTER_NORMAL;
  }

  /** 计算从当前位置到目标点的真实 Detour NavMesh 步行路线及实际路程（不可达返回 null）。 */
  private computeRoute(
    rt: SheepRuntime, tx: number, tz: number, allowDirectWade = false, _preferBridge = false,
  ): { path: PasturePoint[] | null; length: number } | null {
    const a = rt.agent;
    const nav = this.navGrid;
    const allowWater = allowDirectWade || this.canWadeStream(a);
    const filterType: NavFilterType = allowWater ? NAV_FILTER_PLAYFUL : this.getTraitNavFilter(a);
    const path = nav && !allowDirectWade
      ? nav.findPath(a.x, a.z, tx, tz, { allowWater, filterType })
      : undefined;
    if (path === null || path?.length === 0) return null;
    if (path) {
      let length = 0;
      let px = a.x;
      let pz = a.z;
      for (const p of path) {
        length += Math.hypot(p.x - px, p.z - pz);
        px = p.x;
        pz = p.z;
      }
      return { path, length };
    }
    return { path: null, length: Math.hypot(tx - a.x, tz - a.z) };
  }

  private applyComputedRoute(
    rt: SheepRuntime,
    tx: number,
    tz: number,
    route: { path: PasturePoint[] | null; length: number },
    allowDirectWade = false,
  ): void {
    const a = rt.agent;
    rt.waypoints.length = 0;
    rt.stuckTimer = 0;
    rt.progressX = a.x;
    rt.progressZ = a.z;
    rt.crowdDestX = tx;
    rt.crowdDestZ = tz;
    rt.crowdMoving = false;

    // 优先交由 Detour Crowd 执行工业级 NavMesh 走廊移动与群体 RVO 避让。
    if (rt.crowdAgent && this.navGrid?.isReady() && !allowDirectWade) {
      const filterType = this.getTraitNavFilter(a);
      const snapped = this.navGrid.snapToNavMesh(tx, tz, filterType);
      if (snapped) {
        rt.crowdDestX = snapped.x;
        rt.crowdDestZ = snapped.z;
        rt.targetX = snapped.x;
        rt.targetZ = snapped.z;
        rt.crowdAgent.requestMoveTarget(snapped);
        rt.crowdMoving = true;
        rt.stateDuration = Math.max(rt.stateDuration, 8 + route.length * 3.2);
        return;
      }
    }

    if (route.path) {
      for (const p of route.path) rt.waypoints.push({ x: p.x, z: p.z });
      const first = rt.waypoints.shift()!;
      rt.targetX = first.x;
      rt.targetZ = first.z;
      // 无论路径是否被拉直成单段，一律按真实路程给足时间，杜绝长路程走一半超时重算。
      rt.stateDuration = Math.max(rt.stateDuration, 8 + route.length * 3.2);
      return;
    }

    rt.targetX = tx;
    rt.targetZ = tz;
  }

  /**
   * 设置散步目标：优先使用 2D 网格 A* 寻路（自动穿过小木门、绕开围栏、优先走小木桥）；
   * 若目标被完全封闭围栏隔绝不可达则返回 false，供调用方换选可达目标。
   */
  private setWalkTarget(
    rt: SheepRuntime, tx: number, tz: number, allowDirectWade = false, preferBridge = false,
  ): boolean {
    const route = this.computeRoute(rt, tx, tz, allowDirectWade, preferBridge);
    if (!route) return false;
    this.applyComputedRoute(rt, tx, tz, route, allowDirectWade);
    return true;
  }

  /**
   * 中途被同伴挤卡、超时或到达微偏时的续行兜底：
   * 若身上仍有未完成的生理目标（喝水/吃饭/休息），优先原地重算路线继续完成，
   * 仅在连续重试仍不可达时才放弃并转入散步脱困。
   */
  private resumeOrFallbackGoal(rt: SheepRuntime): void {
    const goal = rt.goal;
    if ((goal === 'hydrate' || goal === 'meal' || goal === 'rest') && rt.goalRetryCount < 2) {
      rt.goalRetryCount += 1;
      const resumed = goal === 'hydrate'
        ? this.beginHydrate(rt)
        : goal === 'meal'
          ? this.beginMeal(rt)
          : this.beginRest(rt);
      if (resumed) return;
    }
    rt.goalRetryCount = 0;
    this.enterWalk(rt);
  }

  /** 选 2.2~5.5 外且避开树篱的可达散步目标；夜晚优先凑向暖光路灯，性格契合时偏向偏好区域。 */
  private planWalkTarget(rt: SheepRuntime): void {
    const a = rt.agent;
    const anchor = rt.bellAnchor;
    // 摇铃留驻期不往远处路灯/性格偏好区跑，先只在铃铛 4.5m 内散步，找不到再放开全岛。
    if (!anchor) {
      if (this.tryPlanLanternWalk(rt)) return;
      if (this.random() < 0.45 && this.tryPlanTraitWalk(rt)) return;
    }
    for (const limited of (anchor ? [true, false] : [false])) {
      for (let i = 0; i < 40; i++) {
        const angle = this.random() * TAU;
        const dist = 2.0 + this.random() * 3.5;
        const tx = a.x + Math.cos(angle) * dist;
        const tz = a.z + Math.sin(angle) * dist;
        if (limited && !this.withinBellAnchor(anchor, tx, tz)) continue;
        if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
        if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
        if (this.isBlockedByObstacle(tx, tz)) continue;
        if (this.setWalkTarget(rt, tx, tz)) return;
      }
    }
    // 兜底：若身处小围栏内，在身边较近范围找可达点散步，避免原地顶墙
    for (let i = 0; i < 16; i++) {
      const angle = this.random() * TAU;
      const dist = 0.9 + this.random() * 1.4;
      const tx = a.x + Math.cos(angle) * dist;
      const tz = a.z + Math.sin(angle) * dist;
      if (!this.field.isInsidePasture(tx, tz, 1.1)) continue;
      if (this.isBlockedByObstacle(tx, tz)) continue;
      if (this.setWalkTarget(rt, tx, tz)) return;
    }
    rt.targetX = a.x;
    rt.targetZ = a.z;
  }

  /** 按天生性格，45% 概率朝偏好区域选点；成功返回 true。 */
  private tryPlanTraitWalk(rt: SheepRuntime): boolean {
    switch (rt.agent.traitId) {
      case 'curious':
        return this.tryPlanSpotWalk(rt, this.envSpots.daisy, 2.0);
      case 'gentle':
        return this.tryPlanSpotWalk(rt, this.envSpots.sakura, 2.3);
      case 'playful':
        return this.tryPlanConditionWalk(rt, (x, z) => {
          const d = this.field.getStreamDistance(x, z);
          return d < 1.35 && d > 0.8;
        });
      case 'foodie':
        return this.tryPlanConditionWalk(rt, (x, z) => this.field.getBiomeAt(x, z) === 'wheat');
      case 'dreamy':
        return this.tryPlanConditionWalk(rt, (x, z) => {
          const d = this.field.getPathDistance(x, z);
          return d < 1.2 && d > 0.35;
        });
      default:
        return false;
    }
  }

  /** 在锚点（樱花 / 雏菊）附近找一处可站立落点。 */
  private tryPlanSpotWalk(
    rt: SheepRuntime,
    spots: ReadonlyArray<{ x: number; z: number }>,
    radius: number,
  ): boolean {
    if (spots.length === 0) return false;
    const spot = spots[Math.floor(this.random() * spots.length)];
    for (let i = 0; i < 20; i++) {
      const angle = this.random() * TAU;
      const dist = 0.6 + this.random() * radius;
      const tx = spot.x + Math.cos(angle) * dist;
      const tz = spot.z + Math.sin(angle) * dist;
      if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
      if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
      if (this.field.getStreamDistance(tx, tz) <= 0.8) continue;
      if (this.isBlockedByObstacle(tx, tz)) continue;
      if (this.setWalkTarget(rt, tx, tz)) return true;
    }
    return false;
  }

  /** 以当前小羊为圆心，随机采样满足地貌条件（麦田 / 小溪沿岸 / 泥路旁）的落点。 */
  private tryPlanConditionWalk(
    rt: SheepRuntime,
    predicate: (x: number, z: number) => boolean,
  ): boolean {
    const a = rt.agent;
    for (let i = 0; i < 28; i++) {
      const angle = this.random() * TAU;
      const dist = 1.8 + this.random() * 3.6;
      const tx = a.x + Math.cos(angle) * dist;
      const tz = a.z + Math.sin(angle) * dist;
      if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
      if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
      if (this.field.getStreamDistance(tx, tz) <= 0.8) continue;
      if (!predicate(tx, tz)) continue;
      if (this.isBlockedByObstacle(tx, tz)) continue;
      if (this.setWalkTarget(rt, tx, tz)) return true;
    }
    return false;
  }

  /** 夜晚有路灯时，尝试在灯下暖光半径内找一个合规落点；成功返回 true。 */
  private tryPlanLanternWalk(rt: SheepRuntime): boolean {
    if (this.nightFactor <= 0.35 || this.lanternSpots.length === 0) return false;
    // 怕黑粘人的小羊在夜里更执着地往灯下凑。
    const chance = rt.agent.traitId === 'clingy'
      ? 0.85 * this.nightFactor
      : 0.55 * this.nightFactor;
    if (this.random() >= chance) return false;

    const a = rt.agent;
    const lantern = this.pickLantern(a.x, a.z);
    for (let i = 0; i < 12; i++) {
      const angle = this.random() * TAU;
      const radius = 0.75 + this.random() * 1.35;
      const tx = lantern.x + Math.cos(angle) * radius;
      const tz = lantern.z + Math.sin(angle) * radius;
      if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
      if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
      if (this.field.getStreamDistance(tx, tz) <= 0.85) continue;
      if (this.isBlockedByObstacle(tx, tz)) continue;
      if (this.setWalkTarget(rt, tx, tz)) return true;
    }
    return false;
  }

  /** 70% 选最近的路灯，30% 随机一盏，避免所有小羊挤在同一盏灯下。 */
  private pickLantern(x: number, z: number): { x: number; z: number } {
    if (this.random() < 0.7) {
      let best = this.lanternSpots[0];
      let bestDist = Infinity;
      for (const spot of this.lanternSpots) {
        const d = (spot.x - x) ** 2 + (spot.z - z) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = spot;
        }
      }
      return best;
    }
    return this.lanternSpots[Math.floor(this.random() * this.lanternSpots.length)];
  }

  /** 是否靠近任意一盏路灯（用于判断能否安心在灯下打盹）。 */
  private isNearLantern(x: number, z: number, radius: number): boolean {
    if (this.lanternSpots.length === 0) return false;
    const r2 = radius * radius;
    for (const spot of this.lanternSpots) {
      const dx = spot.x - x;
      const dz = spot.z - z;
      if (dx * dx + dz * dz < r2) return true;
    }
    return false;
  }

  /** 按帧累计生境 / 时段 / 装饰锚点浸润秒数，并推进幼年小羊成长。 */
  private accumulateEnvironment(rt: SheepRuntime, dt: number): void {
    if (!(dt > 0)) return;
    const agent = rt.agent;
    const env = agent.environmentSeconds;
    const biome = this.field.getBiomeAt(agent.x, agent.z);
    if (biome === 'stream') env.stream += dt;
    else if (biome === 'wheat') env.wheat += dt;
    else if (biome === 'path') env.path += dt;
    else env.meadow += dt;

    if (this.isWithinSpots(agent.x, agent.z, this.envSpots.sakura, 2.8)) env.sakura += dt;
    if (this.isWithinSpots(agent.x, agent.z, this.envSpots.daisy, 2.4)) env.daisy += dt;
    if (this.isUnderCloudShadow(agent.x, agent.z)) env.cloud += dt;

    if (this.period === 'dawn') env.dawn += dt;
    else if (this.period === 'dusk') env.dusk += dt;
    else if (this.period === 'night' && this.isNearLantern(agent.x, agent.z, 3)) {
      env.nightLantern += dt;
    }

    if (agent.lifeStage === 'lamb') {
      agent.growthProgress = clamp(agent.growthProgress + dt / LAMB_GROWTH_SECONDS, 0, 1);
      rt.breedSyncTimer -= dt;
      const matured = agent.growthProgress >= 1;
      if (matured || rt.breedSyncTimer <= 0) {
        rt.breedSyncTimer = 2;
        if (matured) {
          const finalBreed = resolveAdultBreed(agent.traitId, env);
          agent.lifeStage = 'adult';
          agent.growthProgress = 1;
          agent.breedId = finalBreed;
          this.syncSheepAppearance(agent);
          this.breedMatureHandler?.(agent, finalBreed);
        } else {
          this.syncSheepAppearance(agent);
        }
      }
    }
  }

  private isWithinSpots(
    x: number,
    z: number,
    spots: ReadonlyArray<{ x: number; z: number }>,
    radius: number,
  ): boolean {
    const r2 = radius * radius;
    for (const spot of spots) {
      const dx = spot.x - x;
      const dz = spot.z - z;
      if (dx * dx + dz * dz < r2) return true;
    }
    return false;
  }

  /** 云影 Vector4：x/z 分量存中心平面坐标，z 分量存半径，w 为强度。 */
  private isUnderCloudShadow(x: number, z: number): boolean {
    for (const shadow of this.envSpots.cloudShadows) {
      if (shadow.w <= 0.1) continue;
      const dx = shadow.x - x;
      const dz = shadow.y - z;
      const radius = Math.max(0.5, shadow.z);
      if (dx * dx + dz * dz < radius * radius) return true;
    }
    return false;
  }

  /**
   * 每帧推进真实生理闭环（外部接管期间冻结）。返回值表示当前吃草地是否
   * “脚下草已被啃短、但还没吃饱”，供挪步续吃逻辑使用。
   */
  private updatePhysiology(rt: SheepRuntime, dt: number): boolean {
    const a = rt.agent;
    const p = a.physiology;
    const prof = a.profile;
    const state = a.state;
    const ecology = this.ecologyField;
    const sample = ecology ? ecology.sample(a.x, a.z, a.id) : null;
    const grassLush = sample?.grassLush ?? 1;

    const base = SHEEP_PHYSIOLOGY_BASELINE;

    // 饱腹度：对标真实散养绵羊的晨/晚牧节奏，走动耗得多、趴卧反刍耗得少。
    if (state === 'graze') {
      const intake = base.grazeIntakePerSec * (0.45 + 0.55 * grassLush);
      p.fullness = clamp(p.fullness + intake * dt, 0, 1);
      p.rumination = clamp(p.rumination + intake * 0.85 * dt, 0, 1);
      ecology?.consumeForage(a.x, a.z, dt * base.grazeForageConsumePerSec);
      // 一阶无小溪时，鲜草露水顺带解渴。
      if (!this.hasWaterAccess()) p.hydration = clamp(p.hydration + base.dewHydrationPerSec * dt, 0, 1);
    } else {
      const activity = state === 'walk' || state === 'wade' || state === 'hop' ? 1.2
        : state === 'nap' ? 0.6 : 1;
      const grazingPeak = (this.period === 'dawn' || this.period === 'dusk') ? 1.25 : 1;
      p.fullness = clamp(p.fullness - dt * base.fullnessDrainPerSec * prof.metabolism * activity * grazingPeak, 0, 1);
    }

    // 水分：真实绵羊耐渴，吃干草与正午暴晒最易口渴，溪边低头慢啜稳稳补满。
    if (state === 'drink') {
      p.hydration = clamp(p.hydration + base.drinkIntakePerSec * dt, 0, 1);
    } else {
      const rate = base.hydrationBaseDrainPerSec
        + (state === 'graze' ? base.hydrationGrazeDrainPerSec : 0)
        + (this.period === 'noon' ? base.hydrationNoonDrainPerSec * prof.sunHeatSensitivity : 0);
      p.hydration = clamp(p.hydration - dt * rate, 0, 1);
    }

    // 精力：真实绵羊白天精力充沛、深度睡眠极少；正午避暑反刍、夜晚抱团夜栖。
    if (state === 'nap') {
      const shelter = sample?.shelter ?? 0;
      p.energy = clamp(p.energy + dt * base.napRecoverPerSec * (1 + 0.45 * shelter), 0, 1);
      if (p.rumination > 0.01) {
        const digested = Math.min(p.rumination, dt * base.ruminationDigestPerSec);
        p.rumination -= digested;
        a.woolGrowth = clamp(a.woolGrowth + digested * 0.65, 0, 1);
        a.mesh.setWoolGrowth(a.woolGrowth);
      }
    } else {
      const periodFactor = this.period === 'noon' ? 1.45 * prof.sunHeatSensitivity
        : this.period === 'night' ? 2.1 * prof.darkFearSensitivity : 0.65;
      let rate = base.energyBaseDrainPerSec * prof.metabolism * periodFactor;
      if (p.fullness > 0.78 && p.rumination > 0.45) {
        rate += base.ruminationDrowsyPerSec * (this.period === 'noon' ? 1.6 : 1);
      }
      p.energy = clamp(p.energy - dt * rate, 0, 1);
    }

    // 社交：群居动物身旁有同伴即安心回温，独处久了才主动贴近同伴碰鼻头。
    const hasCompany = this.runtimes.some(peer => peer !== rt && !peer.agent.externalControl
      && Math.hypot(peer.agent.x - a.x, peer.agent.z - a.z) <= 2.5
      && (peer.agent.state === 'graze' || peer.agent.state === 'nap' || peer.agent.state === 'idle'));
    let socialDelta = hasCompany ? base.socialCompanyGainPerSec : -base.socialAloneDrainPerSec;
    if (state === 'socialize' || state === 'inspect') socialDelta = base.socialInteractGainPerSec;
    p.social = clamp(p.social + dt * socialDelta, 0, 1);

    syncNeeds(a);
    return state === 'graze' && rt.stateTime > 2.0
      && grassLush < 0.37 && p.fullness < prof.eatFull;
  }

  private facePoint(agent: SheepAgent, point: PasturePoint, dt: number): void {
    const yaw = Math.atan2(point.x - agent.x, point.z - agent.z);
    agent.yaw += angleDelta(agent.yaw, yaw) * (1 - Math.exp(-6 * dt));
  }

  private updateAgent(rt: SheepRuntime, dt: number, elapsed: number): void {
    const a = rt.agent;

    this.accumulateEnvironment(rt, dt);

    if (rt.bellAnchor) {
      rt.bellAnchor.ttl -= dt;
      if (rt.bellAnchor.ttl <= 0) rt.bellAnchor = null;
    }

    if (a.externalControl) {
      if (a.state === 'nap') {
        rt.goal = 'none';
        this.enterIdle(rt);
      }
      rt.lieDown = approach(rt.lieDown, 0, 9, dt);
      a.mesh.setInteractionLieDown(rt.lieDown);
      // 交互接管期间完全交出位置与姿态控制权，由交互控制器驱动。
      return;
    }

    if (a.woolGrowth >= 0.95) {
      rt.fullWoolTimer += dt;
      if (rt.fullWoolTimer >= rt.nextDropAt) {
        rt.fullWoolTimer = 0;
        rt.nextDropAt = 24 + this.random() * 20;
        a.woolGrowth = Math.max(0.84, a.woolGrowth - 0.1);
        a.mesh.setWoolGrowth(a.woolGrowth);
        if (this.naturalDropHandler) {
          const side = this.random() < 0.5 ? 1 : -1;
          const origin = new THREE.Vector3(
            a.x + Math.cos(a.yaw) * 0.24 * side,
            a.mesh.root.position.y + 0.36,
            a.z - Math.sin(a.yaw) * 0.24 * side,
          );
          this.naturalDropHandler(a, origin);
        }
      }
    } else {
      rt.fullWoolTimer = 0;
    }

    rt.stateTime += dt;
    const depletedForage = this.updatePhysiology(rt, dt);

    let moveX = 0;
    let moveZ = 0;
    let poseWalkSpeed = 0;
    let crowdDriven = false;
    const prevX = a.x;
    const prevZ = a.z;
    const prevYaw = a.yaw;
    let headPitchTarget = 0.02;
    let headYawTarget = 0;
    let headRollTarget = 0;
    let squashTarget = 1;
    let earBounceTarget = 0;
    let tailWagTarget = 0.1;
    let tremble = 0;
    let kick = 0;
    let lift = 0;
    // 当前是否踩在桥面上：用于跳过涉水、放宽边界回拉与实体障碍推出。
    const bridgeYBefore = this.bridgeHeightSampler ? this.bridgeHeightSampler(a.x, a.z) : null;

    switch (a.state) {
      case 'idle': {
        rt.nextLook -= dt;
        if (rt.nextLook <= 0) {
          rt.nextLook = 1.2 + this.random();
          rt.lookYaw = (this.random() * 2 - 1) * 0.42;
          rt.lookRoll = this.random() < 0.3 ? (this.random() * 2 - 1) * 0.14 : 0;
        }
        headPitchTarget = rt.sleepy ? 0.1 : 0.02;
        headYawTarget = rt.lookYaw;
        headRollTarget = rt.lookRoll;
        rt.expression = rt.sleepy ? 'sleepy' : 'normal';
        if (rt.stateTime >= rt.stateDuration) this.chooseNext(rt);
        break;
      }
      case 'graze': {
        // 吃草本身保留轻度即时长毛，大量长毛来自后续趴卧反刍。
        const previous = a.woolGrowth;
        a.woolGrowth = Math.min(1, a.woolGrowth + SHEEP_PHYSIOLOGY_BASELINE.grazeWoolGrowthPerSec * dt);
        if (a.woolGrowth !== previous) a.mesh.setWoolGrowth(a.woolGrowth);
        rt.grazeSearchCooldown = Math.max(0, rt.grazeSearchCooldown - dt);
        // 吃草期间每隔 3.8s 轻柔再冒一次草芽气泡。
        rt.emoteCooldown -= dt;
        if (rt.emoteCooldown <= 0) {
          rt.emoteCooldown += 3.8;
          this.emitAboveSheep(a, 'graze', 0.78);
        }
        headPitchTarget = 0.56 + 0.06 * Math.sin(elapsed * 5.5 + a.id);
        tailWagTarget = 0.22;
        earBounceTarget = 0.06;
        tremble = 0.3;
        rt.expression = 'normal';
        if (a.physiology.fullness >= a.profile.eatFull) {
          // 真正吃饱，才结束这顿饭。
          rt.goal = 'none';
          if (a.woolGrowth >= 0.98 && this.random() < 0.75) {
            this.enterHop(rt);
            squashTarget = 0.84;
            rt.expression = 'normal';
          } else {
            this.chooseNext(rt);
          }
        } else if (depletedForage && rt.grazeSearchCooldown <= 0) {
          // 没吃饱但草被啃短：不放弃进餐目标，挪步到旁边丰茂草地接着吃。
          if (!this.continueGrazingNearby(rt)) rt.grazeSearchCooldown = 1.5;
        } else if (rt.stateTime >= rt.stateDuration) {
          rt.goal = 'none';
          this.chooseNext(rt);
        }
        break;
      }
      case 'walk':
      case 'wade': {
        const inStream = bridgeYBefore === null && this.field.getBiomeAt(a.x, a.z) === 'stream';
        if (a.state === 'walk' && inStream) this.enterWade(rt);
        else if (a.state === 'wade' && !inStream) a.state = 'walk';

        const wading = a.state === 'wade';
        // baseActivity 微调散步速度：活泼的小羊脚步更轻快，慢吞吞的更悠闲；步速贴合小短腿真实步幅。
        const activity = getTraitById(a.traitId).baseActivity;
        const stagePace = a.lifeStage === 'lamb' ? 0.88 : 1;
        const urgency = rt.bellUrgency ? 1.2 : 1;
        const speed = (0.58 + (1 - rt.personality) * 0.18) * (0.92 + 0.16 * activity) * stagePace * urgency;
        tailWagTarget = wading ? 1.2 : 0.6;
        earBounceTarget = wading ? 0.35 : 0.12;
        headPitchTarget = wading ? 0.1 : 0.06;
        if (rt.bellUrgency && rt.emoteCooldown > 0) {
          rt.emoteCooldown -= dt;
          headPitchTarget = -0.22;
          earBounceTarget = 0.75;
        }
        lift = wading ? 0.014 * (0.5 + 0.5 * Math.sin(rt.walkCycle * 2)) : 0;
        rt.expression = 'normal';

        const dx = rt.targetX - a.x;
        const dz = rt.targetZ - a.z;
        const dist = rt.crowdAgent && rt.crowdMoving
          ? Math.hypot(rt.crowdDestX - a.x, rt.crowdDestZ - a.z)
          : Math.hypot(dx, dz);
        let yieldingOrTurning = false;
        let crowdSettledNearGoal = false;

        if (rt.crowdAgent && rt.crowdMoving) {
          // 工业级 Detour Crowd 驱动：由 Recast NavMesh 走廊 + RVO 群体避让直接输出平滑位置与速度。
          crowdDriven = true;
          const desiredSpeed = speed * (wading ? 0.65 : 1);
          if (Math.abs(rt.crowdAgent.maxSpeed - desiredSpeed) > 0.02) {
            rt.crowdAgent.maxSpeed = desiredSpeed;
          }
          const cPos = rt.crowdAgent.position();
          const cVel = rt.crowdAgent.velocity();
          const vMag = Math.hypot(cVel.x, cVel.z);
          if (vMag > 0.04) {
            const targetYaw = Math.atan2(cVel.x, cVel.z);
            const yawErr = angleDelta(a.yaw, targetYaw);
            if (Math.abs(yawErr) > 0.6) yieldingOrTurning = true;
            const turnRate = Math.abs(yawErr) > 0.7 ? 7.8 : 6.2;
            a.yaw += yawErr * (1 - Math.exp(-turnRate * dt));
          } else if (dist < 0.36) {
            crowdSettledNearGoal = true;
          } else {
            yieldingOrTurning = true;
          }
          a.x = cPos.x;
          a.z = cPos.z;
        } else if (dist > 0.001) {
          let steerX = dx / dist;
          let steerZ = dz / dist;
          let speedScale = 1;

          // 前瞻切向绕障转向（Look-Ahead Steering）：按精准 OBB/圆形表面探测前方树干/路灯/推车及同伴小羊。
          if (bridgeYBefore === null) {
            const rightX = -steerZ;
            const rightZ = steerX;
            const selfCoreRadius = a.lifeStage === 'lamb' ? 0.17 : 0.24;
            let avoidX = 0;
            let avoidZ = 0;
            const obstacles = this.obstacleProvider?.();
            if (obstacles && obstacles.length > 0) {
              const lookAhead = Math.min(1.05, dist);
              for (const o of obstacles) {
                const boundR = obstacleBoundRadius(o);
                if (Math.hypot(o.x - a.x, o.z - a.z) > lookAhead + boundR + 0.5) continue;
                const hit = queryObstacle(a.x, a.z, o);
                const ox = hit.cx - a.x;
                const oz = hit.cz - a.z;
                const ahead = ox * steerX + oz * steerZ;
                if (ahead < -0.12 || ahead > lookAhead) continue;
                const side = ox * rightX + oz * rightZ;
                const clearance = selfCoreRadius + 0.16;
                if (Math.abs(side) >= clearance) continue;
                const weight = (1 - Math.abs(side) / clearance)
                  * (1 - Math.max(0, ahead) / (lookAhead + 0.01));
                // 对长条形 OBB（如栅栏/看板/推车），最近点恒在正前方导致 side≈0 左右翻跳；
                // 改用障碍中心相对前进方向的位置（辅以小羊 id 稳定破平），让小羊坚定地沿墙滑向较近端绕过！
                const centerSide = (o.x - a.x) * rightX + (o.z - a.z) * rightZ;
                const stableSide = o.kind === 'box'
                  ? (Math.abs(centerSide) > 0.06 ? centerSide : (a.id % 2 === 0 ? 1 : -1))
                  : (Math.abs(side) > 0.03 ? side : (a.id % 2 === 0 ? 1 : -1));
                const turnSign = stableSide >= 0 ? -1 : 1;
                // 沿墙体表面法线的切向方向滑动，平滑绕到栅栏两头，绝不顶墙抖动。
                const tanX = -hit.nz * turnSign;
                const tanZ = hit.nx * turnSign;
                avoidX += (tanX * 0.75 + rightX * turnSign * 0.65) * weight * 1.85;
                avoidZ += (tanZ * 0.75 + rightZ * turnSign * 0.65) * weight * 1.85;
              }
            }
            // 同时提前绕开前方的其他小羊（贴合真实蓬松体积，不再离老远就被弹开）。
            const lookAheadPeer = Math.min(1.15, dist);
            let blockedByPeerAhead = false;
            for (const other of this.runtimes) {
              if (other === rt) continue;
              const ox = other.agent.x - a.x;
              const oz = other.agent.z - a.z;
              const dPeer = Math.hypot(ox, oz);
              const ahead = ox * steerX + oz * steerZ;
              if (ahead < -0.08 || ahead > lookAheadPeer) continue;
              const side = ox * rightX + oz * rightZ;
              const peerClearance = (a.lifeStage === 'lamb' || other.agent.lifeStage === 'lamb') ? 0.56 : 0.68;
              if (dPeer < peerClearance * 0.82 && ahead > 0.08 && Math.abs(side) < peerClearance * 0.55) {
                blockedByPeerAhead = true;
              }
              if (Math.abs(side) >= peerClearance) continue;
              const weight = (1 - Math.abs(side) / peerClearance)
                * (1 - Math.max(0, ahead) / (lookAheadPeer + 0.01)) * 1.25;
              const turnSign = side >= 0 ? -1 : 1;
              avoidX += rightX * turnSign * weight * 1.65;
              avoidZ += rightZ * turnSign * weight * 1.65;
            }
            if (avoidX !== 0 || avoidZ !== 0) {
              steerX += avoidX;
              steerZ += avoidZ;
              const sLen = Math.hypot(steerX, steerZ);
              if (sLen > 1e-4) {
                steerX /= sLen;
                steerZ /= sLen;
              }
            }
            // 若同伴就在正前方极近处，礼貌减速让步/侧绕，绝不把对方顶滑。
            if (blockedByPeerAhead) {
              speedScale = 0.25;
              yieldingOrTurning = true;
            }
          }

          const targetYaw = Math.atan2(steerX, steerZ);
          const yawErr = angleDelta(a.yaw, targetYaw);
          if (Math.abs(yawErr) > 0.6) yieldingOrTurning = true;
          const turnRate = Math.abs(yawErr) > 0.7 ? 7.8 : 5.8;
          a.yaw += yawErr * (1 - Math.exp(-turnRate * dt));

          // 大角度掉头时先就地小碎步转过身来再迈步前进，杜绝侧身/倒退漂移感。
          const alignScale = clamp(Math.cos(yawErr), 0.14, 1);
          const groundSpeed = speed * speedScale * alignScale * (wading ? 0.65 : 1);
          const fwdBlend = clamp((Math.abs(yawErr) - 0.35) / 1.1, 0, 0.55);
          const dirX = THREE.MathUtils.lerp(steerX, Math.sin(a.yaw), fwdBlend);
          const dirZ = THREE.MathUtils.lerp(steerZ, Math.cos(a.yaw), fwdBlend);
          const dirLen = Math.hypot(dirX, dirZ) || 1;
          moveX = (dirX / dirLen) * groundSpeed;
          moveZ = (dirZ / dirLen) * groundSpeed;
        }

        // 卡顿脱困检测：正常礼让同伴或大角度原地转身时大幅放缓计时，避免误判卡死把长路线抹掉。
        if (Math.hypot(a.x - rt.progressX, a.z - rt.progressZ) >= 0.20) {
          rt.progressX = a.x;
          rt.progressZ = a.z;
          rt.stuckTimer = 0;
        } else {
          rt.stuckTimer += dt * (yieldingOrTurning ? 0.35 : 1);
        }

        const arrivalRadius = rt.pendingIntent === 'drink' ? 0.16
          : rt.pendingIntent === 'none' ? 0.28 : 0.38;
        const reachedEnd = dist < arrivalRadius || crowdSettledNearGoal;
        const drinkReadyNow = rt.pendingIntent === 'drink' && rt.waypoints.length === 0
          && dist < 0.34 && this.getSipPoint(a.x, a.z) !== null
          && this.field.getGroundHeight(a.x, a.z) >= this.field.waterLevel - 0.06;
        // 临近终点时动态检测目标坑位是否被其他静止小羊占住：不等卡死，立刻换旁边空位！
        if (rt.pendingIntent !== 'none'
          && rt.pendingIntent !== 'socialize'
          && rt.pendingIntent !== 'bell'
          && rt.waypoints.length === 0
          && dist < 1.35
          && this.isDestinationOccupiedByStationary(rt, rt.targetX, rt.targetZ, 0.68)) {
          moveX = moveZ = 0;
          this.resumeOrFallbackGoal(rt);
        } else if (rt.pendingIntent !== 'none' && rt.waypoints.length === 0 && (reachedEnd || drinkReadyNow)) {
          moveX = moveZ = 0;
          if (!this.finishActivityWalk(rt)) this.resumeOrFallbackGoal(rt);
        } else if (rt.stuckTimer >= (rt.goal !== 'none' ? 3.2 : 2.0)) {
          rt.waypoints.length = 0;
          rt.stuckTimer = 0;
          if (rt.pendingIntent === 'none') this.chooseNext(rt);
          else this.resumeOrFallbackGoal(rt);
        } else if (dist < 0.32 && rt.waypoints.length > 0) {
          // 平滑衔接下一个过桥路点，不在桥中央停下或改道。
          const next = rt.waypoints.shift()!;
          rt.targetX = next.x;
          rt.targetZ = next.z;
          rt.stateTime = 0;
          rt.stateDuration = Math.max(rt.stateDuration, 12);
          rt.stuckTimer = 0;
          rt.progressX = a.x;
          rt.progressZ = a.z;
        } else if (rt.stateTime >= rt.stateDuration || reachedEnd) {
          if (rt.pendingIntent === 'none') this.chooseNext(rt);
          else this.resumeOrFallbackGoal(rt);
        }
        break;
      }
      case 'hop': {
        const t = rt.stateTime;
        const crouchEnd = 0.15;
        const airEnd = 0.6;
        poseWalkSpeed = 0.2;
        rt.walkCycle += dt * 4.2;
        headPitchTarget = 0.02;
        if (t < crouchEnd) {
          squashTarget = 0.84;
          rt.expression = 'normal';
        } else if (t < airEnd) {
          const u = (t - crouchEnd) / (airEnd - crouchEnd);
          lift = 4 * 0.32 * u * (1 - u);
          squashTarget = 1.14;
          rt.expression = 'happy';
          earBounceTarget = 0.7;
          tailWagTarget = 1.8;
          tremble = 0.6;
          kick = 1;
          moveX = Math.sin(a.yaw) * 0.3;
          moveZ = Math.cos(a.yaw) * 0.3;
        } else {
          if (!rt.hopLanded) {
            rt.hopLanded = true;
            rt.squashY.snapTo(0.86);
          }
          squashTarget = 1;
          rt.expression = 'happy';
          earBounceTarget = 0.35;
          tailWagTarget = 0.9;
          tremble = 0.25;
        }
        if (t >= rt.stateDuration) this.chooseNext(rt);
        break;
      }
      case 'drink': {
        const sip = this.getSipPoint(a.x, a.z);
        const p = a.physiology;
        // 解渴了才离开溪边；28s 仅作极端防卡死兜底。
        if (!sip || p.hydration >= a.profile.drinkFull || rt.stateTime >= rt.stateDuration) {
          if (p.hydration >= a.profile.drinkFull) rt.goal = 'none';
          this.chooseNext(rt);
          break;
        }
        this.facePoint(a, sip, dt);
        headPitchTarget = 0.86 + Math.sin(elapsed * 5.2) * 0.08;
        earBounceTarget = 0.15;
        // 喝水期间每隔 2.6s 轻柔再冒一次水滴气泡。
        rt.emoteCooldown -= dt;
        if (rt.emoteCooldown <= 0) {
          rt.emoteCooldown += 2.6;
          this.emitAboveSheep(a, 'drink', 0.72);
        }
        rt.sipTimer -= dt;
        if (rt.sipTimer <= 0) {
          rt.sipTimer += 0.9;
          this.waterSipHandler?.(sip.x, sip.z, 0.22);
        }
        break;
      }
      case 'nap': {
        headPitchTarget = 0.23;
        headRollTarget = 0.12;
        tailWagTarget = 0;
        rt.nightStayTimer = Math.max(0, rt.nightStayTimer - dt);
        const p = a.physiology;
        const prof = a.profile;
        const isNight = this.period === 'night' || this.nightFactor > 0.55;
        const wakeTarget = isNight ? Math.min(0.98, prof.sleepWake + 0.06) : prof.sleepWake;
        let awake = p.energy >= wakeTarget;
        if (awake && rt.nightStayTimer > 0) awake = false;
        if (awake && !isNight && p.rumination > 0.2 && rt.stateTime < 12) awake = false;
        if (awake && isNight && rt.stateTime < 22) awake = false;
        if (awake || rt.stateTime >= rt.stateDuration) {
          // 夜里只要还没饿到极低，醒来多半继续在灯下 / 小院安心续睡直到天亮。
          if (isNight && p.fullness > 0.20 && rt.stateTime < rt.stateDuration && this.random() < 0.7) {
            rt.nightStayTimer = 6 + this.random() * 4;
            rt.stateTime = 0;
            rt.goal = 'rest';
          } else {
            rt.goal = 'none';
            this.chooseNext(rt);
          }
          break;
        }
        // 打盹期间每隔 2.6s 轻柔再冒一次 zZ 气泡。
        rt.emoteCooldown -= dt;
        if (rt.emoteCooldown <= 0) {
          rt.emoteCooldown += 2.6;
          this.emitAboveSheep(a, 'zzz', 0.62, 0.18);
        }
        break;
      }
      case 'socialize': {
        const peer = this.agents.find(other => other.id === rt.socialPartnerId);
        if (!peer || peer.externalControl || peer.state !== 'socialize' || rt.stateTime >= rt.stateDuration
          || Math.hypot(peer.x - a.x, peer.z - a.z) > 1.15) {
          this.chooseNext(rt);
          break;
        }
        this.facePoint(a, peer, dt);
        headPitchTarget = 0.17 + 0.12 * Math.sin(rt.stateTime * 3);
        headRollTarget = 0.15 * Math.sin(rt.stateTime * 3) * (a.id < peer.id ? 1 : -1);
        tailWagTarget = 1.45;
        earBounceTarget = 0.22;
        break;
      }
      case 'inspect': {
        if (!rt.inspectTarget || rt.stateTime >= rt.stateDuration) {
          this.chooseNext(rt);
          break;
        }
        this.facePoint(a, rt.inspectTarget, dt);
        headPitchTarget = -0.15;
        headRollTarget = 0.19 * Math.sin(rt.stateTime * 2.8);
        earBounceTarget = 0.23;
        break;
      }
    }

    // Detour Crowd 接管行走时自带 RVO 群体避让与 NavMesh 边界约束；仅在非 Crowd 态走轻量防穿模兜底。
    let sepX = 0;
    let sepZ = 0;
    if (!crowdDriven) {
      const selfStationary = isStationary(a.state);
      const selfMass = (a.lifeStage === 'lamb' ? 0.8 : 1.25) * (selfStationary ? 8.0 : 1.8);
      for (const other of this.runtimes) {
        if (other === rt) continue;
        const dx = a.x - other.agent.x;
        const dz = a.z - other.agent.z;
        const d = Math.hypot(dx, dz);
        const bodyDist = (a.lifeStage === 'lamb' || other.agent.lifeStage === 'lamb') ? 0.44 : 0.54;
        if (d > 0 && d < bodyDist) {
          const otherStationary = isStationary(other.agent.state);
          const otherMass = (other.agent.lifeStage === 'lamb' ? 0.8 : 1.25) * (otherStationary ? 8.0 : 1.8);
          const yieldRatio = otherMass / (selfMass + otherMass);
          const strength = ((bodyDist - d) * 1.45 * yieldRatio) / d;
          sepX += dx * strength;
          sepZ += dz * strength;
        } else if (d === 0) {
          sepX += (this.random() - 0.5) * 0.2;
          sepZ += (this.random() - 0.5) * 0.2;
        }
      }
      const maxSep = selfStationary ? 0.08 : 0.45;
      const sepMag = Math.hypot(sepX, sepZ);
      if (sepMag > maxSep) {
        sepX = (sepX / sepMag) * maxSep;
        sepZ = (sepZ / sepMag) * maxSep;
      }
    }

    // 靠近岛屿边缘时向中心(0,0)温和回拉，并重新规划散步目标。
    // 踩在桥面或 Crowd 驱动时不回拉，避免干扰 NavMesh 走廊。
    let pullX = 0;
    let pullZ = 0;
    if (!crowdDriven && bridgeYBefore === null && !this.field.isInsidePasture(a.x, a.z, 1.05)) {
      const d = Math.max(0.001, Math.hypot(a.x, a.z));
      pullX = (-a.x / d) * 1.35;
      pullZ = (-a.z / d) * 1.35;
      if (!rt.wasOutside && rt.pendingIntent === 'none' && (a.state === 'walk' || a.state === 'wade')) {
        this.planWalkTarget(rt);
      }
      rt.wasOutside = true;
    } else {
      rt.wasOutside = false;
    }

    if (!crowdDriven) {
      a.x += (moveX + sepX + pullX) * dt;
      a.z += (moveZ + sepZ + pullZ) * dt;
    }

    // 行走态完全交由 Detour Crowd（NavMesh + RVO + 特质 QueryFilter）权威控制，
    // 绝不叠加旧的硬投影或水岸回推，彻底消除两套系统在窄口/桥面/岸边抢位置抖动；
    // 非行走态（静止、小跳、拎起落位、WASM 尚未加载的前 ~20ms）保留双圆胶囊硬防穿模，并在下帧自动同步回 Crowd。
    if (!crowdDriven) {
      if (!this.canWadeStream(a) && bridgeYBefore === null) {
        if (this.field.getBiomeAt(a.x, a.z) === 'stream'
          && this.field.getGroundHeight(a.x, a.z) < this.field.waterLevel - 0.03) {
          const awayDir = Math.sign(a.x - this.field.getStreamCenterX(a.z)) || 1;
          a.x += awayDir * 1.15 * dt;
        }
      }
      const obstacles = this.obstacleProvider?.();
      if (obstacles && obstacles.length > 0) {
        const cap = a.lifeStage === 'lamb' ? SHEEP_CAPSULE_LAMB : SHEEP_CAPSULE_ADULT;
        const resolved = resolveCapsuleObstacles(a.x, a.z, a.yaw, cap.halfLen, cap.radius, obstacles, 3);
        a.x = resolved.x;
        a.z = resolved.z;
      }
    }

    // 用真实地面位移 1:1 驱动步频与步幅，被挡住减速或掉头时绝不滑冰空转。
    if (a.state === 'walk' || a.state === 'wade') {
      const actualDist = Math.hypot(a.x - prevX, a.z - prevZ);
      const absYawStep = Math.abs(angleDelta(prevYaw, a.yaw));
      const sheepScale = Math.max(0.58, a.mesh.root.scale.x);
      const stridePerRad = 0.076 * sheepScale;
      rt.walkCycle += actualDist / stridePerRad + absYawStep * 1.15;
      const actualSpeed = dt > 1e-4 ? actualDist / dt : 0;
      const turnSpeed = dt > 1e-4 ? clamp((absYawStep / dt) * 0.12, 0, 0.36) : 0;
      poseWalkSpeed = Math.max(clamp(actualSpeed / (0.62 * sheepScale), 0, 1.25), turnSpeed);
    }

    rt.walkSpeed = approach(rt.walkSpeed, poseWalkSpeed, 9, dt);
    rt.lieDown = approach(rt.lieDown, a.state === 'nap' ? 1 : 0, a.state === 'nap' ? 3.2 : 8, dt);
    rt.earBounce = approach(rt.earBounce, earBounceTarget, 9, dt);
    rt.tailWag = approach(rt.tailWag, tailWagTarget, 6, dt);
    rt.liftHeight = lift;
    rt.inAirKick = kick;
    rt.woolTremble = tremble;

    rt.headPitch.setTarget(headPitchTarget);
    rt.headYaw.setTarget(headYawTarget);
    rt.headRoll.setTarget(headRollTarget);
    rt.squashY.setTarget(squashTarget);
    this.stepSprings(rt, dt);

    const bridgeY = this.bridgeHeightSampler ? this.bridgeHeightSampler(a.x, a.z) : null;
    const groundY = bridgeY !== null
      ? bridgeY
      : Math.max(this.field.getGroundHeight(a.x, a.z), this.field.waterLevel - 0.14);
    a.mesh.root.position.set(a.x, groundY, a.z);

    // 柔和贴合草坡坡度，让小羊上下丘陵时四只小蹄子都稳稳踩在草面上。
    let targetPitch = 0;
    let targetRoll = 0;
    if (bridgeY === null && lift < 0.02) {
      const sinY = Math.sin(a.yaw);
      const cosY = Math.cos(a.yaw);
      const hFront = this.field.getGroundHeight(a.x + sinY * 0.22, a.z + cosY * 0.22);
      const hBack = this.field.getGroundHeight(a.x - sinY * 0.22, a.z - cosY * 0.22);
      const hLeft = this.field.getGroundHeight(a.x + cosY * 0.18, a.z - sinY * 0.18);
      const hRight = this.field.getGroundHeight(a.x - cosY * 0.18, a.z + sinY * 0.18);
      targetPitch = clamp(Math.atan2(hBack - hFront, 0.44) * 0.85, -0.26, 0.26);
      targetRoll = clamp(Math.atan2(hLeft - hRight, 0.36) * 0.75, -0.22, 0.22);
    }
    rt.slopePitch = approach(rt.slopePitch, targetPitch, 8, dt);
    rt.slopeRoll = approach(rt.slopeRoll, targetRoll, 8, dt);
    a.mesh.root.rotation.order = 'YXZ';
    a.mesh.root.rotation.set(rt.slopePitch, a.yaw, rt.slopeRoll);
    this.refreshReason(rt);
    this.applyPose(rt, dt, elapsed);
  }

  private stepSprings(rt: SheepRuntime, dt: number): void {
    rt.headPitch.step(dt);
    rt.headYaw.step(dt);
    rt.headRoll.step(dt);
    rt.squashY.step(dt);
  }

  private applyPose(rt: SheepRuntime, dt: number, elapsed: number): void {
    const p = rt.pose;
    p.dt = dt;
    p.elapsed = elapsed;
    p.walkCycle = rt.walkCycle;
    p.walkSpeed = rt.walkSpeed;
    p.headPitch = rt.headPitch.value;
    p.headYaw = rt.headYaw.value;
    p.headRoll = rt.headRoll.value;
    p.earBounce = rt.earBounce;
    p.tailWag = rt.tailWag;
    p.squashY = rt.squashY.value;
    p.liftHeight = rt.liftHeight;
    p.inAirKick = rt.inAirKick;
    p.expression = rt.expression;
    p.woolTremble = rt.woolTremble;
    p.lieDown = rt.lieDown;
    rt.agent.mesh.applyPose(p);
  }
}
