import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';

export type ExpansionStage = 1 | 2 | 3;

export const MAX_FARMLAND_PLOTS = 48;

export interface FarmlandFieldSlot {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  yaw: number;
  growth: number;
  activeAlpha: number;
}

export interface FarmlandUniformData {
  /** (cx, cz, halfW, halfD) */
  rects: THREE.IUniform<THREE.Vector4[]>;
  /** (cosYaw, sinYaw, growth, activeAlpha) */
  meta: THREE.IUniform<THREE.Vector4[]>;
  count: THREE.IUniform<number>;
}

/** 统一动态耕地有机圆角遮罩 GLSL（供地形暖土与草海自动退让共用，与 CPU 侧完全一致）。 */
export const FARMLAND_MASK_GLSL = /* glsl */ `
  uniform vec4 uFarmlandRects[${MAX_FARMLAND_PLOTS}];
  uniform vec4 uFarmlandMeta[${MAX_FARMLAND_PLOTS}];
  uniform int uFarmlandCount;

  float evalFarmlandPlotMask(vec2 p, vec4 rect, vec4 meta, out float localX) {
    vec2 d = p - rect.xy;
    float lx = d.x * meta.x + d.y * meta.y;
    float lz = -d.x * meta.y + d.y * meta.x;
    localX = lx;
    float cornerR = min(rect.z, rect.w) * 0.42;
    vec2 q = abs(vec2(lx, lz)) - max(rect.zw - vec2(cornerR), vec2(0.05));
    float sdf = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - cornerR;
    float warp = 0.11 * sin(1.5 * p.x + 0.8 * p.y) + 0.08 * sin(1.8 * p.y - 1.2 * p.x);
    return (1.0 - smoothstep(-0.22, 0.28, sdf + warp)) * meta.w;
  }

  float evalFarmlandMask(vec2 p, out float outGrowth, out float outLocalX) {
    float bestMask = 0.0;
    outGrowth = 1.0;
    outLocalX = p.x;
    for (int i = 0; i < ${MAX_FARMLAND_PLOTS}; i++) {
      if (i >= uFarmlandCount) break;
      vec4 meta = uFarmlandMeta[i];
      if (meta.w <= 0.002) continue;
      vec4 rect = uFarmlandRects[i];
      float bound = max(rect.z, rect.w) + 0.55;
      if (abs(p.x - rect.x) > bound || abs(p.y - rect.y) > bound) continue;
      float lx = 0.0;
      float m = evalFarmlandPlotMask(p, rect, meta, lx);
      if (m > bestMask) {
        bestMask = m;
        outGrowth = meta.z;
        outLocalX = lx;
      }
    }
    return bestMask;
  }
`;

export interface WaterLighting {
  sunDirection?: THREE.Vector3;
  skyColor?: THREE.ColorRepresentation;
  sunGlint?: THREE.ColorRepresentation;
  deepBlue?: THREE.ColorRepresentation;
  shallowBlue?: THREE.ColorRepresentation;
}

export type BiomeType = 'meadow' | 'stream' | 'path' | 'wheat' | 'hedge' | 'outside';

export interface PlaceableZoneOptions {
  /** 物件占地半径（默认 0.35） */
  radius?: number;
  /** 是否允许落在麦田核心区内（默认 false） */
  allowWheat?: boolean;
  /** 是否允许落在泥土小路上（默认 false） */
  allowPath?: boolean;
  /** 是否按完整全岛边界判定（供初始静态布景使用，默认 false 即按当前扩张阶段判定） */
  useFullIsland?: boolean;
}

/** Coordinates and margins are in diorama-local units, with north at negative Z. */
export interface DioramaField {
  readonly boundsRadius: number;
  readonly streamHalfWidth: number;
  readonly waterLevel: number;
  readonly expansionProgress: number;
  getIslandMask(x: number, z: number): number;
  isInsidePasture(x: number, z: number, margin?: number): boolean;
  /** 不受当前扩张阶段裁剪的原始全岛边界检测，供静态地形初始化使用。 */
  isInsideFullIsland(x: number, z: number, margin?: number): boolean;
  /** 全场景统一的可放置/可生长安全区判定（自动内缩避开羽化边缘、小溪湿岸、小路与麦田）。 */
  isInPlaceableZone(x: number, z: number, options?: PlaceableZoneOptions): boolean;
  getStageMask(x: number, z: number): number;
  getGroundHeight(x: number, z: number): number;
  getStreamCenterX(z: number): number;
  getStreamDistance(x: number, z: number): number;
  getPathDistance(x: number, z: number): number;
  getWheatMask(x: number, z: number): number;
  /** 仅计算已成熟（growth >= 0.65）动态耕地的遮罩，供小羊 wheat 生态浸润使用。 */
  getMatureWheatMask(x: number, z: number): number;
  getHedgeMask(x: number, z: number): number;
  getBiomeAt(x: number, z: number): BiomeType;
}

const GRID_WIDTH = 44;
const GRID_DEPTH = 38;
const X_SEGMENTS = 242;
const Z_SEGMENTS = 209;
const ROW_SIZE = X_SEGMENTS + 1;
const FEATHER = 0.72;
const PLACEABLE_EDGE_MARGIN = 0.96;
const STREAM_HALF_WIDTH = 0.65;
const WATER_LEVEL = -0.02;
const PATH_CORE = 0.25;
const PATH_EDGE = 0.46;
const PATH_BOUNDARY = (PATH_CORE + PATH_EDGE) / 2;
const DEFAULT_PAPER = 0xf7f4ec;
const MAX_CLOUD_SHADOWS = 6;

const ISLAND = 0;
const STREAM = 1;
const WIDTH = 2;
const PATH = 3;
const DRY_FARMABLE = 0;
const HEDGE = 1;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

// 1 : 1 : 2 左右对称平衡大牧场轮廓（紧凑饱满非长条）：
// 溪东右侧（总 2 份）= 1 阶中央大草甸（1 份）+ 2 阶中南草坡与东南麦田谷地（1 份）；
// 溪西左侧（2 份）= 3 阶宽阔连绵的樱花丘陵与西南花谷，与右侧正好 1 : 1 相当。
const ISLAND_LEAVES = [
  [2.4, -2.8, 6.4, 5.6, 0.08],      // 1 阶：中央大草甸（1 份，溪东北半）
  [7.6, -5.6, 3.6, 3.0, -0.30],     // 东北：通往村庄的小路坡
  [4.4, 4.4, 6.2, 5.4, -0.08],      // 2 阶：东南金黄麦田谷地（1 份，溪东南半）
  [0.0, 4.6, 5.0, 4.8, 0.05],       // 2 阶：中南连贯草坡（无缝衔接溪东岸）
  [-11.2, -3.2, 7.2, 6.2, -0.14],   // 3 阶：西北樱花主丘陵（溪西北半）
  [-10.6, 3.8, 7.0, 5.8, 0.14],     // 3 阶：西南樱花花谷（溪西南半，与西北合为 2 份）
  [-6.4, 0.4, 4.2, 5.6, 0.02],      // 3 阶：西岸桥头过渡草坡（饱满粘合南北）
  [-3.2, 0.4, 4.6, 5.4, 0.0],       // 中央桥头内部粘合瓣（垫厚溪畔两岸交汇鞍部，消除内部空气墙）
].map(([x, z, rx, rz, angle]) => ({ x, z, rx, rz, cos: Math.cos(angle), sin: Math.sin(angle) }));

