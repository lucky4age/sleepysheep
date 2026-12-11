import type { TimeMode } from '../world/dayNight';
import type { BiomeType, DioramaField } from '../world/diorama';
import {
  LAMB_GROWTH_SECONDS,
  getBreedById,
  isSheepTraitId,
  pickTraitForSeed,
  resolveAdultBreed,
  type SheepTraitId,
} from '../entities/sheepBreeds';
import {
  FARMLAND_GROWTH_SECONDS,
  deriveDecorationSeed,
  getPlantGrowthSeconds,
  isDecorationType,
  isPlantDecorationType,
  type DecorationType,
  type ResidentWish,
  type WishKind,
} from './progression';

/** 小羊在各生境 / 时段累计浸润的秒数，供 Step 2.2 的品种成长使用。 */
export interface SheepEnvironmentExposure {
  meadow: number;
  stream: number;
  wheat: number;
  path: number;
  sakura: number;
  daisy: number;
  /** 浮云投影笼罩时长，供晴天云朵羊的资质判定 */
  cloud: number;
  dawn: number;
  dusk: number;
  nightLantern: number;
}

export type SheepLifeStage = 'lamb' | 'adult';

export interface SavedSheep {
  id: number;
  seed: number;
  scale: number;
  woolColor: number; // 24-bit RGB hex integer, e.g. 0xfaf5ea
  x: number;
  z: number;
  yaw: number;
  woolGrowth: number; // 0..1
  personality: number; // 0..1
  breedId: string; // 默认 'meadow_classic'，为 Step 2.2 预留
  lifeStage: SheepLifeStage; // 默认 'adult'，为 Step 2.2 预留
  growthProgress: number; // 0..1，为 Step 2.2 预留
  /** 天生性格；旧存档缺省时按 seed 确定性补齐 */
  traitId?: SheepTraitId;
  environmentSeconds: SheepEnvironmentExposure;
}

export interface SavedWoolBall {
  x: number;
  z: number;
  color: number; // 24-bit RGB hex integer
}

export interface SavedDecoration {
  id: string;
  type: string;
  x: number;
  z: number;
  yaw: number;
  /** 持久化随机种子（驱动植物个体形态差异）；旧存档缺省时按 id 确定性派生 */
  seed?: number;
  /** 植物生长进度 0..1，1 = 成熟；非植物恒为 1；旧存档缺省补 1 */
  growthProgress?: number;
  /** 是否可收回推车（默认 true；核心实景入口为 false） */
  removable?: boolean;
}

/** 拉墙式木篱笆的单段折线（Step 2.3d，旧存档缺省为空数组） */
export interface SavedFenceSegment {
  id: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  seed?: number;
}

/** 两段篱笆间自适应小木门的双端点（Step 2.3d，旧存档缺省为空数组） */
export interface SavedFenceGate {
  id: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  seed?: number;
  locked?: boolean;
}

export interface SaveSettings {
  timeMode: TimeMode;
  powerSave: boolean;
}

/** 动态耕地/麦田地块（Step 2.3e，旧存档缺省为空数组） */
export interface SavedFarmlandPlot {
  id: string;
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  yaw: number;
  /** 作物生长进度 0..1：0=嫩绿秧苗，0.65 发挥 wheat 生态浸润，1=金黄饱满麦浪 */
  growthProgress: number;
  seed?: number;
  /** 是否为原生示范田块（同样支持玩家退田恢复草地） */
  isNative?: boolean;
}

export interface PastureSaveData {
  version: 1;
  savedAt: number; // Date.now() ms
  totalPlaySeconds: number;
  woolCount: number;
  coins: number;
  expansionStage: 1 | 2 | 3;
  grassHealth: number; // 0..1
  settings: SaveSettings;
  sheep: SavedSheep[];
  restingWoolBalls: SavedWoolBall[];
  decorations: SavedDecoration[];
  /** 已发现的品种 id（至少包含 meadow_classic） */
  discoveredBreeds: string[];
  /** 云端草甸休息中的小羊收纳槽 */
  cloudPasture: SavedSheep[];
  /** 已购买但尚未摆放到画布的装饰库存（Step 2.3，旧存档缺省为 {}） */
  decorationInventory?: Partial<Record<DecorationType, number>>;
  /** 已拉出的木篱笆线段（Step 2.3d，旧存档缺省为 []） */
  fences?: SavedFenceSegment[];
  /** 已吸附落位的小木门（Step 2.3d，旧存档缺省为 []） */
  gates?: SavedFenceGate[];
  /** 当前居民心愿看板上的心愿（Step 2.3，旧存档缺省为 []） */
  wishes?: ResidentWish[];
  /** 累计完成的居民心愿数（Step 2.3，旧存档缺省为 0） */
  completedWishCount?: number;
  /** 是否已完成初始原生场景物件的统一实体化种子导入（Step 2.3b） */
  worldPropsSeeded?: boolean;
  /** 是否已完成原生路边木篱笆的统一实体化种子导入（Step 2.3d） */
  worldFencesSeeded?: boolean;
  /** 动态耕地/麦田地块（Step 2.3e，旧存档缺省为 []） */
  farmlands?: SavedFarmlandPlot[];
  /** 是否已完成原生示范麦田的统一实体化种子导入（Step 2.3e） */
  worldFarmlandsSeeded?: boolean;
}

