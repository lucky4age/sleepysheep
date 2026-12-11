import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { ObstacleShape } from '../core/obstacles';
import type { SavedDecoration } from '../systems/saveSystem';
import {
  deriveDecorationSeed,
  getDecorationCatalogItem,
  getPlantGrowthSeconds,
  getWorldEntityFootprintRadius,
  isDecorationType,
  isPlantDecorationType,
  isPlantEcologicallyActive,
  isWorldEntityType,
  type PropAssetType,
  type WorldEntityType,
} from '../systems/progression';
import type { DioramaField } from './diorama';
import { mulberry32, type BuiltProp, type PropFactory } from './propFactory';
import { SoftClayGizmo } from '../interaction/gizmo';

export interface PlacedDecorationHandle {
  readonly id: string;
  readonly type: WorldEntityType;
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
  readonly toolbarHeight: number;
  readonly isVisible: boolean;
}

export interface DecorationPreview {
  readonly group: THREE.Group;
  readonly type: PropAssetType;
  setPosition(x: number, y: number, z: number): void;
  setValid(valid: boolean): void;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}

interface InternalDecoration extends PlacedDecorationHandle {
  isVisible: boolean;
  scaleSpring: Spring1D;
  liftSpring: Spring1D;
  yawSpring: Spring1D;
  charge: number;
  lifted: boolean;
  setGrowth?: (progress: number) => void;
  light?: THREE.PointLight;
  wick?: THREE.MeshStandardMaterial;
  glowDisc?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  blades?: THREE.Group;
  swayPivot?: THREE.Group;
  bellPivot?: THREE.Group;
  bellWaveMat?: THREE.ShaderMaterial;
  bellRingElapsed: number;
  notePivots?: Array<{ pivot: THREE.Group; mat: THREE.MeshStandardMaterial; phase: number }>;
  phase: number;
}

export function getWorldEntityCollider(
  type: WorldEntityType,
  x: number,
  z: number,
  yaw: number,
): ObstacleShape {
  switch (type) {
    case 'sakura_tree':
    case 'green_tree':
      return { kind: 'circle', x, z, radius: 0.24 };
    case 'warm_lantern':
      return { kind: 'circle', x, z, radius: 0.14 };
    case 'pasture_bell':
      return { kind: 'circle', x, z, radius: 0.16 };
    case 'stone_lantern':
      return { kind: 'circle', x, z, radius: 0.20 };
    case 'river_stone':
      return { kind: 'circle', x, z, radius: 0.28 };
    case 'windmill':
      return { kind: 'circle', x, z, radius: 0.44 };
    case 'wish_board':
      return { kind: 'box', x, z, halfW: 0.42, halfD: 0.14, yaw };
    case 'garden_cart':
      return { kind: 'box', x, z, halfW: 0.44, halfD: 0.22, yaw };
    case 'flower_patch':
      return { kind: 'circle', x, z, radius: 0.22 };
  }
}

/** 物件摆放时用于检查海岸线/小路/小溪的紧凑底座半径（不再用大树冠半径把路边位置锁死）。 */
export function getWorldEntityGroundMarginRadius(type: WorldEntityType): number {
  switch (type) {
    case 'warm_lantern':
      return 0.14;
    case 'pasture_bell':
      return 0.16;
    case 'stone_lantern':
      return 0.18;
    case 'wish_board':
      return 0.18;
    case 'garden_cart':
      return 0.24;
    case 'flower_patch':
      return 0.22;
    case 'river_stone':
      return 0.28;
    case 'sakura_tree':
    case 'green_tree':
      return 0.30;
    case 'windmill':
      return 0.46;
  }
}

function getToolbarHeight(type: WorldEntityType): number {
  switch (type) {
    case 'sakura_tree':
    case 'green_tree':
      return 2.15;
    case 'windmill':
      return 2.15;
    case 'warm_lantern':
      return 1.72;
    case 'wish_board':
      return 1.45;
    case 'pasture_bell':
      return 1.22;
    case 'stone_lantern':
      return 1.18;
    case 'garden_cart':
      return 1.12;
    case 'flower_patch':
      return 0.68;
    case 'river_stone':
      return 0.58;
  }
}