function islandDistance(x: number, z: number): number {
  let distance = -Infinity;
  const blend = 1.24;
  for (const leaf of ISLAND_LEAVES) {
    const dx = x - leaf.x;
    const dz = z - leaf.z;
    const u = (dx * leaf.cos + dz * leaf.sin) / leaf.rx;
    const v = (-dx * leaf.sin + dz * leaf.cos) / leaf.rz;
    const lobe = (1 - Math.hypot(u, v)) * Math.min(leaf.rx, leaf.rz);
    const overlap = Math.max(blend - Math.abs(distance - lobe), 0) / blend;
    distance = Math.max(distance, lobe) + overlap * overlap * blend * 0.25;
  }
  return distance + 0.32 * Math.sin(0.67 * x + 0.84 * z)
    + 0.19 * Math.cos(1.13 * x - 0.56 * z) + 0.1 * Math.sin(1.8 * x + 1.31 * z);
}

function streamCenter(z: number): number {
  // 蜿蜒小溪位于 1 阶大草甸西缘与 3 阶西岸樱花丘陵之间（x ≈ -4.25），1/2 阶不露溪不露桥。
  return -4.25 + 0.85 * Math.sin(0.46 * z + 0.36) + 0.20 * Math.sin(0.92 * z - 0.6) + 0.05 * z;
}

function streamWidth(z: number): number {
  return STREAM_HALF_WIDTH + 0.045 * Math.sin(0.73 * z - 0.4) + 0.025 * Math.sin(1.43 * z + 0.9);
}

function pathOffset(x: number, z: number): number {
  // 泥土小路在 1 阶大草甸下边缘（z ≈ 2.45）舒缓横向穿过；
  // 东段向东北拐往村庄路牌；西段跨过小木桥后向西北伸入樱花树林入口（x = -8.6）即圆润终止，
  // 留出整片开阔连贯的西南大草坪空地。
  const westEndX = -8.6;
  const evalCenterAndSlope = (px: number): { center: number; slope: number } => {
    const westCurve = -3.1 * (1 - smoothstep(px, westEndX, -2.0));
    const neTurn = smoothstep(px, 6.6, 11.8);
    const center = 2.45 + westCurve + 0.26 * Math.sin(0.28 * px + 0.45) - 6.6 * neTurn;
    const westFrac = clamp((px - westEndX) / (-2.0 - westEndX), 0, 1);
    const westSlope = 3.1 * (6 * westFrac * (1 - westFrac) / (-2.0 - westEndX));
    const neFrac = clamp((px - 6.6) / 5.2, 0, 1);
    const neSlope = -6.6 * (6 * neFrac * (1 - neFrac) / 5.2);
    const slope = westSlope + 0.26 * 0.28 * Math.cos(0.28 * px + 0.45) + neSlope;
    return { center, slope };
  };

  if (x < westEndX) {
    // 过终点后平滑过渡为到圆弧端点的欧氏距离，让泥土小路在樱花林口自然圆润收尾。
    const { center: endZ } = evalCenterAndSlope(westEndX);
    const d = Math.hypot(x - westEndX, z - endZ);
    return z >= endZ ? d : -d;
  }

  const { center, slope } = evalCenterAndSlope(x);
  return (z - center) / Math.hypot(1, slope);
}

function evalFarmlandPlotMaskCpu(x: number, z: number, slot: FarmlandFieldSlot): number {
  if (slot.activeAlpha <= 0.002) return 0;
  const dx = x - slot.x;
  const dz = z - slot.z;
  const cos = Math.cos(slot.yaw);
  const sin = Math.sin(slot.yaw);
  const lx = dx * cos + dz * sin;
  const lz = -dx * sin + dz * cos;
  const cornerR = Math.min(slot.halfWidth, slot.halfDepth) * 0.42;
  const qx = Math.abs(lx) - Math.max(slot.halfWidth - cornerR, 0.05);
  const qz = Math.abs(lz) - Math.max(slot.halfDepth - cornerR, 0.05);
  const sdf = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - cornerR;
  const warp = 0.11 * Math.sin(1.5 * x + 0.8 * z) + 0.08 * Math.sin(1.8 * z - 1.2 * x);
  return (1 - smoothstep(sdf + warp, -0.22, 0.28)) * slot.activeAlpha;
}

function hedgeWeight(x: number, z: number, edge: number): number {
  const north = (1 - smoothstep(z, -6.2, -4.4)) * smoothstep(x, -0.5, 3.0);
  const east = smoothstep(x, 9.5, 12.2) * (1 - smoothstep(z, 1.2, 5.2));
  const pockets = 0.82 + 0.18 * Math.sin(0.75 * x + 1.12 * z);
  return Math.max(north, east) * pockets * smoothstep(edge, 0.18, 0.95)
    * (1 - smoothstep(edge, 1.5, 3.0));
}

function groundHeight(x: number, z: number, edge: number, channel: number, path: number): number {
  const cherryHill = Math.exp(-(((x + 11.4) / 5.4) ** 2 + ((z + 3.8) / 4.4) ** 2));
  const neHill = Math.exp(-(((x - 5.2) / 4.2) ** 2 + ((z + 4.4) / 3.2) ** 2));
  const seValley = Math.exp(-(((x - 4.8) / 4.8) ** 2 + ((z - 4.4) / 3.8) ** 2));
  const westBankHill = Math.exp(-(((x + 10.2) / 5.2) ** 2 + ((z - 4.2) / 4.2) ** 2));
  const grass = 0.19 + 0.48 * cherryHill + 0.34 * neHill + 0.20 * seValley + 0.32 * westBankHill
    + 0.045 * Math.sin(x * 0.56 + z * 0.42) + 0.032 * Math.cos(z * 0.84 - x * 0.26);
  const ford = 1 - smoothstep(path, 0.17, 0.58);
  const bed = WATER_LEVEL - (0.16 - 0.085 * ford) * (1 - smoothstep(channel, 0.15, 1));
  const bank = smoothstep(channel, 1, 1.63);
  return lerp(bed, grass - 0.028 * ford, bank) * smoothstep(edge, -0.52, 0.96);
}

// The same small-integer lattice hash and brush curve are used in GLSL below.
function noiseHash(x: number, z: number): number {
  const n = ((x * 37 + z * 109) % 251 + 251) % 251;
  return ((n * n * 13 + n * 47) % 251) / 250;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothstep(x - ix, 0, 1);
  const fz = smoothstep(z - iz, 0, 1);
  return lerp(
    lerp(noiseHash(ix, iz), noiseHash(ix + 1, iz), fx),
    lerp(noiseHash(ix, iz + 1), noiseHash(ix + 1, iz + 1), fx),
    fz,
  );
}

