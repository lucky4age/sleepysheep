import type { SheepInspectorSnapshot } from '../entities/sheepAI';
import type { DayPeriod } from '../world/dayNight';
import { getBreedById, getTraitById } from '../entities/sheepBreeds';

/** 弱 HUD 牧场生态控件的实时总览数据。 */
export interface EcologyInspectorData {
  hour: number;
  period: DayPeriod;
  averageGrassLush: number;
  sheep: SheepInspectorSnapshot[];
  /** 当前在 3D 场景中被选中的小羊 id；用于卡片展开与反向点选同步。 */
  selectedSheepId?: number | null;
  /** 当前镜头持续跟踪中的小羊 id；用于在「聚焦」按钮边框显示暖金流光光带。 */
  followedSheepId?: number | null;
}

export interface EcologyInspectorOptions {
  container?: HTMLElement;
  getData: () => EcologyInspectorData;
  onClose?: () => void;
  /** 点击卡片反向选中 / 取消选中（再次点击已选中卡片传 null）。 */
  onSelectSheep?: (sheepId: number | null) => void;
  /** 点击「聚焦」：镜头平滑飞向该小羊。 */
  onFocusSheep?: (sheepId: number) => void;
  /** 花名册展开 / 收起变化时通知（供调试控制台同步按钮状态）。 */
  onRosterChange?: (open: boolean) => void;
}

const ROOT_ID = 'ecology-inspector';
const STYLE_ID = 'ecology-inspector-style';

