import type { SheepAgent } from '../entities/sheepAI';
import type { SavedSheep } from '../systems/saveSystem';
import {
  SHEEP_BREEDS,
  getBreedById,
  getTraitById,
} from '../entities/sheepBreeds';

export type BreedCodexTab = 'codex' | 'cloud';

export interface BreedCodexPanelOptions {
  container?: HTMLElement;
  /** 牧场在场上限，默认 12 */
  maxPasture?: number;
  getAgents: () => readonly SheepAgent[];
  getCloudPasture: () => readonly SavedSheep[];
  getDiscoveredBreeds: () => ReadonlySet<string>;
  /** 送出成功返回 true；至少留一只在场时返回 false */
  onSendToCloud: (id: number) => boolean;
  /** 请回成功返回 true；在场已满时返回 false */
  onReturnFromCloud: (index: number) => boolean;
}

const ROOT_ID = 'breed-codex';
const STYLE_ID = 'breed-codex-style';
const EDGE_PADDING = 20;

const STYLE = `
#${ROOT_ID} {
  --bc-card: rgba(255, 251, 243, 0.97);
  --bc-border: rgba(164, 144, 118, 0.26);
  --bc-text: #5c4a3a;
  --bc-soft: #8b7660;
  --bc-muted: #a99b89;
  --bc-chip: rgba(245, 226, 194, 0.5);
  --bc-chip-active: rgba(251, 224, 184, 0.82);
  --bc-line: rgba(164, 144, 118, 0.18);
  --bc-shadow: rgba(92, 74, 58, 0.22);
  --bc-scrim: rgba(244, 236, 220, 0.62);
  --bc-btn: rgba(245, 226, 194, 0.55);
  --bc-btn-hover: rgba(248, 214, 164, 0.8);
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: ${EDGE_PADDING}px;
  box-sizing: border-box;
  background: var(--bc-scrim);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  color: var(--bc-text);
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
  transition: opacity 200ms ease, visibility 0s linear 200ms;
  -webkit-tap-highlight-color: transparent;
}
#${ROOT_ID}.bc-night {
  --bc-card: rgba(26, 36, 56, 0.96);
  --bc-border: rgba(150, 174, 214, 0.24);
  --bc-text: #efe7d8;
  --bc-soft: #c3b9a8;
  --bc-muted: #8e8778;
  --bc-chip: rgba(244, 192, 106, 0.14);
  --bc-chip-active: rgba(244, 192, 106, 0.3);
  --bc-line: rgba(196, 208, 232, 0.18);
  --bc-shadow: rgba(5, 9, 18, 0.5);
  --bc-scrim: rgba(10, 16, 28, 0.56);
  --bc-btn: rgba(244, 192, 106, 0.16);
  --bc-btn-hover: rgba(244, 192, 106, 0.3);
}
#${ROOT_ID}.bc-open {
  opacity: 1;
  pointer-events: auto;
  visibility: visible;
  transition: opacity 200ms ease, visibility 0s;
}
#${ROOT_ID} .bc-card {
  width: min(680px, 94vw);
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 22px;
  background: var(--bc-card);
  border: 1px solid var(--bc-border);
  box-shadow: 0 26px 70px var(--bc-shadow);
  transform: translateY(10px) scale(0.985);
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), background-color 300ms ease, border-color 300ms ease;
}
#${ROOT_ID}.bc-open .bc-card {
  transform: translateY(0) scale(1);
}
#${ROOT_ID} .bc-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--bc-line);
}
#${ROOT_ID} .bc-tabs {
  display: flex;
  flex: 1 1 auto;
  gap: 6px;
  min-width: 0;
}
#${ROOT_ID} .bc-tab {
  padding: 8px 14px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--bc-soft);
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 180ms ease, color 180ms ease;
}
#${ROOT_ID} .bc-tab:hover {
  background: var(--bc-chip);
}
#${ROOT_ID} .bc-tab.bc-active {
  background: var(--bc-chip-active);
  color: var(--bc-text);
}
#${ROOT_ID} .bc-tab:focus-visible,
#${ROOT_ID} .bc-close:focus-visible,
#${ROOT_ID} .bc-btn:focus-visible {
  outline: 2px solid rgba(216, 155, 72, 0.62);
  outline-offset: 2px;
}
#${ROOT_ID} .bc-close {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--bc-soft);
  font: inherit;
  font-size: 19px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}
#${ROOT_ID} .bc-close:hover {
  background: var(--bc-chip);
  color: var(--bc-text);
}
#${ROOT_ID} .bc-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  scrollbar-width: thin;
  scrollbar-color: var(--bc-border) transparent;
}
#${ROOT_ID} .bc-body::-webkit-scrollbar {
  width: 8px;
}
#${ROOT_ID} .bc-body::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--bc-border);
}
#${ROOT_ID} .bc-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 560px) {
  #${ROOT_ID} .bc-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
#${ROOT_ID} .bc-breed {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border-radius: 16px;
  background: var(--bc-chip);
  border: 1px solid transparent;
  transition: border-color 200ms ease, transform 160ms ease;
}
#${ROOT_ID} .bc-breed--found {
  border-color: var(--bc-line);
}
#${ROOT_ID} .bc-breed--found:hover {
  transform: translateY(-1px);
}
#${ROOT_ID} .bc-breed--locked {
  opacity: 0.82;
}
#${ROOT_ID} .bc-badge {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid var(--bc-line);
  box-shadow: inset 0 2px 6px rgba(255, 255, 255, 0.42);
}
#${ROOT_ID} .bc-badge--locked {
  background: linear-gradient(145deg, rgba(198, 191, 178, 0.5), rgba(162, 155, 142, 0.42));
  box-shadow: none;
}
#${ROOT_ID} .bc-name {
  font-size: 13.5px;
  font-weight: 800;
  line-height: 1.25;
}
#${ROOT_ID} .bc-line {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--bc-soft);
}
#${ROOT_ID} .bc-hint {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bc-muted);
}
#${ROOT_ID} .bc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
#${ROOT_ID} .bc-chip {
  padding: 3px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.32);
  font-size: 10.5px;
  font-weight: 700;
  color: var(--bc-soft);
  white-space: nowrap;
}
#${ROOT_ID} .bc-section-title {
  margin: 2px 0 9px;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--bc-soft);
}
#${ROOT_ID} .bc-section + .bc-section {
  margin-top: 18px;
}
#${ROOT_ID} .bc-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border-radius: 13px;
  background: var(--bc-chip);
}
#${ROOT_ID} .bc-row + .bc-row {
  margin-top: 7px;
}
#${ROOT_ID} .bc-dot {
  flex: 0 0 auto;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: 1px solid var(--bc-line);
}
#${ROOT_ID} .bc-row-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
#${ROOT_ID} .bc-row-name {
  font-size: 12.5px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${ROOT_ID} .bc-row-sub {
  font-size: 10.5px;
  color: var(--bc-muted);
}
#${ROOT_ID} .bc-btn {
  flex: 0 0 auto;
  padding: 7px 11px;
  border: 0;
  border-radius: 999px;
  background: var(--bc-btn);
  color: var(--bc-text);
  font: inherit;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  transition: background-color 160ms ease, opacity 160ms ease;
}
#${ROOT_ID} .bc-btn:hover {
  background: var(--bc-btn-hover);
}
#${ROOT_ID} .bc-btn[disabled] {
  opacity: 0.42;
  cursor: default;
  background: var(--bc-btn);
}
#${ROOT_ID} .bc-empty {
  padding: 26px 16px;
  border-radius: 14px;
  border: 1px dashed var(--bc-line);
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: var(--bc-muted);
}
#${ROOT_ID} .bc-note {
  margin-top: 8px;
  font-size: 11px;
  color: var(--bc-muted);
  text-align: right;
}
`;

