import * as THREE from 'three';
import { Spring1D, Spring2D, TACTILE_SNAP_PRESETS } from './spring';

export interface PanBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface PastureCameraOptions {
  domElement: HTMLElement;
  aspect: number;
  fov?: number;
  /** 初始/复位俯仰角，默认 40°（受 min/maxElevationDeg 约束）。 */
  elevationDeg?: number;
  /** 初始/复位方位角，默认 0°。 */
  defaultAzimuthDeg?: number;
  /** 俯仰角下限，默认 20°。 */
  minElevationDeg?: number;
  /** 俯仰角上限，默认 68°。 */
  maxElevationDeg?: number;
  defaultDistance?: number;
  minDistance?: number;
  maxDistance?: number;
  panBounds?: PanBounds;
  /** 可选自定义注视点安全区约束（如按实际不规则岛屿轮廓回夹，防止拖到空白区）。 */
  /** 用户开始中键平移或双击复位时回调（用于退出小羊跟踪模式，不抢镜头）。 */
  onUserPan?: () => void;
  clampTarget?: (x: number, z: number) => { x: number; z: number };
  /** 左键旋转准入钩子，供后续 Step 1.4 命中检测解耦。 */
  canStartOrbit?: (event: PointerEvent) => boolean;
  /** 中键平移准入钩子。 */
  canStartPan?: (event: PointerEvent) => boolean;
}

const RUBBER_BAND_FACTOR = 0.14;
const MAX_RUBBER_OVERSHOOT = 0.9;
const DOUBLE_CLICK_MS = 320;
const DOUBLE_CLICK_MAX_DIST = 6;

/** 超出边界的位移按系数衰减并封顶，保留柔和阻力感同时绝不允许拖出大片空白。 */
function rubberBand(value: number, min: number, max: number): number {
  if (value < min) {
    return min + Math.max(-MAX_RUBBER_OVERSHOOT, (value - min) * RUBBER_BAND_FACTOR);
  }
  if (value > max) {
    return max + Math.min(MAX_RUBBER_OVERSHOOT, (value - max) * RUBBER_BAND_FACTOR);
  }
  return value;
}

type DragMode = 'none' | 'orbit' | 'pan';

/**
 * 微缩盆景镜头：左键拖拽旋转视角（俯仰柔和限幅 + 回弹）、中键跟手平移（带回弹）、
 * 双击中键复位位置与视角、滚轮平滑缩放（右键预留给后续扩展）。
 * 所有位移均由 Tactile Snap 弹簧驱动，随时可打断。
 */
export class PastureCamera {
  readonly camera: THREE.PerspectiveCamera;

  private readonly domElement: HTMLElement;
  private readonly fov: number;
  private readonly fovRad: number;
  private readonly defaultAzimuthRad: number;
  private readonly defaultElevationRad: number;
  private readonly minElevationRad: number;
  private readonly maxElevationRad: number;
  private defaultDistance: number;
  private readonly minDistance: number;
  private readonly maxDistance: number;
  private readonly canStartOrbit?: (event: PointerEvent) => boolean;
  private readonly canStartPan?: (event: PointerEvent) => boolean;
  private readonly onUserPan?: () => void;
  private readonly clampTargetFn?: (x: number, z: number) => { x: number; z: number };

  private panBounds: PanBounds;
  private viewportHeight = 1;

  private readonly distanceSpring: Spring1D;
  private readonly defaultTargetX: number;
  private readonly defaultTargetZ: number;
  private readonly targetSpring: Spring2D;
  private readonly targetYOffsetSpring: Spring1D;
  private readonly azimuthSpring: Spring1D;
  private readonly elevationSpring: Spring1D;

  private mode: DragMode = 'none';
  private pointerId: number | null = null;
  private startClientX = 0;
  private startClientY = 0;
  private startTargetX = 0;
  private startTargetZ = 0;
  private startAzimuth = 0;
  private startElevation = 0;
  private lastMiddleDownTime = 0;
  private lastMiddleDownX = 0;
  private lastMiddleDownY = 0;