function brushMask(edge: number, x: number, z: number): number {
  const base = smoothstep(edge, -FEATHER, FEATHER);
  if (base === 0 || base === 1) return base;
  const grain = 0.62 * valueNoise(x * 17 + 8, z * 29)
    + 0.38 * valueNoise(x * 4.3, z * 6.2 - 3) - 0.5;
  return clamp(base + grain * 1.65 * base * (1 - base), 0, 1);
}

function ellipseLobe(x: number, z: number, cx: number, cz: number, rx: number, rz: number): number {
  const u = (x - cx) / rx;
  const v = (z - cz) / rz;
  return (1 - Math.hypot(u, v)) * Math.min(rx, rz);
}

function smoothUnion(a: number, b: number, k = 1.15): number {
  const overlap = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + overlap * overlap * k * 0.25;
}

/**
 * 四象限定向单侧 3 阶扩张包络（CPU/GLSL 完全一致）：
 * - Stage 1（完整中央大草甸，泥土小路贴下边缘，无桥，东北村口留待后续任务开启）
 * - Stage 1 → 2（仅向东南单侧开放，解锁东南麦田大谷地，面积翻倍，仍无桥）
 * - Stage 2 → 3（开跨溪小木桥 + 仅向西北单侧开放樱花丘陵，总面积 3 倍+；西南自然留白）
 */
export function evaluateStageEnvelope(x: number, z: number, progress: number): number {
  if (progress >= 2.999) return 100;
  const p = clamp(progress, 1, 3);
  // Stage 1（1 份）：溪东北半中央大草甸，下边缘紧贴小路，西缘止于小溪东岸
  let env = ellipseLobe(x, z, 2.4, -2.8, 6.2, 5.4);

  // Stage 1 → 2（+1 份）：沿小路南侧紧凑展开中南草坡与东南麦田谷地，西缘止于小溪东岸
  const tSE = smoothstep(p, 1.0, 2.0);
  if (tSE > 0.001) {
    const seLeaf = ellipseLobe(x, z, lerp(4.0, 3.6, tSE), lerp(1.8, 4.4, tSE), lerp(1.4, 7.2, tSE), lerp(1.2, 5.6, tSE));
    env = smoothUnion(env, seLeaf, 1.45);
  }

  // Stage 2 → 3（+2 份，总比例 1 : 1 : 2）：修桥渡溪展开与右侧等大的宽阔樱花丘陵与西南花谷
  const tNW = smoothstep(p, 2.0, 3.0);
  if (tNW > 0.001) {
    const nwLeaf = ellipseLobe(x, z, lerp(-3.6, -11.2, tNW), lerp(0.2, 0.2, tNW), lerp(1.8, 11.8, tNW), lerp(1.6, 10.6, tNW));
    env = smoothUnion(env, nwLeaf, 1.55);
  }

  const wave = 0.24 * Math.sin(0.56 * x + 0.52 * z)
    + 0.14 * Math.cos(0.96 * x - 0.68 * z);
  return env + wave;
}

export const STAGE_ENVELOPE_GLSL = /* glsl */ `
  float stageEllipseLobe(vec2 p, vec2 c, vec2 r) {
    vec2 q = (p - c) / r;
    return (1.0 - length(q)) * min(r.x, r.y);
  }
  float stageSmoothUnion(float a, float b, float k) {
    float overlap = max(k - abs(a - b), 0.0) / k;
    return max(a, b) + overlap * overlap * k * 0.25;
  }
  float dioramaStageEnvelope(vec2 p, float progress) {
    if (progress >= 2.999) return 100.0;
    float pr = clamp(progress, 1.0, 3.0);
    float env = stageEllipseLobe(p, vec2(2.4, -2.8), vec2(6.2, 5.4));

    float tSE = smoothstep(1.0, 2.0, pr);
    if (tSE > 0.001) {
      vec2 seC = mix(vec2(4.0, 1.8), vec2(3.6, 4.4), tSE);
      vec2 seR = mix(vec2(1.4, 1.2), vec2(7.2, 5.6), tSE);
      env = stageSmoothUnion(env, stageEllipseLobe(p, seC, seR), 1.45);
    }

    float tNW = smoothstep(2.0, 3.0, pr);
    if (tNW > 0.001) {
      vec2 nwC = mix(vec2(-3.6, 0.2), vec2(-11.2, 0.2), tNW);
      vec2 nwR = mix(vec2(1.8, 1.6), vec2(11.8, 10.6), tNW);
      env = stageSmoothUnion(env, stageEllipseLobe(p, nwC, nwR), 1.55);
    }

    float wave = 0.24 * sin(0.56 * p.x + 0.52 * p.y)
      + 0.14 * cos(0.96 * p.x - 0.68 * p.y);
    return env + wave;
  }

  float stageFogHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float stageFogNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(stageFogHash(i), stageFogHash(i + vec2(1.0, 0.0)), f.x),
      mix(stageFogHash(i + vec2(0.0, 1.0)), stageFogHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }
  float stageFogFbm(vec2 p) {
    float v = 0.56 * stageFogNoise(p);
    v += 0.28 * stageFogNoise(p * 2.07 + vec2(13.4, 7.9));
    v += 0.16 * stageFogNoise(p * 4.19 + vec2(27.1, 19.3));
    return v;
  }
  /** 连续 3D 体积战争迷雾因子 [0..1]：无平面切片，草地/树干/树冠/水面像素级同步入雾。 */
  float dioramaStageFogFactor(vec3 worldPos, float progress, float time) {
    if (progress >= 2.995) return 0.0;
    float env = dioramaStageEnvelope(worldPos.xz, progress);
    vec2 wind = vec2(time * 0.15, time * 0.065);
    float n1 = stageFogFbm(worldPos.xz * 0.42 - wind + vec2(worldPos.y * 0.22, -worldPos.y * 0.17));
    float n2 = stageFogFbm(worldPos.xz * 0.92 - wind * 1.35 + vec2(9.2, 4.7));
    float mistWarp = (n1 * 0.68 + n2 * 0.32 - 0.5) * 1.18;
    // 前沿贴地处雾气先漫过草脚与树根，一旦进入未开放区雾墙立刻吞没整棵大树不露树梢
    float heightLift = max(worldPos.y, 0.0) * 0.34 * smoothstep(0.08, 1.25, env);
    float fogDepth = -(env - 0.35) + mistWarp - heightLift;
    float ramp = smoothstep(-0.55, 1.45, fogDepth);
    float volumetric = 1.0 - exp(-ramp * ramp * 5.8);
    float stageActive = 1.0 - smoothstep(2.76, 2.995, progress);
    return clamp(volumetric * stageActive, 0.0, 1.0);
  }
`;

class SampledDioramaField implements DioramaField {
  readonly streamHalfWidth = STREAM_HALF_WIDTH;
  readonly waterLevel = WATER_LEVEL;
  private _expansionProgress = 3;
  private farmlandSlots: FarmlandFieldSlot[] = [];

  constructor(
    readonly boundsRadius: number,
    private readonly positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    private readonly shapes: THREE.BufferAttribute,
    private readonly biomes: THREE.BufferAttribute,
  ) {}

