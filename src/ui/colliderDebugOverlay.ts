import * as THREE from 'three';
import {
  SHEEP_CAPSULE_ADULT,
  SHEEP_CAPSULE_LAMB,
  type ObstacleShape,
} from '../core/obstacles';
import type { DioramaField } from '../world/diorama';

export interface ColliderDebugSheep {
  x: number;
  z: number;
  yaw: number;
  lifeStage: 'lamb' | 'adult';
}

export interface ColliderDebugBridge {
  ready: boolean;
  east: { x: number; z: number };
  center: { x: number; z: number };
  west: { x: number; z: number };
}

export interface ColliderDebugSource {
  field: DioramaField;
  getBridgeSurfaceHeight: (x: number, z: number) => number | null;
  getSolidObstacles: () => ReadonlyArray<ObstacleShape>;
  getFlowerObstacles: () => ReadonlyArray<ObstacleShape>;
  getBridgeRailObstacles: () => ReadonlyArray<ObstacleShape>;
  getBridgeWaypoints: () => ColliderDebugBridge;
  getSheep: () => ReadonlyArray<ColliderDebugSheep>;
}

const CIRCLE_SEGMENTS = 24;

function pushLine(
  arr: number[],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): void {
  arr.push(x0, y0, z0, x1, y1, z1);
}

function pushCircle(
  arr: number[],
  cx: number,
  y: number,
  cz: number,
  radius: number,
  height = 0,
): void {
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const a0 = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    const a1 = ((i + 1) / CIRCLE_SEGMENTS) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;
    pushLine(arr, x0, y, z0, x1, y, z1);
    if (height > 0.01) {
      pushLine(arr, x0, y + height, z0, x1, y + height, z1);
      if (i % 6 === 0) {
        pushLine(arr, x0, y, z0, x0, y + height, z0);
      }
    }
  }
}

function pushObb(
  arr: number[],
  cx: number,
  y: number,
  cz: number,
  halfW: number,
  halfD: number,
  yaw: number,
  height = 0.32,
): void {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const corners: Array<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ].map(([lx, lz]) => [
    cx + lx * cos + lz * sin,
    cz - lx * sin + lz * cos,
  ]);
  for (let i = 0; i < 4; i++) {
    const [x0, z0] = corners[i];
    const [x1, z1] = corners[(i + 1) % 4];
    pushLine(arr, x0, y, z0, x1, y, z1);
    if (height > 0.01) {
      pushLine(arr, x0, y + height, z0, x1, y + height, z1);
      pushLine(arr, x0, y, z0, x0, y + height, z0);
    }
  }
}

function pushCross(arr: number[], cx: number, y: number, cz: number, size: number): void {
  pushLine(arr, cx - size, y, cz, cx + size, y, cz);
  pushLine(arr, cx, y, cz - size, cx, y, cz + size);
  pushLine(arr, cx, y, cz, cx, y + size * 1.4, cz);
}

/**
 * 碰撞检测体积 3D 线框可视化层（默认关闭、0 开销）：
 * - 暖橙：物件精准 OBB / 底座圆形碰撞体（树干/路灯/河石/风车/看板/推车/静态栅栏）
 * - 淡黄：矮雏菊花丛柔和底座范围
 * - 天蓝：小羊真实蓬松核心碰撞圆
 * - 嫩绿：木桥两侧护栏碰撞体与过桥导航路点
 */
export class ColliderDebugOverlay {
  readonly group = new THREE.Group();

  private enabled = false;
  private readonly solidLines: THREE.LineSegments;
  private readonly flowerLines: THREE.LineSegments;
  private readonly sheepLines: THREE.LineSegments;
  private readonly bridgeLines: THREE.LineSegments;