const STYLE = `
#${ROOT_ID} {
  --ei-bg: rgba(255, 251, 243, 0.92);
  --ei-card: rgba(246, 237, 222, 0.65);
  --ei-border: rgba(164, 144, 118, 0.28);
  --ei-text: #5a4838;
  --ei-muted: #8a7560;
  --ei-accent: #d68b5a;
  --ei-accent-bg: rgba(232, 165, 110, 0.24);
  --ei-track: rgba(120, 100, 80, 0.16);
  --ei-tick: rgba(74, 58, 44, 0.62);
  --ei-shadow: rgba(92, 74, 58, 0.18);
  --ei-grass: #68ae4c;
  --ei-water: #4da6d6;
  --ei-energy: #e0a342;
  --ei-social: #e28290;
  --ei-rumination: #c9a24b;
  --ei-wool: #b8a996;
  position: fixed;
  left: 16px;
  top: 16px;
  z-index: 34;
  pointer-events: none;
  color: var(--ei-text);
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12px;
  line-height: 1.35;
  user-select: none;
  -webkit-user-select: none;
}
#${ROOT_ID}.ei-captured {
  opacity: 0 !important;
  pointer-events: none !important;
  transition: none !important;
}
#${ROOT_ID}.ei-captured .ei-pill,
#${ROOT_ID}.ei-captured .ei-drawer { pointer-events: none !important; }
#${ROOT_ID}.ei-night {
  --ei-bg: rgba(24, 34, 52, 0.90);
  --ei-card: rgba(38, 52, 78, 0.62);
  --ei-border: rgba(150, 174, 214, 0.24);
  --ei-text: #efe7d8;
  --ei-muted: #a6b7d4;
  --ei-accent: #f0b968;
  --ei-accent-bg: rgba(240, 185, 104, 0.24);
  --ei-track: rgba(210, 224, 245, 0.18);
  --ei-tick: rgba(245, 236, 218, 0.72);
  --ei-shadow: rgba(6, 10, 22, 0.48);
}

/* 常驻弱 HUD 小胶囊：极简、圆润、毛玻璃，点击展开/收起花名册。 */
#${ROOT_ID} .ei-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 6px 12px;
  border: 1px solid var(--ei-border);
  border-radius: 999px;
  background: var(--ei-bg);
  box-shadow: 0 6px 18px var(--ei-shadow);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  color: var(--ei-text);
  font: inherit;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
  transition:
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 280ms ease,
    border-color 280ms ease,
    color 280ms ease;
}
#${ROOT_ID} .ei-pill:active { transform: scale(0.98); }
#${ROOT_ID} .ei-pill-count { flex: 0 0 auto; }
#${ROOT_ID} .ei-pill-time {
  flex: 0 0 auto;
  color: var(--ei-accent);
  font-variant-numeric: tabular-nums;
}
#${ROOT_ID} .ei-pill-grass {
  flex: 0 0 auto;
  color: var(--ei-grass);
  font-variant-numeric: tabular-nums;
}
#${ROOT_ID}.ei-night .ei-pill-grass { color: #8fd96b; }
#${ROOT_ID} .ei-pill-arrow {
  flex: 0 0 auto;
  margin-left: 1px;
  color: var(--ei-muted);
  font-size: 11px;
}
#${ROOT_ID} .ei-pill-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 12px;
  background: var(--ei-border);
}

/* 花名册抽屉 / 单羊悬浮卡：紧贴小胶囊下方 8px。 */
#${ROOT_ID} .ei-drawer {
  position: absolute;
  top: 42px;
  left: 0;
  width: 316px;
  max-height: calc(100vh - 132px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ei-border);
  border-radius: 16px;
  background: var(--ei-bg);
  box-shadow: 0 14px 36px var(--ei-shadow);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-6px);
  transition:
    opacity 200ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 280ms ease,
    border-color 280ms ease,
    color 280ms ease;
}
#${ROOT_ID} .ei-drawer.ei-drawer--open {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}
#${ROOT_ID} .ei-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--ei-border);
  flex: 0 0 auto;
}
#${ROOT_ID} .ei-drawer-title {
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
}
#${ROOT_ID} .ei-drawer-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
#${ROOT_ID} .ei-drawer-body::-webkit-scrollbar { width: 5px; }
#${ROOT_ID} .ei-drawer-body::-webkit-scrollbar-thumb {
  background: var(--ei-border);
  border-radius: 999px;
}

/* 折叠单行：约 36px，一眼看清全牧场状态。 */
#${ROOT_ID} .ei-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 8px;
  flex: 0 0 auto;
  border: 1px solid var(--ei-border);
  border-radius: 10px;
  background: var(--ei-card);
  cursor: pointer;
  transition:
    border-color 160ms ease,
    background-color 160ms ease;
}
#${ROOT_ID} .ei-row:hover {
  border-color: rgba(214, 139, 90, 0.55);
}
#${ROOT_ID} .ei-row-id {
  flex: 0 0 auto;
  font-weight: 800;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}
#${ROOT_ID} .ei-row-breed {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 700;
  font-size: 11px;
}
#${ROOT_ID} .ei-row-trait {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--ei-accent-bg);
  color: var(--ei-accent);
  font-size: 9px;
  font-weight: 800;
  white-space: nowrap;
}
#${ROOT_ID} .ei-row-icon {
  flex: 0 0 auto;
  font-size: 12px;
  line-height: 1;
}
#${ROOT_ID} .ei-row-minis {
  flex: 0 0 auto;
  display: flex;
  gap: 3px;
}
#${ROOT_ID} .ei-mini-bar {
  position: relative;
  width: 24px;
  height: 4px;
  border-radius: 999px;
  background: var(--ei-track);
  overflow: hidden;
}
#${ROOT_ID} .ei-mini-fill {
  height: 100%;
  border-radius: 999px;
}

/* 展开详情卡：保留完整生理条与个体刻度线。 */
#${ROOT_ID} .ei-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 0 0 auto;
  padding: 9px 10px;
  border: 1px solid var(--ei-border);
  border-radius: 13px;
  background: var(--ei-card);
}
#${ROOT_ID} .ei-card--selected {
  border: 1.5px solid var(--ei-accent);
  background:
    linear-gradient(180deg, rgba(242, 190, 92, 0.18), rgba(242, 190, 92, 0.05)),
    var(--ei-card);
  box-shadow: 0 0 0 1px rgba(242, 190, 92, 0.16), 0 6px 18px rgba(180, 138, 70, 0.18);
}
#${ROOT_ID}.ei-night .ei-card--selected {
  background:
    linear-gradient(180deg, rgba(240, 185, 104, 0.2), rgba(240, 185, 104, 0.06)),
    var(--ei-card);
}
#${ROOT_ID} .ei-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
#${ROOT_ID} .ei-card-head-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  flex: 1 1 auto;
  min-width: 0;
}
#${ROOT_ID} .ei-card-head-info--tap { cursor: pointer; }
#${ROOT_ID} .ei-card-actions {
  display: flex;
  gap: 4px;
  flex: 0 0 auto;
}
#${ROOT_ID} .ei-sheep-id {
  font-weight: 800;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
#${ROOT_ID} .ei-breed { font-weight: 700; font-size: 11.5px; }
#${ROOT_ID} .ei-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--ei-accent-bg);
  border: 1px solid var(--ei-accent);
  color: var(--ei-accent);
  font-size: 10px;
  font-weight: 800;
}
#${ROOT_ID} .ei-trait {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--ei-muted);
}
#${ROOT_ID} .ei-selected-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(242, 190, 92, 0.26);
  color: var(--ei-accent);
  font-size: 9.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
#${ROOT_ID} .ei-selected-tag::before {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--ei-accent);
}
#${ROOT_ID} .ei-act {
  border: 1px solid var(--ei-border);
  border-radius: 8px;
  background: var(--ei-card);
  color: var(--ei-text);
  font: inherit;
  font-size: 10px;
  font-weight: 800;
  padding: 3px 7px;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    transform 90ms ease;
}
#${ROOT_ID} .ei-act:hover {
  background: var(--ei-accent-bg);
  border-color: var(--ei-accent);
}
#${ROOT_ID} .ei-act:active { transform: scale(0.95); }
#${ROOT_ID} .ei-act--accent {
  color: var(--ei-accent);
  border-color: var(--ei-accent);
  background: var(--ei-accent-bg);
}
@keyframes ei-border-beam-spin {
  to { transform: rotate(360deg); }
}
#${ROOT_ID} .ei-act--following {
  position: relative;
  overflow: hidden;
  border-color: transparent;
  background: transparent;
  color: #a95927;
  box-shadow: 0 0 10px rgba(232, 168, 72, 0.36);
  z-index: 0;
}
#${ROOT_ID}.ei-night .ei-act--following {
  color: #ffe3a8;
  box-shadow: 0 0 12px rgba(244, 192, 106, 0.34);
}
#${ROOT_ID} .ei-act--following:hover {
  background: transparent;
  border-color: transparent;
}
#${ROOT_ID} .ei-act--following::before {
  content: '';
  position: absolute;
  inset: -120%;
  z-index: -2;
  background: conic-gradient(
    from 0deg,
    rgba(232, 168, 72, 0.16) 0deg,
    rgba(232, 168, 72, 0.16) 210deg,
    #f6c967 282deg,
    #fff7da 330deg,
    #e59a45 352deg,
    rgba(232, 168, 72, 0.16) 360deg
  );
  animation: ei-border-beam-spin 2.2s linear infinite;
}
#${ROOT_ID} .ei-act--following::after {
  content: '';
  position: absolute;
  inset: 1.5px;
  border-radius: 6.5px;
  background: var(--ei-bg);
  z-index: -1;
}
#${ROOT_ID} .ei-act--wide {
  width: 100%;
  text-align: center;
  padding: 5px;
  font-size: 10.5px;
}
#${ROOT_ID} .ei-reason {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 9px;
  background: var(--ei-accent-bg);
  color: var(--ei-text);
}
#${ROOT_ID} .ei-reason-text {
  font-size: 11px;
  font-weight: 700;
  min-width: 0;
}
#${ROOT_ID} .ei-state {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.03em;
  color: var(--ei-accent);
  text-transform: uppercase;
}
#${ROOT_ID} .ei-meters {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
#${ROOT_ID} .ei-meter {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
#${ROOT_ID} .ei-meter-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
}
#${ROOT_ID} .ei-meter-name {
  font-weight: 700;
  color: var(--ei-text);
  white-space: nowrap;
}
#${ROOT_ID} .ei-meter-val {
  color: var(--ei-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
#${ROOT_ID} .ei-bar {
  position: relative;
  height: 8px;
  border-radius: 999px;
  background: var(--ei-track);
  overflow: hidden;
}
#${ROOT_ID} .ei-bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 180ms linear;
}
#${ROOT_ID} .ei-tick {
  position: absolute;
  top: 0;
  width: 2px;
  height: 100%;
  background: var(--ei-tick);
  transform: translateX(-50%);
}
#${ROOT_ID} .ei-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
#${ROOT_ID} .ei-mini {
  font-size: 10px;
  color: var(--ei-muted);
  font-variant-numeric: tabular-nums;
}
`;