function findRoadsideSpot(
  field: DioramaField,
  x0: number,
  z0: number,
  avoid: ReadonlyArray<{ x: number; z: number }>,
  minDist = 1.05,
): { x: number; z: number } {
  let best: { x: number; z: number } | undefined;
  let bestScore = Infinity;
  for (let i = -24; i <= 24; i++) {
    for (let j = -24; j <= 24; j++) {
      const x = x0 + i * 0.12;
      const z = z0 + j * 0.12;
      const path = field.getPathDistance(x, z);
      if (path < 0.54 || path > 1.05) continue;
      if (field.getStreamDistance(x, z) <= 1.15) continue;
      if (!field.isInsideFullIsland(x, z, 1.25)) continue;
      if (avoid.some((o) => Math.hypot(x - o.x, z - o.z) < minDist)) continue;
      const cost = Math.hypot(x - x0, z - z0) + 1.6 * Math.abs(path - 0.72);
      if (cost < bestScore) {
        bestScore = cost;
        best = { x, z };
      }
    }
  }
  return best ?? { x: x0, z: z0 };
}

/**
 * 生成初始牧场的完整原生可动实体清单（Step 2.3b）：
 * - 居民心愿木看板、园艺小推车（removable: false，可移动/转向）
 * - 3 盏鹅颈铁艺路灯、9 棵樱花树、9 棵田园绿树、16 簇雏菊花丛、8 块手雕青苔河石（全部可移动/转向/收回）
 * - 所有坐标严格遵循 field.isInPlaceableZone 统一安全区规则，绝不落入羽化白边。
 */
