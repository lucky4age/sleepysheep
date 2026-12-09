import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { SavedDecoration } from '../systems/saveSystem';
import {
  deriveDecorationSeed,
  getDecorationCatalogItem,
  getPlantGrowthSeconds,
  isDecorationType,
  isPlantDecorationType,
  isPlantEcologicallyActive,
  type DecorationType,
} from '../systems/progression';
import type { DioramaField } from './diorama';
import type { PropFactory } from './propFactory';

export interface PlacedDecorationHandle {
  readonly id: string;
  readonly type: DecorationType;
  readonly root: THREE.Group;
  readonly visual: THREE.Group;
  readonly hitMeshes: THREE.Object3D[];
  x: number;
  z: number;
  yaw: number;
  readonly footprintRadius: number;
  readonly seed: number;
  growthProgress: number;
  readonly removable: boolean;
}

export interface DecorationPreview {
  readonly group: THREE.Group;
  readonly type: DecorationType;
  setPosition(x: number, y: number, z: number): void;
  setValid(valid: boolean): void;
  dispose(): void;
}

interface InternalDecoration extends PlacedDecorationHandle {
  scaleSpring: Spring1D;
  liftSpring: Spring1D;
  charge: number;
  lifted: boolean;
  setGrowth?: (progress: number) => void;
  light?: THREE.PointLight;
  wick?: THREE.MeshStandardMaterial;
  glowDisc?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  blades?: THREE.Group;
  swayPivot?: THREE.Group;
  phase: number;
}

/**
 * 玩家摆放的功能装饰物管理器：
 * 负责 3D 高精模型构建、Tactile Snap 落位与拎起动画、夜间暖光联动及生态锚点导出。
 * 模型统一由共享的 {@link PropFactory} 创建与释放，避免重复几何体与材质。
 */
export class PastureDecorations {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly factory: PropFactory;
  private readonly items = new Map<string, InternalDecoration>();
  private phaseCounter = 0;

  constructor(
    field: DioramaField,
    factory: PropFactory,
    initial: ReadonlyArray<SavedDecoration> = [],
  ) {
    this.field = field;
    this.factory = factory;
    this.group.name = 'Player placed decorations';
    for (const saved of initial) {
      if (isDecorationType(saved.type)) {
        this.addDecoration(saved, false);
      }
    }
  }

  addDecoration(saved: SavedDecoration, animateDrop = true): PlacedDecorationHandle | null {
    if (!isDecorationType(saved.type)) return null;
    if (this.items.has(saved.id)) this.removeDecoration(saved.id);

    const catalog = getDecorationCatalogItem(saved.type);
    const seed = saved.seed && saved.seed > 0 ? Math.trunc(saved.seed) : deriveDecorationSeed(saved.id);
    const growthProgress = isPlantDecorationType(saved.type)
      ? THREE.MathUtils.clamp(saved.growthProgress ?? 1, 0, 1)
      : 1;
    const removable = saved.removable === false ? false : true;
    const built = this.factory.createProp(saved.type, { seed, growthProgress, isPreview: false });

    const root = new THREE.Group();
    root.name = `Decoration:${saved.type}:${saved.id}`;
    const y = this.field.getGroundHeight(saved.x, saved.z);
    root.position.set(saved.x, y, saved.z);
    root.rotation.y = saved.yaw;
    root.add(built.visual, built.hitBox);

    const scaleSpring = new Spring1D(animateDrop ? 0.45 : 1, TACTILE_SNAP_PRESETS.snappy);
    if (animateDrop) scaleSpring.setTarget(1);

    const liftSpring = new Spring1D(animateDrop ? 0.55 : 0, TACTILE_SNAP_PRESETS.snappy);
    if (animateDrop) liftSpring.setTarget(0);

    const entry: InternalDecoration = {
      id: saved.id,
      type: saved.type,
      root,
      visual: built.visual,
      hitMeshes: [built.hitBox],
      x: saved.x,
      z: saved.z,
      yaw: saved.yaw,
      footprintRadius: catalog.footprintRadius,
      seed,
      growthProgress,
      removable,
      scaleSpring,
      liftSpring,
      charge: 0,
      lifted: false,
      setGrowth: built.setGrowth,
      light: built.light,
      wick: built.wick,
      glowDisc: built.glowDisc,
      blades: built.blades,
      swayPivot: built.swayPivot,
      phase: (this.phaseCounter++) * 1.7 + 0.4,
    };

    this.group.add(root);
    this.items.set(saved.id, entry);
    return entry;
  }

