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
