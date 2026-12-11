import type { DecorationType, ExpansionStage } from '../systems/progression';
import type { TimeMode } from '../world/dayNight';

export interface DebugConsoleSnapshot {
  woolCount: number;
  coins: number;
  expansionStage: ExpansionStage;
  placedDecorationCount: number;
  sheepCount: number;
  timeMode: TimeMode;
  hour: number;
  powerSave: boolean;
  postProcessing: boolean;
  showColliders: boolean;
  showSheepPaths: boolean;
  showNavMesh: boolean;
  showEcologyInspector: boolean;
  avgPlantGrowth: number | null;
  placingType: DecorationType | null;
}

export interface DebugConsoleOptions {
  container?: HTMLElement;
  getSnapshot: () => DebugConsoleSnapshot;
  onSetPlantGrowth: (progress: number) => void;
  onAdvancePlantGrowth: (seconds: number) => void;
  onTogglePlaceDecoration: (type: DecorationType) => string;
  onSpawnThreeSakuraSaplings: () => string;
  onSetExpansionStage: (stage: ExpansionStage) => void;
  onAddWool: (amount: number) => void;
  onAddCoins: (amount: number) => void;
  onOpenWorldPanel: (kind: 'wish_board' | 'garden_cart') => void;
  onOpenCodex: () => void;
  onSetAllWoolGrowth: (growth: number) => void;
  onSpawnWoolBurst: () => void;
  onSpawnLamb: () => void;
  onPreviewAllBreeds: () => void;
  onSetTimeMode: (mode: TimeMode) => void;
  onSetHour: (hour: number | null) => void;
  onSimulateOffline: (seconds: number) => string;
  onSetPostProcessing: (enabled: boolean) => void;
  onSetPowerSave: (enabled: boolean) => void;
  onSetShowColliders: (enabled: boolean) => void;
  onSetShowSheepPaths: (enabled: boolean) => void;
  onSetShowNavMesh: (enabled: boolean) => void;
  onSetShowEcologyInspector: (enabled: boolean) => void;
  onResetView: () => void;
  onSaveNow: () => void;
  onResetSaveAndReload: () => void;
}

const ROOT_ID = 'pasture-debug-console';
const STYLE_ID = 'pasture-debug-console-style';

