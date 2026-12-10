import * as THREE from 'three';
import { shapesOverlap, type ObstacleShape } from '../core/obstacles';
import { MAX_FARMLAND_PLOTS, type DioramaField } from '../world/diorama';
import {
  FARMLAND_MIN_CENTER_GAP,
  FARMLAND_PATCH_HALF_SIZE,
  type FarmlandPlotHandle,
  type PastureFarmland,
} from '../world/farmland';
import { SoftClayGizmo } from './gizmo';

export interface FarmlandPlacementOptions {
  domElement: HTMLElement;
  camera: THREE.Camera;
  scene: THREE.Scene;
  field: DioramaField;
  farmland: PastureFarmland;
  /** 获取场景中不可重叠的实体障碍（装饰、篱笆、静态木构等） */
  getBlockingObstacles: () => ReadonlyArray<ObstacleShape>;
  /** 落种一小块麦田时回调；返回 true 表示继续种植，false 表示退出种田模式 */
  onPlacePlot: (x: number, z: number, halfWidth: number, halfDepth: number, yaw: number) => boolean;
  /** 轻点已有麦田地块时回调（弹出头顶气泡动作条：退田恢复草地） */
  onTapExisting?: (handle: FarmlandPlotHandle) => void;
  /** 模式取消/结束时回调 */
  onCancel?: () => void;
}

export interface StartPlantModeOptions {
  continuous?: boolean;
  onPlace?: (x: number, z: number, halfWidth: number, halfDepth: number, yaw: number) => boolean;
  onEnd?: () => void;
}

interface ActivePlantMode {
  cursorX: number;
  cursorZ: number;
  valid: boolean;
  reason: string;
  paintingPointerId: number | null;
  continuous: boolean;
  onPlace?: (x: number, z: number, halfWidth: number, halfDepth: number, yaw: number) => boolean;
  onEnd?: () => void;
}

interface PendingTap {
  handle: FarmlandPlotHandle;
  pointerId: number;
  startX: number;
  startY: number;
}

const PILL_ID = 'farmland-placement-hint';
const STYLE_ID = 'farmland-placement-style';