  setFarmlandSlots(slots: ReadonlyArray<FarmlandFieldSlot>): void {
    this.farmlandSlots = slots.slice(0, MAX_FARMLAND_PLOTS).map((s) => ({ ...s }));
  }

  get expansionProgress(): number {
    return this._expansionProgress;
  }

  setExpansionProgress(progress: number): void {
    this._expansionProgress = clamp(progress, 1, 3);
  }

  private effectiveEdge(x: number, z: number): number {
    const raw = this.sample(this.shapes, ISLAND, x, z) ?? -Infinity;
    if (this._expansionProgress >= 2.999) return raw;
    return Math.min(raw, evaluateStageEnvelope(x, z, this._expansionProgress));
  }

  getIslandMask(x: number, z: number): number {
    return brushMask(this.effectiveEdge(x, z), x, z);
  }

  isInsidePasture(x: number, z: number, margin = 0): boolean {
    return this.effectiveEdge(x, z) >= margin;
  }

  isInsideFullIsland(x: number, z: number, margin = 0): boolean {
    return (this.sample(this.shapes, ISLAND, x, z) ?? -Infinity) >= margin;
  }

  isInPlaceableZone(x: number, z: number, options: PlaceableZoneOptions = {}): boolean {
    const radius = Math.max(0, options.radius ?? 0.35);
    const edgeMargin = PLACEABLE_EDGE_MARGIN + radius * 0.42;
    const inside = options.useFullIsland
      ? this.isInsideFullIsland(x, z, edgeMargin)
      : this.isInsidePasture(x, z, edgeMargin);
    if (!inside) return false;
    if (this.getGroundHeight(x, z) <= this.waterLevel + 0.06) return false;
    if (this.getStreamDistance(x, z) <= this.streamHalfWidth + 0.48 + radius * 0.35) return false;
    if (!options.allowPath && this.getPathDistance(x, z) <= 0.46 + radius * 0.32) return false;
    if (!options.allowWheat && this.getWheatMask(x, z) > 0.22) return false;
    return true;
  }

  getStageMask(x: number, z: number): number {
    if (this._expansionProgress >= 2.999) return 1;
    const env = evaluateStageEnvelope(x, z, this._expansionProgress);
    return smoothstep(env, -0.32, 0.38);
  }

  getGroundHeight(x: number, z: number): number {
    return this.sample(this.positions, 1, x, z) ?? 0;
  }

  getStreamCenterX(z: number): number {
    return -(this.sample(this.shapes, STREAM, 0, z) ?? -streamCenter(z));
  }

  getStreamDistance(x: number, z: number): number {
    return Math.abs(this.sample(this.shapes, STREAM, x, z) ?? x - this.getStreamCenterX(z));
  }

  getPathDistance(x: number, z: number): number {
    return Math.abs(this.sample(this.shapes, PATH, x, z) ?? pathOffset(x, z));
  }

  getWheatMask(x: number, z: number): number {
    if (this.farmlandSlots.length === 0) return 0;
    const dry = this.sample(this.biomes, DRY_FARMABLE, x, z) ?? 0;
    if (dry <= 0.001) return 0;
    let best = 0;
    for (const slot of this.farmlandSlots) {
      const m = evalFarmlandPlotMaskCpu(x, z, slot);
      if (m > best) best = m;
    }
    return best * dry;
  }

  getMatureWheatMask(x: number, z: number): number {
    if (this.farmlandSlots.length === 0) return 0;
    const dry = this.sample(this.biomes, DRY_FARMABLE, x, z) ?? 0;
    if (dry <= 0.001) return 0;
    let best = 0;
    for (const slot of this.farmlandSlots) {
      if (slot.growth < 0.65) continue;
      const m = evalFarmlandPlotMaskCpu(x, z, slot);
      if (m > best) best = m;
    }
    return best * dry;
  }

  getHedgeMask(x: number, z: number): number {
    return this.sample(this.biomes, HEDGE, x, z) ?? 0;
  }

  getBiomeAt(x: number, z: number): BiomeType {
    if (!this.isInsidePasture(x, z)) return 'outside';
    const localWidth = this.sample(this.shapes, WIDTH, x, z) ?? STREAM_HALF_WIDTH;
    if (this.getStreamDistance(x, z) < localWidth) return 'stream';
    if (this.getPathDistance(x, z) < PATH_BOUNDARY) return 'path';
    if (this.getMatureWheatMask(x, z) >= 0.45) return 'wheat';
    if (this.getHedgeMask(x, z) >= 0.5) return 'hedge';
    return 'meadow';
  }

  private sample(
    attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    channel: number,
    x: number,
    z: number,
  ): number | undefined {
    const gridX = (x / GRID_WIDTH + 0.5) * X_SEGMENTS;
    const gridZ = (z / GRID_DEPTH + 0.5) * Z_SEGMENTS;
    if (!(gridX >= 0 && gridX <= X_SEGMENTS && gridZ >= 0 && gridZ <= Z_SEGMENTS)) return undefined;

    const col = Math.min(Math.floor(gridX), X_SEGMENTS - 1);
    const row = Math.min(Math.floor(gridZ), Z_SEGMENTS - 1);
    const u = gridX - col;
    const v = gridZ - row;
    const a = row * ROW_SIZE + col;
    const b = a + ROW_SIZE;
    const d = a + 1;
    const left = attribute.getComponent(b, channel);
    const right = attribute.getComponent(d, channel);
    // PlaneGeometry uses the b–d diagonal. Match its barycentric weights on each side.
    if (u + v <= 1) {
      return (1 - u - v) * attribute.getComponent(a, channel) + v * left + u * right;
    }
    return (1 - u) * left + (u + v - 1) * attribute.getComponent(b + 1, channel) + (1 - v) * right;
  }
}

function buildTerrain(): { geometry: THREE.PlaneGeometry; field: DioramaField } {
  const geometry = new THREE.PlaneGeometry(GRID_WIDTH, GRID_DEPTH, X_SEGMENTS, Z_SEGMENTS);
  geometry.rotateX(-Math.PI / 2);
  const positions = geometry.getAttribute('position');
  const shapes = new THREE.Float32BufferAttribute(positions.count * 4, 4);
  const biomes = new THREE.Float32BufferAttribute(positions.count * 2, 2);
  let radius = 0;

  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    const edge = islandDistance(x, z);
    const offset = x - streamCenter(z);
    const width = streamWidth(z);
    const channel = Math.abs(offset) / width;
    const path = pathOffset(x, z);
    const pathClearance = smoothstep(Math.abs(path), PATH_CORE, PATH_EDGE + 0.15);
    const dryGround = smoothstep(channel, 1.02, 1.62);
    const dryFarmable = smoothstep(edge, 0.08, 0.85) * pathClearance * dryGround;
    const hedge = hedgeWeight(x, z, edge) * pathClearance * dryGround;

    positions.setY(i, groundHeight(x, z, edge, channel, Math.abs(path)));
    shapes.setXYZW(i, edge, offset, width, path);
    biomes.setXY(i, dryFarmable, hedge);
    if (edge > -FEATHER) radius = Math.max(radius, Math.hypot(x, z));
  }

  geometry.setAttribute('dioramaShape', shapes);
  geometry.setAttribute('dioramaBiome', biomes);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  // Include the remainder of any border triangle with at least one painted vertex.
  radius += Math.hypot(GRID_WIDTH / X_SEGMENTS, GRID_DEPTH / Z_SEGMENTS);
  return { geometry, field: new SampledDioramaField(radius, positions, shapes, biomes) };
}