export function createDefaultWorldProps(field: DioramaField): SavedDecoration[] {
  const rng = mulberry32(0x23b51a9);
  const list: SavedDecoration[] = [];
  const occupied: Array<{ x: number; z: number; r: number }> = [];

  const pushProp = (
    id: string,
    type: WorldEntityType,
    x: number,
    z: number,
    yaw: number,
    removable = true,
  ) => {
    const r = getWorldEntityFootprintRadius(type);
    list.push({
      id,
      type,
      x: Number(x.toFixed(3)),
      z: Number(z.toFixed(3)),
      yaw: Number(yaw.toFixed(3)),
      seed: deriveDecorationSeed(id),
      growthProgress: 1,
      removable,
    });
    occupied.push({ x, z, r });
  };

  // 1. 1 阶下边缘路旁核心实景入口（不可收回，但支持自由搬家与转向）
  const boardSpot = findRoadsideSpot(field, 4.6, 2.25, occupied, 1.2);
  pushProp('native-wish-board', 'wish_board', boardSpot.x, boardSpot.z, -0.28, false);

  const cartSpot = findRoadsideSpot(field, 1.8, 2.35, occupied, 1.35);
  pushProp('native-garden-cart', 'garden_cart', cartSpot.x, cartSpot.z, 0.48, false);

  // 2. 3 盏原生鹅颈铁艺路灯（1 阶下边缘、3 阶西北桥头、东北村口）
  const lanternAnchors: Array<[string, number, number, number]> = [
    ['native-lantern-meadow', 3.2, 2.3, 2.45],
    ['native-lantern-west', -6.4, 1.15, -0.48],
    ['native-lantern-ne', 10.4, -2.4, 1.32],
  ];
  for (const [id, x0, z0, yaw] of lanternAnchors) {
    const spot = findRoadsideSpot(field, x0, z0, occupied, 1.15);
    pushProp(id, 'warm_lantern', spot.x, spot.z, yaw, true);
  }

  const isClear = (x: number, z: number, radius: number, allowWheat = false) => {
    if (!field.isInPlaceableZone(x, z, { radius, allowWheat, useFullIsland: true })) return false;
    for (const o of occupied) {
      if (Math.hypot(x - o.x, z - o.z) < (o.r + radius) * 0.92) return false;
    }
    return true;
  };

  // 3. 西岸北部樱花林（全部聚集在北部樱花丘陵，南部留出整片开阔阳光草坪空地）+ 中央北坡樱花树
  const sakuraAnchors: Array<[number, number]> = [
    [-6.8, -4.4], [-8.4, -6.2], [-9.4, -3.2], [-10.8, -5.4],
    [-11.8, -2.4], [-13.0, -6.2], [-13.6, -3.6], [-15.2, -4.8],
    [-15.8, -2.0], [-14.0, -1.4],
    [0.4, -5.4],
  ];
  sakuraAnchors.forEach(([ax, az], idx) => {
    const x = ax + (rng() - 0.5) * 0.25;
    const z = az + (rng() - 0.5) * 0.25;
    if (isClear(x, z, 1.05)) {
      const id = ax < -4.2 ? `native-sakura-n${idx + 1}` : `native-sakura-${idx + 1}`;
      pushProp(id, 'sakura_tree', x, z, rng() * Math.PI * 2, true);
    }
  });

  // 4. 各区原生田园大绿树（1 阶北坡、2 阶中南/东南谷地边缘、3 阶仅在北林入口点缀 1 棵，南部全留空地）
  const greenAnchors: Array<[number, number]> = [
    [4.0, -5.6], [6.0, -4.6], [2.0, -5.6], [7.2, -2.8],
    [9.0, 3.2], [8.0, 7.0], [2.2, 7.2], [-1.0, 5.8],
    [-7.4, -1.8],
  ];
  greenAnchors.forEach(([ax, az], idx) => {
    const x = ax + (rng() - 0.5) * 0.25;
    const z = az + (rng() - 0.5) * 0.25;
    if (isClear(x, z, 1.05)) {
      pushProp(`native-green-${idx + 1}`, 'green_tree', x, z, rng() * Math.PI * 2, true);
    }
  });

  // 5. 原生鹅黄雏菊花丛（分布在 1 阶大草甸、2 阶东南谷地与 3 阶西北丘陵）
  const daisyZones: Array<{ cx: number; cz: number; rx: number; rz: number; count: number }> = [
    { cx: 2.4, cz: -2.2, rx: 4.4, rz: 3.4, count: 8 },     // 1 阶中央大草甸
    { cx: 3.6, cz: 4.8, rx: 5.2, rz: 3.2, count: 5 },      // 2 阶中南与东南谷地
    { cx: -11.4, cz: -3.4, rx: 5.2, rz: 3.0, count: 6 },   // 3 阶北部樱花林下（南部留空）
  ];
  let daisySeq = 1;
  for (const zone of daisyZones) {
    let added = 0;
    for (let attempt = 0; added < zone.count && attempt < 240; attempt++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng());
      const x = zone.cx + Math.cos(a) * zone.rx * d;
      const z = zone.cz + Math.sin(a) * zone.rz * d;
      if (!isClear(x, z, 0.72)) continue;
      pushProp(`native-daisy-${daisySeq++}`, 'flower_patch', x, z, rng() * Math.PI * 2, true);
      added++;
    }
  }

  // 6. 手雕青苔河石（点缀草坡与路边）
  const stoneAnchors: Array<[number, number]> = [
    [0.2, 0.8], [5.4, 1.0], [5.2, -3.6], [1.2, -3.8],
    [8.2, 5.2], [2.4, 6.2], [-0.8, 4.8],
    [-6.8, -0.6], [-12.2, -0.8],
  ];
  stoneAnchors.forEach(([ax, az], idx) => {
    const x = ax + (rng() - 0.5) * 0.35;
    const z = az + (rng() - 0.5) * 0.35;
    if (isClear(x, z, 0.52)) {
      pushProp(`native-stone-${idx + 1}`, 'river_stone', x, z, rng() * Math.PI * 2, true);
    }
  });

  // 牧场小木铃铛为 2 阶推车解锁道具：1 阶草甸保持纯净，2 阶起由玩家购置摆在心仪草坡/院落。
  return list;
}

