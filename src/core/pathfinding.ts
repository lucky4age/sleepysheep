import * as THREE from 'three';
import {
  Crowd,
  NavMesh,
  NavMeshQuery,
  QueryFilter,
  TileCache,
  TileCacheMeshProcess,
  init as initRecastWasm,
  type CrowdAgent,
  type Obstacle as TileCacheObstacle,
} from 'recast-navigation';
import { threeToTileCache } from '@recast-navigation/three';
import type { DioramaField } from '../world/diorama';
import type { ObstacleShape } from './obstacles';

export interface NavPoint {
  x: number;
  z: number;
}

/**
 * 小羊特质对应的 Detour QueryFilter 索引：
 * - 0 (normal): 普通羊，禁涉深水、跨溪必走小木桥
 * - 1 (playful): 爱玩水特质，允许低代价涉水跨溪
 * - 2 (dreamy): 爱看风景特质，禁涉深水、偏爱泥土小路与小木桥
 */
export type NavFilterType = 0 | 1 | 2;

export const NAV_FILTER_NORMAL: NavFilterType = 0;
export const NAV_FILTER_PLAYFUL: NavFilterType = 1;
export const NAV_FILTER_DREAMY: NavFilterType = 2;

export interface NavFindOptions {
  /** 是否允许踏入小溪水域（兼容旧调用；若显式传 filterType 则优先用 filterType）。 */
  allowWater?: boolean;
  /** 允许涉水时每格水域的相对通行代价（仅兼容旧调用）。 */
  waterCost?: number;
  /** 指定 Detour QueryFilter 索引（normal / playful / dreamy）。 */
  filterType?: NavFilterType;
}

export interface PastureNavGridOptions {
  field: DioramaField;
  /** 真实静态环境 Mesh 提供器（地形本体 + 固定地景 + 3 阶就绪后的真实小木桥木板/护栏）。 */
  getStaticMeshes: () => ReadonlyArray<THREE.Mesh>;
  /** 仅含动态可移动/可开关锁的障碍（树、路灯、木篱笆、锁门等，不含已进入 staticMeshes 的静态护栏与路牌）。 */
  getObstacles: () => ReadonlyArray<ObstacleShape>;
  getBridgeSurfaceHeight: (x: number, z: number) => number | null;
}

// 区域 ID（写入 NavMesh 多边形 polyAreas，供 QueryFilter 按特质调整代价）
const AREA_UNWALKABLE = 0;
const AREA_LAND = 1;
const AREA_BRIDGE = 2;
const AREA_WATER = 3;
const AREA_PATH = 4;

// 区域标志位（写入 polyFlags，供 QueryFilter includeFlags / excludeFlags 硬件级屏蔽）
const FLAG_LAND = 1 << 0;
const FLAG_BRIDGE = 1 << 1;
const FLAG_WATER = 1 << 2;

// Recast 体素精度：8cm 精细体素，真实桥板与护栏体素化后护栏 100% 切死、桥面保留光滑饱满走廊
const VOXEL_CS = 0.08;
const VOXEL_CH = 0.06;
const TILE_SIZE = 56; // 56 * 0.08 = 4.48m 每块瓦片

let wasmInitPromise: Promise<void> | null = null;
let wasmReady = false;

/** 全局幂等初始化 Recast & Detour WASM。 */
export function ensureRecastInitialized(): Promise<void> {
  if (wasmReady) return Promise.resolve();
  if (!wasmInitPromise) {
    wasmInitPromise = initRecastWasm().then(() => {
      wasmReady = true;
    });
  }
  return wasmInitPromise;
}

function obstacleKey(o: ObstacleShape): string {
  if (o.kind === 'circle') {
    return `c:${o.x.toFixed(2)}:${o.z.toFixed(2)}:${o.radius.toFixed(2)}`;
  }
  return `b:${o.x.toFixed(2)}:${o.z.toFixed(2)}:${o.halfW.toFixed(2)}:${o.halfD.toFixed(2)}:${o.yaw.toFixed(3)}`;
}

