import * as THREE from 'three';
import { Spring1D, Spring2D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { SheepAgent, SheepFlock } from '../entities/sheepAI';
import type { SheepPoseInput } from '../entities/sheepMesh';
import type { WoolBallSystem } from '../entities/woolBall';
import type { BiomeType, DioramaField } from '../world/diorama';
import { SoftClayGizmo } from './gizmo';

export interface PasturePointerOptions {
  domElement: HTMLElement;
  camera: THREE.Camera;
  scene?: THREE.Scene;
  field: DioramaField;
  flock: SheepFlock;
  woolBalls: WoolBallSystem;
  onSelectAgent?: (agent: SheepAgent | null) => void;
  onSheepLand?: (x: number, z: number, biome: BiomeType) => void;
  onGroundTap?: (x: number, z: number, biome: BiomeType) => void;
  /** 世界实景入口（心愿木看板 / 园艺小推车）射线检测与交互钩子 */
  hitWorldEntry?: (ray: THREE.Raycaster) => string | null;
  onHoverWorldEntry?: (id: string | null) => void;
  onTapWorldEntry?: (id: string) => void;
  /** 外部交互控制器（如装饰物摆放与拎起搬家）的解耦钩子 */
  isExternalBusy?: () => boolean;
  tryExternalPointerDown?: (event: PointerEvent, ray: THREE.Raycaster) => boolean;
  hasExternalHover?: (ray: THREE.Raycaster) => boolean;
  /** 桥面高度查询；返回非空表示该点位于木桥上，拎起小羊时会稳稳浮在桥板上。 */
  getBridgeSurfaceHeight?: (x: number, z: number) => number | null;
  /** 实体硬障碍圆（树干 / 石头 / 看板 / 推车 / 桥栏），用于小羊落点与安全推离。 */
  getSolidObstacles?: () => ReadonlyArray<{ x: number; z: number; radius: number }>;
}

interface Motion {
  agent: SheepAgent;
  squash: Spring1D;
  lift: Spring1D;
}

interface Stroke extends Motion {
  mode: 'charging' | 'lifted' | 'petting';
  id: number;
  started: number;
  charge: number;
  lastX: number;
  lastY: number;
  distance: number;
  puffDistance: number;
  frameDistance: number;
  frameDx: number;
  follow: Spring2D;
  groundY: number;
  offsetX: number;
  offsetZ: number;
  rubPoint: THREE.Vector3;
}

type Gesture = Stroke | { mode: 'sweep'; id: number };
interface Transition extends Motion {
  mode: 'dropping' | 'reacting' | 'petting-burst';
  remaining: number;
  puffTimer?: number;
}

const PICK_RADIUS = 0.36;
const HOLD_SECONDS = 0.5;
const SHEEP_DROP_MARGIN = 0.42;
const clamp = THREE.MathUtils.clamp;

export class PasturePointerController {
  private active: Gesture | null = null;
  private liftGizmo: SoftClayGizmo | null = null;
  private liftRawInside = true;
  private emptyTap: { id: number; startX: number; startY: number } | null = null;
  private entryTap: { id: number; entryId: string; startX: number; startY: number } | null = null;
  private readonly settling = new Map<SheepAgent, Transition>();
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private readonly point = new THREE.Vector3();
  private readonly hitPoint = new THREE.Vector3();
  private readonly backPoint = new THREE.Vector3();
  private readonly events = new AbortController();

  constructor(private readonly options: PasturePointerOptions) {
    const { domElement } = options;
    const listener = { signal: this.events.signal };
    domElement.addEventListener('pointerdown', this.down, listener);
    domElement.addEventListener('pointermove', this.move, listener);
    domElement.addEventListener('pointerup', this.up, listener);
    domElement.addEventListener('pointercancel', this.cancel, listener);
    domElement.addEventListener('lostpointercapture', this.cancel, listener);
    domElement.addEventListener('pointerleave', () => {
      if (!this.active) domElement.style.cursor = '';
    }, listener);
    window.addEventListener('blur', () => this.finish(true), listener);
  }

  private aim(event: PointerEvent): void {
    const { domElement, camera } = this.options;
    const rect = domElement.getBoundingClientRect();
    this.ndc.set(2 * (event.clientX - rect.left) / rect.width - 1,
      1 - 2 * (event.clientY - rect.top) / rect.height);
    camera.updateWorldMatrix(true, false);
    this.ray.setFromCamera(this.ndc, camera);
  }

  private hit(): SheepAgent | 'wool' | null {
    const { woolBalls, flock } = this.options;
    if (woolBalls.hasCollectableAtRay(this.ray, PICK_RADIUS)) return 'wool';
    let nearest: SheepAgent | null = null;
    let distance = Infinity;
    for (const agent of flock.agents) {
      const first = this.ray.intersectObjects(agent.mesh.hitMeshes, false)[0];
      if (first && first.distance < distance) {
        distance = first.distance;
        nearest = agent;
        this.hitPoint.copy(first.point);
      }
    }
    return nearest;
  }

  canStartOrbit(event: PointerEvent): boolean {
    if (event.button !== 0) return true;
    if (!event.isPrimary || this.active || this.options.isExternalBusy?.()) return false;
    this.aim(event);
    const hasEntry = Boolean(this.options.hitWorldEntry?.(this.ray));
    const hasExternal = Boolean(this.options.hasExternalHover?.(this.ray));
    const empty = this.hit() === null && !hasEntry && !hasExternal;
    if (empty) this.options.onSelectAgent?.(null);
    return empty;
  }

  /** 由头顶工具条触发：播放一段清晰欢快的撸毛享受反馈。 */
  petAgent(agent: SheepAgent): void {
    if (this.active && this.active.mode !== 'sweep' && this.active.agent === agent) return;
    const previous = this.settling.get(agent);
    this.settling.delete(agent);
    agent.externalControl = true;
    const squash = previous?.squash ?? new Spring1D(agent.mesh.bodyGroup.scale.y);
    const lift = previous?.lift ?? new Spring1D(agent.mesh.bodyGroup.position.y);
    squash.snapTo(0.84);
    squash.setTarget(1);
    lift.setTarget(0);
    const back = this.back(agent);
    agent.mesh.setRubPointWorld(back, 0.85);
    this.options.woolBalls.emitPetPuff(back, 5);
    this.settling.set(agent, {
      agent,
      squash,
      lift,
      mode: 'petting-burst',
      remaining: 1.25,
      puffTimer: 0.34,
    });
  }

  /** 由头顶工具条触发：剪下满毛羊毛并爆出蓬松毛球。 */
  shearAgent(agent: SheepAgent, threshold = 0.85): boolean {
    if (agent.woolGrowth < threshold) return false;
    const previous = this.settling.get(agent);
    this.settling.delete(agent);
    agent.externalControl = true;
    const origin = this.back(agent);
    agent.woolGrowth = 0.08;
    agent.mesh.setWoolGrowth(0.08);
    this.options.woolBalls.spawnBurst(
      origin,
      3 + Math.floor(Math.random() * 3),
      agent.woolColor,
    );
    this.options.woolBalls.emitPetPuff(origin, 8);
    const squash = previous?.squash ?? new Spring1D(agent.mesh.bodyGroup.scale.y);
    const lift = previous?.lift ?? new Spring1D(agent.mesh.bodyGroup.position.y);
    squash.snapTo(0.82);
    squash.setTarget(1);
    lift.snapTo(0.12);
    lift.setTarget(0);
    this.settling.set(agent, {
      agent,
      squash,
      lift,
      mode: 'reacting',
      remaining: 0.75,
    });
    this.options.onSelectAgent?.(null);
    return true;
  }

  private readonly down = (event: PointerEvent): void => {
    if (event.button !== 0 || !event.isPrimary || this.active || event.defaultPrevented) return;
    if (this.options.isExternalBusy?.()) return;
    this.aim(event);
    const hit = this.hit();
    if (!hit) {
      const entryId = this.options.hitWorldEntry?.(this.ray) ?? null;
      if (entryId) {
        this.options.onSelectAgent?.(null);
        this.entryTap = { id: event.pointerId, entryId, startX: event.clientX, startY: event.clientY };
        event.preventDefault();
        return;
      }
      if (this.options.tryExternalPointerDown?.(event, this.ray)) {
        this.options.onSelectAgent?.(null);
        return;
      }
      this.options.onSelectAgent?.(null);
      this.emptyTap = { id: event.pointerId, startX: event.clientX, startY: event.clientY };
      return;
    }
    this.emptyTap = null;
    const { domElement, woolBalls } = this.options;
    if (hit === 'wool') {
      this.options.onSelectAgent?.(null);
      woolBalls.tryCollectByPointer(this.ray, PICK_RADIUS);
      this.active = { id: event.pointerId, mode: 'sweep' };
    } else {
      const previous = this.settling.get(hit);
      this.settling.delete(hit);
      hit.externalControl = true;
      const groundY = hit.mesh.root.position.y;
      this.plane.constant = -groundY;
      const anchor = this.ray.ray.intersectPlane(this.plane, this.point);
      const lift = previous?.lift ?? new Spring1D(hit.mesh.bodyGroup.position.y);
      lift.setTarget(0);
      this.active = {
        agent: hit, mode: 'charging', id: event.pointerId, started: event.timeStamp,
        charge: 0, lastX: event.clientX, lastY: event.clientY, distance: 0,
        puffDistance: 0, frameDistance: 0, frameDx: 0, groundY,
        offsetX: anchor ? hit.x - anchor.x : 0, offsetZ: anchor ? hit.z - anchor.z : 0,
        rubPoint: this.hitPoint.clone(),
        follow: new Spring2D(hit.x, hit.z, TACTILE_SNAP_PRESETS.smooth),
        lift, squash: previous?.squash ?? new Spring1D(hit.mesh.bodyGroup.scale.y),
      };
    }
    domElement.style.cursor = 'pointer';
    domElement.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  private readonly move = (event: PointerEvent): void => {
    if (this.entryTap && this.entryTap.id === event.pointerId) {
      if (Math.hypot(event.clientX - this.entryTap.startX, event.clientY - this.entryTap.startY) > 10) {
        this.entryTap = null;
      }
    }
    if (this.emptyTap && this.emptyTap.id === event.pointerId) {
      if (Math.hypot(event.clientX - this.emptyTap.startX, event.clientY - this.emptyTap.startY) > 8) {
        this.emptyTap = null;
      }
    }
    const gesture = this.active;
    if (gesture && gesture.id !== event.pointerId) return;
    if (!gesture && (event.buttons !== 0 || !event.isPrimary)) return;
    if (!gesture && this.options.isExternalBusy?.()) return;
    this.aim(event);
    if (!gesture) {
      const hit = this.hit();
      if (hit === 'wool') this.options.woolBalls.tryCollectByPointer(this.ray, PICK_RADIUS);
      const entryId = hit ? null : (this.options.hitWorldEntry?.(this.ray) ?? null);
      this.options.onHoverWorldEntry?.(entryId);
      const externalHover = !hit && !entryId && Boolean(this.options.hasExternalHover?.(this.ray));
      this.options.domElement.style.cursor = (hit || entryId || externalHover) ? 'pointer' : '';
    } else if (!(event.buttons & 1)) {
      this.finish(true);
    } else if (gesture.mode === 'sweep') {
      this.options.woolBalls.tryCollectByPointer(this.ray, PICK_RADIUS);
    } else {
      this.track(gesture, event);
    }
  };

  private track(s: Stroke, event: PointerEvent): void {
    const dx = event.clientX - s.lastX;
    const delta = Math.hypot(dx, event.clientY - s.lastY);
    s.lastX = event.clientX;
    s.lastY = event.clientY;
    s.distance += delta;
    s.frameDistance += delta;
    s.frameDx += dx;
    if (s.mode === 'charging') {
      this.charge(s, (event.timeStamp - s.started) / 1000);
      if (s.mode === 'charging' && s.distance >= 10) {
        // 轻滑纯粹作为快捷撸毛，不误触发剪毛；剪毛由头顶工具条触发。
        s.mode = 'petting';
        s.puffDistance = 0;
        this.options.onSelectAgent?.(null);
        s.agent.mesh.setRubPointWorld(s.rubPoint, 0.85);
        this.options.woolBalls.emitPetPuff(s.rubPoint, 3);
      }
    }
    if (s.mode === 'lifted') {
      this.plane.constant = -s.groundY;
      if (this.ray.ray.intersectPlane(this.plane, this.point)) {
        const x = this.point.x + s.offsetX, z = this.point.z + s.offsetZ;
        this.liftRawInside = this.isValidSheepDrop(x, z);
        const safe = this.clampToPasture(x, z, s.agent.x, s.agent.z);
        s.follow.setTarget(safe.x, safe.z);
      }
    } else if (s.mode === 'petting') {
      const liveHit = this.ray.intersectObjects(s.agent.mesh.hitMeshes, false)[0];
      if (liveHit) s.rubPoint.copy(liveHit.point);
      s.agent.mesh.setRubPointWorld(s.rubPoint, 0.88);
      const wool = this.options.woolBalls;
      const strokeLength = 26;
      s.puffDistance += delta;
      while (s.puffDistance >= strokeLength) {
        wool.emitPetPuff(s.rubPoint, 3);
        s.puffDistance -= strokeLength;
      }
    }
  }

  private charge(s: Stroke, seconds: number): void {
    s.charge = Math.max(s.charge, seconds);
    if (s.charge < HOLD_SECONDS) return;
    s.mode = 'lifted';
    s.lift.setTarget(0.95);
    this.liftRawInside = true;
    this.showLiftGizmo(s.agent.x, s.agent.z);
    this.options.onSelectAgent?.(null);
    this.options.domElement.style.cursor = 'grabbing';
  }

  /** 优先取桥面高度，否则回落到地形高度。 */
  private getGroundOrBridgeY(x: number, z: number): number {
    return this.options.getBridgeSurfaceHeight?.(x, z) ?? this.options.field.getGroundHeight(x, z);
  }

  /** 小羊落点是否安全：桥面永远合法；其余需在牧场安全区内且不与实体硬障碍重叠。 */
  private isValidSheepDrop(x: number, z: number): boolean {
    const bridge = this.options.getBridgeSurfaceHeight;
    if (bridge && bridge(x, z) !== null) return true;
    if (!this.options.field.isInsidePasture(x, z, SHEEP_DROP_MARGIN)) return false;
    const obstacles = this.options.getSolidObstacles?.();
    if (obstacles) {
      for (const o of obstacles) {
        if (Math.hypot(x - o.x, z - o.z) < o.radius + 0.32) return false;
      }
    }
    return true;
  }

  private showLiftGizmo(x: number, z: number): void {
    const scene = this.options.scene;
    if (!scene) return;
    this.clearLiftGizmo();
    const gizmo = new SoftClayGizmo(0.56, 'valid');
    const y = this.getGroundOrBridgeY(x, z);
    gizmo.setPosition(x, y, z);
    gizmo.setMode('valid');
    scene.add(gizmo.group);
    this.liftGizmo = gizmo;
  }

  private clearLiftGizmo(): void {
    if (!this.liftGizmo) return;
    this.options.scene?.remove(this.liftGizmo.group);
    this.liftGizmo.dispose();
    this.liftGizmo = null;
  }

  private back(agent: SheepAgent): THREE.Vector3 {
    this.backPoint.set(0, 0.23, 0);
    return agent.mesh.woolGroup.localToWorld(this.backPoint);
  }

  private clampToPasture(x: number, z: number, fallbackX: number, fallbackZ: number): { x: number; z: number } {
    const { field } = this.options;
    const bridge = this.options.getBridgeSurfaceHeight;
    // 桥面永远是可安全落脚的合法面，不做边界回拉。
    if (bridge && bridge(x, z) !== null) return { x, z };

    // 先把落点沿远离硬障碍方向柔和推到最近合法空地，绝不把小羊卡进树干或石头。
    let px = x;
    let pz = z;
    const obstacles = this.options.getSolidObstacles?.();
    if (obstacles && obstacles.length > 0) {
      for (let pass = 0; pass < 2; pass++) {
        for (const o of obstacles) {
          const dx = px - o.x;
          const dz = pz - o.z;
          const min = o.radius + 0.34;
          const d = Math.hypot(dx, dz);
          if (d >= min) continue;
          if (d > 1e-4) {
            px = o.x + (dx / d) * min;
            pz = o.z + (dz / d) * min;
          } else {
            px = o.x + min;
            pz = o.z;
          }
        }
      }
      if (bridge && bridge(px, pz) !== null) return { x: px, z: pz };
    }

    if (field.isInsidePasture(px, pz, SHEEP_DROP_MARGIN)) return { x: px, z: pz };
    const anchorX = field.isInsidePasture(fallbackX, fallbackZ, SHEEP_DROP_MARGIN) ? fallbackX : 2.4;
    const anchorZ = field.isInsidePasture(fallbackX, fallbackZ, SHEEP_DROP_MARGIN) ? fallbackZ : -2.4;
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) * 0.5;
      const mx = THREE.MathUtils.lerp(anchorX, px, mid);
      const mz = THREE.MathUtils.lerp(anchorZ, pz, mid);
      if (field.isInsidePasture(mx, mz, SHEEP_DROP_MARGIN)) lo = mid;
      else hi = mid;
    }
    return {
      x: THREE.MathUtils.lerp(anchorX, px, lo),
      z: THREE.MathUtils.lerp(anchorZ, pz, lo),
    };
  }

  private readonly up = (event: PointerEvent): void => {
    const entry = this.entryTap;
    if (entry && entry.id === event.pointerId && event.button === 0) {
      this.entryTap = null;
      if (Math.hypot(event.clientX - entry.startX, event.clientY - entry.startY) <= 10) {
        this.options.onTapWorldEntry?.(entry.entryId);
      }
      return;
    }
    const tap = this.emptyTap;
    if (tap && tap.id === event.pointerId && event.button === 0) {
      this.emptyTap = null;
      if (Math.hypot(event.clientX - tap.startX, event.clientY - tap.startY) <= 8) {
        this.aim(event);
        this.plane.constant = -0.18;
        if (this.ray.ray.intersectPlane(this.plane, this.point)) {
          const { x, z } = this.point;
          const biome = this.options.field.getBiomeAt(x, z);
          if (biome !== 'outside') {
            this.options.onGroundTap?.(x, z, biome);
          }
        }
      }
    }
    const s = this.active;
    if (!s || s.id !== event.pointerId || event.button !== 0) return;
    this.aim(event);
    if (s.mode !== 'sweep') this.track(s, event);
    this.finish(false);
    if (event.pointerType !== 'touch' && this.hit()) this.options.domElement.style.cursor = 'pointer';
  };

  private readonly cancel = (event: PointerEvent): void => {
    if (this.entryTap?.id === event.pointerId) this.entryTap = null;
    if (this.emptyTap?.id === event.pointerId) this.emptyTap = null;
    if (this.active?.id === event.pointerId) this.finish(true);
  };

  private finish(cancelled: boolean): void {
    const s = this.active;
    if (!s) return;
    this.active = null;
    this.clearLiftGizmo();
    const { domElement, flock, woolBalls } = this.options;
    if (domElement.hasPointerCapture(s.id)) domElement.releasePointerCapture(s.id);
    domElement.style.cursor = '';
    if (s.mode === 'sweep') return;
    if (s.mode === 'lifted' || (cancelled && s.lift.value > 0.015)) {
      s.lift.setTarget(0);
      this.settling.set(s.agent, { ...s, mode: 'dropping', remaining: 0 });
    } else if (cancelled) {
      flock.releaseExternalControl(s.agent);
    } else {
      const tap = s.mode === 'charging';
      if (tap) {
        s.squash.snapTo(0.88);
        s.agent.mesh.setRubPointWorld(s.rubPoint, 0.72);
        woolBalls.emitPetPuff(s.rubPoint, 3);
        this.options.onSelectAgent?.(s.agent);
      }
      s.squash.setTarget(1);
      this.settling.set(s.agent, { ...s, mode: 'reacting', remaining: tap ? 0.55 : 0.85 });
    }
  }

  update(dt: number, elapsed: number): void {
    const s = this.active;
    if (s && s.mode !== 'sweep') this.updateStroke(s, dt, elapsed);
    for (const [agent, transition] of this.settling) {
      const dropping = transition.mode === 'dropping';
      const petBurst = transition.mode === 'petting-burst';
      if (petBurst) {
        const knead = Math.sin(elapsed * 12) * 0.08;
        transition.squash.setTarget(0.92 + knead);
        agent.mesh.setRubPointWorld(this.back(agent), 0.78);
        if (transition.puffTimer !== undefined) {
          transition.puffTimer -= dt;
          if (transition.puffTimer <= 0 && transition.remaining > 0.25) {
            this.options.woolBalls.emitPetPuff(this.back(agent), 4);
            transition.puffTimer = 0.36;
          }
        }
        this.pose(transition, dt, elapsed, {
          expression: 'happy',
          headPitch: -0.25,
          headRoll: Math.sin(elapsed * 9) * 0.22,
          woolTremble: 0.9,
          earBounce: 1.5,
          tailWag: 2.4,
        });
      } else {
        this.pose(transition, dt, elapsed, dropping
          ? { expression: 'surprised', inAirKick: 1, earBounce: 0.45, tailWag: 0.85 }
          : { expression: 'happy', headPitch: -0.14, woolTremble: 0.45, earBounce: 0.9, tailWag: 2.0 });
      }
      transition.remaining -= dt;
      if (dropping ? transition.lift.value > 0.015 : transition.remaining > 0) continue;
      transition.lift.snapTo(0);
      if (dropping) {
        this.options.onSheepLand?.(agent.x, agent.z, this.options.field.getBiomeAt(agent.x, agent.z));
      }
      this.options.flock.releaseExternalControl(agent,
        dropping ? { squashOnLand: 0.85, idleSeconds: 1.3 } : { idleSeconds: 1.2 });
      this.settling.delete(agent);
    }
  }

  private updateStroke(s: Stroke, dt: number, elapsed: number): void {
    if (s.mode === 'charging') this.charge(s, (performance.now() - s.started) / 1000);
    if (s.mode === 'charging') {
      const p = clamp(s.charge / HOLD_SECONDS, 0, 1);
      s.squash.setTarget(1 - 0.08 * p);
      this.pose(s, dt, elapsed, { woolTremble: 0.25 + 0.75 * p, earBounce: 0.25 + 0.45 * p,
        headPitch: -0.06 * p, expression: p > 0.2 ? 'surprised' : 'normal' });
    } else if (s.mode === 'lifted') {
      s.follow.step(dt);
      const a = s.agent;
      const safe = this.clampToPasture(s.follow.x, s.follow.y, a.x, a.z);
      a.x = safe.x;
      a.z = safe.z;
      const groundY = this.getGroundOrBridgeY(a.x, a.z);
      a.mesh.root.position.set(a.x, groundY, a.z);
      if (this.liftGizmo) {
        this.liftGizmo.setPosition(a.x, groundY, a.z);
        this.liftGizmo.setMode(this.liftRawInside ? 'valid' : 'invalid');
        this.liftGizmo.update(dt, elapsed);
      }
      s.squash.setTarget(1.06);
      this.pose(s, dt, elapsed, { inAirKick: 1, earBounce: 0.45, tailWag: 0.85, expression: 'surprised' });
    } else {
      const speed = clamp(s.frameDistance / (380 * Math.max(dt, 0.001)), 0, 1);
      const knead = Math.sin(elapsed * 14) * (0.04 + 0.05 * speed);
      s.squash.setTarget(0.91 - 0.07 * speed + knead);
      this.pose(s, dt, elapsed, {
        expression: 'happy',
        headPitch: -0.24 - 0.08 * speed,
        headRoll: clamp(s.frameDx * 0.018, -0.26, 0.26) + Math.sin(elapsed * 8) * 0.09,
        woolTremble: 0.65 + 0.35 * speed,
        earBounce: 1.0 + 0.8 * speed,
        tailWag: 1.6 + 1.0 * speed,
      });
    }
    s.frameDistance = 0;
    s.frameDx = 0;
  }

  private pose(s: Motion, dt: number, elapsed: number, overrides: Partial<SheepPoseInput>): void {
    s.agent.mesh.applyPose({ dt, elapsed, walkCycle: 0, walkSpeed: 0, headPitch: 0,
      headYaw: 0, headRoll: 0, squashY: s.squash.step(dt), liftHeight: Math.max(0, s.lift.step(dt)),
      inAirKick: 0, woolTremble: 0, earBounce: 0, tailWag: 0, expression: 'normal', ...overrides });
  }

  dispose(): void {
    this.clearLiftGizmo();
    this.events.abort();
    this.finish(true);
    for (const agent of this.settling.keys()) this.options.flock.releaseExternalControl(agent);
    this.settling.clear();
    this.options.domElement.style.cursor = '';
  }
}
