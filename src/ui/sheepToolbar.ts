import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { SheepAgent } from '../entities/sheepAI';

export interface SheepToolbarOptions {
  container?: HTMLElement;
  shearThreshold?: number;
  onPet: (agent: SheepAgent) => void;
  onShear: (agent: SheepAgent) => void;
}

const ROOT_ID = 'sheep-toolbar';
const STYLE_ID = 'sheep-toolbar-style';

/** 头顶相对 mesh root 的世界坐标抬升量。 */
const HEAD_OFFSET = 0.95;
/** 气泡底部与头顶之间的留白。 */
const HEAD_GAP_PX = 14;
/** 视口夹紧：左右各留 88px，顶部留 54px。 */
const SIDE_MARGIN_PX = 88;
const TOP_MARGIN_PX = 54;
const BOTTOM_MARGIN_PX = 24;
/** 弹入时自下而上浮现的起始位移。 */
const ENTER_LIFT_PX = 7;
const DEFAULT_SHEAR_THRESHOLD = 0.85;

const RING_RADIUS = 10.6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** 毛量变化小于该值时不写 DOM，避免每帧无谓的样式重算。 */
const WOOL_EPSILON = 0.0015;

const TOOLBAR_STYLE = `
#${ROOT_ID} {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 24;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px;
  border-radius: 999px;
  background: rgba(255, 251, 243, 0.93);
  border: 1px solid rgba(164, 144, 118, 0.28);
  box-shadow: 0 8px 24px rgba(92, 74, 58, 0.14);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: #5c4a3a;
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12.5px;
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
#${ROOT_ID} .st-arrow {
  position: absolute;
  left: 50%;
  bottom: -6px;
  width: 14px;
  height: 8px;
  margin-left: -7px;
  display: block;
  pointer-events: none;
}
#${ROOT_ID} .st-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px 6px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #5c4a3a;
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 160ms ease, transform 110ms ease;
  transform-origin: 50% 60%;
}
#${ROOT_ID} .st-btn:hover {
  background: rgba(245, 226, 194, 0.55);
}
#${ROOT_ID} .st-btn:active {
  transform: scale(0.95);
}
#${ROOT_ID} .st-btn:focus-visible {
  outline: 2px solid rgba(216, 155, 72, 0.6);
  outline-offset: 1px;
}
#${ROOT_ID} .st-btn--ready {
  background: rgba(251, 224, 184, 0.65);
}
#${ROOT_ID} .st-btn--ready:hover {
  background: rgba(248, 214, 164, 0.78);
}
#${ROOT_ID} .st-btn[disabled] {
  cursor: default;
}
#${ROOT_ID} .st-btn[disabled]:hover {
  background: transparent;
}
#${ROOT_ID} .st-btn[disabled]:active {
  transform: none;
}
/* 未满毛时只压低图标与文字，进度环保持清晰，玩家才能一眼看出还差多少毛。 */
#${ROOT_ID} .st-btn[disabled] .st-label,
#${ROOT_ID} .st-btn[disabled] .st-scissors {
  opacity: 0.52;
}
#${ROOT_ID} .st-label {
  white-space: nowrap;
  transition: opacity 160ms ease;
}
#${ROOT_ID} .st-icon {
  position: relative;
  display: block;
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
}
#${ROOT_ID} .st-glyph {
  position: absolute;
  inset: 0;
  width: 22px;
  height: 22px;
  display: block;
}
#${ROOT_ID} .st-ring {
  position: absolute;
  top: 0;
  left: 0;
  width: 22px;
  height: 22px;
  transform: rotate(-90deg);
}
#${ROOT_ID} .st-ring-track {
  fill: none;
  stroke: rgba(164, 144, 118, 0.18);
  stroke-width: 1.9;
}
#${ROOT_ID} .st-ring-fill {
  fill: none;
  stroke: #949f88;
  stroke-width: 1.9;
  stroke-linecap: round;
  transition: stroke 220ms ease;
}
#${ROOT_ID} .st-btn--ready .st-ring-fill {
  stroke: #d89b48;
}
#${ROOT_ID} .st-scissors {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  display: block;
  transition: opacity 160ms ease;
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

const PET_ICON = `
<svg class="st-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  <path d="M7.6 15.9c0-1.6 1.2-2.8 2.8-2.8h3.4c1.6 0 2.8 1.2 2.8 2.8v1.7c0 1.9-1.6 3.5-3.5 3.5h-2c-1.9 0-3.5-1.6-3.5-3.5z"
    fill="#fff7ea" stroke="#6c5643" stroke-width="1.5" stroke-linejoin="round" />
  <g fill="none" stroke="#6c5643" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9.4 13.1V9.5a1.35 1.35 0 0 1 2.7 0v3" />
    <path d="M12.1 12.4V8.2a1.35 1.35 0 0 1 2.7 0v4" />
    <path d="M14.8 12.4V10a1.3 1.3 0 0 1 2.6 0v5.2" />
  </g>
