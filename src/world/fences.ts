import * as THREE from 'three';
import type { ObstacleShape } from '../core/obstacles';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import { deriveDecorationSeed } from '../systems/progression';
import type { SavedFenceGate, SavedFenceSegment } from '../systems/saveSystem';
import type { DioramaField } from './diorama';
import { Carving, mulberry32, type PropFactory } from './propFactory';

export const FENCE_MIN_LENGTH = 0.65;
export const FENCE_MAX_LENGTH = 6.5;
export const FENCE_POST_SPACING = 0.54;
export const GATE_MIN_WIDTH = 0.85;
export const GATE_MAX_WIDTH = 2.45;
export const GATE_DOUBLE_THRESHOLD = 1.5;
export const ENDPOINT_SNAP_RADIUS = 0.42;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export type FenceEntityKind = 'fence' | 'gate';

export interface FenceEntityHandle {
  readonly id: string;
  readonly kind: FenceEntityKind;
  readonly type: 'wooden_fence' | 'wooden_gate';
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly midX: number;
  readonly midZ: number;
  readonly toolbarHeight: number;
  readonly hitMeshes: THREE.Object3D[];
  readonly locked?: boolean;
}

export interface GateGapCandidate {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  width: number;
  midX: number;
  midZ: number;
  yaw: number;
}