function buildWater(terrain: THREE.PlaneGeometry): THREE.BufferGeometry {
  const sourcePositions = terrain.getAttribute('position');
  const sourceShapes = terrain.getAttribute('dioramaShape');
  const sourceIndices = terrain.index!;
  const positions: number[] = [];
  const shapes: number[] = [];
  const depths: number[] = [];
  const indices: number[] = [];
  const vertices = new Map<number, number>();

  // Reuse the terrain's triangles in XZ so interpolated banks and island ends agree at every pixel.
  for (let i = 0; i < sourceIndices.count; i += 3) {
    const a = sourceIndices.getX(i);
    const b = sourceIndices.getX(i + 1);
    const c = sourceIndices.getX(i + 2);
    const triangle = [a, b, c];
    if (triangle.every((v) => sourceShapes.getX(v) <= -FEATHER)
      || triangle.every((v) => sourceShapes.getY(v) >= sourceShapes.getZ(v))
      || triangle.every((v) => sourceShapes.getY(v) <= -sourceShapes.getZ(v))) continue;

    for (const source of triangle) {
      let index = vertices.get(source);
      if (index === undefined) {
        index = vertices.size;
        vertices.set(source, index);
        const bedY = sourcePositions.getY(source);
        positions.push(sourcePositions.getX(source), WATER_LEVEL, sourcePositions.getZ(source));
        shapes.push(sourceShapes.getX(source), sourceShapes.getY(source), sourceShapes.getZ(source), sourceShapes.getW(source));
        depths.push(Math.max(0, WATER_LEVEL - bedY));
      }
      indices.push(index);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('dioramaShape', new THREE.Float32BufferAttribute(shapes, 4));
  geometry.setAttribute('aWaterDepth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

const FIELD_VARYINGS = /* glsl */ `
  varying vec2 vDioramaXZ;
  varying vec4 vDioramaShape;
`;

const FIELD_VERTEX_INPUT = /* glsl */ `
  ${FIELD_VARYINGS}
  attribute vec4 dioramaShape;
`;

const FIELD_VERTEX_ASSIGN = /* glsl */ `
  vDioramaXZ = position.xz;
  vDioramaShape = dioramaShape;
`;

const FIELD_FRAGMENT = /* glsl */ `
  ${FIELD_VARYINGS}

  float dioramaHash(vec2 cell) {
    float n = mod(dot(cell, vec2(37.0, 109.0)), 251.0);
    return mod(n * n * 13.0 + n * 47.0, 251.0) / 250.0;
  }

  float dioramaNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 t = fract(p);
    t = t * t * (3.0 - 2.0 * t);
    return mix(
      mix(dioramaHash(cell), dioramaHash(cell + vec2(1.0, 0.0)), t.x),
      mix(dioramaHash(cell + vec2(0.0, 1.0)), dioramaHash(cell + 1.0), t.x), t.y);
  }

  float dioramaBrushMask(vec2 p, float edge) {
    float warp = (dioramaNoise(p * 0.62 + vec2(3.1, 1.7)) * 0.65
      + dioramaNoise(p * 1.45 - vec2(2.4, 4.2)) * 0.35 - 0.5) * 0.42;
    return smoothstep(-${FEATHER} * 1.15, ${FEATHER} * 1.15, edge + warp);
  }

  float dioramaDetail(vec2 p) {
    float pixel = max(length(dFdx(p)), length(dFdy(p)));
    return mix(dioramaNoise(p), 0.5, smoothstep(0.45, 1.5, pixel));
  }
`;

function createTerrainMaterial(
  paperColor: THREE.IUniform<THREE.Color>,
  cloudShadows: THREE.IUniform<THREE.Vector4[]>,
  cloudShadowTint: THREE.IUniform<THREE.Color> = { value: new THREE.Color(0x889ab3) },
  expansionProgress: THREE.IUniform<number> = { value: 3 },
  timeUniform: THREE.IUniform<number> = { value: 0 },
  farmlandUniforms?: FarmlandUniformData,
  grassLushMap?: THREE.IUniform<THREE.DataTexture>,
  grassMapBounds?: THREE.IUniform<THREE.Vector4>,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 });
  const palette = {
    uGrassShade: { value: new THREE.Color(0x4b7736) },
    uGrassLight: { value: new THREE.Color(0x7aa34a) },
    uSand: { value: new THREE.Color(0xd4bc90) },
    uSoil: { value: new THREE.Color(0x8c6946) },
    uWheat: { value: new THREE.Color(0xc29743) },
    uHedge: { value: new THREE.Color(0x355c2b) },
    uBed: { value: new THREE.Color(0x9a8969) },
    uBedDeep: { value: new THREE.Color(0x4f7578) },
  };
  const fallbackFarmland: FarmlandUniformData = farmlandUniforms ?? {
    rects: { value: Array.from({ length: MAX_FARMLAND_PLOTS }, () => new THREE.Vector4()) },
    meta: { value: Array.from({ length: MAX_FARMLAND_PLOTS }, () => new THREE.Vector4(1, 0, 1, 0)) },
    count: { value: 0 },
  };
  const fallbackLushTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  fallbackLushTex.needsUpdate = true;
  const fallbackLushMap = grassLushMap ?? { value: fallbackLushTex };
  const fallbackLushBounds = grassMapBounds ?? { value: new THREE.Vector4(-22, -19, 1 / 44, 1 / 38) };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, palette, {
      uPaperColor: paperColor,
      uCloudShadows: cloudShadows,
      uCloudShadowTint: cloudShadowTint,
      uExpansionProgress: expansionProgress,
      uTime: timeUniform,
      uFarmlandRects: fallbackFarmland.rects,
      uFarmlandMeta: fallbackFarmland.meta,
      uFarmlandCount: fallbackFarmland.count,
      uGrassLushMap: fallbackLushMap,
      uGrassMapBounds: fallbackLushBounds,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `
        #include <common>
        ${FIELD_VERTEX_INPUT}
        attribute vec2 dioramaBiome;
        varying vec2 vDioramaBiome;
        varying vec3 vDioramaWorldPos;
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        ${FIELD_VERTEX_ASSIGN}
        vDioramaBiome = dioramaBiome;
        vDioramaWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `
        #include <common>
        ${FIELD_FRAGMENT}
        ${STAGE_ENVELOPE_GLSL}
        ${FARMLAND_MASK_GLSL}
        varying vec2 vDioramaBiome;
        varying vec3 vDioramaWorldPos;
        uniform vec3 uPaperColor;
        uniform vec3 uGrassShade, uGrassLight, uSand, uSoil, uWheat, uHedge, uBed, uBedDeep;
        uniform vec4 uCloudShadows[${MAX_CLOUD_SHADOWS}];
        uniform vec3 uCloudShadowTint;
        uniform float uExpansionProgress;
        uniform float uTime;
        uniform sampler2D uGrassLushMap;
        uniform vec4 uGrassMapBounds;
      `)
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 p = vDioramaXZ;
        float edgeAlpha = dioramaBrushMask(p, vDioramaShape.x);
        float washes = 0.55 * dioramaNoise(p * 0.55) + 0.29 * dioramaNoise(p * 1.42 + 12.0)
          + 0.16 * dioramaNoise(p * vec2(3.8, 5.6));
        float fibers = dioramaDetail(p * vec2(13.0, 21.0) + vec2(p.y * 4.0, 0.0));
        float grains = dioramaDetail(p * 38.0);
        float farmGrowth = 1.0;
        float farmLocalX = p.x;
        float farmMask = evalFarmlandMask(p, farmGrowth, farmLocalX) * vDioramaBiome.x;
        float rowPhase = (farmLocalX + 0.08 * sin(1.66 * p.y)) * 18.0;
        float rows = cos(rowPhase) * (1.0 - smoothstep(0.75, 2.8, fwidth(rowPhase)));
        float stubble = smoothstep(0.56, 0.85, dioramaDetail(p * vec2(18.0, 10.0) + 5.0));
        if (edgeAlpha < 0.005) discard;

        vec3 grass = mix(uGrassShade, uGrassLight, smoothstep(0.12, 0.88, washes));
        grass *= 0.92 + 0.14 * fibers + 0.075 * grains;
        // 被小羊啃短的草地柔和透出清爽浅嫩草茬与微暖浅土底色（绝不秃土枯死），全景俯视一目了然。
        vec2 lushUv = clamp((p - uGrassMapBounds.xy) * uGrassMapBounds.zw, vec2(0.0), vec2(1.0));
        float grassLush = clamp(texture2D(uGrassLushMap, lushUv).r, 0.34, 1.0);
        float grazedPatch = 1.0 - smoothstep(0.38, 0.94, grassLush);
        vec3 croppedGrass = mix(uGrassLight * 1.14, uSand, 0.30) * (0.94 + 0.10 * grains);
        grass = mix(grass, croppedGrass, grazedPatch * 0.62);
        vec3 hedge = uHedge * (0.79 + 0.31 * washes + 0.12 * fibers);
        vec3 terrain = mix(grass, hedge, vDioramaBiome.y * (1.0 - farmMask));

        // 耕地地表随生长进度从松软湿润暖土渐染为带有麦茬光泽的丰收金土
        vec3 soilBase = mix(uSoil, uWheat, smoothstep(0.28, 0.92, farmGrowth));
        vec3 farmland = soilBase * (0.86 + 0.16 * washes + 0.075 * rows + 0.14 * stubble * smoothstep(0.35, 0.95, farmGrowth) + 0.08 * grains);
        terrain = mix(terrain, farmland, farmMask);

        float path = 1.0 - smoothstep(${PATH_CORE}, ${PATH_EDGE}, abs(vDioramaShape.w));
        vec3 sand = uSand * (0.86 + 0.14 * washes + 0.14 * grains);
        float channel = abs(vDioramaShape.y) / vDioramaShape.z;
        float wetBank = 1.0 - smoothstep(1.02, 1.43, channel);
        float deepCenter = 1.0 - smoothstep(0.15, 0.95, channel);
        // Rounded submerged river pebbles visible right through the clear water.
        vec2 pebUV = p * 7.8;
        vec2 pebCell = floor(pebUV);
        vec2 pebF = fract(pebUV) - 0.5;
        float pebHash = dioramaHash(pebCell);
        vec2 pebJitter = vec2(pebHash - 0.5, dioramaHash(pebCell + 19.0) - 0.5) * 0.36;
        float pebDist = length(pebF - pebJitter);
        float pebFade = 1.0 - smoothstep(0.55, 1.65, max(length(dFdx(pebUV)), length(dFdy(pebUV))));
        float pebble = (1.0 - smoothstep(0.24, 0.44, pebDist)) * pebFade;
        vec3 pebbleTint = mix(vec3(0.86, 0.80, 0.68), vec3(0.66, 0.69, 0.66), step(0.52, pebHash));
        vec3 bed = mix(uBed, uBedDeep, deepCenter * 0.48) * (0.85 + 0.13 * washes + 0.16 * grains);
        bed = mix(bed, bed * pebbleTint * 1.18, pebble * 0.55);

        // Damp darkened rim right where the bank meets the water.
        float dampRim = (1.0 - smoothstep(0.95, 1.24, channel)) * smoothstep(0.82, 1.0, channel);
        terrain *= 1.0 - dampRim * 0.14;
        terrain = mix(terrain, bed, wetBank);
        terrain = mix(terrain, sand * mix(1.0, 0.78, wetBank), path);
        diffuseColor.rgb *= terrain;

        // 有机柔边云影：沿太阳斜射投到地面，用噪声轻扰边界，随云朵滑过草甸。
        float cloudShade = 0.0;
        for (int i = 0; i < ${MAX_CLOUD_SHADOWS}; i++) {
          vec4 cs = uCloudShadows[i];
          if (cs.w <= 0.001) continue;
          vec2 cd = (p - cs.xy) / vec2(cs.z * 1.35, cs.z * 0.90);
          float cWarp = (dioramaNoise(p * 0.55 + cs.xy * 0.18) - 0.5) * 0.24;
          float csVal = 1.0 - smoothstep(0.22, 1.08, length(cd) + cWarp);
          cloudShade = max(cloudShade, csVal * cs.w);
        }
        diffuseColor.rgb *= mix(vec3(1.0), uCloudShadowTint, cloudShade * 0.42);
      `)
      .replace('#include <dithering_fragment>', `
        #include <dithering_fragment>
        // The solid scene background bypasses tone mapping in r172.
        vec3 paper = linearToOutputTexel(vec4(uPaperColor, 1.0)).rgb;
        float stageFog = dioramaStageFogFactor(vDioramaWorldPos, uExpansionProgress, uTime);
        if (stageFog > 0.988) discard;
        float paperBlend = edgeAlpha * smoothstep(0.005, 0.04, edgeAlpha) * (1.0 - stageFog);
        gl_FragColor.rgb = mix(paper, gl_FragColor.rgb, paperBlend);
      `);
  };
  return material;
}

const MAX_WATER_RIPPLES = 8;

function createWaterMaterial(
  time: THREE.IUniform<number>,
  ripples: THREE.IUniform<THREE.Vector4[]>,
  sunDirection = new THREE.Vector3(0, 1, 0),
  expansionProgress: THREE.IUniform<number> = { value: 3 },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uTime: time,
      uRipples: ripples,
      uExpansionProgress: expansionProgress,
      uSunDir: { value: sunDirection.clone() },
      uSunGlint: { value: new THREE.Color(0xffefd6).multiplyScalar(4.2) },
      uDeepBlue: { value: new THREE.Color(0x1b6d96) },
      uShallowBlue: { value: new THREE.Color(0x5ec2cf) },
      uFoam: { value: new THREE.Color(0xfcfaf2) },
      uSkyColor: { value: new THREE.Color(0xdcf0ff) },
    },
    vertexShader: /* glsl */ `
      ${FIELD_VERTEX_INPUT}
      attribute float aWaterDepth;
      varying vec3 vWaterWorldPos;
      varying float vWaterDepth;
      void main() {
        ${FIELD_VERTEX_ASSIGN}
        vWaterDepth = aWaterDepth;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWaterWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${FIELD_FRAGMENT}
      ${STAGE_ENVELOPE_GLSL}
      uniform float uTime;
      uniform float uExpansionProgress;
      uniform vec4 uRipples[${MAX_WATER_RIPPLES}];
      uniform vec3 uDeepBlue, uShallowBlue, uFoam, uSkyColor, uSunDir, uSunGlint;
      varying vec3 vWaterWorldPos;
      varying float vWaterDepth;

      // Dynamic expanding rings from wading sheep, splashes, taps, and fallen petals.
      float rippleField(vec2 xz, out float crestGlow) {
        float sum = 0.0;
        crestGlow = 0.0;
        for (int i = 0; i < ${MAX_WATER_RIPPLES}; i++) {
          vec4 r = uRipples[i];
          if (r.w <= 0.001) continue;
          float age = uTime - r.z;
          if (age <= 0.0 || age > 1.85) continue;
          float dist = length(xz - r.xy);
          float radius = 0.06 + age * (0.48 + 0.14 * r.w);
          float band = dist - radius;
          float fade = (1.0 - smoothstep(0.20, 1.80, age)) * smoothstep(0.0, 0.07, age);
          float env = exp(-band * band * 24.0) * fade * r.w;
          float wave = sin(band * 24.0 - age * 4.5);
          sum += wave * env * 2.4;
          crestGlow += smoothstep(0.15, 0.95, wave) * env;
        }
        return sum;
      }

      // Organic multi-directional ripples in world XZ; avoids parallel zebra bands under specular grazing.
      float waterWave(vec2 xz, out float rippleCrest) {
        float flow = xz.y - uTime * 0.43;
        float n1 = dioramaNoise(vec2(xz.x * 2.8 + uTime * 0.16, flow * 2.4)) * 2.0 - 1.0;
        float n2 = dioramaNoise(vec2(xz.x * 5.6 - uTime * 0.22, flow * 4.7 + 3.1)) * 2.0 - 1.0;
        float w = 0.55 * n1 + 0.35 * n2 + 0.22 * sin(8.2 * flow + 3.4 * xz.x + 2.2 * n1);
        return w * 0.65 + rippleField(xz, rippleCrest);
      }

      void main() {
        vec2 p = vDioramaXZ;
        float side = vDioramaShape.y / vDioramaShape.z;
        float channel = abs(side);
        float island = dioramaBrushMask(p, vDioramaShape.x);
        float flow = p.y - uTime * 0.43;
        vec2 along = vec2(side, flow);
        float curls = dioramaNoise(along * vec2(2.5, 1.7));
        float ripple = sin(10.8 * flow + 2.8 * side + 4.0 * curls);
        float shallows = smoothstep(0.24, 0.98, channel);

        // Fresnel: perturb a flat surface normal with the ripple slope. Grazing views
        // mirror the sky cleanly; steeper views stay crystal clear and reveal the pebbled bed.
        float eps = 0.045;
        float rippleCrest = 0.0;
        float unusedCrest = 0.0;
        float h0 = waterWave(p, rippleCrest);
        float hx = waterWave(p + vec2(eps, 0.0), unusedCrest);
        float hz = waterWave(p + vec2(0.0, eps), unusedCrest);
        vec2 slope = vec2(hx - h0, hz - h0) / eps;
        vec3 N = normalize(vec3(-slope.x * 0.016, 1.0, -slope.y * 0.016));
        vec3 V = normalize(cameraPosition - vWaterWorldPos);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        // True liquid Schlick Fresnel (F0 = 0.03, exponent 3.4): clear from above, glassy at grazing angles.
        float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 3.4);

        // Beer-Lambert depth absorption: shallow margins are glass-clear, deeper center turns rich aqua-cobalt.
        float depthOptical = 1.0 - exp(-vWaterDepth * 6.2);
        vec3 water = mix(uShallowBlue, uDeepBlue, smoothstep(0.08, 0.72, depthOptical));
        water *= 0.94 + 0.08 * curls + 0.04 * ripple;

        float skyBand = 0.78 + 0.22 * smoothstep(-0.1, 0.85, reflect(-V, N).y);
        water = mix(water, uSkyColor * skyBand, fresnel * 0.82);

        // Crisp, restrained liquid specular glints (broken up by curls so night/dusk never form white bands).
        vec3 H = normalize(uSunDir + V);
        float sunSpec = pow(max(dot(N, H), 0.0), 260.0);
        float sunReflection = pow(max(dot(reflect(-V, N), uSunDir), 0.0), 160.0);
        float shimmer = smoothstep(0.18, 0.92, curls);
        vec3 specGlow = uSunGlint * (sunSpec * 0.68 + sunReflection * 0.14) * (0.35 + 0.65 * shimmer);
        water += specGlow;

        // Subtle bright rim only on active interactive ripple rings (wading/taps).
        float ford = 1.0 - smoothstep(0.12, 0.44, abs(vDioramaShape.w));
        float rippleRim = clamp(rippleCrest * 0.20, 0.0, 0.24);
        water = mix(water, uFoam, rippleRim);

        // Crystal-clear translucent alpha: fades seamlessly into the damp shore with no hard white edge.
        float edgeMask = (1.0 - smoothstep(0.76, 1.0, channel)) * smoothstep(0.38, 0.95, island);
        float baseAlpha = 0.06 + 0.40 * depthOptical * (1.0 - 0.25 * ford);
        float highlightAlpha = clamp(rippleRim * 0.45 + length(specGlow) * 0.25, 0.0, 0.65);
        float stageFog = dioramaStageFogFactor(vWaterWorldPos, uExpansionProgress, uTime);
        float opacity = clamp(baseAlpha + highlightAlpha + fresnel * 0.46, 0.0, 0.88) * edgeMask * (1.0 - stageFog);
        if (opacity < 0.005) discard;
        // Stay in linear HDR space: OutputPass handles final ACES tone mapping & sRGB encoding.
        gl_FragColor = vec4(water, opacity);
      }
    `,
  });
}

