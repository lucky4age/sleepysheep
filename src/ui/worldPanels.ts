import {
  DECORATION_CATALOG,
  WOOL_TO_COINS_RATE,
  canFulfillWoolWish,
  evaluateExpansion,
  findEligibleSheepForWish,
  getStageConfig,
  type DecorationType,
  type ExpansionStage,
  type ResidentWish,
} from '../systems/progression';
import { getBreedById } from '../entities/sheepBreeds';

export type WorldPanelKind = 'wish_board' | 'garden_cart';

export interface WorldPanelsState {
  woolCount: number;
  coins: number;
  expansionStage: ExpansionStage;
  wishes: readonly ResidentWish[];
  completedWishCount: number;
  discoveredBreedCount: number;
  placedDecorationCount: number;
  inventory: Partial<Record<DecorationType, number>>;
  sheepList: ReadonlyArray<{
    id: number;
    lifeStage: 'lamb' | 'adult';
    breedId: string;
    woolGrowth: number;
  }>;
}

export interface WorldPanelsOptions {
  container?: HTMLElement;
  getState: () => WorldPanelsState;
  /** 交付毛线心愿，成功返回 true */
  onFulfillWoolWish: (wishId: string) => boolean;
  /** 送养一只成年小羊完成领养心愿，成功返回 true */
  onFulfillAdoptWish: (wishId: string, sheepId: number) => boolean;
  /** 触发牧场扩张仪式，成功返回 true（面板自动关闭以便观赏水彩晕染动画） */
  onExpandPasture: () => boolean;
  /** 把羊毛团换成金币（amount 团），成功返回 true */
  onSellWool: (amount: number) => boolean;
  /** 购买一件功能装饰（直接入库存），成功返回 true */
  onBuyDecoration: (type: DecorationType) => boolean;
  /** 从库存取出装饰进入沙盘实景摆放（会自动关闭面板） */
  onStartPlaceDecoration: (type: DecorationType) => void;
}

const ROOT_ID = 'world-panels';
const STYLE_ID = 'world-panels-style';
const EDGE_PADDING = 20;