</svg>`;

const SCISSORS_ICON = `
<svg class="st-scissors" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  <g fill="none" stroke="#6c5643" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="7.4" cy="17.2" r="2.5" />
    <circle cx="16.6" cy="17.2" r="2.5" />
    <path d="M9.2 15.3 16.4 6.1" />
    <path d="M14.8 15.3 7.6 6.1" />
  </g>
  <circle cx="12" cy="10.9" r="0.95" fill="#6c5643" />
</svg>`;

/**
 * 指向小羊的圆润小三角：路径不闭合，填充自动闭合而描边只落在两条斜边上，
 * 这样气泡底边不会多出一条横线。
 */
const ARROW_PATH = 'M1.1 0.7 7 7 12.9 0.7';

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

function createSvg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}

/**
 * 小羊头顶的极简气泡工具条：平时完全隐形，轻点小羊后弹入「撸毛 / 剪毛」两个按钮。
 * 位置与毛量进度都由 update(dt, camera) 每帧驱动，避免额外的监听器与强制重排。
 */
export class SheepToolbar {
  private readonly root: HTMLDivElement;
  private readonly petButton: HTMLButtonElement;
  private readonly shearButton: HTMLButtonElement;
  private readonly ringFill: SVGCircleElement;
  private readonly onPet: (agent: SheepAgent) => void;
  private readonly onShear: (agent: SheepAgent) => void;
  private readonly shearThreshold: number;

  private readonly presence = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);
  private readonly lift = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);
  private readonly worldPoint = new THREE.Vector3();

  private selected: SheepAgent | null = null;
  private visible = false;
  private occluded = false;
  private disposed = false;

  private lastWoolGrowth = -1;
  private lastReady: boolean | null = null;

  constructor(options: SheepToolbarOptions) {
    this.onPet = options.onPet;
    this.onShear = options.onShear;
    const threshold = options.shearThreshold;
    this.shearThreshold =
      typeof threshold === 'number' && Number.isFinite(threshold)
        ? THREE.MathUtils.clamp(threshold, 0, 1)
        : DEFAULT_SHEAR_THRESHOLD;

    acquireStyle();

    this.root = document.createElement('div');
    this.root.id = ROOT_ID;
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', '小羊操作');
    this.root.setAttribute('aria-hidden', 'true');

    const arrow = createSvg('svg', { class: 'st-arrow', viewBox: '0 0 14 8' });
    arrow.setAttribute('aria-hidden', 'true');
    arrow.append(
      createSvg('path', {
        d: ARROW_PATH,
        fill: 'rgba(255, 251, 243, 0.93)',
        stroke: 'rgba(164, 144, 118, 0.28)',
        'stroke-width': '1.2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
    this.root.append(arrow);

    this.petButton = document.createElement('button');
    this.petButton.type = 'button';
    this.petButton.className = 'st-btn st-btn--pet';
    this.petButton.setAttribute('aria-label', '撸毛');
    this.petButton.append(this.createIcon(PET_ICON), this.createLabel('撸毛'));
    this.petButton.addEventListener('click', this.handlePetClick);

    this.shearButton = document.createElement('button');
    this.shearButton.type = 'button';
    this.shearButton.className = 'st-btn st-btn--shear';
    this.shearButton.setAttribute('aria-label', '剪毛');
    this.shearButton.disabled = true;

    const ring = createSvg('svg', { class: 'st-ring', viewBox: '0 0 24 24' });
    ring.setAttribute('aria-hidden', 'true');
    const track = createSvg('circle', {
      class: 'st-ring-track',
      cx: '12',
      cy: '12',
      r: String(RING_RADIUS),
    });
    this.ringFill = createSvg('circle', {
      class: 'st-ring-fill',
      cx: '12',
      cy: '12',
      r: String(RING_RADIUS),
      'stroke-dasharray': RING_CIRCUMFERENCE.toFixed(2),
      'stroke-dashoffset': RING_CIRCUMFERENCE.toFixed(2),
    });
    ring.append(track, this.ringFill);

    const icon = document.createElement('span');
    icon.className = 'st-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.append(ring);
    const scissors = document.createElement('span');
    scissors.innerHTML = SCISSORS_ICON;
    icon.append(scissors);
    this.shearButton.append(icon, this.createLabel('剪毛'));
    this.shearButton.addEventListener('click', this.handleShearClick);

    this.root.append(this.petButton, this.shearButton);
    // 按钮上的按下/抬起绝不能穿透到画布，否则会误触空白点击并开始转镜头。
    this.root.addEventListener('pointerdown', this.stopPropagation);
    this.root.addEventListener('click', this.stopPropagation);

    (options.container ?? document.body).appendChild(this.root);
  }

  /** 弹出并绑定到指定小羊；传 null 等同于 hide()。 */
  show(agent: SheepAgent | null): void {
    if (this.disposed) return;
    if (!agent) {
      this.hide();
      return;
    }

    const sameAgent = this.selected === agent;
    this.selected = agent;
    this.syncWool(true);

    if (sameAgent && this.visible) return;

    this.visible = true;
    this.occluded = false;
    this.presence.snapTo(0);
    this.presence.setTarget(1);
    this.lift.snapTo(ENTER_LIFT_PX);
    this.lift.setTarget(0);

    this.root.style.visibility = 'visible';
    this.root.style.pointerEvents = 'auto';
    this.root.style.opacity = '0';
    this.root.setAttribute('aria-hidden', 'false');
  }

  /** 立即收起工具条，恢复 0 HUD。 */
  hide(): void {
    if (this.disposed) return;
    this.selected = null;
    this.visible = false;
    this.occluded = false;
    this.lastWoolGrowth = -1;
    this.lastReady = null;
    this.presence.snapTo(0);
    this.lift.snapTo(0);

    this.root.style.opacity = '0';
    this.root.style.visibility = 'hidden';
    this.root.style.pointerEvents = 'none';
    this.root.setAttribute('aria-hidden', 'true');
  }

  getSelectedAgent(): SheepAgent | null {
    return this.selected;
  }

  isVisible(): boolean {
    return this.visible && !this.disposed;
  }

  /** 每帧把气泡钉在羊头顶，并同步毛量进度环与可剪状态。 */
  update(dt: number, camera: THREE.Camera): void {
    if (this.disposed) return;
    const agent = this.selected;
    if (!agent || !this.visible) return;

    const step = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.1) : 0;

    const root = agent.mesh.root;
    root.getWorldPosition(this.worldPoint);
    // 加上 bodyGroup 的抬升，小羊跳起或蹦跳时不至于让气泡插进羊毛里。
    this.worldPoint.y += HEAD_OFFSET + agent.mesh.bodyGroup.position.y;
    this.worldPoint.project(camera);

    const { x: ndcX, y: ndcY, z: ndcZ } = this.worldPoint;
    const behind =
      !Number.isFinite(ndcX) ||
      !Number.isFinite(ndcY) ||
      !Number.isFinite(ndcZ) ||
      ndcZ > 1;

    if (behind) {
      if (!this.occluded) {
        this.occluded = true;
        this.root.style.visibility = 'hidden';
        this.root.style.pointerEvents = 'none';
      }
      this.syncWool(false);
      return;
    }

    if (this.occluded) {
      this.occluded = false;
      this.root.style.visibility = 'visible';
      this.root.style.pointerEvents = 'auto';
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const sx = (ndcX * 0.5 + 0.5) * width;
    const sy = (-ndcY * 0.5 + 0.5) * height;

    const maxX = Math.max(SIDE_MARGIN_PX, width - SIDE_MARGIN_PX);
    const maxY = Math.max(TOP_MARGIN_PX, height - BOTTOM_MARGIN_PX);
    const x = THREE.MathUtils.clamp(sx, SIDE_MARGIN_PX, maxX);
    const y = THREE.MathUtils.clamp(sy - HEAD_GAP_PX, TOP_MARGIN_PX, maxY);

    const presence = this.presence.step(step);
    const lift = this.lift.step(step);
    const scale = 0.88 + 0.12 * presence;
    const opacity = Math.min(1, Math.max(0, presence));

    this.root.style.opacity = opacity.toFixed(3);
    this.root.style.transform =
      `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) ` +
      `translate(-50%, -100%) translateY(${lift.toFixed(2)}px) scale(${scale.toFixed(4)})`;

    this.syncWool(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.selected = null;
    this.visible = false;
    this.petButton.removeEventListener('click', this.handlePetClick);
    this.shearButton.removeEventListener('click', this.handleShearClick);
    this.root.removeEventListener('pointerdown', this.stopPropagation);
    this.root.removeEventListener('click', this.stopPropagation);
    this.root.remove();
    releaseStyle();
  }

  private readonly stopPropagation = (event: Event): void => {
    event.stopPropagation();
  };

  private readonly handlePetClick = (event: MouseEvent): void => {
    event.stopPropagation();
    const agent = this.selected;
    if (!agent) return;
    this.onPet(agent);
  };

  private readonly handleShearClick = (event: MouseEvent): void => {
    event.stopPropagation();
    const agent = this.selected;
    if (!agent || agent.woolGrowth < this.shearThreshold) return;
    this.onShear(agent);
    this.hide();
  };

  private createLabel(text: string): HTMLSpanElement {
    const label = document.createElement('span');
    label.className = 'st-label';
    label.textContent = text;
    return label;
  }

  private createIcon(markup: string): HTMLSpanElement {
    const icon = document.createElement('span');
    icon.className = 'st-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = markup;
    return icon;
  }

  /** 同步进度环与可剪状态；force 用于 show() 时强制刷新一次。 */
  private syncWool(force: boolean): void {
    const agent = this.selected;
    if (!agent) return;

    const growth = THREE.MathUtils.clamp(agent.woolGrowth, 0, 1);
    if (force || Math.abs(growth - this.lastWoolGrowth) > WOOL_EPSILON) {
      this.lastWoolGrowth = growth;
      this.ringFill.setAttribute(
        'stroke-dashoffset',
        (RING_CIRCUMFERENCE * (1 - growth)).toFixed(2),
      );
    }

    const ready = growth >= this.shearThreshold;
    if (force || ready !== this.lastReady) {
      this.lastReady = ready;
      this.shearButton.disabled = !ready;
      this.shearButton.classList.toggle('st-btn--ready', ready);
    }
  }
}
