import type { SheepBreedVisual } from './sheepMesh';
import type { SheepEnvironmentExposure } from '../systems/saveSystem';

export type SheepBreedId =
  | 'meadow_classic'
  | 'daisy_fluff'
  | 'stream_ripple'
  | 'sakura_blush'
  | 'wheat_caramel'
  | 'cloud_cotton'
  | 'dawn_peach'
  | 'dusk_amber'
  | 'lantern_glow';

export type SheepTraitId =
  | 'curious'
  | 'playful'
  | 'gentle'
  | 'foodie'
  | 'breezy'
  | 'early_bird'
  | 'dreamy'
  | 'clingy';

export interface SheepTraitDefinition {
  readonly id: SheepTraitId;
  readonly name: string;
  readonly subtitle: string;
  readonly affinityBreed: SheepBreedId;
  readonly exposureKey: keyof SheepEnvironmentExposure;
  /** 0..1 活泼度基准，用于 AI 散步速度微调 */
  readonly baseActivity: number;
}

export interface SheepBreedDefinition {
  readonly id: SheepBreedId;
  readonly name: string;
  readonly woolProductName: string;
  readonly conditionText: string;
  readonly hintText: string;
  readonly requiredTrait: SheepTraitId | null;
  readonly visual: SheepBreedVisual;
}

/** 幼年小羊羔长大所需的现实秒数（16 小时，支持离线累计）。 */
export const LAMB_GROWTH_SECONDS = 16 * 3600;
/** 在契合环境 / 时段累计满 6 小时，即可染出完整特色品种。 */
export const AFFINITY_THRESHOLD_SECONDS = 6 * 3600;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** 8 种天生性格：各自偏好一处田园角落，并决定成年后是否有资质长成特色羊。 */
export const SHEEP_TRAITS: readonly SheepTraitDefinition[] = [
  {
    id: 'curious',
    name: '爱追蝴蝶',
    subtitle: '好奇心强，喜欢在雏菊花丛边兜圈',
    affinityBreed: 'daisy_fluff',
    exposureKey: 'daisy',
    baseActivity: 0.86,
  },
  {
    id: 'playful',
    name: '爱玩水',
    subtitle: '活泼好动，总想踩着小溪的水花跑',
    affinityBreed: 'stream_ripple',
    exposureKey: 'stream',
    baseActivity: 0.96,
  },
  {
    id: 'gentle',
    name: '安静爱美',
    subtitle: '温柔安静，最爱靠在樱花树下打盹',
    affinityBreed: 'sakura_blush',
    exposureKey: 'sakura',
    baseActivity: 0.44,
  },
  {
    id: 'foodie',
    name: '贪吃',
    subtitle: '大胃王，闻到麦香就会摇摇晃晃走过去',
    affinityBreed: 'wheat_caramel',
    exposureKey: 'wheat',
    baseActivity: 0.62,
  },
  {
    id: 'breezy',
    name: '雨天兴奋',
    subtitle: '洒脱随性，喜欢追着浮云的影子小跑',
    affinityBreed: 'cloud_cotton',
    exposureKey: 'cloud',
    baseActivity: 0.74,
  },
  {
    id: 'early_bird',
    name: '早起打卡',
    subtitle: '勤快的清晨小闹钟，天一亮就想去露水草地',
    affinityBreed: 'dawn_peach',
    exposureKey: 'dawn',
    baseActivity: 0.82,
  },
  {
    id: 'dreamy',
    name: '爱看风景',
    subtitle: '慢吞吞地沿着泥土小路看云，一走就是半天',
    affinityBreed: 'dusk_amber',
    exposureKey: 'dusk',
    baseActivity: 0.38,
  },
  {
    id: 'clingy',
    name: '怕黑粘人',
    subtitle: '天一黑就想挨着暖黄的路灯取暖',
    affinityBreed: 'lantern_glow',
    exposureKey: 'nightLantern',
    baseActivity: 0.34,
  },
];

const TRAIT_FALLBACK: SheepTraitDefinition = SHEEP_TRAITS[0];