  constructor(options: PastureCameraOptions) {
    this.domElement = options.domElement;
    this.fov = options.fov ?? 34;
    this.fovRad = THREE.MathUtils.degToRad(this.fov);
    this.minElevationRad = THREE.MathUtils.degToRad(options.minElevationDeg ?? 20);
    this.maxElevationRad = THREE.MathUtils.degToRad(options.maxElevationDeg ?? 68);
    this.defaultElevationRad = THREE.MathUtils.clamp(
      THREE.MathUtils.degToRad(options.elevationDeg ?? 40),
      this.minElevationRad,
      this.maxElevationRad,
    );
    this.defaultAzimuthRad = THREE.MathUtils.degToRad(options.defaultAzimuthDeg ?? 0);
    this.defaultDistance = options.defaultDistance ?? 13.5;
    this.minDistance = options.minDistance ?? 4.5;
    this.maxDistance = options.maxDistance ?? 24;
    this.panBounds = {
      ...(options.panBounds ?? { minX: -8, maxX: 8, minZ: -6, maxZ: 6 }),
    };
    this.canStartOrbit = options.canStartOrbit;
    this.canStartPan = options.canStartPan;
    this.onUserPan = options.onUserPan;
    this.clampTargetFn = options.clampTarget;

    this.camera = new THREE.PerspectiveCamera(this.fov, options.aspect, 0.1, 1000);
    this.viewportHeight = Math.max(1, options.domElement.clientHeight || window.innerHeight || 1);

    this.distanceSpring = new Spring1D(
      this.defaultDistance,
      TACTILE_SNAP_PRESETS.gentle,
    );
    this.defaultTargetX = (this.panBounds.minX + this.panBounds.maxX) * 0.5;
    this.defaultTargetZ = (this.panBounds.minZ + this.panBounds.maxZ) * 0.5;
    this.targetSpring = new Spring2D(this.defaultTargetX, this.defaultTargetZ, TACTILE_SNAP_PRESETS.gentle);
    this.targetYOffsetSpring = new Spring1D(0, TACTILE_SNAP_PRESETS.gentle);
    this.azimuthSpring = new Spring1D(
      this.defaultAzimuthRad,
      TACTILE_SNAP_PRESETS.gentle,
    );
    this.elevationSpring = new Spring1D(
      this.defaultElevationRad,
      TACTILE_SNAP_PRESETS.gentle,
    );

    this.domElement.addEventListener('wheel', this.handleWheel, { passive: false });
    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.domElement.addEventListener('pointercancel', this.handlePointerUp);

    this.update(0);
  }

