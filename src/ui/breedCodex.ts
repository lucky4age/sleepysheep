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
#${ROOT_ID} .bc-card:focus {
  outline: none;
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
  width: 52px;
  height: 52px;
  border-radius: 50%;
  border: 1px solid var(--bc-line);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: radial-gradient(circle at 35% 28%, rgba(255, 255, 255, 0.72), rgba(229, 214, 188, 0.56));
  box-shadow: inset 0 2px 6px rgba(255, 255, 255, 0.48);
}
#${ROOT_ID}.bc-night .bc-badge {
  background: radial-gradient(circle at 35% 28%, rgba(74, 92, 126, 0.55), rgba(36, 48, 72, 0.75));
}
#${ROOT_ID} .bc-badge svg,
#${ROOT_ID} .bc-dot svg {
  width: 100%;
  height: 100%;
  display: block;
}
#${ROOT_ID} .bc-badge--locked {
  background: linear-gradient(145deg, rgba(198, 191, 178, 0.42), rgba(162, 155, 142, 0.34));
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
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid var(--bc-line);
  overflow: hidden;
  background: radial-gradient(circle at 35% 28%, rgba(255, 255, 255, 0.65), rgba(229, 214, 188, 0.48));
}
#${ROOT_ID}.bc-night .bc-dot {
  background: radial-gradient(circle at 35% 28%, rgba(74, 92, 126, 0.52), rgba(36, 48, 72, 0.72));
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

let avatarGradSeq = 0;