const STYLE = `
#${ROOT_ID} {
  --wp-card: rgba(255, 251, 243, 0.97);
  --wp-border: rgba(164, 144, 118, 0.26);
  --wp-text: #5c4a3a;
  --wp-soft: #8b7660;
  --wp-muted: #a99b89;
  --wp-chip: rgba(245, 226, 194, 0.5);
  --wp-chip-strong: rgba(251, 224, 184, 0.82);
  --wp-line: rgba(164, 144, 118, 0.18);
  --wp-shadow: rgba(92, 74, 58, 0.22);
  --wp-scrim: rgba(244, 236, 220, 0.62);
  --wp-btn: rgba(245, 226, 194, 0.55);
  --wp-btn-hover: rgba(248, 214, 164, 0.8);
  --wp-primary: rgba(236, 187, 109, 0.82);
  --wp-primary-hover: rgba(238, 176, 84, 0.94);
  --wp-good: #7c9a62;
  --wp-alert: #dfa548;
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: ${EDGE_PADDING}px;
  box-sizing: border-box;
  background: var(--wp-scrim);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  color: var(--wp-text);
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
  transition: opacity 200ms ease, visibility 0s linear 200ms;
  -webkit-tap-highlight-color: transparent;
}
#${ROOT_ID}.wp-night {
  --wp-card: rgba(26, 36, 56, 0.96);
  --wp-border: rgba(150, 174, 214, 0.24);
  --wp-text: #efe7d8;
  --wp-soft: #c3b9a8;
  --wp-muted: #8e8778;
  --wp-chip: rgba(244, 192, 106, 0.14);
  --wp-chip-strong: rgba(244, 192, 106, 0.28);
  --wp-line: rgba(196, 208, 232, 0.18);
  --wp-shadow: rgba(5, 9, 18, 0.5);
  --wp-scrim: rgba(10, 16, 28, 0.56);
  --wp-btn: rgba(244, 192, 106, 0.16);
  --wp-btn-hover: rgba(244, 192, 106, 0.3);
  --wp-primary: rgba(244, 192, 106, 0.42);
  --wp-primary-hover: rgba(244, 192, 106, 0.58);
  --wp-good: #9fbd82;
}
#${ROOT_ID}.wp-open {
  opacity: 1;
  pointer-events: auto;
  visibility: visible;
  transition: opacity 200ms ease, visibility 0s;
}
#${ROOT_ID} .wp-card {
  width: min(660px, 94vw);
  max-height: 84vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 22px;
  background: var(--wp-card);
  border: 1px solid var(--wp-border);
  box-shadow: 0 26px 70px var(--wp-shadow);
  transform: translateY(10px) scale(0.985);
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), background-color 300ms ease, border-color 300ms ease;
}
#${ROOT_ID} .wp-card:focus {
  outline: none;
}
#${ROOT_ID}.wp-open .wp-card {
  transform: translateY(0) scale(1);
}
#${ROOT_ID} .wp-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 14px 16px 10px;
}
#${ROOT_ID} .wp-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 15px;
  font-weight: 800;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${ROOT_ID} .wp-res {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 5px;
}
#${ROOT_ID} .wp-res-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 9px;
  border-radius: 999px;
  background: var(--wp-chip);
  color: var(--wp-soft);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}
#${ROOT_ID} .wp-res-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.7);
}
#${ROOT_ID} .wp-res-dot--wool {
  background: #fdf7ea;
  border: 1px solid rgba(164, 144, 118, 0.4);
}
#${ROOT_ID} .wp-res-dot--coin {
  background: #e9b95f;
  border: 1px solid rgba(178, 132, 52, 0.4);
}
#${ROOT_ID} .wp-close {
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
  color: var(--wp-soft);
  font: inherit;
  font-size: 19px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}
#${ROOT_ID} .wp-close:hover {
  background: var(--wp-chip);
  color: var(--wp-text);
}
#${ROOT_ID} .wp-tabs {
  display: flex;
  gap: 6px;
  padding: 0 16px 10px;
  border-bottom: 1px solid var(--wp-line);
}
#${ROOT_ID} .wp-tabs[hidden],
#${ROOT_ID} .wp-dot[hidden] {
  display: none;
}
#${ROOT_ID} .wp-tab {
  position: relative;
  padding: 8px 14px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--wp-soft);
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 180ms ease, color 180ms ease;
}
#${ROOT_ID} .wp-tab:hover {
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-tab.wp-active {
  background: var(--wp-chip-strong);
  color: var(--wp-text);
}
#${ROOT_ID} .wp-tab-dot {
  position: absolute;
  top: 4px;
  right: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wp-alert);
  box-shadow: 0 0 0 2px var(--wp-card);
}
#${ROOT_ID} .wp-tab:focus-visible,
#${ROOT_ID} .wp-close:focus-visible,
#${ROOT_ID} .wp-btn:focus-visible {
  outline: 2px solid rgba(216, 155, 72, 0.62);
  outline-offset: 2px;
}
#${ROOT_ID} .wp-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  scrollbar-width: thin;
  scrollbar-color: var(--wp-border) transparent;
}
#${ROOT_ID} .wp-body::-webkit-scrollbar {
  width: 8px;
}
#${ROOT_ID} .wp-body::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--wp-border);
}
#${ROOT_ID} .wp-section + .wp-section {
  margin-top: 16px;
}
#${ROOT_ID} .wp-section-title {
  margin: 0 0 9px;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-note {
  display: flex;
  gap: 12px;
  padding: 12px 14px 12px 10px;
  border-radius: 16px;
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-note + .wp-note {
  margin-top: 9px;
}
#${ROOT_ID} .wp-note-strip {
  flex: 0 0 auto;
  width: 4px;
  border-radius: 999px;
  background: var(--wp-note-tint, rgba(200, 170, 132, 0.5));
}
#${ROOT_ID} .wp-note-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
#${ROOT_ID} .wp-note-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
#${ROOT_ID} .wp-note-person {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  font-weight: 700;
  color: var(--wp-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${ROOT_ID} .wp-reward {
  flex: 0 0 auto;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(233, 185, 95, 0.24);
  color: #a8792f;
  font-size: 10.5px;
  font-weight: 800;
  line-height: 1.1;
  white-space: nowrap;
}
#${ROOT_ID}.wp-night .wp-reward {
  background: rgba(244, 192, 106, 0.18);
  color: #f0c574;
}
#${ROOT_ID} .wp-note-title {
  font-size: 13px;
  font-weight: 800;
  line-height: 1.35;
}
#${ROOT_ID} .wp-note-desc {
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-note-foot {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 4px;
}
#${ROOT_ID} .wp-progress {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
}
#${ROOT_ID} .wp-progress-track {
  flex: 1 1 auto;
  height: 5px;
  border-radius: 999px;
  background: rgba(164, 144, 118, 0.18);
  overflow: hidden;
}
#${ROOT_ID}.wp-night .wp-progress-track {
  background: rgba(196, 208, 232, 0.16);
}
#${ROOT_ID} .wp-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(233, 191, 73, 0.78), rgba(218, 168, 74, 0.92));
}
#${ROOT_ID} .wp-progress-text {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--wp-muted);
  white-space: nowrap;
}
#${ROOT_ID} .wp-wish-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 3px;
}
#${ROOT_ID} .wp-wish-hint {
  font-size: 11px;
  line-height: 1.5;
  color: var(--wp-muted);
}
#${ROOT_ID} .wp-btn {
  flex: 0 0 auto;
  padding: 7px 12px;
  border: 0;
  border-radius: 999px;
  background: var(--wp-btn);
  color: var(--wp-text);
  font: inherit;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  transition: background-color 160ms ease, opacity 160ms ease;
}
#${ROOT_ID} .wp-btn:hover {
  background: var(--wp-btn-hover);
}
#${ROOT_ID} .wp-btn--primary {
  background: var(--wp-primary);
}
#${ROOT_ID} .wp-btn--primary:hover {
  background: var(--wp-primary-hover);
}
#${ROOT_ID} .wp-btn[disabled] {
  opacity: 0.42;
  cursor: default;
  background: var(--wp-btn);
}
#${ROOT_ID} .wp-stage {
  padding: 13px 14px;
  border-radius: 16px;
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-stage-name {
  font-size: 13.5px;
  font-weight: 800;
}
#${ROOT_ID} .wp-stage-sub {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-next {
  padding: 13px 14px;
  border-radius: 16px;
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-next-name {
  font-size: 13px;
  font-weight: 800;
}
#${ROOT_ID} .wp-next-story {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-req {
  margin-top: 10px;
}
#${ROOT_ID} .wp-req-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
}
#${ROOT_ID} .wp-req-label {
  flex: 1 1 auto;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-req-value {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--wp-muted);
}
#${ROOT_ID} .wp-req--met .wp-req-label,
#${ROOT_ID} .wp-req--met .wp-req-value {
  color: var(--wp-good);
}
#${ROOT_ID} .wp-req-track {
  height: 6px;
  border-radius: 999px;
  background: rgba(164, 144, 118, 0.18);
  overflow: hidden;
}
#${ROOT_ID}.wp-night .wp-req-track {
  background: rgba(196, 208, 232, 0.16);
}
#${ROOT_ID} .wp-req-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(128, 158, 104, 0.7), rgba(150, 176, 118, 0.9));
  transition: width 300ms ease;
}
#${ROOT_ID} .wp-expand-btn {
  width: 100%;
  margin-top: 13px;
  padding: 10px 14px;
  font-size: 12.5px;
}
#${ROOT_ID} .wp-done {
  margin-top: 4px;
  padding: 16px;
  border-radius: 16px;
  border: 1px dashed var(--wp-line);
  text-align: center;
  font-size: 12px;
  line-height: 1.7;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-exchange {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 16px;
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-exchange-copy {
  flex: 1 1 200px;
  min-width: 0;
}
#${ROOT_ID} .wp-exchange-title {
  font-size: 12.5px;
  font-weight: 800;
}
#${ROOT_ID} .wp-exchange-sub {
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-exchange-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
#${ROOT_ID} .wp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 11px;
}
@media (max-width: 560px) {
  #${ROOT_ID} .wp-grid {
    grid-template-columns: 1fr;
  }
  #${ROOT_ID} .wp-head {
    flex-wrap: wrap;
  }
}
#${ROOT_ID} .wp-item {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px;
  border-radius: 16px;
  background: var(--wp-chip);
}
#${ROOT_ID} .wp-item--locked {
  opacity: 0.76;
}
#${ROOT_ID} .wp-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
#${ROOT_ID} .wp-item-icon {
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  padding: 4px;
  box-sizing: border-box;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 28%, rgba(255, 255, 255, 0.72), rgba(229, 214, 188, 0.56));
}
#${ROOT_ID}.wp-night .wp-item-icon {
  background: radial-gradient(circle at 35% 28%, rgba(74, 92, 126, 0.55), rgba(36, 48, 72, 0.75));
}
#${ROOT_ID} .wp-item-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}
#${ROOT_ID} .wp-item-name {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  font-weight: 800;
  line-height: 1.25;
}
#${ROOT_ID} .wp-item-name-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
#${ROOT_ID} .wp-item-accent {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.34);
}
#${ROOT_ID} .wp-item-name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${ROOT_ID} .wp-stock {
  align-self: flex-start;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.3);
  color: var(--wp-muted);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.1;
}
#${ROOT_ID}.wp-night .wp-stock {
  background: rgba(196, 208, 232, 0.12);
}
#${ROOT_ID} .wp-item-effect {
  font-size: 11px;
  line-height: 1.55;
  color: var(--wp-soft);
}
#${ROOT_ID} .wp-item-price {
  font-size: 11px;
  font-weight: 800;
  color: var(--wp-muted);
}
#${ROOT_ID} .wp-item-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 1px;
}
#${ROOT_ID} .wp-locked {
  margin-top: 2px;
  padding: 7px 9px;
  border-radius: 10px;
  border: 1px dashed var(--wp-line);
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--wp-muted);
}
#${ROOT_ID} .wp-foot-note {
  margin-top: 13px;
  font-size: 10.5px;
  line-height: 1.65;
  color: var(--wp-muted);
}
#${ROOT_ID} .wp-empty {
  padding: 26px 16px;
  border-radius: 14px;
  border: 1px dashed var(--wp-line);
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: var(--wp-muted);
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

function button(label: string, className: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  node.disabled = disabled;
  if (!disabled) node.addEventListener('click', onClick);
  return node;
}

const DECORATION_ICONS: Record<DecorationType, string> = {
  sakura_tree: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M20 35V20" fill="none" stroke="#9c7b5f" stroke-width="2.4" stroke-linecap="round" />
  <path d="M20 25c-3-1.6-5-4.2-6-7M20 23c3-1 5.2-3 6.4-5.6" fill="none" stroke="#9c7b5f" stroke-width="1.8" stroke-linecap="round" />
  <circle cx="14" cy="13" r="5.4" fill="#f4b3c5" />
  <circle cx="23.5" cy="10.5" r="6" fill="#fad2de" />
  <circle cx="28" cy="16.5" r="4.6" fill="#e58ea8" />
  <circle cx="18.5" cy="17.5" r="4.2" fill="#f4b3c5" />
</svg>`,
  green_tree: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M20 35V20" fill="none" stroke="#8e6c4e" stroke-width="2.5" stroke-linecap="round" />
  <path d="M20 25c-3-1.4-4.8-3.8-5.8-6.4M20 23c3-1 5-2.8 6.2-5.2" fill="none" stroke="#8e6c4e" stroke-width="1.8" stroke-linecap="round" />
  <circle cx="14" cy="14" r="5.6" fill="#709b48" />
  <circle cx="23.5" cy="11.2" r="6.2" fill="#82a855" />
  <circle cx="28" cy="17" r="4.8" fill="#57883e" />
  <circle cx="18.5" cy="18" r="4.4" fill="#6b9647" />