/** 第一章「春樱溪谷草甸」9 大纯正田园品种（顺序与图鉴 3×3 网格一致）。 */
export const SHEEP_BREEDS: readonly SheepBreedDefinition[] = [
  {
    id: 'meadow_classic',
    name: '黑鼻原野羊',
    woolProductName: '原野白绒',
    conditionText: '在中央嫩绿草甸上安稳长大，任何性格都能长成的经典原野羊。',
    hintText: '一只普通的小羊在柔软草甸上慢慢长大，也会是牧场最温柔的底色。',
    requiredTrait: null,
    visual: {
      woolColor: 0xfaf5ea,
      tipColor: 0xfefaf2,
      sheenTint: 0xfff1d6,
      ornament: 'none',
    },
  },
  {
    id: 'daisy_fluff',
    name: '小雏菊绒羊',
    woolProductName: '雏菊花绒',
    conditionText: '常爱在黄花丛密集处觅食，奶油白毛团里会点缀细碎鹅黄雏菊。',
    hintText: '如果有只小羊总在雏菊花丛边兜圈，或许它正悄悄染上鹅黄色的花绒。',
    requiredTrait: 'curious',
    visual: {
      woolColor: 0xfbf6e8,
      tipColor: 0xf6e6a6,
      sheenTint: 0xfff2b8,
      ornament: 'daisy',
    },
  },
  {
    id: 'stream_ripple',
    name: '溪畔水波羊',
    woolProductName: '清凉水波绒',
    conditionText: '常在钴蓝小溪沿岸或小桥边涉水，毛尖会泛起清透水蓝微光。',
    hintText: '爱玩水的小羊若总在溪边踩水花，毛尖也许会凝出凉凉的水波蓝。',
    requiredTrait: 'playful',
    visual: {
      woolColor: 0xf1f7fa,
      tipColor: 0xaedbf0,
      sheenTint: 0xbde8ff,
      ornament: 'droplet',
    },
  },
  {
    id: 'sakura_blush',
    name: '落樱粉绒羊',
    woolProductName: '落樱软绒',
    conditionText: '长久待在特别的粉红樱花树下、花瓣飘落处，会染上温柔樱花粉。',
    hintText: '安静的小羊喜欢靠在樱花树下，飘落的花瓣似乎会在毛团上留下粉色。',
    requiredTrait: 'gentle',
    visual: {
      woolColor: 0xfdf2f5,
      tipColor: 0xf5b6c9,
      sheenTint: 0xffd4e2,
      ornament: 'sakura',
    },
  },
  {
    id: 'wheat_caramel',
    name: '麦穗焦糖羊',
    woolProductName: '暖金麦穗丝',
    conditionText: '常在右下金黄麦田打滚啃麦，会长出烤面包般的暖金焦糖厚卷毛。',
    hintText: '贪吃的小羊闻着麦香打滚，久而久之，毛团也许会变成暖烘烘的焦糖色。',
    requiredTrait: 'foodie',
    visual: {
      woolColor: 0xf6e4c1,
      tipColor: 0xdca053,
      sheenTint: 0xffd796,
      fluffBoost: 1.06,
      scaleBias: 1.08,
      ornament: 'none',
    },
  },
  {
    id: 'cloud_cotton',
    name: '晴天云朵羊',
    woolProductName: '蓬松云朵绒',
    conditionText: '常在浮云投影与阵雨下活动，会蓬松得像一朵泛着淡蓝微光的棉花糖。',
    hintText: '喜欢追着云影跑的小羊，被云朵的影子罩久了，会不会也变成一颗云？',
    requiredTrait: 'breezy',
    visual: {
      woolColor: 0xf5f8fd,
      tipColor: 0xd7e7fb,
      sheenTint: 0xd8ecff,
      fluffBoost: 1.14,
      ornament: 'none',
    },
  },
  {
    id: 'dawn_peach',
    name: '朝露蜜桃羊',
    woolProductName: '朝露丝绒',
    conditionText: '清晨日出时段常在露水草地活动，绒毛会晕出晨曦蜜桃粉与淡金渐变。',
    hintText: '勤快的小羊爱在清晨的露水草地打转，晨光与露珠也许会把毛尖染成蜜桃色。',
    requiredTrait: 'early_bird',
    visual: {
      woolColor: 0xfdf0e7,
      tipColor: 0xf7b99b,
      sheenTint: 0xffd9be,
      ornament: 'droplet',
    },
  },
  {
    id: 'dusk_amber',
    name: '晚霞暖橘羊',
    woolProductName: '晚霞暖绒',
    conditionText: '黄昏日落时段常在泥路或坡顶散步，会像被夕阳染透的暖橘珊瑚绒。',
    hintText: '慢吞吞看风景的小羊爱在黄昏散步，落日或许会为它披上暖橘色的毛毯。',
    requiredTrait: 'dreamy',
    visual: {
      woolColor: 0xfae7d6,
      tipColor: 0xea8f5e,
      sheenTint: 0xffb886,
      ornament: 'none',
    },
  },
  {
    id: 'lantern_glow',
    name: '路灯暖光羊',
    woolProductName: '星光暖绒',
    conditionText: '夜晚依偎在玩家摆放的小路灯或石灯下，会变成一盏会走路的暖光小夜灯。',
    hintText: '怕黑的小羊若总在夜里挨着路灯取暖，暖黄灯光也许会揉进它的毛里。',
    requiredTrait: 'clingy',
    visual: {
      woolColor: 0xfef4d3,
      tipColor: 0xf6cf73,
      sheenTint: 0xffe096,
      emissiveGlow: 0.16,
      ornament: 'none',
    },
  },
];