/** 绘本风小绵羊 SVG 头像：已发现呈现品种毛色、黑脸垂耳与专属微饰，未发现呈现柔和剪影。 */
function renderSheepAvatarSvg(options: {
  found: boolean;
  woolColor: number;
  tipColor: number;
  sheenTint?: number;
  ornament?: 'none' | 'daisy' | 'sakura' | 'droplet';
  emissiveGlow?: number;
  isLamb?: boolean;
}): string {
  if (!options.found) {
    return `
<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
  <g fill="rgba(128,116,102,0.34)">
    <ellipse cx="14.5" cy="36" rx="5.5" ry="9" transform="rotate(24 14.5 36)" />
    <ellipse cx="49.5" cy="36" rx="5.5" ry="9" transform="rotate(-24 49.5 36)" />
    <circle cx="32" cy="21" r="10.5" />
    <circle cx="21.5" cy="26" r="8.5" />
    <circle cx="42.5" cy="26" r="8.5" />
    <circle cx="19" cy="36" r="8" />
    <circle cx="45" cy="36" r="8" />
    <circle cx="25" cy="45" r="8" />
    <circle cx="39" cy="45" r="8" />
    <ellipse cx="32" cy="36" rx="13.5" ry="12.5" />
  </g>
</svg>`;
  }

  avatarGradSeq += 1;
  const gid = `bc-wool-${avatarGradSeq}`;
  const wool = hexToCss(options.woolColor);
  const tip = hexToCss(options.tipColor);
  const sheen = hexToCss(options.sheenTint ?? 0xfff1d6);
  const scaleTransform = options.isLamb ? 'transform="translate(32 34) scale(0.88) translate(-32 -34)"' : '';

  const glowRing = (options.emissiveGlow ?? 0) > 0.01
    ? `<circle cx="32" cy="33" r="24" fill="${sheen}" opacity="0.34" />
       <path d="M51 14l1.2 3 3 1.2-3 1.2-1.2 3-1.2-3-3-1.2 3-1.2z" fill="#f7c85c" />`
    : '';

  let ornamentSvg = '';
  if (options.ornament === 'daisy') {
    ornamentSvg = `
      <g transform="translate(42 18) rotate(12)">
        <ellipse cx="0" cy="-4.5" rx="2.1" ry="3.6" fill="#fffdf6" stroke="#c8b89a" stroke-width="0.6" />
        <ellipse cx="4.2" cy="-1.5" rx="2.1" ry="3.6" transform="rotate(72 4.2 -1.5)" fill="#fffdf6" stroke="#c8b89a" stroke-width="0.6" />
        <ellipse cx="2.6" cy="3.6" rx="2.1" ry="3.6" transform="rotate(144 2.6 3.6)" fill="#fffdf6" stroke="#c8b89a" stroke-width="0.6" />
        <ellipse cx="-2.6" cy="3.6" rx="2.1" ry="3.6" transform="rotate(216 -2.6 3.6)" fill="#fffdf6" stroke="#c8b89a" stroke-width="0.6" />
        <ellipse cx="-4.2" cy="-1.5" rx="2.1" ry="3.6" transform="rotate(288 -4.2 -1.5)" fill="#fffdf6" stroke="#c8b89a" stroke-width="0.6" />
        <circle cx="0" cy="0" r="2.7" fill="#f4c542" />
      </g>`;
  } else if (options.ornament === 'sakura') {
    ornamentSvg = `
      <g>
        <path d="M40 16c2.6-3.2 6.8-2.2 6.6 1.4-.2 2.9-3.6 4.4-6.4 3.4-.9-1.5-1.1-3.6-.2-4.8z" fill="#f6adc3" stroke="#d8869e" stroke-width="0.6" />
        <path d="M20 20c-2.2-2.4-5.4-1.2-5 1.8.3 2.2 3 3.2 5.1 2.2.7-1.2.6-3-.1-4z" fill="#ffd2e0" stroke="#dfa0b3" stroke-width="0.55" />
      </g>`;
  } else if (options.ornament === 'droplet') {
    ornamentSvg = `
      <g>
        <path d="M44 14c1.8 2.6 2.8 4.4 2.8 5.8a2.8 2.8 0 0 1-5.6 0c0-1.4 1-3.2 2.8-5.8z" fill="${sheen}" stroke="#8ebcd4" stroke-width="0.65" />
        <circle cx="43.2" cy="19.3" r="0.9" fill="#ffffff" opacity="0.9" />
      </g>`;
  }

  return `
<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="${gid}" cx="36%" cy="28%" r="72%">
      <stop offset="0%" stop-color="${tip}" />
      <stop offset="72%" stop-color="${wool}" />
    </radialGradient>
  </defs>
  ${glowRing}
  <g ${scaleTransform}>
    <!-- 蓬松羊毛外轮廓 -->
    <g fill="url(#${gid})" stroke="#9e8b76" stroke-width="1.35" stroke-linejoin="round">
      <circle cx="21" cy="24" r="9.5" />
      <circle cx="43" cy="24" r="9.5" />
      <circle cx="17.5" cy="36" r="8.8" />
      <circle cx="46.5" cy="36" r="8.8" />
      <circle cx="24" cy="46.5" r="8.5" />
      <circle cx="40" cy="46.5" r="8.5" />
      <circle cx="32" cy="19.5" r="10.8" />
      <circle cx="32" cy="47.5" r="8.2" />
    </g>
    <!-- 无描边内填圆，让蓬松毛团自然融合 -->
    <g fill="url(#${gid})">
      <circle cx="21" cy="24" r="9" />
      <circle cx="43" cy="24" r="9" />
      <circle cx="17.5" cy="36" r="8.2" />
      <circle cx="46.5" cy="36" r="8.2" />
      <circle cx="24" cy="46.5" r="8" />
      <circle cx="40" cy="46.5" r="8" />
      <circle cx="32" cy="20" r="10.2" />
      <circle cx="32" cy="35" r="14" />
    </g>
    <!-- 软萌垂耳朵 -->
    <g>
      <ellipse cx="14.2" cy="35.8" rx="4.7" ry="8.4" transform="rotate(26 14.2 35.8)" fill="#5a4f49" stroke="#453b36" stroke-width="0.9" />
      <ellipse cx="14.7" cy="36.5" rx="2.2" ry="5.1" transform="rotate(26 14.7 36.5)" fill="#e8adb3" opacity="0.85" />
      <ellipse cx="49.8" cy="35.8" rx="4.7" ry="8.4" transform="rotate(-26 49.8 35.8)" fill="#5a4f49" stroke="#453b36" stroke-width="0.9" />
      <ellipse cx="49.3" cy="36.5" rx="2.2" ry="5.1" transform="rotate(-26 49.3 36.5)" fill="#e8adb3" opacity="0.85" />
    </g>
    <!-- 暖灰绒面小脸蛋 -->
    <ellipse cx="32" cy="37.5" rx="13.2" ry="11.6" fill="#5a4f49" />
    <!-- 额前小刘海毛团 -->
    <g fill="url(#${gid})" stroke="#9e8b76" stroke-width="0.9">
      <circle cx="25.8" cy="27.2" r="4.8" />
      <circle cx="32" cy="25.6" r="5.5" />
      <circle cx="38.2" cy="27.2" r="4.8" />
    </g>
    <g fill="url(#${gid})">
      <circle cx="26.2" cy="27.2" r="4.3" />
      <circle cx="32" cy="25.8" r="5" />
      <circle cx="37.8" cy="27.2" r="4.3" />
    </g>
    <!-- 暖粉腮红 -->
    <ellipse cx="22.8" cy="40.6" rx="2.7" ry="1.5" fill="#ea9ca2" opacity="0.62" />
    <ellipse cx="41.2" cy="40.6" rx="2.7" ry="1.5" fill="#ea9ca2" opacity="0.62" />
    <!-- 亮晶晶双高光豆豆眼 -->
    <circle cx="26.2" cy="36.6" r="2.6" fill="#1e1717" />
    <circle cx="25.4" cy="35.7" r="0.95" fill="#fffaf1" />
    <circle cx="27.0" cy="37.4" r="0.48" fill="#dbeeff" opacity="0.85" />
    <circle cx="37.8" cy="36.6" r="2.6" fill="#1e1717" />
    <circle cx="37.0" cy="35.7" r="0.95" fill="#fffaf1" />
    <circle cx="38.6" cy="37.4" r="0.48" fill="#dbeeff" opacity="0.85" />
    <!-- 粉色小鼻尖与微笑小嘴 -->
    <ellipse cx="32" cy="40.3" rx="2.3" ry="1.55" fill="#efadb3" />
    <path d="M29.4 42.6c1 1.1 2 1.2 2.6.4.6.8 1.6.7 2.6-.4" fill="none" stroke="#d8c8be" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" />
    ${ornamentSvg}
  </g>
</svg>`;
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
    this.maxPastureLimit = options.maxPasture ?? 12;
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

  private maxPastureLimit: number;

  private maxPasture(): number {
    return this.maxPastureLimit;
  }

  setMaxPasture(max: number): void {
    this.maxPastureLimit = Math.max(1, Math.round(max));
    if (this.openFlag) this.refresh();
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
      badge.innerHTML = renderSheepAvatarSvg({
        found,
        woolColor: breed.visual.woolColor,
        tipColor: breed.visual.tipColor,
        sheenTint: breed.visual.sheenTint,
        ornament: breed.visual.ornament,
        emissiveGlow: breed.visual.emissiveGlow,
      });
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
        const breedDef = getBreedById(agent.breedId);
        dot.innerHTML = renderSheepAvatarSvg({
          found: true,
          woolColor: hexOf(agent.woolColor),
          tipColor: agent.lifeStage === 'lamb' ? hexOf(agent.woolColor) : breedDef.visual.tipColor,
          sheenTint: breedDef.visual.sheenTint,
          ornament: agent.lifeStage === 'lamb' ? 'none' : breedDef.visual.ornament,
          emissiveGlow: agent.lifeStage === 'lamb' ? 0 : breedDef.visual.emissiveGlow,
          isLamb: agent.lifeStage === 'lamb',
        });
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
        const breedDef = getBreedById(saved.breedId);
        dot.innerHTML = renderSheepAvatarSvg({
          found: true,
          woolColor: saved.woolColor,
          tipColor: saved.lifeStage === 'lamb' ? saved.woolColor : breedDef.visual.tipColor,
          sheenTint: breedDef.visual.sheenTint,
          ornament: saved.lifeStage === 'lamb' ? 'none' : breedDef.visual.ornament,
          emissiveGlow: saved.lifeStage === 'lamb' ? 0 : breedDef.visual.emissiveGlow,
          isLamb: saved.lifeStage === 'lamb',
        });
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