export interface OfflineSettlementContext {
  field: DioramaField;
  lanternSpots: ReadonlyArray<{ x: number; z: number }>;
  /** 可选，樱花树位置；靠近 2.8 内累计 sakura 浸润 */
  sakuraSpots?: ReadonlyArray<{ x: number; z: number }>;
  /** 可选，雏菊花丛位置；靠近 2.4 内累计 daisy 浸润 */
  daisySpots?: ReadonlyArray<{ x: number; z: number }>;
  /** 可选，离线晴天/白天有云影漂过，按比例折算给草甸小羊的 cloud 浸润 */
  cloudActive?: boolean;
  /** 可选，默认 Date.now() */
  nowMs?: number;
  /** 可选，直接指定离线秒数（供控制台模拟调试） */
  elapsedSecondsOverride?: number;
  /** 可选，若锁定时段则按该时段统计；'auto' 按真实系统时钟区间积分 */
  timeMode?: TimeMode;
}

export interface OfflineSettlementSummary {
  applied: boolean;
  elapsedSeconds: number;
  totalWoolGrowthGained: number;
  newDrops: SavedWoolBall[];
  grassHealthBefore: number;
  grassHealthAfter: number;
  updatedSheep: SavedSheep[];
  /** 本次离线期间长大的幼年羊定型的品种列表 */
  maturedBreeds: string[];
  /** 结算后的装饰快照（含本次离线生长推进后的 growthProgress） */
  updatedDecorations: SavedDecoration[];
  /** 本次离线期间从未达 1 长成 1 的植物装饰 id 列表 */
  maturedDecorationIds: string[];
  /** 结算后的麦田地块快照（含本次离线生长推进后的 growthProgress） */
  updatedFarmlands: SavedFarmlandPlot[];
  /** 本次离线期间从未达 1 长成 1 的麦田地块 id 列表 */
  maturedFarmlandIds: string[];
}

export const SAVE_STORAGE_KEY = '108_sheep_save_v1';
export const MIN_OFFLINE_SECONDS = 5;
export const MAX_OFFLINE_SECONDS = 7 * 24 * 3600;

/** 离线长毛速率：每小时 +0.45（约 2.2 小时从 0 长满）。 */
const OFFLINE_WOOL_RATE = 0.45 / 3600;
/** 满毛自然掉毛间隔：平均每 25 分钟掉 1 颗。 */
const OFFLINE_DROP_INTERVAL_SECONDS = 1500;
/** 单次离线全牧场最多新增毛球数。 */
const MAX_OFFLINE_DROPS = 6;
/** 草地待捡毛球 + 本次新增的软上限。 */
const MAX_TOTAL_RESTING_BALLS = 14;
/** 距离路灯多近算「浸润在暖光里」。 */
const LANTERN_INFLUENCE_RADIUS = 3.0;
/** 单存档最多保留的麦田地块数，超出截断。 */
const MAX_SAVED_FARMLANDS = 48;
/** 靠近樱花树多近开始累计落樱浸润。 */
const SAKURA_INFLUENCE_RADIUS = 2.8;
/** 靠近雏菊花丛多近开始累计花绒浸润。 */
const DAISY_INFLUENCE_RADIUS = 2.4;
/** 开阔草甸上浮云投影的折算比例：离线每小时约浸润 27 分钟。 */
const MEADOW_CLOUD_FACTOR = 0.45;

const DAY_SECONDS = 86400;
const DAWN_START = 5 * 3600;
const DAWN_END = 8 * 3600;
const DUSK_START = 17 * 3600;
const DUSK_END = 19.5 * 3600;
const NIGHT_WINDOWS: ReadonlyArray<readonly [number, number]> = [
  [0, 4.5 * 3600],
  [20 * 3600, DAY_SECONDS],
];

const EXPOSURE_KEYS: ReadonlyArray<keyof SheepEnvironmentExposure> = [
  'meadow', 'stream', 'wheat', 'path', 'sakura', 'daisy', 'cloud',
  'dawn', 'dusk', 'nightLantern',
];

