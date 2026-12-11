import { obstacleBoundRadius, queryObstacle, type ObstacleShape } from './obstacles';
import type { DioramaField } from '../world/diorama';

export interface NavPoint {
  x: number;
  z: number;
}

export interface NavFindOptions {
  /** 是否允许踏入小溪水域（例如「爱玩水」特质为 true，普通羊为 false）。 */
  allowWater?: boolean;
  /** 允许涉水时每格水域的相对通行代价（默认 2.2）。 */
  waterCost?: number;
}

export interface PastureNavGridOptions {
  field: DioramaField;
  getObstacles: () => ReadonlyArray<ObstacleShape>;
  getBridgeSurfaceHeight: (x: number, z: number) => number | null;
}

const MIN_X = -22;
const MAX_X = 22;
const MIN_Z = -19;
const MAX_Z = 19;
const CELL_SIZE = 0.45;
const COLS = Math.ceil((MAX_X - MIN_X) / CELL_SIZE);
const ROWS = Math.ceil((MAX_Z - MIN_Z) / CELL_SIZE);
const TOTAL_CELLS = COLS * ROWS;

/** 寻路体清净半径：既能顺畅穿过最小 0.85m 的小木门和 0.84m 桥面，又能被连续木篱笆 OBB 牢牢挡住。 */
const NAV_AGENT_CLEARANCE = 0.24;
/** 桥面上略放宽一点（0.21m），确保小木桥中心线始终有一条连续可通行格带。 */
// 桥面净宽约 0.88m，须保持极小净空以免斜向桥面在 0.45m 栅格上被两侧护栏 OBB 误判为“断桥”。
const NAV_BRIDGE_CLEARANCE = 0.05;

const DIRS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

const COST_BLOCKED = 0;
const COST_LAND = 1;
const COST_WATER = 2;

/**
 * 极轻量 2D 牧场网格 A* 寻路器（~98×85 格，单次寻路 < 0.15ms）：
 * - 按需懒烘焙：只在装饰/篱笆/木门/扩张阶段变化时重建栅格，平时 0 开销；
 * - 支持按小羊特质差异化通行规则：普通羊禁涉深水（必须过桥），「爱玩水」特质可直接涉水跨溪；
 * - 支持 8 方向防斜穿拐角 A* 与连续障碍检测的视线拉直，让小羊自然寻找小木门、优雅绕行围栏。
 */
export class PastureNavGrid {
  private readonly options: PastureNavGridOptions;
  /** 0 = 不可通行，1 = 陆地/湿润浅岸/桥面/木门洞，2 = 真实溪水水域 */
  private readonly cost = new Uint8Array(TOTAL_CELLS);
  /** 1 = 位于桥面走廊内，用于禁止从桥面横向翻越护栏。 */
  private readonly bridgeMask = new Uint8Array(TOTAL_CELLS);
  private cachedObstacles: ReadonlyArray<ObstacleShape> = [];
  private cachedObsBounds = new Float32Array(0);
  private dirty = true;

  // 复用 A* 缓冲数组，单次寻路零 GC 分配
  private readonly gScore = new Float32Array(TOTAL_CELLS);
  private readonly fScore = new Float32Array(TOTAL_CELLS);
  private readonly cameFrom = new Int32Array(TOTAL_CELLS);
  private readonly stamp = new Uint32Array(TOTAL_CELLS);
  private readonly closedStamp = new Uint32Array(TOTAL_CELLS);
  private readonly heapIdx = new Int32Array(TOTAL_CELLS);
  private readonly heapF = new Float32Array(TOTAL_CELLS);
  private searchToken = 1;

  constructor(options: PastureNavGridOptions) {
    this.options = options;
  }

  /** 标记导航栅格失效（增删篱笆/木门/装饰或牧场扩张时调用）。 */
  markDirty(): void {
    this.dirty = true;
  }