/**
 * 全场景统一实体管理器（Step 2.3b）：
 * 管理所有原生与玩家摆放的可动物件（樱花树、绿树、雏菊、河石、路灯、石灯、风车、心愿看板、园艺推车），
 * 负责 Tactile Snap 落位/拎起/平滑 45° 旋转、植物实时生长、阶段显隐、夜间灯光与生态锚点导出。
 */
export class PastureDecorations {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly factory: PropFactory;
  private readonly items = new Map<string, InternalDecoration>();
  private wishNoteTints: string[] = [];
  private phaseCounter = 0;

  constructor(
    field: DioramaField,
    factory: PropFactory,
    initial: ReadonlyArray<SavedDecoration> = [],
  ) {
    this.field = field;
    this.factory = factory;
    this.group.name = 'Unified pasture props';
    for (const saved of initial) {
      if (!isWorldEntityType(saved.type)) continue;
      let px = saved.x;
      let pz = saved.z;
      const inBounds = this.field.isInPlaceableZone(px, pz, {
        radius: 0.35,
        allowWheat: false,
        useFullIsland: true,
      });
      if (!inBounds) {
        // 地形收拢兼容：旧存档中落在岛外的物件沿指向岛内方向温和收回岛内安全区。
        let pulled = false;
        for (let step = 1; step <= 24; step++) {
          const t = step / 24;
          const cx = THREE.MathUtils.lerp(px, 3.0, t);
          const cz = THREE.MathUtils.lerp(pz, 1.5, t);
          if (this.field.isInPlaceableZone(cx, cz, { radius: 0.45, allowWheat: false, useFullIsland: true })) {
            px = cx;
            pz = cz;
            pulled = true;
            break;
          }
        }
        if (!pulled && saved.id.startsWith('native-')) continue;
      }
      this.addDecoration({ ...saved, x: px, z: pz }, false);
    }
  }

