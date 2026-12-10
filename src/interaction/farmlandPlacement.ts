import * as THREE from 'three';
import { shapesOverlap, type ObstacleShape } from '../core/obstacles';
import type { DioramaField } from '../world/diorama';
import {
  FARMLAND_MAX_HALF_SIZE,
  FARMLAND_MIN_HALF_SIZE,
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
  /** 落种一块新麦田时回调；返回 true 表示继续下一块，false 表示退出种田模式 */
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
  phase: 'pick_start' | 'drag_rect';
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  cx: number;
  cz: number;
  halfWidth: number;
  halfDepth: number;
  valid: boolean;
  reason: string;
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

/** 4 枚立体圆角弯月软陶角标 + 贴地有机圆角光晕（与 SoftClayGizmo 视觉语言完全统一）。 */
class SoftClayRectPreview {
  readonly group = new THREE.Group();

  private readonly corners: THREE.Group[] = [];
  private readonly fillMesh: THREE.Mesh;
  private readonly clayMat: THREE.MeshStandardMaterial;
  private readonly fillMat: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private cx = 0;
  private cz = 0;
  private halfW = 1;
  private halfD = 1;
  private yaw = 0;
  private tone: 'valid' | 'invalid' | 'selected' = 'valid';

  constructor(private readonly field: DioramaField) {
    this.group.name = 'FarmlandSoftClayPreview';

    this.clayMat = new THREE.MeshStandardMaterial({
      color: 0x7bc966,
      emissive: 0x4b8f3c,
      emissiveIntensity: 0.24,
      roughness: 0.58,
      metalness: 0.04,
    });
    this.materials.push(this.clayMat);

    // 4 枚 90° 圆角软陶角标括弧
    const tubeR = 0.052;
    const cornerArcR = 0.26;
    const arcGeo = new THREE.TorusGeometry(cornerArcR, tubeR, 10, 14, Math.PI * 0.5);
    arcGeo.rotateX(Math.PI / 2);
    const capGeo = new THREE.SphereGeometry(tubeR * 1.03, 8, 8);
    this.geometries.push(arcGeo, capGeo);

    for (let i = 0; i < 4; i++) {
      const corner = new THREE.Group();
      const arc = new THREE.Mesh(arcGeo, this.clayMat);
      arc.userData.skipAO = true;
      corner.add(arc);
      for (const a of [0, Math.PI * 0.5]) {
        const cap = new THREE.Mesh(capGeo, this.clayMat);
        cap.position.set(Math.cos(a) * cornerArcR, 0, Math.sin(a) * cornerArcR);
        cap.userData.skipAO = true;
        corner.add(cap);
      }
      this.corners.push(corner);
      this.group.add(corner);
    }

    // 贴地有机圆角光晕垫片
    const fillGeo = new THREE.PlaneGeometry(2, 2, 1, 1);
    fillGeo.rotateX(-Math.PI / 2);
    this.geometries.push(fillGeo);
    this.fillMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(0.51, 0.81, 0.41) },
        uOpacity: { value: 0.26 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          vec2 q = abs(vUv) - vec2(0.58);
          float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - 0.42;
          float inside = 1.0 - smoothstep(-0.08, 0.03, d);
          float rim = smoothstep(-0.18, -0.02, d) * inside;
          float alpha = (inside * 0.55 + rim * 0.65) * uOpacity;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    this.materials.push(this.fillMat);
    this.fillMesh = new THREE.Mesh(fillGeo, this.fillMat);
    this.fillMesh.userData.skipAO = true;
    this.fillMesh.renderOrder = 6;
    this.group.add(this.fillMesh);

    this.group.visible = false;
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  setTone(tone: 'valid' | 'invalid' | 'selected'): void {
    this.tone = tone;
    if (tone === 'valid') {
      this.clayMat.color.setHex(0x7bc966);
      this.clayMat.emissive.setHex(0x4b8f3c);
      this.fillMat.uniforms.uColor.value.setRGB(0.51, 0.81, 0.41);
      this.fillMat.uniforms.uOpacity.value = 0.26;
    } else if (tone === 'invalid') {
      this.clayMat.color.setHex(0xe27462);
      this.clayMat.emissive.setHex(0xa64133);
      this.fillMat.uniforms.uColor.value.setRGB(0.89, 0.45, 0.38);
      this.fillMat.uniforms.uOpacity.value = 0.30;
    } else {
      this.clayMat.color.setHex(0xeab254);
      this.clayMat.emissive.setHex(0xa87624);
      this.fillMat.uniforms.uColor.value.setRGB(0.93, 0.71, 0.33);
      this.fillMat.uniforms.uOpacity.value = 0.20;
    }
  }

  setRect(cx: number, cz: number, halfW: number, halfD: number, yaw = 0): void {
    this.cx = cx;
    this.cz = cz;
    this.halfW = halfW;
    this.halfD = halfD;
    this.yaw = yaw;
    this.syncTransforms(0);
  }

  update(elapsed: number): void {
    if (!this.group.visible) return;
    this.syncTransforms(elapsed);
  }

  private syncTransforms(elapsed: number): void {
    const breathe = 1 + Math.sin(elapsed * 3.4) * 0.018;
    const hw = this.halfW * breathe;
    const hd = this.halfD * breathe;
    const cos = Math.cos(this.yaw);
    const sin = Math.sin(this.yaw);
    const lift = this.tone === 'invalid'
      ? 0.12 + Math.sin(elapsed * 14) * 0.014
      : 0.065 + Math.sin(elapsed * 3.4) * 0.008;
    const shakeX = this.tone === 'invalid' ? Math.sin(elapsed * 32) * 0.022 : 0;

    // 4 个角标位置与朝向（使 90° 圆弧外凸包住地块四角）
    const cornerDefs: Array<[number, number, number]> = [
      [hw - 0.24, hd - 0.24, 0],
      [-(hw - 0.24), hd - 0.24, -Math.PI * 0.5],
      [-(hw - 0.24), -(hd - 0.24), Math.PI],
      [hw - 0.24, -(hd - 0.24), Math.PI * 0.5],
    ];
    for (let i = 0; i < 4; i++) {
      const [lx, lz, rot] = cornerDefs[i];
      const wx = this.cx + lx * cos - lz * sin + shakeX;
      const wz = this.cz + lx * sin + lz * cos;
      const wy = this.field.getGroundHeight(wx, wz) + lift;
      this.corners[i].position.set(wx, wy, wz);
      this.corners[i].rotation.set(0, -this.yaw + rot, 0);
    }

    const centerY = this.field.getGroundHeight(this.cx, this.cz) + 0.04;
    this.fillMesh.position.set(this.cx + shakeX, centerY, this.cz);
    this.fillMesh.rotation.set(0, -this.yaw, 0);
    this.fillMesh.scale.set(hw, 1, hd);
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }
}

/**
 * Step 2.3e：自由划块种麦田与已有麦田点选控制器
 * - 种田模式：点击干爽草地确定起点角 → 拖动鼠标拉出有机圆角软陶划块框（嫩绿合法/珊瑚红非法）→ 点击左键落种嫩绿秧苗；
 * - 常规浏览：轻点已有麦田高亮暖金软陶四角框并触发头顶气泡动作条「退田恢复草地」。
 */
export class FarmlandPlacementController {
  private readonly options: FarmlandPlacementOptions;
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.2);
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();
  private readonly events = new AbortController();

  private readonly startGizmo = new SoftClayGizmo(0.36, 'valid');
  private readonly rectPreview: SoftClayRectPreview;
  private readonly selectedHighlight: SoftClayRectPreview;

  private mode: ActivePlantMode | null = null;
  private pendingTap: PendingTap | null = null;
  private pill: HTMLDivElement | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private disposed = false;

  constructor(options: FarmlandPlacementOptions) {
    this.options = options;
    acquireStyle();

    this.rectPreview = new SoftClayRectPreview(options.field);
    this.selectedHighlight = new SoftClayRectPreview(options.field);
    this.selectedHighlight.setTone('selected');
    this.startGizmo.setVisible(false);

    options.scene.add(
      this.startGizmo.group,
      this.rectPreview.group,
      this.selectedHighlight.group,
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

  getActiveType(): 'wheat_field' | null {
    return this.mode ? 'wheat_field' : null;
  }

  /** 高亮当前被选中的已有麦田（用于配合头顶气泡动作条「退田恢复草地」）。 */
  setSelectedPlot(handle: FarmlandPlotHandle | null): void {
    if (!handle) {
      this.selectedHighlight.setVisible(false);
      return;
    }
    this.selectedHighlight.setTone('selected');
    this.selectedHighlight.setRect(handle.x, handle.z, handle.halfWidth, handle.halfDepth, handle.yaw);
    this.selectedHighlight.setVisible(true);
  }

  /** 启动自由划块种麦田模式。 */
  startPlantMode(options?: StartPlantModeOptions): void {
    if (this.disposed) return;
    this.cancel();
    this.setSelectedPlot(null);

    const ground = this.pickGround(this.lastClientX, this.lastClientY);
    const x = ground?.x ?? 0;
    const z = ground?.z ?? 0;
    this.mode = {
      phase: 'pick_start',
      startX: x,
      startZ: z,
      endX: x,
      endZ: z,
      cx: x,
      cz: z,
      halfWidth: 1,
      halfDepth: 1,
      valid: false,
      reason: '',
      continuous: options?.continuous === true,
      onPlace: options?.onPlace,
      onEnd: options?.onEnd,
    };
    this.refreshPreview();
  }

  cancel(): void {
    const prev = this.mode;
    this.mode = null;
    this.pendingTap = null;
    this.startGizmo.setVisible(false);
    this.rectPreview.setVisible(false);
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
    // 返回 false 让空白草地仍允许按住拖动旋转镜头；松手若未拖动再视为轻点麦田。
    return false;
  }

  update(dt: number, elapsed: number): void {
    this.startGizmo.update(dt, elapsed);
    this.rectPreview.update(elapsed);
    this.selectedHighlight.update(elapsed);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.events.abort();
    this.cancel();
    this.startGizmo.dispose();
    this.rectPreview.dispose();
    this.selectedHighlight.dispose();
    if (this.pill) {
      this.pill.remove();
      this.pill = null;
    }
    releaseStyle();
  }

  // ---------------------------------------------------------------- events

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    if (!this.mode) return;

    if (event.button === 2) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.mode.phase === 'drag_rect') {
        this.mode.phase = 'pick_start';
        const g = this.pickGround(event.clientX, event.clientY);
        if (g) {
          this.mode.startX = g.x;
          this.mode.startZ = g.z;
        }
        this.refreshPreview();
      } else {
        this.cancel();
      }
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const ground = this.pickGround(event.clientX, event.clientY);
    if (!ground) return;

    if (this.mode.phase === 'pick_start') {
      this.mode.startX = ground.x;
      this.mode.startZ = ground.z;
      this.mode.endX = ground.x;
      this.mode.endZ = ground.z;
      this.refreshPreview();
      if (this.mode.valid) {
        this.mode.phase = 'drag_rect';
        this.refreshPreview();
      }
      return;
    }

    // drag_rect：点击左键确认落种
    this.mode.endX = ground.x;
    this.mode.endZ = ground.z;
    this.refreshPreview();
    if (!this.mode.valid) return;

    const placeFn = this.mode.onPlace ?? this.options.onPlacePlot;
    const keepGoing = placeFn(
      this.mode.cx,
      this.mode.cz,
      this.mode.halfWidth,
      this.mode.halfDepth,
      0,
    );
    if (keepGoing && this.options.farmland.canAddMore()) {
      this.mode.phase = 'pick_start';
      this.mode.startX = ground.x;
      this.mode.startZ = ground.z;
      this.refreshPreview();
    } else {
      this.cancel();
    }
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

    if (this.mode.phase === 'pick_start') {
      this.mode.startX = ground.x;
      this.mode.startZ = ground.z;
    } else {
      this.mode.endX = ground.x;
      this.mode.endZ = ground.z;
    }
    this.refreshPreview();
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
    if (!this.mode) return;
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.mode) {
      this.cancel();
    }
  };

  private readonly handleBlur = (): void => {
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

  private isStartPointValid(x: number, z: number): { valid: boolean; reason: string } {
    if (!this.options.farmland.canAddMore()) {
      return { valid: false, reason: '牧场麦田地块已达上限（12 块），可先退田腾出空地' };
    }
    if (!this.options.field.isInPlaceableZone(x, z, { radius: 0.42, allowWheat: false })) {
      return { valid: false, reason: '请选择已开放的干爽草地作为麦田起点' };
    }
    if (this.options.farmland.hitPlotAtPoint(x, z)) {
      return { valid: false, reason: '此处已有麦田，请换一块空草地' };
    }
    const obstacles = this.options.getBlockingObstacles();
    const probe: ObstacleShape = { kind: 'circle', x, z, radius: 0.35 };
    for (const obs of obstacles) {
      if (shapesOverlap(probe, obs, 0.08)) {
        return { valid: false, reason: '起点离现有物件或篱笆太近啦' };
      }
    }
    return { valid: true, reason: '' };
  }

  private validateRect(cx: number, cz: number, hw: number, hd: number): { valid: boolean; reason: string } {
    if (!this.options.farmland.canAddMore()) {
      return { valid: false, reason: '牧场麦田地块已达上限（12 块）' };
    }
    if (hw < FARMLAND_MIN_HALF_SIZE || hd < FARMLAND_MIN_HALF_SIZE) {
      return { valid: false, reason: '请再拉大一点（至少 1.3m × 1.3m）' };
    }
    const samples: Array<[number, number]> = [
      [cx, cz],
      [cx - hw * 0.85, cz - hd * 0.85],
      [cx + hw * 0.85, cz - hd * 0.85],
      [cx - hw * 0.85, cz + hd * 0.85],
      [cx + hw * 0.85, cz + hd * 0.85],
      [cx - hw * 0.88, cz],
      [cx + hw * 0.88, cz],
      [cx, cz - hd * 0.88],
      [cx, cz + hd * 0.88],
    ];
    for (const [sx, sz] of samples) {
      if (!this.options.field.isInPlaceableZone(sx, sz, { radius: 0.18, allowWheat: false })) {
        return { valid: false, reason: '麦田需避开小溪、泥土小路与未开放柔雾边缘' };
      }
    }
    if (this.options.farmland.overlapsExistingPlot(cx, cz, hw, hd, 0)) {
      return { valid: false, reason: '与已有麦田重叠，请稍微错开一点' };
    }
    const rectObstacle: ObstacleShape = {
      kind: 'box',
      x: cx,
      z: cz,
      halfW: hw * 0.92,
      halfD: hd * 0.92,
      yaw: 0,
    };
    const obstacles = this.options.getBlockingObstacles();
    for (const obs of obstacles) {
      if (shapesOverlap(rectObstacle, obs, 0.05)) {
        return { valid: false, reason: '区域内有树木、物件或篱笆，请避开后再划块' };
      }
    }
    return { valid: true, reason: '' };
  }

  private refreshPreview(): void {
    const m = this.mode;
    if (!m) return;

    if (m.phase === 'pick_start') {
      const check = this.isStartPointValid(m.startX, m.startZ);
      m.valid = check.valid;
      m.reason = check.reason;

      const y = this.options.field.getGroundHeight(m.startX, m.startZ);
      this.startGizmo.setPosition(m.startX, y, m.startZ);
      this.startGizmo.setMode(m.valid ? 'valid' : 'invalid');
      this.startGizmo.setVisible(true);
      this.rectPreview.setVisible(false);

      this.showPill(
        m.valid
          ? '田园麦田 · 点击干爽草地确定划块起点 · 右键或 Esc 取消'
          : `田园麦田 · ${m.reason}`,
      );
      return;
    }

    // drag_rect
    const rawDx = m.endX - m.startX;
    const rawDz = m.endZ - m.startZ;
    const signX = rawDx >= 0 ? 1 : -1;
    const signZ = rawDz >= 0 ? 1 : -1;
    const clampedW = Math.min(Math.abs(rawDx), FARMLAND_MAX_HALF_SIZE * 2);
    const clampedD = Math.min(Math.abs(rawDz), FARMLAND_MAX_HALF_SIZE * 2);
    const endX = m.startX + signX * clampedW;
    const endZ = m.startZ + signZ * clampedD;

    m.cx = (m.startX + endX) * 0.5;
    m.cz = (m.startZ + endZ) * 0.5;
    m.halfWidth = clampedW * 0.5;
    m.halfDepth = clampedD * 0.5;

    const visualHw = Math.max(m.halfWidth, 0.45);
    const visualHd = Math.max(m.halfDepth, 0.45);
    const check = this.validateRect(m.cx, m.cz, m.halfWidth, m.halfDepth);
    m.valid = check.valid;
    m.reason = check.reason;

    this.startGizmo.setVisible(false);
    this.rectPreview.setTone(m.valid ? 'valid' : 'invalid');
    this.rectPreview.setRect(m.cx, m.cz, visualHw, visualHd, 0);
    this.rectPreview.setVisible(true);

    const wText = (m.halfWidth * 2).toFixed(1);
    const dText = (m.halfDepth * 2).toFixed(1);
    this.showPill(
      m.valid
        ? `划块种麦田（${wText}m × ${dText}m）· 左键确认落种 · 右键重选起点 · Esc 取消`
        : `划块种麦田 · ${m.reason}`,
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
