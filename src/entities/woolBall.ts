import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { DioramaField } from '../world/diorama';
import type { ViewportPoint } from '../ui/transientHud';
import type { SavedWoolBall } from '../systems/saveSystem';

export interface WoolBallSystemOptions {
  field: DioramaField;
  getTargetViewportPoint: () => ViewportPoint;
  onArrive: (amount: number) => void;
}

const BALL_RADIUS = 0.115;
const GRAVITY = -9.8;
const BOUNCE_RESTITUTION = 0.38;
const HORIZONTAL_DAMPING = 0.62;
const MAX_BOUNCES = 2;
const SETTLE_SPEED = 0.55;
const PASTURE_MARGIN = 0.85;
const MAX_RESTING = 18;
const MAX_ACTIVE = 40;

const FLIGHT_DURATION = 0.52;
const FLIGHT_DEPTH = 2.6;
const FLIGHT_ARC_LIFT = 1.4;
const FLIGHT_END_SCALE = 0.32;
const FLIGHT_SHRINK_START = 0.8;

const DEFAULT_SWEEP_RADIUS = 0.38;
const COLLECTABLE_BOUNCE_TIME = 0.18;

const MAX_PUFFS = 48;
const PUFF_LIFE = 0.92;
const PUFF_COLORS = [0xf7b2c4, 0xf8d48c, 0xfffaf1, 0xf7c5b4] as const;
const WOOL_COLORS = [0xfdf7ea, 0xfff8e9, 0xfbf2df] as const;

const tau = Math.PI * 2;
const { clamp, lerp, smoothstep } = THREE.MathUtils;

type BallState = 'idle' | 'bouncing' | 'resting' | 'flying';

interface Lobe {
  x: number;
  y: number;
  z: number;
  sharp: number;
  weight: number;
}

interface Puff {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  age: number;
  vx: number;
  vy: number;
  vz: number;
  phase: number;
  baseScale: number;
  active: boolean;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * 程序化多瓣凸起的羊毛团：在 IcosahedronGeometry 的球面法线方向上叠加若干
 * 柔和高斯鼓包，再按高度归一化，得到小云朵一样的不规则有机轮廓。
 * 顶点被合并后重算法线，避免低多边形棱面。
 */
function createWoolGeometry(seed: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(BALL_RADIUS, 2);
  // 丢开 UV / 旧法线后按位置合并顶点，重算的平滑法线才不会在接缝处断开。
  base.deleteAttribute('uv');
  base.deleteAttribute('normal');
  const geometry = mergeVertices(base);
  base.dispose();

  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const count = position.count;
  const random = seededRandom(seed);
  const lobes: Lobe[] = Array.from({ length: 8 }, () => {
    const theta = random() * tau;
    const y = random() * 2 - 1;
    const r = Math.sqrt(1 - y * y);
    return {
      x: Math.cos(theta) * r,
      y,
      z: Math.sin(theta) * r,
      sharp: 2.2 + random() * 3.4,
      weight: 0.5 + random() * 0.9,
    };
  });
  const totalWeight = lobes.reduce((sum, lobe) => sum + lobe.weight, 0) || 1;

  const heights = new Float32Array(count);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = position.getX(i) / BALL_RADIUS;
    const y = position.getY(i) / BALL_RADIUS;
    const z = position.getZ(i) / BALL_RADIUS;
    let h = 0;
    for (const lobe of lobes) {
      const dot = x * lobe.x + y * lobe.y + z * lobe.z;
      h += lobe.weight * Math.exp(-lobe.sharp * (1 - dot));
    }
    h /= totalWeight;
    heights[i] = h;
    if (h < min) min = h;
    if (h > max) max = h;
  }