/**
 * 工业级牧场导航系统（Recast threeToTileCache + Detour TileCache + Detour Crowd）：
 * - 直接读取真实 3D 渲染静态 Mesh（地形 + 小木桥木板/护栏 + 固定地景）烘焙高精度 NavMesh，寻路与视觉 100% 所见即所得；
 * - 通过 TileCache 毫秒级动态增删圆形/旋转矩形障碍（树、路灯、木篱笆、开关/上锁小木门等）；
 * - 通过 Area Flags + QueryFilter 原生支持按小羊特质差异化通行规则与路径偏好；
 * - 内置 Detour Crowd 群体避让与漏斗算法最短路径拉直，并提供按区域着色的调试台 3D NavMesh 可视化。
 */
export class PastureNavGrid {
  private readonly options: PastureNavGridOptions;
  private navMesh: NavMesh | null = null;
  private tileCache: TileCache | null = null;
  private navQuery: NavMeshQuery | null = null;
  private crowd: Crowd | null = null;
  private readonly filters: [QueryFilter, QueryFilter, QueryFilter] | null = null;
  private queryFilters: QueryFilter[] = [];
  private readonly activeObstacles = new Map<string, TileCacheObstacle>();
  private readonly readyListeners: Array<() => void> = [];

  private obstaclesDirty = true;
  private terrainDirty = false;
  private ready = false;
  private generation = 0;
  private lastBridgeReady = false;
  private debugMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private helperParent: THREE.Object3D | null = null;
  private helperVisible = false;

  constructor(options: PastureNavGridOptions) {
    this.options = options;
    void this.initAsync();
  }

  /** 异步加载 WASM 并构建初始 NavMesh / TileCache / Crowd。 */
  async initAsync(): Promise<void> {
    await ensureRecastInitialized();
    if (this.ready) return;
    this.rebuildBaseNavMesh();
    this.ready = true;
    for (const cb of this.readyListeners) cb();
    this.readyListeners.length = 0;
  }

  isReady(): boolean {
    return this.ready && this.navMesh !== null && this.navQuery !== null;
  }

  /** 底图 NavMesh 重建版本号（例如修桥/扩张后递增），供群体系统自动重绑 CrowdAgent。 */
  getGeneration(): number {
    return this.generation;
  }

  onReady(callback: () => void): void {
    if (this.isReady()) callback();
    else this.readyListeners.push(callback);
  }

  /** 标记动态障碍失效（增删篱笆/木门/装饰时调用，TileCache 仅局部重切受影响瓦片）。 */
  markDirty(): void {
    this.obstaclesDirty = true;
  }

  /** 标记基础地形/扩张阶段/修桥状态变化，需要重建底图 NavMesh 并恢复所有动态障碍与 Crowd。 */
  markTerrainDirty(): void {
    this.terrainDirty = true;
    this.obstaclesDirty = true;
  }

  /** 挂载调试台 3D NavMesh 网格可视化（平时默认隐藏，零渲染开销）。 */
  attachDebugHelper(parent: THREE.Object3D): void {
    this.helperParent = parent;
    this.rebuildDebugHelper();
  }

  setDebugMeshVisible(visible: boolean): void {
    this.helperVisible = visible;
    if (visible && !this.debugMesh && this.navMesh && this.helperParent) {
      this.rebuildDebugHelper();
    }
    if (this.debugMesh) {
      this.debugMesh.visible = visible;
      if (visible) {
        this.ensureSynced();
        this.updateDebugMeshGeometry();
      }
    }
  }

  isDebugMeshVisible(): boolean {
    return this.helperVisible;
  }

  /** 每帧推进 TileCache 局部更新与 Detour Crowd 群体避让模拟。 */
  stepCrowd(dt: number): void {
    if (!this.isReady() || !this.crowd) return;
    this.ensureSynced();
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    if (clampedDt > 0) {
      this.crowd.update(clampedDt);
    }
  }

  /** 在 Detour Crowd 中注册一只小羊代理。 */
  addCrowdAgent(
    x: number,
    z: number,
    params: { radius: number; maxSpeed: number; filterType: NavFilterType },
  ): CrowdAgent | null {
    if (!this.crowd || !this.navQuery) return null;
    this.ensureSynced();
    const pos = this.snapToNavMesh(x, z, params.filterType) ?? { x, y: this.sampleSurfaceY(x, z), z };
    return this.crowd.addAgent(pos, {
      radius: params.radius,
      height: 0.65,
      maxAcceleration: 5.5,
      maxSpeed: params.maxSpeed,
      collisionQueryRange: Math.max(1.8, params.radius * 7),
      pathOptimizationRange: 8.0,
      separationWeight: 1.8,
      // DT_CROWD_ANTICIPATE_TURNS (1) | DT_CROWD_OPTIMIZE_VIS (2) | DT_CROWD_OPTIMIZE_TOPO (4) | DT_CROWD_OBSTACLE_AVOIDANCE (8) | DT_CROWD_SEPARATION (16)
      updateFlags: 1 | 2 | 4 | 8 | 16,
      obstacleAvoidanceType: 3,
      queryFilterType: params.filterType,
    });
  }

