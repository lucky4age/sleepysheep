import * as THREE from 'three';
import { SheepMesh, type SheepAppearance, type SheepExpression, type SheepPoseInput } from './sheepMesh';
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
import type { PastureNavGrid } from '../core/pathfinding';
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

export type SheepAIState = 'idle' | 'graze' | 'walk' | 'wade' | 'hop';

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
const TAU = Math.PI * 2;
const WOOL_COLORS: readonly THREE.ColorRepresentation[] = [
  0xfaf5ea, 0xfcf7ee, 0xf6efe0, 0xfbf3e6,
];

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
}

export class SheepFlock {
  readonly group = new THREE.Group();
  readonly agents: SheepAgent[] = [];

  private readonly field: DioramaField;
  private readonly random = mulberry32(0x5eed);
  private readonly runtimes: SheepRuntime[] = [];
  private naturalDropHandler: ((agent: SheepAgent, origin: THREE.Vector3) => void) | null = null;
  /** 0..1 的夜晚强度，由昼夜系统每帧写入；白天保持 0，行为完全不变。 */
  private nightFactor = 0;
  /** 路灯坐标引用，避免每帧或每次规划散步时重新分配数组。 */
  private lanternSpots: ReadonlyArray<{ x: number; z: number }> = [];
  /** 当前锁定的昼夜时段，仅用于按帧累计环境浸润秒数。 */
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
  /** 2D 网格 A* 寻路器；让小羊在围栏前自动寻找小木门、跨溪自动走小木桥。 */
  private navGrid: PastureNavGrid | null = null;