const TIME_MODES: ReadonlyArray<TimeMode> = ['auto', 'dawn', 'noon', 'dusk', 'night'];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback = 0): number {
  return clamp(finiteNumber(value, fallback), min, max);
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
  const n = finiteNumber(value, fallback);
  return Math.max(0, Math.round(n));
}

function hexColor(value: unknown, fallback = 0xfaf5ea): number {
  const n = finiteNumber(value, fallback);
  return Math.floor(clamp(n, 0, 0xffffff));
}

export function createEmptyExposure(): SheepEnvironmentExposure {
  return {
    meadow: 0,
    stream: 0,
    wheat: 0,
    path: 0,
    sakura: 0,
    daisy: 0,
    cloud: 0,
    dawn: 0,
    dusk: 0,
    nightLantern: 0,
  };
}

export function cloneExposure(src?: Partial<SheepEnvironmentExposure>): SheepEnvironmentExposure {
  const out = createEmptyExposure();
  if (!src) return out;
  for (const key of EXPOSURE_KEYS) out[key] = clampNumber(src[key], 0, Number.MAX_SAFE_INTEGER);
  return out;
}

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

function localSecondsOfDay(ms: number): number {
  const date = new Date(ms);
  return date.getHours() * 3600
    + date.getMinutes() * 60
    + date.getSeconds()
    + date.getMilliseconds() / 1000;
}