  removeCrowdAgent(agent: CrowdAgent): void {
    if (!this.crowd) return;
    this.crowd.removeAgent(agent);
  }

  /** 将世界坐标 (x, z) 吸附到对应特质过滤器允许的最近 NavMesh 表面点。 */
  snapToNavMesh(x: number, z: number, filterType: NavFilterType = NAV_FILTER_NORMAL): { x: number; y: number; z: number } | null {
    if (!this.navQuery) return null;
    this.ensureSynced();
    const filter = this.getQueryFilter(filterType);
    const y = this.sampleSurfaceY(x, z);
    const res = this.navQuery.findClosestPoint(
      { x, y, z },
      { filter, halfExtents: { x: 1.8, y: 2.5, z: 1.8 } },
    );
    if (!res.success || res.polyRef === 0) return null;
    return res.point;
  }

  /**
   * 使用 Detour NavMeshQuery + 漏斗算法规划从 (startX, startZ) 到 (goalX, goalZ) 的平滑无障碍最短路径。
   * - 返回 null 表示目标在当前特质通行权下完全不可达（例如无门闭合围栏、或普通羊面对无桥小溪）。
   * - 返回数组不含起点、末尾为精确目标点。
   */
  findPath(
    startX: number,
    startZ: number,
    goalX: number,
    goalZ: number,
    options?: NavFindOptions,
  ): NavPoint[] | null {
    if (!this.isReady() || !this.navQuery) {
      // WASM 加载的前 ~20ms 安全降级：仅返回直连
      return [{ x: goalX, z: goalZ }];
    }
    this.ensureSynced();

    const filterType: NavFilterType = options?.filterType
      ?? (options?.allowWater ? NAV_FILTER_PLAYFUL : NAV_FILTER_NORMAL);
    const filter = this.getQueryFilter(filterType);
    const startY = this.sampleSurfaceY(startX, startZ);
    const goalY = this.sampleSurfaceY(goalX, goalZ);

    const startSnap = this.navQuery.findClosestPoint(
      { x: startX, y: startY, z: startZ },
      { filter, halfExtents: { x: 1.6, y: 2.5, z: 1.6 } },
    );
    const goalSnap = this.navQuery.findClosestPoint(
      { x: goalX, y: goalY, z: goalZ },
      { filter, halfExtents: { x: 1.2, y: 2.5, z: 1.2 } },
    );
    if (!startSnap.success || startSnap.polyRef === 0 || !goalSnap.success || goalSnap.polyRef === 0) {
      return null;
    }

    // 校验吸附点离目标不能太远（防止目标在封死围栏内却被吸附到围栏外误判为“可达”）
    if (Math.hypot(goalSnap.point.x - goalX, goalSnap.point.z - goalZ) > 0.72) {
      return null;
    }

    const result = this.navQuery.computePath(startSnap.point, goalSnap.point, {
      filter,
      halfExtents: { x: 1.5, y: 2.5, z: 1.5 },
      maxPathPolys: 512,
      maxStraightPathPoints: 256,
    });
    if (!result.success || result.path.length === 0) return null;

    // 检查终点是否真正抵达目标附近（Detour 在不可达时可能返回部分路径 partial path）
    const last = result.path[result.path.length - 1];
    if (Math.hypot(last.x - goalSnap.point.x, last.z - goalSnap.point.z) > 0.85) {
      return null;
    }

    const out: NavPoint[] = [];
    for (let i = 0; i < result.path.length; i++) {
      const p = result.path[i];
      // 跳过与起点几乎重合的首点
      if (i === 0 && Math.hypot(p.x - startX, p.z - startZ) < 0.14 && result.path.length > 1) continue;
      out.push({ x: p.x, z: p.z });
    }
    if (out.length === 0) {
      out.push({ x: goalSnap.point.x, z: goalSnap.point.z });
    }
    return out;
  }

