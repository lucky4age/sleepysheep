import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { DioramaField } from './diorama';
import type { PropFactory } from './propFactory';

export type WorldEntryId = 'wish_board' | 'garden_cart';

interface Spot {
  x: number;
  z: number;
}

function findDryRoadsideSpot(
  field: DioramaField,
  x0: number,
  z0: number,
  avoid: ReadonlyArray<Spot> = [],
): Spot {
  let best: Spot | undefined;
  let bestScore = Infinity;
  for (let i = -14; i <= 14; i++) {
    for (let j = -14; j <= 14; j++) {
      const x = x0 + i * 0.09;
      const z = z0 + j * 0.09;
      const path = field.getPathDistance(x, z);
      if (path < 0.56 || path > 1.18) continue;
      if (field.getStreamDistance(x, z) <= 1.25) continue;
      if (!field.isInsideFullIsland(x, z, 1.5)) continue;
      let tooClose = false;
      for (const other of avoid) {
        if (Math.hypot(x - other.x, z - other.z) < 1.15) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const cost = Math.hypot(x - x0, z - z0) + 1.4 * Math.abs(path - 0.78);
      if (cost < bestScore) {
        bestScore = cost;
        best = { x, z };
      }
    }
  }
  return best ?? { x: x0, z: z0 };
}

interface EntryInstance {
  id: WorldEntryId;
  root: THREE.Group;
  visual: THREE.Group;
  spot: Spot;
  hitMeshes: THREE.Object3D[];
  scaleSpring: Spring1D;
}

/**
 * 世界实景入口（Diegetic Entries）：
 * 1. 泥土小路旁的「居民心愿小木看板」（有心愿时钉上随风轻晃的小纸条）
 * 2. 草甸路边的「园艺小推车」（盛着陶盆、嫩苗与小铲子，点击取用功能装饰）
 * 模型统一由共享的 {@link PropFactory} 构建与释放。
 */
export class WorldEntries {
  readonly group = new THREE.Group();

  private readonly factory: PropFactory;
  private readonly entries = new Map<WorldEntryId, EntryInstance>();
  private readonly notePivots: Array<{ pivot: THREE.Group; mat: THREE.MeshStandardMaterial; phase: number }> = [];
  private hoveredId: WorldEntryId | null = null;

  constructor(field: DioramaField, factory: PropFactory, avoidSpots: ReadonlyArray<Spot> = []) {
    this.factory = factory;
    this.group.name = 'World diegetic entries';

    // 1 阶完整大草甸下边缘小路旁：心愿看板与园艺小推车稳稳落在草甸南侧路边
    const boardSpot = findDryRoadsideSpot(field, 4.6, 2.25, avoidSpots);
    const cartSpot = findDryRoadsideSpot(field, 1.8, 2.35, [...avoidSpots, boardSpot]);

    this.buildWishBoard(field, boardSpot);
    this.buildGardenCart(field, cartSpot);
  }

  private buildWishBoard(field: DioramaField, spot: Spot): void {
    const root = new THREE.Group();
    root.name = 'Resident wish board';
    root.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
    root.rotation.y = -0.32;

    const built = this.factory.createWishBoard();
    root.add(built.visual, built.hitBox);
    this.notePivots.push(...(built.notePivots ?? []));

    this.group.add(root);
    this.entries.set('wish_board', {
      id: 'wish_board',
      root,
      visual: built.visual,
      spot,
      hitMeshes: [built.hitBox],
      scaleSpring: new Spring1D(1, TACTILE_SNAP_PRESETS.snappy),
    });
  }

  private buildGardenCart(field: DioramaField, spot: Spot): void {
    const root = new THREE.Group();
    root.name = 'Gardening wheelbarrow cart';
    root.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
    root.rotation.y = 0.55;

    const built = this.factory.createGardenCart();
    root.add(built.visual, built.hitBox);

    this.group.add(root);
    this.entries.set('garden_cart', {
      id: 'garden_cart',
      root,
      visual: built.visual,
      spot,
      hitMeshes: [built.hitBox],
      scaleSpring: new Spring1D(1, TACTILE_SNAP_PRESETS.snappy),
    });
  }

  getHitTargets(): Array<{ id: WorldEntryId; meshes: THREE.Object3D[] }> {
    return Array.from(this.entries.values()).map((entry) => ({
      id: entry.id,
      meshes: entry.hitMeshes,
    }));
  }

  getSpot(id: WorldEntryId): Spot {
    return this.entries.get(id)?.spot ?? { x: 0, z: 0 };
  }

  setWishNoteTints(tints: ReadonlyArray<string>): void {
    for (let i = 0; i < this.notePivots.length; i++) {
      const note = this.notePivots[i];
      const tint = tints[i];
      note.pivot.visible = Boolean(tint);
      if (tint) note.mat.color.set(tint);
    }
  }

  setHovered(id: WorldEntryId | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    for (const entry of this.entries.values()) {
      entry.scaleSpring.setTarget(entry.id === id ? 1.055 : 1);
    }
  }

  triggerTapBounce(id: WorldEntryId): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.scaleSpring.snapTo(0.92);
    entry.scaleSpring.setTarget(this.hoveredId === id ? 1.055 : 1);
  }

  update(dt: number, elapsed: number): void {
    // 纸条随微风轻柔摆动
    for (const note of this.notePivots) {
      if (!note.pivot.visible) continue;
      note.pivot.rotation.x = -0.06 + Math.sin(elapsed * 2.15 + note.phase) * 0.085
        + Math.sin(elapsed * 3.7 + note.phase * 1.4) * 0.025;
    }

    for (const entry of this.entries.values()) {
      entry.scaleSpring.step(dt);
      const s = entry.scaleSpring.value;
      entry.visual.scale.set(s, s, s);
    }
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      this.factory.disposeProp(entry.root);
    }
    this.group.removeFromParent();
    this.group.clear();
    this.entries.clear();
    this.notePivots.length = 0;
  }
}
