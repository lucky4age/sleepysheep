/**
 * 小绵羊微缩牧场 — Step 2.3 核心经营与扩张系统
 *
 * 本模块只负责纯数据与判定：装饰物目录、羊毛经济、居民心愿池、
 * 3 阶不规则田块扩张配置与校验。不依赖 Three.js / DOM，便于 Node 单测。
 */

/* ------------------------------------------------------------------ */
/* 1. 装饰物目录与经济常量                                              */
/* ------------------------------------------------------------------ */

export type DecorationType =
  | 'sakura_tree'
  | 'green_tree'
  | 'warm_lantern'
  | 'stone_lantern'
  | 'flower_patch'
  | 'river_stone'
  | 'pasture_bell'
  | 'windmill'
  | 'wooden_fence'
  | 'wooden_gate'
  | 'wheat_field';

/** 场景中全部可移动/转向的实体类型（含不可收回的核心实景入口）。 */
export type WorldEntityType = PropAssetType | 'wish_board' | 'garden_cart';

export interface DecorationCatalogItem {
  type: DecorationType;
  name: string;
  price: number;
  /** 解锁购买所需的最低牧场阶段（1 | 2 | 3） */
  minStage: 1 | 2 | 3;
  /** 简短生态作用描述（中文，5~26 字） */
  effect: string;
  /** 占地半径（用于摆放防重叠检测） */
  footprintRadius: number;
  /** 暖色主题色（十六进制 CSS 字符串，供 UI 徽章使用） */
  accentColor: string;
}

export const DECORATION_CATALOG: readonly DecorationCatalogItem[] = [
  {
    type: 'flower_patch',
    name: '鹅黄雏菊花丛',
    price: 35,
    minStage: 1,
    effect: '吸引好奇小羊驻足觅食，助力孕育「小雏菊绒羊」',
    footprintRadius: 0.72,
    accentColor: '#e9bf49',
  },
  {
    type: 'river_stone',
    name: '手雕青苔河石',
    price: 25,
    minStage: 1,
    effect: '点缀草坡与小径转角，增添自然溪谷庭院质感',
    footprintRadius: 0.52,
    accentColor: '#8d8774',
  },
  {
    type: 'pasture_bell',
    name: '牧场小木铃铛',
    price: 30,
    minStage: 2,
    effect: '轻摇唤来羊群转场至新草坡或小院，配合木门轻松轮牧',
    footprintRadius: 0.45,
    accentColor: '#e2a94c',
  },
  {
    type: 'wooden_fence',
    name: '田园木篱笆',
    price: 15,
    minStage: 1,
    effect: '连续拖拽沿地形拉墙，围出专属小羊庭院与牧道',
    footprintRadius: 0.45,
    accentColor: '#b9895b',
  },
  {
    type: 'wooden_gate',
    name: '自适应小木门',
    price: 25,
    minStage: 1,
    effect: '自动吸附两段篱笆间的空隙，小羊经过时轻推穿行',
    footprintRadius: 0.55,
    accentColor: '#c99763',
  },
  {
    type: 'wheat_field',
    name: '田园小麦田',
    price: 10,
    minStage: 1,
    effect: '在任意干爽草地轻点种下一小块麦田，相邻自动拼成连片麦浪',
    footprintRadius: 0.78,
    accentColor: '#d9ad48',
  },
  {
    type: 'stone_lantern',
    name: '暖黄石灯',
    price: 45,
    minStage: 1,
    effect: '入夜点亮柔光，安抚怕黑小羊并孕育「路灯暖光羊」',
    footprintRadius: 0.58,
    accentColor: '#e6a95a',
  },
  {
    type: 'warm_lantern',
    name: '铁艺暖光路灯',
    price: 55,
    minStage: 1,
    effect: '夜间照亮大片草地，吸引小羊在灯下小憩打盹',
    footprintRadius: 0.56,
    accentColor: '#f0b35e',
  },
  {
    type: 'green_tree',
    name: '田园大绿树',
    price: 60,
    minStage: 1,
    effect: '蓬松绿荫随微风轻摇，为牧场增添生机与层次',
    footprintRadius: 1.05,
    accentColor: '#6f9d4c',
  },
  {
    type: 'sakura_tree',
    name: '特别樱花树',
    price: 70,
    minStage: 1,
    effect: '轻洒落樱花瓣，陪伴温柔小羊长成「落樱粉绒羊」',
    footprintRadius: 1.05,
    accentColor: '#e89ab0',
  },
  {
    type: 'windmill',
    name: '微缩木风车',
    price: 95,
    minStage: 2,
    effect: '随微风缓缓转动叶片，为溪畔牧场增添田园生机',
    footprintRadius: 0.98,
    accentColor: '#b88c5a',
  },
];

