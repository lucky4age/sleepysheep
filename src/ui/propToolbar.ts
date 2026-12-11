import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { PlacedDecorationHandle } from '../world/decorations';
import type { FarmlandPlotHandle } from '../world/farmland';
import type { FenceEntityHandle } from '../world/fences';
import { getWorldEntityDisplayName } from '../systems/progression';

export interface PropToolbarOptions {
  container?: HTMLElement;
  onToggleRotate: (handle: PlacedDecorationHandle) => void;
  onOpenEntry?: (handle: PlacedDecorationHandle) => void;
  onRecall: (handle: PlacedDecorationHandle) => void;
  /** 轻推开关自适应小木门 */
  onToggleGateSwing?: (handle: FenceEntityHandle) => void;
  onToggleGateLock?: (handle: FenceEntityHandle) => void;
  onRingBell?: (handle: PlacedDecorationHandle) => void;
  /** 收回已有木篱笆或小木门 */
  onRecallFence?: (handle: FenceEntityHandle) => void;
  /** 退田恢复草地 */
  onRetireFarmland?: (handle: FarmlandPlotHandle) => void;
}

const ROOT_ID = 'prop-toolbar';
const STYLE_ID = 'prop-toolbar-style';
const HEAD_GAP_PX = 14;
const SIDE_MARGIN_PX = 96;
const TOP_MARGIN_PX = 54;
const BOTTOM_MARGIN_PX = 24;
const ENTER_LIFT_PX = 7;

const SVG_ATTRS = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

const ROTATE_ICON = `<svg viewBox="0 0 24 24" ${SVG_ATTRS}><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`;
const OPEN_ICON = `<svg viewBox="0 0 24 24" ${SVG_ATTRS}><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>`;
const LOCK_ICON = `<svg viewBox="0 0 24 24" ${SVG_ATTRS}><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/></svg>`;
const BELL_ICON = `<svg viewBox="0 0 24 24" ${SVG_ATTRS}><path d="M12 3a5 5 0 0 1 5 5c0 4 1.5 6 3 8H4c1.5-2 3-4 3-8a5 5 0 0 1 5-5Zm-2 17a2 2 0 0 0 4 0"/></svg>`;
const RECALL_ICON = `<svg viewBox="0 0 24 24" ${SVG_ATTRS}><path d="M3 10h14l-1.5 9h-11Z"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/><path d="M12 13v3"/></svg>`;

