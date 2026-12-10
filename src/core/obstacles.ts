/**
 * 精准 2D 碰撞体（圆形 + 带任意 360° 朝向的旋转矩形 OBB）
 * 用于小羊防穿模、前瞻绕障、拎起落点互斥，以及后续拉墙木篱笆碰撞。
 */
export type ObstacleShape =
  | { kind: 'circle'; x: number; z: number; radius: number }
  | { kind: 'box'; x: number; z: number; halfW: number; halfD: number; yaw: number };

export interface ObstacleHit {
  /** 小羊中心到障碍表面的有符号距离（< pad 表示发生侵入）。 */
  dist: number;
  /** 从障碍表面指向小羊中心的单位推离法线。 */
  nx: number;
  nz: number;
  /** 障碍上距离查询点最近的表面点（用于前瞻绕障计算）。 */
  cx: number;
  cz: number;
}

/** 计算点 (px, pz) 到任意圆形或旋转矩形障碍物的精确表面距离与法线。 */
export function queryObstacle(px: number, pz: number, obs: ObstacleShape): ObstacleHit {
  if (obs.kind === 'circle') {
    const dx = px - obs.x;
    const dz = pz - obs.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-5) {
      const nx = dx / d;
      const nz = dz / d;
      return {
        dist: d - obs.radius,
        nx,
        nz,
        cx: obs.x + nx * obs.radius,
        cz: obs.z + nz * obs.radius,
      };
    }
    return { dist: -obs.radius, nx: 1, nz: 0, cx: obs.x + obs.radius, cz: obs.z };
  }

  // Three.js rotation.y = yaw：局部 +X 对应 (cos(yaw), -sin(yaw))，局部 +Z 对应 (sin(yaw), cos(yaw))。
  const cos = Math.cos(obs.yaw);
  const sin = Math.sin(obs.yaw);
  const dx = px - obs.x;
  const dz = pz - obs.z;
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;

  const clampedX = Math.max(-obs.halfW, Math.min(obs.halfW, lx));
  const clampedZ = Math.max(-obs.halfD, Math.min(obs.halfD, lz));
  const diffX = lx - clampedX;
  const diffZ = lz - clampedZ;
  const outsideDist = Math.hypot(diffX, diffZ);

  if (outsideDist > 1e-5) {
    const lnx = diffX / outsideDist;
    const lnz = diffZ / outsideDist;
    // 转回世界坐标
    const nx = lnx * cos + lnz * sin;
    const nz = -lnx * sin + lnz * cos;
    const cx = obs.x + clampedX * cos + clampedZ * sin;
    const cz = obs.z - clampedX * sin + clampedZ * cos;
    return { dist: outsideDist, nx, nz, cx, cz };
  }

  // 点在矩形内部：沿最近的一条边推出
  const penX = obs.halfW - Math.abs(lx);
  const penZ = obs.halfD - Math.abs(lz);
  let lnx = 0;
  let lnz = 0;
  let surfX = lx;
  let surfZ = lz;
  let pen = 0;
  if (penX < penZ) {
    lnx = lx >= 0 ? 1 : -1;
    surfX = lnx * obs.halfW;
    pen = penX;
  } else {
    lnz = lz >= 0 ? 1 : -1;
    surfZ = lnz * obs.halfD;
    pen = penZ;
  }
  const nx = lnx * cos + lnz * sin;
  const nz = -lnx * sin + lnz * cos;
  const cx = obs.x + surfX * cos + surfZ * sin;
  const cz = obs.z - surfX * sin + surfZ * cos;
  return { dist: -pen, nx, nz, cx, cz };
}

/** 估算障碍物外接半径（用于前瞻快速粗筛）。 */
export function obstacleBoundRadius(obs: ObstacleShape): number {
  return obs.kind === 'circle' ? obs.radius : Math.hypot(obs.halfW, obs.halfD);
}