function intersection(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/** 把不足一天的区间与每日窗口求交；区间最多跨 1 个午夜，因此只需检查 ±1 天偏移。 */
function overlapDailyWindow(startSec: number, endSec: number, winStart: number, winEnd: number): number {
  let total = 0;
  for (let shift = -DAY_SECONDS; shift <= DAY_SECONDS; shift += DAY_SECONDS) {
    total += intersection(startSec, endSec, winStart + shift, winEnd + shift);
  }
  return total;
}

interface PeriodSeconds {
  dawn: number;
  dusk: number;
  night: number;
}

/** O(1) 解析：按完整天数 + 至多跨一次午夜的余数区间，计算清晨/黄昏/夜晚重叠秒数。 */
function autoPeriodSeconds(elapsedSeconds: number, endMs: number): PeriodSeconds {
  const fullDays = Math.floor(elapsedSeconds / DAY_SECONDS);
  const remSec = elapsedSeconds - fullDays * DAY_SECONDS;
  const endSec = localSecondsOfDay(endMs);
  const startSec = endSec - remSec;

  let dawn = fullDays * (DAWN_END - DAWN_START) + overlapDailyWindow(startSec, endSec, DAWN_START, DAWN_END);
  let dusk = fullDays * (DUSK_END - DUSK_START) + overlapDailyWindow(startSec, endSec, DUSK_START, DUSK_END);
  let night = fullDays * ((NIGHT_WINDOWS[0][1] - NIGHT_WINDOWS[0][0])
    + (NIGHT_WINDOWS[1][1] - NIGHT_WINDOWS[1][0]));
  for (const [winStart, winEnd] of NIGHT_WINDOWS) {
    night += overlapDailyWindow(startSec, endSec, winStart, winEnd);
  }

  return { dawn, dusk, night };
}

function exposureKeyForBiome(biome: BiomeType): keyof SheepEnvironmentExposure {
  switch (biome) {
    case 'stream':
      return 'stream';
    case 'wheat':
      return 'wheat';
    case 'path':
      return 'path';
    default:
      return 'meadow';
  }
}

function isNearLantern(
  x: number,
  z: number,
  spots: ReadonlyArray<{ x: number; z: number }>,
): boolean {
  return isWithinRadius(x, z, spots, LANTERN_INFLUENCE_RADIUS);
}

function isWithinRadius(
  x: number,
  z: number,
  spots: ReadonlyArray<{ x: number; z: number }> | undefined,
  radius: number,
): boolean {
  if (!spots || spots.length === 0) return false;
  const r2 = radius * radius;
  for (const spot of spots) {
    const dx = spot.x - x;
    const dz = spot.z - z;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}

function findDryDropSpot(
  field: DioramaField,
  x: number,
  z: number,
  rand: () => number,
): { x: number; z: number } | null {
  for (let attempt = 0; attempt < 8; attempt++) {
    const angle = rand() * Math.PI * 2;
    const radius = 0.35 + rand() * 0.5;
    const px = x + Math.cos(angle) * radius;
    const pz = z + Math.sin(angle) * radius;
    if (!field.isInsidePasture(px, pz, 0.45)) continue;
    if (field.getBiomeAt(px, pz) === 'stream') continue;
    if (field.getStreamDistance(px, pz) <= 0.78) continue;
    return { x: px, z: pz };
  }
  return null;
}

function cloneSheep(sheep: SavedSheep): SavedSheep {
  return { ...sheep, environmentSeconds: cloneExposure(sheep.environmentSeconds) };
}

function cloneDecoration(decoration: SavedDecoration): SavedDecoration {
  const out: SavedDecoration = {
    id: decoration.id,
    type: decoration.type,
    x: decoration.x,
    z: decoration.z,
    yaw: decoration.yaw,
  };
  if (decoration.seed !== undefined) out.seed = decoration.seed;
  if (decoration.growthProgress !== undefined) out.growthProgress = decoration.growthProgress;
  if (decoration.removable !== undefined) out.removable = decoration.removable;
  return out;
}

function cloneFarmland(plot: SavedFarmlandPlot): SavedFarmlandPlot {
  const out: SavedFarmlandPlot = {
    id: plot.id,
    x: plot.x,
    z: plot.z,
    halfWidth: plot.halfWidth,
    halfDepth: plot.halfDepth,
    yaw: plot.yaw,
    growthProgress: plot.growthProgress,
  };
  if (plot.seed !== undefined) out.seed = plot.seed;
  if (plot.isNative !== undefined) out.isNative = plot.isNative;
  return out;
}

/**
 * 离线时间结算：纯函数，不修改入参 save，返回新的 sheep 快照与新掉落的毛球。
 */
export function settleOfflineProgress(
  save: PastureSaveData,
  context: OfflineSettlementContext,
): OfflineSettlementSummary {
  const nowMs = context.nowMs ?? Date.now();
  const grassHealthBefore = clamp(finiteNumber(save.grassHealth, 1), 0, 1);

  let elapsedSeconds: number;
  if (context.elapsedSecondsOverride !== undefined) {
    const override = finiteNumber(context.elapsedSecondsOverride, 0);
    elapsedSeconds = clamp(override, 0, MAX_OFFLINE_SECONDS);
  } else {
    const raw = (nowMs - finiteNumber(save.savedAt, nowMs)) / 1000;
    elapsedSeconds = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_OFFLINE_SECONDS) : 0;
  }

  if (elapsedSeconds < MIN_OFFLINE_SECONDS) {
    return {
      applied: false,
      elapsedSeconds,
      totalWoolGrowthGained: 0,
      newDrops: [],
      grassHealthBefore,
      grassHealthAfter: grassHealthBefore,
      updatedSheep: save.sheep.map(cloneSheep),
      maturedBreeds: [],
      updatedDecorations: save.decorations.map(cloneDecoration),
      maturedDecorationIds: [],
      updatedFarmlands: (save.farmlands ?? []).map(cloneFarmland),
      maturedFarmlandIds: [],
    };
  }

  const mode: TimeMode = context.timeMode ?? 'auto';
  let dawnSec = 0;
  let duskSec = 0;
  let nightSec = 0;
  if (mode === 'dawn') dawnSec = elapsedSeconds;
  else if (mode === 'dusk') duskSec = elapsedSeconds;
  else if (mode === 'night') nightSec = elapsedSeconds;
  else if (mode === 'auto') {
    const periods = autoPeriodSeconds(elapsedSeconds, nowMs);
    dawnSec = periods.dawn;
    duskSec = periods.dusk;
    nightSec = periods.night;
  }

  const updatedSheep: SavedSheep[] = [];
  const newDrops: SavedWoolBall[] = [];
  const maturedBreeds: string[] = [];
  let totalWoolGrowthGained = 0;

  for (const source of save.sheep) {
    const sheep = cloneSheep(source);
    const env = sheep.environmentSeconds;

    const biome = context.field.getBiomeAt(sheep.x, sheep.z);
    env[exposureKeyForBiome(biome)] += elapsedSeconds;
    if (isWithinRadius(sheep.x, sheep.z, context.sakuraSpots, SAKURA_INFLUENCE_RADIUS)) {
      env.sakura += elapsedSeconds;
    }
    if (isWithinRadius(sheep.x, sheep.z, context.daisySpots, DAISY_INFLUENCE_RADIUS)) {
      env.daisy += elapsedSeconds;
    }
    if (biome === 'meadow' && context.cloudActive !== false) {
      env.cloud += elapsedSeconds * MEADOW_CLOUD_FACTOR;
    }
    env.dawn += dawnSec;
    env.dusk += duskSec;
    if (nightSec > 0 && isNearLantern(sheep.x, sheep.z, context.lanternSpots)) {
      env.nightLantern += nightSec;
    }

    // 幼年小羊羔离线成长：达到 16h 后按性格契合度定型品种。
    if (sheep.lifeStage === 'lamb') {
      const growth = clamp(
        finiteNumber(sheep.growthProgress, 0) + elapsedSeconds / LAMB_GROWTH_SECONDS,
        0,
        1,
      );
      sheep.growthProgress = growth;
      if (growth >= 1) {
        sheep.lifeStage = 'adult';
        const finalBreed = resolveAdultBreed(
          sheep.traitId ?? pickTraitForSeed(sheep.seed),
          env,
        );
        sheep.breedId = finalBreed;
        sheep.woolColor = getBreedById(finalBreed).visual.woolColor;
        maturedBreeds.push(finalBreed);
      }
    }

    const beforeWool = clamp(finiteNumber(sheep.woolGrowth, 0), 0, 1);
    const toFullSec = beforeWool < 0.95 ? (0.95 - beforeWool) / OFFLINE_WOOL_RATE : 0;

    if (elapsedSeconds <= toFullSec) {
      sheep.woolGrowth = clamp(beforeWool + elapsedSeconds * OFFLINE_WOOL_RATE, 0, 1);
    } else {
      const fullSec = elapsedSeconds - toFullSec;
      sheep.woolGrowth = Math.min(
        1,
        Math.max(beforeWool, 0.95) + Math.min(fullSec, 300) * OFFLINE_WOOL_RATE,
      );

      if (fullSec > 0 && newDrops.length < MAX_OFFLINE_DROPS) {
        const rand = mulberry32((Math.trunc(sheep.seed) ^ Math.floor(nowMs / 60000)) >>> 0);
        const expected = fullSec / OFFLINE_DROP_INTERVAL_SECONDS;
        const base = Math.floor(expected);
        const fractional = expected - base;
        let drops = base + (rand() < fractional ? 1 : 0);

        const remainingGlobal = MAX_OFFLINE_DROPS - newDrops.length;
        const remainingResting = MAX_TOTAL_RESTING_BALLS - save.restingWoolBalls.length - newDrops.length;
        drops = Math.max(0, Math.min(drops, remainingGlobal, remainingResting));

        const dropsBefore = newDrops.length;
        for (let i = 0; i < drops; i++) {
          const spot = findDryDropSpot(context.field, sheep.x, sheep.z, rand);
          if (!spot) continue;
          newDrops.push({ x: spot.x, z: spot.z, color: hexColor(sheep.woolColor) });
        }

        if (newDrops.length > dropsBefore) {
          sheep.woolGrowth = clamp(sheep.woolGrowth - 0.08, 0.86, 0.96);
        }
      }
    }

    totalWoolGrowthGained += Math.max(0, sheep.woolGrowth - beforeWool);
    updatedSheep.push(sheep);
  }

  // 装饰物离线生长：植物按各自周期推进，非植物保持成熟。
  const updatedDecorations: SavedDecoration[] = [];
  const maturedDecorationIds: string[] = [];
  for (const source of save.decorations) {
    const decoration = cloneDecoration(source);
    const growthSeconds = getPlantGrowthSeconds(decoration.type);
    if (growthSeconds > 0) {
      const before = clamp(finiteNumber(decoration.growthProgress, 1), 0, 1);
      if (before < 1) {
        const after = clamp(before + elapsedSeconds / growthSeconds, 0, 1);
        decoration.growthProgress = after;
        if (after >= 1) maturedDecorationIds.push(decoration.id);
      }
    } else {
      decoration.growthProgress = 1;
    }
    updatedDecorations.push(decoration);
  }

  // 麦田地块离线生长：按统一 2 小时周期从嫩绿秧苗推进到金黄麦浪。
  const updatedFarmlands: SavedFarmlandPlot[] = [];
  const maturedFarmlandIds: string[] = [];
  for (const source of save.farmlands ?? []) {
    const plot = cloneFarmland(source);
    const before = clamp(finiteNumber(plot.growthProgress, 1), 0, 1);
    if (before < 1) {
      const after = clamp(before + elapsedSeconds / FARMLAND_GROWTH_SECONDS, 0, 1);
      plot.growthProgress = after;
      if (after >= 1) maturedFarmlandIds.push(plot.id);
    } else {
      plot.growthProgress = 1;
    }
    updatedFarmlands.push(plot);
  }

  const grassHealthAfter = clamp(grassHealthBefore + elapsedSeconds / 1800, 0, 1);

  return {
    applied: true,
    elapsedSeconds,
    totalWoolGrowthGained,
    newDrops,
    grassHealthBefore,
    grassHealthAfter,
    updatedSheep,
    maturedBreeds,
    updatedDecorations,
    maturedDecorationIds,
    updatedFarmlands,
    maturedFarmlandIds,
  };
}

/* ------------------------------------------------------------------ */
/* 存档校验 / 清洗                                                      */
/* ------------------------------------------------------------------ */

function sanitizeSheep(raw: unknown): SavedSheep | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const seed = nonNegativeInteger(source.seed, 0) >>> 0;
  return {
    id: nonNegativeInteger(source.id, 0),
    seed,
    scale: clampNumber(source.scale, 0.5, 1.6, 1),
    woolColor: hexColor(source.woolColor),
    x: finiteNumber(source.x, 0),
    z: finiteNumber(source.z, 0),
    yaw: finiteNumber(source.yaw, 0),
    woolGrowth: clampNumber(source.woolGrowth, 0, 1, 0.55),
    personality: clampNumber(source.personality, 0, 1, 0.5),
    breedId: typeof source.breedId === 'string' && source.breedId.length > 0
      ? source.breedId
      : 'meadow_classic',
    lifeStage: source.lifeStage === 'lamb' ? 'lamb' : 'adult',
    growthProgress: clampNumber(source.growthProgress, 0, 1, 1),
    traitId: isSheepTraitId(source.traitId) ? source.traitId : pickTraitForSeed(seed),
    environmentSeconds: cloneExposure(
      source.environmentSeconds && typeof source.environmentSeconds === 'object'
        ? source.environmentSeconds as Partial<SheepEnvironmentExposure>
        : undefined,
    ),
  };
}