  update(dt: number): void {
    this.distanceSpring.step(dt);
    this.targetSpring.step(dt);
    this.targetYOffsetSpring.step(dt);
    this.azimuthSpring.step(dt);
    this.elevationSpring.step(dt);

    const distance = this.distanceSpring.value;
    const azimuth = this.azimuthSpring.value;
    const elevation = this.elevationSpring.value;

    const horizontalDist = distance * Math.cos(elevation);
    const offsetX = horizontalDist * Math.sin(azimuth);
    const offsetY = distance * Math.sin(elevation);
    const offsetZ = horizontalDist * Math.cos(azimuth);

    const targetX = this.targetSpring.x;
    const targetZ = this.targetSpring.y;
    // 拉近或压低俯仰角时，将注视点平滑抬至小羊视线高度，避免低视角平视钻地。
    const lowView = THREE.MathUtils.clamp(
      (THREE.MathUtils.degToRad(26) - elevation) / THREE.MathUtils.degToRad(18),
      0,
      1,
    );
    const closeView = THREE.MathUtils.clamp(
      (8.5 - distance) / Math.max(0.5, 8.5 - this.minDistance),
      0,
      1,
    );
    const baseTargetY = 0.36 * Math.max(lowView, closeView * 0.75);
    const targetY = Math.max(baseTargetY, this.targetYOffsetSpring.value);
    const cameraY = Math.max(targetY + offsetY, 0.42);

    this.camera.position.set(
      targetX + offsetX,
      cameraY,
      targetZ + offsetZ,
    );
    this.camera.lookAt(targetX, targetY, targetZ);
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.viewportHeight = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  resetView(): void {
    this.distanceSpring.setTarget(this.defaultDistance);
    const cx = (this.panBounds.minX + this.panBounds.maxX) * 0.5;
    const cz = (this.panBounds.minZ + this.panBounds.maxZ) * 0.5;
    this.targetSpring.setTarget(cx, cz);
    this.targetYOffsetSpring.setTarget(0);
    this.elevationSpring.setTarget(this.defaultElevationRad);

    // 方位角沿最短角度回到默认朝向，避免旋转多圈后才复位。
    const current = this.azimuthSpring.value;
    const fullTurn = Math.PI * 2;
    let delta = (this.defaultAzimuthRad - current) % fullTurn;
    if (delta > Math.PI) delta -= fullTurn;
    else if (delta <= -Math.PI) delta += fullTurn;
    this.azimuthSpring.setTarget(current + delta);
  }

  setPanBounds(bounds: PanBounds): void {
    this.panBounds = { ...bounds };
    // 边界收紧时（如切回早期阶段）自动把当前目标温和拉回新边界内。
    const clamped = this.clampToSafeTarget(this.targetSpring.x, this.targetSpring.y);
    this.targetSpring.setTarget(clamped.x, clamped.z);
  }

  private clampToSafeTarget(x: number, z: number): { x: number; z: number } {
    const bx = THREE.MathUtils.clamp(x, this.panBounds.minX, this.panBounds.maxX);
    const bz = THREE.MathUtils.clamp(z, this.panBounds.minZ, this.panBounds.maxZ);
    return this.clampTargetFn ? this.clampTargetFn(bx, bz) : { x: bx, z: bz };
  }

  getTarget(): { x: number; z: number } {
    return { x: this.targetSpring.x, z: this.targetSpring.y };
  }

  /** 随 3 阶扩张平滑调整默认景别距离（animate=true 时立刻平滑过渡到新距离）。 */
  setDefaultDistance(distance: number, animate = false): void {
    this.defaultDistance = THREE.MathUtils.clamp(distance, this.minDistance, this.maxDistance);
    if (animate) {
      this.distanceSpring.setTarget(this.defaultDistance);
    }
  }

  /**
   * 将镜头平滑聚焦到指定世界坐标（不锁死，随时可被玩家拖拽或滚轮打断）。
   * 复用边界钳制逻辑夹紧注视点；显式传入 preferredDistance 时按该距离平滑缩放，
   * 否则当镜头较远（target > 11）时柔和拉近到 8.5，便于近看聚焦目标。
   */
  focusOn(x: number, z: number, preferredDistance?: number, targetY?: number): void {
    const clamped = this.clampToSafeTarget(x, z);
    this.targetSpring.setTarget(clamped.x, clamped.z);
    this.targetYOffsetSpring.setTarget(
      typeof targetY === 'number' && Number.isFinite(targetY) ? Math.max(0, targetY) : 0,
    );
    if (typeof preferredDistance === 'number' && Number.isFinite(preferredDistance)) {
      const clampedDist = THREE.MathUtils.clamp(preferredDistance, this.minDistance, this.maxDistance);
      this.distanceSpring.setTarget(clampedDist);
    } else if (this.distanceSpring.target > 11) {
      this.distanceSpring.setTarget(
        THREE.MathUtils.clamp(Math.min(this.distanceSpring.target, 8.5), this.minDistance, this.maxDistance),
      );
    }
  }

  /** 持续跟踪目标世界坐标（同步对准目标重心高度，保留玩家自由缩放与 360° 旋转）。 */
  followPoint(x: number, z: number, targetY?: number): void {
    const safe = this.clampToSafeTarget(x, z);
    this.targetSpring.setTarget(safe.x, safe.z);
    if (typeof targetY === 'number' && Number.isFinite(targetY)) {
      this.targetYOffsetSpring.setTarget(Math.max(0, targetY));
    }
  }

  dispose(): void {
    this.domElement.removeEventListener('wheel', this.handleWheel);
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.domElement.removeEventListener('pointercancel', this.handlePointerUp);
  }

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    let delta = event.deltaY;
    // deltaMode: 1 = 行, 2 = 页，统一换算成近似像素。
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= 100;

    const factor = Math.exp(delta * 0.001);
    const next = THREE.MathUtils.clamp(
      this.distanceSpring.target * factor,
      this.minDistance,
      this.maxDistance,
    );
    this.distanceSpring.setTarget(next);
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.mode !== 'none' || this.pointerId !== null) return;