/** 1 团羊毛可直接兑换的金币数；心愿奖励通常高于此价，鼓励完成订单。 */
export const WOOL_TO_COINS_RATE = 5;

const DECORATION_BY_TYPE: ReadonlyMap<DecorationType, DecorationCatalogItem> = new Map(
  DECORATION_CATALOG.map((item) => [item.type, item] as const),
);

export function isDecorationType(value: unknown): value is DecorationType {
  return typeof value === 'string' && DECORATION_BY_TYPE.has(value as DecorationType);
}

export function isWorldEntityType(value: unknown): value is WorldEntityType {
  return isPropAssetType(value) || value === 'wish_board' || value === 'garden_cart';
}

export function getWorldEntityDisplayName(type: WorldEntityType): string {
  if (type === 'wish_board') return '居民心愿木看板';
  if (type === 'garden_cart') return '园艺小推车';
  return getDecorationCatalogItem(type).name;
}

export function getWorldEntityFootprintRadius(type: WorldEntityType): number {
  if (type === 'wish_board') return 0.78;
  if (type === 'garden_cart') return 0.76;
  return getDecorationCatalogItem(type).footprintRadius;
}

export function getDecorationCatalogItem(type: DecorationType): DecorationCatalogItem {
  const item = DECORATION_BY_TYPE.get(type);
  if (!item) {
    throw new Error(`Unknown decoration type: ${String(type)}`);
  }
  return item;
}

/* ------------------------------------------------------------------ */
/* 1b. 装饰资产类型、随机个体与植物生长周期                              */
/* ------------------------------------------------------------------ */

/**
 * 场景里可摆放的点状单格道具资产：目录内除拉墙篱笆、小木门与动态麦田之外的全部装饰。
 */
export type PropAssetType = Exclude<DecorationType, 'wooden_fence' | 'wooden_gate' | 'wheat_field'>;

/** 线状 / 双端点吸附类装饰：连续拖拽拉墙的木篱笆与自适应小木门。 */
export type LinearDecorationType = 'wooden_fence' | 'wooden_gate';

export function isLinearDecorationType(value: unknown): value is LinearDecorationType {
  return value === 'wooden_fence' || value === 'wooden_gate';
}

/** 动态耕地 / 麦田地块类装饰：按矩形地块自由划块，独立存档与离线生长。 */
export type FarmlandDecorationType = 'wheat_field';

export function isFarmlandDecorationType(value: unknown): value is FarmlandDecorationType {
  return value === 'wheat_field';
}

export function isPropAssetType(value: unknown): value is PropAssetType {
  return isDecorationType(value)
    && !isLinearDecorationType(value)
    && !isFarmlandDecorationType(value);
}

/** 植物生长进度达到该值时，才开始发挥完整生态浸润作用。 */
export const PLANT_ECOLOGY_THRESHOLD = 0.65;

const HOUR_SECONDS = 3600;

/** 动态麦田从嫩绿秧苗长成金黄饱满麦浪所需秒数（2 小时）。 */
export const FARMLAND_GROWTH_SECONDS = 2 * HOUR_SECONDS;

/**
 * 植物从幼苗长到成熟所需的秒数。
 * 非植物类道具（路灯、风车、溪石等）不在表中，生长周期为 0。
 */
const PLANT_GROWTH_SECONDS: Readonly<Record<string, number>> = {
  sakura_tree: 3 * HOUR_SECONDS,
  green_tree: 3 * HOUR_SECONDS,
  flower_patch: 1.5 * HOUR_SECONDS,
  wheat_field: FARMLAND_GROWTH_SECONDS,
};