const PERIOD_LABEL: Record<DayPeriod, string> = {
  dawn: '清晨',
  noon: '正午',
  dusk: '黄昏',
  night: '夜晚',
};

const PERIOD_ICON: Record<DayPeriod, string> = {
  dawn: '🌅',
  noon: '☀️',
  dusk: '🌇',
  night: '🌙',
};

const STATE_LABEL: Record<SheepInspectorSnapshot['state'], string> = {
  idle: '待机',
  graze: '吃草',
  walk: '散步',
  wade: '涉水',
  hop: '跳跃',
  drink: '饮水',
  nap: '打盹',
  socialize: '社交',
  inspect: '围观',
};

const STATE_ICON: Record<SheepInspectorSnapshot['state'], string> = {
  idle: '☁️',
  graze: '🌿',
  walk: '🐾',
  wade: '🐾',
  hop: '✨',
  drink: '💧',
  nap: '💤',
  socialize: '💕',
  inspect: '❓',
};

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const pct = (value: number): number => Math.round(clamp01(value) * 100);

function formatHour(hour: number): string {
  const safe = clamp01(hour / 24) * 24;
  const h = Math.floor(safe) % 24;
  const m = Math.floor((safe - Math.floor(safe)) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 仅在文本真正变化时写入，避免 0.25s 定时刷新反复替换文本节点。 */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** 抽屉内单个羊视图：节点引用恒定，刷新时只原地更新内容。 */
interface SheepView {
  readonly root: HTMLElement;
  update(sheep: SheepInspectorSnapshot, isFollowing?: boolean): void;
}

type LayoutKind = 'row' | 'card' | 'single';

interface LayoutEntry {
  readonly sheep: SheepInspectorSnapshot;
  readonly key: string;
  readonly kind: LayoutKind;
}

interface MiniBarHandle {
  readonly bar: HTMLElement;
  apply(value: number): void;
}

interface MeterHandle {
  readonly root: HTMLElement;
  apply(value: number, tickValues: number[], note: string): void;
}

let styleUsers = 0;

function acquireStyle(): void {
  if (styleUsers === 0) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE;
    document.head.appendChild(style);
  }
  styleUsers += 1;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers === 0) document.getElementById(STYLE_ID)?.remove();
}