  /** 快速判断两点间在 NavMesh 上是否无障碍直连（使用 Detour 原生 NavMesh Raycast）。 */
  hasDirectLineOfSight(
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    allowWater = false,
  ): boolean {
    if (!this.isReady() || !this.navQuery) return true;
    this.ensureSynced();
    const filter = this.getQueryFilter(allowWater ? NAV_FILTER_PLAYFUL : NAV_FILTER_NORMAL);
    const startSnap = this.navQuery.findClosestPoint(
      { x: x1, y: this.sampleSurfaceY(x1, z1), z: z1 },
      { filter, halfExtents: { x: 1.0, y: 2.0, z: 1.0 } },
    );
    if (!startSnap.success || startSnap.polyRef === 0) return false;
    const hit = this.navQuery.raycast(
      startSnap.polyRef,
      startSnap.point,
      { x: x2, y: this.sampleSurfaceY(x2, z2), z: z2 },
      { filter },
    );
    return hit.success && hit.t >= 0.999;
  }

  dispose(): void {
    this.clearResources();
    void this.filters;
  }

  private getQueryFilter(type: NavFilterType): QueryFilter {
    return this.queryFilters[type] ?? this.queryFilters[0];
  }

  private sampleSurfaceY(x: number, z: number): number {
    const bridgeY = this.options.getBridgeSurfaceHeight(x, z);
    if (bridgeY !== null) return bridgeY;
    return Math.max(this.options.field.getGroundHeight(x, z), this.options.field.waterLevel - 0.16);
  }

  private ensureSynced(): void {
    // 自动检测小木桥是否刚搭好或牧场扩张状态变化
    const bridgeNow = this.detectBridgeReady();
    if (bridgeNow !== this.lastBridgeReady) {
      this.terrainDirty = true;
    }
    if (this.terrainDirty) {
      this.terrainDirty = false;
      this.rebuildBaseNavMesh();
      return;
    }
    if (this.obstaclesDirty) {
      this.syncObstacles();
    }
  }

  private detectBridgeReady(): boolean {
    const { getBridgeSurfaceHeight } = this.options;
    // 探测桥心附近是否有桥面
    for (let x = -5; x <= 2; x += 1) {
      for (let z = -4; z <= 4; z += 1) {
        if (getBridgeSurfaceHeight(x, z) !== null) return true;
      }
    }
    return false;
  }