  const span = Math.max(1e-5, max - min);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const nx = position.getX(i) / BALL_RADIUS;
    const ny = position.getY(i) / BALL_RADIUS;
    const nz = position.getZ(i) / BALL_RADIUS;
    const n = (heights[i] - min) / span;
    const radius = BALL_RADIUS * (0.955 + 0.1 * n);
    position.setXYZ(i, nx * radius, ny * radius, nz * radius);
    // 凹谷略微压暖压暗，让毛毡的褶皱更柔和立体。
    const crease = 1 - n;
    colors[i * 3] = 1 - 0.05 * crease;
    colors[i * 3 + 1] = 1 - 0.065 * crease;
    colors[i * 3 + 2] = 1 - 0.085 * crease;
  }
  position.needsUpdate = true;
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function createShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
    gradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.6)');
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

class WoolBall {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly velocity = new THREE.Vector3();
  readonly spinAxis = new THREE.Vector3(0, 1, 0);
  readonly start = new THREE.Vector3();

  state: BallState = 'idle';
  spinSpeed = 0;
  age = 0;
  restAge = 0;
  bounces = 0;
  floorY = 0;
  phase = 0;
  restTilt = 0;
  flightT = 0;
  /** 当前毛球颜色的 24-bit 十六进制值，供存档还原。 */
  colorHex = 0xfdf7ea;

  constructor(
    mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>,
    shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>,
  ) {
    this.mesh = mesh;
    this.shadow = shadow;
  }
}

export class WoolBallSystem {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly getTargetViewportPoint: () => ViewportPoint;
  private readonly onArrive: (amount: number) => void;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly shadowGeometry = new THREE.PlaneGeometry(0.42, 0.42);
  private readonly puffGeometry = new THREE.SphereGeometry(1, 6, 4);
  private readonly shadowTexture: THREE.CanvasTexture;
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly balls: WoolBall[] = [];
  private readonly puffs: Puff[] = [];

  private readonly endPoint = new THREE.Vector3();
  private readonly controlPoint = new THREE.Vector3();
  private readonly ndc = new THREE.Vector3();
  private readonly rayDirection = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly worldPosition = new THREE.Vector3();
  private readonly inward = new THREE.Vector3();

  constructor(options: WoolBallSystemOptions) {
    this.field = options.field;
    this.getTargetViewportPoint = options.getTargetViewportPoint;
    this.onArrive = options.onArrive;

    this.group.name = 'Wool harvest';
    this.shadowTexture = createShadowTexture();
    this.geometries.push(
      createWoolGeometry(11),
      createWoolGeometry(23),
      createWoolGeometry(37),
    );
  }

  /** 滑剪爆出多颗蓬松毛球（默认 3~5 颗）。 */
  spawnBurst(origin: THREE.Vector3, count?: number, color?: THREE.ColorRepresentation): void {
    const total = count ?? 3 + Math.floor(Math.random() * 3);
    const tint = color ?? WOOL_COLORS[Math.floor(Math.random() * WOOL_COLORS.length)];
    for (let i = 0; i < total; i++) {
      const ball = this.acquireBall(tint);
      if (!ball) break;
      const angle = Math.random() * tau;
      const radial = 0.5 + Math.random() * 0.95;
      const spread = 0.05;
      ball.mesh.position.set(
        origin.x + (Math.random() - 0.5) * spread * 2,
        origin.y + (Math.random() - 0.25) * 0.06,
        origin.z + (Math.random() - 0.5) * spread * 2,
      );
      ball.velocity.set(
        Math.cos(angle) * radial,
        1.5 + Math.random() * 1.1,
        Math.sin(angle) * radial,
      );
      ball.spinAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      ball.spinSpeed = 1.6 + Math.random() * 2.4;
      this.updateFloor(ball);
    }
  }

  /** 满毛久未剪时自然滚落 1 颗毛球。 */
  spawnNaturalDrop(origin: THREE.Vector3, color?: THREE.ColorRepresentation): void {
    const ball = this.acquireBall(color ?? WOOL_COLORS[0]);
    if (!ball) return;
    ball.mesh.position.set(
      origin.x + (Math.random() - 0.5) * 0.05,
      origin.y,
      origin.z + (Math.random() - 0.5) * 0.05,
    );
    ball.velocity.set((Math.random() - 0.5) * 0.3, 0.05, (Math.random() - 0.5) * 0.3);
    ball.spinAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    ball.spinSpeed = 1.5 + Math.random() * 2.5;
    this.updateFloor(ball);
  }

