import * as THREE from 'three';
import type { DioramaField } from '../world/diorama';
import {
  getWorldEntityCollider,
  getWorldEntityGroundMarginRadius,
  type DecorationPreview,
  type PastureDecorations,
  type PlacedDecorationHandle,
} from '../world/decorations';
import { shapesOverlap } from '../core/obstacles';
import {
  isPropAssetType,
  type DecorationType,
  type PropAssetType,
  type WorldEntityType,
} from '../systems/progression';
import { SoftClayGizmo } from './gizmo';

export interface DecorationPlacementOptions {
  domElement: HTMLElement;
  camera: THREE.Camera;
  scene: THREE.Scene;
  field: DioramaField;
  decorations: PastureDecorations;
  /** 固定禁止重叠的锚点（例如不可移动的路标等） */
  getFixedObstacles: () => ReadonlyArray<{ x: number; z: number; radius?: number }>;
  /** 当新装饰物成功落地时回调（由 main.ts 扣减库存、触发草浪、存档） */
  onPlaceNew: (type: PropAssetType, x: number, z: number, yaw: number) => void;
  /** 当已摆放装饰物被轻点（非长按拖动）时回调（用于弹出头顶气泡动作条） */
  onTapExisting?: (handle: PlacedDecorationHandle) => void;
  /** 当已摆放装饰物被双击（360ms 内连续轻点两次）时回调（用于快捷打开看板/推车界面） */
  onDoubleTapExisting?: (handle: PlacedDecorationHandle) => void;
  /** 自由转向模式开启/关闭变化回调（用于同步头顶动作条高亮状态） */
  onRotateModeChange?: (rotatingId: string | null) => void;
  /** 自由转向结束或调整完成时回调（用于存档） */
  onFinishRotate?: (id: string, yaw: number) => void;
  /** 当已摆放装饰物开始长按拎起时回调（用于收起头顶动作条） */
  onBeginLiftExisting?: (handle: PlacedDecorationHandle) => void;
  /** 当已摆放装饰物被移到新位置落地时回调 */
  onMoveExisting: (id: string, x: number, z: number) => void;
  /** 当已摆放可回收物件被拖出牧场边界松手收回时回调（由 main.ts 返还库存、存档） */
  onRecallExisting: (id: string, type: DecorationType) => void;
  /** 取消新摆放模式（例如右键或 Esc） */
  onCancelPlacement?: () => void;
}

type DragMode = 'charging' | 'lifted' | 'returning';

interface ActiveDrag {
  id: string;
  type: WorldEntityType;
  removable: boolean;
  pointerId: number;
  mode: DragMode;
  startedAt: number;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  originX: number;
  originZ: number;
  returnFromX: number;
  returnFromZ: number;
  returnElapsed: number;
}

export interface StartPlacementOptions {
  /** 连续摆放模式：左键落位后继续留在场景内摆放下一个，直到右键或 Esc 退出 */
  continuous?: boolean;
  /** 覆盖默认落位回调（例如调试台免费测试摆放，不扣库存） */
  onPlace?: (type: PropAssetType, x: number, z: number, yaw: number) => void;
  /** 摆放结束或取消时回调（用于同步调试按钮高亮态） */
  onEnd?: () => void;
  /** 自定义底部提示胶囊文案 */
  hintText?: string;
}

interface PlacementState {
  type: PropAssetType;
  preview: DecorationPreview;
  yaw: number;
  manualYawOffset: number;
  x: number;
  z: number;
  valid: boolean;
  continuous: boolean;
  onPlace?: (type: PropAssetType, x: number, z: number, yaw: number) => void;
  onEnd?: () => void;
}

interface RotateSession {
  id: string;
  gizmo: SoftClayGizmo;
  pointerId: number | null;
  startClientX: number;
  startClientY: number;
  startPointerAngle: number;
  startYaw: number;
  dragged: boolean;
}