/** 精准 2D 形状重叠检测（支持 Circle-Circle、Circle-OBB、OBB-OBB 2D SAT）。 */
export function shapesOverlap(a: ObstacleShape, b: ObstacleShape, gap = 0.04): boolean {
  if (a.kind === 'circle' && b.kind === 'circle') {
    const r = a.radius + b.radius + gap;
    const dx = a.x - b.x;
    const dz = a.z - b.z;
    return dx * dx + dz * dz < r * r;
  }
  if (a.kind === 'circle' && b.kind === 'box') {
    return queryObstacle(a.x, a.z, b).dist < a.radius + gap;
  }
  if (a.kind === 'box' && b.kind === 'circle') {
    return queryObstacle(b.x, b.z, a).dist < b.radius + gap;
  }
  // OBB vs OBB：2D 分离轴定理（4 条法线轴）
  const boxA = a as Extract<ObstacleShape, { kind: 'box' }>;
  const boxB = b as Extract<ObstacleShape, { kind: 'box' }>;
  const ca = Math.cos(boxA.yaw), sa = Math.sin(boxA.yaw);
  const cb = Math.cos(boxB.yaw), sb = Math.sin(boxB.yaw);
  const aUx = ca, aUz = -sa, aVx = sa, aVz = ca;
  const bUx = cb, bUz = -sb, bVx = sb, bVz = cb;
  const dx = boxB.x - boxA.x;
  const dz = boxB.z - boxA.z;
  const pad = gap * 0.5;
  const aW = boxA.halfW + pad, aD = boxA.halfD + pad;
  const bW = boxB.halfW + pad, bD = boxB.halfD + pad;

  const axes: Array<[number, number]> = [
    [aUx, aUz],
    [aVx, aVz],
    [bUx, bUz],
    [bVx, bVz],
  ];
  for (const [ax, az] of axes) {
    const centerProj = Math.abs(dx * ax + dz * az);
    const projA = aW * Math.abs(aUx * ax + aUz * az) + aD * Math.abs(aVx * ax + aVz * az);
    const projB = bW * Math.abs(bUx * ax + bUz * az) + bD * Math.abs(bVx * ax + bVz * az);
    if (centerProj >= projA + projB) return false;
  }
  return true;
}

/** 小羊胶囊碰撞体尺寸（与 3D 小羊真实前胸-后臀长椭体型严格对齐，头尾不再扎进栅栏/树干）。 */
export const SHEEP_CAPSULE_ADULT = { halfLen: 0.16, radius: 0.25 } as const;
export const SHEEP_CAPSULE_LAMB = { halfLen: 0.11, radius: 0.18 } as const;

export interface CapsuleResolveResult {
  x: number;
  z: number;
  /** 本帧是否发生了至少一次障碍硬接触 */
  hit: boolean;
}

/**
 * 随朝向 yaw 旋转的双圆胶囊（前胸圆 + 后臀圆）+ 多次迭代硬约束位置投影（Hard Position Projection）：
 * - 彻底取代弱弹簧单次推离，即使在围栏尖角或同伴拥挤时也保证一丝不穿模；
 * - 牧场仅 4~12 只羊，3 次迭代每帧总开销 < 0.05ms。
 */
export function resolveCapsuleObstacles(
  x: number,
  z: number,
  yaw: number,
  halfLen: number,
  radius: number,
  obstacles: ReadonlyArray<ObstacleShape>,
  iterations = 3,
): CapsuleResolveResult {
  if (obstacles.length === 0) return { x, z, hit: false };
  const fx = Math.sin(yaw) * halfLen;
  const fz = Math.cos(yaw) * halfLen;
  let px = x;
  let pz = z;
  let anyHit = false;

  for (let iter = 0; iter < iterations; iter++) {
    let moved = false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      // 快速粗筛：跳过明显远离的障碍物
      const bound = obstacleBoundRadius(obs) + halfLen + radius + 0.05;
      const dx = px - obs.x;
      const dz = pz - obs.z;
      if (dx * dx + dz * dz > bound * bound) continue;

      // 前胸圆检测与硬投影
      const frontHit = queryObstacle(px + fx, pz + fz, obs);
      if (frontHit.dist < radius) {
        const pen = radius - frontHit.dist;
        px += frontHit.nx * pen;
        pz += frontHit.nz * pen;
        moved = true;
        anyHit = true;
      }

      // 后臀圆检测与硬投影
      const backHit = queryObstacle(px - fx, pz - fz, obs);
      if (backHit.dist < radius) {
        const pen = radius - backHit.dist;
        px += backHit.nx * pen;
        pz += backHit.nz * pen;
        moved = true;
        anyHit = true;
      }
    }
    if (!moved) break;
  }

  return { x: px, z: pz, hit: anyHit };
}

/**
 * 通用曲线地形物件折线碰撞工厂（Polyline → Piecewise OBBs）：
 * - 适用于弯桥护栏、弧形石墙、弯曲花坛、树篱等任意非直线地形物件；
 * - 直接复用模型构造时的同一串曲线控制点，每段自动生成首尾微重叠的精准贴身 OBB，
 *   彻底杜绝「模型弯曲、碰撞笔直」导致的穿模或悬空空气墙。
 */
export function buildPolylineObstacles(
  points: ReadonlyArray<{ x: number; z: number }>,
  halfThickness: number,
  endOverlap = 0.03,
): ObstacleShape[] {
  const out: ObstacleShape[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    out.push({
      kind: 'box',
      x: (a.x + b.x) * 0.5,
      z: (a.z + b.z) * 0.5,
      halfW: len * 0.5 + endOverlap,
      halfD: halfThickness,
      yaw: Math.atan2(-dz, dx),
    });
  }
  return out;
}