/** 返回该道具从幼苗长到成熟所需秒数；非植物返回 0。 */
export function getPlantGrowthSeconds(type: string): number {
  const seconds = PLANT_GROWTH_SECONDS[type];
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/** 是否为会经历生长周期的植物类装饰。 */
export function isPlantDecorationType(type: string): boolean {
  return getPlantGrowthSeconds(type) > 0;
}

/**
 * 植物是否已发挥完整生态作用。
 * 非植物恒为 true；植物需 growthProgress >= {@link PLANT_ECOLOGY_THRESHOLD}，
 * 未提供进度时按已成熟处理（兼容旧存档）。
 */
export function isPlantEcologicallyActive(type: string, growthProgress?: number): boolean {
  if (!isPlantDecorationType(type)) return true;
  return (growthProgress ?? 1) >= PLANT_ECOLOGY_THRESHOLD;
}

/** 生成 [1, 0x7fffffff] 范围内的随机 32 位正整数，作为装饰物的持久随机种子。 */
export function createDecorationSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff) + 1;
}

/**
 * 由装饰 id 确定性派生种子（FNV-1a 32 位哈希后截取 31 位），
 * 用于旧存档缺少 seed 时补齐，保证同一 id 永远得到同一形态。
 */
export function deriveDecorationSeed(id: string): number {
  const text = typeof id === 'string' ? id : String(id);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash & 0x7fffffff) || 1;
}

/* ------------------------------------------------------------------ */
/* 2. 居民心愿系统                                                      */
/* ------------------------------------------------------------------ */

export type WishKind = 'wool' | 'adopt';

export interface ResidentWish {
  id: string;
  residentName: string;
  title: string;
  description: string;
  kind: WishKind;
  /** kind === 'wool' 时需要交付的羊毛团数 */
  woolRequired?: number;
  /** kind === 'adopt' 时要求送养的成年羊品种 id（undefined 表示任意成年羊） */
  breedRequired?: string;
  rewardCoins: number;
  /** 视觉小纸条倾斜角度与色系，用于 3D 木看板和 UI */
  noteTint: string;
}

/** 看板同时最多悬挂的心愿数。 */
export const MAX_ACTIVE_WISHES = 3;

interface WishTemplate {
  key: string;
  residentName: string;
  title: string;
  description: string;
  kind: WishKind;
  woolRequired?: number;
  breedRequired?: string;
  rewardCoins: number;
  noteTint: string;
}

/**
 * 心愿模板池：8 条毛线心愿（3~12 团，25~85 金币）+ 4 条领养心愿（75~140 金币）。
 * 毛线心愿奖励略高于直接卖毛，确保完成心愿比单卖更划算。
 */