</svg>`,
  river_stone: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <ellipse cx="18.5" cy="24.5" rx="11.5" ry="7.2" fill="#92897a" />
  <path d="M10 22c3-4 10-5 15-2.5 2 1 3 2.5 3.2 4-5.5 1.8-13.5 1.5-18.2-1.5z" fill="#6f874d" opacity="0.85" />
  <ellipse cx="29.5" cy="28.5" rx="4.6" ry="3.1" fill="#837b6d" />
</svg>`,
  pasture_bell: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M13 34V11c0-1.5 1-2.4 2.4-2.4h11" fill="none" stroke="#9b724c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M13 16l5-7" fill="none" stroke="#b3855a" stroke-width="1.8" stroke-linecap="round" />
  <line x1="24" y1="9" x2="24" y2="14" stroke="#c85c48" stroke-width="2" stroke-linecap="round" />
  <path d="M18.2 25.5c.8-4.5 2-9.5 5.8-9.5s5 5 5.8 9.5H18.2z" fill="#e6b55c" stroke="#b88435" stroke-width="1.3" stroke-linejoin="round" />
  <circle cx="24" cy="26.8" r="2.1" fill="#c98e3a" />
</svg>`,
  warm_lantern: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M14 34V9" fill="none" stroke="#7d7568" stroke-width="2.4" stroke-linecap="round" />
  <path d="M14 12h8" fill="none" stroke="#7d7568" stroke-width="2.2" stroke-linecap="round" />
  <path d="M22 12v3" fill="none" stroke="#7d7568" stroke-width="1.8" />
  <rect x="18.5" y="15" width="7" height="9.5" rx="2" fill="#f0b35e" />
  <path d="M18.5 17.5h7M18.5 21.5h7" stroke="#a97f43" stroke-width="0.8" opacity="0.7" />
  <ellipse cx="22" cy="19.7" rx="1.5" ry="2.4" fill="#fff5da" />
</svg>`,
  stone_lantern: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <rect x="16" y="29" width="8" height="4.5" rx="1.4" fill="#a59b8a" />
  <rect x="17.5" y="23.5" width="5" height="6" rx="1.2" fill="#b2a795" />
  <rect x="14.5" y="19.5" width="11" height="4.6" rx="1.6" fill="#a59b8a" />
  <path d="M12.5 19.5L20 13l7.5 6.5z" fill="#8f8577" />
  <circle cx="20" cy="15.4" r="1.5" fill="#f0b35e" />
  <rect x="18.6" y="20.7" width="2.8" height="2.8" rx="0.9" fill="#e6a95a" />