  /** 读取/恢复存档时，把毛球静静放回草地（不弹跳、不飞顶）。 */
  spawnResting(x: number, z: number, color?: THREE.ColorRepresentation): void {
    if (!this.field.isInsidePasture(x, z, 0.25)) return;
    const ball = this.acquireBall(color ?? WOOL_COLORS[0]);
    if (!ball) return;
    ball.mesh.position.set(x, 0, z);
    this.updateFloor(ball);
    ball.mesh.position.y = ball.floorY;
    ball.mesh.rotation.set(0, Math.random() * tau, 0);
    ball.shadow.material.opacity = 0.3;
    this.settle(ball);
    this.updateShadow(ball);
  }

  /** 导出草地上仍可拾取的毛球（静置或尚在低弹跳阶段）。 */
  exportResting(): SavedWoolBall[] {
    const balls: SavedWoolBall[] = [];
    for (const ball of this.balls) {
      if (ball.state !== 'resting' && ball.state !== 'bouncing') continue;
      balls.push({
        x: ball.mesh.position.x,
        z: ball.mesh.position.z,
        color: ball.colorHex,
      });
    }
    return balls;
  }

  /** 撸毛/剪毛时冒出柔和微绒粒子。 */
  emitPetPuff(origin: THREE.Vector3, count = 5): void {
    const total = Math.max(0, Math.floor(count));
    for (let i = 0; i < total; i++) {
      const puff = this.acquirePuff();
      if (!puff) break;
      const angle = Math.random() * tau;
      const radius = 0.05 + Math.random() * 0.16;
      puff.mesh.position.set(
        origin.x + Math.cos(angle) * radius,
        origin.y + 0.04 + Math.random() * 0.1,
        origin.z + Math.sin(angle) * radius,
      );
      puff.mesh.material.color.setHex(PUFF_COLORS[Math.floor(Math.random() * PUFF_COLORS.length)]);
      puff.mesh.material.opacity = 0;
      puff.mesh.visible = true;
      puff.baseScale = 0.036 + Math.random() * 0.024;
      puff.mesh.scale.setScalar(puff.baseScale * 0.6);
      puff.age = 0;
      puff.vx = Math.cos(angle) * (0.12 + Math.random() * 0.14);
      puff.vy = 0.42 + Math.random() * 0.34;
      puff.vz = Math.sin(angle) * (0.12 + Math.random() * 0.14);
      puff.phase = Math.random() * tau;
      puff.active = true;
    }
  }

  /** 射线是否命中可拾取的羊毛球（不触发拾取）。 */
  hasCollectableAtRay(raycaster: THREE.Raycaster, radius = DEFAULT_SWEEP_RADIUS): boolean {
    for (const ball of this.balls) {
      if (!this.isCollectable(ball)) continue;
      ball.mesh.getWorldPosition(this.worldPosition);
      if (raycaster.ray.distanceToPoint(this.worldPosition) <= radius) return true;
    }
    return false;
  }

  /** 触发射线附近的羊毛球划弧飞顶，返回本次新拾取的数量。 */
  tryCollectByPointer(raycaster: THREE.Raycaster, radius = DEFAULT_SWEEP_RADIUS): number {
    let collected = 0;
    for (const ball of this.balls) {
      if (!this.isCollectable(ball)) continue;
      ball.mesh.getWorldPosition(this.worldPosition);
      if (raycaster.ray.distanceToPoint(this.worldPosition) > radius) continue;
      this.beginFlight(ball);
      collected += 1;
    }
    return collected;
  }

  getRestingCount(): number {
    let resting = 0;
    for (const ball of this.balls) {
      if (ball.state === 'resting') resting += 1;
    }
    return resting;
  }

  update(dt: number, elapsed: number, camera: THREE.Camera): void {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.05);

    let anyFlying = false;
    for (const ball of this.balls) {
      if (ball.state === 'flying') {
        anyFlying = true;
        break;
      }
    }
    const target = anyFlying ? this.getTargetViewportPoint() : null;

