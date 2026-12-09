export type CornerTimeMode = 'auto' | 'dawn' | 'noon' | 'dusk' | 'night';

export interface CornerControlsOptions {
  container?: HTMLElement;
  initialTimeMode?: CornerTimeMode;
  initialPowerSave?: boolean;
  onTimeModeChange: (mode: CornerTimeMode) => void;
  onPowerSaveChange: (enabled: boolean) => void;
  onCaptureScreenshot: () => void;
  onOpenCodex?: () => void;
  onToggleDebug?: () => void;
}

const ROOT_ID = 'corner-controls';
const STYLE_ID = 'corner-controls-style';
/** 鼠标离开热区后，胶囊停留多久再淡出。 */
const HIDE_DELAY_MS = 450;
/** 热区尺寸：足以为胶囊留出宽松的移入跑道，又不至于吃掉太多画布交互。 */
const HOTSPOT_WIDTH = 384;
const HOTSPOT_HEIGHT = 64;

const SVG_ATTRS =
  'fill="none" stroke="currentColor" stroke-width="1.4" ' +
  'stroke-linecap="round" stroke-linejoin="round"';

const AUTO_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="8.1" />
  <path d="M12 7.7v4.6l3.1 1.85" />
</svg>`;

const DAWN_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M3.6 16.4h16.8" />
  <path d="M6.2 19.6h11.6" />
  <path d="M8.1 16.4a3.9 3.9 0 0 1 7.8 0" />
  <path d="M12 3.8v2.4" />
  <path d="M6.3 6.9l1.7 1.7" />
  <path d="M17.7 6.9l-1.7 1.7" />
  <path d="M3.8 12.1h2.4" />
  <path d="M17.8 12.1h2.4" />
</svg>`;

const NOON_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="4.1" />
  <path d="M12 2.9v2.1" />
  <path d="M12 19v2.1" />
  <path d="M2.9 12h2.1" />
  <path d="M19 12h2.1" />
  <path d="M5.6 5.6l1.5 1.5" />
  <path d="M16.9 16.9l1.5 1.5" />
  <path d="M18.4 5.6l-1.5 1.5" />
  <path d="M7.1 16.9l-1.5 1.5" />
</svg>`;

const DUSK_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M3.6 14.4h16.8" />
  <path d="M6.2 18.2h11.6" />
  <path d="M8.1 14.4a3.9 3.9 0 0 1 7.8 0" />
  <path d="M12 4.1v2.3" />
  <path d="M6.5 7.3l1.6 1.6" />
  <path d="M17.5 7.3l-1.6 1.6" />
  <path d="M4 11h2.2" />
  <path d="M17.8 11H20" />
</svg>`;

const NIGHT_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M15.1 4.4a7.4 7.4 0 1 0 4.5 10.1 6.1 6.1 0 0 1-4.5-10.1z" />
  <path d="M6.2 5.3l.4 1.15 1.15.4-1.15.4-.4 1.15-.4-1.15-1.15-.4 1.15-.4z"
    fill="currentColor" stroke="none" />
  <path d="M9.1 3.9l.26.72.72.26-.72.26-.26.72-.26-.72-.72-.26.72-.26z"
    fill="currentColor" stroke="none" />
</svg>`;

const POWER_SAVE_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M5.4 18.6C5.4 11.3 10.4 5.2 18.6 5.2c0 8.2-6.1 13.2-13.2 13.4z" />
  <path d="M8.2 15.8c2.5-2.9 4.8-4.7 7.5-6" />
</svg>`;

const CAMERA_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M4.1 8.4h3l1.5-2.2h6.8l1.5 2.2h3v9.7a1.7 1.7 0 0 1-1.7 1.7H5.8a1.7 1.7 0 0 1-1.7-1.7z" />
  <circle cx="12" cy="13.2" r="3.2" />