</svg>`,
  flower_patch: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M14 34V23M25 34V21M20 34v-8" fill="none" stroke="#6d9a50" stroke-width="1.7" stroke-linecap="round" />
  <g fill="#f2dc78">
    <ellipse cx="14" cy="17" rx="2.4" ry="3.6" />
    <ellipse cx="10.4" cy="20.4" rx="2.4" ry="3.6" transform="rotate(72 10.4 20.4)" />
    <ellipse cx="13.6" cy="23.6" rx="2.4" ry="3.6" transform="rotate(144 13.6 23.6)" />
    <ellipse cx="17.6" cy="21.2" rx="2.4" ry="3.6" transform="rotate(216 17.6 21.2)" />
    <ellipse cx="18.2" cy="16.4" rx="2.4" ry="3.6" transform="rotate(288 18.2 16.4)" />
  </g>
  <circle cx="14" cy="19.6" r="2.8" fill="#d9a63c" />
  <g fill="#fffaf0">
    <ellipse cx="25" cy="15.8" rx="2" ry="3" />
    <ellipse cx="21.8" cy="18.4" rx="2" ry="3" transform="rotate(70 21.8 18.4)" />
    <ellipse cx="24.6" cy="21.2" rx="2" ry="3" transform="rotate(140 24.6 21.2)" />
    <ellipse cx="28" cy="19" rx="2" ry="3" transform="rotate(210 28 19)" />
  </g>
  <circle cx="25" cy="18.2" r="2.3" fill="#e9bf49" />
  <ellipse cx="20" cy="28" rx="4" ry="2.6" fill="#7aa65a" />
</svg>`,
  windmill: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <path d="M16 34l2-15h4l2 15z" fill="#f0e6d4" stroke="#b3a48d" stroke-width="1.1" />
  <path d="M15 19h10l-5-5z" fill="#c4694f" />
  <circle cx="20" cy="15" r="1.5" fill="#8b6242" />
  <g stroke="#a98a63" stroke-width="1.8" stroke-linecap="round">
    <path d="M20 15L20 5" />
    <path d="M20 15L29 20" />
    <path d="M20 15L11 20" />
    <path d="M20 15L20 25" />
  </g>
  <g fill="#fdf7ea" stroke="#c8b89a" stroke-width="0.7">
    <rect x="18.4" y="5.4" width="3.2" height="5.4" rx="1" />
    <rect x="24.6" y="16.4" width="3.2" height="5.4" rx="1" transform="rotate(51 26.2 19.1)" />
    <rect x="12.2" y="16.4" width="3.2" height="5.4" rx="1" transform="rotate(-51 13.8 19.1)" />
    <rect x="18.4" y="19.6" width="3.2" height="5.4" rx="1" />
  </g>
  <rect x="14" y="33.4" width="12" height="2.6" rx="1.3" fill="#9a9182" />