const WISH_TEMPLATES: readonly WishTemplate[] = [
  {
    key: 'seamstress_awu',
    residentName: '裁缝婆婆·阿梧',
    title: '想给孙女织一条云朵围巾',
    description: '挑一挑最软的白绒团，织成冬天里最暖的一条围巾。',
    kind: 'wool',
    woolRequired: 4,
    rewardCoins: 32,
    noteTint: '#f6e3d5',
  },
  {
    key: 'painter_xiaolin',
    residentName: '绘本画家·小林',
    title: '做软绵绵羊毛毡小书签缺几团白绒',
    description: '把一小团羊毛夹进书页，翻页时都是牧场的味道。',
    kind: 'wool',
    woolRequired: 6,
    rewardCoins: 46,
    noteTint: '#e7eef4',
  },
  {
    key: 'baker_laozhou',
    residentName: '面包师·老周',
    title: '冬天快到了，想做一双暖烘烘的羊毛护腕',
    description: '揉完面团的手总是凉凉的，羊毛护腕正合适。',
    kind: 'wool',
    woolRequired: 8,
    rewardCoins: 62,
    noteTint: '#f3e0c8',
  },
  {
    key: 'postman_ayuan',
    residentName: '邮差·阿远',
    title: '给山谷里的信箱垫一层柔软毛绒',
    description: '信纸落进去的时候，会发出轻轻的噗一声。',
    kind: 'wool',
    woolRequired: 5,
    rewardCoins: 38,
    noteTint: '#e9efe2',
  },
  {
    key: 'musician_suqing',
    residentName: '音乐家·苏晴',
    title: '想给八音盒垫一块静音羊毛垫',
    description: '这样夜深弹起琴来，不会惊扰打盹的小羊。',
    kind: 'wool',
    woolRequired: 10,
    rewardCoins: 78,
    noteTint: '#eee3f1',
  },
  {
    key: 'teahouse_azhu',
    residentName: '茶馆老板·阿竹',
    title: '给窗台小猫铺一个蓬松毛团坐垫',
    description: '小猫挑床得很，只认最软的那一团。',
    kind: 'wool',
    woolRequired: 7,
    rewardCoins: 54,
    noteTint: '#e6efe9',
  },
  {
    key: 'traveler_alan',
    residentName: '织毛衣的旅人·阿岚',
    title: '给小羊织一顶生日小帽，只差三团软毛',
    description: '路过牧场时，想给今天过生日的小羊留个礼物。',
    kind: 'wool',
    woolRequired: 3,
    rewardCoins: 25,
    noteTint: '#f7e8e6',
  },
  {
    key: 'teacher_amo',
    residentName: '溪谷学堂·阿墨老师',
    title: '给孩子们做羊毛毡小羊教具，需要十二团白绒',
    description: '让孩子们亲手摸到云朵一样的羊毛。',
    kind: 'wool',
    woolRequired: 12,
    rewardCoins: 85,
    noteTint: '#e3eddf',
  },
  {
    key: 'carpenter_chenshu',
    residentName: '溪边木匠·陈叔',
    title: '想领养一只温顺的成年小羊陪我守着木屋',
    description: '木屋太安静了，想有个毛茸茸的邻居。',
    kind: 'adopt',
    rewardCoins: 75,
    noteTint: '#e8dfd2',
  },
  {
    key: 'florist_kui',
    residentName: '花店姑娘·小葵',
    title: '好想迎接一只「小雏菊绒羊」住在花房院子里',
    description: '花房院子空着一角，正适合一只奶白绒绒的小羊。',
    kind: 'adopt',
    breedRequired: 'daisy_fluff',
    rewardCoins: 115,
    noteTint: '#f6efd8',
  },
  {
    key: 'painter_zhixia',
    residentName: '枫林画家·知夏',
    title: '若有一只「落樱粉绒羊」相伴写生就好了',
    description: '樱花粉的绒毛最衬溪谷的春天，想把它画下来。',
    kind: 'adopt',
    breedRequired: 'sakura_blush',
    rewardCoins: 125,
    noteTint: '#f8e3ea',
  },
  {
    key: 'lampkeeper_lin',
    residentName: '守灯老人·老林',
    title: '夜里看灯有些孤单，想领养一只「路灯暖光羊」',
    description: '两盏灯并排亮着，夜路就会显得不那么长。',
    kind: 'adopt',
    breedRequired: 'lantern_glow',
    rewardCoins: 135,
    noteTint: '#efe6d8',
  },
];

function cloneWish(wish: ResidentWish): ResidentWish {
  return { ...wish };
}

function makeWish(
  template: WishTemplate,
  completedCount: number,
  index: number,
  usedIds: Set<string>,
): ResidentWish {
  const base = `wish-${template.key}-${completedCount}-${index}`;
  let id = base;
  let suffix = 1;
  while (usedIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);

  const wish: ResidentWish = {
    id,
    residentName: template.residentName,
    title: template.title,
    description: template.description,
    kind: template.kind,
    rewardCoins: template.rewardCoins,
    noteTint: template.noteTint,
  };
  if (template.kind === 'wool' && template.woolRequired !== undefined) {
    wish.woolRequired = template.woolRequired;
  }
  if (template.kind === 'adopt' && template.breedRequired !== undefined) {
    wish.breedRequired = template.breedRequired;
  }
  return wish;
}

/**
 * 开局 3 条心愿：两条较轻的毛线心愿（4 团、5 团），
 * 第三条为任意成年羊的领养心愿，保证新手能平滑完成第一条心愿。
 */
export function createInitialWishes(): ResidentWish[] {
  const usedIds = new Set<string>();
  const wishes: ResidentWish[] = [];
  for (const key of ['seamstress_awu', 'postman_ayuan', 'carpenter_chenshu']) {
    const template = WISH_TEMPLATES.find((item) => item.key === key);
    if (!template) continue;
    wishes.push(makeWish(template, 0, wishes.length, usedIds));
  }
  return wishes;
}

/** 领养心愿至少要在新手完成前 2 条心愿之后才会补充上看板。 */
const ADOPT_UNLOCK_COMPLETED = 2;

function isTemplateVisible(
  template: WishTemplate,
  stage: 1 | 2 | 3,
  completedCount: number,
  discoveredBreeds: ReadonlySet<string>,
): boolean {
  if (template.kind === 'adopt' && completedCount < ADOPT_UNLOCK_COMPLETED) return false;
  // 特色品种领养：未发现的品种在阶段 1 不出现，避免前期卡死。
  if (
    template.kind === 'adopt'
    && template.breedRequired !== undefined
    && stage === 1
    && !discoveredBreeds.has(template.breedRequired)
  ) {
    return false;
  }
  return true;
}