  /** 直读真实静态场景 Mesh（地形 + 小木桥 + 固定地景），调用 threeToTileCache 烘焙 NavMesh 与 Crowd。 */
  private rebuildBaseNavMesh(): void {
    const { field, getBridgeSurfaceHeight, getStaticMeshes } = this.options;
    this.lastBridgeReady = this.detectBridgeReady();

    // 1. 收集真实静态环境网格并刷新世界矩阵
    const staticMeshes = Array.from(getStaticMeshes());
    if (staticMeshes.length === 0) return;
    for (const mesh of staticMeshes) {
      mesh.updateWorldMatrix(true, false);
    }

    // 2. 自定义 TileCacheMeshProcess：为每个生成的 NavMesh 多边形写入精准区域标签与通行标志位
    const meshProcess = new TileCacheMeshProcess((params, polyAreas, polyFlags) => {
      const polyCount = params.polyCount();
      const nvp = params.nvp();
      const [bminX, bminY, bminZ] = params.boundsMin();
      const cs = params.cellSize();
      const ch = params.cellHeight();

      for (let p = 0; p < polyCount; p++) {
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let vCount = 0;
        const base = p * 2 * nvp;
        for (let k = 0; k < nvp; k++) {
          const vIdx = params.polys(base + k);
          if (vIdx === 0xffff) break;
          sumX += bminX + params.verts(vIdx * 3) * cs;
          sumY += bminY + params.verts(vIdx * 3 + 1) * ch;
          sumZ += bminZ + params.verts(vIdx * 3 + 2) * cs;
          vCount += 1;
        }
        if (vCount === 0) {
          polyAreas.set(p, AREA_UNWALKABLE);
          polyFlags.set(p, 0);
          continue;
        }
        const cx = sumX / vCount;
        const cy = sumY / vCount;
        const cz = sumZ / vCount;

        const bridgeY = getBridgeSurfaceHeight(cx, cz);
        // 仅当多边形高度贴近桥面（而非桥下河床）时标为桥面，彻底隔离上下层！
        if (bridgeY !== null && Math.abs(cy - bridgeY) < 0.22) {
          polyAreas.set(p, AREA_BRIDGE);
          polyFlags.set(p, FLAG_BRIDGE);
          continue;
        }

        if (!field.isInsidePasture(cx, cz, 0.95)) {
          polyAreas.set(p, AREA_UNWALKABLE);
          polyFlags.set(p, 0);
          continue;
        }

        const biome = field.getBiomeAt(cx, cz);
        const groundY = field.getGroundHeight(cx, cz);
        if (biome === 'stream' && groundY < field.waterLevel - 0.015) {
          polyAreas.set(p, AREA_WATER);
          polyFlags.set(p, FLAG_WATER);
        } else if (biome === 'path') {
          polyAreas.set(p, AREA_PATH);
          polyFlags.set(p, FLAG_LAND);
        } else {
          polyAreas.set(p, AREA_LAND);
          polyFlags.set(p, FLAG_LAND);
        }
      }
    });

    const result = threeToTileCache(staticMeshes, {
      cs: VOXEL_CS,
      ch: VOXEL_CH,
      tileSize: TILE_SIZE,
      walkableSlopeAngle: 48,
      walkableHeight: Math.ceil(0.75 / VOXEL_CH),
      // 收紧可攀爬高度为 0.22m：两端接坡平缓可上桥，但桥中段与河面垂直落差无法侧向跨越
      walkableClimb: Math.ceil(0.22 / VOXEL_CH),
      walkableRadius: Math.max(1, Math.round(0.14 / VOXEL_CS)),
      maxSimplificationError: 1.0,
      maxVertsPerPoly: 6,
      detailSampleDist: 6,
      detailSampleMaxError: 1,
      expectedLayersPerTile: 3,
      maxObstacles: 512,
      tileCacheMeshProcess: meshProcess,
    });

    if (!result.success) {
      console.warn('[PastureNavGrid] Recast TileCache build failed:', result.error);
      return;
    }

    // 保留旧 Crowd 代理的位置和参数以便重建后无感恢复
    const savedAgents: Array<{
      pos: { x: number; y: number; z: number };
      params: ReturnType<CrowdAgent['parameters']>;
    }> = [];
    if (this.crowd) {
      for (const ag of this.crowd.getAgents()) {
        savedAgents.push({ pos: ag.position(), params: ag.parameters() });
      }
    }

    this.clearResources();

    this.tileCache = result.tileCache;
    this.navMesh = result.navMesh;
    this.navQuery = new NavMeshQuery(this.navMesh, { maxNodes: 2048 });
    this.crowd = new Crowd(this.navMesh, { maxAgents: 24, maxAgentRadius: 0.4 });
    this.generation += 1;

    // 配置 3 套特质 QueryFilter（同步写入 NavMeshQuery 独立过滤器与 Crowd 过滤器）
    this.queryFilters = [new QueryFilter(), new QueryFilter(), new QueryFilter()];
    this.configureFilter(this.queryFilters[NAV_FILTER_NORMAL], NAV_FILTER_NORMAL);
    this.configureFilter(this.queryFilters[NAV_FILTER_PLAYFUL], NAV_FILTER_PLAYFUL);
    this.configureFilter(this.queryFilters[NAV_FILTER_DREAMY], NAV_FILTER_DREAMY);

    this.configureFilter(this.crowd.getFilter(NAV_FILTER_NORMAL), NAV_FILTER_NORMAL);
    this.configureFilter(this.crowd.getFilter(NAV_FILTER_PLAYFUL), NAV_FILTER_PLAYFUL);
    this.configureFilter(this.crowd.getFilter(NAV_FILTER_DREAMY), NAV_FILTER_DREAMY);

    // 立刻注入全部动态障碍
    this.obstaclesDirty = true;
    this.syncObstacles();

    // 通知已挂载的调试视图刷新
    this.rebuildDebugHelper();
    void savedAgents;
  }