export class PastureDiorama {
  readonly group = new THREE.Group();
  readonly field: DioramaField;
  readonly terrainMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  readonly waterMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly sampledField: SampledDioramaField;
  private readonly paperColor = { value: new THREE.Color(DEFAULT_PAPER) };
  private readonly time = { value: 0 };
  private readonly expansionProgressUniform = { value: 3 };
  private readonly expansionSpring = new Spring1D(3, {
    ...TACTILE_SNAP_PRESETS.gentle,
    stiffness: 14,
    damping: 7.4,
  });
  private readonly waterRipples = {
    value: Array.from({ length: MAX_WATER_RIPPLES }, () => new THREE.Vector4(0, 0, -10, 0)),
  };
  private readonly cloudShadows = {
    value: Array.from({ length: MAX_CLOUD_SHADOWS }, () => new THREE.Vector4(0, 0, 1, 0)),
  };
  private readonly cloudShadowTint = { value: new THREE.Color(0x889ab3) };
  private readonly farmlandUniforms: FarmlandUniformData = {
    rects: { value: Array.from({ length: MAX_FARMLAND_PLOTS }, () => new THREE.Vector4()) },
    meta: { value: Array.from({ length: MAX_FARMLAND_PLOTS }, () => new THREE.Vector4(1, 0, 1, 0)) },
    count: { value: 0 },
  };
  private readonly defaultGrassLushMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  private readonly grassLushMapUniform = { value: this.defaultGrassLushMap };
  private readonly grassMapBoundsUniform = { value: new THREE.Vector4(-22, -19, 1 / 44, 1 / 38) };
  private rippleCursor = 0;