    for (const ball of this.balls) {
      if (ball.state === 'idle') continue;
      if (ball.state === 'bouncing') {
        this.updateBouncing(ball, step);
      } else if (ball.state === 'resting') {
        ball.restAge += step;
        ball.mesh.position.y = ball.floorY + Math.sin(elapsed * 1.7 + ball.phase) * 0.004;
        ball.mesh.rotation.z = ball.restTilt + Math.sin(elapsed * 1.1 + ball.phase) * 0.045;
      } else if (ball.state === 'flying' && target) {
        this.updateFlying(ball, step, camera, target);
      }
      if (ball.state === 'resting' || ball.state === 'bouncing') {
        const stageVis = this.field.getStageMask(ball.mesh.position.x, ball.mesh.position.z);
        const visible = stageVis > 0.25;
        ball.mesh.visible = visible;
        ball.shadow.visible = visible;
        if (visible) this.updateShadow(ball);
      } else {
        this.updateShadow(ball);
      }
    }

    this.updatePuffs(step);
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const ball of this.balls) {
      ball.shadow.material.dispose();
    }
    for (const puff of this.puffs) {
      puff.mesh.material.dispose();
    }
    for (const material of this.materials.values()) {
      material.dispose();
    }
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    this.materials.clear();
    this.balls.length = 0;
    this.puffs.length = 0;
    this.shadowGeometry.dispose();
    this.puffGeometry.dispose();
    this.shadowTexture.dispose();
    this.group.clear();
  }

  private isCollectable(ball: WoolBall): boolean {
    if (!ball.mesh.visible) return false;
    if (ball.state === 'resting') return true;
    return ball.state === 'bouncing' && ball.age > COLLECTABLE_BOUNCE_TIME;
  }

  private acquireBall(color: THREE.ColorRepresentation): WoolBall | null {
    let active = 0;
    for (const ball of this.balls) {
      if (ball.state !== 'idle') active += 1;
    }
    if (active >= MAX_ACTIVE) return null;

    let ball = this.balls.find((candidate) => candidate.state === 'idle');
    if (!ball) {
      ball = this.createBall();
      this.balls.push(ball);
    }

    ball.state = 'bouncing';
    ball.age = 0;
    ball.restAge = 0;
    ball.bounces = 0;
    ball.flightT = 0;
    ball.phase = Math.random() * tau;
    ball.velocity.set(0, 0, 0);
    ball.mesh.geometry = this.geometries[Math.floor(Math.random() * this.geometries.length)];
    ball.mesh.material = this.materialFor(color);
    ball.colorHex = new THREE.Color(color).getHex();
    ball.mesh.visible = true;
    ball.mesh.castShadow = true;
    ball.mesh.scale.setScalar(1);
    ball.mesh.rotation.set(0, Math.random() * tau, 0);
    ball.shadow.visible = true;
    ball.shadow.material.opacity = 0.3;
    return ball;
  }

  private createBall(): WoolBall {
    const material = this.materialFor(WOOL_COLORS[0]);
    const mesh = new THREE.Mesh(this.geometries[0], material);
    mesh.name = 'Wool tuft';
    mesh.visible = false;
    mesh.castShadow = true;

    const shadowMaterial = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      color: 0x4a5346,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const shadow = new THREE.Mesh(this.shadowGeometry, shadowMaterial);
    shadow.name = 'Wool tuft shadow';
    shadow.rotation.x = -Math.PI / 2;
    shadow.visible = false;
    shadow.renderOrder = 2;

    this.group.add(shadow, mesh);
    return new WoolBall(mesh, shadow);
  }

  private materialFor(color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
    const key = new THREE.Color(color).getHexString();
    let material = this.materials.get(key);
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color,
        vertexColors: true,
        roughness: 0.94,
        metalness: 0,
      });
      this.materials.set(key, material);
    }
    return material;
  }

  private acquirePuff(): Puff | null {
    for (const puff of this.puffs) {
      if (!puff.active) return puff;
    }
    if (this.puffs.length >= MAX_PUFFS) return null;

    const material = new THREE.MeshBasicMaterial({
      color: PUFF_COLORS[0],
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.puffGeometry, material);
    mesh.name = 'Wool wisp';
    mesh.visible = false;
    this.group.add(mesh);

    const puff: Puff = {
      mesh,
      age: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      phase: 0,
      baseScale: 0.02,
      active: false,
    };
    this.puffs.push(puff);
    return puff;
  }

  private updateFloor(ball: WoolBall): void {
    ball.floorY = this.field.getGroundHeight(ball.mesh.position.x, ball.mesh.position.z) + BALL_RADIUS;
  }

  private updateBouncing(ball: WoolBall, dt: number): void {
    ball.age += dt;
    ball.velocity.y += GRAVITY * dt;
    ball.mesh.position.addScaledVector(ball.velocity, dt);
    this.steerInsidePasture(ball, dt);
    this.updateFloor(ball);

    if (ball.mesh.position.y <= ball.floorY) {
      ball.mesh.position.y = ball.floorY;
      if (ball.velocity.y < 0) {
        ball.bounces += 1;
        ball.velocity.y = -ball.velocity.y * BOUNCE_RESTITUTION;
        ball.velocity.x *= HORIZONTAL_DAMPING;
        ball.velocity.z *= HORIZONTAL_DAMPING;
        if (ball.bounces >= MAX_BOUNCES || ball.velocity.y < SETTLE_SPEED) {
          this.settle(ball);
        }
      }
    }

    if (ball.state === 'bouncing') {
      ball.mesh.rotateOnWorldAxis(ball.spinAxis, ball.spinSpeed * dt);
    }
  }

  /** 滚出羽化边缘时朝岛中心温和反弹，避免毛球迷失在留白里。 */
  private steerInsidePasture(ball: WoolBall, dt: number): void {
    const position = ball.mesh.position;
    if (this.field.isInsidePasture(position.x, position.z, PASTURE_MARGIN)) return;

    this.inward.set(-position.x, 0, -position.z);
    const distance = this.inward.length();
    if (distance < 1e-4) return;
    this.inward.multiplyScalar(1 / distance);

    const inwardSpeed = ball.velocity.dot(this.inward);
    if (inwardSpeed < 0) {
      ball.velocity.addScaledVector(this.inward, -inwardSpeed * 1.6);
    }
    ball.velocity.addScaledVector(this.inward, 7 * dt);
    ball.velocity.multiplyScalar(Math.max(0, 1 - 1.2 * dt));
  }

  private settle(ball: WoolBall): void {
    ball.state = 'resting';
    ball.restAge = 0;
    ball.velocity.set(0, 0, 0);
    ball.mesh.position.y = ball.floorY;
    // 保留翻滚后的自然朝向，只在其上叠加极轻微呼吸，避免停稳瞬间跳转。
    ball.restTilt = ball.mesh.rotation.z;
    ball.mesh.rotation.z = ball.restTilt;
    this.trimResting();
  }

  /** 待捡上限：最早的毛球自动起飞，避免草地堆积拖慢帧率。 */
  private trimResting(): void {
    let resting = 0;
    for (const ball of this.balls) {
      if (ball.state === 'resting') resting += 1;
    }
    while (resting > MAX_RESTING) {
      let oldest: WoolBall | null = null;
      for (const ball of this.balls) {
        if (ball.state !== 'resting') continue;
        if (!oldest || ball.restAge > oldest.restAge) oldest = ball;
      }
      if (!oldest) break;
      this.beginFlight(oldest);
      resting -= 1;
    }
  }

  private beginFlight(ball: WoolBall): void {
    ball.state = 'flying';
    ball.flightT = 0;
    ball.start.copy(ball.mesh.position);
    ball.velocity.set(0, 0, 0);
    ball.mesh.scale.setScalar(1);
    ball.mesh.castShadow = false;
    ball.shadow.visible = false;
  }

  private updateFlying(
    ball: WoolBall,
    dt: number,
    camera: THREE.Camera,
    target: ViewportPoint,
  ): void {
    this.computeFlightEnd(camera, target, this.endPoint);
    this.controlPoint.copy(ball.start).add(this.endPoint).multiplyScalar(0.5);
    this.controlPoint.y += FLIGHT_ARC_LIFT;

    const progress = clamp(ball.flightT + dt / FLIGHT_DURATION, 0, 1);
    ball.flightT = progress;
    const eased = progress < 0.5
      ? 4 * progress * progress * progress
      : 1 - (-2 * progress + 2) ** 3 / 2;
    const inverse = 1 - eased;

    ball.mesh.position.set(
      inverse * inverse * ball.start.x
        + 2 * inverse * eased * this.controlPoint.x
        + eased * eased * this.endPoint.x,
      inverse * inverse * ball.start.y
        + 2 * inverse * eased * this.controlPoint.y
        + eased * eased * this.endPoint.y,
      inverse * inverse * ball.start.z
        + 2 * inverse * eased * this.controlPoint.z
        + eased * eased * this.endPoint.z,
    );

    const shrink = progress > FLIGHT_SHRINK_START
      ? lerp(1, FLIGHT_END_SCALE, smoothstep(progress, FLIGHT_SHRINK_START, 1))
      : 1;
    ball.mesh.scale.setScalar(shrink);
    ball.mesh.rotation.y += 4.2 * dt;
    ball.mesh.rotation.x += 2.6 * dt;

    if (progress >= 1) {
      this.retire(ball);
      this.onArrive(1);
    }
  }

  /** 依据当前相机把顶部胶囊的视口坐标反投影到相机前方 depth 处的世界坐标。 */
  private computeFlightEnd(
    camera: THREE.Camera,
    point: ViewportPoint,
    out: THREE.Vector3,
  ): void {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    camera.updateMatrixWorld();
    this.ndc.set((point.x / width) * 2 - 1, 1 - (point.y / height) * 2, 0.5);
    this.ndc.unproject(camera);
    this.rayDirection.copy(this.ndc).sub(camera.position);
    camera.getWorldDirection(this.forward);
    const along = Math.max(0.35, this.rayDirection.dot(this.forward));
    out.copy(camera.position).addScaledVector(this.rayDirection, FLIGHT_DEPTH / along);
  }

  private retire(ball: WoolBall): void {
    ball.state = 'idle';
    ball.mesh.visible = false;
    ball.mesh.scale.setScalar(1);
    ball.shadow.visible = false;
  }

  private updateShadow(ball: WoolBall): void {
    if (ball.state === 'idle' || ball.state === 'flying') {
      ball.shadow.visible = false;
      return;
    }
    const position = ball.mesh.position;
    const ground = this.field.getGroundHeight(position.x, position.z);
    const height = Math.max(0, position.y - BALL_RADIUS - ground);
    const fade = Math.max(0, 1 - height / 1.1);
    if (fade <= 0.01) {
      ball.shadow.visible = false;
      return;
    }
    ball.shadow.visible = true;
    ball.shadow.position.set(position.x, ground + 0.014, position.z);
    ball.shadow.scale.setScalar(1 + height * 0.55);
    ball.shadow.material.opacity = 0.3 * fade * fade;
  }

  private updatePuffs(dt: number): void {
    for (const puff of this.puffs) {
      if (!puff.active) continue;
      puff.age += dt;
      const t = puff.age / PUFF_LIFE;
      if (t >= 1) {
        puff.active = false;
        puff.mesh.visible = false;
        continue;
      }
      puff.mesh.position.x += (puff.vx + Math.sin(puff.age * 6.5 + puff.phase) * 0.05) * dt;
      puff.mesh.position.y += puff.vy * dt;
      puff.mesh.position.z += (puff.vz + Math.cos(puff.age * 5.2 + puff.phase) * 0.04) * dt;
      const grow = 0.65 + 0.55 * Math.min(1, t / 0.32);
      puff.mesh.scale.setScalar(puff.baseScale * grow);
      puff.mesh.material.opacity = 0.85 * Math.min(1, t / 0.12) * (1 - t) ** 1.3;
    }
  }
}