  addDecoration(saved: SavedDecoration, animateDrop = true): PlacedDecorationHandle | null {
    if (!isWorldEntityType(saved.type)) return null;
    if (this.items.has(saved.id)) this.removeDecoration(saved.id);

    const type: WorldEntityType = saved.type;
    const seed = saved.seed && saved.seed > 0 ? Math.trunc(saved.seed) : deriveDecorationSeed(saved.id);
    const growthProgress = isPlantDecorationType(type)
      ? THREE.MathUtils.clamp(saved.growthProgress ?? 1, 0, 1)
      : 1;
    const removable = type === 'wish_board' || type === 'garden_cart'
      ? false
      : saved.removable === false ? false : true;

    let built: BuiltProp;
    if (type === 'wish_board') {
      built = this.factory.createWishBoard();
    } else if (type === 'garden_cart') {
      built = this.factory.createGardenCart();
    } else {
      built = this.factory.createProp(type, { seed, growthProgress, isPreview: false });
    }

    const root = new THREE.Group();
    root.name = `WorldProp:${type}:${saved.id}`;
    const y = this.field.getGroundHeight(saved.x, saved.z);
    root.position.set(saved.x, y, saved.z);
    root.rotation.y = saved.yaw;
    root.add(built.visual, built.hitBox);

    const scaleSpring = new Spring1D(animateDrop ? 0.45 : 1, TACTILE_SNAP_PRESETS.snappy);
    if (animateDrop) scaleSpring.setTarget(1);

    const liftSpring = new Spring1D(animateDrop ? 0.55 : 0, TACTILE_SNAP_PRESETS.snappy);
    if (animateDrop) liftSpring.setTarget(0);

    const yawSpring = new Spring1D(saved.yaw, TACTILE_SNAP_PRESETS.snappy);

    const stageVis = this.field.getStageMask(saved.x, saved.z);
    const isVisible = stageVis > 0.14;
    root.visible = isVisible;

    const hitMeshes: THREE.Object3D[] = [];
    built.hitBox.traverse((obj) => {
      if (obj instanceof THREE.Mesh) hitMeshes.push(obj);
    });
    if (hitMeshes.length === 0) hitMeshes.push(built.hitBox);

    const entry: InternalDecoration = {
      id: saved.id,
      type,
      root,
      visual: built.visual,
      hitMeshes,
      x: saved.x,
      z: saved.z,
      yaw: saved.yaw,
      footprintRadius: getWorldEntityFootprintRadius(type),
      seed,
      growthProgress,
      removable,
      toolbarHeight: getToolbarHeight(type),
      isVisible,
      scaleSpring,
      liftSpring,
      yawSpring,
      charge: 0,
      lifted: false,
      setGrowth: built.setGrowth,
      light: built.light,
      wick: built.wick,
      glowDisc: built.glowDisc,
      blades: built.blades,
      swayPivot: built.swayPivot,
      bellPivot: built.bellPivot,
      bellWaveMat: built.bellWaveMat,
      bellRingElapsed: 99,
      notePivots: built.notePivots,
      phase: (this.phaseCounter++) * 1.7 + 0.4,
    };

    if (entry.type === 'wish_board' && entry.notePivots) {
      this.applyNoteTints(entry.notePivots);
    }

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

  getBellHandles(): PlacedDecorationHandle[] {
    return this.getAll().filter((entry) => entry.type === 'pasture_bell');
  }

  ringBell(id: string): { x: number; z: number } | null {
    const entry = this.items.get(id);
    if (!entry || entry.type !== 'pasture_bell') return null;
    entry.bellRingElapsed = 0;
    if (entry.bellPivot) entry.bellPivot.rotation.z = 0;
    if (entry.bellWaveMat) entry.bellWaveMat.uniforms.uProgress.value = 0;
    entry.scaleSpring.snapTo(0.94);
    entry.scaleSpring.setTarget(entry.lifted ? 1.06 : 1);
    return { x: entry.x, z: entry.z };
  }

  /** 仅返回当前阶段可见的实体（用于射线拾取，避免点到雾里的未开放物件）。 */
  getVisibleAll(): ReadonlyArray<PlacedDecorationHandle> {
    const out: PlacedDecorationHandle[] = [];
    for (const d of this.items.values()) {
      if (d.isVisible) out.push(d);
    }
    return out;
  }

  /**
   * 导出当前可见实体的精准碰撞体（扁长看板/推车用带旋转角的 OBB，细树干/灯柱用紧贴圆形），
   * 供小羊丝滑贴边绕行，消除空气墙。花丛柔软可踩踏，直接跳过。
   */
  getSolidObstacles(): ObstacleShape[] {
    const out: ObstacleShape[] = [];
    for (const d of this.getVisibleAll()) {
      switch (d.type) {
        case 'sakura_tree':
        case 'green_tree':
          out.push({ kind: 'circle', x: d.x, z: d.z, radius: 0.17 });
          break;
        case 'warm_lantern':
          out.push({ kind: 'circle', x: d.x, z: d.z, radius: 0.11 });
          break;
        case 'stone_lantern':
          out.push({ kind: 'circle', x: d.x, z: d.z, radius: 0.18 });
          break;
        case 'pasture_bell':
          out.push(getWorldEntityCollider(d.type, d.x, d.z, d.yaw));
          break;
        case 'river_stone':
          out.push({ kind: 'circle', x: d.x, z: d.z, radius: 0.28 });
          break;
        case 'windmill':
          out.push({ kind: 'circle', x: d.x, z: d.z, radius: 0.42 });
          break;
        case 'wish_board':
          out.push({ kind: 'box', x: d.x, z: d.z, halfW: 0.42, halfD: 0.13, yaw: d.yaw });
          break;
        case 'garden_cart':
          out.push({ kind: 'box', x: d.x, z: d.z, halfW: 0.44, halfD: 0.22, yaw: d.yaw });
          break;
        case 'flower_patch':
          break;
      }
    }
    return out;
  }

  /** 统计玩家可用于扩张判定的装饰物数量（排除不可收回的看板与推车，并可按需仅计玩家或全场景）。 */
  getCount(): number {
    let count = 0;
    for (const d of this.items.values()) {
      if (d.removable && d.isVisible) count += 1;
    }
    return count;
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

  /** 触发平滑弹簧旋转（如 +45° / -45°），返回更新后的目标朝向。 */
  rotateDecoration(id: string, deltaRad: number): number | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    entry.yaw += deltaRad;
    entry.yawSpring.setTarget(entry.yaw);
    // 伴随一丝极轻柔的 Tactile Snap 弹性点按回弹
    entry.scaleSpring.snapTo(0.95);
    entry.scaleSpring.setTarget(1);
    return entry.yaw;
  }

  /** 自由转向模式：将物件平滑转向任意目标角度（自动按最短弧差过渡，避免跨 ±π 绕一整圈）。 */
  setDecorationYaw(id: string, targetYaw: number): number | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    const delta = Math.atan2(Math.sin(targetYaw - entry.yaw), Math.cos(targetYaw - entry.yaw));
    entry.yaw += delta;
    entry.yawSpring.setTarget(entry.yaw);
    return entry.yaw;
  }