const TOOLBAR_STYLE = `
#${ROOT_ID} {
  --pt-bg: rgba(255, 251, 243, 0.94);
  --pt-border: rgba(164, 144, 118, 0.28);
  --pt-text: #5c4a3a;
  --pt-hover: rgba(246, 228, 198, 0.65);
  --pt-accent-bg: rgba(232, 165, 110, 0.22);
  --pt-accent: #b86842;
  --pt-danger: #bf5b50;
  --pt-danger-hover: rgba(212, 98, 86, 0.14);
  --pt-shadow: rgba(92, 74, 58, 0.15);
  position: fixed;
  top: 0;
  left: 0;
  z-index: 25;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 6px;
  border-radius: 999px;
  background: var(--pt-bg);
  border: 1px solid var(--pt-border);
  box-shadow: 0 8px 24px var(--pt-shadow);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: var(--pt-text);
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
  transform: translate3d(0, 0, 0) translate(-50%, -100%);
  transform-origin: 50% 100%;
  will-change: transform, opacity;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
}
#${ROOT_ID}.pt-night {
  --pt-bg: rgba(26, 36, 56, 0.90);
  --pt-border: rgba(150, 174, 214, 0.24);
  --pt-text: #efe7d8;
  --pt-hover: rgba(244, 192, 106, 0.18);
  --pt-accent-bg: rgba(240, 185, 104, 0.22);
  --pt-accent: #f0b968;
  --pt-danger: #f08a7e;
  --pt-danger-hover: rgba(240, 138, 126, 0.18);
  --pt-shadow: rgba(6, 10, 22, 0.44);
}
#${ROOT_ID} .pt-arrow {
  position: absolute;
  left: 50%;
  bottom: -6px;
  width: 14px;
  height: 8px;
  margin-left: -7px;
  display: block;
  pointer-events: none;
}
#${ROOT_ID} .pt-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
  transition: background-color 150ms ease, transform 100ms ease;
}
#${ROOT_ID} .pt-btn:hover {
  background: var(--pt-hover);
}
#${ROOT_ID} .pt-btn:active {
  transform: scale(0.93);
}
#${ROOT_ID} .pt-btn--open {
  background: var(--pt-accent-bg);
  color: var(--pt-accent);
}
#${ROOT_ID} .pt-btn--active {
  background: var(--pt-accent-bg);
  color: var(--pt-accent);
}
#${ROOT_ID} .pt-btn--recall {
  color: var(--pt-danger);
}
#${ROOT_ID} .pt-btn--recall:hover {
  background: var(--pt-danger-hover);
}
#${ROOT_ID} .pt-icon {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
#${ROOT_ID} .pt-icon svg {
  width: 14px;
  height: 14px;
  display: block;
}
#${ROOT_ID} .pt-sep {
  width: 1px;
  height: 14px;
  background: var(--pt-border);
  flex: 0 0 auto;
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
  style.textContent = TOOLBAR_STYLE;
  document.head.appendChild(style);
  styleElement = style;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0 || !styleElement) return;
  styleElement.remove();
  styleElement = null;
}

/**
 * 物件头顶极简气泡动作条（Step 2.3b）：
 * 平时完全隐藏（0 HUD）；轻点任意场景物件在头顶轻盈浮现：
 * - 所有物件：左转 45° / 右转 45°
 * - 心愿看板 / 园艺推车：专属「打开」按钮
 * - 可回收物件：专属「收回」按钮（优雅收回推车库存）
 */
export class PropToolbar {
  private readonly options: PropToolbarOptions;
  private readonly root: HTMLDivElement;
  private readonly openBtn: HTMLButtonElement;
  private readonly openIcon: HTMLSpanElement;
  private readonly openLabel: HTMLSpanElement;
  private readonly openSep: HTMLSpanElement;
  private readonly lockBtn: HTMLButtonElement;
  private readonly lockLabel: HTMLSpanElement;
  private readonly lockSep: HTMLSpanElement;
  private readonly rotateBtn: HTMLButtonElement;
  private readonly rotateLabel: HTMLSpanElement;
  private readonly recallBtn: HTMLButtonElement;
  private readonly recallLabel: HTMLSpanElement;
  private readonly recallSep: HTMLSpanElement;
  private readonly statusTag: HTMLSpanElement;
  private readonly statusSep: HTMLSpanElement;
  private readonly arrowPath: SVGPathElement;

  private readonly scaleSpring = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);
  private readonly worldPoint = new THREE.Vector3();
  private readonly projected = new THREE.Vector3();

  private target: PlacedDecorationHandle | null = null;
  private fenceTarget: { handle: FenceEntityHandle; getAnchor: () => { x: number; y: number; z: number } | null } | null = null;
  private farmlandTarget: { handle: FarmlandPlotHandle; getAnchor: () => { x: number; y: number; z: number } | null } | null = null;
  private visible = false;
  private disposed = false;

  constructor(options: PropToolbarOptions) {
    this.options = options;
    acquireStyle();

    this.root = document.createElement('div');
    this.root.id = ROOT_ID;
    this.root.setAttribute('role', 'toolbar');

    this.openBtn = this.makeButton('打开', OPEN_ICON, 'pt-btn pt-btn--open', () => {
      if (this.fenceTarget) {
        if (this.fenceTarget.handle.locked !== true) this.options.onToggleGateSwing?.(this.fenceTarget.handle);
        return;
      }
      if (!this.target) return;
      const handle = this.target;
      this.hide();
      if (handle.type === 'pasture_bell') this.options.onRingBell?.(handle);
      else this.options.onOpenEntry?.(handle);
    });
    this.openIcon = this.openBtn.querySelector('.pt-icon') as HTMLSpanElement;
    this.openLabel = this.openBtn.querySelector('span:last-child') as HTMLSpanElement;
    this.openSep = this.makeSep();

    this.lockBtn = this.makeButton('上锁轮牧', LOCK_ICON, 'pt-btn', () => {
      const target = this.fenceTarget;
      if (target?.handle.type !== 'wooden_gate') return;
      this.options.onToggleGateLock?.(target.handle);
      if (this.fenceTarget === target) this.refreshGateButtons(target.handle);
    });
    this.lockLabel = this.lockBtn.querySelector('span:last-child') as HTMLSpanElement;
    this.lockSep = this.makeSep();

    this.rotateBtn = this.makeButton('转向', ROTATE_ICON, 'pt-btn', () => {
      if (this.target) this.options.onToggleRotate(this.target);
    });
    this.rotateLabel = this.rotateBtn.querySelector('span:last-child') as HTMLSpanElement;

    this.statusTag = document.createElement('span');
    this.statusTag.style.padding = '0 8px';
    this.statusTag.style.fontSize = '11.5px';
    this.statusTag.style.opacity = '0.82';
    this.statusTag.style.whiteSpace = 'nowrap';
    this.statusTag.style.display = 'none';
    this.statusSep = this.makeSep();
    this.statusSep.style.display = 'none';

    this.recallSep = this.makeSep();
    this.recallBtn = this.makeButton('收回', RECALL_ICON, 'pt-btn pt-btn--recall', () => {
      if (this.farmlandTarget) {
        const handle = this.farmlandTarget.handle;
        this.hide();
        this.options.onRetireFarmland?.(handle);
        return;
      }
      if (this.fenceTarget) {
        const handle = this.fenceTarget.handle;
        this.hide();
        this.options.onRecallFence?.(handle);
        return;
      }
      if (!this.target || !this.target.removable) return;
      const handle = this.target;
      this.hide();
      this.options.onRecall(handle);
    });
    this.recallLabel = this.recallBtn.querySelector('span:last-child') as HTMLSpanElement;

    const arrowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrowSvg.setAttribute('class', 'pt-arrow');
    arrowSvg.setAttribute('viewBox', '0 0 14 8');
    this.arrowPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    this.arrowPath.setAttribute('d', 'M1 0 L7 7 L13 0 Z');
    this.arrowPath.setAttribute('fill', 'rgba(255, 251, 243, 0.94)');
    arrowSvg.append(this.arrowPath);

    this.root.append(
      this.statusTag,
      this.statusSep,
      this.openBtn,
      this.openSep,
      this.lockBtn,
      this.lockSep,
      this.rotateBtn,
      this.recallSep,
      this.recallBtn,
      arrowSvg,
    );

    this.root.addEventListener('pointerdown', this.stopProp);
    this.root.addEventListener('click', this.stopProp);
    (options.container ?? document.body).appendChild(this.root);
  }

  show(handle: PlacedDecorationHandle): void {
    if (this.disposed) return;
    const same = this.target?.id === handle.id && this.visible;
    this.target = handle;
    this.fenceTarget = null;
    this.farmlandTarget = null;
    this.visible = true;
    this.root.setAttribute('aria-label', `${getWorldEntityDisplayName(handle.type)}操作`);

    this.statusTag.style.display = 'none';
    this.statusSep.style.display = 'none';
    const isEntry = handle.type === 'wish_board' || handle.type === 'garden_cart';
    const isBell = handle.type === 'pasture_bell';
    this.openIcon.innerHTML = isBell ? BELL_ICON : OPEN_ICON;
    this.openLabel.textContent = isBell ? '摇铃唤羊' : '打开';
    this.openBtn.style.display = isEntry || isBell ? '' : 'none';
    this.openSep.style.display = isEntry || isBell ? '' : 'none';
    this.lockBtn.style.display = 'none';
    this.lockSep.style.display = 'none';
    this.rotateBtn.style.display = '';

    this.recallLabel.textContent = '收回';
    this.recallBtn.style.display = handle.removable ? '' : 'none';
    this.recallSep.style.display = handle.removable ? '' : 'none';

    this.root.style.visibility = 'visible';
    this.root.style.pointerEvents = 'auto';
    if (!same) {
      this.scaleSpring.snapTo(0.84);
      this.scaleSpring.setTarget(1);
    }
  }

  /** 为已摆放的木篱笆段或自适应小木门展示头顶气泡动作条。 */
  showFence(
    handle: FenceEntityHandle,
    getAnchor: () => { x: number; y: number; z: number } | null,
  ): void {
    if (this.disposed) return;
    const same = this.fenceTarget?.handle.id === handle.id && this.visible;
    this.target = null;
    this.fenceTarget = { handle, getAnchor };
    this.farmlandTarget = null;
    this.visible = true;
    this.root.setAttribute('aria-label', handle.kind === 'gate' ? '自适应小木门操作' : '田园木篱笆操作');

    this.statusTag.style.display = 'none';
    this.statusSep.style.display = 'none';
    this.openIcon.innerHTML = OPEN_ICON;
    this.openLabel.textContent = '推门';
    this.refreshGateButtons(handle);
    this.rotateBtn.style.display = 'none';
    this.recallSep.style.display = 'none';
    this.recallLabel.textContent = '收回';
    this.recallBtn.style.display = '';

    this.root.style.visibility = 'visible';
    this.root.style.pointerEvents = 'auto';
    if (!same) {
      this.scaleSpring.snapTo(0.84);
      this.scaleSpring.setTarget(1);
    }
  }

  private refreshGateButtons(handle: FenceEntityHandle): void {
    const isGate = handle.type === 'wooden_gate';
    const locked = handle.locked === true;
    this.openBtn.style.display = isGate && !locked ? '' : 'none';
    this.openSep.style.display = this.openBtn.style.display;
    this.lockBtn.style.display = isGate ? '' : 'none';
    this.lockSep.style.display = this.lockBtn.style.display;
    this.lockLabel.textContent = locked ? '已上锁·解锁' : '上锁轮牧';
    this.lockBtn.classList.toggle('pt-btn--active', locked);
  }

  /** 为已有动态麦田地块展示头顶气泡动作条（生长状态 + 退田恢复草地）。 */
  showFarmland(
    handle: FarmlandPlotHandle,
    getAnchor: () => { x: number; y: number; z: number } | null,
  ): void {
    if (this.disposed) return;
    const same = this.farmlandTarget?.handle.id === handle.id && this.visible;
    this.target = null;
    this.fenceTarget = null;
    this.farmlandTarget = { handle, getAnchor };
    this.visible = true;
    this.root.setAttribute('aria-label', '田园麦田操作');

    const pct = Math.round(handle.growthProgress * 100);
    const stageText = handle.growthProgress >= 0.99
      ? '金黄成熟'
      : handle.growthProgress >= 0.45
        ? `抽穗 ${pct}%`
        : `秧苗 ${pct}%`;
    this.statusTag.textContent = `麦田 · ${stageText}`;
    this.statusTag.style.display = '';
    this.statusSep.style.display = '';

    this.openBtn.style.display = 'none';
    this.openSep.style.display = 'none';
    this.lockBtn.style.display = 'none';
    this.lockSep.style.display = 'none';
    this.rotateBtn.style.display = 'none';
    this.recallSep.style.display = 'none';
    this.recallLabel.textContent = '退田恢复草地';
    this.recallBtn.style.display = '';

    this.root.style.visibility = 'visible';
    this.root.style.pointerEvents = 'auto';
    if (!same) {
      this.scaleSpring.snapTo(0.84);
      this.scaleSpring.setTarget(1);
    }
  }

  hide(): void {
    if (!this.visible && !this.target && !this.fenceTarget && !this.farmlandTarget) return;
    this.visible = false;
    this.target = null;
    this.fenceTarget = null;
    this.farmlandTarget = null;
    this.scaleSpring.setTarget(0);
    this.root.style.pointerEvents = 'none';
  }

  isVisible(): boolean {
    return this.visible;
  }

  getTargetId(): string | null {
    return this.target?.id ?? this.fenceTarget?.handle.id ?? this.farmlandTarget?.handle.id ?? null;
  }

  setRotating(active: boolean): void {
    this.rotateBtn.classList.toggle('pt-btn--active', active);
    this.rotateLabel.textContent = active ? '完成转向' : '转向';
  }

  setNightTheme(isNight: boolean): void {
    this.root.classList.toggle('pt-night', isNight);
    this.arrowPath.setAttribute('fill', isNight ? 'rgba(26, 36, 56, 0.90)' : 'rgba(255, 251, 243, 0.94)');
  }

  update(dt: number, camera: THREE.Camera): void {
    if (this.disposed) return;
    this.scaleSpring.step(dt);
    const s = Math.max(0, this.scaleSpring.value);

    if (!this.visible && s < 0.03) {
      this.root.style.opacity = '0';
      this.root.style.visibility = 'hidden';
      return;
    }

    if (this.target || this.fenceTarget || this.farmlandTarget) {
      if (this.target) {
        if (!this.target.isVisible || !this.target.root.parent) {
          this.hide();
          return;
        }
        this.target.root.getWorldPosition(this.worldPoint);
        this.worldPoint.y += this.target.toolbarHeight;
      } else if (this.fenceTarget) {
        const anchor = this.fenceTarget.getAnchor();
        if (!anchor) {
          this.hide();
          return;
        }
        this.worldPoint.set(anchor.x, anchor.y, anchor.z);
      } else if (this.farmlandTarget) {
        const anchor = this.farmlandTarget.getAnchor();
        if (!anchor) {
          this.hide();
          return;
        }
        this.worldPoint.set(anchor.x, anchor.y, anchor.z);
      }
      this.projected.copy(this.worldPoint).project(camera);

      if (this.projected.z > 1) {
        this.root.style.opacity = '0';
        return;
      }

      const w = window.innerWidth;
      const h = window.innerHeight;
      const rawX = (this.projected.x * 0.5 + 0.5) * w;
      const rawY = (-this.projected.y * 0.5 + 0.5) * h - HEAD_GAP_PX;
      const hasNewActions = this.fenceTarget?.handle.type === 'wooden_gate' || this.target?.type === 'pasture_bell';
      const sideMargin = hasNewActions
        ? Math.min(w * 0.5, Math.max(SIDE_MARGIN_PX, this.root.offsetWidth * 0.5 + 8))
        : SIDE_MARGIN_PX;
      const x = THREE.MathUtils.clamp(rawX, sideMargin, Math.max(sideMargin, w - sideMargin));
      const y = THREE.MathUtils.clamp(rawY, TOP_MARGIN_PX, Math.max(TOP_MARGIN_PX, h - BOTTOM_MARGIN_PX));
      const lift = (1 - Math.min(1, s)) * ENTER_LIFT_PX;

      this.root.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + lift).toFixed(1)}px, 0) translate(-50%, -100%) scale(${s.toFixed(3)})`;
    }

    this.root.style.opacity = String(THREE.MathUtils.clamp(s, 0, 1));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeEventListener('pointerdown', this.stopProp);
    this.root.removeEventListener('click', this.stopProp);
    this.root.remove();
    releaseStyle();
  }

  private makeButton(
    label: string,
    iconSvg: string,
    className: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    const icon = document.createElement('span');
    icon.className = 'pt-icon';
    icon.innerHTML = iconSvg;
    const text = document.createElement('span');
    text.textContent = label;
    btn.append(icon, text);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private makeSep(): HTMLSpanElement {
    const sep = document.createElement('span');
    sep.className = 'pt-sep';
    sep.setAttribute('aria-hidden', 'true');
    return sep;
  }

  private readonly stopProp = (event: Event): void => {
    event.stopPropagation();
  };
}
