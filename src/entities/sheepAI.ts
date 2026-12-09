import * as THREE from 'three';
import { SheepMesh, type SheepAppearance, type SheepExpression, type SheepPoseInput } from './sheepMesh';
import type { DioramaField } from '../world/diorama';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import {
  createEmptyExposure,
  cloneExposure,
  type SavedSheep,
  type SheepEnvironmentExposure,
  type SheepLifeStage,
} from '../systems/saveSystem';

export type SheepAIState = 'idle' | 'graze' | 'walk' | 'wade' | 'hop';

export interface SheepAgent {
  readonly id: number;
  readonly mesh: SheepMesh;
  readonly woolColor: THREE.ColorRepresentation;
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

  constructor(field: DioramaField, count = 7, initialSheep?: readonly SavedSheep[]) {
    this.field = field;
    this.group.name = 'Sheep Flock';
    if (initialSheep && initialSheep.length > 0) this.restoreFromSave(initialSheep);
    else this.spawnDefault(count);
  }

  /** 原有确定性初始生成逻辑：7 只随机布点、外观与初始行为完全保持不变。 */
  private spawnDefault(count: number): void {
    const total = Math.max(1, Math.floor(count));
    const placed: { x: number; z: number }[] = [];

    for (let i = 0; i < total; i++) {
      const point = this.findSpawn(placed, i < 2);
      placed.push(point);

      const woolColor = WOOL_COLORS[Math.floor(this.random() * WOOL_COLORS.length)];
      const seed = Math.floor(this.random() * 0xffffffff);
      const scale = 0.93 + this.random() * 0.14;
      const appearance: SheepAppearance = {
        seed,
        scale,
        woolColor,
        initialWoolGrowth: 0.35 + this.random() * 0.55,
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
        lifeStage: 'adult',
        growthProgress: 1,
        environmentSeconds: createEmptyExposure(),
      };
      this.agents.push(agent);
      this.runtimes.push(this.createRuntime(agent));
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

      const mesh = new SheepMesh({ seed, scale, woolColor, initialWoolGrowth: woolGrowth });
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
        lifeStage: saved.lifeStage === 'lamb' ? 'lamb' : 'adult',
        growthProgress: clamp(Number.isFinite(saved.growthProgress) ? saved.growthProgress : 1, 0, 1),
        environmentSeconds: cloneExposure(saved.environmentSeconds),
      };
      this.agents.push(agent);
      this.runtimes.push(this.createRuntime(agent, personality));
    });
  }

  /** 导出当前每只小羊的存档快照。 */
  exportState(): SavedSheep[] {
    return this.agents.map((agent, index) => {
      const runtime = this.runtimes[index];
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
        environmentSeconds: cloneExposure(agent.environmentSeconds),
      };
    });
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
      agent.environmentSeconds = cloneExposure(saved.environmentSeconds);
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

    const groundY = Math.max(
      this.field.getGroundHeight(agent.x, agent.z),
      this.field.waterLevel - 0.14,
    );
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
    const radius = Math.min(this.field.boundsRadius * 0.82, 7.2);
    for (let attempt = 0; attempt < 320; attempt++) {
      let x: number;
      let z: number;
      if (preferCenter && attempt < 70) {
        const angle = this.random() * TAU;
        const r = 0.4 + this.random() * 2.7;
        x = Math.cos(angle) * r + 1.0;
        z = Math.sin(angle) * r + 0.2;
      } else {
        const angle = this.random() * TAU;
        const r = Math.sqrt(this.random()) * radius;
        x = Math.cos(angle) * r;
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

  /** 选 2.2~5.5 外且避开树篱的散步目标；夜晚优先湊向暖光路灯。 */
  private planWalkTarget(rt: SheepRuntime): void {
    const a = rt.agent;
    if (this.tryPlanLanternWalk(rt)) return;
    for (let i = 0; i < 40; i++) {
      const angle = this.random() * TAU;
      const dist = 2.2 + this.random() * 3.3;
      const tx = a.x + Math.cos(angle) * dist;
      const tz = a.z + Math.sin(angle) * dist;
      if (!this.field.isInsidePasture(tx, tz, 1.2)) continue;
      if (this.field.getHedgeMask(tx, tz) >= 0.45) continue;
      rt.targetX = tx;
      rt.targetZ = tz;
      return;
    }
    rt.targetX = a.x * 0.35;
    rt.targetZ = a.z * 0.35;
  }

  /** 夜晚有路灯时，尝试在灯下暖光半径内找一个合规落点；成功返回 true。 */
  private tryPlanLanternWalk(rt: SheepRuntime): boolean {
    if (this.nightFactor <= 0.35 || this.lanternSpots.length === 0) return false;
    if (this.random() >= 0.55 * this.nightFactor) return false;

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
      rt.targetX = tx;
      rt.targetZ = tz;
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

  /** 按帧累计生境与时段浸润秒数：全部是纯数字加法，不产生对象分配。 */
  private accumulateEnvironment(agent: SheepAgent, dt: number): void {
    if (!(dt > 0)) return;
    const env = agent.environmentSeconds;
    const biome = this.field.getBiomeAt(agent.x, agent.z);
    if (biome === 'stream') env.stream += dt;
    else if (biome === 'wheat') env.wheat += dt;
    else if (biome === 'path') env.path += dt;
    else env.meadow += dt;

    if (this.period === 'dawn') env.dawn += dt;
    else if (this.period === 'dusk') env.dusk += dt;
    else if (this.period === 'night' && this.isNearLantern(agent.x, agent.z, 3)) {
      env.nightLantern += dt;
    }
  }

  private updateAgent(rt: SheepRuntime, dt: number, elapsed: number): void {
    const a = rt.agent;

    this.accumulateEnvironment(a, dt);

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
        const inStream = this.field.getBiomeAt(a.x, a.z) === 'stream';
        if (a.state === 'walk' && inStream) this.enterWade(rt);
        else if (a.state === 'wade' && !inStream) a.state = 'walk';

        const wading = a.state === 'wade';
        const speed = 0.72 + (1 - rt.personality) * 0.23;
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
          const groundSpeed = speed * (wading ? 0.65 : 1);
          moveX = (dx / dist) * groundSpeed;
          moveZ = (dz / dist) * groundSpeed;
          a.yaw += angleDelta(a.yaw, Math.atan2(dx, dz)) * (1 - Math.exp(-4.5 * dt));
        }
        rt.walkCycle += dt * speed * 6.8 * (wading ? 0.8 : 1);

        if (rt.stateTime >= rt.stateDuration || dist < 0.28) this.chooseNext(rt);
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

    // 羊间柔和分离力：距离 < 1.15 时推开，不瞬移、不鬼畜。
    let sepX = 0;
    let sepZ = 0;
    for (const other of this.runtimes) {
      if (other === rt) continue;
      const dx = a.x - other.agent.x;
      const dz = a.z - other.agent.z;
      const d = Math.hypot(dx, dz);
      if (d > 0 && d < 1.15) {
        const strength = ((1.15 - d) * 2.2) / d;
        sepX += dx * strength;
        sepZ += dz * strength;
      } else if (d === 0) {
        sepX += (this.random() - 0.5) * 0.4;
        sepZ += (this.random() - 0.5) * 0.4;
      }
    }
    const sepMag = Math.hypot(sepX, sepZ);
    if (sepMag > 1.6) {
      sepX = (sepX / sepMag) * 1.6;
      sepZ = (sepZ / sepMag) * 1.6;
    }

    // 靠近岛屿边缘时向中心(0,0)温和回拉，并重新规划散步目标。
    let pullX = 0;
    let pullZ = 0;
    if (!this.field.isInsidePasture(a.x, a.z, 1.05)) {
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

    const groundY = Math.max(this.field.getGroundHeight(a.x, a.z), this.field.waterLevel - 0.14);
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