export interface FenceSegmentPreview {
  readonly group: THREE.Group;
  updateSegment(x1: number, z1: number, x2: number, z2: number, valid: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

export interface FenceGatePreview {
  readonly group: THREE.Group;
  updateCandidate(candidate: GateGapCandidate | null, valid: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

interface SegmentPieceAnim {
  group: THREE.Group;
  spring: Spring1D;
  delay: number;
  elapsed: number;
  settled: boolean;
}

interface InternalFence extends FenceEntityHandle {
  readonly kind: 'fence';
  readonly type: 'wooden_fence';
  readonly seed: number;
  readonly root: THREE.Group;
  readonly obstacle: ObstacleShape;
  readonly pieces: SegmentPieceAnim[];
  readonly geometries: THREE.BufferGeometry[];
}

interface InternalGate extends FenceEntityHandle {
  readonly kind: 'gate';
  readonly type: 'wooden_gate';
  readonly seed: number;
  readonly yaw: number;
  readonly width: number;
  readonly root: THREE.Group;
  readonly obstacles: [ObstacleShape, ObstacleShape];
  readonly closedObstacle: ObstacleShape;
  readonly lockVisual: THREE.Group;
  locked: boolean;
  readonly entrySpring: Spring1D;
  entrySettled: boolean;
  readonly swingSpring: Spring1D;
  readonly leafA: THREE.Group;
  readonly leafB: THREE.Group | null;
  manualPulseTimer: number;
  manualPulseDir: number;
  readonly geometries: THREE.BufferGeometry[];
}

const VALID_PREVIEW_COLOR = 0x7bc966;
const INVALID_PREVIEW_COLOR = 0xe27462;

function setSkipAO(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    child.userData.skipAO = true;
  });
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

function segmentsIntersect2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  const rX = bx - ax;
  const rZ = bz - az;
  const sX = dx - cx;
  const sZ = dz - cz;
  const denom = rX * sZ - rZ * sX;
  const qpx = cx - ax;
  const qpz = cz - az;
  if (Math.abs(denom) < 1e-6) {
    // 平行：检查是否共线且投影重叠
    if (Math.abs(qpx * rZ - qpz * rX) > 0.14 * Math.hypot(rX, rZ)) return false;
    const rLenSq = rX * rX + rZ * rZ;
    if (rLenSq < 1e-6) return false;
    const t0 = (qpx * rX + qpz * rZ) / rLenSq;
    const t1 = ((dx - ax) * rX + (dz - az) * rZ) / rLenSq;
    const lo = Math.min(t0, t1);
    const hi = Math.max(t0, t1);
    return hi > 0.08 && lo < 0.92;
  }
  const t = (qpx * sZ - qpz * sX) / denom;
  const u = (qpx * rZ - qpz * rX) / denom;
  // 留出端点容差，允许在拐角处首尾相接
  return t > 0.05 && t < 0.95 && u > 0.05 && u < 0.95;
}

/** 构造单扇自适应木门几何体（原点在枢轴处，沿 dirX = +1 或 -1 水平延伸 length）。 */
function buildGateLeafGeometry(
  length: number,
  dirX: 1 | -1,
  hingeMat: THREE.Material,
  woodMat: THREE.Material,
  geometriesOut: THREE.BufferGeometry[],
): THREE.Group {
  const leaf = new THREE.Group();
  const wood = new Carving();
  const x0 = 0;
  const x1 = dirX * length;
  const yBot = 0.13;
  const yTop = 0.36;

  // 上下横档
  wood.stem([V(x0, yBot, 0), V(x1, yBot, 0)], [0.028, 0.028], 4, 0xc99a6a, 0.72);
  wood.stem([V(x0, yTop, 0), V(x1, yTop, 0)], [0.03, 0.03], 4, 0xc99a6a, 0.72);

  // 竖栅栏条（两端边挺 + 中间按宽度自适应排布）
  const picketCount = Math.max(3, Math.round(length / 0.155) + 1);
  for (let i = 0; i < picketCount; i++) {
    const t = i / (picketCount - 1);
    const px = x0 + (x1 - x0) * t;
    const isEdge = i === 0 || i === picketCount - 1;
    const topH = isEdge ? 0.43 : 0.415 - 0.022 * Math.sin(t * Math.PI);
    const radius = isEdge ? 0.027 : 0.022;
    wood.stem(
      [V(px, 0.075, 0), V(px, topH, 0), V(px, topH + 0.024, 0)],
      [radius, radius * 0.92, radius * 0.45],
      5,
      isEdge ? 0xb58557 : 0xcfa272,
      0.72,
    );
  }

  // 对角斜撑木条（提升手雕牧场门辨识度）
  wood.stem(
    [V(x0 + dirX * 0.03, yBot + 0.015, 0.022), V(x1 - dirX * 0.03, yTop - 0.015, 0.022)],
    [0.021, 0.021],
    4,
    0xb28255,
    0.65,
  );

  const woodGeo = wood.geometry();
  geometriesOut.push(woodGeo);
  const woodMesh = new THREE.Mesh(woodGeo, woodMat);
  woodMesh.castShadow = true;
  woodMesh.receiveShadow = true;
  leaf.add(woodMesh);

  // 暖古铜色上下小合页与门闩块
  const hingeGeo = new THREE.BoxGeometry(0.075, 0.032, 0.052);
  geometriesOut.push(hingeGeo);
  for (const hy of [yBot, yTop]) {
    const hinge = new THREE.Mesh(hingeGeo, hingeMat);
    hinge.position.set(dirX * 0.024, hy, 0);
    hinge.castShadow = true;
    leaf.add(hinge);
  }

  const latchGeo = new THREE.BoxGeometry(0.055, 0.026, 0.058);
  geometriesOut.push(latchGeo);
  const latch = new THREE.Mesh(latchGeo, hingeMat);
  latch.position.set(x1 - dirX * 0.045, yTop - 0.055, 0);
  latch.castShadow = true;
  leaf.add(latch);

  return leaf;
}

/**
 * Step 2.3d：牧场拉墙木篱笆与双端点自适应小木门管理系统
 * - 复用 PropFactory 手雕木纹材质与 Carving 放样，与原生木桥/看板画质 100% 统一；
 * - 支持逐节 Tactile Snap 弹簧落锁、小羊穿行动态推门、精准 OBB / 双门柱碰撞导出；
 * - 提供端点自动吸附与两段篱笆间合法门洞搜索。
 */
export class PastureFences {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly factory: PropFactory;
  private readonly fenceMap = new Map<string, InternalFence>();
  private readonly gateMap = new Map<string, InternalGate>();
  private readonly hingeMat: THREE.MeshStandardMaterial;
  private readonly lockMat = new THREE.MeshStandardMaterial({
    color: 0xe2ad58,
    roughness: 0.42,
    metalness: 0.45,
  });
  private idCounter = 1;

  constructor(
    field: DioramaField,
    factory: PropFactory,
    initialFences: readonly SavedFenceSegment[] = [],
    initialGates: readonly SavedFenceGate[] = [],
  ) {
    this.field = field;
    this.factory = factory;
    this.group.name = 'PastureFences';
    this.hingeMat = new THREE.MeshStandardMaterial({
      color: 0x765d46,
      roughness: 0.56,
      metalness: 0.36,
    });

    for (const seg of initialFences) {
      this.addFence(seg.x1, seg.z1, seg.x2, seg.z2, {
        id: seg.id,
        seed: seg.seed,
        animate: false,
      });
    }
    for (const gate of initialGates) {
      this.addGate(gate.x1, gate.z1, gate.x2, gate.z2, {
        id: gate.id,
        seed: gate.seed,
        animate: false,
        locked: gate.locked === true,
      });
    }
  }

  private nextId(prefix: 'fence' | 'gate'): string {
    let candidate = '';
    do {
      candidate = `${prefix}-${Date.now().toString(36)}-${this.idCounter++}`;
    } while (this.fenceMap.has(candidate) || this.gateMap.has(candidate));
    return candidate;
  }

  /** 新增一段贴地手雕木篱笆。 */
  addFence(
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    options: { id?: string; seed?: number; animate?: boolean } = {},
  ): FenceEntityHandle | null {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return null;

    const id = options.id ?? this.nextId('fence');
    if (this.fenceMap.has(id)) return this.fenceMap.get(id)!;

    const seed = options.seed ?? deriveDecorationSeed(id);
    const rng = mulberry32(seed);
    const animate = options.animate !== false;

    const root = new THREE.Group();
    root.name = `Fence:${id}`;
    const geometries: THREE.BufferGeometry[] = [];
    const pieces: SegmentPieceAnim[] = [];
    const woodMat = this.factory.getWoodMaterial();

    const postCount = Math.max(2, Math.round(len / FENCE_POST_SPACING) + 1);
    const postAnchors: Array<{ x: number; y: number; z: number; topOffX: number; topOffZ: number; height: number }> = [];

    for (let i = 0; i < postCount; i++) {
      const t = i / (postCount - 1);
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      const py = this.field.getGroundHeight(px, pz);
      const isEnd = i === 0 || i === postCount - 1;
      const height = (isEnd ? 0.44 : 0.41) + rng() * 0.045;
      const topOffX = (rng() - 0.5) * 0.036;
      const topOffZ = (rng() - 0.5) * 0.036;
      postAnchors.push({ x: px, y: py, z: pz, topOffX, topOffZ, height });
    }

    // 逐节建柱与右侧双横梁，使新建时支持 Tactile Snap 逐节清脆弹起
    const normalX = -dz / len;
    const normalZ = dx / len;
    for (let i = 0; i < postCount; i++) {
      const a = postAnchors[i];
      const pieceGroup = new THREE.Group();
      pieceGroup.position.set(a.x, a.y, a.z);

      const carving = new Carving();
      const foot = V(0, -0.055, 0);
      const neck = V(a.topOffX, a.height, a.topOffZ);
      const tip = V(a.topOffX * 1.15, a.height + 0.036, a.topOffZ * 1.15);
      carving.stem([foot, neck, tip], [0.064, 0.048, 0.026], 6, 0xaf8055);

      // 若存在下一根立柱，顺带在该节构建通往下一柱的双横梁
      if (i < postCount - 1) {
        const b = postAnchors[i + 1];
        const relX = b.x - a.x;
        const relY = b.y - a.y;
        const relZ = b.z - a.z;
        for (const [lift, color] of [[0.155, 0xc39466], [0.305, 0xcb9e70]] as const) {
          const p0 = V(
            a.topOffX * 0.45 + normalX * 0.022,
            lift,
            a.topOffZ * 0.45 + normalZ * 0.022,
          );
          const p1 = V(
            relX + b.topOffX * 0.45 + normalX * 0.022,
            relY + lift,
            relZ + b.topOffZ * 0.45 + normalZ * 0.022,
          );
          carving.stem([p0, p1], [0.033, 0.032], 4, color, 0.72);
        }
      }

      const geo = carving.geometry();
      geometries.push(geo);
      const mesh = new THREE.Mesh(geo, woodMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pieceGroup.add(mesh);
      root.add(pieceGroup);

      const spring = new Spring1D(animate ? 0.04 : 1, TACTILE_SNAP_PRESETS.snappy);
      if (animate) {
        spring.setTarget(0.04);
        pieceGroup.scale.set(0.04, 0.04, 0.04);
      }
      pieces.push({
        group: pieceGroup,
        spring,
        delay: animate ? i * 0.042 : 0,
        elapsed: 0,
        settled: !animate,
      });
    }

    // 隐形拾取盒（用于轻点弹出头顶气泡动作条）
    const midX = (x1 + x2) * 0.5;
    const midZ = (z1 + z2) * 0.5;
    const midY = this.field.getGroundHeight(midX, midZ);
    const yaw = Math.atan2(-dz, dx);

    const hitGeo = new THREE.BoxGeometry(len + 0.16, 0.56, 0.28);
    geometries.push(hitGeo);
    const hitMesh = new THREE.Mesh(hitGeo, this.factory.getHitMaterial());
    hitMesh.position.set(midX, midY + 0.26, midZ);
    hitMesh.rotation.y = yaw;
    hitMesh.userData.skipAO = true;
    hitMesh.userData.fenceEntityId = id;
    hitMesh.userData.fenceEntityKind = 'fence';
    root.add(hitMesh);

    const obstacle: ObstacleShape = {
      kind: 'box',
      x: midX,
      z: midZ,
      halfW: len * 0.5 + 0.06,
      halfD: 0.08,
      yaw,
    };

    const entry: InternalFence = {
      id,
      kind: 'fence',
      type: 'wooden_fence',
      x1,
      z1,
      x2,
      z2,
      midX,
      midZ,
      toolbarHeight: 0.74,
      hitMeshes: [hitMesh],
      seed,
      root,
      obstacle,
      pieces,
      geometries,
    };

    this.fenceMap.set(id, entry);
    this.group.add(root);
    return entry;
  }

  /** 新增一座双端点自适应小木门（根据宽度自动切换单开门 / 双开门）。 */
  addGate(
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    options: { id?: string; seed?: number; animate?: boolean; locked?: boolean } = {},
  ): FenceEntityHandle | null {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const width = Math.hypot(dx, dz);
    if (width < 0.45) return null;

    const id = options.id ?? this.nextId('gate');
    if (this.gateMap.has(id)) return this.gateMap.get(id)!;

    const seed = options.seed ?? deriveDecorationSeed(id);
    const animate = options.animate !== false;
    const locked = options.locked === true;
    const midX = (x1 + x2) * 0.5;
    const midZ = (z1 + z2) * 0.5;
    const y1 = this.field.getGroundHeight(x1, z1);
    const y2 = this.field.getGroundHeight(x2, z2);
    const midY = this.field.getGroundHeight(midX, midZ);
    const yaw = Math.atan2(-dz, dx);

    const root = new THREE.Group();
    root.name = `Gate:${id}`;
    root.position.set(midX, midY, midZ);
    root.rotation.y = yaw;

    const geometries: THREE.BufferGeometry[] = [];
    const woodMat = this.factory.getWoodMaterial();

    // 两侧带圆顶帽的粗壮门柱
    const postsCarving = new Carving();
    const halfW = width * 0.5;
    for (const [lx, dy] of [[-halfW, y1 - midY], [halfW, y2 - midY]] as const) {
      postsCarving.stem(
        [V(lx, dy - 0.06, 0), V(lx, dy + 0.52, 0), V(lx, dy + 0.555, 0)],
        [0.078, 0.06, 0.044],
        8,
        0x9c6e46,
      );
      // 暖木圆帽顶饰
      postsCarving.stem(
        [V(lx, dy + 0.545, 0), V(lx, dy + 0.59, 0), V(lx, dy + 0.625, 0)],
        [0.056, 0.066, 0.022],
        8,
        0xba8b5e,
      );
    }
    const postsGeo = postsCarving.geometry();
    geometries.push(postsGeo);
    const postsMesh = new THREE.Mesh(postsGeo, woodMat);
    postsMesh.castShadow = true;
    postsMesh.receiveShadow = true;
    root.add(postsMesh);

    // 自适应宽度门扇（> GATE_DOUBLE_THRESHOLD 为双开，否则单开）
    const innerW = Math.max(0.45, width - 0.17);
    const isDouble = width > GATE_DOUBLE_THRESHOLD;
    const leafA = new THREE.Group();
    leafA.position.set(-halfW + 0.082, (y1 - midY) * 0.5, 0);
    const leafALength = isDouble ? innerW * 0.5 - 0.022 : innerW - 0.026;
    leafA.add(buildGateLeafGeometry(leafALength, 1, this.hingeMat, woodMat, geometries));
    root.add(leafA);

    let leafB: THREE.Group | null = null;
    if (isDouble) {
      leafB = new THREE.Group();
      leafB.position.set(halfW - 0.082, (y2 - midY) * 0.5, 0);
      leafB.add(buildGateLeafGeometry(innerW * 0.5 - 0.022, -1, this.hingeMat, woodMat, geometries));
      root.add(leafB);
    }

    const lockVisual = new THREE.Group();
    lockVisual.position.set(-leafA.position.x, 0.395, 0);
    lockVisual.visible = locked;
    leafA.add(lockVisual);

    const latchGeo = new THREE.CapsuleGeometry(0.019, 0.122, 5, 12);
    const ringGeo = new THREE.TorusGeometry(0.023, 0.007, 8, 16);
    const lockGeo = new THREE.SphereGeometry(1, 16, 12);
    geometries.push(latchGeo, ringGeo, lockGeo);

    const latch = new THREE.Mesh(latchGeo, this.hingeMat);
    latch.rotation.z = Math.PI * 0.5;
    latch.position.z = 0.041;
    const ring = new THREE.Mesh(ringGeo, this.hingeMat);
    ring.position.set(0, -0.025, 0.059);
    const lock = new THREE.Mesh(lockGeo, this.lockMat);
    lock.position.set(0, -0.053, 0.06);
    lock.scale.set(0.031, 0.029, 0.018);
    const keyhole = new THREE.Mesh(lockGeo, this.hingeMat);
    keyhole.position.set(0, -0.054, 0.077);
    keyhole.scale.set(0.004, 0.007, 0.002);
    lockVisual.add(latch, ring, lock, keyhole);
    for (const part of [latch, ring, lock]) part.castShadow = true;

    // 隐形拾取盒
    const hitGeo = new THREE.BoxGeometry(width + 0.16, 0.64, 0.34);
    geometries.push(hitGeo);
    const hitMesh = new THREE.Mesh(hitGeo, this.factory.getHitMaterial());
    hitMesh.position.set(0, 0.30, 0);
    hitMesh.userData.skipAO = true;
    hitMesh.userData.fenceEntityId = id;
    hitMesh.userData.fenceEntityKind = 'gate';
    root.add(hitMesh);

    const entrySpring = new Spring1D(animate ? 0.08 : 1, TACTILE_SNAP_PRESETS.snappy);
    entrySpring.setTarget(1);
    if (animate) root.scale.set(0.08, 0.08, 0.08);

    const obstacles: [ObstacleShape, ObstacleShape] = [
      { kind: 'circle', x: x1, z: z1, radius: 0.10 },
      { kind: 'circle', x: x2, z: z2, radius: 0.10 },
    ];

    const entry: InternalGate = {
      id,
      kind: 'gate',
      type: 'wooden_gate',
      x1,
      z1,
      x2,
      z2,
      midX,
      midZ,
      toolbarHeight: 0.86,
      hitMeshes: [hitMesh],
      seed,
      yaw,
      width,
      root,
      obstacles,
      closedObstacle: { kind: 'box', x: midX, z: midZ, halfW: Math.max(0.2, halfW - 0.06), halfD: 0.08, yaw },
      lockVisual,
      locked,
      entrySpring,
      entrySettled: !animate,
      swingSpring: new Spring1D(0, TACTILE_SNAP_PRESETS.gentle),
      leafA,
      leafB,
      manualPulseTimer: 0,
      manualPulseDir: 1,
      geometries,
    };

    this.gateMap.set(id, entry);
    this.group.add(root);
    return entry;
  }

  /** 手动轻推开关小木门（动作条交互用，打开约 2.8 秒后温柔弹回闭合）。 */
  toggleGateSwing(id: string): void {
    const gate = this.gateMap.get(id);
    if (!gate || gate.locked) return;
    if (gate.manualPulseTimer > 0.1) {
      gate.manualPulseTimer = 0;
    } else {
      gate.manualPulseDir = -gate.manualPulseDir;
      gate.manualPulseTimer = 2.8;
    }
  }

  setGateLocked(id: string, locked: boolean): boolean {
    const gate = this.gateMap.get(id);
    if (!gate) return false;
    gate.locked = locked;
    gate.lockVisual.visible = locked;
    if (locked) {
      gate.manualPulseTimer = 0;
      gate.swingSpring.setTarget(0);
    }
    return true;
  }

  toggleGateLock(id: string): boolean | null {
    const gate = this.gateMap.get(id);
    if (!gate) return null;
    this.setGateLocked(id, !gate.locked);
    return gate.locked;
  }

  isGateLocked(id: string): boolean {
    return this.gateMap.get(id)?.locked === true;
  }

  /** 寻找距离 (x, z) 最近的已有篱笆或木门端点，供拉墙首尾无缝吸附。 */
  findSnapEndpoint(x: number, z: number, maxDist = ENDPOINT_SNAP_RADIUS): { x: number; z: number } | null {
    let best: { x: number; z: number } | null = null;
    let bestDistSq = maxDist * maxDist;

    const consider = (ex: number, ez: number) => {
      const dSq = (ex - x) ** 2 + (ez - z) ** 2;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        best = { x: ex, z: ez };
      }
    };

    for (const f of this.fenceMap.values()) {
      consider(f.x1, f.z1);
      consider(f.x2, f.z2);
    }
    for (const g of this.gateMap.values()) {
      consider(g.x1, g.z1);
      consider(g.x2, g.z2);
    }
    return best;
  }

  /** 检查线段是否与已有篱笆或木门发生交叉或重叠（允许在端点共享拐角）。 */
  doesSegmentOverlapExisting(x1: number, z1: number, x2: number, z2: number): boolean {
    const checkLine = (ax: number, az: number, bx: number, bz: number): boolean => {
      if (segmentsIntersect2D(x1, z1, x2, z2, ax, az, bx, bz)) return true;
      // 检查中点是否几乎贴在已有线段上（同线重叠）
      const mx = (x1 + x2) * 0.5;
      const mz = (z1 + z2) * 0.5;
      if (pointToSegmentDistSq(mx, mz, ax, az, bx, bz) < 0.22 * 0.22) return true;
      const amx = (ax + bx) * 0.5;
      const amz = (az + bz) * 0.5;
      if (pointToSegmentDistSq(amx, amz, x1, z1, x2, z2) < 0.22 * 0.22) return true;
      return false;
    };

    for (const f of this.fenceMap.values()) {
      if (checkLine(f.x1, f.z1, f.x2, f.z2)) return true;
    }
    for (const g of this.gateMap.values()) {
      if (checkLine(g.x1, g.z1, g.x2, g.z2)) return true;
    }
    return false;
  }

  /**
   * 扫描所有篱笆端点对，寻找距离指针最近的合法小木门间隙（宽度 0.85m ~ 2.45m）。
   */
  findBestGateGap(cursorX: number, cursorZ: number, maxCursorDist = 2.15): GateGapCandidate | null {
    // 收集去重后的篱笆端点
    const endpoints: Array<{ x: number; z: number }> = [];
    const pushUnique = (x: number, z: number) => {
      for (const e of endpoints) {
        if ((e.x - x) ** 2 + (e.z - z) ** 2 < 0.18 * 0.18) return;
      }
      endpoints.push({ x, z });
    };
    for (const f of this.fenceMap.values()) {
      pushUnique(f.x1, f.z1);
      pushUnique(f.x2, f.z2);
    }
    if (endpoints.length < 2) return null;

    let best: GateGapCandidate | null = null;
    let bestScore = maxCursorDist;

    for (let i = 0; i < endpoints.length; i++) {
      for (let j = i + 1; j < endpoints.length; j++) {
        const a = endpoints[i];
        const b = endpoints[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const width = Math.hypot(dx, dz);
        if (width < GATE_MIN_WIDTH || width > GATE_MAX_WIDTH) continue;

        const midX = (a.x + b.x) * 0.5;
        const midZ = (a.z + b.z) * 0.5;
        const distToCursor = Math.hypot(midX - cursorX, midZ - cursorZ);
        if (distToCursor > bestScore) continue;

        if (!this.field.isInPlaceableZone(midX, midZ, { radius: 0.18, allowPath: true })) continue;

        // 检查是否已有木门占用此处
        let occupied = false;
        for (const g of this.gateMap.values()) {
          if (Math.hypot(g.midX - midX, g.midZ - midZ) < 0.55) {
            occupied = true;
            break;
          }
        }
        if (occupied) continue;

        // 检查该端点对之间是否已有篱笆穿过或重合
        if (this.doesSegmentOverlapExisting(a.x, a.z, b.x, b.z)) continue;

        bestScore = distToCursor;
        best = {
          x1: a.x,
          z1: a.z,
          x2: b.x,
          z2: b.z,
          width,
          midX,
          midZ,
          yaw: Math.atan2(-dz, dx),
        };
      }
    }

    return best;
  }

  /** 创建 RTS 拉墙木篱笆实时贴地预览器。 */
  createFencePreview(): FenceSegmentPreview {
    const group = new THREE.Group();
    group.name = 'FenceSegmentPreview';
    const postGeo = new THREE.CylinderGeometry(0.044, 0.06, 0.45, 6);
    postGeo.translate(0, 0.21, 0);
    const railGeo = new THREE.BoxGeometry(1, 0.056, 0.046);
    const mat = new THREE.MeshStandardMaterial({
      color: VALID_PREVIEW_COLOR,
      emissive: 0x3b7a2f,
      emissiveIntensity: 0.25,
      roughness: 0.65,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });

    const postPool: THREE.Mesh[] = [];
    const railPool: THREE.Mesh[] = [];

    const acquireMesh = (pool: THREE.Mesh[], idx: number, geo: THREE.BufferGeometry): THREE.Mesh => {
      while (pool.length <= idx) {
        const m = new THREE.Mesh(geo, mat);
        m.userData.skipAO = true;
        m.renderOrder = 7;
        group.add(m);
        pool.push(m);
      }
      const mesh = pool[idx];
      mesh.visible = true;
      return mesh;
    };

    const updateSegment = (x1: number, z1: number, x2: number, z2: number, valid: boolean) => {
      mat.color.setHex(valid ? VALID_PREVIEW_COLOR : INVALID_PREVIEW_COLOR);
      mat.emissive.setHex(valid ? 0x3b7a2f : 0x9c392b);

      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.08) {
        for (const m of postPool) m.visible = false;
        for (const m of railPool) m.visible = false;
        return;
      }

      const postCount = Math.max(2, Math.min(20, Math.round(len / FENCE_POST_SPACING) + 1));
      const pts: Array<{ x: number; y: number; z: number }> = [];
      for (let i = 0; i < postCount; i++) {
        const t = i / (postCount - 1);
        const px = x1 + dx * t;
        const pz = z1 + dz * t;
        const py = this.field.getGroundHeight(px, pz);
        pts.push({ x: px, y: py, z: pz });
        const post = acquireMesh(postPool, i, postGeo);
        post.position.set(px, py, pz);
      }
      for (let i = postCount; i < postPool.length; i++) postPool[i].visible = false;

      let railIdx = 0;
      const yaw = Math.atan2(-dz, dx);
      for (let i = 0; i < postCount - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        const pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
        for (const lift of [0.155, 0.305]) {
          const rail = acquireMesh(railPool, railIdx++, railGeo);
          rail.position.set((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 + lift, (a.z + b.z) * 0.5);
          rail.scale.set(segLen + 0.03, 1, 1);
          rail.rotation.order = 'YXZ';
          rail.rotation.set(0, yaw, pitch);
        }
      }
      for (let i = railIdx; i < railPool.length; i++) railPool[i].visible = false;
    };

    const setVisible = (visible: boolean) => {
      group.visible = visible;
    };

    const dispose = () => {
      postGeo.dispose();
      railGeo.dispose();
      mat.dispose();
    };

    return { group, updateSegment, setVisible, dispose };
  }

  /** 创建双端点自适应小木门吸附预览器。 */
  createGatePreview(): FenceGatePreview {
    const group = new THREE.Group();
    group.name = 'FenceGatePreview';
    const postGeo = new THREE.CylinderGeometry(0.056, 0.072, 0.56, 8);
    postGeo.translate(0, 0.27, 0);
    const barGeo = new THREE.BoxGeometry(1, 0.055, 0.048);
    const picketGeo = new THREE.BoxGeometry(0.042, 0.35, 0.04);

    const mat = new THREE.MeshStandardMaterial({
      color: VALID_PREVIEW_COLOR,
      emissive: 0x3b7a2f,
      emissiveIntensity: 0.28,
      roughness: 0.6,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });

    const postL = new THREE.Mesh(postGeo, mat);
    const postR = new THREE.Mesh(postGeo, mat);
    const barBot = new THREE.Mesh(barGeo, mat);
    const barTop = new THREE.Mesh(barGeo, mat);
    group.add(postL, postR, barBot, barTop);
    const pickets: THREE.Mesh[] = [];
    setSkipAO(group);

    const updateCandidate = (candidate: GateGapCandidate | null, valid: boolean) => {
      if (!candidate) {
        group.visible = false;
        return;
      }
      group.visible = true;
      mat.color.setHex(valid ? VALID_PREVIEW_COLOR : INVALID_PREVIEW_COLOR);
      mat.emissive.setHex(valid ? 0x3b7a2f : 0x9c392b);

      const y1 = this.field.getGroundHeight(candidate.x1, candidate.z1);
      const y2 = this.field.getGroundHeight(candidate.x2, candidate.z2);
      const midY = this.field.getGroundHeight(candidate.midX, candidate.midZ);
      group.position.set(candidate.midX, midY, candidate.midZ);
      group.rotation.y = candidate.yaw;

      const halfW = candidate.width * 0.5;
      postL.position.set(-halfW, y1 - midY, 0);
      postR.position.set(halfW, y2 - midY, 0);

      const innerW = Math.max(0.45, candidate.width - 0.16);
      barBot.scale.set(innerW, 1, 1);
      barBot.position.set(0, 0.14, 0);
      barTop.scale.set(innerW, 1, 1);
      barTop.position.set(0, 0.35, 0);

      const picketCount = Math.max(4, Math.min(14, Math.round(innerW / 0.16) + 1));
      for (let i = 0; i < picketCount; i++) {
        while (pickets.length <= i) {
          const p = new THREE.Mesh(picketGeo, mat);
          p.userData.skipAO = true;
          p.renderOrder = 7;
          group.add(p);
          pickets.push(p);
        }
        const t = i / (picketCount - 1) - 0.5;
        pickets[i].visible = true;
        pickets[i].position.set(t * (innerW - 0.06), 0.25, 0);
      }
      for (let i = picketCount; i < pickets.length; i++) pickets[i].visible = false;
    };

    const setVisible = (visible: boolean) => {
      group.visible = visible;
    };

    const dispose = () => {
      postGeo.dispose();
      barGeo.dispose();
      picketGeo.dispose();
      mat.dispose();
    };

    return { group, updateCandidate, setVisible, dispose };
  }

  /** 返回木篱笆、门柱与已上锁门洞的碰撞体。 */
  getSolidObstacles(): ObstacleShape[] {
    const result: ObstacleShape[] = [];
    for (const f of this.fenceMap.values()) result.push(f.obstacle);
    for (const g of this.gateMap.values()) {
      result.push(...g.obstacles);
      if (g.locked) result.push(g.closedObstacle);
    }
    return result;
  }

  getAllHitMeshes(): THREE.Object3D[] {
    const meshes: THREE.Object3D[] = [];
    for (const f of this.fenceMap.values()) meshes.push(...f.hitMeshes);
    for (const g of this.gateMap.values()) meshes.push(...g.hitMeshes);
    return meshes;
  }

  getEntityById(id: string): FenceEntityHandle | null {
    return this.fenceMap.get(id) ?? this.gateMap.get(id) ?? null;
  }

  getEntityAnchor(id: string): { x: number; y: number; z: number } | null {
    const entity = this.getEntityById(id);
    if (!entity) return null;
    const y = this.field.getGroundHeight(entity.midX, entity.midZ) + entity.toolbarHeight;
    return { x: entity.midX, y, z: entity.midZ };
  }

  removeEntity(id: string): { kind: FenceEntityKind; type: 'wooden_fence' | 'wooden_gate' } | null {
    const fence = this.fenceMap.get(id);
    if (fence) {
      this.group.remove(fence.root);
      for (const g of fence.geometries) g.dispose();
      this.fenceMap.delete(id);
      return { kind: 'fence', type: 'wooden_fence' };
    }
    const gate = this.gateMap.get(id);
    if (gate) {
      this.group.remove(gate.root);
      for (const g of gate.geometries) g.dispose();
      this.gateMap.delete(id);
      return { kind: 'gate', type: 'wooden_gate' };
    }
    return null;
  }

  getCount(): number {
    return this.fenceMap.size + this.gateMap.size;
  }

  getSnapshot(): { fences: SavedFenceSegment[]; gates: SavedFenceGate[] } {
    const fences: SavedFenceSegment[] = [];
    for (const f of this.fenceMap.values()) {
      fences.push({
        id: f.id,
        x1: Number(f.x1.toFixed(3)),
        z1: Number(f.z1.toFixed(3)),
        x2: Number(f.x2.toFixed(3)),
        z2: Number(f.z2.toFixed(3)),
        seed: f.seed,
      });
    }
    const gates: SavedFenceGate[] = [];
    for (const g of this.gateMap.values()) {
      gates.push({
        id: g.id,
        x1: Number(g.x1.toFixed(3)),
        z1: Number(g.z1.toFixed(3)),
        x2: Number(g.x2.toFixed(3)),
        z2: Number(g.z2.toFixed(3)),
        seed: g.seed,
        locked: g.locked || undefined,
      });
    }
    return { fences, gates };
  }

  update(
    dt: number,
    _elapsed: number,
    sheepPositions: ReadonlyArray<{ x: number; z: number }> = [],
  ): void {
    const clampedDt = Math.min(dt, 0.05);

    // 1. 篱笆逐节 Tactile Snap 弹簧落锁
    for (const f of this.fenceMap.values()) {
      for (const piece of f.pieces) {
        if (piece.settled) continue;
        piece.elapsed += clampedDt;
        if (piece.elapsed < piece.delay) continue;
        piece.spring.setTarget(1);
        const s = Math.max(0.04, piece.spring.step(clampedDt));
        piece.group.scale.set(s, s, s);
        if (Math.abs(1 - s) < 0.002 && Math.abs(piece.spring.velocity) < 0.01) {
          piece.group.scale.set(1, 1, 1);
          piece.settled = true;
        }
      }
    }

    // 2. 小木门入场弹簧 + 小羊穿行动态推门
    for (const g of this.gateMap.values()) {
      if (!g.entrySettled) {
        const s = Math.max(0.08, g.entrySpring.step(clampedDt));
        g.root.scale.set(s, s, s);
        if (Math.abs(1 - s) < 0.002 && Math.abs(g.entrySpring.velocity) < 0.01) {
          g.root.scale.set(1, 1, 1);
          g.entrySettled = true;
        }
      }

      let targetSwing = 0;
      if (!g.locked) {
        // 检测门洞附近是否有小羊经过
        const nx = Math.sin(g.yaw);
        const nz = Math.cos(g.yaw);
        let nearestDistSq = 1.22 * 1.22;
        let nearestSide = 0;

        for (const s of sheepPositions) {
          const dx = s.x - g.midX;
          const dz = s.z - g.midZ;
          const dSq = dx * dx + dz * dz;
          if (dSq < nearestDistSq) {
            nearestDistSq = dSq;
            // 羊在 +Z 法线侧时向 -Z 推开（正角），反之向 +Z 推开（负角）
            nearestSide = dx * nx + dz * nz >= 0 ? 1 : -1;
          }
        }

        if (nearestSide !== 0) {
          targetSwing = nearestSide * 1.18;
        } else if (g.manualPulseTimer > 0) {
          g.manualPulseTimer = Math.max(0, g.manualPulseTimer - clampedDt);
          targetSwing = g.manualPulseDir * 1.12;
        }
      }

      g.swingSpring.setTarget(targetSwing);
      const angle = g.swingSpring.step(clampedDt);
      g.leafA.rotation.y = angle;
      if (g.leafB) {
        g.leafB.rotation.y = -angle;
      }
    }
  }

  dispose(): void {
    for (const f of this.fenceMap.values()) {
      this.group.remove(f.root);
      for (const g of f.geometries) g.dispose();
    }
    for (const g of this.gateMap.values()) {
      this.group.remove(g.root);
      for (const geo of g.geometries) geo.dispose();
    }
    this.fenceMap.clear();
    this.gateMap.clear();
    this.hingeMat.dispose();
    this.lockMat.dispose();
  }
}

function sampleRoadZ(field: DioramaField, x: number): number {
  let bestZ = 0;
  let bestDist = Infinity;
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const z = -10 + (18 * i) / steps;
    const d = field.getPathDistance(x, z);
    if (d < bestDist) {
      bestDist = d;
      bestZ = z;
    }
  }
  // 局部细化
  for (let i = -4; i <= 4; i++) {
    const z = bestZ + i * 0.08;
    const d = field.getPathDistance(x, z);
    if (d < bestDist) {
      bestDist = d;
      bestZ = z;
    }
  }
  return bestZ;
}

/**
 * 生成地形自带的 3 段原生路边木篱笆（完全实体化，可吸附端点续接、可连接自适应小木门、可轻点收回）。
 */
export function createDefaultWorldFences(field: DioramaField): SavedFenceSegment[] {
  const specs: ReadonlyArray<{ id: string; startX: number; side: 1 | -1 }> = [
    { id: 'native-fence-west', startX: -7.2, side: 1 },
    { id: 'native-fence-south', startX: 2.4, side: 1 },
    { id: 'native-fence-east', startX: 5.8, side: -1 },
  ];
  return specs.map(({ id, startX, side }) => {
    const x1 = startX;
    const x2 = startX + 0.49 * 3;
    const z1 = sampleRoadZ(field, x1) + side * 0.68;
    const z2 = sampleRoadZ(field, x2) + side * 0.68;
    return {
      id,
      x1: Number(x1.toFixed(3)),
      z1: Number(z1.toFixed(3)),
      x2: Number(x2.toFixed(3)),
      z2: Number(z2.toFixed(3)),
      seed: deriveDecorationSeed(id),
    };
  });
}
