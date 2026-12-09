import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { DioramaField } from './diorama';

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

function clayMat(color: number, roughness = 0.84, metalness = 0.04): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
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
 */
export class WorldEntries {
  readonly group = new THREE.Group();

  private readonly entries = new Map<WorldEntryId, EntryInstance>();
  private readonly notePivots: Array<{ pivot: THREE.Group; mat: THREE.MeshStandardMaterial; phase: number }> = [];
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private hoveredId: WorldEntryId | null = null;

  constructor(field: DioramaField, avoidSpots: ReadonlyArray<Spot> = []) {
    this.group.name = 'World diegetic entries';

    const boardSpot = findDryRoadsideSpot(field, 1.65, -0.58, avoidSpots);
    const cartSpot = findDryRoadsideSpot(field, 0.35, 1.42, [...avoidSpots, boardSpot]);

    this.buildWishBoard(field, boardSpot);
    this.buildGardenCart(field, cartSpot);
  }

  private keepGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.add(g);
    return g;
  }

  private keepMat<T extends THREE.Material>(m: T): T {
    this.materials.add(m);
    return m;
  }

  private buildWishBoard(field: DioramaField, spot: Spot): void {
    const root = new THREE.Group();
    root.name = 'Resident wish board';
    root.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
    root.rotation.y = -0.32;

    const visual = new THREE.Group();
    root.add(visual);

    const woodDark = this.keepMat(clayMat(0x7c573c, 0.86));
    const woodWarm = this.keepMat(clayMat(0xa57449, 0.82));
    const corkMat = this.keepMat(clayMat(0xd4b284, 0.92));
    const roofMat = this.keepMat(clayMat(0x8a5f42, 0.84));
    const stoneMat = this.keepMat(clayMat(0x9a9181, 0.94));
    const pinColors = [0xd96b5c, 0xe8b548, 0x73a88a];

    // 两根立柱 + 底部小圆石墩
    const postGeo = this.keepGeo(new THREE.CylinderGeometry(0.044, 0.052, 0.96, 10));
    const baseStoneGeo = this.keepGeo(new THREE.SphereGeometry(0.11, 10, 8));
    for (const sx of [-0.34, 0.34]) {
      const post = new THREE.Mesh(postGeo, woodDark);
      post.position.set(sx, 0.46, 0);
      post.castShadow = post.receiveShadow = true;
      visual.add(post);

      const stone = new THREE.Mesh(baseStoneGeo, stoneMat);
      stone.position.set(sx, 0.04, 0);
      stone.scale.set(1.05, 0.56, 0.92);
      stone.receiveShadow = true;
      visual.add(stone);
    }

    // 主木框与软木布告板
    const frame = new THREE.Mesh(this.keepGeo(new THREE.BoxGeometry(0.84, 0.56, 0.072)), woodWarm);
    frame.position.set(0, 0.66, 0);
    frame.castShadow = frame.receiveShadow = true;
    visual.add(frame);

    const cork = new THREE.Mesh(this.keepGeo(new THREE.BoxGeometry(0.74, 0.46, 0.08)), corkMat);
    cork.position.set(0, 0.66, 0.002);
    cork.receiveShadow = true;
    visual.add(cork);

    // 底部小搁板
    const ledge = new THREE.Mesh(this.keepGeo(new THREE.BoxGeometry(0.88, 0.045, 0.13)), woodDark);
    ledge.position.set(0, 0.375, 0.025);
    ledge.castShadow = ledge.receiveShadow = true;
    visual.add(ledge);

    // 双坡小木顶棚
    const slopeGeo = this.keepGeo(new THREE.BoxGeometry(0.98, 0.048, 0.28));
    const frontRoof = new THREE.Mesh(slopeGeo, roofMat);
    frontRoof.position.set(0, 1.01, 0.095);
    frontRoof.rotation.x = 0.42;
    frontRoof.castShadow = frontRoof.receiveShadow = true;
    visual.add(frontRoof);

    const backRoof = new THREE.Mesh(slopeGeo, roofMat);
    backRoof.position.set(0, 1.01, -0.095);
    backRoof.rotation.x = -0.42;
    backRoof.castShadow = backRoof.receiveShadow = true;
    visual.add(backRoof);

    const ridge = new THREE.Mesh(
      this.keepGeo(new THREE.CylinderGeometry(0.032, 0.032, 1.0, 8)).rotateZ(Math.PI / 2),
      woodDark,
    );
    ridge.position.set(0, 1.075, 0);
    ridge.castShadow = true;
    visual.add(ridge);

    // 3 张可动态开关、随风轻晃的居民心愿小纸条
    const noteGeo = this.keepGeo(new THREE.BoxGeometry(0.19, 0.22, 0.012));
    const pinGeo = this.keepGeo(new THREE.SphereGeometry(0.022, 8, 6));
    const lineGeo = this.keepGeo(new THREE.BoxGeometry(0.125, 0.014, 0.014));
    const inkMat = this.keepMat(clayMat(0x9d866b, 0.95));

    const noteOffsets: Array<[number, number, number]> = [
      [-0.22, 0.77, 0.08],
      [0.01, 0.79, -0.06],
      [0.23, 0.75, 0.05],
    ];
    noteOffsets.forEach(([nx, ny, tiltZ], idx) => {
      const pivot = new THREE.Group();
      pivot.position.set(nx, ny, 0.046);
      pivot.rotation.z = tiltZ;

      const noteMat = this.keepMat(clayMat(0xfff9eb, 0.88));
      const paper = new THREE.Mesh(noteGeo, noteMat);
      paper.position.set(0, -0.105, 0);
      paper.castShadow = true;
      pivot.add(paper);

      // 纸条上的两道手写小横线
      for (const ly of [-0.085, -0.135]) {
        const line = new THREE.Mesh(lineGeo, inkMat);
        line.position.set(0, ly, 0.002);
        pivot.add(line);
      }

      const pin = new THREE.Mesh(pinGeo, this.keepMat(clayMat(pinColors[idx % pinColors.length], 0.55)));
      pin.position.set(0, -0.015, 0.01);
      pivot.add(pin);

      visual.add(pivot);
      this.notePivots.push({ pivot, mat: noteMat, phase: idx * 2.1 + 0.5 });
    });

    // 透明碰撞盒让点击更轻松跟手
    const hitBox = new THREE.Mesh(
      this.keepGeo(new THREE.BoxGeometry(1.06, 1.18, 0.52)),
      this.keepMat(new THREE.MeshBasicMaterial({ visible: false })),
    );
    hitBox.position.set(0, 0.58, 0.04);
    hitBox.userData.skipAO = true;
    root.add(hitBox);

    this.group.add(root);
    this.entries.set('wish_board', {
      id: 'wish_board',
      root,
      visual,
      spot,
      hitMeshes: [hitBox],
      scaleSpring: new Spring1D(1, TACTILE_SNAP_PRESETS.snappy),
    });
  }

  private buildGardenCart(field: DioramaField, spot: Spot): void {
    const root = new THREE.Group();
    root.name = 'Gardening wheelbarrow cart';
    root.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
    root.rotation.y = 0.55;

    const visual = new THREE.Group();
    root.add(visual);

    const woodLight = this.keepMat(clayMat(0xc49562, 0.84));
    const woodDark = this.keepMat(clayMat(0x885f3c, 0.86));
    const brassMat = this.keepMat(clayMat(0xd0a254, 0.45, 0.45));
    const terraMat = this.keepMat(clayMat(0xc7744c, 0.85));
    const soilMat = this.keepMat(clayMat(0x5b4433, 0.96));
    const leafMat = this.keepMat(clayMat(0x639848, 0.82));
    const sakuraMat = this.keepMat(clayMat(0xf1a9bc, 0.84));
    const daisyMat = this.keepMat(clayMat(0xf7dc6f, 0.8));

    // 斜壁木车斗
    const bed = new THREE.Mesh(this.keepGeo(new THREE.BoxGeometry(0.64, 0.24, 0.44)), woodLight);
    bed.position.set(-0.02, 0.34, 0);
    bed.castShadow = bed.receiveShadow = true;
    visual.add(bed);

    const soil = new THREE.Mesh(this.keepGeo(new THREE.BoxGeometry(0.56, 0.07, 0.36)), soilMat);
    soil.position.set(-0.02, 0.44, 0);
    visual.add(soil);

    // 两侧木推把
    const handleGeo = this.keepGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.98, 8).rotateZ(Math.PI / 2));
    for (const sz of [-0.17, 0.17]) {
      const handle = new THREE.Mesh(handleGeo, woodDark);
      handle.position.set(-0.08, 0.25, sz);
      handle.rotation.z = -0.06;
      handle.castShadow = true;
      visual.add(handle);
    }

    // 前轮（轮圈 + 轴帽）
    const wheelRim = new THREE.Mesh(
      this.keepGeo(new THREE.TorusGeometry(0.16, 0.032, 8, 18)),
      woodDark,
    );
    wheelRim.position.set(0.36, 0.19, 0);
    wheelRim.castShadow = true;
    visual.add(wheelRim);

    const wheelHub = new THREE.Mesh(
      this.keepGeo(new THREE.CylinderGeometry(0.045, 0.045, 0.09, 10).rotateX(Math.PI / 2)),
      brassMat,
    );
    wheelHub.position.set(0.36, 0.19, 0);
    visual.add(wheelHub);

    const spokeGeo = this.keepGeo(new THREE.BoxGeometry(0.28, 0.022, 0.02));
    for (let i = 0; i < 3; i++) {
      const spoke = new THREE.Mesh(spokeGeo, woodLight);
      spoke.position.set(0.36, 0.19, 0);
      spoke.rotation.z = (i * Math.PI) / 3;
      visual.add(spoke);
    }

    // 后支撑木脚
    const legGeo = this.keepGeo(new THREE.CylinderGeometry(0.025, 0.022, 0.24, 8));
    for (const sz of [-0.16, 0.16]) {
      const leg = new THREE.Mesh(legGeo, woodDark);
      leg.position.set(-0.26, 0.12, sz);
      leg.castShadow = true;
      visual.add(leg);
    }

    // 车斗内的陶盆 + 樱花小苗
    const pot = new THREE.Mesh(this.keepGeo(new THREE.CylinderGeometry(0.11, 0.08, 0.16, 12)), terraMat);
    pot.position.set(-0.14, 0.51, -0.04);
    pot.castShadow = true;
    visual.add(pot);

    const stem = new THREE.Mesh(this.keepGeo(new THREE.CylinderGeometry(0.018, 0.024, 0.24, 7)), woodDark);
    stem.position.set(-0.14, 0.66, -0.04);
    visual.add(stem);

    const blossomGeo = this.keepGeo(new THREE.SphereGeometry(0.1, 10, 8));
    for (const [bx, by, bz, s] of [
      [-0.14, 0.81, -0.04, 1.05],
      [-0.22, 0.76, 0.01, 0.78],
      [-0.07, 0.77, -0.08, 0.82],
    ]) {
      const puff = new THREE.Mesh(blossomGeo, sakuraMat);
      puff.position.set(bx, by, bz);
      puff.scale.setScalar(s);
      puff.castShadow = true;
      visual.add(puff);
    }

    // 车斗前侧嫩绿小灌木与两朵小雏菊
    const bushGeo = this.keepGeo(new THREE.SphereGeometry(0.085, 10, 8));
    for (const [gx, gy, gz, s] of [
      [0.12, 0.52, 0.06, 1.0],
      [0.18, 0.50, -0.05, 0.86],
      [0.05, 0.50, 0.09, 0.82],
    ]) {
      const bush = new THREE.Mesh(bushGeo, leafMat);
      bush.position.set(gx, gy, gz);
      bush.scale.setScalar(s);
      bush.castShadow = true;
      visual.add(bush);
    }
    const budGeo = this.keepGeo(new THREE.SphereGeometry(0.036, 8, 6));
    for (const [dx, dy, dz] of [
      [0.14, 0.60, 0.07],
      [0.20, 0.57, -0.04],
    ]) {
      const bud = new THREE.Mesh(budGeo, daisyMat);
      bud.position.set(dx, dy, dz);
      visual.add(bud);
    }

    // 透明碰撞盒
    const hitBox = new THREE.Mesh(
      this.keepGeo(new THREE.BoxGeometry(1.14, 0.92, 0.68)),
      this.keepMat(new THREE.MeshBasicMaterial({ visible: false })),
    );
    hitBox.position.set(0.02, 0.45, 0);
    hitBox.userData.skipAO = true;
    root.add(hitBox);

    this.group.add(root);
    this.entries.set('garden_cart', {
      id: 'garden_cart',
      root,
      visual,
      spot,
      hitMeshes: [hitBox],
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
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.group.removeFromParent();
    this.group.clear();
    this.entries.clear();
  }
}