function sanitizeWoolBall(raw: unknown): SavedWoolBall | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  return {
    x: finiteNumber(source.x, 0),
    z: finiteNumber(source.z, 0),
    color: hexColor(source.color, 0xfdf7ea),
  };
}

function sanitizeDecoration(raw: unknown): SavedDecoration | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== 'string' || typeof source.type !== 'string') return null;

  const rawSeed = source.seed;
  const seed = typeof rawSeed === 'number'
    && Number.isFinite(rawSeed)
    && Number.isInteger(rawSeed)
    && rawSeed > 0
    ? (Math.trunc(rawSeed) >>> 0) || deriveDecorationSeed(source.id)
    : deriveDecorationSeed(source.id);

  const isPlant = isPlantDecorationType(source.type);

  return {
    id: source.id,
    type: source.type,
    x: finiteNumber(source.x, 0),
    z: finiteNumber(source.z, 0),
    yaw: finiteNumber(source.yaw, 0),
    seed,
    growthProgress: isPlant ? clampNumber(source.growthProgress, 0, 1, 1) : 1,
    removable: source.removable === false ? false : true,
  };
}

function sanitizeFarmlandPlot(raw: unknown): SavedFarmlandPlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;

  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (!id) return null;

  const x = source.x;
  const z = source.z;
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  if (typeof z !== 'number' || !Number.isFinite(z)) return null;
  if (typeof source.halfWidth !== 'number' || !Number.isFinite(source.halfWidth)) return null;
  if (typeof source.halfDepth !== 'number' || !Number.isFinite(source.halfDepth)) return null;

  const rawSeed = source.seed;
  const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed)
    ? (Math.trunc(rawSeed) >>> 0) || deriveDecorationSeed(id)
    : deriveDecorationSeed(id);

  const plot: SavedFarmlandPlot = {
    id,
    x,
    z,
    halfWidth: clamp(source.halfWidth, 0.55, 3.6),
    halfDepth: clamp(source.halfDepth, 0.55, 3.6),
    yaw: finiteNumber(source.yaw, 0),
    growthProgress: clampNumber(source.growthProgress, 0, 1, 1),
    seed,
  };
  if (source.isNative === true) plot.isNative = true;
  return plot;
}

