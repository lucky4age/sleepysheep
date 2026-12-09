import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';

export interface ViewportPoint {
  x: number;
  y: number;
}

const HUD_ID = 'transient-wool-hud';
const STYLE_ID = 'transient-wool-hud-style';
const NOTICE_ID = 'transient-wool-notice';
/** 无新毛球抵达后，胶囊停留多久开始退场。 */
const HOLD_SECONDS = 2.4;
/** 退场时额外上浮的像素量，制造「轻轻飘走」的感觉。 */
const EXIT_DRIFT = 8;
/** 抵达瞬间给缩放弹簧的冲量，经 snappy 预设衰减后约 5% 的克制微弹。 */
const POP_IMPULSE = 1.9;

const HUD_STYLE = `
#${HUD_ID} {
  position: fixed;
  top: 22px;
  left: 50%;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 15px 7px 12px;
  border-radius: 999px;
  background: rgba(255, 251, 243, 0.88);
  border: 1px solid rgba(164, 144, 118, 0.24);
  box-shadow: 0 6px 20px rgba(92, 74, 58, 0.10);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  color: #5c4a3a;
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  opacity: 0;
  pointer-events: none;
  transform: translate3d(-50%, -10px, 0);
  transform-origin: 50% 0%;
  will-change: transform, opacity;
  user-select: none;
  -webkit-user-select: none;
}
#${HUD_ID} .wool-hud-icon {
  display: block;
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
}
#${HUD_ID} .wool-hud-count {
  min-width: 1.6em;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-feature-settings: 'tnum' 1;
}
#${NOTICE_ID} {
  position: fixed;
  top: 22px;
  left: 50%;
  z-index: 20;
  display: flex;
  align-items: center;
  padding: 9px 18px;
  border-radius: 999px;
  background: rgba(255, 251, 243, 0.9);
  border: 1px solid rgba(164, 144, 118, 0.24);
  box-shadow: 0 6px 20px rgba(92, 74, 58, 0.12);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  color: #5c4a3a;
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: 0.01em;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transform: translate3d(-50%, -8px, 0);
  transform-origin: 50% 0%;
  will-change: transform, opacity;
  user-select: none;
  -webkit-user-select: none;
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
  style.textContent = HUD_STYLE;
  document.head.appendChild(style);
  styleElement = style;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0 || !styleElement) return;
  styleElement.remove();
  styleElement = null;
}

const WOOL_ICON = `
<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
  <g fill="#fffaf0" stroke="#7c6753" stroke-width="1.25" stroke-linejoin="round">
    <circle cx="7.7" cy="14.3" r="4.2" />
    <circle cx="12.2" cy="11.3" r="4.5" />
    <circle cx="16.5" cy="14.5" r="3.7" />
  </g>
