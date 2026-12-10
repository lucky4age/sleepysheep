import { obstacleBoundRadius, queryObstacle, type ObstacleShape } from './obstacles';
import type { DioramaField } from '../world/diorama';

export interface NavPoint {
  x: number;
  z: number;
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
const NAV_BRIDGE_CLEARANCE = 0.21;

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

/**
 * 极轻量 2D 牧场网格 A* 寻路器（~98×85 格，单次寻路 < 0.15ms）：
 * - 按需懒烘焙：只在装饰/篱笆/木门/扩张阶段变化时重建栅格，平时 0 开销；
 * - 小木门洞与小木桥面标记为最低通行代价（1），小溪涉水代价较高（4），篱笆/实体障碍封锁（0）；
 * - 支持 8 方向防斜穿拐角 A* 与视线拉直（LOS Smoothing），让小羊自然寻找小木门、优雅绕行围栏。
 */
export class PastureNavGrid {
  private readonly options: PastureNavGridOptions;
  /** 0 = 不可通行，1 = 草地/小路/桥面/木门洞，4 = 涉水区 */
  private readonly cost = new Uint8Array(TOTAL_CELLS);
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

    for (let r = 0; r < ROWS; r++) {
      const wz = MIN_Z + (r + 0.5) * CELL_SIZE;
      const rowOffset = r * COLS;
      for (let c = 0; c < COLS; c++) {
        const wx = MIN_X + (c + 0.5) * CELL_SIZE;
        const onBridge = getBridgeSurfaceHeight(wx, wz) !== null;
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
          this.cost[rowOffset + c] = 1;
        } else {
          const inWater = field.getBiomeAt(wx, wz) === 'stream';
          this.cost[rowOffset + c] = inWater ? 4 : 1;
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
  private findNearestWalkable(c0: number, r0: number, maxRing = 2): number {
    const startIdx = r0 * COLS + c0;
    if (this.cost[startIdx] > 0) return startIdx;
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let dr = -maxRing; dr <= maxRing; dr++) {
      const r = r0 + dr;
      if (r < 0 || r >= ROWS) continue;
      for (let dc = -maxRing; dc <= maxRing; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= COLS) continue;
        const idx = r * COLS + c;
        if (this.cost[idx] === 0) continue;
        const dSq = dc * dc + dr * dr;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
    }
    return bestIdx;
  }

  /** 极速直线无障碍视线检测（用于直线畅通时直接跳过 A*，以及路径拉直）。 */
  hasDirectLineOfSight(x1: number, z1: number, x2: number, z2: number, allowWater = false): boolean {
    this.ensureBuilt();
    const dx = x2 - x1;
    const dz = z2 - z1;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.15) return true;
    const steps = Math.max(2, Math.ceil(dist / (CELL_SIZE * 0.48)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const c = this.worldToCol(x1 + dx * t);
      const r = this.worldToRow(z1 + dz * t);
      const cellCost = this.cost[r * COLS + c];
      if (cellCost === 0) return false;
      if (!allowWater && cellCost > 1) return false;
    }
    return true;
  }

  /**
   * 规划从 (startX, startZ) 到 (goalX, goalZ) 的平滑无障碍路径。
   * - 返回 null 表示目标完全不可达（例如被无门闭合围栏隔绝）。
   * - 返回数组不含起点、末尾为精确目标点。
   */
  findPath(startX: number, startZ: number, goalX: number, goalZ: number): NavPoint[] | null {
    this.ensureBuilt();

    const sc = this.worldToCol(startX);
    const sr = this.worldToRow(startZ);
    const gc = this.worldToCol(goalX);
    const gr = this.worldToRow(goalZ);

    const startIdx = this.findNearestWalkable(sc, sr, 2);
    const goalIdx = this.findNearestWalkable(gc, gr, 1);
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
      const baseG = this.gScore[current];

      for (let d = 0; d < DIRS.length; d++) {
        const [dc, dr, stepDist] = DIRS[d];
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
        const nIdx = nr * COLS + nc;
        const nCost = this.cost[nIdx];
        if (nCost === 0 || this.closedStamp[nIdx] === token) continue;

        // 禁止斜穿障碍拐角（corner cutting），避免小羊斜擦篱笆端柱卡角
        if (dc !== 0 && dr !== 0) {
          if (this.cost[cr * COLS + nc] === 0 || this.cost[nr * COLS + cc] === 0) continue;
        }

        const tentativeG = baseG + stepDist * nCost;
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

    // 视线拉直（String-Pulling）：去除冗余锯齿格点，只保留必要转折点（如门前/门后/拐角）
    const smoothed: NavPoint[] = [];
    let anchorX = startX;
    let anchorZ = startZ;
    let i = 0;
    while (i < raw.length) {
      let furthest = i;
      for (let j = raw.length - 1; j > i; j--) {
        if (this.hasDirectLineOfSight(anchorX, anchorZ, raw[j].x, raw[j].z, true)) {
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
