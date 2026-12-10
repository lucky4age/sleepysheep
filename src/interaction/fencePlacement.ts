import * as THREE from 'three';
import { shapesOverlap, type ObstacleShape } from '../core/obstacles';
import type { DioramaField } from '../world/diorama';
import {
  FENCE_MAX_LENGTH,
  FENCE_MIN_LENGTH,
  type FenceEntityHandle,
  type FenceGatePreview,
  type FenceSegmentPreview,
  type GateGapCandidate,
  type PastureFences,
} from '../world/fences';
import { SoftClayGizmo } from './gizmo';

export interface FencePlacementOptions {
  domElement: HTMLElement;
  camera: THREE.Camera;
  scene: THREE.Scene;
  field: DioramaField;
  fences: PastureFences;
  /** 获取场景中不可重叠的实体碰撞体（不含篱笆自身，篱笆自身由 fences 专门检测） */
  getBlockingObstacles: () => ReadonlyArray<ObstacleShape>;
  /** 落锁一段木篱笆时回调；返回 true 表示可继续连续拉墙，false 表示结束 */
  onPlaceFence: (x1: number, z1: number, x2: number, z2: number) => boolean;
  /** 落锁一座自适应小木门时回调；返回 true 表示可继续摆放下一扇，false 表示结束 */
  onPlaceGate: (x1: number, z1: number, x2: number, z2: number) => boolean;
  /** 轻点已有篱笆或小木门时回调（弹出头顶气泡动作条） */
  onTapExisting?: (handle: FenceEntityHandle) => void;
  /** 模式结束/取消时回调 */
  onCancel?: () => void;
}

export interface StartFenceModeOptions {
  /** 是否调试无限模式（不扣库存，连续拉墙直到右键/Esc） */
  continuous?: boolean;
  onPlace?: (x1: number, z1: number, x2: number, z2: number) => boolean;
  onEnd?: () => void;
}

export interface StartGateModeOptions {
  continuous?: boolean;
  onPlace?: (x1: number, z1: number, x2: number, z2: number) => boolean;
  onEnd?: () => void;
}

type ActiveMode =
  | {
      kind: 'fence';
      phase: 'pick_start' | 'stretch';
      startX: number;
      startZ: number;
      endX: number;
      endZ: number;
      valid: boolean;
      continuous: boolean;
      onPlace?: (x1: number, z1: number, x2: number, z2: number) => boolean;
      onEnd?: () => void;
    }
  | {
      kind: 'gate';
      cursorX: number;
      cursorZ: number;
      candidate: GateGapCandidate | null;
      valid: boolean;
      continuous: boolean;
      onPlace?: (x1: number, z1: number, x2: number, z2: number) => boolean;
      onEnd?: () => void;
    };

interface PendingTap {
  handle: FenceEntityHandle;
  pointerId: number;
  startX: number;
  startY: number;
}

const PILL_ID = 'fence-placement-hint';
const STYLE_ID = 'fence-placement-style';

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
#${PILL_ID}.fp-visible {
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
 * Step 2.3d：RTS 拉墙式木篱笆 & 双端点自适应小木门交互控制器
 * - 拉墙模式：选起点（自动吸附已有端点）→ 实时贴地拉伸预览 → 左键落锁并连续接下一段 → 右键先松开起点（便于留门洞），再右键或 Esc 退出；
 * - 小木门模式：自动扫描两段篱笆间 0.85m~2.45m 的空隙，靠近即双端点软陶括弧高亮吸附预览，左键落锁。
 */