  triggerTapBounce(id: string): void {
    const entry = this.items.get(id);
    if (!entry) return;
    entry.scaleSpring.snapTo(0.93);
    entry.scaleSpring.setTarget(1);
  }

  setWishNoteTints(tints: ReadonlyArray<string>): void {
    this.wishNoteTints = [...tints];
    for (const entry of this.items.values()) {
      if (entry.type === 'wish_board' && entry.notePivots) {
        this.applyNoteTints(entry.notePivots);
      }
    }
  }

  private applyNoteTints(
    pivots: ReadonlyArray<{ pivot: THREE.Group; mat: THREE.MeshStandardMaterial; phase: number }>,
  ): void {
    for (let i = 0; i < pivots.length; i++) {
      const note = pivots[i];
      const tint = this.wishNoteTints[i];
      note.pivot.visible = Boolean(tint);
      if (tint) note.mat.color.set(tint);
    }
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

  createPreview(type: PropAssetType): DecorationPreview {
    const catalog = getDecorationCatalogItem(type);
    const factory = this.factory;
    const group = new THREE.Group();
    group.name = `DecorationPreview:${type}`;
    const built = factory.createProp(type, { seed: 2026, growthProgress: 1, isPreview: true });
    group.add(built.visual);

    const gizmo = new SoftClayGizmo(catalog.footprintRadius, 'valid');
    group.add(gizmo.group);

    return {
      group,
      type,
      setPosition(x: number, y: number, z: number) {
        group.position.set(x, y, z);
      },
      setValid(valid: boolean) {
        gizmo.setMode(valid ? 'valid' : 'invalid');
        built.visual.position.y = valid ? 0.04 : 0.16;
      },
      update(dt: number, elapsed: number) {
        gizmo.update(dt, elapsed);
      },
      dispose() {
        group.removeFromParent();
        gizmo.dispose();
        factory.disposeProp(group);
      },
    };
  }

  getLanternSpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if ((d.type === 'warm_lantern' || d.type === 'stone_lantern') && d.isVisible) {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  getSakuraSpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'sakura_tree' && d.isVisible && isPlantEcologicallyActive(d.type, d.growthProgress)) {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  /** 导出所有当前可见且已开花的樱花树冠位置，供落樱花瓣粒子动态追踪。 */
  getSakuraCanopies(): Array<{ x: number; y: number; z: number; r: number }> {
    const out: Array<{ x: number; y: number; z: number; r: number }> = [];
    for (const d of this.items.values()) {
      if (d.type !== 'sakura_tree' || !d.isVisible || !isPlantEcologicallyActive(d.type, d.growthProgress)) continue;
      const y = this.field.getGroundHeight(d.x, d.z) + 1.35 * (0.6 + 0.4 * d.growthProgress);
      out.push({ x: d.x, y, z: d.z, r: 0.65 * (0.65 + 0.35 * d.growthProgress) });
    }
    return out;
  }

  getDaisySpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'flower_patch' && d.isVisible && isPlantEcologicallyActive(d.type, d.growthProgress)) {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  getTreeBases(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'sakura_tree' || d.type === 'green_tree') {
        out.push({ x: d.x, z: d.z });
      }
    }
    return out;
  }