const STYLE = `
#${PILL_ID} {
  position: fixed;
  left: 50%;
  bottom: 78px;
  z-index: 26;
  display: flex;
  align-items: center;
  padding: 9px 16px;
  box-sizing: border-box;
  border-radius: 999px;
  background: rgba(255, 251, 243, 0.92);
  color: #7a6753;
  font-family: ui-rounded, 'Nunito', 'Quicksand', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  white-space: nowrap;
  box-shadow: 0 10px 26px rgba(92, 74, 58, 0.16);
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, 8px);
  transition: opacity 200ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
#${PILL_ID}.fm-visible {
  opacity: 1;
  transform: translate(-50%, 0);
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
  if (styleUsers === 0 && styleEl) {
    styleEl.remove();
    styleEl = null;
  }
}

/**
 * Step 2.3e：小块拼接式动态麦田交互控制器
 * - 种植模式：无需费力拉框，地面跟随 1 枚标准软陶括弧（SoftClayGizmo，嫩绿合法/珊瑚红非法），
 *   左键轻点或按住轻轻涂刷即可在不规则草地空隙里种下一小块麦田，相邻小块自动无缝融合成连片麦浪；
 * - 常规浏览：轻点任意一小块麦田亮起暖金软陶括弧并弹出头顶气泡动作条「退田恢复草地」。
 */
export class FarmlandPlacementController {
  private readonly options: FarmlandPlacementOptions;
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.2);
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();
  private readonly events = new AbortController();

  private readonly cursorGizmo = new SoftClayGizmo(FARMLAND_PATCH_HALF_SIZE, 'valid');
  private readonly selectedGizmo = new SoftClayGizmo(FARMLAND_PATCH_HALF_SIZE, 'recall');

  private mode: ActivePlantMode | null = null;
  private pendingTap: PendingTap | null = null;
  private pill: HTMLDivElement | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private disposed = false;

  constructor(options: FarmlandPlacementOptions) {
    this.options = options;
    acquireStyle();

    this.cursorGizmo.setVisible(false);
    this.selectedGizmo.setVisible(false);
    options.scene.add(this.cursorGizmo.group, this.selectedGizmo.group);

    const { domElement } = options;
    const listener = { signal: this.events.signal };
    domElement.addEventListener('pointerdown', this.handlePointerDown, { ...listener, capture: true });
    domElement.addEventListener('pointermove', this.handlePointerMove, { ...listener, capture: true });
    domElement.addEventListener('contextmenu', this.handleContextMenu, listener);
    window.addEventListener('pointerup', this.handlePointerUp, listener);
    window.addEventListener('pointercancel', this.handlePointerCancel, listener);
    window.addEventListener('keydown', this.handleKeyDown, listener);
    window.addEventListener('blur', this.handleBlur, listener);

    const rect = domElement.getBoundingClientRect();
    this.lastClientX = rect.left + rect.width * 0.5;
    this.lastClientY = rect.top + rect.height * 0.5;
  }

  isActive(): boolean {
    return this.mode !== null;
  }

  isBusy(): boolean {
    return this.mode !== null || this.pendingTap !== null;
  }

  getActiveType(): 'wheat_field' | null {
    return this.mode ? 'wheat_field' : null;
  }

  /** 高亮当前被选中的已有小麦田（配合头顶气泡动作条「退田恢复草地」）。 */
  setSelectedPlot(handle: FarmlandPlotHandle | null): void {
    if (!handle) {
      this.selectedGizmo.setVisible(false);
      return;
    }
    const r = Math.max(handle.halfWidth, handle.halfDepth);
    const y = this.options.field.getGroundHeight(handle.x, handle.z);
    this.selectedGizmo.setRadius(r);
    this.selectedGizmo.setPosition(handle.x, y, handle.z);
    this.selectedGizmo.setMode('recall');
    this.selectedGizmo.setVisible(true);
  }

  /** 启动单点/涂刷种小块麦田模式。 */
  startPlantMode(options?: StartPlantModeOptions): void {
    if (this.disposed) return;
    this.cancel();
    this.setSelectedPlot(null);

    const ground = this.pickGround(this.lastClientX, this.lastClientY);
    const x = ground?.x ?? 0;
    const z = ground?.z ?? 0;
    this.mode = {
      cursorX: x,
      cursorZ: z,
      valid: false,
      reason: '',
      paintingPointerId: null,
      continuous: options?.continuous === true,
      onPlace: options?.onPlace,
      onEnd: options?.onEnd,
    };
    this.cursorGizmo.setRadius(FARMLAND_PATCH_HALF_SIZE);
    this.refreshPreview();
  }

  cancel(): void {
    const prev = this.mode;
    this.mode = null;
    this.pendingTap = null;
    this.cursorGizmo.setVisible(false);
    this.hidePill();
    if (prev) {
      prev.onEnd?.();
      this.options.onCancel?.();
    }
  }

  /** 供主指针控制器在常规浏览态检测是否命中已有麦田。 */
  hitPlotAtRay(raycaster: THREE.Raycaster): FarmlandPlotHandle | null {
    if (this.mode) return null;
    const hit = raycaster.ray.intersectPlane(this.plane, this.hitPoint);
    if (!hit) return null;
    return this.options.farmland.hitPlotAtPoint(hit.x, hit.z);
  }

  /** 常规浏览态按下已有麦田时登记轻点候选（不影响镜头旋转/拖拽）。 */
  tryBeginExistingPointerDown(event: PointerEvent, raycaster: THREE.Raycaster): boolean {
    if (this.mode || event.button !== 0) return false;
    const handle = this.hitPlotAtRay(raycaster);
    if (!handle) return false;
    this.pendingTap = {
      handle,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    return false;
  }

  update(dt: number, elapsed: number): void {
    this.cursorGizmo.update(dt, elapsed);
    this.selectedGizmo.update(dt, elapsed);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.events.abort();
    this.cancel();
    this.cursorGizmo.dispose();
    this.selectedGizmo.dispose();
    if (this.pill) {
      this.pill.remove();
      this.pill = null;
    }
    releaseStyle();
  }

  // ---------------------------------------------------------------- events

  private tryPlantAtCursor(): boolean {
    const m = this.mode;
    if (!m || !m.valid) return false;

    const placeFn = m.onPlace ?? this.options.onPlacePlot;
    const yaw = (Math.random() - 0.5) * 0.55;
    const keepGoing = placeFn(
      m.cursorX,
      m.cursorZ,
      FARMLAND_PATCH_HALF_SIZE,
      FARMLAND_PATCH_HALF_SIZE,
      yaw,
    );
    if (keepGoing && this.options.farmland.canAddMore()) {
      this.refreshPreview();
      return true;
    }
    this.cancel();
    return false;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    if (!this.mode) return;

    if (event.button === 2) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.cancel();
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const ground = this.pickGround(event.clientX, event.clientY);
    if (!ground) return;
    this.mode.cursorX = ground.x;
    this.mode.cursorZ = ground.z;
    this.mode.paintingPointerId = event.pointerId;
    this.refreshPreview();
    this.tryPlantAtCursor();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;

    if (this.pendingTap && event.pointerId === this.pendingTap.pointerId) {
      if (Math.hypot(event.clientX - this.pendingTap.startX, event.clientY - this.pendingTap.startY) > 7) {
        this.pendingTap = null;
      }
    }

    if (!this.mode) return;
    const ground = this.pickGround(event.clientX, event.clientY);
    if (!ground) return;

    this.mode.cursorX = ground.x;
    this.mode.cursorZ = ground.z;
    this.refreshPreview();

    // 左键按住轻轻拖过草地时，自动在相邻合法空位连续落种，轻松拼出任意不规则麦田！
    if (this.mode.paintingPointerId === event.pointerId && this.mode.valid) {
      this.tryPlantAtCursor();
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.mode && this.mode.paintingPointerId === event.pointerId) {
      this.mode.paintingPointerId = null;
    }
    if (!this.pendingTap || event.pointerId !== this.pendingTap.pointerId) return;
    const tap = this.pendingTap;
    this.pendingTap = null;
    if (Math.hypot(event.clientX - tap.startX, event.clientY - tap.startY) <= 7) {
      this.options.onTapExisting?.(tap.handle);
    }
  };

  private readonly handlePointerCancel = (): void => {
    if (this.mode) this.mode.paintingPointerId = null;
    this.pendingTap = null;
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    if (!this.mode) return;
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.mode) {
      this.cancel();
    }
  };

  private readonly handleBlur = (): void => {
    if (this.mode) this.mode.paintingPointerId = null;
    this.pendingTap = null;
  };

  // ---------------------------------------------------------------- validation & visuals

  private pickGround(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.options.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.ray.setFromCamera(this.ndc, this.options.camera);
    const hit = this.ray.ray.intersectPlane(this.plane, this.hitPoint);
    if (!hit) return null;
    hit.y = this.options.field.getGroundHeight(hit.x, hit.z);
    return hit;
  }

  private validateSpot(x: number, z: number): { valid: boolean; reason: string } {
    if (!this.options.farmland.canAddMore()) {
      return { valid: false, reason: `牧场小麦田已达上限（${MAX_FARMLAND_PLOTS} 块），可先退田腾出空地` };
    }
    // allowWheat: true 允许紧贴已有麦田边缘无缝拼接；通过中心最小间距防重复叠放。
    if (!this.options.field.isInPlaceableZone(x, z, { radius: 0.42, allowWheat: true })) {
      return { valid: false, reason: '需种在已开放的干爽草地上（避开小溪、小路与边缘）' };
    }
    if (this.options.farmland.isTooCloseToExistingPlot(x, z, FARMLAND_MIN_CENTER_GAP)) {
      return { valid: false, reason: '离已有麦田中心太近，稍微挪开一点即可无缝拼接' };
    }
    const probe: ObstacleShape = {
      kind: 'circle',
      x,
      z,
      radius: FARMLAND_PATCH_HALF_SIZE * 0.62,
    };
    const obstacles = this.options.getBlockingObstacles();
    for (const obs of obstacles) {
      if (shapesOverlap(probe, obs, 0.04)) {
        return { valid: false, reason: '这里有树木、物件或篱笆，请稍微避开一点' };
      }
    }
    return { valid: true, reason: '' };
  }

  private refreshPreview(): void {
    const m = this.mode;
    if (!m) return;

    const check = this.validateSpot(m.cursorX, m.cursorZ);
    m.valid = check.valid;
    m.reason = check.reason;

    const y = this.options.field.getGroundHeight(m.cursorX, m.cursorZ);
    this.cursorGizmo.setPosition(m.cursorX, y, m.cursorZ);
    this.cursorGizmo.setMode(m.valid ? 'valid' : 'invalid');
    this.cursorGizmo.setVisible(true);

    this.showPill(
      m.valid
        ? '种小麦田 · 左键点一下或轻拖连续铺开（相邻自动融合）· 右键或 Esc 退出'
        : `种小麦田 · ${m.reason}`,
    );
  }

  private showPill(text: string): void {
    if (!this.pill) {
      this.pill = document.createElement('div');
      this.pill.id = PILL_ID;
      document.body.appendChild(this.pill);
    }
    this.pill.textContent = text;
    this.pill.classList.add('fm-visible');
  }

  private hidePill(): void {
    this.pill?.classList.remove('fm-visible');
  }
}