</svg>`,
  wooden_fence: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <g fill="#d8ab7c" stroke="#a87b52" stroke-width="1">
    <path d="M9 34V14l1.8-3 1.8 3v20z" />
    <path d="M18.2 34V12l1.8-3 1.8 3v22z" />
    <path d="M27.4 34V14l1.8-3 1.8 3v20z" />
  </g>
  <g fill="#c2925f">
    <rect x="7.6" y="18" width="26.8" height="3" rx="1.4" />
    <rect x="7.6" y="26.4" width="26.8" height="3" rx="1.4" />
  </g>
</svg>`,
  wooden_gate: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <g fill="#c99763" stroke="#a2744b" stroke-width="1">
    <rect x="6" y="10" width="4" height="24" rx="1.4" />
    <rect x="30" y="10" width="4" height="24" rx="1.4" />
  </g>
  <g fill="#dcb083" stroke="#a2744b" stroke-width="0.9">
    <rect x="10.6" y="13.4" width="18.8" height="3.4" rx="1.4" />
    <rect x="10.6" y="22" width="18.8" height="3.4" rx="1.4" />
    <rect x="10.6" y="30" width="18.8" height="3.4" rx="1.4" />
    <path d="M18.6 13.4h4v20h-4z" />
  </g>
  <circle cx="12.4" cy="24" r="1.3" fill="#f7ecd8" />
</svg>`,
  wheat_field: `
<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <rect x="3" y="26" width="34" height="8" rx="2" fill="#e2c06a" />
  <g stroke="#b98a3c" stroke-width="1.8" stroke-linecap="round" fill="none">
    <path d="M12 30V14M20 30V10M28 30V14" />
  </g>
  <g fill="#d9ad48">
    <ellipse cx="9.6" cy="13.4" rx="2.3" ry="3.9" transform="rotate(-18 9.6 13.4)" />
    <ellipse cx="14.4" cy="13.4" rx="2.3" ry="3.9" transform="rotate(18 14.4 13.4)" />
    <ellipse cx="17.6" cy="9.4" rx="2.3" ry="3.9" transform="rotate(-18 17.6 9.4)" />
    <ellipse cx="22.4" cy="9.4" rx="2.3" ry="3.9" transform="rotate(18 22.4 9.4)" />
    <ellipse cx="25.6" cy="13.4" rx="2.3" ry="3.9" transform="rotate(-18 25.6 13.4)" />
    <ellipse cx="30.4" cy="13.4" rx="2.3" ry="3.9" transform="rotate(18 30.4 13.4)" />
  </g>