function sanitizeFenceLine(raw: unknown): SavedFenceSegment | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (!id) return null;

  const x1 = source.x1;
  const z1 = source.z1;
  const x2 = source.x2;
  const z2 = source.z2;
  if (
    typeof x1 !== 'number' || !Number.isFinite(x1)
    || typeof z1 !== 'number' || !Number.isFinite(z1)
    || typeof x2 !== 'number' || !Number.isFinite(x2)
    || typeof z2 !== 'number' || !Number.isFinite(z2)
  ) {
    return null;
  }
  // 两端点几乎重合的退化线段直接丢弃，避免篱笆柱与小木门朝零长度方向求解。
  if (Math.hypot(x2 - x1, z2 - z1) < 0.2) return null;

  const rawSeed = source.seed;
  const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed)
    ? (Math.trunc(rawSeed) >>> 0) || deriveDecorationSeed(id)
    : deriveDecorationSeed(id);

  return { id, x1, z1, x2, z2, seed };
}

function sanitizeFenceSegment(raw: unknown): SavedFenceSegment | null {
  return sanitizeFenceLine(raw);
}

function sanitizeFenceGate(raw: unknown): SavedFenceGate | null {
  const gate = sanitizeFenceLine(raw);
  if (!gate) return null;
  return (raw as Record<string, unknown>).locked === true ? { ...gate, locked: true } : gate;
}