/**
 * 排序权重：数值越小越优先。
 * - 已发现品种的领养心愿最优先，其次任意品种领养；
 * - 未发现品种的领养心愿排到毛线心愿之后，只作补充；
 * - 毛线心愿按所需团数从轻到重排列。
 */
function wishPriority(template: WishTemplate, discoveredBreeds: ReadonlySet<string>): number {
  if (template.kind === 'adopt') {
    if (template.breedRequired === undefined) return 5;
    return discoveredBreeds.has(template.breedRequired) ? 4 : 60;
  }
  return 10 + (template.woolRequired ?? 0);
}

/**
 * 补足看板心愿至 3 条：避开与当前心愿重复的标题，
 * 领养心愿只在此前至少完成 2 条心愿后出现，并优先选择已发现的品种。
 */
export function replenishWishes(
  current: ReadonlyArray<ResidentWish>,
  stage: 1 | 2 | 3,
  completedCount: number,
  discoveredBreeds: ReadonlySet<string>,
): ResidentWish[] {
  const result = current.map(cloneWish);
  if (result.length >= MAX_ACTIVE_WISHES) return result;

  const completed = Number.isFinite(completedCount) ? Math.max(0, Math.floor(completedCount)) : 0;
  const usedTitles = new Set(result.map((wish) => wish.title));
  const usedIds = new Set(result.map((wish) => wish.id));

  const candidates = WISH_TEMPLATES
    .filter((template) => !usedTitles.has(template.title))
    .filter((template) => isTemplateVisible(template, stage, completed, discoveredBreeds))
    .map((template) => ({ template, priority: wishPriority(template, discoveredBreeds) }))
    .sort((a, b) => a.priority - b.priority || a.template.key.localeCompare(b.template.key));

  const append = (template: WishTemplate): void => {
    result.push(makeWish(template, completed, result.length, usedIds));
    usedTitles.add(template.title);
  };

  for (const { template } of candidates) {
    if (result.length >= MAX_ACTIVE_WISHES) break;
    append(template);
  }

  // 兜底：阶段 / 领养限制导致候选不足时，用未重复的毛线心愿补满。
  if (result.length < MAX_ACTIVE_WISHES) {
    for (const template of WISH_TEMPLATES) {
      if (result.length >= MAX_ACTIVE_WISHES) break;
      if (template.kind !== 'wool' || usedTitles.has(template.title)) continue;
      append(template);
    }
  }

  return result;
}

/** 羊毛数量是否足够完成该毛线心愿。 */
export function canFulfillWoolWish(wish: ResidentWish, woolCount: number): boolean {
  if (wish.kind !== 'wool') return false;
  const required = wish.woolRequired ?? 0;
  if (required <= 0) return false;
  return Number.isFinite(woolCount) && woolCount >= required;
}

/**
 * 找出可以送养的成年羊。
 * 牧场只剩 1 只羊时禁止送养（不能把最后一只羊送走）；
 * 其余情况仅保留成年羊，并在指定品种时按品种过滤。
 */
export function findEligibleSheepForWish(
  wish: ResidentWish,
  sheepList: ReadonlyArray<{ id: number; lifeStage: 'lamb' | 'adult'; breedId: string }>,
): Array<{ id: number; breedId: string }> {
  if (wish.kind !== 'adopt') return [];
  if (sheepList.length <= 1) return [];

  const breedRequired = typeof wish.breedRequired === 'string' && wish.breedRequired.length > 0
    ? wish.breedRequired
    : null;

  const eligible: Array<{ id: number; breedId: string }> = [];
  for (const sheep of sheepList) {
    if (sheep.lifeStage !== 'adult') continue;
    if (breedRequired !== null && sheep.breedId !== breedRequired) continue;
    eligible.push({ id: sheep.id, breedId: sheep.breedId });
  }
  return eligible;
}

/* ------------------------------------------------------------------ */
/* 3. 3 阶不规则田块扩张                                                */
/* ------------------------------------------------------------------ */

export type ExpansionStage = 1 | 2 | 3;