</svg>`,
};

/**
 * 世界实景面板：居民心愿小木看板 + 园艺小推车。
 * 平时完全隐藏（0 HUD），仅在点击 3D 实景入口时展开；
 * 视觉语言与品种图鉴一致，支持昼夜主题、Esc / 点遮罩关闭。
 */
export class WorldPanels {
  private readonly root: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private readonly title: HTMLDivElement;
  private readonly resources: HTMLDivElement;
  private readonly tabs: HTMLDivElement;
  private readonly wishTabButton: HTMLButtonElement;
  private readonly expansionTabButton: HTMLButtonElement;
  private readonly expansionDot: HTMLSpanElement;
  private readonly body: HTMLDivElement;
  private readonly options: WorldPanelsOptions;

  private kind: WorldPanelKind = 'wish_board';
  private wishTab: 'wishes' | 'expansion' = 'wishes';
  private openFlag = false;
  private night = false;
  private disposed = false;

  constructor(options: WorldPanelsOptions) {
    this.options = options;
    acquireStyle();

    this.root = el('div');
    this.root.id = ROOT_ID;
    this.root.setAttribute('aria-hidden', 'true');

    this.card = el('div', 'wp-card');
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.card.setAttribute('aria-label', '牧场心愿与园艺小推车');
    this.card.tabIndex = -1;

    const head = el('div', 'wp-head');
    this.title = el('div', 'wp-title', '居民心愿看板');
    this.resources = el('div', 'wp-res');
    const closeButton = el('button', 'wp-close', '×');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', '关闭面板');
    closeButton.addEventListener('click', () => this.close());
    head.append(this.title, this.resources, closeButton);

    this.tabs = el('div', 'wp-tabs');
    this.wishTabButton = el('button', 'wp-tab', '居民心愿');
    this.wishTabButton.type = 'button';
    this.expansionTabButton = el('button', 'wp-tab', '牧场扩张');
    this.expansionTabButton.type = 'button';
    this.expansionDot = el('span', 'wp-tab-dot');
    this.expansionDot.setAttribute('aria-hidden', 'true');
    this.expansionTabButton.append(this.expansionDot);
    this.wishTabButton.addEventListener('click', () => this.selectWishTab('wishes'));
    this.expansionTabButton.addEventListener('click', () => this.selectWishTab('expansion'));
    this.tabs.append(this.wishTabButton, this.expansionTabButton);

    this.body = el('div', 'wp-body');
    this.card.append(head, this.tabs, this.body);
    this.root.append(this.card);
    (options.container ?? document.body).appendChild(this.root);

    this.root.addEventListener('click', this.handleOverlayClick);
    document.addEventListener('keydown', this.handleKeyDown);
  }

  open(kind: WorldPanelKind, wishTab?: 'wishes' | 'expansion'): void {
    if (this.disposed) return;
    this.kind = kind;
    if (wishTab) this.wishTab = wishTab;
    this.openFlag = true;
    this.root.classList.add('wp-open');
    this.root.setAttribute('aria-hidden', 'false');
    this.refresh();
    this.card.focus();
  }

  close(): void {
    if (this.disposed || !this.openFlag) return;
    this.openFlag = false;
    this.root.classList.remove('wp-open');
    this.root.setAttribute('aria-hidden', 'true');
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  getOpenKind(): WorldPanelKind | null {
    return this.openFlag ? this.kind : null;
  }

  setNightTheme(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    this.root.classList.toggle('wp-night', night);
  }

  /** 重新读取经济、心愿、扩张与库存数据并刷新当前面板。 */
  refresh(): void {
    if (this.disposed) return;
    const state = this.options.getState();
    const isBoard = this.kind === 'wish_board';

    this.card.setAttribute('aria-label', isBoard ? '居民心愿看板' : '园艺小推车');
    this.title.textContent = isBoard ? '居民心愿看板' : '园艺小推车';
    this.resources.replaceChildren(
      this.resourcePill('wp-res-dot--wool', `羊毛 ${state.woolCount} 团`),
      this.resourcePill('wp-res-dot--coin', `金币 ${state.coins}`),
    );

    this.tabs.hidden = !isBoard;
    const expansion = evaluateExpansion(state.expansionStage, {
      completedWishCount: state.completedWishCount,
      discoveredBreedCount: state.discoveredBreedCount,
      placedDecorationCount: state.placedDecorationCount,
      coins: state.coins,
    });
    this.expansionDot.hidden = !expansion.canExpand;
    this.wishTabButton.classList.toggle('wp-active', isBoard && this.wishTab === 'wishes');
    this.expansionTabButton.classList.toggle('wp-active', isBoard && this.wishTab === 'expansion');

    this.body.replaceChildren();
    if (isBoard) {
      this.body.append(this.wishTab === 'expansion'
        ? this.buildExpansionPage(state, expansion)
        : this.buildWishPage(state));
    } else {
      this.body.append(this.buildCartPage(state));
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeEventListener('click', this.handleOverlayClick);
    document.removeEventListener('keydown', this.handleKeyDown);
    this.root.remove();
    releaseStyle();
  }

  private resourcePill(dotClass: string, text: string): HTMLElement {
    const pill = el('span', 'wp-res-pill');
    pill.append(el('span', `wp-res-dot ${dotClass}`), el('span', undefined, text));
    return pill;
  }

  private selectWishTab(tab: 'wishes' | 'expansion'): void {
    if (this.kind !== 'wish_board' || this.wishTab === tab) return;
    this.wishTab = tab;
    this.refresh();
  }

  /* ------------------------------------------------------------------ */
  /* 居民心愿                                                            */
  /* ------------------------------------------------------------------ */

  private buildWishPage(state: WorldPanelsState): HTMLElement {
    const wrap = el('div');
    wrap.append(el('div', 'wp-section-title', '木看板上挂着的心愿'));

    if (state.wishes.length === 0) {
      wrap.append(el('div', 'wp-empty', '看板上暂时没有挂着心愿，居民们正慢慢写下新的期待。'));
      return wrap;
    }

    for (const wish of state.wishes) wrap.append(this.buildWishNote(state, wish));
    return wrap;
  }

  private buildWishNote(state: WorldPanelsState, wish: ResidentWish): HTMLElement {
    const note = el('div', 'wp-note');
    note.style.setProperty('--wp-note-tint', wish.noteTint);
    const strip = el('span', 'wp-note-strip');
    strip.setAttribute('aria-hidden', 'true');

    const main = el('div', 'wp-note-main');
    const top = el('div', 'wp-note-top');
    top.append(
      el('span', 'wp-note-person', wish.residentName),
      el('span', 'wp-reward', `+${wish.rewardCoins} 金币`),
    );
    main.append(top, el('div', 'wp-note-title', wish.title), el('div', 'wp-note-desc', wish.description));

    if (wish.kind === 'wool') {
      const required = wish.woolRequired ?? 0;
      const ready = canFulfillWoolWish(wish, state.woolCount);
      const foot = el('div', 'wp-note-foot');
      const progress = el('div', 'wp-progress');
      const track = el('div', 'wp-progress-track');
      const fill = el('div', 'wp-progress-fill');
      fill.style.width = `${Math.min(100, required > 0 ? (state.woolCount / required) * 100 : 0)}%`;
      track.append(fill);
      progress.append(track, el('span', 'wp-progress-text', `羊毛 ${state.woolCount} / ${required} 团`));
      foot.append(progress);
      foot.append(button(
        '交付毛线',
        ready ? 'wp-btn wp-btn--primary' : 'wp-btn',
        !ready,
        () => {
          if (this.options.onFulfillWoolWish(wish.id)) this.refresh();
        },
      ));
      main.append(foot);
    } else {
      main.append(this.buildAdoptActions(state, wish));
    }

    note.append(strip, main);
    return note;
  }

  private buildAdoptActions(state: WorldPanelsState, wish: ResidentWish): HTMLElement {
    const eligible = findEligibleSheepForWish(wish, state.sheepList);
    if (eligible.length === 0) {
      const hint = el('div', 'wp-wish-hint');
      if (state.sheepList.length <= 1) {
        hint.textContent = '牧场至少要保留 1 只小羊，暂时不能送养。';
      } else if (wish.breedRequired) {
        hint.textContent = `需先培育出成年「${getBreedById(wish.breedRequired).name}」才能完成心愿。`;
      } else {
        hint.textContent = '暂时没有可送养的成年小羊，等小羊长大再来吧。';
      }
      return hint;
    }

    const actions = el('div', 'wp-wish-actions');
    const seen = new Set<string>();
    for (const sheep of eligible) {
      if (seen.has(sheep.breedId)) continue;
      seen.add(sheep.breedId);
      const label = `送养 · ${getBreedById(sheep.breedId).name}`;
      actions.append(button(label, 'wp-btn wp-btn--primary', false, () => {
        if (this.options.onFulfillAdoptWish(wish.id, sheep.id)) this.refresh();
      }));
    }
    return actions;
  }

  /* ------------------------------------------------------------------ */
  /* 牧场扩张                                                            */
  /* ------------------------------------------------------------------ */

  private buildExpansionPage(
    state: WorldPanelsState,
    expansion: ReturnType<typeof evaluateExpansion>,
  ): HTMLElement {
    const wrap = el('div');
    const stageConfig = getStageConfig(state.expansionStage);
    const stage = el('div', 'wp-stage');
    stage.append(
      el('div', 'wp-stage-name', `第 ${state.expansionStage} 阶 · ${stageConfig.name} · 上限 ${stageConfig.maxSheep} 只羊`),
      el('div', 'wp-stage-sub', stageConfig.subtitle),
    );
    wrap.append(stage);

    const requirement = expansion.requirement;
    const progress = expansion.progress;
    if (!requirement || !progress) {
      wrap.append(el('div', 'wp-done', '春樱溪谷牧场已完整舒展，金黄麦田与整条小溪都尽收眼底（上限 12 只羊）。'));
      return wrap;
    }

    const next = el('div', 'wp-next');
    next.append(
      el('div', 'wp-next-name', `下一阶 · ${requirement.targetName}（上限 ${requirement.targetMaxSheep} 只羊）`),
      el('div', 'wp-next-story', requirement.storyText),
    );
    next.append(
      this.buildRequirementRow('完成居民心愿', progress.wishes),
      this.buildRequirementRow('发现绵羊品种', progress.breeds),
      this.buildRequirementRow('摆放牧场装饰', progress.decorations),
      this.buildRequirementRow('筹备扩张金币', progress.coins),
    );

    const expandButton = button(
      `举行扩张仪式（消耗 ${requirement.coinCost} 金币）`,
      expansion.canExpand ? 'wp-btn wp-btn--primary wp-expand-btn' : 'wp-btn wp-expand-btn',
      !expansion.canExpand,
      () => {
        if (this.options.onExpandPasture()) this.close();
        else this.refresh();
      },
    );
    next.append(expandButton);
    wrap.append(next);
    return wrap;
  }

  private buildRequirementRow(
    label: string,
    entry: { current: number; required: number; met: boolean },
  ): HTMLElement {
    const row = el('div', entry.met ? 'wp-req wp-req--met' : 'wp-req');
    const top = el('div', 'wp-req-top');
    top.append(
      el('span', 'wp-req-label', label),
      el('span', 'wp-req-value', `${entry.current} / ${entry.required}`),
    );
    const track = el('div', 'wp-req-track');
    const fill = el('div', 'wp-req-fill');
    fill.style.width = `${Math.min(100, entry.required > 0 ? (entry.current / entry.required) * 100 : 0)}%`;
    track.append(fill);
    row.append(top, track);
    return row;
  }

  /* ------------------------------------------------------------------ */
  /* 园艺小推车                                                          */
  /* ------------------------------------------------------------------ */

  private buildCartPage(state: WorldPanelsState): HTMLElement {
    const wrap = el('div');

    const exchangeSection = el('div', 'wp-section');
    exchangeSection.append(el('div', 'wp-section-title', '羊毛换金币'));
    exchangeSection.append(this.buildExchangeCard(state));
    wrap.append(exchangeSection);

    const decorSection = el('div', 'wp-section');
    decorSection.append(el('div', 'wp-section-title', '功能装饰目录'));
    const grid = el('div', 'wp-grid');
    for (const item of DECORATION_CATALOG) grid.append(this.buildDecorationCard(state, item.type));
    decorSection.append(grid);
    wrap.append(decorSection);

    wrap.append(el(
      'div',
      'wp-foot-note',
      '提示：长按草地上已摆放的装饰 0.5 秒可拎起搬家，拖出草地边界松手即可收回推车。',
    ));
    return wrap;
  }

  private buildExchangeCard(state: WorldPanelsState): HTMLElement {
    const card = el('div', 'wp-exchange');
    const copy = el('div', 'wp-exchange-copy');
    copy.append(
      el('div', 'wp-exchange-title', '羊毛换金币'),
      el('div', 'wp-exchange-sub', `1 团羊毛 = ${WOOL_TO_COINS_RATE} 金币（完成心愿报酬更高哦）`),
    );

    const actions = el('div', 'wp-exchange-actions');
    const sell = (amount: number): void => {
      if (this.options.onSellWool(amount)) this.refresh();
    };
    actions.append(
      button('换 1 团', 'wp-btn', state.woolCount < 1, () => sell(1)),
      button('换 5 团', 'wp-btn', state.woolCount < 5, () => sell(5)),
      button('全部换取', 'wp-btn', state.woolCount < 1, () => sell(state.woolCount)),
    );
    card.append(copy, actions);
    return card;
  }

  private buildDecorationCard(state: WorldPanelsState, type: DecorationType): HTMLElement {
    const item = DECORATION_CATALOG.find((entry) => entry.type === type)!;
    const stock = state.inventory[type] ?? 0;
    const locked = item.minStage > state.expansionStage;

    const card = el('div', locked ? 'wp-item wp-item--locked' : 'wp-item');
    const head = el('div', 'wp-item-head');
    const icon = el('div', 'wp-item-icon');
    icon.innerHTML = DECORATION_ICONS[type];
    const name = el('div', 'wp-item-name');
    const nameRow = el('span', 'wp-item-name-row');
    const accent = el('span', 'wp-item-accent');
    accent.style.background = item.accentColor;
    accent.setAttribute('aria-hidden', 'true');
    nameRow.append(accent, el('span', 'wp-item-name-text', item.name));
    name.append(
      nameRow,
      el('span', 'wp-stock', `库存 ${stock}`),
    );
    head.append(icon, name);
    card.append(head);
    card.append(el('div', 'wp-item-effect', item.effect));

    if (locked) {
      card.append(el(
        'div',
        'wp-locked',
        `需解锁第 ${item.minStage} 阶「${getStageConfig(item.minStage).name}」`,
      ));
      return card;
    }

    card.append(el('div', 'wp-item-price', `价格 ${item.price} 金币`));
    const actions = el('div', 'wp-item-actions');
    actions.append(button(
      `购买（${item.price} 金币）`,
      'wp-btn',
      state.coins < item.price,
      () => {
        if (this.options.onBuyDecoration(type)) this.refresh();
      },
    ));
    if (stock > 0) {
      actions.append(button('去摆放', 'wp-btn wp-btn--primary', false, () => {
        this.close();
        this.options.onStartPlaceDecoration(type);
      }));
    }
    card.append(actions);
    return card;
  }

  /* ------------------------------------------------------------------ */
  /* 遮罩与键盘                                                          */
  /* ------------------------------------------------------------------ */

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