let styleUsers = 0;
let styleElement: HTMLStyleElement | null = null;

function acquireStyle(): void {
  styleUsers += 1;
  if (styleElement) return;
  const existing = document.getElementById(STYLE_ID);
  if (existing instanceof HTMLStyleElement) {
    styleElement = existing;
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE;
  document.head.appendChild(style);
  styleElement = style;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0 || !styleElement) return;
  styleElement.remove();
  styleElement = null;
}

function hexToCss(value: number): string {
  return `#${(value >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 绘本微缩暖纸感图鉴浮层：第一章 9 大品种 + 云端草甸收纳。
 * 默认完全关闭，仅从右下角隐形角落开关打开；点遮罩空白或按 Esc 立刻回到 0 HUD。
 */
export class BreedCodexPanel {
  private readonly root: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private readonly tabs: { codex: HTMLButtonElement; cloud: HTMLButtonElement };
  private readonly body: HTMLDivElement;
  private readonly options: BreedCodexPanelOptions;

  private tab: BreedCodexTab = 'codex';
  private openFlag = false;
  private night = false;
  private disposed = false;

  constructor(options: BreedCodexPanelOptions) {
    this.options = options;
    acquireStyle();

    this.root = el('div');
    this.root.id = ROOT_ID;
    this.root.setAttribute('aria-hidden', 'true');

    this.card = el('div', 'bc-card');
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.card.setAttribute('aria-label', '品种图鉴与云端草甸');
    this.card.tabIndex = -1;

    const head = el('div', 'bc-head');
    const tabWrap = el('div', 'bc-tabs');
    this.tabs = {
      codex: el('button', 'bc-tab bc-active'),
      cloud: el('button', 'bc-tab'),
    };
    this.tabs.codex.type = 'button';
    this.tabs.cloud.type = 'button';
    this.tabs.codex.addEventListener('click', () => this.selectTab('codex'));
    this.tabs.cloud.addEventListener('click', () => this.selectTab('cloud'));
    tabWrap.append(this.tabs.codex, this.tabs.cloud);

    const closeButton = el('button', 'bc-close', '×');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', '关闭图鉴');
    closeButton.addEventListener('click', () => this.close());

    head.append(tabWrap, closeButton);
    this.body = el('div', 'bc-body');
    this.card.append(head, this.body);
    this.root.append(this.card);
    (options.container ?? document.body).appendChild(this.root);

    this.root.addEventListener('click', this.handleOverlayClick);
    document.addEventListener('keydown', this.handleKeyDown);
  }

  open(tab: BreedCodexTab = 'codex'): void {
    if (this.disposed) return;
    this.tab = tab;
    this.openFlag = true;
    this.root.classList.add('bc-open');
    this.root.setAttribute('aria-hidden', 'false');
    this.refresh();
    this.card.focus();
  }

  close(): void {
    if (this.disposed || !this.openFlag) return;
    this.openFlag = false;
    this.root.classList.remove('bc-open');
    this.root.setAttribute('aria-hidden', 'true');
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  setNightTheme(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    this.root.classList.toggle('bc-night', night);
  }

  /** 重新读取羊群 / 云端 / 图鉴数据并刷新当前标签页。 */
  refresh(): void {
    if (this.disposed) return;
    this.tabs.codex.textContent = `牧场图鉴 (${this.discoveredCount()}/9)`;
    this.tabs.cloud.textContent =
      `云端草甸 (${this.options.getAgents().length}/${this.maxPasture()} · ${this.options.getCloudPasture().length})`;
    this.tabs.codex.classList.toggle('bc-active', this.tab === 'codex');
    this.tabs.cloud.classList.toggle('bc-active', this.tab === 'cloud');

    this.body.replaceChildren();
    if (this.tab === 'codex') this.body.append(this.buildCodexPage());
    else this.body.append(this.buildCloudPage());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeEventListener('click', this.handleOverlayClick);
    document.removeEventListener('keydown', this.handleKeyDown);
    this.root.remove();
    releaseStyle();
  }

  private maxPasture(): number {
    return this.options.maxPasture ?? 12;
  }

  private discoveredCount(): number {
    const discovered = this.options.getDiscoveredBreeds();
    let count = 0;
    for (const breed of SHEEP_BREEDS) if (discovered.has(breed.id)) count += 1;
    return count;
  }

  private selectTab(tab: BreedCodexTab): void {
    if (this.tab === tab) return;
    this.tab = tab;
    this.refresh();
  }

  private buildCodexPage(): HTMLElement {
    const grid = el('div', 'bc-grid');
    const discovered = this.options.getDiscoveredBreeds();
    for (const breed of SHEEP_BREEDS) {
      const found = discovered.has(breed.id);
      const card = el('div', `bc-breed ${found ? 'bc-breed--found' : 'bc-breed--locked'}`);
      const badge = el('div', `bc-badge${found ? '' : ' bc-badge--locked'}`);
      if (found) {
        badge.style.background =
          `radial-gradient(circle at 34% 28%, ${hexToCss(breed.visual.tipColor)}, ${hexToCss(breed.visual.woolColor)} 72%)`;
      }
      card.append(badge);

      if (found) {
        card.append(el('div', 'bc-name', breed.name));
        card.append(el('div', 'bc-line', `产出 · ${breed.woolProductName}`));
        const chips = el('div', 'bc-chips');
        const traitLabel = breed.requiredTrait
          ? getTraitById(breed.requiredTrait).name
          : '任意性格';
        chips.append(el('span', 'bc-chip', `契合 · ${traitLabel}`));
        card.append(chips);
        card.append(el('div', 'bc-hint', breed.conditionText));
      } else {
        card.append(el('div', 'bc-name', '???'));
        card.append(el('div', 'bc-hint', breed.hintText));
      }
      grid.append(card);
    }
    return grid;
  }

  private buildCloudPage(): HTMLElement {
    const wrap = el('div');
    const agents = this.options.getAgents();
    const cloud = this.options.getCloudPasture();
    const max = this.maxPasture();

    const pastureSection = el('div', 'bc-section');
    pastureSection.append(el('div', 'bc-section-title', '正在草甸散步'));
    if (agents.length === 0) {
      pastureSection.append(el('div', 'bc-empty', '草甸上空荡荡的，等一只小羊回来。'));
    } else {
      for (const agent of agents) {
        const row = el('div', 'bc-row');
        const dot = el('div', 'bc-dot');
        dot.style.background = hexToCss(hexOf(agent.woolColor));
        const main = el('div', 'bc-row-main');
        const name = agent.lifeStage === 'lamb'
          ? `小羊羔 · 成长 ${Math.round(agent.growthProgress * 100)}%`
          : getBreedById(agent.breedId).name;
        main.append(el('div', 'bc-row-name', name));
        main.append(el('div', 'bc-row-sub', `性格 · ${getTraitById(agent.traitId).name}`));
        const send = el('button', 'bc-btn', '送去云端');
        send.type = 'button';
        const canSend = agents.length > 1;
        send.disabled = !canSend;
        if (!canSend) send.title = '至少要留一只小羊陪你';
        send.addEventListener('click', () => {
          if (!canSend) return;
          if (this.options.onSendToCloud(agent.id)) this.refresh();
        });
        row.append(dot, main, send);
        pastureSection.append(row);
      }
    }
    wrap.append(pastureSection);

    const cloudSection = el('div', 'bc-section');
    cloudSection.append(el('div', 'bc-section-title', '云端草甸休息中'));
    if (cloud.length === 0) {
      cloudSection.append(el('div', 'bc-empty', '云端草甸静悄悄的，可以把小羊暂存到这里休息'));
    } else {
      const full = agents.length >= max;
      cloud.forEach((saved, index) => {
        const row = el('div', 'bc-row');
        const dot = el('div', 'bc-dot');
        dot.style.background = hexToCss(saved.woolColor);
        const main = el('div', 'bc-row-main');
        const name = saved.lifeStage === 'lamb'
          ? `小羊羔 · 成长 ${Math.round((saved.growthProgress ?? 0) * 100)}%`
          : getBreedById(saved.breedId).name;
        main.append(el('div', 'bc-row-name', name));
        const traitId = saved.traitId ?? 'curious';
        main.append(el('div', 'bc-row-sub', `性格 · ${getTraitById(traitId).name}`));
        const back = el('button', 'bc-btn', '请回牧场');
        back.type = 'button';
        back.disabled = full;
        back.addEventListener('click', () => {
          if (full) { this.refresh(); return; }
          if (this.options.onReturnFromCloud(index)) this.refresh();
        });
        row.append(dot, main, back);
        cloudSection.append(row);
      });
      if (full) {
        cloudSection.append(el('div', 'bc-note', '牧场已满，先送一只小羊去云端再请回吧'));
      }
    }
    wrap.append(cloudSection);
    return wrap;
  }

  private readonly handleOverlayClick = (event: MouseEvent): void => {
    if (event.target === this.root) this.close();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.openFlag) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  };
}

/** 颜色统一转成 24-bit hex（兼容 THREE.ColorRepresentation 的常见字符串形式）。 */
function hexOf(color: unknown): number {
  if (typeof color === 'number' && Number.isFinite(color)) return color >>> 0;
  if (typeof color === 'string' && color.startsWith('#')) {
    const parsed = Number.parseInt(color.slice(1), 16);
    if (Number.isFinite(parsed)) return parsed >>> 0;
  }
  return 0xfaf5ea;
}