export class FencePlacementController {
  private readonly options: FencePlacementOptions;
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.2);
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();
  private readonly events = new AbortController();

  private readonly startGizmo = new SoftClayGizmo(0.32, 'valid');
  private readonly endGizmo = new SoftClayGizmo(0.32, 'valid');
  private readonly fencePreview: FenceSegmentPreview;
  private readonly gatePreview: FenceGatePreview;

  private mode: ActiveMode | null = null;
  private pendingTap: PendingTap | null = null;
  private pill: HTMLDivElement | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private disposed = false;

  constructor(options: FencePlacementOptions) {
    this.options = options;
    acquireStyle();

    this.fencePreview = options.fences.createFencePreview();
    this.gatePreview = options.fences.createGatePreview();
    this.startGizmo.setVisible(false);
    this.endGizmo.setVisible(false);
    this.fencePreview.setVisible(false);
    this.gatePreview.setVisible(false);

    options.scene.add(
      this.startGizmo.group,
      this.endGizmo.group,
      this.fencePreview.group,
      this.gatePreview.group,
    );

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

  getActiveType(): 'wooden_fence' | 'wooden_gate' | null {
    if (!this.mode) return null;
    return this.mode.kind === 'fence' ? 'wooden_fence' : 'wooden_gate';
  }

  startFenceMode(options: StartFenceModeOptions = {}): void {
    if (this.disposed) return;
    this.cancel();
    const pt = this.projectToGround(this.lastClientX, this.lastClientY) ?? { x: 0, z: 0 };
    const snapped = this.options.fences.findSnapEndpoint(pt.x, pt.z) ?? pt;
    const valid = this.isPointValidForStart(snapped.x, snapped.z);

    this.mode = {
      kind: 'fence',
      phase: 'pick_start',
      startX: snapped.x,
      startZ: snapped.z,
      endX: snapped.x,
      endZ: snapped.z,
      valid,
      continuous: options.continuous === true,
      onPlace: options.onPlace,
      onEnd: options.onEnd,
    };

    this.syncVisuals();
    this.updatePill();
  }

  startGateMode(options: StartGateModeOptions = {}): void {
    if (this.disposed) return;
    this.cancel();
    const pt = this.projectToGround(this.lastClientX, this.lastClientY) ?? { x: 0, z: 0 };
    const candidate = this.options.fences.findBestGateGap(pt.x, pt.z);
    const valid = candidate !== null && this.isGateCandidateValid(candidate);

    this.mode = {
      kind: 'gate',
      cursorX: pt.x,
      cursorZ: pt.z,
      candidate,
      valid,
      continuous: options.continuous === true,
      onPlace: options.onPlace,
      onEnd: options.onEnd,
    };

    this.syncVisuals();
    this.updatePill();
  }

  cancel(): void {
    if (!this.mode) return;
    const onEnd = this.mode.onEnd;
    this.mode = null;
    this.startGizmo.setVisible(false);
    this.endGizmo.setVisible(false);
    this.fencePreview.setVisible(false);
    this.gatePreview.setVisible(false);
    this.hidePill();
    onEnd?.();
    this.options.onCancel?.();
  }

  /** 检测射线是否命中已有木篱笆或小木门。 */
  hitFenceAtRay(ray: THREE.Raycaster): FenceEntityHandle | null {
    const hitMeshes = this.options.fences.getAllHitMeshes();
    if (hitMeshes.length === 0) return null;
    const hits = ray.intersectObjects(hitMeshes, false);
    for (const h of hits) {
      const id = h.object.userData.fenceEntityId;
      if (typeof id === 'string') {
        return this.options.fences.getEntityById(id);
      }
    }
    return null;
  }

  /** 由指针交互系统在空状态转发：记录对已有篱笆/木门的轻点开始。 */
  tryBeginExistingPointerDown(event: PointerEvent, ray: THREE.Raycaster): boolean {
    if (this.mode !== null || event.button !== 0) return false;
    const hit = this.hitFenceAtRay(ray);
    if (!hit) return false;
    this.pendingTap = {
      handle: hit,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    return true;
  }

  update(dt: number, elapsed: number): void {
    this.startGizmo.update(dt, elapsed);
    this.endGizmo.update(dt, elapsed);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.events.abort();
    this.options.scene.remove(
      this.startGizmo.group,
      this.endGizmo.group,
      this.fencePreview.group,
      this.gatePreview.group,
    );
    this.startGizmo.dispose();
    this.endGizmo.dispose();
    this.fencePreview.dispose();
    this.gatePreview.dispose();
    this.pill?.remove();
    this.pill = null;
    releaseStyle();
  }

  /* ---------------------------------------------------------------- */
  /* 合法性校验                                                        */
  /* ---------------------------------------------------------------- */

  private isPointValidForStart(x: number, z: number): boolean {
    if (!this.options.field.isInPlaceableZone(x, z, { radius: 0.14, allowPath: true })) return false;
    const probe: ObstacleShape = { kind: 'circle', x, z, radius: 0.1 };
    for (const obs of this.options.getBlockingObstacles()) {
      if (shapesOverlap(probe, obs, 0.03)) return false;
    }
    return true;
  }

  private isSegmentValid(x1: number, z1: number, x2: number, z2: number): boolean {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < FENCE_MIN_LENGTH || len > FENCE_MAX_LENGTH + 0.02) return false;

    // 沿线段密集采样：允许横跨泥土小路，禁止入水、压麦田或出羽化白边
    const steps = Math.max(3, Math.ceil(len / 0.32));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      if (!this.options.field.isInPlaceableZone(px, pz, { radius: 0.14, allowPath: true })) return false;
    }

    if (this.options.fences.doesSegmentOverlapExisting(x1, z1, x2, z2)) return false;

    const obb: ObstacleShape = {
      kind: 'box',
      x: (x1 + x2) * 0.5,
      z: (z1 + z2) * 0.5,
      halfW: len * 0.5 + 0.04,
      halfD: 0.075,
      yaw: Math.atan2(-dz, dx),
    };
    for (const obs of this.options.getBlockingObstacles()) {
      if (shapesOverlap(obb, obs, 0.03)) return false;
    }
    return true;
  }

  private isGateCandidateValid(candidate: GateGapCandidate): boolean {
    const obb: ObstacleShape = {
      kind: 'box',
      x: candidate.midX,
      z: candidate.midZ,
      halfW: Math.max(0.2, candidate.width * 0.5 - 0.08),
      halfD: 0.1,
      yaw: candidate.yaw,
    };
    for (const obs of this.options.getBlockingObstacles()) {
      if (shapesOverlap(obb, obs, 0.02)) return false;
    }
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* 视觉预览同步                                                      */
  /* ---------------------------------------------------------------- */

  private syncVisuals(): void {
    const m = this.mode;
    if (!m) {
      this.startGizmo.setVisible(false);
      this.endGizmo.setVisible(false);
      this.fencePreview.setVisible(false);
      this.gatePreview.setVisible(false);
      return;
    }

    const { field } = this.options;
    if (m.kind === 'fence') {
      this.gatePreview.setVisible(false);
      const y1 = field.getGroundHeight(m.startX, m.startZ);
      this.startGizmo.setVisible(true);
      this.startGizmo.setPosition(m.startX, y1, m.startZ);
      this.startGizmo.setRadius(0.32);

      if (m.phase === 'pick_start') {
        this.startGizmo.setMode(m.valid ? 'valid' : 'invalid');
        this.endGizmo.setVisible(false);
        this.fencePreview.setVisible(false);
      } else {
        const y2 = field.getGroundHeight(m.endX, m.endZ);
        this.startGizmo.setMode(m.valid ? 'valid' : 'invalid');
        this.endGizmo.setVisible(true);
        this.endGizmo.setPosition(m.endX, y2, m.endZ);
        this.endGizmo.setRadius(0.32);
        this.endGizmo.setMode(m.valid ? 'valid' : 'invalid');
        this.fencePreview.setVisible(true);
        this.fencePreview.updateSegment(m.startX, m.startZ, m.endX, m.endZ, m.valid);
      }
      return;
    }

    // 小木门模式
    this.fencePreview.setVisible(false);
    if (m.candidate) {
      const c = m.candidate;
      const y1 = field.getGroundHeight(c.x1, c.z1);
      const y2 = field.getGroundHeight(c.x2, c.z2);
      const gMode = m.valid ? 'valid' : 'invalid';
      this.startGizmo.setVisible(true);
      this.startGizmo.setPosition(c.x1, y1, c.z1);
      this.startGizmo.setRadius(0.28);
      this.startGizmo.setMode(gMode);

      this.endGizmo.setVisible(true);
      this.endGizmo.setPosition(c.x2, y2, c.z2);
      this.endGizmo.setRadius(0.28);
      this.endGizmo.setMode(gMode);

      this.gatePreview.setVisible(true);
      this.gatePreview.updateCandidate(c, m.valid);
    } else {
      const cy = field.getGroundHeight(m.cursorX, m.cursorZ);
      this.startGizmo.setVisible(true);
      this.startGizmo.setPosition(m.cursorX, cy, m.cursorZ);
      this.startGizmo.setRadius(0.38);
      this.startGizmo.setMode('invalid');
      this.endGizmo.setVisible(false);
      this.gatePreview.setVisible(false);
    }
  }

  /* ---------------------------------------------------------------- */
  /* 指针与键盘事件                                                    */
  /* ---------------------------------------------------------------- */

  private projectToGround(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = this.options.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.ndc, this.options.camera);
    if (!this.ray.ray.intersectPlane(this.plane, this.hitPoint)) return null;
    // 用实际地形高度迭代一次，提升低俯角下的贴地精度
    const groundY = this.options.field.getGroundHeight(this.hitPoint.x, this.hitPoint.z);
    const refinedPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -groundY);
    if (this.ray.ray.intersectPlane(refinedPlane, this.hitPoint)) {
      return { x: this.hitPoint.x, z: this.hitPoint.z };
    }
    return { x: this.hitPoint.x, z: this.hitPoint.z };
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;

    if (this.pendingTap && event.pointerId === this.pendingTap.pointerId) {
      if (Math.hypot(event.clientX - this.pendingTap.startX, event.clientY - this.pendingTap.startY) > 7) {
        this.pendingTap = null;
      }
    }

    const m = this.mode;
    if (!m) return;
    const pt = this.projectToGround(event.clientX, event.clientY);
    if (!pt) return;

    if (m.kind === 'fence') {
      if (m.phase === 'pick_start') {
        const snapped = this.options.fences.findSnapEndpoint(pt.x, pt.z) ?? pt;
        m.startX = snapped.x;
        m.startZ = snapped.z;
        m.endX = snapped.x;
        m.endZ = snapped.z;
        m.valid = this.isPointValidForStart(snapped.x, snapped.z);
      } else {
        let ex = pt.x;
        let ez = pt.z;
        const snapped = this.options.fences.findSnapEndpoint(ex, ez);
        if (snapped && Math.hypot(snapped.x - m.startX, snapped.z - m.startZ) >= FENCE_MIN_LENGTH * 0.7) {
          ex = snapped.x;
          ez = snapped.z;
        }
        const dx = ex - m.startX;
        const dz = ez - m.startZ;
        const len = Math.hypot(dx, dz);
        if (len > FENCE_MAX_LENGTH) {
          const s = FENCE_MAX_LENGTH / len;
          ex = m.startX + dx * s;
          ez = m.startZ + dz * s;
        }
        m.endX = ex;
        m.endZ = ez;
        m.valid = this.isSegmentValid(m.startX, m.startZ, m.endX, m.endZ);
      }
      this.syncVisuals();
      this.updatePill();
      return;
    }

    // 小木门模式
    m.cursorX = pt.x;
    m.cursorZ = pt.z;
    m.candidate = this.options.fences.findBestGateGap(pt.x, pt.z);
    m.valid = m.candidate !== null && this.isGateCandidateValid(m.candidate);
    this.syncVisuals();
    this.updatePill();
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    const m = this.mode;
    if (!m) return;
    // 放行中键平移相机
    if (event.button === 1) return;

    // 右键：拉墙拉伸中先松开起点（便于另起一段留门洞），否则直接退出
    if (event.button === 2) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (m.kind === 'fence' && m.phase === 'stretch') {
        m.phase = 'pick_start';
        const pt = this.projectToGround(event.clientX, event.clientY) ?? { x: m.endX, z: m.endZ };
        const snapped = this.options.fences.findSnapEndpoint(pt.x, pt.z) ?? pt;
        m.startX = snapped.x;
        m.startZ = snapped.z;
        m.endX = snapped.x;
        m.endZ = snapped.z;
        m.valid = this.isPointValidForStart(snapped.x, snapped.z);
        this.syncVisuals();
        this.updatePill();
      } else {
        this.cancel();
      }
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    if (m.kind === 'fence') {
      if (m.phase === 'pick_start') {
        if (!m.valid) return;
        m.phase = 'stretch';
        m.endX = m.startX;
        m.endZ = m.startZ;
        m.valid = false;
        this.syncVisuals();
        this.updatePill();
        return;
      }

      // 确认落锁当前篱笆段
      if (!m.valid) return;
      const { startX, startZ, endX, endZ } = m;
      const keepGoing = m.onPlace
        ? m.onPlace(startX, startZ, endX, endZ)
        : this.options.onPlaceFence(startX, startZ, endX, endZ);

      if (keepGoing) {
        // 连续拐弯拉墙：自动将上一段终点作为下一段起点
        m.phase = 'stretch';
        m.startX = endX;
        m.startZ = endZ;
        m.endX = endX;
        m.endZ = endZ;
        m.valid = false;
        this.syncVisuals();
        this.updatePill();
      } else {
        this.cancel();
      }
      return;
    }

    // 小木门落锁
    if (!m.valid || !m.candidate) return;
    const c = m.candidate;
    const keepGoing = m.onPlace
      ? m.onPlace(c.x1, c.z1, c.x2, c.z2)
      : this.options.onPlaceGate(c.x1, c.z1, c.x2, c.z2);

    if (keepGoing) {
      m.candidate = this.options.fences.findBestGateGap(m.cursorX, m.cursorZ);
      m.valid = m.candidate !== null && this.isGateCandidateValid(m.candidate);
      this.syncVisuals();
      this.updatePill();
    } else {
      this.cancel();
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.pendingTap || event.pointerId !== this.pendingTap.pointerId) return;
    const tap = this.pendingTap;
    this.pendingTap = null;
    if (Math.hypot(event.clientX - tap.startX, event.clientY - tap.startY) <= 7) {
      this.options.onTapExisting?.(tap.handle);
    }
  };

  private readonly handlePointerCancel = (): void => {
    this.pendingTap = null;
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    if (this.mode) event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.mode) {
      event.preventDefault();
      this.cancel();
    }
  };

  private readonly handleBlur = (): void => {
    this.pendingTap = null;
  };

  /* ---------------------------------------------------------------- */
  /* 底部极简提示胶囊                                                  */
  /* ---------------------------------------------------------------- */

  private ensurePill(): HTMLDivElement {
    if (this.pill) return this.pill;
    const el = document.createElement('div');
    el.id = PILL_ID;
    document.body.appendChild(el);
    this.pill = el;
    return el;
  }

  private updatePill(): void {
    const m = this.mode;
    if (!m) {
      this.hidePill();
      return;
    }
    const pill = this.ensurePill();
    if (m.kind === 'fence') {
      if (m.phase === 'pick_start') {
        pill.textContent = '田园木篱笆 · 左键选起点（靠近端点自动吸附）· 右键 / Esc 结束';
      } else {
        const len = Math.hypot(m.endX - m.startX, m.endZ - m.startZ);
        const lenStr = len >= 0.1 ? `（${len.toFixed(1)}m）` : '';
        pill.textContent = m.valid
          ? `拉墙预览${lenStr} · 左键落锁并续接拐角 · 右键松开起点 · Esc 退出`
          : `拉墙预览${lenStr} · 请拉长至 0.65m 以上并避开水面/障碍 · 右键松开起点`;
      }
    } else if (m.candidate && m.valid) {
      pill.textContent = `已吸附篱笆门洞（宽 ${m.candidate.width.toFixed(2)}m）· 左键落锁小木门 · 右键 / Esc 取消`;
    } else {
      pill.textContent = '自适应小木门 · 请移近两段篱笆间的空隙（0.85m ~ 2.45m）· 右键 / Esc 取消';
    }
    pill.classList.add('fp-visible');
  }

  private hidePill(): void {
    this.pill?.classList.remove('fp-visible');
  }
}