const BREED_BY_ID = new Map<string, SheepBreedDefinition>(
  SHEEP_BREEDS.map((breed) => [breed.id, breed]),
);
const TRAIT_BY_ID = new Map<string, SheepTraitDefinition>(
  SHEEP_TRAITS.map((trait) => [trait.id, trait]),
);

export function isSheepTraitId(value: unknown): value is SheepTraitId {
  return typeof value === 'string' && TRAIT_BY_ID.has(value);
}

export function isSheepBreedId(value: unknown): value is SheepBreedId {
  return typeof value === 'string' && BREED_BY_ID.has(value);
}

export function getBreedById(id: string): SheepBreedDefinition {
  return BREED_BY_ID.get(id) ?? BREED_BY_ID.get('meadow_classic')!;
}

export function getTraitById(id: string): SheepTraitDefinition {
  return TRAIT_BY_ID.get(id) ?? TRAIT_FALLBACK;
}

/** 基于 seed 确定性选择 8 种性格之一，用于旧存档兼容。 */
export function pickTraitForSeed(seed: number): SheepTraitId {
  let h = (Math.trunc(seed) ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return SHEEP_TRAITS[h % SHEEP_TRAITS.length].id;
}

export interface LambTintResult {
  targetBreedId: SheepBreedId;
  tintProgress: number;
  qualified: boolean;
}

/**
 * 幼年小羊羔的实时渐染评估：
 * 读取性格契合环境的累计浸润秒数，换算 0..1 渐染进度与是否达到定型资质。
 */
export function evaluateLambTint(
  traitId: SheepTraitId,
  exposure: SheepEnvironmentExposure,
): LambTintResult {
  const trait = getTraitById(traitId);
  const sec = Number.isFinite(exposure[trait.exposureKey])
    ? exposure[trait.exposureKey]
    : 0;
  const tintProgress = clamp01(sec / AFFINITY_THRESHOLD_SECONDS);
  const qualified = tintProgress >= 0.85;
  const targetBreedId: SheepBreedId =
    tintProgress > 0.02 ? trait.affinityBreed : 'meadow_classic';
  return { targetBreedId, tintProgress, qualified };
}

/** 成年定型：性格契合且浸润达标才长成特色品种，否则平安长成普通原野羊。 */
export function resolveAdultBreed(
  traitId: SheepTraitId,
  exposure: SheepEnvironmentExposure,
): SheepBreedId {
  const result = evaluateLambTint(traitId, exposure);
  return result.qualified ? getTraitById(traitId).affinityBreed : 'meadow_classic';
}