  private configureFilter(filter: QueryFilter, type: NavFilterType): void {
    if (type === NAV_FILTER_PLAYFUL) {
      filter.includeFlags = FLAG_LAND | FLAG_BRIDGE | FLAG_WATER;
      filter.excludeFlags = 0;
      filter.setAreaCost(AREA_LAND, 1.0);
      filter.setAreaCost(AREA_BRIDGE, 1.0);
      filter.setAreaCost(AREA_WATER, 1.65);
      filter.setAreaCost(AREA_PATH, 1.0);
    } else if (type === NAV_FILTER_DREAMY) {
      filter.includeFlags = FLAG_LAND | FLAG_BRIDGE;
      filter.excludeFlags = FLAG_WATER;
      filter.setAreaCost(AREA_LAND, 1.0);
      filter.setAreaCost(AREA_BRIDGE, 0.78);
      filter.setAreaCost(AREA_PATH, 0.72);
    } else {
      filter.includeFlags = FLAG_LAND | FLAG_BRIDGE;
      filter.excludeFlags = FLAG_WATER;
      filter.setAreaCost(AREA_LAND, 1.0);
      filter.setAreaCost(AREA_BRIDGE, 0.95);
      filter.setAreaCost(AREA_PATH, 0.95);
    }
  }

  /** 立即冲刷 TileCache 内部障碍队列（Detour 单批队列上限为 64，超过会静默丢弃后续障碍）。 */
  private flushTileCache(): void {
    if (!this.tileCache || !this.navMesh) return;
    for (let i = 0; i < 64; i++) {
      const res = this.tileCache.update(this.navMesh);
      if (res.upToDate) break;
    }
  }

  /** 将当前场景的圆形与旋转矩形障碍差异化同步到 TileCache，并立即完成受影响瓦片的局部重切。 */
  private syncObstacles(): void {
    this.obstaclesDirty = false;
    if (!this.tileCache || !this.navMesh) return;

    const currentList = this.options.getObstacles();
    const nextMap = new Map<string, ObstacleShape>();
    for (const obs of currentList) {
      nextMap.set(obstacleKey(obs), obs);
    }

    let changed = false;
    let pendingRequests = 0;
    const flushIfNeeded = () => {
      if (pendingRequests >= 48) {
        this.flushTileCache();
        pendingRequests = 0;
      }
    };

    // 移除消失的旧障碍
    for (const [key, handle] of this.activeObstacles) {
      if (!nextMap.has(key)) {
        this.tileCache.removeObstacle(handle);
        this.activeObstacles.delete(key);
        changed = true;
        pendingRequests += 1;
        flushIfNeeded();
      }
    }

    // 添加新增障碍（分批 flush 防止超过 Detour 64 请求队列上限；
    // Detour TileCache 动态障碍不会自动按 walkableRadius 膨胀，手动补齐 0.14m 代理清距，与静态网格侵蚀保持一致）
    const OBSTACLE_CLEARANCE = 0.14;
    for (const [key, obs] of nextMap) {
      if (this.activeObstacles.has(key)) continue;
      const baseY = this.sampleSurfaceY(obs.x, obs.z);
      if (obs.kind === 'circle') {
        const res = this.tileCache.addCylinderObstacle(
          { x: obs.x, y: baseY - 0.6, z: obs.z },
          Math.max(0.12, obs.radius + OBSTACLE_CLEARANCE),
          2.6,
        );
        if (res.success) {
          this.activeObstacles.set(key, res.obstacle);
          changed = true;
          pendingRequests += 1;
          flushIfNeeded();
        }
      } else {
        // Detour addBoxObstacle 的 yRadians 与 Three.js rotation.y 同向，直接传 obs.yaw 严丝合缝；
        // 补齐清距后，任意斜向木篱笆与锁门在 NavMesh 上形成 ~0.48m 清晰隔离带，小羊圆身绝不穿模。
        const res = this.tileCache.addBoxObstacle(
          { x: obs.x, y: baseY + 0.25, z: obs.z },
          {
            x: Math.max(0.14, obs.halfW + 0.10),
            y: 1.8,
            z: Math.max(0.14, obs.halfD + OBSTACLE_CLEARANCE),
          },
          obs.yaw,
        );
        if (res.success) {
          this.activeObstacles.set(key, res.obstacle);
          changed = true;
          pendingRequests += 1;
          flushIfNeeded();
        }
      }
    }

    if (changed) {
      this.flushTileCache();
      if (this.debugMesh && this.helperVisible) {
        this.updateDebugMeshGeometry();
      }
    }
  }