function sanitizeTimeMode(raw: unknown): TimeMode {
  return TIME_MODES.includes(raw as TimeMode) ? raw as TimeMode : 'auto';
}

function sanitizeDecorationInventory(raw: unknown): Partial<Record<DecorationType, number>> {
  const inventory: Partial<Record<DecorationType, number>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return inventory;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isDecorationType(key)) continue;
    const count = nonNegativeInteger(value, 0);
    if (count > 0) inventory[key] = count;
  }
  return inventory;
}

const DEFAULT_WISH_TINT = '#f3e3c8';

function sanitizeWish(raw: unknown): ResidentWish | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;

  const id = typeof source.id === 'string' ? source.id.trim() : '';
  const residentName = typeof source.residentName === 'string' ? source.residentName.trim() : '';
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const description = typeof source.description === 'string' ? source.description.trim() : '';
  const kind: WishKind | null = source.kind === 'wool' || source.kind === 'adopt'
    ? source.kind
    : null;
  if (!id || !residentName || !title || !description || kind === null) return null;

  const rewardCoins = nonNegativeInteger(source.rewardCoins, 0);
  if (rewardCoins <= 0) return null;

  const noteTint = typeof source.noteTint === 'string' && source.noteTint.length > 0
    ? source.noteTint
    : DEFAULT_WISH_TINT;

  if (kind === 'wool') {
    const woolRequired = nonNegativeInteger(source.woolRequired, 0);
    if (woolRequired <= 0) return null;
    return { id, residentName, title, description, kind, woolRequired, rewardCoins, noteTint };
  }

  const breedRequired = typeof source.breedRequired === 'string' && source.breedRequired.length > 0
    ? source.breedRequired
    : undefined;
  return breedRequired
    ? { id, residentName, title, description, kind, breedRequired, rewardCoins, noteTint }
    : { id, residentName, title, description, kind, rewardCoins, noteTint };
}

function sanitizeWishes(raw: unknown): ResidentWish[] {
  if (!Array.isArray(raw)) return [];
  const wishes: ResidentWish[] = [];
  for (const item of raw) {
    const wish = sanitizeWish(item);
    if (wish) wishes.push(wish);
  }
  return wishes;
}

function sanitizeSave(raw: unknown): PastureSaveData | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  if (source.version !== 1) return null;

  const settingsRaw = source.settings && typeof source.settings === 'object'
    ? source.settings as Record<string, unknown>
    : {};

  const sheep: SavedSheep[] = [];
  if (Array.isArray(source.sheep)) {
    for (const item of source.sheep) {
      const sheepData = sanitizeSheep(item);
      if (sheepData) sheep.push(sheepData);
    }
  }

  const restingWoolBalls: SavedWoolBall[] = [];
  if (Array.isArray(source.restingWoolBalls)) {
    for (const item of source.restingWoolBalls) {
      const ball = sanitizeWoolBall(item);
      if (ball) restingWoolBalls.push(ball);
    }
  }

  const decorations: SavedDecoration[] = [];
  if (Array.isArray(source.decorations)) {
    for (const item of source.decorations) {
      const decoration = sanitizeDecoration(item);
      if (decoration) decorations.push(decoration);
    }
  }

  const fences: SavedFenceSegment[] = [];
  if (Array.isArray(source.fences)) {
    for (const item of source.fences) {
      const fence = sanitizeFenceSegment(item);
      if (fence) fences.push(fence);
    }
  }

  const gates: SavedFenceGate[] = [];
  if (Array.isArray(source.gates)) {
    for (const item of source.gates) {
      const gate = sanitizeFenceGate(item);
      if (gate) gates.push(gate);
    }
  }

  const farmlands: SavedFarmlandPlot[] = [];
  if (Array.isArray(source.farmlands)) {
    for (const item of source.farmlands) {
      if (farmlands.length >= MAX_SAVED_FARMLANDS) break;
      const plot = sanitizeFarmlandPlot(item);
      if (plot) farmlands.push(plot);
    }
  }

  const stage = nonNegativeInteger(source.expansionStage, 1);
  let expansionStage: 1 | 2 | 3 = stage === 3 ? 3 : stage === 2 ? 2 : 1;
  // Step 2.2 旧存档没有 wishes 字段：羊数已超过阶段 1 上限时自动提升阶段，
  // 避免旧存档的小羊被困在 Stage 1 边界之外。
  if (source.wishes === undefined && expansionStage === 1 && sheep.length > 4) {
    expansionStage = sheep.length > 8 ? 3 : 2;
  }

  const discovered = new Set<string>(['meadow_classic']);
  if (Array.isArray(source.discoveredBreeds)) {
    for (const item of source.discoveredBreeds) {
      if (typeof item === 'string' && item.length > 0) discovered.add(item);
    }
  }
  if (discovered.size === 1) {
    // 旧存档无图鉴字段：以当前在场成年羊的品种作为已发现基线。
    for (const savedSheep of sheep) {
      if (savedSheep.lifeStage === 'adult') discovered.add(savedSheep.breedId);
    }
  }
  const discoveredBreeds = Array.from(discovered);

  const cloudPasture: SavedSheep[] = [];
  if (Array.isArray(source.cloudPasture)) {
    for (const item of source.cloudPasture) {
      const sheepData = sanitizeSheep(item);
      if (sheepData) cloudPasture.push(sheepData);
    }
  }

  const savedAt = finiteNumber(source.savedAt, 0);

  return {
    version: 1,
    savedAt: savedAt > 0 ? savedAt : Date.now(),
    totalPlaySeconds: Math.max(0, finiteNumber(source.totalPlaySeconds, 0)),
    woolCount: nonNegativeInteger(source.woolCount, 0),
    coins: nonNegativeInteger(source.coins, 0),
    expansionStage,
    grassHealth: clampNumber(source.grassHealth, 0, 1, 1),
    settings: {
      timeMode: sanitizeTimeMode(settingsRaw.timeMode),
      powerSave: settingsRaw.powerSave === true,
    },
    sheep,
    restingWoolBalls,
    decorations,
    fences,
    gates,
    farmlands,
    discoveredBreeds,
    cloudPasture,
    decorationInventory: sanitizeDecorationInventory(source.decorationInventory),
    wishes: sanitizeWishes(source.wishes),
    completedWishCount: nonNegativeInteger(source.completedWishCount, 0),
    worldPropsSeeded: source.worldPropsSeeded === true,
    worldFencesSeeded: source.worldFencesSeeded === true,
    worldFarmlandsSeeded: source.worldFarmlandsSeeded === true,
  };
}