  removeDecoration(id: string): SavedDecoration | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    this.items.delete(id);
    this.group.remove(entry.root);
    this.factory.disposeProp(entry.root);
    return {
      id: entry.id,
      type: entry.type,
      x: entry.x,
      z: entry.z,
      yaw: entry.yaw,
      seed: entry.seed,
      growthProgress: entry.growthProgress,
      removable: entry.removable,
    };
  }

  getById(id: string): PlacedDecorationHandle | undefined {
    return this.items.get(id);
  }

  getAll(): ReadonlyArray<PlacedDecorationHandle> {
    return Array.from(this.items.values());
  }

  getCount(): number {
    return this.items.size;
  }

  exportState(): SavedDecoration[] {
    return Array.from(this.items.values()).map((d) => ({
      id: d.id,
      type: d.type,
      x: Number(d.x.toFixed(3)),
      z: Number(d.z.toFixed(3)),
      yaw: Number(d.yaw.toFixed(3)),
      seed: d.seed,
      growthProgress: Number(d.growthProgress.toFixed(4)),
      removable: d.removable,
    }));
  }

  setDecorationMotion(id: string, options: { lifted?: boolean; charge?: number; bounceDrop?: boolean }): void {
    const entry = this.items.get(id);
    if (!entry) return;
    if (options.charge !== undefined) entry.charge = THREE.MathUtils.clamp(options.charge, 0, 1);
    if (options.lifted !== undefined) {
      entry.lifted = options.lifted;
      entry.liftSpring.setTarget(options.lifted ? 0.62 : 0);
      entry.scaleSpring.setTarget(options.lifted ? 1.06 : 1);
    }
    if (options.bounceDrop) {
      entry.scaleSpring.snapTo(0.88);
      entry.scaleSpring.setTarget(1);
      entry.liftSpring.setTarget(0);
    }
  }

  setDecorationPosition(id: string, x: number, z: number): void {
    const entry = this.items.get(id);
    if (!entry) return;
    entry.x = x;
    entry.z = z;
    entry.root.position.set(x, this.field.getGroundHeight(x, z), z);
  }

  createPreview(type: DecorationType): DecorationPreview {
    const catalog = getDecorationCatalogItem(type);
    const factory = this.factory;
    const group = new THREE.Group();
    group.name = `DecorationPreview:${type}`;
    const built = factory.createProp(type, { seed: 2026, growthProgress: 1, isPreview: true });
    group.add(built.visual);

    const ringGeo = new THREE.RingGeometry(
      Math.max(0.28, catalog.footprintRadius * 0.76),
      catalog.footprintRadius * 0.96,
      32,
    );
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x7ac766,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.04;
    ring.userData.skipAO = true;
    group.add(ring);

    return {
      group,
      type,
      setPosition(x: number, y: number, z: number) {
        group.position.set(x, y, z);
      },
      setValid(valid: boolean) {
        ringMat.color.setHex(valid ? 0x7ac766 : 0xe06b5c);
        built.visual.position.y = valid ? 0.04 : 0.16;
      },
      dispose() {
        group.removeFromParent();
        // 预览模型与薄环都由本实例持有，交给工厂统一释放非共享资源。
        factory.disposeProp(group);
      },
    };
  }

  getLanternSpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'warm_lantern' || d.type === 'stone_lantern') {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  getSakuraSpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'sakura_tree' && isPlantEcologicallyActive(d.type, d.growthProgress)) {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  getDaisySpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'flower_patch' && isPlantEcologicallyActive(d.type, d.growthProgress)) {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  /** 离线结算后按 id 同步植物生长进度（非植物无 setGrowth，自动忽略）。 */
  applyOfflineState(updated: ReadonlyArray<SavedDecoration>): void {
    for (const saved of updated) {
      const entry = this.items.get(saved.id);
      if (!entry) continue;
      entry.growthProgress = THREE.MathUtils.clamp(saved.growthProgress ?? entry.growthProgress, 0, 1);
      entry.setGrowth?.(entry.growthProgress);
    }
  }

  /** 调试：把所有植物装饰一次性设为指定生长进度。 */
  setAllPlantGrowth(progress: number): void {
    const value = THREE.MathUtils.clamp(progress, 0, 1);
    for (const entry of this.items.values()) {
      if (!isPlantDecorationType(entry.type)) continue;
      entry.growthProgress = value;
      entry.setGrowth?.(entry.growthProgress);
    }
  }

  /** 调试：让所有植物装饰按秒数推进生长（不写存档，由调用方决定落盘时机）。 */
  advancePlantGrowth(seconds: number): void {
    for (const entry of this.items.values()) {
      const growthSeconds = getPlantGrowthSeconds(entry.type);
      if (growthSeconds <= 0) continue;
      entry.growthProgress = Math.min(1, entry.growthProgress + seconds / growthSeconds);
      entry.setGrowth?.(entry.growthProgress);
    }
  }

  update(dt: number, elapsed: number, lampGlow: number): void {
    const glow = THREE.MathUtils.clamp(lampGlow, 0, 1);

    for (const entry of this.items.values()) {
      entry.scaleSpring.step(dt);
      entry.liftSpring.step(dt);

      // 植物实时生长：幼苗按各自周期平滑长到成熟。
      const growthSeconds = getPlantGrowthSeconds(entry.type);
      if (growthSeconds > 0 && entry.growthProgress < 1) {
        entry.growthProgress = Math.min(1, entry.growthProgress + dt / growthSeconds);
        entry.setGrowth?.(entry.growthProgress);
      }

      const s = entry.scaleSpring.value;
      const liftY = entry.liftSpring.value;
      let shakeX = 0;
      let shakeZ = 0;
      if (!entry.lifted && entry.charge > 0.02) {
        const amp = 0.028 * entry.charge;
        shakeX = Math.sin(elapsed * 42 + entry.phase) * amp;
        shakeZ = Math.cos(elapsed * 37 + entry.phase) * amp;
      }

      entry.visual.position.set(shakeX, liftY, shakeZ);
      entry.visual.scale.set(s, s, s);

      if (entry.blades) {
        entry.blades.rotation.z -= dt * (1.15 + 0.18 * Math.sin(elapsed * 0.6 + entry.phase));
      }
      if (entry.swayPivot) {
        entry.swayPivot.rotation.z = Math.sin(elapsed * 1.45 + entry.phase) * 0.032;
        entry.swayPivot.rotation.x = Math.cos(elapsed * 1.15 + entry.phase) * 0.02;
      }
      if (entry.light && entry.wick && entry.glowDisc) {
        const breath = 1 + 0.024 * Math.sin(elapsed * 1.85 + entry.phase);
        const eff = entry.lifted ? glow * 0.5 : glow;
        entry.wick.emissiveIntensity = eff * 3.1;
        entry.light.intensity = eff * breath * (entry.type === 'warm_lantern' ? 2.4 : 1.8);
        entry.light.visible = eff > 0.01;
        entry.glowDisc.visible = eff > 0.01 && !entry.lifted;
        entry.glowDisc.material.uniforms.uGlow.value = eff * breath;
      }
    }
  }

  dispose(): void {
    for (const entry of this.items.values()) {
      this.factory.disposeProp(entry.root);
    }
    this.items.clear();
    this.group.removeFromParent();
    this.group.clear();
  }
}