export interface StageConfig {
  stage: ExpansionStage;
  name: string;
  subtitle: string;
  maxSheep: number;
  defaultCameraDistance: number;
  panBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface ExpansionRequirement {
  targetStage: 2 | 3;
  targetName: string;
  targetMaxSheep: number;
  wishesRequired: number;
  breedsRequired: number;
  decorationsRequired: number;
  coinCost: number;
  storyText: string;
}

export interface ExpansionCheckResult {
  canExpand: boolean;
  requirement: ExpansionRequirement | null;
  progress: {
    wishes: { current: number; required: number; met: boolean };
    breeds: { current: number; required: number; met: boolean };
    decorations: { current: number; required: number; met: boolean };
    coins: { current: number; required: number; met: boolean };
  } | null;
}

const STAGE_CONFIGS: Record<ExpansionStage, StageConfig> = {
  1: {
    stage: 1,
    name: '中央大草甸',
    subtitle: '完整开阔的嫩绿草甸，泥土小路从下边缘轻缓穿过',
    maxSheep: 4,
    defaultCameraDistance: 12.6,
    panBounds: { minX: -1.4, maxX: 6.6, minZ: -5.6, maxZ: 2.0 },
  },
  2: {
    stage: 2,
    name: '东南麦田谷地',
    subtitle: '向东南翻开柔雾，迎来大片金黄麦浪与自由耕作谷地',
    maxSheep: 8,
    defaultCameraDistance: 13.2,
    panBounds: { minX: -1.6, maxX: 8.4, minZ: -5.6, maxZ: 7.2 },
  },
  3: {
    stage: 3,
    name: '春樱溪谷完整牧场',
    subtitle: '修桥跨溪解锁西北樱花丘陵，三倍大田园自由拖动漫游',
    maxSheep: 12,
    defaultCameraDistance: 14.4,
    panBounds: { minX: -13.6, maxX: 8.4, minZ: -6.8, maxZ: 7.2 },
  },
};

const EXPANSION_REQUIREMENTS: Record<2 | 3, ExpansionRequirement> = {
  2: {
    targetStage: 2,
    targetName: '东南麦田谷地',
    targetMaxSheep: 8,
    wishesRequired: 2,
    breedsRequired: 2,
    decorationsRequired: 1,
    coinCost: 80,
    storyText: '东南方的晨雾缓缓退散，一片金黄摇曳的麦田谷地正在苏醒',
  },
  3: {
    targetStage: 3,
    targetName: '春樱溪谷完整牧场',
    targetMaxSheep: 12,
    wishesRequired: 5,
    breedsRequired: 4,
    decorationsRequired: 3,
    coinCost: 180,
    storyText: '小木桥跨过钴蓝溪流，西北方的连绵樱花丘陵为你敞开怀抱',
  },
};

export function getStageConfig(stage: ExpansionStage): StageConfig {
  const config = STAGE_CONFIGS[stage] ?? STAGE_CONFIGS[1];
  return { ...config, panBounds: { ...config.panBounds } };
}

export function getNextExpansionRequirement(stage: ExpansionStage): ExpansionRequirement | null {
  if (stage === 1) return { ...EXPANSION_REQUIREMENTS[2] };
  if (stage === 2) return { ...EXPANSION_REQUIREMENTS[3] };
  return null;
}

function progressEntry(current: number, required: number): { current: number; required: number; met: boolean } {
  const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.floor(current)) : 0;
  return { current: safeCurrent, required, met: safeCurrent >= required };
}

/**
 * 校验当前阶段是否满足扩张条件。
 * 已到阶段 3 时返回空 requirement / progress，且 canExpand 为 false。
 */
export function evaluateExpansion(
  stage: ExpansionStage,
  state: {
    completedWishCount: number;
    discoveredBreedCount: number;
    placedDecorationCount: number;
    coins: number;
  },
): ExpansionCheckResult {
  const requirement = getNextExpansionRequirement(stage);
  if (!requirement) {
    return { canExpand: false, requirement: null, progress: null };
  }

  const progress = {
    wishes: progressEntry(state.completedWishCount, requirement.wishesRequired),
    breeds: progressEntry(state.discoveredBreedCount, requirement.breedsRequired),
    decorations: progressEntry(state.placedDecorationCount, requirement.decorationsRequired),
    coins: progressEntry(state.coins, requirement.coinCost),
  };

  const canExpand = progress.wishes.met
    && progress.breeds.met
    && progress.decorations.met
    && progress.coins.met;

  return { canExpand, requirement, progress };
}