</svg>`;

/**
 * 平时完全不可见的羊毛计数胶囊：只在毛球飞抵顶部时短暂浮现。
 * 所有动画都由 update(dt) 驱动，避免额外的 setInterval / 强制重排。
 */
export class TransientWoolHud {
  private readonly root: HTMLDivElement;
  private readonly countLabel: HTMLSpanElement;
  private readonly noticeRoot: HTMLDivElement;
  private readonly noticeLabel: HTMLSpanElement;
  private readonly countSpring = new Spring1D(0, TACTILE_SNAP_PRESETS.smooth);
  private readonly popSpring = new Spring1D(1, TACTILE_SNAP_PRESETS.snappy);
  private readonly riseSpring = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);

  private count = 0;
  private renderedCount = 0;
  private presence = 0;
  private hold = 0;
  private shown = false;
  private leaving = false;

  private noticePresence = 0;
  private noticeHold = 0;
  private noticeHoldSeconds = 3.2;
  private noticeShown = false;
  private noticeLeaving = false;

  constructor(container?: HTMLElement) {
    acquireStyle();

    this.root = document.createElement('div');
    this.root.id = HUD_ID;
    this.root.setAttribute('aria-hidden', 'true');
    this.root.style.opacity = '0';

    const icon = document.createElement('span');
    icon.className = 'wool-hud-icon';
    icon.innerHTML = WOOL_ICON;

    this.countLabel = document.createElement('span');
    this.countLabel.className = 'wool-hud-count';
    this.countLabel.textContent = '0';

    this.root.append(icon, this.countLabel);
    (container ?? document.body).appendChild(this.root);

    this.noticeRoot = document.createElement('div');
    this.noticeRoot.id = NOTICE_ID;
    this.noticeRoot.setAttribute('aria-hidden', 'true');
    this.noticeRoot.style.opacity = '0';

    this.noticeLabel = document.createElement('span');
    this.noticeLabel.className = 'wool-notice-label';

    this.noticeRoot.append(this.noticeLabel);
    (container ?? document.body).appendChild(this.noticeRoot);
  }

  /** 胶囊中心的视口像素坐标，供 3D 毛球飞顶瞄准。 */
  getTargetViewportPoint(): ViewportPoint {
    const rect = this.root.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { x: window.innerWidth / 2, y: 34 };
    }
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }

  /** 毛球真正飞抵顶部时调用：浮现、计数平滑滚动、微弹，并重置 2.4s 淡出计时。 */
  onWoolArrived(amount = 1): void {
    const gain = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 1;
    if (gain <= 0) return;

    const wasHidden = !this.shown;
    this.shown = true;
    this.leaving = false;
    this.hold = 0;

    this.count += gain;
    this.countSpring.setTarget(this.count);

    if (wasHidden) {
      this.presence = Math.max(this.presence, 0.55);
      this.riseSpring.snapTo(-10);
      this.riseSpring.setTarget(0);
    }

    // 每次抵达只触发一次微弹：从静止重新起跳，避免连续叠加成多次果冻晃动。
    this.popSpring.snapTo(1);
    this.popSpring.impulse(POP_IMPULSE);
  }

  /** 顶部暖米白毛玻璃提示条：默认完全隐身，调用时轻盈浮现，停留后自动淡出。 */
  showNotice(text: string, holdSeconds = 3.2): void {
    const label = typeof text === 'string' ? text : String(text ?? '');
    if (!label) return;
    this.noticeLabel.textContent = label;
    this.noticeShown = true;
    this.noticeLeaving = false;
    this.noticeHold = 0;
    this.noticeHoldSeconds = Number.isFinite(holdSeconds) ? Math.max(0.4, holdSeconds) : 3.2;
    // 羊毛胶囊同时显示时柔和错开，避免两条胶囊叠在一起。
    const offset = this.shown && this.presence > 0.02 ? 42 : 0;
    this.noticeRoot.style.top = `${22 + offset}px`;
  }

  /** 每帧驱动数字滚动、微弹与自动淡出。 */
  update(dt: number): void {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.1);
    this.updateNotice(step);

    if (this.shown) {
      if (this.leaving) {
        this.presence += (0 - this.presence) * (1 - Math.exp(-9 * step));
        if (this.presence < 0.012) {
          this.presence = 0;
          this.shown = false;
          this.leaving = false;
        }
      } else {
        this.hold += step;
        if (this.hold >= HOLD_SECONDS) {
          this.leaving = true;
        }
        this.presence += (1 - this.presence) * (1 - Math.exp(-22 * step));
      }
    }

    const rise = this.riseSpring.step(step);
    const pop = this.popSpring.step(step);
    const display = Math.round(this.countSpring.step(step));
    if (display !== this.renderedCount) {
      this.renderedCount = display;
      this.countLabel.textContent = String(display);
    }

    if (!this.shown && this.presence === 0) {
      this.root.style.opacity = '0';
      return;
    }

    const drift = this.leaving ? -(1 - this.presence) * EXIT_DRIFT : 0;
    this.root.style.opacity = this.presence.toFixed(3);
    this.root.style.transform =
      `translate3d(-50%, ${(rise + drift).toFixed(2)}px, 0) scale(${pop.toFixed(4)})`;
  }

  /** 驱动提示条的浮现、停留与平滑淡出（完全由 update(dt) 推进）。 */
  private updateNotice(step: number): void {
    if (!this.noticeShown) return;

    if (this.noticeLeaving) {
      this.noticePresence += (0 - this.noticePresence) * (1 - Math.exp(-9 * step));
      if (this.noticePresence < 0.012) {
        this.noticePresence = 0;
        this.noticeShown = false;
        this.noticeLeaving = false;
        this.noticeRoot.style.opacity = '0';
        this.noticeRoot.style.transform = 'translate3d(-50%, -8px, 0)';
        return;
      }
    } else {
      this.noticeHold += step;
      if (this.noticeHold >= this.noticeHoldSeconds) this.noticeLeaving = true;
      this.noticePresence += (1 - this.noticePresence) * (1 - Math.exp(-18 * step));
    }

    const offset = this.shown && this.presence > 0.02 ? 42 : 0;
    this.noticeRoot.style.top = `${22 + offset}px`;
    const rise = (1 - this.noticePresence) * -8;
    this.noticeRoot.style.opacity = this.noticePresence.toFixed(3);
    this.noticeRoot.style.transform = `translate3d(-50%, ${rise.toFixed(2)}px, 0)`;
  }

  /** 启动读档时静默恢复计数；不改变显示状态，保证 0 HUD 完全隐身。 */
  setInitialCount(count: number): void {
    const n = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
    this.count = n;
    this.renderedCount = n;
    this.countSpring.snapTo(n);
    this.countLabel.textContent = String(n);
  }

  /** 消耗羊毛（完成心愿或换金币时静默扣减，不弹出顶部飞顶胶囊）。 */
  spendWool(amount: number): boolean {
    const cost = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
    if (cost <= 0) return true;
    if (this.count < cost) return false;
    this.count -= cost;
    this.renderedCount = this.count;
    this.countSpring.snapTo(this.count);
    this.countLabel.textContent = String(this.count);
    return true;
  }

  getCount(): number {
    return this.count;
  }

  dispose(): void {
    this.root.remove();
    this.noticeRoot.remove();
    releaseStyle();
  }
}