  private ensureBuilt(): void {
    if (!this.dirty) return;
    this.dirty = false;

    const { field, getObstacles, getBridgeSurfaceHeight } = this.options;
    const obstacles = getObstacles();
    const obsCount = obstacles.length;
    const obsBounds = new Float32Array(obsCount);
    for (let i = 0; i < obsCount; i++) {
      obsBounds[i] = obstacleBoundRadius(obstacles[i]) + NAV_AGENT_CLEARANCE + 0.06;
    }
    this.cachedObstacles = obstacles;
    this.cachedObsBounds = obsBounds;

    for (let r = 0; r < ROWS; r++) {
      const wz = MIN_Z + (r + 0.5) * CELL_SIZE;
      const rowOffset = r * COLS;
      for (let c = 0; c < COLS; c++) {
        const wx = MIN_X + (c + 0.5) * CELL_SIZE;
        const onBridge = getBridgeSurfaceHeight(wx, wz) !== null;
        this.bridgeMask[rowOffset + c] = onBridge ? 1 : 0;
        if (!onBridge && !field.isInsidePasture(wx, wz, 1.0)) {
          this.cost[rowOffset + c] = 0;
          continue;
        }

        const clearance = onBridge ? NAV_BRIDGE_CLEARANCE : NAV_AGENT_CLEARANCE;
        let blocked = false;
        for (let i = 0; i < obsCount; i++) {
          const obs = obstacles[i];
          const dx = wx - obs.x;
          const dz = wz - obs.z;
          const b = obsBounds[i];
          if (dx * dx + dz * dz > b * b) continue;
          if (queryObstacle(wx, wz, obs).dist < clearance) {
            blocked = true;
            break;
          }
        }
        if (blocked) {
          this.cost[rowOffset + c] = 0;
          continue;
        }

        if (onBridge) {
          this.cost[rowOffset + c] = COST_LAND;
        } else {
          // 仅将真正有水深的河道标为水域；湿润浅沙岸保持陆地代价，便于普通羊走到水边喝水。
          const inWater = field.getBiomeAt(wx, wz) === 'stream'
            && field.getGroundHeight(wx, wz) < field.waterLevel - 0.01;
          this.cost[rowOffset + c] = inWater ? COST_WATER : COST_LAND;
        }
      }
    }
  }

  private worldToCol(x: number): number {
    return Math.max(0, Math.min(COLS - 1, Math.floor((x - MIN_X) / CELL_SIZE)));
  }

  private worldToRow(z: number): number {
    return Math.max(0, Math.min(ROWS - 1, Math.floor((z - MIN_Z) / CELL_SIZE)));
  }

  private cellCenterX(c: number): number {
    return MIN_X + (c + 0.5) * CELL_SIZE;
  }

  private cellCenterZ(r: number): number {
    return MIN_Z + (r + 0.5) * CELL_SIZE;
  }