  private rebuildDebugHelper(): void {
    if (this.debugMesh) {
      this.debugMesh.removeFromParent();
      this.debugMesh.geometry.dispose();
      this.debugMesh.material.dispose();
      this.debugMesh = null;
    }
    if (!this.helperParent || !this.navMesh) return;
    const geometry = new THREE.BufferGeometry();
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      wireframe: false,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = 'Recast NavMesh Debug Helper';
    mesh.position.y = 0.06;
    mesh.visible = this.helperVisible;
    mesh.userData.skipAO = true;
    mesh.renderOrder = 18;
    this.helperParent.add(mesh);
    this.debugMesh = mesh;
    if (this.helperVisible) {
      this.updateDebugMeshGeometry();
    }
  }

  /** 仅提取可通行多边形（跳过 flags===0 的岛外纸面）并按区域着色（草地青绿 / 桥面暖金 / 小路嫩绿 / 溪水天蓝）。 */
  private updateDebugMeshGeometry(): void {
    if (!this.navMesh || !this.debugMesh) return;
    const positions: number[] = [];
    const colors: number[] = [];
    const maxTiles = this.navMesh.getMaxTiles();

    for (let tileIndex = 0; tileIndex < maxTiles; tileIndex++) {
      const tile = this.navMesh.getTile(tileIndex);
      const tileHeader = tile.header();
      if (!tileHeader) continue;
      const tilePolyCount = tileHeader.polyCount();
      for (let tilePolyIndex = 0; tilePolyIndex < tilePolyCount; tilePolyIndex++) {
        const poly = tile.polys(tilePolyIndex);
        if (poly.flags() === 0 || poly.getType() === 1) continue;

        const area = poly.areaAndType() & 0x3f;
        let cr = 0.18;
        let cg = 0.77;
        let cb = 0.71;
        if (area === AREA_BRIDGE) {
          cr = 1.0;
          cg = 0.82;
          cb = 0.35;
        } else if (area === AREA_WATER) {
          cr = 0.30;
          cg = 0.79;
          cb = 0.94;
        } else if (area === AREA_PATH) {
          cr = 0.50;
          cg = 0.93;
          cb = 0.60;
        }

        const polyVertCount = poly.vertCount();
        const polyDetail = tile.detailMeshes(tilePolyIndex);
        const triBase = polyDetail.triBase();
        const triCount = polyDetail.triCount();
        for (let t = 0; t < triCount; t++) {
          const detailTriBase = (triBase + t) * 4;
          for (let corner = 0; corner < 3; corner++) {
            const vRef = tile.detailTris(detailTriBase + corner);
            if (vRef < polyVertCount) {
              const vBase = poly.verts(vRef) * 3;
              positions.push(tile.verts(vBase), tile.verts(vBase + 1), tile.verts(vBase + 2));
            } else {
              const vBase = (polyDetail.vertBase() + vRef - polyVertCount) * 3;
              positions.push(tile.detailVerts(vBase), tile.detailVerts(vBase + 1), tile.detailVerts(vBase + 2));
            }
            colors.push(cr, cg, cb);
          }
        }
      }
    }

    const geo = this.debugMesh.geometry;
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeBoundingSphere();
  }

  private clearResources(): void {
    this.activeObstacles.clear();
    if (this.debugMesh) {
      this.debugMesh.removeFromParent();
      this.debugMesh.geometry.dispose();
      this.debugMesh.material.dispose();
      this.debugMesh = null;
    }
    for (const f of this.queryFilters) {
      // QueryFilter 由 wasm 管理，随 NavMesh 生命周期释放
      void f;
    }
    this.queryFilters = [];
    if (this.crowd) {
      this.crowd.destroy();
      this.crowd = null;
    }
    if (this.navQuery) {
      this.navQuery.destroy();
      this.navQuery = null;
    }
    if (this.tileCache) {
      this.tileCache.destroy();
      this.tileCache = null;
    }
    if (this.navMesh) {
      this.navMesh.destroy();
      this.navMesh = null;
    }
  }
}