const HOLD_SECONDS = 0.5;
const DOUBLE_TAP_MS = 360;
const RETURN_SECONDS = 0.34;
const PILL_ID = 'decoration-placement-hint';
const STYLE_ID = 'decoration-placement-style';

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
#${PILL_ID}.dp-visible {
  opacity: 1;
  transform: translate(-50%, 0);
}
`;

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

/**
 * 装饰物摆放与搬家控制器：
 * - 从园艺小推车进入摆放模式，预览随指针实时贴地，合法落点呈现绿色薄环；
 * - 已摆放装饰物长按 0.5s 蓄力轻颤后浮起跟随鼠标，松手落位；
 * - 拖出牧场边界松手则优雅收回，落在水面/障碍等非法位置则平滑弹回原位。
 */
export class DecorationPlacementController {
  private readonly options: DecorationPlacementOptions;
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.2);
  private readonly ndc = new THREE.Vector2();
  private readonly point = new THREE.Vector3();
  private readonly cameraWorld = new THREE.Vector3();
  private readonly events = new AbortController();

  private placement: PlacementState | null = null;
  private drag: ActiveDrag | null = null;
  private dragGizmo: SoftClayGizmo | null = null;
  private rotateSession: RotateSession | null = null;
  private lastTapId: string | null = null;
  private lastTapTime = 0;
  private pill: HTMLDivElement | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private disposed = false;

  constructor(options: DecorationPlacementOptions) {
    this.options = options;
    acquireStyle();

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
    this.lastClientX = rect.left + rect.width / 2;
    this.lastClientY = rect.top + rect.height / 2;
  }

  /** 校验某类物件能否落在指定坐标与朝向（按真实 OBB/紧凑圆形底座判定，告别空气墙）。 */
  isValidPlacement(
    type: WorldEntityType,
    x: number,
    z: number,
    ignoreId?: string,
    yaw = 0,
  ): boolean {
    const { field, decorations } = this.options;
    const groundRadius = getWorldEntityGroundMarginRadius(type);
    if (!field.isInPlaceableZone(x, z, { radius: groundRadius })) return false;

    const selfShape = getWorldEntityCollider(type, x, z, yaw);

    for (const obstacle of this.options.getFixedObstacles()) {
      const obsShape = {
        kind: 'circle' as const,
        x: obstacle.x,
        z: obstacle.z,
        radius: Math.max(0.18, (obstacle.radius ?? 0.55) * 0.72),
      };
      if (shapesOverlap(selfShape, obsShape, 0.04)) return false;
    }

    for (const other of decorations.getVisibleAll()) {
      if (other.id === ignoreId) continue;
      // 矮雏菊花丛允许轻柔点缀在树荫/路灯/看板脚边，只要不直接压进实心底座圆心即可。
      const bothRigid = type !== 'flower_patch' && other.type !== 'flower_patch';
      const otherShape = getWorldEntityCollider(other.type, other.x, other.z, other.yaw);
      if (shapesOverlap(selfShape, otherShape, bothRigid ? 0.05 : -0.06)) {
        return false;
      }
    }
    return true;
  }

  /** 从园艺小推车或调试台进入新摆放模式，显示底部克制提示胶囊与半透明预览。 */
  startPlacement(type: DecorationType, opts: StartPlacementOptions = {}): void {
    if (this.disposed || this.drag) return;
    // 拉墙篱笆与小木门属于线状 / 双端点吸附道具，由后续 fences.ts 接管，不走点状单格预览。
    if (!isPropAssetType(type)) return;
    this.clearPlacement(false);

    const preview = this.options.decorations.createPreview(type);
    const placement: PlacementState = {
      type,
      preview,
      yaw: 0,
      manualYawOffset: 0,
      x: 0,
      z: 0,
      valid: false,
      continuous: opts.continuous === true,
      onPlace: opts.onPlace,
      onEnd: opts.onEnd,
    };
    this.placement = placement;
    preview.group.name = `DecorationPlacement:${type}`;
    this.options.scene.add(preview.group);

    this.showPill(opts.hintText ?? (placement.continuous
      ? '测试摆放中 · 左键连续放置 · Q/E 转向 · 右键或 Esc 退出'
      : '点击草地摆放 · Q/E 转向 · 右键或 Esc 取消'));
    this.options.domElement.style.cursor = 'crosshair';
    this.refreshPlacementAim(this.lastClientX, this.lastClientY);
  }

  getPlacingType(): PropAssetType | null {
    return this.placement?.type ?? null;
  }

  isPlacing(): boolean {
    return this.placement !== null;
  }

  /** 当前是否正在摆放预览、自由转向，或正在蓄力 / 拖拽 / 回弹已摆放装饰物。 */
  isBusy(): boolean {
    return this.placement !== null || this.drag !== null || this.rotateSession !== null;
  }

  getRotatingId(): string | null {
    return this.rotateSession?.id ?? null;
  }

  /** 开启指定物件的 360° 自由转向模式（使用统一软陶弯月括弧 + 立体箭标）。 */
  startRotateMode(id: string): void {
    if (this.disposed) return;
    if (this.rotateSession?.id === id) {
      this.stopRotateMode();
      return;
    }
    this.clearPlacement(false);
    this.stopRotateMode();

    const handle = this.options.decorations.getById(id);
    if (!handle || !handle.isVisible) return;

    const gizmo = new SoftClayGizmo(handle.footprintRadius, 'rotate');
    const y = this.options.field.getGroundHeight(handle.x, handle.z);
    gizmo.setPosition(handle.x, y, handle.z);
    gizmo.setYaw(handle.yaw);
    this.options.scene.add(gizmo.group);

    this.rotateSession = {
      id,
      gizmo,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startPointerAngle: 0,
      startYaw: handle.yaw,
      dragged: false,
    };
    this.showPill('自由转向中 · 按住左键拖拽任意角度 · 点空白或 Esc 完成');
    this.options.domElement.style.cursor = 'ew-resize';
    this.options.onRotateModeChange?.(id);
  }

  stopRotateMode(): void {
    const session = this.rotateSession;
    if (!session) return;
    this.rotateSession = null;
    if (session.pointerId !== null) this.releasePointer(session.pointerId);
    session.gizmo.dispose();
    if (!this.placement) {
      this.hidePill();
      this.options.domElement.style.cursor = '';
    }
    const handle = this.options.decorations.getById(session.id);
    if (handle) this.options.onFinishRotate?.(session.id, handle.yaw);
    this.options.onRotateModeChange?.(null);
  }

  /** 取消新摆放模式（不处理已摆放装饰物的拖拽）。 */
  cancelPlacement(): void {
    if (!this.placement) return;
    this.clearPlacement(true);
  }

  /** 查询射线命中的当前可见物件，供 pointer / camera 控制器解耦调用。 */
  hitDecorationAtRay(ray: THREE.Raycaster): PlacedDecorationHandle | null {
    const meshes: THREE.Object3D[] = [];
    const lookup = new Map<THREE.Object3D, PlacedDecorationHandle>();
    for (const handle of this.options.decorations.getVisibleAll()) {
      for (const mesh of handle.hitMeshes) {
        meshes.push(mesh);
        lookup.set(mesh, handle);
      }
    }
    if (meshes.length === 0) return null;

    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) return null;
    return lookup.get(hit.object) ?? null;
  }

  /**
   * 若本次指针按在已摆放物件上则接管：进入 0.5s 蓄力（短按抬起视为轻点弹出动作条），返回 true；
   * 否则返回 false，让 pointer 控制器继续处理羊群 / 毛球 / 地面。
   */
  tryBeginExistingPointerDown(event: PointerEvent, ray: THREE.Raycaster): boolean {
    if (this.disposed || this.placement || this.drag) return false;
    if (event.button !== 0 || !event.isPrimary) return false;

    const handle = this.hitDecorationAtRay(ray);
    if (!handle) return false;

    this.drag = {
      id: handle.id,
      type: handle.type,
      removable: handle.removable,
      pointerId: event.pointerId,
      mode: 'charging',
      startedAt: performance.now(),
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      originX: handle.x,
      originZ: handle.z,
      returnFromX: handle.x,
      returnFromZ: handle.z,
      returnElapsed: 0,
    };
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.options.decorations.setDecorationMotion(handle.id, { charge: 0, lifted: false });
    this.capturePointer(event.pointerId);
    this.options.domElement.style.cursor = 'grab';
    return true;
  }

  update(dt: number, elapsed = 0): void {
    this.placement?.preview.update(dt, elapsed);
    this.rotateSession?.gizmo.update(dt, elapsed);
    this.dragGizmo?.update(dt, elapsed);

    const drag = this.drag;
    if (!drag) return;

    if (drag.mode === 'charging') {
      const progress = clamp((performance.now() - drag.startedAt) / (HOLD_SECONDS * 1000), 0, 1);
      this.options.decorations.setDecorationMotion(drag.id, { charge: progress });
      if (progress >= 1) {
        drag.mode = 'lifted';
        const handle = this.options.decorations.getById(drag.id);
        if (handle) {
          this.options.onBeginLiftExisting?.(handle);
          this.showDragGizmo(handle.footprintRadius, handle.x, handle.z);
        }
        this.options.decorations.setDecorationMotion(drag.id, { lifted: true, charge: 0 });
        this.options.domElement.style.cursor = 'grabbing';
        this.moveLiftedToClient(drag.lastClientX, drag.lastClientY);
      }
    } else if (drag.mode === 'returning') {
      drag.returnElapsed += dt;
      const t = clamp(drag.returnElapsed / RETURN_SECONDS, 0, 1);
      const eased = t * t * (3 - 2 * t);
      this.options.decorations.setDecorationPosition(
        drag.id,
        lerp(drag.returnFromX, drag.originX, eased),
        lerp(drag.returnFromZ, drag.originZ, eased),
      );
      if (t >= 1) {
        this.options.decorations.setDecorationMotion(drag.id, {
          lifted: false,
          charge: 0,
          bounceDrop: true,
        });
        this.endDrag();
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPlacement(false);
    this.stopRotateMode();
    this.hideDragGizmo();
    if (this.drag) {
      this.options.decorations.setDecorationPosition(this.drag.id, this.drag.originX, this.drag.originZ);
      this.options.decorations.setDecorationMotion(this.drag.id, { lifted: false, charge: 0 });
      this.endDrag();
    }
    this.events.abort();
    this.options.domElement.style.cursor = '';
    releaseStyle();
  }

  /* ------------------------------------------------------------------ */
  /* 摆放预览                                                            */
  /* ------------------------------------------------------------------ */

  private refreshPlacementAim(clientX: number, clientY: number): void {
    const placement = this.placement;
    if (!placement) return;
    const ground = this.groundPointFromClient(clientX, clientY);
    if (!ground) return;

    this.lastClientX = clientX;
    this.lastClientY = clientY;
    placement.x = ground.x;
    placement.z = ground.z;
    // 预览与最终摆放同向：默认朝向镜头 + 叠加 Q/E/R 手动转向角度。
    this.options.camera.getWorldPosition(this.cameraWorld);
    placement.yaw = Math.atan2(this.cameraWorld.x - ground.x, this.cameraWorld.z - ground.z)
      + placement.manualYawOffset;
    placement.valid = this.isValidPlacement(placement.type, ground.x, ground.z, undefined, placement.yaw);

    const y = this.options.field.getGroundHeight(ground.x, ground.z);
    placement.preview.group.rotation.y = placement.yaw;
    placement.preview.setPosition(ground.x, y, ground.z);
    placement.preview.setValid(placement.valid);
  }

  private placeAtCurrentAim(clientX: number, clientY: number): void {
    const placement = this.placement;
    if (!placement) return;
    this.refreshPlacementAim(clientX, clientY);
    if (!placement.valid) return;

    const { type, x, z, yaw, continuous, onPlace } = placement;
    if (continuous) {
      (onPlace ?? this.options.onPlaceNew)(type, x, z, yaw);
      this.refreshPlacementAim(clientX, clientY);
      return;
    }
    this.clearPlacement(false);
    (onPlace ?? this.options.onPlaceNew)(type, x, z, yaw);
  }

  private clearPlacement(notify: boolean): void {
    const placement = this.placement;
    if (!placement) return;
    this.placement = null;
    placement.preview.dispose();
    this.hidePill();
    this.options.domElement.style.cursor = '';
    placement.onEnd?.();
    if (notify) this.options.onCancelPlacement?.();
  }

  private showPill(text: string): void {
    if (this.pill) {
      this.pill.textContent = text;
      return;
    }
    const pill = document.createElement('div');
    pill.id = PILL_ID;
    pill.textContent = text;
    pill.setAttribute('aria-hidden', 'true');
    document.body.appendChild(pill);
    this.pill = pill;
    requestAnimationFrame(() => {
      if (this.pill === pill) pill.classList.add('dp-visible');
    });
  }

  private hidePill(): void {
    const pill = this.pill;
    if (!pill) return;
    this.pill = null;
    pill.remove();
  }

  /* ------------------------------------------------------------------ */
  /* 已摆放装饰物：蓄力拎起 / 跟随 / 落位 / 收回                         */
  /* ------------------------------------------------------------------ */

  private showDragGizmo(radius: number, x: number, z: number): void {
    this.hideDragGizmo();
    const gizmo = new SoftClayGizmo(radius, 'valid');
    gizmo.setPosition(x, this.options.field.getGroundHeight(x, z), z);
    this.options.scene.add(gizmo.group);
    this.dragGizmo = gizmo;
  }

  private hideDragGizmo(): void {
    if (!this.dragGizmo) return;
    this.dragGizmo.dispose();
    this.dragGizmo = null;
  }

  private moveLiftedToClient(clientX: number, clientY: number): void {
    const drag = this.drag;
    if (!drag || drag.mode !== 'lifted') return;
    const ground = this.groundPointFromClient(clientX, clientY);
    if (!ground) return;
    drag.lastClientX = clientX;
    drag.lastClientY = clientY;
    this.options.decorations.setDecorationPosition(drag.id, ground.x, ground.z);

    if (this.dragGizmo) {
      const y = this.options.field.getGroundHeight(ground.x, ground.z);
      this.dragGizmo.setPosition(ground.x, y, ground.z);
      const outside = !this.options.field.isInsidePasture(ground.x, ground.z, 0.15);
      if (outside) {
        const canRecall = drag.removable && drag.type !== 'wish_board' && drag.type !== 'garden_cart';
        this.dragGizmo.setMode(canRecall ? 'recall' : 'invalid');
      } else {
        const handle = this.options.decorations.getById(drag.id);
        const valid = this.isValidPlacement(drag.type, ground.x, ground.z, drag.id, handle?.yaw ?? 0);
        this.dragGizmo.setMode(valid ? 'valid' : 'invalid');
      }
    }
  }

  private dropLifted(clientX: number, clientY: number): void {
    const drag = this.drag;
    if (!drag) return;

    const ground = this.groundPointFromClient(clientX, clientY);
    if (!ground) {
      this.beginReturnToOrigin(drag);
      return;
    }

    const { field, decorations } = this.options;
    const { x, z } = ground;

    // 拖出当前牧场边界松手：可回收物件优雅收回推车（返还库存）；不可回收的核心设施（看板/推车）平滑弹回原位。
    if (!field.isInsidePasture(x, z, 0.15)) {
      if (drag.removable && drag.type !== 'wish_board' && drag.type !== 'garden_cart') {
        decorations.removeDecoration(drag.id);
        this.endDrag();
        this.options.onRecallExisting(drag.id, drag.type);
        return;
      }
      this.beginReturnToOrigin(drag);
      return;
    }

    // 落在水面 / 小路 / 障碍物等非法位置：平滑弹回原位，不打断玩家。
    const dragHandle = this.options.decorations.getById(drag.id);
    if (!this.isValidPlacement(drag.type, x, z, drag.id, dragHandle?.yaw ?? 0)) {
      this.beginReturnToOrigin(drag);
      return;
    }

    decorations.setDecorationPosition(drag.id, x, z);
    decorations.setDecorationMotion(drag.id, {
      lifted: false,
      charge: 0,
      bounceDrop: true,
    });
    this.endDrag();
    this.options.onMoveExisting(drag.id, x, z);
  }

  private beginReturnToOrigin(drag: ActiveDrag): void {
    const handle = this.options.decorations.getById(drag.id);
    drag.mode = 'returning';
    drag.returnElapsed = 0;
    drag.returnFromX = handle?.x ?? drag.originX;
    drag.returnFromZ = handle?.z ?? drag.originZ;
    this.options.decorations.setDecorationMotion(drag.id, { lifted: true, charge: 0 });
    this.options.domElement.style.cursor = '';
  }

  private cancelDrag(): void {
    const drag = this.drag;
    if (!drag) return;
    // 回弹途中保持动画完成，避免装饰物停在半路。
    if (drag.mode === 'returning') return;
    if (drag.mode === 'lifted') {
      this.beginReturnToOrigin(drag);
      return;
    }
    this.options.decorations.setDecorationMotion(drag.id, { lifted: false, charge: 0 });
    this.endDrag();
  }

  private endDrag(): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    this.hideDragGizmo();
    this.releasePointer(drag.pointerId);
    this.options.domElement.style.cursor = '';
  }

  /* ------------------------------------------------------------------ */
  /* 射线与指针工具                                                      */
  /* ------------------------------------------------------------------ */

  private groundPointFromClient(clientX: number, clientY: number): { x: number; z: number } | null {
    const { domElement, camera } = this.options;
    const rect = domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.ndc.set(
      2 * (clientX - rect.left) / rect.width - 1,
      1 - 2 * (clientY - rect.top) / rect.height,
    );
    camera.updateWorldMatrix(true, false);
    this.ray.setFromCamera(this.ndc, camera);
    this.plane.constant = -0.2;
    if (!this.ray.ray.intersectPlane(this.plane, this.point)) return null;
    return { x: this.point.x, z: this.point.z };
  }

  private capturePointer(pointerId: number): void {
    try {
      this.options.domElement.setPointerCapture(pointerId);
    } catch {
      // 指针可能已释放（触屏快速抬起），忽略即可。
    }
  }

  private releasePointer(pointerId: number): void {
    const element = this.options.domElement;
    try {
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    } catch {
      // 已由浏览器自动释放。
    }
  }

  /* ------------------------------------------------------------------ */
  /* 事件                                                                */
  /* ------------------------------------------------------------------ */

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    if (this.rotateSession) {
      if (event.button !== 0 || !event.isPrimary) return;
      const handle = this.options.decorations.getById(this.rotateSession.id);
      if (!handle) {
        this.stopRotateMode();
        return;
      }
      const ground = this.groundPointFromClient(event.clientX, event.clientY);
      if (!ground) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.rotateSession.pointerId = event.pointerId;
      this.rotateSession.startClientX = event.clientX;
      this.rotateSession.startClientY = event.clientY;
      this.rotateSession.startPointerAngle = Math.atan2(ground.x - handle.x, ground.z - handle.z);
      this.rotateSession.startYaw = handle.yaw;
      this.rotateSession.dragged = false;
      this.capturePointer(event.pointerId);
      return;
    }
    if (!this.placement) return;
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.placeAtCurrentAim(event.clientX, event.clientY);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed) return;
    if (this.rotateSession) {
      const session = this.rotateSession;
      if (session.pointerId !== event.pointerId) return;
      const handle = this.options.decorations.getById(session.id);
      if (!handle) {
        this.stopRotateMode();
        return;
      }
      const ground = this.groundPointFromClient(event.clientX, event.clientY);
      if (!ground) return;
      if (Math.hypot(event.clientX - session.startClientX, event.clientY - session.startClientY) > 4) {
        session.dragged = true;
      }
      const curAngle = Math.atan2(ground.x - handle.x, ground.z - handle.z);
      const nextYaw = session.startYaw + (curAngle - session.startPointerAngle);
      this.options.decorations.setDecorationYaw(session.id, nextYaw);
      session.gizmo.setYaw(handle.yaw);
      return;
    }
    if (this.placement) {
      this.refreshPlacementAim(event.clientX, event.clientY);
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode === 'charging') {
      drag.lastClientX = event.clientX;
      drag.lastClientY = event.clientY;
    } else if (drag.mode === 'lifted') {
      this.moveLiftedToClient(event.clientX, event.clientY);
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.rotateSession && this.rotateSession.pointerId === event.pointerId) {
      const session = this.rotateSession;
      this.releasePointer(event.pointerId);
      session.pointerId = null;
      if (!session.dragged) {
        // 转向态下轻点空白完成并退出转向
        this.stopRotateMode();
      } else {
        const handle = this.options.decorations.getById(session.id);
        if (handle) this.options.onFinishRotate?.(session.id, handle.yaw);
      }
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode === 'charging') {
      const moved = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY);
      const handle = this.options.decorations.getById(drag.id);
      this.options.decorations.setDecorationMotion(drag.id, { lifted: false, charge: 0 });
      this.endDrag();
      if (moved < 8 && handle) {
        const now = performance.now();
        if (this.lastTapId === handle.id && now - this.lastTapTime <= DOUBLE_TAP_MS) {
          this.lastTapId = null;
          this.lastTapTime = 0;
          this.options.onDoubleTapExisting?.(handle);
        } else {
          this.lastTapId = handle.id;
          this.lastTapTime = now;
          this.options.onTapExisting?.(handle);
        }
      }
    } else if (drag.mode === 'lifted') {
      this.dropLifted(event.clientX, event.clientY);
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.rotateSession && this.rotateSession.pointerId === event.pointerId) {
      this.stopRotateMode();
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.cancelDrag();
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    if (!this.placement && !this.drag && !this.rotateSession) return;
    event.preventDefault();
    if (this.rotateSession) this.stopRotateMode();
    else if (this.placement) this.cancelPlacement();
    else this.cancelDrag();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.placement) {
      const key = event.key.toLowerCase();
      if (key === 'q') {
        event.preventDefault();
        this.placement.manualYawOffset += Math.PI / 4;
        this.refreshPlacementAim(this.lastClientX, this.lastClientY);
        return;
      }
      if (key === 'e' || key === 'r') {
        event.preventDefault();
        this.placement.manualYawOffset -= Math.PI / 4;
        this.refreshPlacementAim(this.lastClientX, this.lastClientY);
        return;
      }
    }
    if (event.key !== 'Escape') return;
    if (this.rotateSession) {
      event.preventDefault();
      this.stopRotateMode();
    } else if (this.placement) {
      event.preventDefault();
      this.cancelPlacement();
    } else if (this.drag) {
      event.preventDefault();
      this.cancelDrag();
    }
  };

  private readonly handleBlur = (): void => {
    if (this.rotateSession) this.stopRotateMode();
    else if (this.placement) this.cancelPlacement();
    else if (this.drag) this.cancelDrag();
  };
}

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