  constructor(field: DioramaField, count = 7, initialSheep?: readonly SavedSheep[]) {
    this.field = field;
    this.group.name = 'Sheep Flock';
    if (initialSheep && initialSheep.length > 0) this.restoreFromSave(initialSheep);
    else this.spawnDefault(count);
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

      const agent: SheepAgent = {
        id: i,
        mesh,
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
      const agent: SheepAgent = {
        id: Number.isFinite(saved.id) ? Math.max(0, Math.round(saved.id)) : index,
        mesh,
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
    for (const runtime of this.runtimes) this.updateAgent(runtime, step, elapsed);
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
    const snapshot = this.toSavedSheep(agent, this.runtimes[index]);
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
    const agent: SheepAgent = {
      id,
      mesh,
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

    const agent: SheepAgent = {
      id: this.getNextId(),
      mesh,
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
    };
    // 错开初始状态与计时器，避免整齐划一的机械感。
    const roll = this.random();
    if (roll < 0.38) this.enterIdle(runtime, true);
    else if (roll < 0.76) this.enterGraze(runtime, true);
    else this.enterWalk(runtime, true);
    return runtime;
  }

  private enterIdle(rt: SheepRuntime, initial = false): void {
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
    rt.agent.state = 'graze';
    rt.stateTime = 0;
    rt.stateDuration = 3.0 + this.random() * 3.0;
    if (initial) rt.stateTime = this.random() * rt.stateDuration;
    rt.sleepy = false;
    rt.expression = 'normal';
  }

  private enterWalk(rt: SheepRuntime, initial = false): void {
    rt.agent.state = 'walk';
    rt.stateTime = 0;
    rt.stateDuration = 5 + this.random() * 4;
    if (initial) rt.stateTime = this.random() * 2;
    rt.sleepy = false;
    rt.expression = 'normal';
    this.planWalkTarget(rt);
  }

  private enterWade(rt: SheepRuntime): void {
    rt.agent.state = 'wade';
    rt.sleepy = false;
    rt.expression = 'normal';
  }

  private enterHop(rt: SheepRuntime): void {
    rt.agent.state = 'hop';
    rt.stateTime = 0;
    rt.stateDuration = 0.85;
    rt.hopLanded = false;
    rt.sleepy = false;
    rt.expression = 'normal';
  }

  /** 状态结束后按脚下生境挑选下一个行为。 */
  private chooseNext(rt: SheepRuntime): void {
    const biome = this.field.getBiomeAt(rt.agent.x, rt.agent.z);
    const roll = this.random();
    if (roll < 0.34) this.enterIdle(rt);
    else if (roll < 0.78 && (biome === 'meadow' || biome === 'wheat')) this.enterGraze(rt);
    else this.enterWalk(rt);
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

  /**
   * 设置散步目标：优先使用 2D 网格 A* 寻路（自动穿过小木门、绕开围栏、优先走小木桥）；
   * 若目标被完全封闭围栏隔绝不可达则返回 false，供调用方换选可达目标。
   */
  private setWalkTarget(rt: SheepRuntime, tx: number, tz: number, allowDirectWade = false): boolean {
    rt.waypoints.length = 0;
    rt.stuckTimer = 0;
    rt.progressX = rt.agent.x;
    rt.progressZ = rt.agent.z;
    const a = rt.agent;

    if (this.navGrid && !allowDirectWade) {
      const path = this.navGrid.findPath(a.x, a.z, tx, tz);
      if (!path || path.length === 0) return false;
      for (const p of path) rt.waypoints.push({ x: p.x, z: p.z });
      const first = rt.waypoints.shift()!;
      rt.targetX = first.x;
      rt.targetZ = first.z;
      if (path.length > 1) {
        rt.stateDuration = Math.max(rt.stateDuration, 8 + path.length * 2.5);
      }
      return true;
    }

    const bridge = this.bridgeWaypointsProvider?.();
    if (bridge?.ready) {
      const startSide = a.x - this.field.getStreamCenterX(a.z);
      const endSide = tx - this.field.getStreamCenterX(tz);
      if (!allowDirectWade && startSide * endSide < -0.15) {
        const route = startSide > 0
          ? [bridge.east, bridge.center, bridge.west]
          : [bridge.west, bridge.center, bridge.east];
        for (const p of route) rt.waypoints.push({ x: p.x, z: p.z });
        rt.waypoints.push({ x: tx, z: tz });
        const first = rt.waypoints.shift()!;
        rt.targetX = first.x;
        rt.targetZ = first.z;
        rt.stateDuration = Math.max(rt.stateDuration, 12);
        return true;
      }
    }
    rt.targetX = tx;
    rt.targetZ = tz;
    return true;
  }

  /** 选 2.2~5.5 外且避开树篱的可达散步目标；夜晚优先凑向暖光路灯，性格契合时偏向偏好区域。 */
  private planWalkTarget(rt: SheepRuntime): void {
    const a = rt.agent;
    if (this.tryPlanLanternWalk(rt)) return;
    if (this.random() < 0.45 && this.tryPlanTraitWalk(rt)) return;
    for (let i = 0; i < 40; i++) {
      const angle = this.random() * TAU;
      const dist = 2.0 + this.random() * 3.5;
      const tx = a.x + Math.cos(angle) * dist;
      const tz = a.z + Math.sin(angle) * dist;
      if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
      if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
      if (this.isBlockedByObstacle(tx, tz)) continue;
      if (this.setWalkTarget(rt, tx, tz)) return;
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
      this.setWalkTarget(rt, tx, tz);
      return true;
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
      this.setWalkTarget(rt, tx, tz);
      return true;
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
      this.setWalkTarget(rt, tx, tz);
      return true;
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

  private updateAgent(rt: SheepRuntime, dt: number, elapsed: number): void {
    const a = rt.agent;

    this.accumulateEnvironment(rt, dt);

    if (a.externalControl) {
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

    let moveX = 0;
    let moveZ = 0;
    let poseWalkSpeed = 0;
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
        const previous = a.woolGrowth;
        a.woolGrowth = Math.min(1, a.woolGrowth + 0.045 * dt);
        if (a.woolGrowth !== previous) a.mesh.setWoolGrowth(a.woolGrowth);
        headPitchTarget = 0.56 + 0.06 * Math.sin(elapsed * 5.5 + a.id);
        tailWagTarget = 0.22;
        earBounceTarget = 0.06;
        tremble = 0.3;
        rt.expression = 'normal';
        if (previous < 0.98 && a.woolGrowth >= 0.98) {
          if (this.random() < 0.75) {
            this.enterHop(rt);
            squashTarget = 0.84;
            rt.expression = 'normal';
          } else if (rt.stateTime >= rt.stateDuration) {
            this.chooseNext(rt);
          }
        } else if (rt.stateTime >= rt.stateDuration) {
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
        // baseActivity 微调散步速度：活泼的小羊脚步更轻快，慢吞吞的更悠闲。
        const activity = getTraitById(a.traitId).baseActivity;
        const speed = (0.72 + (1 - rt.personality) * 0.23) * (0.92 + 0.16 * activity);
        poseWalkSpeed = 0.85;
        tailWagTarget = wading ? 1.2 : 0.6;
        earBounceTarget = wading ? 0.35 : 0.12;
        headPitchTarget = wading ? 0.1 : 0.06;
        lift = wading ? 0.014 * (0.5 + 0.5 * Math.sin(rt.walkCycle * 2)) : 0;
        rt.expression = 'normal';

        const dx = rt.targetX - a.x;
        const dz = rt.targetZ - a.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.001) {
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
            }
          }

          const groundSpeed = speed * speedScale * (wading ? 0.65 : 1);
          moveX = steerX * groundSpeed;
          moveZ = steerZ * groundSpeed;
          a.yaw += angleDelta(a.yaw, Math.atan2(steerX, steerZ)) * (1 - Math.exp(-5.2 * dt));
        }
        rt.walkCycle += dt * speed * 6.8 * (wading ? 0.8 : 1);

        // 卡顿脱困检测：若被多障碍围成的死角挡住超过 0.75s，自动换一条开阔路径，绝不原地顶墙。
        if (Math.hypot(a.x - rt.progressX, a.z - rt.progressZ) >= 0.20) {
          rt.progressX = a.x;
          rt.progressZ = a.z;
          rt.stuckTimer = 0;
        } else {
          rt.stuckTimer += dt;
        }

        if (rt.stuckTimer >= 0.75) {
          rt.waypoints.length = 0;
          rt.stuckTimer = 0;
          this.chooseNext(rt);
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
        } else if (rt.stateTime >= rt.stateDuration || dist < 0.28) {
          this.chooseNext(rt);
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
    }

    // 羊间极克制防穿模兜底：每只羊无论在做什么都有稳重的地面分量，
    // 绝不随意被同伴推着滑行；仅在真正贴身快穿模（< 0.78m）时做极微幅错开，
    // 且静止站立的羊几乎纹丝不动，靠走路方主动礼貌减速绕行。
    let sepX = 0;
    let sepZ = 0;
    const selfStationary = a.state === 'graze' || a.state === 'idle';
    const selfMass = (a.lifeStage === 'lamb' ? 0.8 : 1.25) * (selfStationary ? 8.0 : 1.8);
    for (const other of this.runtimes) {
      if (other === rt) continue;
      const dx = a.x - other.agent.x;
      const dz = a.z - other.agent.z;
      const d = Math.hypot(dx, dz);
      const bodyDist = (a.lifeStage === 'lamb' || other.agent.lifeStage === 'lamb') ? 0.44 : 0.54;
      if (d > 0 && d < bodyDist) {
        const otherStationary = other.agent.state === 'graze' || other.agent.state === 'idle';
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

    // 靠近岛屿边缘时向中心(0,0)温和回拉，并重新规划散步目标。
    // 踩在桥面时不回拉，让小羊沿桥中心线平稳过溪而不被推下桥。
    let pullX = 0;
    let pullZ = 0;
    if (bridgeYBefore === null && !this.field.isInsidePasture(a.x, a.z, 1.05)) {
      const d = Math.max(0.001, Math.hypot(a.x, a.z));
      pullX = (-a.x / d) * 1.35;
      pullZ = (-a.z / d) * 1.35;
      if (!rt.wasOutside && (a.state === 'walk' || a.state === 'wade')) this.planWalkTarget(rt);
      rt.wasOutside = true;
    } else {
      rt.wasOutside = false;
    }

    a.x += (moveX + sepX + pullX) * dt;
    a.z += (moveZ + sepZ + pullZ) * dt;

    // 随朝向旋转的双圆胶囊（前胸 + 后臀）× 3 次迭代硬投影防穿模：
    // 头尾不再扎进栅栏或树干，在墙角或同伴拥挤时也保证零穿模。
    const obstacles = this.obstacleProvider?.();
    if (obstacles && obstacles.length > 0) {
      const cap = a.lifeStage === 'lamb' ? SHEEP_CAPSULE_LAMB : SHEEP_CAPSULE_ADULT;
      const resolved = resolveCapsuleObstacles(a.x, a.z, a.yaw, cap.halfLen, cap.radius, obstacles, 3);
      a.x = resolved.x;
      a.z = resolved.z;
    }

    rt.walkSpeed = approach(rt.walkSpeed, poseWalkSpeed, 7, dt);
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
    a.mesh.root.rotation.y = a.yaw;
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
    rt.agent.mesh.applyPose(p);
  }
}