  constructor(options?: {
    paperColor?: THREE.ColorRepresentation;
    sunDirection?: THREE.Vector3;
    initialStage?: ExpansionStage;
  }) {
    this.defaultGrassLushMap.needsUpdate = true;
    if (options?.paperColor !== undefined) this.setPaperColor(options.paperColor);
    const { geometry, field } = buildTerrain();
    this.sampledField = field as SampledDioramaField;
    this.field = field;
    const startStage = options?.initialStage ?? 3;
    this.expansionSpring.snapTo(startStage);
    this.expansionProgressUniform.value = startStage;
    this.sampledField.setExpansionProgress(startStage);
    this.terrainMesh = new THREE.Mesh(
      geometry,
      createTerrainMaterial(
        this.paperColor,
        this.cloudShadows,
        this.cloudShadowTint,
        this.expansionProgressUniform,
        this.time,
        this.farmlandUniforms,
        this.grassLushMapUniform,
        this.grassMapBoundsUniform,
      ),
    );
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.userData.navStatic = true;
    this.waterMesh = new THREE.Mesh(
      buildWater(geometry),
      createWaterMaterial(
        this.time,
        this.waterRipples,
        options?.sunDirection,
        this.expansionProgressUniform,
      ),
    );
    this.waterMesh.userData.skipAO = true;
    this.group.name = 'Spring Blossom Creek Pasture';
    this.terrainMesh.name = 'Painted terrain';
    this.waterMesh.name = 'Flowing creek';
    this.group.add(this.terrainMesh, this.waterMesh);
  }