  /** 若坐标恰好贴在障碍边缘不可走格上，就近找 2 格内最近的可走格作为起止锚点。 */
  private findNearestWalkable(c0: number, r0: number, maxRing = 2, allowWater = true): number {
    const isOk = (cellCost: number) => cellCost === COST_LAND || (allowWater && cellCost === COST_WATER);
    const startIdx = r0 * COLS + c0;
    if (isOk(this.cost[startIdx])) return startIdx;
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let dr = -maxRing; dr <= maxRing; dr++) {
      const r = r0 + dr;
      if (r < 0 || r >= ROWS) continue;
      for (let dc = -maxRing; dc <= maxRing; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= COLS) continue;
        const idx = r * COLS + c;
        if (!isOk(this.cost[idx])) continue;
        const dSq = dc * dc + dr * dr;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
    }
    return bestIdx;
  }

  /** 连续空间精确障碍检测：防止细薄墙体（桥护栏/木篱笆）在离散栅格间漏风穿墙。 */
  private isSegmentBlockedByObstacle(
    x1: number, z1: number, x2: number, z2: number, clearance: number,
  ): boolean {
    const obstacles = this.cachedObstacles;
    const obsCount = obstacles.length;
    if (obsCount === 0) return false;
    const dx = x2 - x1;
    const dz = z2 - z1;
    const dist = Math.hypot(dx, dz);
    const steps = Math.max(2, Math.ceil(dist / 0.14));
    const minX = Math.min(x1, x2) - clearance;
    const maxX = Math.max(x1, x2) + clearance;
    const minZ = Math.min(z1, z2) - clearance;
    const maxZ = Math.max(z1, z2) + clearance;
    for (let i = 0; i < obsCount; i++) {
      const obs = obstacles[i];
      const b = this.cachedObsBounds[i];
      if (obs.x + b < minX || obs.x - b > maxX || obs.z + b < minZ || obs.z - b > maxZ) continue;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        if (queryObstacle(x1 + dx * t, z1 + dz * t, obs).dist < clearance) return true;
      }
    }
    return false;
  }

  /** 极速直线无障碍视线检测（同时校验栅格通行性与连续障碍碰撞盒，绝不穿桥护栏或篱笆）。 */
  hasDirectLineOfSight(x1: number, z1: number, x2: number, z2: number, allowWater = false): boolean {
    this.ensureBuilt();
    const dx = x2 - x1;
    const dz = z2 - z1;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.15) return true;
    const steps = Math.max(2, Math.ceil(dist / (CELL_SIZE * 0.42)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const c = this.worldToCol(x1 + dx * t);
      const r = this.worldToRow(z1 + dz * t);
      const cellCost = this.cost[r * COLS + c];
      if (cellCost === 0) return false;
      if (!allowWater && cellCost > 1) return false;
    }
    return !this.isSegmentBlockedByObstacle(x1, z1, x2, z2, 0.14);
  }

  /**
   * 规划从 (startX, startZ) 到 (goalX, goalZ) 的平滑无障碍路径。
   * - 返回 null 表示目标完全不可达（例如被无门闭合围栏隔绝，或普通羊面对无桥小溪）。
   * - 返回数组不含起点、末尾为精确目标点。
   */
  findPath(
    startX: number, startZ: number, goalX: number, goalZ: number, options?: NavFindOptions,
  ): NavPoint[] | null {
    this.ensureBuilt();
    const allowWater = options?.allowWater ?? false;
    const waterCost = options?.waterCost ?? 2.2;

    const sc = this.worldToCol(startX);
    const sr = this.worldToRow(startZ);
    const gc = this.worldToCol(goalX);
    const gr = this.worldToRow(goalZ);

    // 起点优先陆地，若小羊已被拎放进水中则允许从水格起步脱困；终点严格遵循特质通行权。
    let startIdx = this.findNearestWalkable(sc, sr, 2, allowWater);
    if (startIdx < 0 && !allowWater) startIdx = this.findNearestWalkable(sc, sr, 2, true);
    const goalIdx = this.findNearestWalkable(gc, gr, 1, allowWater);
    if (startIdx < 0 || goalIdx < 0) return null;

    if (startIdx === goalIdx) {
      return [{ x: goalX, z: goalZ }];
    }

    // 90% 开阔场景直线畅通：零 A* 开销直接返回
    if (this.hasDirectLineOfSight(startX, startZ, goalX, goalZ, false)) {
      return [{ x: goalX, z: goalZ }];
    }

    this.searchToken += 1;
    if (this.searchToken >= 0xfffffff0) {
      this.stamp.fill(0);
      this.closedStamp.fill(0);
      this.searchToken = 1;
    }
    const token = this.searchToken;

    const goalC = goalIdx % COLS;
    const goalR = (goalIdx / COLS) | 0;
    const startC = startIdx % COLS;
    const startR = (startIdx / COLS) | 0;

    let heapSize = 0;
    const heapPush = (idx: number, f: number) => {
      let i = heapSize++;
      this.heapIdx[i] = idx;
      this.heapF[i] = f;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.heapF[p] <= this.heapF[i]) break;
        const ti = this.heapIdx[p];
        const tf = this.heapF[p];
        this.heapIdx[p] = this.heapIdx[i];
        this.heapF[p] = this.heapF[i];
        this.heapIdx[i] = ti;
        this.heapF[i] = tf;
        i = p;
      }
    };
    const heapPop = (): number => {
      const top = this.heapIdx[0];
      heapSize -= 1;
      if (heapSize > 0) {
        this.heapIdx[0] = this.heapIdx[heapSize];
        this.heapF[0] = this.heapF[heapSize];
        let i = 0;
        while (true) {
          const l = (i << 1) + 1;
          const r = l + 1;
          let smallest = i;
          if (l < heapSize && this.heapF[l] < this.heapF[smallest]) smallest = l;
          if (r < heapSize && this.heapF[r] < this.heapF[smallest]) smallest = r;
          if (smallest === i) break;
          const ti = this.heapIdx[smallest];
          const tf = this.heapF[smallest];
          this.heapIdx[smallest] = this.heapIdx[i];
          this.heapF[smallest] = this.heapF[i];
          this.heapIdx[i] = ti;
          this.heapF[i] = tf;
          i = smallest;
        }
      }
      return top;
    };

    const octile = (c: number, r: number): number => {
      const dx = Math.abs(c - goalC);
      const dy = Math.abs(r - goalR);
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    };

    this.stamp[startIdx] = token;
    this.gScore[startIdx] = 0;
    const h0 = octile(startC, startR);
    this.fScore[startIdx] = h0;
    this.cameFrom[startIdx] = -1;
    heapPush(startIdx, h0);

    let expanded = 0;
    const MAX_EXPAND = 2400;
    let found = false;

    while (heapSize > 0 && expanded < MAX_EXPAND) {
      const current = heapPop();
      if (this.closedStamp[current] === token) continue;
      this.closedStamp[current] = token;
      expanded += 1;

      if (current === goalIdx) {
        found = true;
        break;
      }

      const cc = current % COLS;
      const cr = (current / COLS) | 0;
      const curCost = this.cost[current];
      const baseG = this.gScore[current];

      for (let d = 0; d < DIRS.length; d++) {
        const [dc, dr, stepDist] = DIRS[d];
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
        const nIdx = nr * COLS + nc;
        const nCost = this.cost[nIdx];
        if (nCost === COST_BLOCKED || this.closedStamp[nIdx] === token) continue;
        // 普通羊（allowWater = false）严禁踏入溪水；仅当自身已在水中时允许游向岸边脱困。
        if (nCost === COST_WATER && !allowWater && curCost !== COST_WATER) continue;

        // 禁止斜穿障碍拐角（corner cutting），避免小羊斜擦篱笆端柱卡角
        if (dc !== 0 && dr !== 0) {
          const c1 = this.cost[cr * COLS + nc];
          const c2 = this.cost[nr * COLS + cc];
          if (c1 === COST_BLOCKED || c2 === COST_BLOCKED) continue;
          if (!allowWater && curCost !== COST_WATER && (c1 === COST_WATER || c2 === COST_WATER)) continue;
        }

        // 涉及桥面格时校验两格之间连续障碍，确保只能沿桥面走、绝不能翻越两侧护栏。
        if (this.bridgeMask[current] === 1 || this.bridgeMask[nIdx] === 1) {
          if (this.isSegmentBlockedByObstacle(
            this.cellCenterX(cc), this.cellCenterZ(cr),
            this.cellCenterX(nc), this.cellCenterZ(nr),
            0.08,
          )) continue;
        }

        const moveCost = nCost === COST_WATER ? (allowWater ? waterCost : 18) : 1;
        const tentativeG = baseG + stepDist * moveCost;
        if (this.stamp[nIdx] !== token || tentativeG < this.gScore[nIdx]) {
          this.stamp[nIdx] = token;
          this.cameFrom[nIdx] = current;
          this.gScore[nIdx] = tentativeG;
          const f = tentativeG + octile(nc, nr);
          this.fScore[nIdx] = f;
          heapPush(nIdx, f);
        }
      }
    }

    if (!found) return null;

    // 回溯完整格点路径
    const raw: NavPoint[] = [];
    let cur = goalIdx;
    while (cur >= 0 && cur !== startIdx) {
      const c = cur % COLS;
      const r = (cur / COLS) | 0;
      raw.push({ x: this.cellCenterX(c), z: this.cellCenterZ(r) });
      cur = this.cameFrom[cur];
    }
    raw.reverse();
    if (raw.length > 0) {
      raw[raw.length - 1] = { x: goalX, z: goalZ };
    } else {
      raw.push({ x: goalX, z: goalZ });
    }

    // 视线拉直（String-Pulling）：普通羊严禁穿水抄近路；爱玩水特质可自然拉直涉水段（仍受连续护栏检测保护）。
    const smoothed: NavPoint[] = [];
    let anchorX = startX;
    let anchorZ = startZ;
    let i = 0;
    while (i < raw.length) {
      let furthest = i;
      for (let j = raw.length - 1; j > i; j--) {
        if (this.hasDirectLineOfSight(anchorX, anchorZ, raw[j].x, raw[j].z, allowWater)) {
          furthest = j;
          break;
        }
      }
      smoothed.push(raw[furthest]);
      anchorX = raw[furthest].x;
      anchorZ = raw[furthest].z;
      i = furthest + 1;
    }

    return smoothed;
  }
}