  applyOfflineState(updated: ReadonlyArray<SavedDecoration>): void {
    for (const saved of updated) {
      const entry = this.items.get(saved.id);
      if (!entry) continue;
      entry.growthProgress = THREE.MathUtils.clamp(saved.growthProgress ?? entry.growthProgress, 0, 1);
      entry.setGrowth?.(entry.growthProgress);
    }
  }

  setAllPlantGrowth(progress: number): void {
    const value = THREE.MathUtils.clamp(progress, 0, 1);
    for (const entry of this.items.values()) {
      if (!isPlantDecorationType(entry.type)) continue;
      entry.growthProgress = value;
      entry.setGrowth?.(entry.growthProgress);
    }
  }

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
      const stageVis = this.field.getStageMask(entry.x, entry.z);
      const visible = entry.lifted || stageVis > 0.14;
      entry.isVisible = visible;
      entry.root.visible = visible;

      const growthSeconds = getPlantGrowthSeconds(entry.type);
      if (growthSeconds > 0 && entry.growthProgress < 1) {
        entry.growthProgress = Math.min(1, entry.growthProgress + dt / growthSeconds);
        entry.setGrowth?.(entry.growthProgress);
      }

      entry.scaleSpring.step(dt);
      entry.liftSpring.step(dt);
      entry.yawSpring.step(dt);
      entry.root.rotation.y = entry.yawSpring.value;

      if (entry.bellPivot && entry.bellRingElapsed < 1.8) {
        const t = Math.min(1.8, entry.bellRingElapsed + dt);
        entry.bellRingElapsed = t;
        entry.bellPivot.rotation.z = t < 1.8 ? Math.sin(t * 18) * Math.exp(-t * 2.6) * 0.48 : 0;
        if (entry.bellWaveMat) entry.bellWaveMat.uniforms.uProgress.value = Math.min(1, t / 1.35);
      }

      if (!visible) {
        if (entry.light) entry.light.visible = false;
        if (entry.glowDisc) entry.glowDisc.visible = false;
        continue;
      }

      const stageScale = entry.lifted ? 1 : THREE.MathUtils.smoothstep(stageVis, 0.14, 0.55);
      const s = Math.max(0.01, entry.scaleSpring.value * stageScale);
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
        entry.swayPivot.rotation.z = Math.sin(elapsed * 1.45 + entry.phase) * 0.024;
        entry.swayPivot.rotation.x = Math.cos(elapsed * 1.15 + entry.phase) * 0.015;
      }
      if (entry.notePivots) {
        for (const note of entry.notePivots) {
          if (!note.pivot.visible) continue;
          note.pivot.rotation.x = -0.06 + Math.sin(elapsed * 2.15 + note.phase) * 0.085
            + Math.sin(elapsed * 3.7 + note.phase * 1.4) * 0.025;
        }
      }
      if (entry.light && entry.wick && entry.glowDisc) {
        const breath = 1 + 0.024 * Math.sin(elapsed * 1.85 + entry.phase);
        const eff = (entry.lifted ? glow * 0.5 : glow) * stageScale;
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

export { isDecorationType };