/**
 * 弱 HUD 牧场生态控件：
 * - 左上角常驻极简小胶囊（羊数 / 时段时钟 / 草量），点击丝滑展开手风琴花名册；
 * - 收起态点选小羊时仅浮出单羊详情卡（方案 A）；
 * - 截图时整体隐藏，保证画面 100% 纯净。
 */
export class EcologyInspector {
  private readonly options: EcologyInspectorOptions;
  private readonly root: HTMLElement;
  private readonly pill: HTMLButtonElement;
  private readonly pillCount: HTMLSpanElement;
  private readonly pillTime: HTMLSpanElement;
  private readonly pillGrass: HTMLSpanElement;
  private readonly pillArrow: HTMLSpanElement;
  private readonly drawer: HTMLDivElement;
  private readonly drawerHead: HTMLDivElement;
  private readonly drawerTitle: HTMLSpanElement;
  private readonly drawerBody: HTMLDivElement;

  private rosterOpen = false;
  private captured = false;
  private disposed = false;
  private elapsed = 0;
  /** 上一次置顶的选中 id；仅在切换为新羊时滚回列表顶部。 */
  private lastSelectedId: number | null = null;
  /** 当前抽屉内容的布局签名；未变化时绝不重建 DOM，只原地刷新。 */
  private layoutKey = '';
  /** 轻量视图缓存：同一只羊在同一形态下复用同一批节点与按钮引用。 */
  private readonly viewCache = new Map<string, SheepView>();
  /** 当前已挂载的视图（按羊 id 索引），供 0.25s 定时刷新原地更新。 */
  private readonly mountedViews = new Map<number, SheepView>();
  private drawerHeadVisible = true;
  private readonly stopProp = (event: Event): void => {
    event.stopPropagation();
  };