const STYLE = `
#${ROOT_ID} {
  --dc-bg: rgba(255, 251, 243, 0.92);
  --dc-card: rgba(246, 237, 222, 0.65);
  --dc-border: rgba(164, 144, 118, 0.28);
  --dc-text: #5a4838;
  --dc-muted: #8a7560;
  --dc-btn-bg: rgba(255, 252, 246, 0.9);
  --dc-btn-hover: rgba(246, 228, 198, 0.85);
  --dc-accent: #d68b5a;
  --dc-accent-bg: rgba(232, 165, 110, 0.24);
  --dc-accent-strong: #c97553;
  --dc-danger: #c85c52;
  --dc-danger-bg: rgba(212, 98, 86, 0.16);
  --dc-shadow: rgba(92, 74, 58, 0.18);
  position: fixed;
  right: 16px;
  top: 16px;
  bottom: 72px;
  width: 306px;
  max-height: calc(100vh - 88px);
  z-index: 34;
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--dc-bg);
  border: 1px solid var(--dc-border);
  box-shadow: 0 14px 36px var(--dc-shadow);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  color: var(--dc-text);
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transform: translateX(18px);
  transition:
    opacity 200ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 280ms ease,
    border-color 280ms ease,
    color 280ms ease;
  user-select: none;
  -webkit-user-select: none;
}
#${ROOT_ID}.dc-open {
  opacity: 1;
  pointer-events: auto;
  transform: translateX(0);
}
#${ROOT_ID}.dc-captured {
  opacity: 0 !important;
  pointer-events: none !important;
  transition: none !important;
}
#${ROOT_ID}.dc-night {
  --dc-bg: rgba(24, 34, 52, 0.90);
  --dc-card: rgba(38, 52, 78, 0.62);
  --dc-border: rgba(150, 174, 214, 0.24);
  --dc-text: #efe7d8;
  --dc-muted: #a6b7d4;
  --dc-btn-bg: rgba(42, 56, 84, 0.85);
  --dc-btn-hover: rgba(244, 192, 106, 0.20);
  --dc-accent: #f0b968;
  --dc-accent-bg: rgba(240, 185, 104, 0.24);
  --dc-accent-strong: #f0b968;
  --dc-danger: #f08a7e;
  --dc-danger-bg: rgba(240, 138, 126, 0.2);
  --dc-shadow: rgba(6, 10, 22, 0.48);
}
#${ROOT_ID} .dc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px 8px;
  border-bottom: 1px solid var(--dc-border);
  flex: 0 0 auto;
}
#${ROOT_ID} .dc-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
}
#${ROOT_ID} .dc-title {
  font-size: 13.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
}
#${ROOT_ID} .dc-kbd {
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--dc-card);
  border: 1px solid var(--dc-border);
  color: var(--dc-muted);
  font-size: 10.5px;
  font-weight: 700;
}
#${ROOT_ID} .dc-close {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dc-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color 140ms ease, color 140ms ease;
}
#${ROOT_ID} .dc-close:hover {
  background: var(--dc-btn-hover);
  color: var(--dc-text);
}
#${ROOT_ID} .dc-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dc-border);
  flex: 0 0 auto;
}
#${ROOT_ID} .dc-stat {
  background: var(--dc-card);
  border-radius: 10px;
  padding: 5px 4px;
  text-align: center;
}
#${ROOT_ID} .dc-stat-label {
  font-size: 10px;
  color: var(--dc-muted);
}
#${ROOT_ID} .dc-stat-val {
  font-size: 12px;
  font-weight: 800;
  margin-top: 1px;
}
#${ROOT_ID} .dc-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
#${ROOT_ID} .dc-body::-webkit-scrollbar {
  width: 5px;
}
#${ROOT_ID} .dc-body::-webkit-scrollbar-thumb {
  background: var(--dc-border);
  border-radius: 999px;
}
#${ROOT_ID} .dc-sec {
  background: var(--dc-card);
  border: 1px solid var(--dc-border);
  border-radius: 13px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
#${ROOT_ID} .dc-sec-title {
  font-size: 11px;
  font-weight: 800;
  color: var(--dc-muted);
  letter-spacing: 0.03em;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
#${ROOT_ID} .dc-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
#${ROOT_ID} .dc-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
#${ROOT_ID} .dc-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 5px;
}
#${ROOT_ID} .dc-grid-5 {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
}
#${ROOT_ID} .dc-btn {
  border: 1px solid var(--dc-border);
  border-radius: 9px;
  background: var(--dc-btn-bg);
  color: var(--dc-text);
  font: inherit;
  font-size: 11.5px;
  font-weight: 700;
  padding: 5.5px 6px;
  cursor: pointer;
  text-align: center;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, transform 90ms ease;
}
#${ROOT_ID} .dc-btn:hover {
  background: var(--dc-btn-hover);
}
#${ROOT_ID} .dc-btn:active {
  transform: scale(0.96);
}
#${ROOT_ID} .dc-btn--active {
  background: var(--dc-accent-bg);
  border-color: var(--dc-accent);
  color: var(--dc-accent-strong);
}
#${ROOT_ID} .dc-btn--primary {
  width: 100%;
  background: var(--dc-accent-bg);
  border-color: var(--dc-accent);
  color: var(--dc-accent-strong);
}
#${ROOT_ID} .dc-btn--primary:hover {
  background: var(--dc-btn-hover);
}
#${ROOT_ID} .dc-btn--danger {
  color: var(--dc-danger);
  border-color: var(--dc-danger-bg);
  background: var(--dc-danger-bg);
}
#${ROOT_ID} .dc-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
#${ROOT_ID} .dc-slider {
  flex: 1 1 auto;
  accent-color: var(--dc-accent);
  cursor: pointer;
  margin: 0;
}
#${ROOT_ID} .dc-slider-val {
  min-width: 38px;
  text-align: right;
  font-size: 11px;
  font-weight: 800;
  color: var(--dc-muted);
  font-variant-numeric: tabular-nums;
}
#${ROOT_ID} .dc-footer {
  flex: 0 0 auto;
  padding: 7px 12px;
  border-top: 1px solid var(--dc-border);
  font-size: 11px;
  color: var(--dc-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

let styleUsers = 0;
let styleEl: HTMLStyleElement | null = null;

function acquireStyle(): void {
  styleUsers += 1;
  if (styleEl) return;
  const existing = document.getElementById(STYLE_ID);
  if (existing instanceof HTMLStyleElement) {
    styleEl = existing;
    return;
  }
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = STYLE;
  document.head.appendChild(el);
  styleEl = el;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0 || !styleEl) return;
  styleEl.remove();
  styleEl = null;
}

function formatHour(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const h = Math.floor(normalized);
  const m = Math.floor((normalized - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 平时完全隐藏（0 HUD）的绘本风右侧悬浮调试控制台。
 * 非模态、不遮挡左侧主画面，支持通过右下角胶囊按钮或 `~` / `F9` 键呼出。
 */
export class DebugConsole {
  private readonly options: DebugConsoleOptions;
  private readonly root: HTMLElement;
  private readonly footer: HTMLDivElement;
  private readonly statStage: HTMLDivElement;
  private readonly statCoins: HTMLDivElement;
  private readonly statWool: HTMLDivElement;
  private readonly statCounts: HTMLDivElement;
  private readonly growthSlider: HTMLInputElement;
  private readonly growthVal: HTMLSpanElement;
  private readonly hourSlider: HTMLInputElement;
  private readonly hourVal: HTMLSpanElement;
  private readonly stageButtons = new Map<ExpansionStage, HTMLButtonElement>();
  private readonly timeButtons = new Map<TimeMode, HTMLButtonElement>();
  private readonly placeButtons = new Map<DecorationType, HTMLButtonElement>();
  private readonly postBtn: HTMLButtonElement;
  private readonly powerBtn: HTMLButtonElement;
  private readonly colliderBtn: HTMLButtonElement;
  private readonly pathBtn: HTMLButtonElement;
  private readonly navMeshBtn: HTMLButtonElement;
  private readonly ecologyBtn: HTMLButtonElement;
  private readonly resetBtn: HTMLButtonElement;

  private opened = false;
  private resetArmed = false;
  private resetTimer: number | null = null;
  private disposed = false;

  constructor(options: DebugConsoleOptions) {
    this.options = options;
    acquireStyle();

    this.root = document.createElement('aside');
    this.root.id = ROOT_ID;
    this.root.setAttribute('aria-label', '牧场调试控制台');

    // Header
    const header = document.createElement('div');
    header.className = 'dc-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dc-title-wrap';
    const title = document.createElement('span');
    title.className = 'dc-title';
    title.textContent = '牧场调试台';
    const kbd = document.createElement('span');
    kbd.className = 'dc-kbd';
    kbd.textContent = '~ / F9';
    titleWrap.append(title, kbd);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dc-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭 (Esc)';
    closeBtn.addEventListener('click', () => this.close());
    header.append(titleWrap, closeBtn);

    // Status bar
    const stats = document.createElement('div');
    stats.className = 'dc-stats';
    const makeStat = (label: string) => {
      const box = document.createElement('div');
      box.className = 'dc-stat';
      const l = document.createElement('div');
      l.className = 'dc-stat-label';
      l.textContent = label;
      const v = document.createElement('div');
      v.className = 'dc-stat-val';
      v.textContent = '-';
      box.append(l, v);
      stats.append(box);
      return v;
    };
    this.statStage = makeStat('阶段');
    this.statCoins = makeStat('金币');
    this.statWool = makeStat('羊毛');
    this.statCounts = makeStat('羊 / 景');

    const body = document.createElement('div');
    body.className = 'dc-body';

    // Section 1: 植物生长与造景
    const plantSec = this.section('植物生长与造景');
    const growthRow = document.createElement('div');
    growthRow.className = 'dc-slider-row';
    this.growthSlider = document.createElement('input');
    this.growthSlider.type = 'range';
    this.growthSlider.min = '0';
    this.growthSlider.max = '100';
    this.growthSlider.step = '1';
    this.growthSlider.value = '100';
    this.growthSlider.className = 'dc-slider';
    this.growthVal = document.createElement('span');
    this.growthVal.className = 'dc-slider-val';
    this.growthVal.textContent = '100%';
    this.growthSlider.addEventListener('input', () => {
      const pct = Number(this.growthSlider.value);
      this.growthVal.textContent = `${pct}%`;
      this.options.onSetPlantGrowth(pct / 100);
      this.setStatus(`植物生长进度已设为 ${pct}%`);
    });
    growthRow.append(this.growthSlider, this.growthVal);
    plantSec.append(growthRow);

    const growthBtns = document.createElement('div');
    growthBtns.className = 'dc-grid-2';
    growthBtns.append(
      this.button('幼苗 0%', () => {
        this.options.onSetPlantGrowth(0);
        this.refresh();
        this.setStatus('已切回幼苗/嫩芽态 (0%)');
      }),
      this.button('抽枝 45%', () => {
        this.options.onSetPlantGrowth(0.45);
        this.refresh();
        this.setStatus('已推进至抽枝成长期 (45%)');
      }),
      this.button('繁茂 100%', () => {
        this.options.onSetPlantGrowth(1);
        this.refresh();
        this.setStatus('全部植物已繁茂成熟 (100%)');
      }),
      this.button('推进 +1h', () => {
        this.options.onAdvancePlantGrowth(3600);
        this.refresh();
        this.setStatus('植物生长已推进 1 小时');
      }),
    );
    plantSec.append(growthBtns);

    const threeSaplings = this.button('一键种 3 棵随机樱花苗（对比差异）', () => {
      const msg = this.options.onSpawnThreeSakuraSaplings();
      this.refresh();
      this.setStatus(msg);
    }, 'dc-btn dc-btn--primary');
    plantSec.append(threeSaplings);

    const decoGrid = document.createElement('div');
    decoGrid.className = 'dc-grid-3';
    const decoList: Array<[DecorationType, string]> = [
      ['sakura_tree', '樱花苗'],
      ['green_tree', '大绿树'],
      ['flower_patch', '雏菊丛'],
      ['river_stone', '青苔石'],
      ['warm_lantern', '铁艺灯'],
      ['stone_lantern', '暖石灯'],
      ['windmill', '木风车'],
      ['wooden_fence', '木篱笆'],
      ['wooden_gate', '小木门'],
      ['wheat_field', '种小麦田'],
    ];
    for (const [type, label] of decoList) {
      const btn = this.button(label, () => {
        const msg = this.options.onTogglePlaceDecoration(type);
        this.refresh();
        this.setStatus(msg);
      });
      this.placeButtons.set(type, btn);
      decoGrid.append(btn);
    }
    plantSec.append(decoGrid);
    body.append(plantSec);

    // Section 2: 阶段与经济
    const stageSec = this.section('牧场阶段与经济');
    const stageGrid = document.createElement('div');
    stageGrid.className = 'dc-grid-3';
    for (const st of [1, 2, 3] as const) {
      const btn = this.button(`${st} 阶`, () => {
        this.options.onSetExpansionStage(st);
        this.refresh();
        this.setStatus(`已切换至第 ${st} 阶牧场`);
      });
      this.stageButtons.set(st, btn);
      stageGrid.append(btn);
    }
    stageSec.append(stageGrid);

    const econGrid = document.createElement('div');
    econGrid.className = 'dc-grid-2';
    econGrid.append(
      this.button('+20 羊毛', () => {
        this.options.onAddWool(20);
        this.refresh();
        this.setStatus('已增加 20 团羊毛');
      }),
      this.button('+200 金币', () => {
        this.options.onAddCoins(200);
        this.refresh();
        this.setStatus('已增加 200 金币');
      }),
    );
    stageSec.append(econGrid);

    const panelGrid = document.createElement('div');
    panelGrid.className = 'dc-grid-3';
    panelGrid.append(
      this.button('心愿看板', () => {
        this.options.onOpenWorldPanel('wish_board');
        this.setStatus('已打开居民心愿看板');
      }),
      this.button('园艺推车', () => {
        this.options.onOpenWorldPanel('garden_cart');
        this.setStatus('已打开园艺小推车');
      }),
      this.button('品种图鉴', () => {
        this.options.onOpenCodex();
        this.setStatus('已打开品种图鉴与云端草甸');
      }),
    );
    stageSec.append(panelGrid);
    body.append(stageSec);

    // Section 3: 小羊与羊毛
    const sheepSec = this.section('小羊与羊毛');
    const sheepGrid1 = document.createElement('div');
    sheepGrid1.className = 'dc-grid-3';
    sheepGrid1.append(
      this.button('全员满毛', () => {
        this.options.onSetAllWoolGrowth(1);
        this.setStatus('全部小羊羊毛已长满');
      }),
      this.button('全员剪光', () => {
        this.options.onSetAllWoolGrowth(0);
        this.setStatus('全部小羊羊毛已重置为 0');
      }),
      this.button('爆羊毛球', () => {
        this.options.onSpawnWoolBurst();
        this.setStatus('已爆出一簇蓬松羊毛球');
      }),
    );
    const sheepGrid2 = document.createElement('div');
    sheepGrid2.className = 'dc-grid-2';
    sheepGrid2.append(
      this.button('生成小羊羔', () => {
        this.options.onSpawnLamb();
        this.refresh();
        this.setStatus('已生成一只幼年小羊羔');
      }),
      this.button('预览 9 品种', () => {
        this.options.onPreviewAllBreeds();
        this.refresh();
        this.setStatus('已切换展示第一章 9 大品种');
      }),
    );
    sheepSec.append(sheepGrid1, sheepGrid2);
    body.append(sheepSec);

    // Section 4: 昼夜、离线与画面
    const envSec = this.section('昼夜、离线与画面');
    const timeGrid = document.createElement('div');
    timeGrid.className = 'dc-grid-5';
    const timeModes: Array<[TimeMode, string]> = [
      ['auto', '自动'],
      ['dawn', '清晨'],
      ['noon', '正午'],
      ['dusk', '黄昏'],
      ['night', '星夜'],
    ];
    for (const [mode, label] of timeModes) {
      const btn = this.button(label, () => {
        this.options.onSetTimeMode(mode);
        this.refresh();
        this.setStatus(`时段已切为「${label}」`);
      });
      this.timeButtons.set(mode, btn);
      timeGrid.append(btn);
    }
    envSec.append(timeGrid);

    const hourRow = document.createElement('div');
    hourRow.className = 'dc-slider-row';
    this.hourSlider = document.createElement('input');
    this.hourSlider.type = 'range';
    this.hourSlider.min = '0';
    this.hourSlider.max = '23.75';
    this.hourSlider.step = '0.25';
    this.hourSlider.value = '12';
    this.hourSlider.className = 'dc-slider';
    this.hourVal = document.createElement('span');
    this.hourVal.className = 'dc-slider-val';
    this.hourVal.textContent = '12:00';
    this.hourSlider.addEventListener('input', () => {
      const h = Number(this.hourSlider.value);
      this.hourVal.textContent = formatHour(h);
      this.options.onSetHour(h);
      this.setStatus(`时间已定格在 ${formatHour(h)}`);
    });
    hourRow.append(this.hourSlider, this.hourVal);
    envSec.append(hourRow);

    const offlineGrid = document.createElement('div');
    offlineGrid.className = 'dc-grid-3';
    offlineGrid.append(
      this.button('离线 +30m', () => {
        const msg = this.options.onSimulateOffline(1800);
        this.refresh();
        this.setStatus(msg);
      }),
      this.button('离线 +1.5h', () => {
        const msg = this.options.onSimulateOffline(5400);
        this.refresh();
        this.setStatus(msg);
      }),
      this.button('离线 +6h', () => {
        const msg = this.options.onSimulateOffline(21600);
        this.refresh();
        this.setStatus(msg);
      }),
    );
    envSec.append(offlineGrid);

    const renderGrid = document.createElement('div');
    renderGrid.className = 'dc-grid-2';
    this.postBtn = this.button('后期特效', () => {
      const snap = this.options.getSnapshot();
      this.options.onSetPostProcessing(!snap.postProcessing);
      this.refresh();
      this.setStatus(`后期特效已${!snap.postProcessing ? '开启' : '关闭'}`);
    });
    this.powerBtn = this.button('30fps 省电', () => {
      const snap = this.options.getSnapshot();
      this.options.onSetPowerSave(!snap.powerSave);
      this.refresh();
      this.setStatus(`省电模式已${!snap.powerSave ? '开启' : '关闭'}`);
    });
    this.colliderBtn = this.button('碰撞体积线框', () => {
      const snap = this.options.getSnapshot();
      const next = !snap.showColliders;
      this.options.onSetShowColliders(next);
      this.refresh();
      this.setStatus(next ? '已显示：橙=物件OBB · 蓝=小羊核心 · 绿=桥栏路点' : '碰撞体积线框已关闭');
    });
    this.pathBtn = this.button('小羊行动路线', () => {
      const snap = this.options.getSnapshot();
      const next = !snap.showSheepPaths;
      this.options.onSetShowSheepPaths(next);
      this.refresh();
      this.setStatus(next ? '已显示路线：蓝=喝水 · 绿=吃草 · 紫=休息 · 金=摇铃 · 粉=社交' : '小羊行动路线已关闭');
    });
    this.navMeshBtn = this.button('NavMesh 网格', () => {
      const snap = this.options.getSnapshot();
      const next = !snap.showNavMesh;
      this.options.onSetShowNavMesh(next);
      this.refresh();
      this.setStatus(next ? '已显示 Recast 3D 导航网格（含动态障碍实时挖洞）' : 'NavMesh 导航网格已关闭');
    });
    this.ecologyBtn = this.button('展开羊群花名册', () => {
      const snap = this.options.getSnapshot();
      const next = !snap.showEcologyInspector;
      this.options.onSetShowEcologyInspector(next);
      this.refresh();
      this.setStatus(next ? '已展开左侧牧场羊群花名册' : '羊群花名册已收起');
    });
    const resetViewBtn = this.button('重置视角', () => {
      this.options.onResetView();
      this.setStatus('镜头已平滑复位');
    });
    renderGrid.append(
      this.postBtn,
      this.powerBtn,
      this.colliderBtn,
      this.pathBtn,
      this.navMeshBtn,
      this.ecologyBtn,
      resetViewBtn,
    );
    envSec.append(renderGrid);
    body.append(envSec);

    // Section 5: 存档
    const saveSec = this.section('存档管理');
    const saveGrid = document.createElement('div');
    saveGrid.className = 'dc-grid-2';
    const saveBtn = this.button('立即存档', () => {
      this.options.onSaveNow();
      this.setStatus('已立即同步写入存档');
    });
    this.resetBtn = this.button('重置存档', () => this.handleResetClick(), 'dc-btn dc-btn--danger');
    saveGrid.append(saveBtn, this.resetBtn);
    saveSec.append(saveGrid);
    body.append(saveSec);

    // Footer
    this.footer = document.createElement('div');
    this.footer.className = 'dc-footer';
    this.footer.textContent = '按 ~ 或 F9 随时开关 · 不遮挡牧场操作';

    this.root.append(header, stats, body, this.footer);

    // 阻止鼠标滚轮和点击事件穿透到 3D 画布
    this.root.addEventListener('pointerdown', this.stopProp);
    this.root.addEventListener('wheel', this.stopProp, { passive: true });
    this.root.addEventListener('click', this.stopProp);

    (options.container ?? document.body).appendChild(this.root);
    this.refresh();
  }

  open(): void {
    if (this.disposed) return;
    this.opened = true;
    this.root.classList.add('dc-open');
    this.refresh();
  }

  close(): void {
    if (this.disposed) return;
    this.opened = false;
    this.root.classList.remove('dc-open');
    this.disarmReset();
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  isOpen(): boolean {
    return this.opened;
  }

  setNightTheme(isNight: boolean): void {
    this.root.classList.toggle('dc-night', isNight);
  }

  setHiddenForCapture(hidden: boolean): void {
    this.root.classList.toggle('dc-captured', hidden);
  }

  refresh(): void {
    if (this.disposed) return;
    const snap = this.options.getSnapshot();
    this.statStage.textContent = `${snap.expansionStage} 阶`;
    this.statCoins.textContent = `${snap.coins}`;
    this.statWool.textContent = `${snap.woolCount}`;
    this.statCounts.textContent = `${snap.sheepCount} / ${snap.placedDecorationCount}`;

    for (const [st, btn] of this.stageButtons) {
      btn.classList.toggle('dc-btn--active', st === snap.expansionStage);
    }
    for (const [mode, btn] of this.timeButtons) {
      btn.classList.toggle('dc-btn--active', mode === snap.timeMode);
    }
    for (const [type, btn] of this.placeButtons) {
      const active = type === snap.placingType;
      btn.classList.toggle('dc-btn--active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.postBtn.classList.toggle('dc-btn--active', snap.postProcessing);
    this.powerBtn.classList.toggle('dc-btn--active', snap.powerSave);
    this.colliderBtn.classList.toggle('dc-btn--active', snap.showColliders);
    this.pathBtn.classList.toggle('dc-btn--active', snap.showSheepPaths);
    this.navMeshBtn.classList.toggle('dc-btn--active', snap.showNavMesh);
    this.ecologyBtn.classList.toggle('dc-btn--active', snap.showEcologyInspector);

    if (snap.avgPlantGrowth !== null) {
      const pct = Math.round(snap.avgPlantGrowth * 100);
      this.growthSlider.value = String(pct);
      this.growthVal.textContent = `${pct}%`;
    } else {
      this.growthVal.textContent = '无苗';
    }

    const snappedHour = Math.round(snap.hour * 4) / 4;
    this.hourSlider.value = String(Math.min(23.75, Math.max(0, snappedHour)));
    this.hourVal.textContent = formatHour(snap.hour);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disarmReset();
    this.root.removeEventListener('pointerdown', this.stopProp);
    this.root.removeEventListener('wheel', this.stopProp);
    this.root.removeEventListener('click', this.stopProp);
    this.root.remove();
    releaseStyle();
  }

  private section(titleText: string): HTMLDivElement {
    const sec = document.createElement('div');
    sec.className = 'dc-sec';
    const title = document.createElement('div');
    title.className = 'dc-sec-title';
    title.textContent = titleText;
    sec.append(title);
    return sec;
  }

  private button(label: string, onClick: () => void, className = 'dc-btn'): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private setStatus(text: string): void {
    this.footer.textContent = text;
  }

  private handleResetClick(): void {
    if (!this.resetArmed) {
      this.resetArmed = true;
      this.resetBtn.textContent = '确认重置？';
      this.setStatus('3 秒内再次点击将清空存档并刷新页面');
      this.resetTimer = window.setTimeout(() => this.disarmReset(), 3000);
      return;
    }
    this.disarmReset();
    this.options.onResetSaveAndReload();
  }

  private disarmReset(): void {
    this.resetArmed = false;
    this.resetBtn.textContent = '重置存档';
    if (this.resetTimer !== null) {
      window.clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
  }

  private readonly stopProp = (event: Event): void => {
    event.stopPropagation();
  };
}