    let mode: DragMode;
    if (event.button === 0) {
      // 左键旋转不依赖 canStartPan，后续可由 canStartOrbit 单独解耦命中检测。
      if (this.canStartOrbit && !this.canStartOrbit(event)) return;
      mode = 'orbit';
    } else if (event.button === 1) {
      if (this.canStartPan && !this.canStartPan(event)) return;
      // 检测双击中键：重置位置与视角。
      const now = performance.now();
      const dist = Math.hypot(
        event.clientX - this.lastMiddleDownX,
        event.clientY - this.lastMiddleDownY,
      );
      if (
        now - this.lastMiddleDownTime <= DOUBLE_CLICK_MS &&
        dist <= DOUBLE_CLICK_MAX_DIST
      ) {
        this.lastMiddleDownTime = 0;
        event.preventDefault();
        this.onUserPan?.();
        this.resetView();
        return;
      }
      this.lastMiddleDownTime = now;
      this.lastMiddleDownX = event.clientX;
      this.lastMiddleDownY = event.clientY;
      this.targetYOffsetSpring.setTarget(0);
      this.onUserPan?.();
      mode = 'pan';
    } else {
      return;
    }

    this.mode = mode;
    this.pointerId = event.pointerId;
    this.startClientX = event.clientX;
    this.startClientY = event.clientY;
    this.startAzimuth = this.azimuthSpring.value;
    this.startElevation = this.elevationSpring.value;
    this.startTargetX = this.targetSpring.x;
    this.startTargetZ = this.targetSpring.y;

    // 打断当前弹簧：保留位置、清零速度，实现 1:1 跟手且随时可中断。
    if (mode === 'orbit') {
      this.azimuthSpring.snapTo(this.startAzimuth);
      this.elevationSpring.snapTo(this.startElevation);
    } else {
      this.targetSpring.snapTo(this.startTargetX, this.startTargetZ);
    }

    this.domElement.setPointerCapture(event.pointerId);
    // 同时阻止中键自动滚屏等兼容性鼠标默认行为。
    event.preventDefault();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.mode === 'none' || event.pointerId !== this.pointerId) return;

    const dx = event.clientX - this.startClientX;
    const dy = event.clientY - this.startClientY;

    if (this.mode === 'orbit') {
      const nextAzimuth = this.startAzimuth - dx * 0.0055;
      const rawElevation = this.startElevation + dy * 0.005;
      const nextElevation = rubberBand(
        rawElevation,
        this.minElevationRad,
        this.maxElevationRad,
      );
      this.azimuthSpring.snapTo(nextAzimuth);
      this.elevationSpring.snapTo(nextElevation);
    } else {
      // 当前朝向的 XZ 平面基底：右向量与前进向量。
      const rightX = Math.cos(this.startAzimuth);
      const rightZ = -Math.sin(this.startAzimuth);
      const forwardX = -Math.sin(this.startAzimuth);
      const forwardZ = -Math.cos(this.startAzimuth);
      const worldPerPixel =
        (2 * this.distanceSpring.value * Math.tan(this.fovRad / 2)) /
        Math.max(1, this.viewportHeight);
      const panRight = -dx * worldPerPixel;
      const panForward =
        (dy * worldPerPixel) / Math.max(0.25, Math.sin(this.startElevation));
      const x = this.startTargetX + panRight * rightX + panForward * forwardX;
      const z = this.startTargetZ + panRight * rightZ + panForward * forwardZ;

      const safe = this.clampToSafeTarget(x, z);
      const dxOver = x - safe.x;
      const dzOver = z - safe.z;
      const overDist = Math.hypot(dxOver, dzOver);
      if (overDist > 0.0001) {
        const damped = Math.min(MAX_RUBBER_OVERSHOOT, overDist * RUBBER_BAND_FACTOR);
        const scale = damped / overDist;
        this.targetSpring.snapTo(safe.x + dxOver * scale, safe.z + dzOver * scale);
      } else {
        this.targetSpring.snapTo(safe.x, safe.z);
      }
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.mode === 'none' || event.pointerId !== this.pointerId) return;

    if (this.domElement.hasPointerCapture(event.pointerId)) {
      this.domElement.releasePointerCapture(event.pointerId);
    }
    const mode = this.mode;
    this.mode = 'none';
    this.pointerId = null;

    if (mode === 'orbit') {
      // 俯仰角回夹到限幅内，由 gentle 弹簧克制回弹落锁。
      const elevation = THREE.MathUtils.clamp(
        this.elevationSpring.value,
        this.minElevationRad,
        this.maxElevationRad,
      );
      this.elevationSpring.setTarget(elevation);
    } else {
      // 平移回夹到当前已解锁岛屿安全边界内，由 gentle 弹簧克制回弹落锁。
      const safe = this.clampToSafeTarget(this.targetSpring.x, this.targetSpring.y);
      this.targetSpring.setTarget(safe.x, safe.z);
    }
  };
}