  constructor(options: EcologyInspectorOptions) {
    this.options = options;
    acquireStyle();

    this.root = document.createElement('aside');
    this.root.id = ROOT_ID;
    this.root.setAttribute('aria-label', '牧场羊群弱 HUD');

    // 常驻弱 HUD 小胶囊
    this.pill = el('button', 'ei-pill');
    this.pill.type = 'button';
    this.pill.title = '展开 / 收起牧场羊群花名册';
    this.pillCount = el('span', 'ei-pill-count', '🐑 0只');
    this.pillTime = el('span', 'ei-pill-time', '☀️ 正午 12:00');
    this.pillGrass = el('span', 'ei-pill-grass', '🌿 0%');
    this.pillArrow = el('span', 'ei-pill-arrow', '▾');
    this.pill.append(
      this.pillCount,
      el('span', 'ei-pill-sep'),
      this.pillTime,
      el('span', 'ei-pill-sep'),
      this.pillGrass,
      this.pillArrow,
    );
    this.pill.addEventListener('click', () => this.setRosterOpen(!this.rosterOpen));

    // 花名册抽屉 / 单羊悬浮卡
    this.drawer = el('div', 'ei-drawer');
    this.drawerHead = el('div', 'ei-drawer-head');
    this.drawerTitle = el('span', 'ei-drawer-title', '牧场羊群 · 点选展开');
    const collapseBtn = el('button', 'ei-act', '▴');
    collapseBtn.type = 'button';
    collapseBtn.title = '收起花名册';
    collapseBtn.addEventListener('click', () => this.setRosterOpen(false));
    this.drawerHead.append(this.drawerTitle, collapseBtn);
    this.drawerBody = el('div', 'ei-drawer-body');
    this.drawer.append(this.drawerHead, this.drawerBody);

    this.root.append(this.pill, this.drawer);

    // 阻止滚动 / 点击穿透到 3D 画布，避免误缩放镜头或误选小羊。
    this.root.addEventListener('pointerdown', this.stopProp);
    this.root.addEventListener('wheel', this.stopProp, { passive: true });
    this.root.addEventListener('click', this.stopProp);

    (options.container ?? document.body).appendChild(this.root);
  }

  /** 兼容既有接口：映射为展开 / 收起花名册；小胶囊作为弱 HUD 始终常驻。 */
  setVisible(visible: boolean): void {
    this.setRosterOpen(visible);
  }

  isVisible(): boolean {
    return this.rosterOpen;
  }

  setNightTheme(isNight: boolean): void {
    if (this.disposed) return;
    this.root.classList.toggle('ei-night', isNight);
  }

  setCaptured(captured: boolean): void {
    if (this.disposed) return;
    this.captured = captured;
    this.root.classList.toggle('ei-captured', captured);
  }

  update(dt: number): void {
    if (this.disposed || this.captured) return;
    // 无论花名册是否展开，每 0.25s 刷新左上角小胶囊；抽屉可见时同步刷新卡片。
    this.elapsed += Math.max(0, dt);
    if (this.elapsed < 0.25) return;
    this.elapsed = 0;
    this.refresh();
  }

  /** 立即刷新一次 UI（点选小羊时瞬间置顶 / 弹出单羊浮卡，零延迟）。 */
  refreshNow(): void {
    if (this.disposed) return;
    this.elapsed = 0;
    this.refresh();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeEventListener('pointerdown', this.stopProp);
    this.root.removeEventListener('wheel', this.stopProp);
    this.root.removeEventListener('click', this.stopProp);
    this.root.remove();
    releaseStyle();
  }

  private setRosterOpen(open: boolean): void {
    if (this.disposed || this.rosterOpen === open) return;
    this.rosterOpen = open;
    this.refresh();
    this.options.onRosterChange?.(open);
  }