  getExpansionProgressUniform(): THREE.IUniform<number> {
    return this.expansionProgressUniform;
  }

  /** 返回共享的动态耕地 Uniform（供草海退让与动态麦穗复用同一引用）。 */
  getFarmlandUniforms(): FarmlandUniformData {
    return this.farmlandUniforms;
  }

  /** 绑定生态感知场草量贴图，让地表草色随啃食柔和透出浅嫩草茬肌理。 */
  setGrassLushMap(texture: THREE.DataTexture | null, bounds?: THREE.Vector4): void {
    this.grassLushMapUniform.value = texture ?? this.defaultGrassLushMap;
    if (bounds) this.grassMapBoundsUniform.value.copy(bounds);
  }

  /** 原地同步所有动态耕地槽位到地形 Shader 与 CPU 采样场。 */
  setFarmlandSlots(slots: ReadonlyArray<FarmlandFieldSlot>): void {
    const count = Math.min(MAX_FARMLAND_PLOTS, slots.length);
    for (let i = 0; i < count; i++) {
      const s = slots[i];
      this.farmlandUniforms.rects.value[i].set(s.x, s.z, s.halfWidth, s.halfDepth);
      this.farmlandUniforms.meta.value[i].set(
        Math.cos(s.yaw),
        Math.sin(s.yaw),
        clamp(s.growth, 0, 1),
        clamp(s.activeAlpha, 0, 1),
      );
    }
    for (let i = count; i < MAX_FARMLAND_PLOTS; i++) {
      this.farmlandUniforms.meta.value[i].set(1, 0, 1, 0);
    }
    this.farmlandUniforms.count.value = count;
    this.sampledField.setFarmlandSlots(slots);
  }

  setExpansionStage(stage: ExpansionStage, instant = false): void {
    const target = clamp(stage, 1, 3);
    if (instant) {
      this.expansionSpring.snapTo(target);
      this.expansionProgressUniform.value = target;
      this.sampledField.setExpansionProgress(target);
    } else {
      this.expansionSpring.setTarget(target);
    }
  }

  update(dt: number, elapsed: number): void {
    this.time.value = elapsed;
    if (!this.expansionSpring.isSettled()) {
      this.expansionSpring.step(dt);
      const val = clamp(this.expansionSpring.value, 1, 3);
      this.expansionProgressUniform.value = val;
      this.sampledField.setExpansionProgress(val);
    }
  }

  /** 在小溪附近触发一圈柔和扩散的水面涟漪/涉水尾流。 */
  addWaterRipple(x: number, z: number, strength = 1.0): void {
    if (this.field.getStreamDistance(x, z) > this.field.streamHalfWidth + 0.85) return;
    const slot = this.waterRipples.value[this.rippleCursor];
    slot.set(x, z, this.time.value, THREE.MathUtils.clamp(strength, 0.15, 1.5));
    this.rippleCursor = (this.rippleCursor + 1) % MAX_WATER_RIPPLES;
  }

  /** Pass the same color to the scene background when changing the paper. */
  setPaperColor(color: THREE.ColorRepresentation): void {
    this.paperColor.value.set(color);
  }

  setWaterLighting(lighting: WaterLighting): void {
    const u = this.waterMesh.material.uniforms;
    if (lighting.sunDirection) u.uSunDir.value.copy(lighting.sunDirection).normalize();
    if (lighting.skyColor !== undefined) u.uSkyColor.value.set(lighting.skyColor);
    if (lighting.sunGlint !== undefined) u.uSunGlint.value.set(lighting.sunGlint);
    if (lighting.deepBlue !== undefined) u.uDeepBlue.value.set(lighting.deepBlue);
    if (lighting.shallowBlue !== undefined) u.uShallowBlue.value.set(lighting.shallowBlue);
  }

  /** 原地写入地面云影槽位（x, z, radius, fadeOpacity），不产生每帧垃圾。 */
  setCloudShadows(shadows: ReadonlyArray<THREE.Vector4>): void {
    const count = Math.min(this.cloudShadows.value.length, shadows.length);
    for (let i = 0; i < count; i++) this.cloudShadows.value[i].copy(shadows[i]);
    for (let i = count; i < this.cloudShadows.value.length; i++) this.cloudShadows.value[i].w = 0;
  }

  /** 覆盖云影色调（预留昼夜流转）。 */
  setCloudShadowTint(color: THREE.ColorRepresentation): void {
    this.cloudShadowTint.value.set(color);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.remove(this.terrainMesh, this.waterMesh);
    this.terrainMesh.geometry.dispose();
    this.terrainMesh.material.dispose();
    this.waterMesh.geometry.dispose();
    this.waterMesh.material.dispose();
  }
}