</svg>`;

const BOOK_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M5.2 5.4c2.4-1 4.6-.6 6.8.7 2.2-1.3 4.4-1.7 6.8-.7v12.4c-2.4-1-4.6-.6-6.8.7-2.2-1.3-4.4-1.7-6.8-.7z" />
  <path d="M12 6.1v12.4" />
  <path d="M7.6 9.1h2.1" />
  <path d="M14.3 9.1h2.1" />
</svg>`;

const DEBUG_ICON = `
<svg viewBox="0 0 24 24" ${SVG_ATTRS} aria-hidden="true" focusable="false">
  <path d="M4.5 7.5h15" />
  <circle cx="9.2" cy="7.5" r="2.1" fill="currentColor" stroke="none" />
  <path d="M4.5 12h15" />
  <circle cx="15.2" cy="12" r="2.1" fill="currentColor" stroke="none" />
  <path d="M4.5 16.5h15" />
  <circle cx="10.8" cy="16.5" r="2.1" fill="currentColor" stroke="none" />
</svg>`;

const CORNER_STYLE = `
#${ROOT_ID} {
  --cc-surface: rgba(255, 251, 243, 0.90);
  --cc-border: rgba(164, 144, 118, 0.26);
  --cc-text: #5c4a3a;
  --cc-hover: rgba(245, 226, 194, 0.55);
  --cc-active: rgba(251, 224, 184, 0.72);
  --cc-sep: rgba(164, 144, 118, 0.28);
  --cc-shadow: rgba(92, 74, 58, 0.16);
  --cc-focus: rgba(216, 155, 72, 0.62);
  position: fixed;
  right: 14px;
  bottom: 14px;
  width: ${HOTSPOT_WIDTH}px;
  height: ${HOTSPOT_HEIGHT}px;
  z-index: 26;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  box-sizing: border-box;
  pointer-events: none;
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  -webkit-tap-highlight-color: transparent;
}
#${ROOT_ID}.cc-night {
  --cc-surface: rgba(26, 36, 56, 0.84);
  --cc-border: rgba(150, 174, 214, 0.22);
  --cc-text: #efe7d8;
  --cc-hover: rgba(244, 192, 106, 0.16);
  --cc-active: rgba(244, 192, 106, 0.30);
  --cc-sep: rgba(196, 208, 232, 0.22);
  --cc-shadow: rgba(8, 12, 24, 0.38);
  --cc-focus: rgba(244, 192, 106, 0.72);
}
#${ROOT_ID} .cc-capsule {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border-radius: 999px;
  background: var(--cc-surface);
  border: 1px solid var(--cc-border);
  box-shadow: 0 8px 24px var(--cc-shadow);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  color: var(--cc-text);
  opacity: 0;
  pointer-events: none;
  transform: translateY(6px);
  transition:
    opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 320ms ease,
    border-color 320ms ease,
    box-shadow 320ms ease,
    color 320ms ease;
  will-change: opacity, transform;
  user-select: none;
  -webkit-user-select: none;
}
#${ROOT_ID}.cc-visible .cc-capsule,
#${ROOT_ID} .cc-capsule:has(:focus-visible) {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}
#${ROOT_ID}.cc-captured .cc-capsule {
  opacity: 0 !important;
  pointer-events: none !important;
  transform: translateY(6px) !important;
  transition: none !important;
}
#${ROOT_ID} .cc-times {
  display: flex;
  align-items: center;
  gap: 1px;
}
#${ROOT_ID} .cc-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 160ms ease, transform 110ms ease, color 160ms ease;
  transform-origin: 50% 60%;
}
#${ROOT_ID} .cc-btn:hover {
  background: var(--cc-hover);
}
#${ROOT_ID} .cc-btn:active {
  transform: scale(0.93);
}
#${ROOT_ID} .cc-btn:focus-visible {
  outline: 2px solid var(--cc-focus);
  outline-offset: 1px;
}
#${ROOT_ID} .cc-btn--active {
  background: var(--cc-active);
}
#${ROOT_ID} .cc-icon {
  display: block;
  width: 17px;
  height: 17px;
}
#${ROOT_ID} .cc-icon svg {
  display: block;
  width: 17px;
  height: 17px;
}
#${ROOT_ID} .cc-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--cc-sep);
}

.cc-shutter {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: #fffdf6;
  opacity: 0;
  pointer-events: none;
}
.cc-shutter--run {
  animation: cc-shutter-flash 220ms ease-out both;
}
@keyframes cc-shutter-flash {
  from { opacity: 0.28; }
  to { opacity: 0; }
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
  style.textContent = CORNER_STYLE;
  document.head.appendChild(style);
  styleElement = style;
}

function releaseStyle(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0 || !styleElement) return;
  styleElement.remove();
  styleElement = null;
}

interface TimeOption {
  mode: CornerTimeMode;
  label: string;
  title: string;
  icon: string;
}

const TIME_OPTIONS: readonly TimeOption[] = [
  { mode: 'auto', label: '跟随系统时间', title: '跟随系统时间', icon: AUTO_ICON },
  { mode: 'dawn', label: '清晨微雾', title: '清晨微雾', icon: DAWN_ICON },
  { mode: 'noon', label: '正午暖阳', title: '正午暖阳', icon: NOON_ICON },
  { mode: 'dusk', label: '黄昏晚霞', title: '黄昏晚霞', icon: DUSK_ICON },
  { mode: 'night', label: '静谧星夜', title: '静谧星夜', icon: NIGHT_ICON },
];

/**
 * 隐形角落开关：平时完全 0 HUD，鼠标移入视口右下角热区或键盘聚焦时才轻盈浮现。
 * 胶囊内含时段预览、30fps 省电与无 UI 拍照；配色随昼夜自动切换。
 */
export class CornerControls {
  private readonly root: HTMLDivElement;
  private readonly capsule: HTMLDivElement;
  private readonly shutter: HTMLDivElement;
  private readonly timeButtons = new Map<CornerTimeMode, HTMLButtonElement>();
  private readonly powerButton: HTMLButtonElement;
  private readonly cameraButton: HTMLButtonElement;
  private readonly codexButton: HTMLButtonElement;
  private readonly debugButton: HTMLButtonElement | null;

  private readonly onTimeModeChange: (mode: CornerTimeMode) => void;
  private readonly onPowerSaveChange: (enabled: boolean) => void;
  private readonly onCaptureScreenshot: () => void;
  private readonly onOpenCodex?: () => void;
  private readonly onToggleDebug?: () => void;

  private timeMode: CornerTimeMode;
  private powerSave: boolean;
  private hiddenForCapture = false;
  private pointerInside = false;
  private hideTimer: number | null = null;
  private disposed = false;

  constructor(options: CornerControlsOptions) {
    this.onTimeModeChange = options.onTimeModeChange;
    this.onPowerSaveChange = options.onPowerSaveChange;
    this.onCaptureScreenshot = options.onCaptureScreenshot;
    this.onOpenCodex = options.onOpenCodex;
    this.onToggleDebug = options.onToggleDebug;
    this.timeMode = options.initialTimeMode ?? 'auto';
    this.powerSave = options.initialPowerSave ?? false;

    acquireStyle();

    this.root = document.createElement('div');
    this.root.id = ROOT_ID;

    this.capsule = document.createElement('div');
    this.capsule.className = 'cc-capsule';
    this.capsule.setAttribute('role', 'toolbar');
    this.capsule.setAttribute('aria-label', '牧场快捷设置');

    const timeGroup = document.createElement('div');
    timeGroup.className = 'cc-times';
    timeGroup.setAttribute('role', 'group');
    timeGroup.setAttribute('aria-label', '时段预览');
    for (const option of TIME_OPTIONS) {
      const button = this.createIconButton(
        'cc-btn cc-btn--time',
        option.icon,
        option.label,
        option.title,
      );
      button.addEventListener('click', () => this.handleTimeClick(option.mode));
      this.timeButtons.set(option.mode, button);
      timeGroup.append(button);
    }

    const separator = document.createElement('span');
    separator.className = 'cc-sep';
    separator.setAttribute('aria-hidden', 'true');

    // 图鉴与云端草甸入口：藏在胶囊最左侧，仍只在角落热区浮现时才可见。
    this.codexButton = this.createIconButton(
      'cc-btn cc-btn--codex',
      BOOK_ICON,
      '品种图鉴与云端草甸',
      '品种图鉴与云端草甸',
    );
    this.codexButton.addEventListener('click', this.handleCodexClick);
    const codexSeparator = document.createElement('span');
    codexSeparator.className = 'cc-sep';
    codexSeparator.setAttribute('aria-hidden', 'true');

    this.powerButton = this.createIconButton(
      'cc-btn cc-btn--power',
      POWER_SAVE_ICON,
      '省电模式 (30fps)',
      '省电模式 (30fps)',
    );
    this.powerButton.setAttribute('aria-pressed', 'false');
    this.powerButton.addEventListener('click', this.handlePowerClick);

    this.cameraButton = this.createIconButton(
      'cc-btn cc-btn--camera',
      CAMERA_ICON,
      '无 UI 拍照留念',
      '无 UI 拍照留念',
    );
    this.cameraButton.addEventListener('click', this.handleCameraClick);

    this.capsule.append(
      this.codexButton,
      codexSeparator,
      timeGroup,
      separator,
      this.powerButton,
      this.cameraButton,
    );
    if (this.onToggleDebug) {
      const debugSep = document.createElement('span');
      debugSep.className = 'cc-sep';
      debugSep.setAttribute('aria-hidden', 'true');
      this.debugButton = this.createIconButton(
        'cc-btn cc-btn--debug',
        DEBUG_ICON,
        '调试控制台 (~)',
        '调试控制台 (~ / F9)',
      );
      this.debugButton.addEventListener('click', this.handleDebugClick);
      this.capsule.append(debugSep, this.debugButton);
    } else {
      this.debugButton = null;
    }
    this.root.append(this.capsule);

    // 胶囊上的点击绝不能穿透到画布，否则会误触镜头拖拽。
    this.root.addEventListener('pointerdown', this.stopPropagation);
    this.root.addEventListener('click', this.stopPropagation);
    this.root.addEventListener('focusin', this.handleFocusIn);
    this.root.addEventListener('focusout', this.handleFocusOut);
    (options.container ?? document.body).appendChild(this.root);

    this.shutter = document.createElement('div');
    this.shutter.className = 'cc-shutter';
    this.shutter.setAttribute('aria-hidden', 'true');
    document.body.appendChild(this.shutter);

    // 热区自身 pointer-events: none，不遮挡画布；用窗口级指针坐标判断是否移入角落。
    window.addEventListener('pointermove', this.handlePointerMove, { passive: true });
    window.addEventListener('mouseout', this.handleWindowMouseOut);
    window.addEventListener('blur', this.handleWindowBlur);

    this.syncTimeMode();
    this.syncPowerSave();
  }

  setTimeMode(mode: CornerTimeMode): void {
    this.timeMode = mode;
    this.syncTimeMode();
  }

  setPowerSave(enabled: boolean): void {
    this.powerSave = enabled;
    this.syncPowerSave();
  }

  setNightTheme(isNight: boolean): void {
    this.root.classList.toggle('cc-night', isNight);
  }

  /** 截图瞬间强制立即隐藏胶囊本身（无过渡），避免被拍进画面。 */
  setHiddenForCapture(hidden: boolean): void {
    this.hiddenForCapture = hidden;
    this.root.classList.toggle('cc-captured', hidden);
    if (hidden) {
      this.clearHideTimer();
      this.pointerInside = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHideTimer();
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('mouseout', this.handleWindowMouseOut);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.root.removeEventListener('pointerdown', this.stopPropagation);
    this.root.removeEventListener('click', this.stopPropagation);
    this.root.removeEventListener('focusin', this.handleFocusIn);
    this.root.removeEventListener('focusout', this.handleFocusOut);
    for (const button of this.timeButtons.values()) button.remove();
    this.timeButtons.clear();
    this.root.remove();
    this.shutter.remove();
    releaseStyle();
  }

  private createIconButton(
    className: string,
    iconMarkup: string,
    ariaLabel: string,
    title: string,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', ariaLabel);
    button.title = title;
    const icon = document.createElement('span');
    icon.className = 'cc-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = iconMarkup;
    button.append(icon);
    return button;
  }

  private syncTimeMode(): void {
    for (const [mode, button] of this.timeButtons) {
      const active = mode === this.timeMode;
      button.classList.toggle('cc-btn--active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  private syncPowerSave(): void {
    this.powerButton.classList.toggle('cc-btn--active', this.powerSave);
    this.powerButton.setAttribute('aria-pressed', this.powerSave ? 'true' : 'false');
  }

  private show(): void {
    if (this.disposed || this.hiddenForCapture) return;
    this.clearHideTimer();
    this.root.classList.add('cc-visible');
  }

  private scheduleHide(): void {
    if (this.disposed || this.hiddenForCapture) return;
    this.clearHideTimer();
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (this.pointerInside) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        this.root.contains(active) &&
        active.matches(':focus-visible')
      ) {
        return;
      }
      this.root.classList.remove('cc-visible');
    }, HIDE_DELAY_MS);
  }

  private clearHideTimer(): void {
    if (this.hideTimer === null) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private readonly handleTimeClick = (mode: CornerTimeMode): void => {
    if (this.disposed) return;
    this.setTimeMode(mode);
    this.onTimeModeChange(mode);
  };

  private readonly handlePowerClick = (): void => {
    if (this.disposed) return;
    this.setPowerSave(!this.powerSave);
    this.onPowerSaveChange(this.powerSave);
  };

  private readonly handleCameraClick = (): void => {
    if (this.disposed) return;
    this.onCaptureScreenshot();
    this.flashShutter();
  };

  private readonly handleCodexClick = (): void => {
    if (this.disposed) return;
    this.onOpenCodex?.();
    // 延续已有防 :focus-within 粘滞习惯：点完立即释放焦点。
    this.codexButton.blur();
  };

  private readonly handleDebugClick = (): void => {
    if (this.disposed) return;
    this.onToggleDebug?.();
    this.debugButton?.blur();
  };

  /** 极轻柔的全屏快门白光：仅 220ms、最亮 0.28，不做任何 Toast 提示。 */
  private flashShutter(): void {
    this.shutter.classList.remove('cc-shutter--run');
    // 强制回流以重启动画；截图时胶囊由调用方通过 setHiddenForCapture 立即隐藏。
    void this.shutter.offsetWidth;
    this.shutter.classList.add('cc-shutter--run');
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed || this.hiddenForCapture) return;
    if (event.pointerType === 'touch') return;
    const rect = this.root.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (inside) {
      this.pointerInside = true;
      this.show();
    } else if (this.pointerInside) {
      this.pointerInside = false;
      this.scheduleHide();
    }
  };

  private readonly handleWindowMouseOut = (event: MouseEvent): void => {
    if (event.relatedTarget) return;
    this.pointerInside = false;
    this.scheduleHide();
  };

  private readonly handleWindowBlur = (): void => {
    this.pointerInside = false;
    this.scheduleHide();
  };

  private readonly handleFocusIn = (): void => {
    this.show();
  };

  private readonly handleFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && this.root.contains(next)) return;
    this.scheduleHide();
  };

  private readonly stopPropagation = (event: Event): void => {
    event.stopPropagation();
  };
}
