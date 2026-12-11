import * as THREE from 'three';
import type { DioramaField } from '../world/diorama';
import type { SheepDebugPath, SheepDriveGoal } from '../entities/sheepAI';

export interface PathDebugSource {
  field: DioramaField;
  getBridgeSurfaceHeight: (x: number, z: number) => number | null;
  getPaths: () => ReadonlyArray<SheepDebugPath>;
}

const GOAL_COLORS: Record<SheepDriveGoal, number> = {
  hydrate: 0x3fa9f5,   // 喝水：清澈蓝
  meal: 0x58c468,      // 吃草：嫩草绿
  rest: 0x9b7ede,      // 休息：静谧紫
  bell: 0xf2b84b,      // 摇铃：暖金
  socialize: 0xf28ca8, // 社交：蜜桃粉
  inspect: 0xf59f6b,   // 围观：暖橘
  none: 0xe6dac4,      // 自由散步：米白
};

const LINE_HEIGHT_OFFSET = 0.18;

/**
 * 调试台专用：实时绘制小羊当前的 A* 行动折线、拐点与终点圆环。
 * 平时默认关闭（0 HUD / 0 开销）；开启时所有半透明图元均遵守 skipAO 铁律。
 */
export class PathDebugOverlay {
  readonly group = new THREE.Group();

  private enabled = false;
  private readonly lineGeometries: THREE.BufferGeometry[] = [];
  private readonly materials = new Map<string, THREE.Material>();
  private readonly markerRingGeo = new THREE.RingGeometry(0.11, 0.17, 20);
  private readonly waypointDotGeo = new THREE.CircleGeometry(0.055, 10);

  constructor(private readonly source: PathDebugSource) {
    this.group.name = 'Sheep path debug overlay';
    this.group.visible = false;
    this.markerRingGeo.rotateX(-Math.PI / 2);
    this.waypointDotGeo.rotateX(-Math.PI / 2);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.group.visible = enabled;
    if (!enabled) this.clearDynamic();
    else this.update();
  }

  update(): void {
    if (!this.enabled) return;
    this.clearDynamic();

    const paths = this.source.getPaths();
    const hasSelected = paths.some(item => item.selected);

    for (const item of paths) {
      if (item.points.length < 2) continue;
      const color = GOAL_COLORS[item.goal] ?? GOAL_COLORS.none;
      const opacity = !hasSelected || item.selected ? 0.94 : 0.38;

      const vertices: number[] = [];
      for (const pt of item.points) {
        const y = this.sampleHeight(pt.x, pt.z) + LINE_HEIGHT_OFFSET;
        vertices.push(pt.x, y, pt.z);
      }

      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      this.lineGeometries.push(lineGeo);

      const line = new THREE.Line(lineGeo, this.getLineMaterial(color, opacity));
      line.userData.skipAO = true;
      line.renderOrder = item.selected ? 24 : 22;
      this.group.add(line);

      const markerMat = this.getMeshMaterial(color, opacity);
      // 中间拐点小圆点
      for (let i = 1; i < item.points.length - 1; i++) {
        const pt = item.points[i];
        const dot = new THREE.Mesh(this.waypointDotGeo, markerMat);
        dot.position.set(pt.x, this.sampleHeight(pt.x, pt.z) + LINE_HEIGHT_OFFSET, pt.z);
        dot.userData.skipAO = true;
        dot.renderOrder = item.selected ? 25 : 23;
        this.group.add(dot);
      }

      // 终点目标靶环
      const end = item.points[item.points.length - 1];
      const ring = new THREE.Mesh(this.markerRingGeo, markerMat);
      ring.position.set(end.x, this.sampleHeight(end.x, end.z) + LINE_HEIGHT_OFFSET, end.z);
      if (item.selected) ring.scale.setScalar(1.22);
      ring.userData.skipAO = true;
      ring.renderOrder = item.selected ? 25 : 23;
      this.group.add(ring);
    }
  }

  dispose(): void {
    this.clearDynamic();
    this.markerRingGeo.dispose();
    this.waypointDotGeo.dispose();
    for (const mat of this.materials.values()) mat.dispose();
    this.materials.clear();
  }

  private sampleHeight(x: number, z: number): number {
    const bridgeY = this.source.getBridgeSurfaceHeight(x, z);
    if (bridgeY !== null) return bridgeY;
    return Math.max(this.source.field.getGroundHeight(x, z), this.source.field.waterLevel);
  }

  private getLineMaterial(color: number, opacity: number): THREE.LineBasicMaterial {
    const key = `line:${color}:${opacity.toFixed(2)}`;
    const existing = this.materials.get(key) as THREE.LineBasicMaterial | undefined;
    if (existing) return existing;
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.materials.set(key, mat);
    return mat;
  }

  private getMeshMaterial(color: number, opacity: number): THREE.MeshBasicMaterial {
    const key = `mesh:${color}:${opacity.toFixed(2)}`;
    const existing = this.materials.get(key) as THREE.MeshBasicMaterial | undefined;
    if (existing) return existing;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.materials.set(key, mat);
    return mat;
  }

  private clearDynamic(): void {
    this.group.clear();
    for (const geo of this.lineGeometries) geo.dispose();
    this.lineGeometries.length = 0;
  }
}