  constructor(private readonly source: ColliderDebugSource) {
    this.group.name = 'Collider debug overlay';
    this.group.visible = false;

    const makeLines = (color: number, opacity: number) => {
      const geo = new THREE.BufferGeometry();
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthTest: false,
        toneMapped: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.frustumCulled = false;
      lines.renderOrder = 950;
      lines.userData.skipAO = true;
      this.group.add(lines);
      return lines;
    };

    this.solidLines = makeLines(0xf59e0b, 0.92);
    this.flowerLines = makeLines(0xfde047, 0.65);
    this.sheepLines = makeLines(0x38bdf8, 0.95);
    this.bridgeLines = makeLines(0x4ade80, 0.92);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.group.visible = enabled;
    if (enabled) this.rebuild();
  }

  update(): void {
    if (!this.enabled) return;
    this.rebuild();
  }

  private sampleY(x: number, z: number): number {
    const by = this.source.getBridgeSurfaceHeight(x, z);
    return (by !== null ? by : this.source.field.getGroundHeight(x, z)) + 0.04;
  }

  private writeVertices(lines: THREE.LineSegments, verts: number[]): void {
    const geo = lines.geometry;
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.computeBoundingSphere();
  }

  private pushShape(arr: number[], shape: ObstacleShape, height: number): void {
    const y = this.sampleY(shape.x, shape.z);
    if (shape.kind === 'circle') {
      pushCircle(arr, shape.x, y, shape.z, shape.radius, height);
    } else {
      pushObb(arr, shape.x, y, shape.z, shape.halfW, shape.halfD, shape.yaw, height);
    }
  }

  private rebuild(): void {
    const solidVerts: number[] = [];
    for (const s of this.source.getSolidObstacles()) {
      this.pushShape(solidVerts, s, 0.32);
    }
    this.writeVertices(this.solidLines, solidVerts);

    const flowerVerts: number[] = [];
    for (const s of this.source.getFlowerObstacles()) {
      this.pushShape(flowerVerts, s, 0.08);
    }
    this.writeVertices(this.flowerLines, flowerVerts);

    const sheepVerts: number[] = [];
    for (const sheep of this.source.getSheep()) {
      const y = this.sampleY(sheep.x, sheep.z);
      const cap = sheep.lifeStage === 'lamb' ? SHEEP_CAPSULE_LAMB : SHEEP_CAPSULE_ADULT;
      const fx = Math.sin(sheep.yaw) * cap.halfLen;
      const fz = Math.cos(sheep.yaw) * cap.halfLen;
      const rx = Math.cos(sheep.yaw) * cap.radius;
      const rz = -Math.sin(sheep.yaw) * cap.radius;
      // 前胸圆 + 后臀圆 + 两侧胶囊切线（直观呈现随 yaw 旋转的真实胶囊碰撞体积）
      pushCircle(sheepVerts, sheep.x + fx, y, sheep.z + fz, cap.radius, 0.28);
      pushCircle(sheepVerts, sheep.x - fx, y, sheep.z - fz, cap.radius, 0.28);
      for (const s of [-1, 1]) {
        pushLine(sheepVerts, sheep.x + fx + rx * s, y, sheep.z + fz + rz * s, sheep.x - fx + rx * s, y, sheep.z - fz + rz * s);
        pushLine(sheepVerts, sheep.x + fx + rx * s, y + 0.28, sheep.z + fz + rz * s, sheep.x - fx + rx * s, y + 0.28, sheep.z - fz + rz * s);
      }
    }
    this.writeVertices(this.sheepLines, sheepVerts);

    const bridgeVerts: number[] = [];
    for (const s of this.source.getBridgeRailObstacles()) {
      this.pushShape(bridgeVerts, s, 0.38);
    }
    const wp = this.source.getBridgeWaypoints();
    if (wp.ready) {
      for (const p of [wp.east, wp.center, wp.west]) {
        pushCross(bridgeVerts, p.x, this.sampleY(p.x, p.z) + 0.05, p.z, 0.22);
      }
    }
    this.writeVertices(this.bridgeLines, bridgeVerts);
  }

  dispose(): void {
    for (const lines of [this.solidLines, this.flowerLines, this.sheepLines, this.bridgeLines]) {
      lines.geometry.dispose();
      (lines.material as THREE.Material).dispose();
    }
  }
}