  private refresh(): void {
    if (this.disposed) return;
    const data = this.options.getData();
    const lush = pct(data.averageGrassLush);
    setText(this.pillCount, `🐑 ${data.sheep.length}只`);
    setText(
      this.pillTime,
      `${PERIOD_ICON[data.period] ?? '☀️'} ${PERIOD_LABEL[data.period] ?? '正午'} ${formatHour(data.hour)}`,
    );
    setText(this.pillGrass, `🌿 ${lush}%`);
    setText(this.pillArrow, this.rosterOpen ? '▴' : '▾');

    const selected = data.selectedSheepId ?? null;
    const selectedSheep = selected === null
      ? null
      : data.sheep.find((s) => s.id === selected) ?? null;

    // 收起态且无选中羊：抽屉平滑隐去，画面只剩左上角小胶囊。
    if (!this.rosterOpen && selectedSheep === null) {
      if (this.layoutKey !== 'closed') {
        this.drawer.classList.remove('ei-drawer--open');
        this.setDrawerHeadVisible(true);
        this.drawerBody.replaceChildren();
        this.mountedViews.clear();
        this.layoutKey = 'closed';
      }
      this.lastSelectedId = selected;
      return;
    }

    this.drawer.classList.add('ei-drawer--open');
    let layoutKey: string;
    let entries: LayoutEntry[];
    if (this.rosterOpen) {
      // 展开态：保持固定编号顺序（不破坏空间记忆），选中的羊原地展开，其余折叠为紧凑单行。
      this.setDrawerHeadVisible(true);
      setText(this.drawerTitle, '牧场羊群 · 点选展开');
      const sorted = [...data.sheep].sort((a, b) => a.id - b.id);
      layoutKey = `roster:${selected ?? 'none'}:${sorted.map((s) => s.id).join(',')}`;
      entries = sorted.map((sheep) => (sheep.id === selected
        ? { sheep, key: `card:${sheep.id}`, kind: 'card' as const }
        : { sheep, key: `row:${sheep.id}`, kind: 'row' as const }));
    } else {
      // 收起态方案 A：仅浮出当前选中这一只羊的完整详情卡。
      this.setDrawerHeadVisible(false);
      const id = selectedSheep!.id;
      layoutKey = `single:${id}`;
      entries = [{ sheep: selectedSheep!, key: `single:${id}`, kind: 'single' }];
    }

    if (layoutKey !== this.layoutKey) {
      this.remount(entries);
      this.layoutKey = layoutKey;
      if (this.rosterOpen && selected !== null && selected !== this.lastSelectedId) {
        this.mountedViews.get(selected)?.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    // 99% 的 0.25s 定时刷新：布局未变，只原地更新文本 / 进度条 / 刻度，
    // 行、卡片与「聚焦 / × / 全部羊群」按钮的 DOM 引用保持不变，:hover 零闪烁。
    const followed = data.followedSheepId ?? null;
    for (const entry of entries) {
      this.mountedViews.get(entry.sheep.id)?.update(entry.sheep, followed === entry.sheep.id);
    }
    this.lastSelectedId = selected;
  }

  /** 仅在布局签名变化时重整抽屉子节点，并优先复用已缓存的视图节点。 */
  private remount(entries: LayoutEntry[]): void {
    const roots: HTMLElement[] = [];
    const usedKeys = new Set<string>();
    this.mountedViews.clear();
    for (const entry of entries) {
      let view = this.viewCache.get(entry.key);
      if (view === undefined) {
        view = entry.kind === 'row'
          ? this.createRowView(entry.sheep)
          : this.createCardView(entry.sheep, entry.kind === 'single');
        this.viewCache.set(entry.key, view);
      }
      this.mountedViews.set(entry.sheep.id, view);
      usedKeys.add(entry.key);
      roots.push(view.root);
    }
    this.drawerBody.replaceChildren(...roots);
    for (const key of [...this.viewCache.keys()]) {
      if (!usedKeys.has(key)) this.viewCache.delete(key);
    }
  }

  private setDrawerHeadVisible(visible: boolean): void {
    if (this.drawerHeadVisible === visible) return;
    this.drawerHeadVisible = visible;
    this.drawerHead.style.display = visible ? '' : 'none';
  }

  private createRowView(sheep: SheepInspectorSnapshot): SheepView {
    const row = el('div', 'ei-row');
    row.title = `点选展开 #${sheep.id} 详情`;
    const id = sheep.id;
    row.addEventListener('click', () => this.options.onSelectSheep?.(id));
    const breed = el('span', 'ei-row-breed');
    const trait = el('span', 'ei-row-trait');
    const icon = el('span', 'ei-row-icon');
    row.append(el('span', 'ei-row-id', `#${id}`), breed, trait, icon);
    const minis = el('div', 'ei-row-minis');
    const fullness = this.createMiniBar('饱腹', '--ei-grass');
    const hydration = this.createMiniBar('水分', '--ei-water');
    const energy = this.createMiniBar('精力', '--ei-energy');
    minis.append(fullness.bar, hydration.bar, energy.bar);
    row.append(minis);

    const update = (snapshot: SheepInspectorSnapshot): void => {
      setText(breed, getBreedById(snapshot.breedId).name);
      setText(trait, getTraitById(snapshot.traitId).name);
      setText(icon, STATE_ICON[snapshot.state] ?? '☁️');
      const p = snapshot.physiology;
      fullness.apply(p.fullness);
      hydration.apply(p.hydration);
      energy.apply(p.energy);
    };
    update(sheep);
    return { root: row, update };
  }

  private createCardView(sheep: SheepInspectorSnapshot, single = false): SheepView {
    const id = sheep.id;
    const card = el('div', 'ei-card ei-card--selected');

    const head = el('div', 'ei-card-head');
    const info = el('div', 'ei-card-head-info');
    const breed = el('span', 'ei-breed');
    const badge = el('span', 'ei-badge');
    const trait = el('span', 'ei-trait');
    info.append(
      el('span', 'ei-sheep-id', `#${id}`),
      breed,
      badge,
      trait,
      el('span', 'ei-selected-tag', '当前选中'),
    );
    if (!single) {
      // 花名册中再次点击展开卡的标题即折叠该卡。
      info.classList.add('ei-card-head-info--tap');
      info.title = '点击收起该卡片';
      info.addEventListener('click', () => this.options.onSelectSheep?.(null));
    }
    const actions = el('div', 'ei-card-actions');
    const focusBtn = this.actionButton('聚焦', () => this.options.onFocusSheep?.(id), true);
    actions.append(
      focusBtn,
      this.actionButton('×', () => this.options.onSelectSheep?.(null)),
    );
    head.append(info, actions);
    card.append(head);

    const reasonText = el('span', 'ei-reason-text');
    const stateText = el('span', 'ei-state');
    const reason = el('div', 'ei-reason');
    reason.append(reasonText, stateText);
    card.append(reason);

    const meters = el('div', 'ei-meters');
    const fullness = this.createMeter('饱腹', '--ei-grass', ['开吃', '吃饱']);
    const hydration = this.createMeter('水分', '--ei-water', ['口渴', '解渴']);
    const energy = this.createMeter('精力', '--ei-energy', ['犯困', '睡醒']);
    const social = this.createMeter('社交', '--ei-social', ['想社交']);
    meters.append(fullness.root, hydration.root, energy.root, social.root);
    const pair = el('div', 'ei-pair');
    const rumination = this.createMeter('反刍', '--ei-rumination', []);
    const wool = this.createMeter('羊毛', '--ei-wool', []);
    pair.append(rumination.root, wool.root);
    meters.append(pair);
    card.append(meters);

    const meta = el('div', 'ei-mini');
    const local = el('div', 'ei-mini');
    card.append(meta, local);

    if (single) {
      const allBtn = this.actionButton('全部羊群 ▸', () => this.setRosterOpen(true));
      allBtn.classList.add('ei-act--wide');
      card.append(allBtn);
    }

    const update = (snapshot: SheepInspectorSnapshot, isFollowing = false): void => {
      focusBtn.classList.toggle('ei-act--following', isFollowing);
      setText(focusBtn, isFollowing ? '跟踪中' : '聚焦');
      focusBtn.title = isFollowing ? '正在跟踪小羊，点击取消跟踪' : '点击持续跟踪这只小羊';
      const p = snapshot.physiology;
      const prof = snapshot.profile;
      setText(breed, getBreedById(snapshot.breedId).name);
      setText(badge, snapshot.lifeStage === 'lamb' ? '幼羊' : '成年');
      setText(trait, getTraitById(snapshot.traitId).name);
      setText(reasonText, snapshot.reason || '静静发呆 · 享受牧场时光');
      setText(stateText, `${STATE_LABEL[snapshot.state] ?? snapshot.state} · ${snapshot.state}`);
      fullness.apply(p.fullness, [prof.eatStart, prof.eatFull],
        `开吃${pct(prof.eatStart)} / 饱${pct(prof.eatFull)}`);
      hydration.apply(p.hydration, [prof.drinkStart, prof.drinkFull],
        `口渴${pct(prof.drinkStart)} / 满${pct(prof.drinkFull)}`);
      energy.apply(p.energy, [prof.sleepStart, prof.sleepWake],
        `犯困${pct(prof.sleepStart)} / 醒${pct(prof.sleepWake)}`);
      social.apply(p.social, [prof.socialStart], `起线${pct(prof.socialStart)}`);
      rumination.apply(p.rumination, [], '');
      wool.apply(snapshot.woolGrowth, [], '');
      setText(meta,
        `代谢 ×${prof.metabolism.toFixed(2)} · 怕晒 ${prof.sunHeatSensitivity.toFixed(2)}`
        + ` · 怕黑 ${prof.darkFearSensitivity.toFixed(2)}`);
      const sample = snapshot.localSample;
      if (sample) {
        if (local.style.display !== '') local.style.display = '';
        setText(local,
          `脚下 草 ${pct(sample.forage)}% · 水 ${pct(sample.moisture)}%`
          + ` · 庇护 ${pct(sample.shelter)}% · 围合 ${pct(sample.enclosure)}%`);
      } else if (local.style.display !== 'none') {
        local.style.display = 'none';
      }
    };
    update(sheep);
    return { root: card, update };
  }

  private actionButton(
    label: string,
    onClick: () => void,
    accent = false,
  ): HTMLButtonElement {
    const btn = el('button', accent ? 'ei-act ei-act--accent' : 'ei-act', label);
    btn.type = 'button';
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  private createMiniBar(label: string, colorVar: string): MiniBarHandle {
    const bar = el('div', 'ei-mini-bar');
    const fill = el('div', 'ei-mini-fill');
    fill.style.width = '0%';
    fill.style.background = `var(${colorVar})`;
    bar.append(fill);
    return {
      bar,
      apply(value: number): void {
        const percent = pct(value);
        const width = `${percent}%`;
        const title = `${label} ${percent}%`;
        if (fill.style.width !== width) fill.style.width = width;
        if (bar.title !== title) bar.title = title;
      },
    };
  }

  private createMeter(label: string, colorVar: string, tickLabels: string[]): MeterHandle {
    const wrap = el('div', 'ei-meter');
    const head = el('div', 'ei-meter-head');
    const valueEl = el('span', 'ei-meter-val');
    head.append(el('span', 'ei-meter-name', label), valueEl);
    const bar = el('div', 'ei-bar');
    const fill = el('div', 'ei-bar-fill');
    fill.style.width = '0%';
    fill.style.background = `var(${colorVar})`;
    bar.append(fill);
    const ticks = tickLabels.map((tickLabel) => {
      const mark = el('div', 'ei-tick');
      mark.title = tickLabel;
      bar.append(mark);
      return { mark, label: tickLabel };
    });
    wrap.append(head, bar);
    return {
      root: wrap,
      apply(value: number, tickValues: number[], note: string): void {
        const percent = pct(value);
        const width = `${percent}%`;
        const valueText = `${percent}%${note ? ` (${note})` : ''}`;
        const barTitle = `${label}：实时值 ${percent}%`;
        if (fill.style.width !== width) fill.style.width = width;
        if (valueEl.textContent !== valueText) valueEl.textContent = valueText;
        if (bar.title !== barTitle) bar.title = barTitle;
        ticks.forEach((tick, index) => {
          const tickPercent = pct(tickValues[index] ?? 0);
          const left = `${tickPercent}%`;
          if (tick.mark.style.left !== left) tick.mark.style.left = left;
          const title = `${tick.label} ${tickPercent}%`;
          if (tick.mark.title !== title) tick.mark.title = title;
        });
      },
    };
  }
}