/* ------------------------------------------------------------------ */
/* 存储：localStorage 主存储 + IndexedDB 异步镜像                        */
/* ------------------------------------------------------------------ */

const DB_NAME = '108_sheep_save';
const DB_STORE = 'backups';
const DB_KEY = 'latest';

export class SaveSystem {
  constructor(private readonly storageKey: string = SAVE_STORAGE_KEY) {}

  /** 同步读取主存档，严格校验清洗；任何异常都静默返回 null。 */
  loadSync(): PastureSaveData | null {
    try {
      const storage = this.getStorage();
      if (!storage) return null;
      const text = storage.getItem(this.storageKey);
      if (!text) return null;
      return sanitizeSave(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** 同步写入 localStorage，并静默触发 IndexedDB 镜像备份（不阻塞调用方）。 */
  saveSync(data: PastureSaveData): boolean {
    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch {
      return false;
    }

    let written = false;
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.storageKey, serialized);
        written = true;
      }
    } catch {
      written = false;
    }

    void this.writeBackup(serialized);
    return written;
  }

  /** 仅在需要时异步读取 IndexedDB 镜像备份。 */
  async loadFromIndexedDBBackup(): Promise<PastureSaveData | null> {
    try {
      const serialized = await this.readBackup();
      if (!serialized) return null;
      return sanitizeSave(JSON.parse(serialized));
    } catch {
      return null;
    }
  }

  /** 清空主存档与镜像备份。 */
  clear(): void {
    try {
      this.getStorage()?.removeItem(this.storageKey);
    } catch {
      // 隐私模式等情况下忽略。
    }
    void this.deleteBackup();
  }

  private getStorage(): Storage | null {
    try {
      return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      return null;
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });
  }

  private async writeBackup(serialized: string): Promise<void> {
    try {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(serialized, DB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
      });
      db.close();
    } catch {
      // 镜像备份失败不影响主存档。
    }
  }

  private async readBackup(): Promise<string | null> {
    const db = await this.openDatabase();
    try {
      return await new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const request = tx.objectStore(DB_STORE).get(DB_KEY);
        request.onsuccess = () => {
          const value = request.result;
          resolve(typeof value === 'string' ? value : null);
        };
        request.onerror = () => reject(request.error ?? new Error('IndexedDB read failed'));
      });
    } finally {
      db.close();
    }
  }

  private async deleteBackup(): Promise<void> {
    try {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).delete(DB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'));
      });
      db.close();
    } catch {
      // 忽略镜像清理异常。
    }
  }
}
