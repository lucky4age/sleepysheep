import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { STAGE_ENVELOPE_GLSL, type DioramaField } from './diorama';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { ObstacleShape } from '../core/obstacles';

const TAU = Math.PI * 2;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
// One wood texture repeat per ~0.42 world units; grain runs along the loft axis.
const WOOD_UV_REPEAT = 0.42;

/** 地面云影槽位上限；与地形 Shader 中的 uCloudShadows 数组长度保持一致。 */
export const MAX_CLOUD_SHADOWS = 6;

/** 云朵明暗配色，预留昼夜流转接口（线性 HDR 空间）。 */
export interface CloudPalette {
  lit?: THREE.ColorRepresentation;
  shade?: THREE.ColorRepresentation;
  rim?: THREE.ColorRepresentation;
}

const CLOUD_BOUND = 15.5;

/** Closed ring lofts with per-face normals. Rings run counterclockwise about the spine. */
class Carving {
  private positions: number[] = [];
  private colors: number[] = [];
  private uvs: number[] = [];
  private indices: number[] = [];

  constructor(private readonly smooth = false) {}

  private face(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    tint: THREE.Color,
    uvA: readonly [number, number],
    uvB: readonly [number, number],
    uvC: readonly [number, number],
  ): void {
    const corners: Array<[THREE.Vector3, readonly [number, number]]> = [[a, uvA], [b, uvB], [c, uvC]];
    for (const [p, uv] of corners) {
      this.positions.push(p.x, p.y, p.z);
      this.colors.push(tint.r, tint.g, tint.b);
      this.uvs.push(uv[0], uv[1]);
    }
  }

  loft(rings: THREE.Vector3[][], color: number): void {
    const base = new THREE.Color(color);
    const tint = new THREE.Color();
    const n = rings[0].length;
    // Accumulate the ring-center arc length so the grain stays continuous across bends.
    const arc = [0];
    for (let k = 1; k < rings.length; k++) {
      let dx = 0, dy = 0, dz = 0;
      for (let j = 0; j < n; j++) {
        dx += rings[k][j].x - rings[k - 1][j].x;
        dy += rings[k][j].y - rings[k - 1][j].y;
        dz += rings[k][j].z - rings[k - 1][j].z;
      }
      arc.push(arc[k - 1] + Math.hypot(dx / n, dy / n, dz / n) / WOOD_UV_REPEAT);
    }
    const uv = (k: number, j: number): readonly [number, number] => [j / n, arc[k]];
    const topRing = rings.length - 1;

    if (this.smooth) {
      // Shared rings give the slender stalks and kernels continuous normals,
      // and run the instanced wind shader just once per unique ring vertex.
      const first = this.positions.length / 3;
      for (let k = 0; k < rings.length; k++) {
        const start = first + k * n;
        for (let j = 0; j < n; j++) {
          const p = rings[k][j];
          this.positions.push(p.x, p.y, p.z);
          this.colors.push(base.r, base.g, base.b);
          this.uvs.push(...uv(k, j));
          if (k === 0) continue;
          const next = (j + 1) % n;
          this.indices.push(start - n + j, start - n + next, start + j,
            start - n + next, start + next, start + j);
        }
      }
      const last = first + topRing * n;
      for (let j = 1; j < n - 1; j++) {
        this.indices.push(first, first + j + 1, first + j, last, last + j, last + j + 1);
      }
      return;
    }
    for (let k = 1; k < rings.length; k++) {
      const lo = rings[k - 1], hi = rings[k];
      for (let j = 0; j < n; j++) {
        const next = (j + 1) % n;
        tint.copy(base).multiplyScalar(0.96 + 0.045 * Math.sin(j * 4.2 + k * 0.35));
        this.face(lo[j], lo[next], hi[j], tint, uv(k - 1, j), uv(k - 1, next), uv(k, j));
        this.face(lo[next], hi[next], hi[j], tint, uv(k - 1, next), uv(k, next), uv(k, j));
      }
    }
    const bottom = rings[0], top = rings[topRing];
    // Project cap polygons onto a local orthogonal plane aligned with their longest edge
    // so wood grain runs straight along each plank without fan-triangle distortion.
    const capUVs = (ring: THREE.Vector3[]): Array<readonly [number, number]> => {
      const origin = ring[0];
      let longestLenSq = 0;
      const axisV = V(1, 0, 0);
      for (let j = 0; j < n; j++) {
        const edge = ring[(j + 1) % n].clone().sub(ring[j]);
        const lenSq = edge.lengthSq();
        if (lenSq > longestLenSq) {
          longestLenSq = lenSq;
          axisV.copy(edge);
        }
      }
      if (longestLenSq > 1e-8) axisV.normalize();
      const normal = V(0, 0, 0);
      for (let j = 1; j < n - 1; j++) {
        normal.add(ring[j].clone().sub(origin).cross(ring[j + 1].clone().sub(origin)));
      }
      if (normal.lengthSq() > 1e-8) normal.normalize();
      else normal.set(0, 1, 0);
      const axisU = new THREE.Vector3().crossVectors(axisV, normal).normalize();
      return ring.map((p) => {
        const rel = p.clone().sub(origin);
        return [rel.dot(axisU) / WOOD_UV_REPEAT, rel.dot(axisV) / WOOD_UV_REPEAT] as const;
      });
    };
    const bottomUV = capUVs(bottom);
    const topUV = capUVs(top);
    for (let j = 1; j < n - 1; j++) {
      this.face(bottom[0], bottom[j + 1], bottom[j], base, bottomUV[0], bottomUV[j + 1], bottomUV[j]);
      this.face(top[0], top[j], top[j + 1], base, topUV[0], topUV[j], topUV[j + 1]);
    }
  }

  stem(points: THREE.Vector3[], radii: number[], sides: number, color: number, aspect = 1): void {
    const axis = points[points.length - 1].clone().sub(points[0]).normalize();
    // Parallel transport keeps longitudinal facets continuous around each bend.
    let side = Math.abs(axis.y) > 0.85 ? V(1, 0, 0) : V(0, 1, 0);
    const rings = points.map((p, k) => {
      const tangent = points[Math.min(k + 1, points.length - 1)].clone()
        .sub(points[Math.max(0, k - 1)]).normalize();
      const across = new THREE.Vector3().crossVectors(tangent, side).normalize();
      side = new THREE.Vector3().crossVectors(across, tangent).normalize();
      return Array.from({ length: sides }, (_, j) => {
        const angle = j * TAU / sides;
        return p.clone().addScaledVector(side, Math.cos(angle) * radii[k])
          .addScaledVector(across, Math.sin(angle) * radii[k] * aspect);
      });
    });
    this.loft(rings, color);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    if (this.smooth) g.setIndex(this.indices);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.computeVertexNormals();
    return g;
  }
}

// First find the best valley along the whole interval, then refine its bracket.
function minimum(fn: (t: number) => number, lo: number, hi: number, samples: number): number {
  const step = (hi - lo) / samples;
  let best = lo, score = fn(lo);
  for (let i = 1; i <= samples; i++) {
    const t = lo + step * i, value = fn(t);
    if (value < score) { best = t; score = value; }
  }
  let a = Math.max(lo, best - step), b = Math.min(hi, best + step);
  for (let i = 0; i < 24; i++) {
    const third = (b - a) / 3;
    if (fn(a + third) < fn(b - third)) b -= third;
    else a += third;
  }
  return (a + b) / 2;
}

/** Fixed-seed Mulberry32: identical layout on every refresh. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIELD_WIND = `
  mat4 placement = modelMatrix * instanceMatrix;
  vec3 rootPos = placement[3].xyz;
  vec2 p = rootPos.xz;
  vec2 windDir = vec2(0.8944, 0.4472);
  float front = dot(p, windDir) * 1.48 - uTime * 1.58;
  float swell = sin(front + 0.87 * sin(dot(p, vec2(-0.42, 0.71)) - uTime * 0.37));
  float gust = sin(front * 1.81 + p.y * 0.82 - uTime * 0.27);
  float wave = smoothstep(-0.82, 0.94, swell * 0.78 + gust * 0.22);
  vec2 wind = windDir * (0.08 + 0.54 * wave) + vec2(-windDir.y, windDir.x) * gust * 0.08;
  vec2 radial = vec2(0.0);
  float pressure = 0.0;
  for (int i = 0; i < 12; i++) {
    if (i >= uSheepCount) break;
    vec4 sheep = uSheepPositions[i];
    vec2 delta = p - sheep.xz;
    float d2 = dot(delta, delta);
    if (d2 >= 0.62 * 0.62 || sheep.w <= 0.0) continue;
    float dist = sqrt(d2);
    float contact = min(sheep.w, clamp(1.0 - (sheep.y - rootPos.y) / 0.65, 0.0, 1.0));
    float push = contact * (1.0 - smoothstep(0.10, 0.62, dist));
    radial += delta / max(dist, 0.012) * push;
    pressure = max(pressure, push);
  }
  for (int i = 0; i < 6; i++) {
    vec4 imp = uGrassImpulses[i];
    if (imp.w <= 0.001) continue;
    float age = uTime - imp.z;
    if (age <= 0.0 || age > 1.45) continue;
    vec2 delta = p - imp.xy;
    float dist = length(delta);
    float ringR = 0.16 + age * 1.65;
    float band = dist - ringR;
    float fade = (1.0 - smoothstep(0.25, 1.42, age)) * smoothstep(0.0, 0.08, age);
    float ring = exp(-band * band * 7.5) * fade * imp.w;
    if (ring > 0.004) {
      radial += delta / max(dist, 0.02) * ring * 0.72;
      pressure = max(pressure, ring * 0.58);
    }
  }
  vec2 bend = wind * (1.0 - pressure) + radial / max(1.0, length(radial)) * 0.88;
  float drop = 0.45 * dot(wind, wind) * (1.0 - pressure) + 0.76 * pressure;
`;

type FoliageKind = 'cherry' | 'green' | 'hedge';

interface CrownLobe {
  center: THREE.Vector3;
  radii: THREE.Vector3;
  yaw: number;
  color: number;
  phase: number;
  sway: number;
}

interface Canopy {
  x: number;
  y: number;
  z: number;
  r: number;
}

interface PetalState {
  state: 'falling' | 'ground' | 'water' | 'sheep';
  canopy: Canopy;
  x: number;
  y: number;
  z: number;
  localX: number;
  localY: number;
  localZ: number;
  sheepIndex: number;
  remaining: number;
  speed: number;
  phase: number;
  spin: number;
  size: number;
  tumble: number;
}

interface SheepContact {
  x: number;
  y: number;
  z: number;
  weight?: number;
  centerY?: number;
  yaw?: number;
  shake?: boolean;
}

interface DaisyState {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotation: number;
}

interface CloudState {
  group: THREE.Group;
  speed: number;
  baseY: number;
  baseScale: number;
  shadowRadius: number;
  phase: number;
}

/** 逐节搭建的小木桥组件：每段独立弹簧驱动，按 triggerProgress 依次落位。 */
interface BridgePart {
  mesh: THREE.Mesh;
  basePos: THREE.Vector3;
  triggerProgress: number;
  spring: Spring1D;
  triggered: boolean;
  splashed: boolean;
  splashPos: THREE.Vector3 | null;
  isBankFoot: boolean;
}

/** 圆形静态障碍：供小羊行走避让与装饰物摆放防重叠复用。 */
export interface StaticObstacle {
  x: number;
  z: number;
  radius: number;
}

/** 过桥导航路点：east / center / west 分别位于东桥头、桥心与西桥头。 */
export interface BridgeWaypoints {
  ready: boolean;
  east: { x: number; z: number };
  center: { x: number; z: number };
  west: { x: number; z: number };
}

/** 桥面几何元数据：供镜头取景与桥面高度查询复用。 */
interface BridgeMeta {
  start: number;
  end: number;
  y0: number;
  y1: number;
  roll0: number;
  roll1: number;
  centerX: number;
  crossingZ: number;
}

// Paint several small sprigs into each stamp so the silhouette has gaps even at close range.
function paintCluster(cherry: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const random = mulberry32(cherry ? 431 : 972);
  for (let i = 0; i < 10; i++) {
    const angle = i * 2.4 + random() * 0.25;
    const radius = 42 * Math.sqrt(i / 10);
    ctx.save();
    ctx.translate(64 + Math.cos(angle) * radius, 64 + Math.sin(angle) * radius);
    ctx.rotate(angle);
    const count = cherry ? 5 : 3;
    for (let p = 0; p < count; p++) {
      ctx.rotate(TAU / count);
      const length = 14 + random() * 7;
      const width = length * (cherry ? 0.5 : 0.38);
      const wash = ctx.createLinearGradient(0, 0, 0, -length);
      wash.addColorStop(0, cherry ? '#e9aec2' : '#aec68e');
      wash.addColorStop(1, random() < 0.5 ? '#fff9e4' : '#fffef8');
      ctx.fillStyle = wash;
      ctx.beginPath();
      ctx.moveTo(0, 1);
      ctx.bezierCurveTo(-width, -4, -width, -length, -2, -length);
      if (cherry) ctx.quadraticCurveTo(0, -length + 5, 3, -length);
      ctx.bezierCurveTo(width, -length + 3, width * 0.75, -4, 0, 1);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,250,218,0.42)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.quadraticCurveTo(2, -7, 1, -length * 0.78);
      ctx.stroke();
    }
    if (cherry) {
      ctx.fillStyle = '#ffdd9f';
      ctx.fillRect(-1, -1, 2.5, 2.5);
    }
    ctx.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Offscreen 512×512 wood grain set: near-white albedo modulation, height and roughness.
 * The albedo stays light on purpose so the carved vertex palette (planks vs. bark) still reads.
 */
function makeWoodTextures(): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 512;
  const random = mulberry32(0x51a9c07d);
  const fibers = Array.from({ length: 110 }, () => ({
    x: random() * size,
    width: 0.7 + random() * 2.3,
    phase: random() * TAU,
    drift: 2 + random() * 11,
    speed: 0.003 + random() * 0.009,
    weight: 0.35 + random() * 0.65,
  }));
  const knots = Array.from({ length: 3 }, () => ({
    x: random() * size,
    y: random() * size,
    r: 14 + random() * 26,
  }));

  const canvases = Array.from({ length: 3 }, () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    return canvas;
  });
  const contexts = canvases.map((canvas) => canvas.getContext('2d')!);
  const images = contexts.map((ctx) => ctx.createImageData(size, size));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // Longitudinal fibers wander slowly; the warp keeps them from looking like a barcode.
      const warp = 5.5 * Math.sin(y * 0.021 + x * 0.003) + 2.6 * Math.sin(y * 0.008 - x * 0.011);
      const u = x + warp;
      let grain = 0;
      for (const fiber of fibers) {
        const center = fiber.x + fiber.drift * Math.sin(y * fiber.speed + fiber.phase);
        const d = Math.abs(u - center);
        if (d > fiber.width * 3) continue;
        const q = d / fiber.width;
        grain += Math.exp(-q * q) * fiber.weight;
      }
      for (const knot of knots) {
        const dx = (u - knot.x) / (knot.r * 1.6);
        const dy = (y - knot.y) / knot.r;
        const dist = Math.hypot(dx, dy);
        if (dist < 1.6) grain += 0.55 * (1 - dist / 1.6) * (0.5 + 0.5 * Math.cos(dist * 13));
      }
      grain = Math.min(1, grain);
      const mottle = 0.5 * Math.sin(u * 0.06) * Math.sin(y * 0.017)
        + 0.25 * Math.sin(u * 0.19 + y * 0.011);
      // Plank edges darken along u; two faint cross joints break up the length.
      const edge = Math.min(x, size - 1 - x);
      const seam = 1 - THREE.MathUtils.smoothstep(edge, 0, 7);
      const crossSeam = Math.min(Math.abs(y - 173), Math.abs(y - 389));
      const joint = (1 - THREE.MathUtils.smoothstep(crossSeam, 0, 2)) * 0.45;
      const shade = THREE.MathUtils.clamp(
        0.95 - 0.24 * grain + 0.05 * mottle - 0.13 * seam - 0.09 * joint, 0.45, 1,
      );
      images[0].data[i] = 255 * shade;
      images[0].data[i + 1] = 246 * shade;
      images[0].data[i + 2] = 228 * shade;
      images[0].data[i + 3] = 255;
      const height = THREE.MathUtils.clamp(
        0.56 + 0.26 * mottle - 0.5 * grain - 0.18 * seam, 0, 1,
      ) * 255;
      images[1].data[i] = images[1].data[i + 1] = images[1].data[i + 2] = height;
      images[1].data[i + 3] = 255;
      const rough = THREE.MathUtils.clamp(
        0.92 - 0.16 * grain + 0.06 * mottle + 0.07 * seam, 0.55, 1,
      ) * 255;
      images[2].data[i] = images[2].data[i + 1] = images[2].data[i + 2] = rough;
      images[2].data[i + 3] = 255;
    }
  }
  contexts.forEach((ctx, k) => ctx.putImageData(images[k], 0, 0));

  const [color, bump, roughness] = canvases.map((canvas) => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    return texture;
  });
  color.colorSpace = THREE.SRGBColorSpace;
  return { color, bump, roughness };
}

/**
 * Procedural soft-clay storybook props for chapter one (Spring Blossom Creek Meadow).
 */
export class PastureProps {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly rng: () => number;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly instanced: THREE.InstancedMesh[] = [];
  private readonly textures = new Set<THREE.Texture>();
  private readonly time = { value: 0 };
  private readonly grassUniforms = {
    uTime: this.time,
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSheepCount: { value: 0 },
    uSheepPositions: { value: Array.from({ length: 12 }, () => new THREE.Vector4()) },
    uGrassImpulses: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, -10, 0)) },
  };
  private grassImpulseCursor = 0;
  private waterSplashHandler: ((x: number, z: number, strength: number) => void) | null = null;
  private grassMesh: THREE.InstancedMesh | null = null;
  private grassFullCount = 0;
  private readonly lobes: Record<FoliageKind, CrownLobe[]> = { cherry: [], green: [], hedge: [] };
  private readonly canopies: Canopy[] = [];
  private readonly sakuraSpots: Array<{ x: number; z: number }> = [];
  private readonly daisySpots: Array<{ x: number; z: number }> = [];
  private readonly clouds: CloudState[] = [];
  private readonly cloudSunDir = { value: new THREE.Vector3(-13, 8.5, 6.5).normalize() };
  private readonly cloudLitColor = { value: new THREE.Color().setRGB(2.48, 2.32, 2.06) };
  private readonly cloudShadeColor = { value: new THREE.Color().setRGB(1.16, 1.26, 1.44) };
  private readonly cloudRimColor = { value: new THREE.Color().setRGB(2.82, 2.54, 2.08) };
  private readonly cloudShadows: THREE.Vector4[] = Array.from(
    { length: MAX_CLOUD_SHADOWS }, () => new THREE.Vector4(0, 0, 1, 0),
  );
  private readonly dummy = new THREE.Object3D();
  private readonly tint = new THREE.Color();

  private readonly treeBases: THREE.Vector3[] = [];
  private petals: PetalState[] = [];
  private petalMesh: THREE.InstancedMesh | null = null;
  private readonly sheepCenterY = new Float32Array(12);
  private readonly sheepYaw = new Float32Array(12);
  private readonly sheepShake = new Uint8Array(12);

  private readonly expansionProgress: THREE.IUniform<number>;
  private readonly stagePaperColor = { value: new THREE.Color(0xf7f4ec) };
  private readonly bridgeGroup = new THREE.Group();
  private bridgeParts: BridgePart[] = [];
  private bridgeMeta: BridgeMeta | null = null;
  private readonly staticObstacles: StaticObstacle[] = [];
  private readonly sheepStaticShapes: ObstacleShape[] = [];

  constructor(
    field: DioramaField,
    private readonly environment: THREE.Texture | null = null,
    expansionProgress: THREE.IUniform<number> = { value: 3 },
  ) {
    this.field = field;
    this.expansionProgress = expansionProgress;
    this.rng = mulberry32(0x51a9c0de);
    this.group.name = 'Pasture props';

    const wood = new Carving();

    this.buildHedge();
    this.buildFoliage();
    this.buildWheat();
    this.buildPetals();
    this.buildClouds();
    // 木纹材质自带的种子 RNG 独立，提前创建不影响桥/篱笆的布点序列。
    const woodMat = this.woodMaterial();
    const footings = this.buildBridge(woodMat);
    this.buildFences(wood);
    this.buildVillageSignpost(wood);
    const timber = new THREE.Mesh(this.keep(wood.geometry()), woodMat);
    timber.name = 'Pasture timber';
    timber.castShadow = timber.receiveShadow = true;
    this.group.add(timber);

    // 逐节搭建的桥体：1 阶与 2 阶隐藏无桥，进入 3 阶（修桥渡溪解锁西北樱花丘陵）时按序落位。
    this.bridgeGroup.name = 'Pasture creek bridge';
    this.group.add(this.bridgeGroup);
    this.buildBanks(footings);
    this.buildGrass();
  }

  update(dt: number, elapsed: number): void {
    this.time.value = elapsed;

    this.updateBridgeBuild(dt);

    this.updatePetals(dt, elapsed);

    for (const cloud of this.clouds) {
      cloud.group.position.x += cloud.speed * dt;
      if (cloud.group.position.x > CLOUD_BOUND) cloud.group.position.x = -CLOUD_BOUND;
    }
    this.syncClouds(elapsed);
  }

  /** 云朵漂浮、边界平滑缩放与地面云影同步；buildClouds 末尾同样调用一次以覆盖首帧。 */
  private syncClouds(elapsed: number): void {
    const sun = this.cloudSunDir.value;
    const projFactor = 0.52 / Math.max(sun.y, 0.35);
    for (let i = 0; i < this.clouds.length; i++) {
      const cloud = this.clouds[i];
      cloud.group.position.y = cloud.baseY + Math.sin(elapsed * 0.45 + cloud.phase) * 0.14;
      // 仅在左右极远处边界平滑缩放进出，避免瞬移；全程保持可见不随视角消失。
      const edgeDist = CLOUD_BOUND - Math.abs(cloud.group.position.x);
      const edgeFade = THREE.MathUtils.smoothstep(edgeDist, 0.0, 3.4);
      cloud.group.scale.setScalar(Math.max(0.001, cloud.baseScale * edgeFade));
      cloud.group.visible = edgeFade > 0.004;
      // 地面柔和流动云影始终沿太阳斜射方向滑过草甸。
      const sx = cloud.group.position.x - cloud.group.position.y * sun.x * projFactor;
      const sz = cloud.group.position.z - cloud.group.position.y * sun.z * projFactor;
      this.cloudShadows[i].set(sx, sz, cloud.shadowRadius, edgeFade);
    }
    for (let i = this.clouds.length; i < this.cloudShadows.length; i++) {
      this.cloudShadows[i].w = 0;
    }
  }

  setGrassDensityScale(scale: number): void {
    if (this.grassMesh) {
      this.grassMesh.count = Math.floor(this.grassFullCount * THREE.MathUtils.clamp(scale, 0.25, 1));
    }
  }

  setSunDirection(dir: THREE.Vector3): void {
    this.grassUniforms.uSunDir.value.copy(dir).normalize();
    this.cloudSunDir.value.copy(dir).normalize();
  }

  /** 同步昼夜画纸底色，让未开放边界处的草木平滑渐隐融入背景纸面。 */
  setPaperColor(color: THREE.ColorRepresentation): void {
    this.stagePaperColor.value.set(color);
  }

  /** 覆盖云朵的线性 HDR 配色（lit / shade / rim），供昼夜流转使用。 */
  setCloudPalette(palette: CloudPalette): void {
    if (palette.lit !== undefined) this.cloudLitColor.value.set(palette.lit);
    if (palette.shade !== undefined) this.cloudShadeColor.value.set(palette.shade);
    if (palette.rim !== undefined) this.cloudRimColor.value.set(palette.rim);
  }

  /** 返回逐帧原地更新的云影槽位（x, z, radius, fadeOpacity）。 */
  getCloudShadows(): ReadonlyArray<THREE.Vector4> {
    return this.cloudShadows;
  }

  getSakuraSpots(): ReadonlyArray<{ x: number; z: number }> {
    return this.sakuraSpots.filter((s) => this.field.getStageMask(s.x, s.z) > 0.35);
  }

  getDaisySpots(): ReadonlyArray<{ x: number; z: number }> {
    return this.daisySpots.filter((s) => this.field.getStageMask(s.x, s.z) > 0.35);
  }

  /** 动态更新落樱花瓣来源树冠（由统一实体管理器驱动，搬走或新种樱花树时落樱自动跟随）。 */
  setSakuraCanopies(canopies: ReadonlyArray<{ x: number; y: number; z: number; r: number }>): void {
    this.canopies.length = 0;
    for (const c of canopies) this.canopies.push({ ...c });
    if (this.petalMesh) {
      this.petalMesh.visible = this.canopies.length > 0;
    }
    if (this.canopies.length > 0) {
      for (let i = 0; i < this.petals.length; i++) {
        this.petals[i].canopy = this.canopies[i % this.canopies.length];
      }
    }
  }

  /** 触发一圈从 (x, z) 向外扩散的温柔草浪/麦浪压痕波纹。 */
  addGrassImpulse(x: number, z: number, strength = 1.0): void {
    const slot = this.grassUniforms.uGrassImpulses.value[this.grassImpulseCursor];
    slot.set(x, z, this.time.value, THREE.MathUtils.clamp(strength, 0.2, 1.4));
    this.grassImpulseCursor = (this.grassImpulseCursor + 1) % 6;
  }

  /** 注册樱花花瓣落入小溪时的微涟漪回调。 */
  setWaterSplashHandler(handler: ((x: number, z: number, strength: number) => void) | null): void {
    this.waterSplashHandler = handler;
  }

  setSheepPositions(positions: ReadonlyArray<SheepContact>): void {
    const slots = this.grassUniforms.uSheepPositions.value;
    const count = Math.min(slots.length, positions.length);
    for (let i = 0; i < count; i++) {
      const { x, y, z, weight = 1 } = positions[i];
      slots[i].set(x, y, z, THREE.MathUtils.clamp(weight, 0, 1));
      this.sheepCenterY[i] = positions[i].centerY ?? y;
      this.sheepYaw[i] = positions[i].yaw ?? 0;
      this.sheepShake[i] = positions[i].shake ? 1 : 0;
    }
    this.grassUniforms.uSheepCount.value = count;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.clear();
    for (const mesh of this.instanced) mesh.dispose();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.instanced.length = 0;
    for (const texture of this.textures) texture.dispose();
    this.textures.clear();
    this.treeBases.length = 0;
    this.canopies.length = 0;
    this.clouds.length = 0;
    this.petals.length = 0;

    this.geometries.clear();
    this.materials.clear();
    this.petalMesh = null;
    this.grassMesh = null;
    this.grassFullCount = 0;
    this.bridgeParts.length = 0;
    this.bridgeGroup.clear();
    this.staticObstacles.length = 0;
    this.sheepStaticShapes.length = 0;
  }

  // ---------------------------------------------------------------- helpers

  private keep<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry);
    return geometry;
  }

  private applyStageClip(shader: THREE.WebGLProgramParametersWithUniforms, clipOnly = false): void {
    shader.uniforms.uExpansionProgress = this.expansionProgress;
    shader.uniforms.uStagePaperColor = this.stagePaperColor;
    shader.uniforms.uStageFogTime = this.time;
    shader.vertexShader = 'varying vec3 vStageWorldPos;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      vec4 stageWorldPos = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        stageWorldPos = instanceMatrix * stageWorldPos;
      #endif
      stageWorldPos = modelMatrix * stageWorldPos;
      vStageWorldPos = stageWorldPos.xyz;
      #include <project_vertex>
    `);
    shader.fragmentShader = `
      uniform float uExpansionProgress;
      uniform float uStageFogTime;
      uniform vec3 uStagePaperColor;
      varying vec3 vStageWorldPos;
      ${STAGE_ENVELOPE_GLSL}
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
      #include <clipping_planes_fragment>
      if (uExpansionProgress < 2.995) {
        float stageFogPre = dioramaStageFogFactor(vStageWorldPos, uExpansionProgress, uStageFogTime);
        if (stageFogPre > ${'0.992'}) discard;
      }
    `);
    if (clipOnly) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
        #include <clipping_planes_fragment>
        if (uExpansionProgress < 2.995 && dioramaStageFogFactor(vStageWorldPos, uExpansionProgress, uStageFogTime) > 0.35) discard;
      `);
    } else {
      shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', `
        #include <dithering_fragment>
        if (uExpansionProgress < 2.995) {
          float stageFog = dioramaStageFogFactor(vStageWorldPos, uExpansionProgress, uStageFogTime);
          vec3 stagePaper = linearToOutputTexel(vec4(uStagePaperColor, 1.0)).rgb;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, stagePaper, stageFog);
        }
      `);
    }
  }

  private clay(color: THREE.ColorRepresentation, roughness = 0.92, envMapIntensity?: number): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
    // Three uses the scene intensity unless the material explicitly owns an envMap binding.
    if (envMapIntensity !== undefined) {
      material.envMap = this.environment;
      material.envMapIntensity = envMapIntensity;
    }
    material.onBeforeCompile = (shader) => {
      this.applyStageClip(shader);
    };
    this.materials.add(material);
    return material;
  }

  /** Sink slightly into the sampled surface so nothing floats on a slope. */
  private groundY(x: number, z: number): number {
    return this.field.getGroundHeight(x, z) - 0.03;
  }

  private clearGround(x: number, z: number, radius = 0.45): boolean {
    return this.field.isInPlaceableZone(x, z, { radius, useFullIsland: true });
  }

  private carvedMaterial(): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff);
    material.vertexColors = true;
    return material;
  }

  /** Wood grain from the generated color/height/roughness maps, tinted by carved vertex colors. */
  private woodMaterial(): THREE.MeshStandardMaterial {
    const maps = makeWoodTextures();
    this.textures.add(maps.color).add(maps.bump).add(maps.roughness);
    const material = this.clay(0xffffff, 0.86, 0.45);
    material.vertexColors = true;
    material.map = maps.color;
    material.bumpMap = maps.bump;
    material.bumpScale = 0.02;
    material.roughnessMap = maps.roughness;
    return material;
  }

  private batch(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, count: number) {
    const mesh = new THREE.InstancedMesh(this.keep(geometry), material, count);
    mesh.name = name;
    mesh.receiveShadow = true;
    this.instanced.push(mesh);
    this.group.add(mesh);
    return mesh;
  }

  private windMaterial(): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff, 0.92, 0.42);
    material.vertexColors = true;
    material.onBeforeCompile = shader => {
      this.applyStageClip(shader);
      shader.uniforms.uTime = this.time;
      shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        mat4 placement = modelMatrix * instanceMatrix;
        vec2 p = placement[3].xz;
        float wave = sin(dot(p, vec2(0.94, 0.63)) - uTime * 1.6)
                   + 0.28 * sin(dot(p, vec2(-1.3, 1.8)) - uTime * 2.1);
        float bend = position.y * smoothstep(0.0, 0.14, position.y) * 0.18;
        transformed += inverse(mat3(placement)) * vec3(wave * bend, 0.0, wave * bend * 0.32);
      `);
    };
    return material;
  }

  private roadZ(x: number): number {
    return minimum(z => this.field.getPathDistance(x, z), -10, 8, 36);
  }

  private buildBridge(woodMat: THREE.Material): THREE.Vector3[] {
    const field = this.field;
    const crossingZ = minimum(z => {
      const x = field.getStreamCenterX(z);
      return field.getStreamDistance(x, z) + field.getPathDistance(x, z);
    }, -6, 6, 128);
    const centerX = field.getStreamCenterX(crossingZ);
    const tangentSlope = (x: number) => (this.roadZ(x + 0.025) - this.roadZ(x - 0.025)) / 0.05;
    const landing = (sign: number) => {
      let x = centerX;
      for (let i = 0; i < 100; i++) {
        x += sign * 0.035;
        const z = this.roadZ(x);
        const slope = tangentSlope(x);
        const edge = 0.4 / Math.hypot(1, slope);
        if ([-edge, 0, edge].every(offset =>
          field.getStreamDistance(x - offset * slope, z + offset) >= field.streamHalfWidth * 1.77)) break;
      }
      return x;
    };
    const start = landing(-1), end = landing(1);
    const level = (x: number) => field.getGroundHeight(x, this.roadZ(x));
    const y0 = level(start), y1 = level(end);
    const bankSlope = (x: number) => {
      const slope = tangentSlope(x), z = this.roadZ(x);
      const side = 0.38 / Math.hypot(1, slope);
      return (field.getGroundHeight(x - side * slope, z + side)
        - field.getGroundHeight(x + side * slope, z - side)) / 0.76;
    };
    const roll0 = bankSlope(start), roll1 = bankSlope(end);
    this.bridgeMeta = { start, end, y0, y1, roll0, roll1, centerX, crossingZ };
    // Follow the measured road tangent in plan and ease into each bank vertically.
    const deck = (t: number, lateral: number, lift = 0) => {
      const x = THREE.MathUtils.lerp(start, end, t);
      const slope = tangentSlope(x);
      const side = lateral / Math.hypot(1, slope);
      const z = this.roadZ(x);
      const bank = THREE.MathUtils.lerp(y0, y1, t);
      const arch = Math.sin(Math.PI * t) ** 2;
      const crossfall = lateral * THREE.MathUtils.lerp(roll0, roll1, t);
      return V(x - side * slope, bank + arch * 0.28 + crossfall * (1 - arch) ** 4 + lift, z + side);
    };

    const built = this.expansionProgress.value >= 2.95;
    this.bridgeParts = [];

    /** 把一段 Carving 烘焙为独立网格并登记搭建动画。 */
    const addPart = (
      carving: Carving,
      triggerProgress: number,
      splashPos: THREE.Vector3 | null,
      isBankFoot = false,
    ) => {
      const geo = this.keep(carving.geometry());
      geo.computeBoundingBox();
      const center = geo.boundingBox!.getCenter(new THREE.Vector3());
      // 以质心为原点，便于各段独立缩放与落位。
      geo.translate(-center.x, -center.y, -center.z);
      const mesh = new THREE.Mesh(geo, woodMat);
      mesh.position.copy(center);
      mesh.castShadow = mesh.receiveShadow = true;
      const spring = new Spring1D(0, TACTILE_SNAP_PRESETS.snappy);
      if (built) {
        spring.snapTo(1);
        mesh.visible = true;
      } else {
        spring.snapTo(0);
        mesh.visible = false;
      }
      this.bridgeGroup.add(mesh);
      this.bridgeParts.push({
        mesh,
        basePos: center.clone(),
        triggerProgress,
        spring,
        triggered: built,
        splashed: built,
        splashPos: splashPos ? splashPos.clone() : null,
        isBankFoot,
      });
    };

    const footings: THREE.Vector3[] = [];
    for (const side of [-1, 1]) {
      for (const t of [0.025, 0.975]) footings.push(deck(t, side * 0.36));
    }

    // 两侧下纵梃拆成东→中→西 3 段（t 从 1 → 0 为东岸→西岸推进）。
    const addBeamSegment = (t0: number, t1: number, triggerProgress: number) => {
      const carving = new Carving();
      const steps = 6;
      for (const side of [-1, 1]) {
        const line = Array.from({ length: steps + 1 }, (_, j) =>
          deck(THREE.MathUtils.lerp(t0, t1, j / steps), side * 0.285, -0.083));
        carving.stem(line, line.map(() => 0.065), 7, 0x996c49);
      }
      addPart(carving, triggerProgress, null);
    };
    addBeamSegment(1.0, 0.66, 2.08);
    addBeamSegment(0.66, 0.34, 2.34);
    addBeamSegment(0.34, 0.0, 2.60);

    // 4 对桥柱按中→西顺序落位（每对含左右两根）。
    const pierTs = [0.975, 0.66, 0.34, 0.025];
    const pierTriggers = [2.16, 2.38, 2.62, 2.82];
    for (let k = 0; k < pierTs.length; k++) {
      const t = pierTs[k];
      const carving = new Carving();
      for (const side of [-1, 1]) {
        const foot = deck(t, side * 0.35, -0.105);
        const neck = deck(t, side * 0.365, 0.424);
        carving.stem([foot, neck, neck.clone().add(V(0, 0.021, 0))], [0.055, 0.044, 0.032], 7, 0xb9895b);
      }
      addPart(carving, pierTriggers[k], null);
    }

    // 12 块木桥板：保持原有 RNG 取样顺序，落位却按东岸(i=11)→西岸(i=0)逐块推进。
    const palette = [0xb9895b, 0xa8784d, 0xc7996b];
    const planks: Array<{ carving: Carving; t: number }> = [];
    for (let i = 0; i < 12; i++) {
      const t = (i + 0.5) / 12;
      const half = (0.48 + 0.012 * this.rng()) / 12;
      const width = 0.376 + this.rng() * 0.018;
      const tilt = (this.rng() - 0.5) * 0.018 * Math.sin(t * Math.PI);
      // Three octagonal outlines give each plank clipped corners and a narrow top bevel.
      const rings = [[1, -0.062], [1, -0.009], [0.95, 0.004]].map(([inset, lift]) =>
        [[-1,-0.92], [-1,0.92], [-0.87,1], [0.87,1], [1,0.92], [1,-0.92], [0.87,-1], [-0.87,-1]]
          .map(([u, v]) => deck(t + u * half * inset, v * (width - (1 - inset) * 0.1), lift + v * tilt)));
      const carving = new Carving();
      carving.loft(rings, palette[(i + Math.floor(this.rng() * 2)) % 3]);
      planks.push({ carving, t });
    }
    for (let i = 11; i >= 0; i--) {
      const plank = planks[i];
      const triggerProgress = 2.12 + ((11 - i) / 11) * 0.64;
      addPart(plank.carving, triggerProgress, deck(plank.t, 0, 0), i === 11 || i === 0);
    }

    // 两侧扶手栏杆拆成东→中→西 3 段，与桥板/桥柱错峰落位。
    const addRailSegment = (t0: number, t1: number, triggerProgress: number) => {
      const carving = new Carving();
      const steps = 6;
      for (const side of [-1, 1]) {
        const line = Array.from({ length: steps + 1 }, (_, j) =>
          deck(THREE.MathUtils.lerp(t0, t1, j / steps), side * 0.365, 0.4));
        carving.stem(line, line.map(() => 0.034), 7, 0x996c49);
      }
      addPart(carving, triggerProgress, null);
    };
    addRailSegment(1.0, 0.66, 2.26);
    addRailSegment(0.66, 0.34, 2.52);
    addRailSegment(0.34, 0.0, 2.78);

    return footings;
  }

  /** 桥面中心（跨溪点）的世界坐标，供 3 阶扩张镜头取景。 */
  getBridgeCenter(): { x: number; z: number } {
    if (!this.bridgeMeta) return { x: 0, z: 0 };
    return { x: this.bridgeMeta.centerX, z: this.bridgeMeta.crossingZ };
  }

  /** 查询 (x, z) 处的桥面高度；桥尚未搭起或不在桥宽范围内时返回 null。 */
  getBridgeSurfaceHeight(x: number, z: number): number | null {
    const meta = this.bridgeMeta;
    if (!meta || this.expansionProgress.value < 2.65) return null;
    if (x < meta.start - 0.15 || x > meta.end + 0.15) return null;
    const span = meta.end - meta.start;
    const t = THREE.MathUtils.clamp(span === 0 ? 0 : (x - meta.start) / span, 0, 1);
    const rz = this.roadZ(x);
    const slope = (this.roadZ(x + 0.025) - this.roadZ(x - 0.025)) / 0.05;
    const perpDist = (z - rz) / Math.hypot(1, slope);
    if (Math.abs(perpDist) > 0.44) return null;
    const bank = THREE.MathUtils.lerp(meta.y0, meta.y1, t);
    const arch = Math.sin(Math.PI * t) ** 2;
    const crossfall = perpDist * THREE.MathUtils.lerp(meta.roll0, meta.roll1, t);
    return bank + arch * 0.28 + crossfall * (1 - arch) ** 4 + 0.015;
  }

  /** 过桥导航路点：沿道路切线在桥两端各外推 0.65，桥心取跨溪中心。 */
  getBridgeWaypoints(): BridgeWaypoints {
    const meta = this.bridgeMeta;
    if (!meta) {
      return {
        ready: false,
        east: { x: 0, z: 0 },
        center: { x: 0, z: 0 },
        west: { x: 0, z: 0 },
      };
    }
    const eastX = meta.end + 0.65;
    const westX = meta.start - 0.65;
    return {
      ready: this.expansionProgress.value >= 2.65,
      east: { x: eastX, z: this.roadZ(eastX) },
      center: { x: meta.centerX, z: meta.crossingZ },
      west: { x: westX, z: this.roadZ(westX) },
    };
  }

  /** 桥南北两侧护栏的贴身碰撞体；桥未可见时返回空数组。 */
  getBridgeRailObstacles(): ObstacleShape[] {
    const meta = this.bridgeMeta;
    if (!meta || this.expansionProgress.value < 2.15) return [];
    const out: ObstacleShape[] = [];
    for (const t of [0.1, 0.36, 0.64, 0.9]) {
      const xc = THREE.MathUtils.lerp(meta.start, meta.end, t);
      const zc = this.roadZ(xc);
      const slope = (this.roadZ(xc + 0.025) - this.roadZ(xc - 0.025)) / 0.05;
      const side = 0.48 / Math.hypot(1, slope);
      for (const sign of [-1, 1]) {
        out.push({
          kind: 'circle',
          x: xc - sign * side * slope,
          z: zc + sign * side,
          radius: 0.11,
        });
      }
    }
    return out;
  }

  /** 木栅栏与指路牌等静态木构障碍；桥可见时再附上桥头与桥心大圆，防止装饰物叠到桥上。 */
  getStaticObstacles(): StaticObstacle[] {
    const out = this.staticObstacles.slice();
    const meta = this.bridgeMeta;
    if (meta && this.expansionProgress.value >= 2.15) {
      out.push(
        { x: meta.end + 0.65, z: this.roadZ(meta.end + 0.65), radius: 0.85 },
        { x: meta.start - 0.65, z: this.roadZ(meta.start - 0.65), radius: 0.85 },
        { x: meta.centerX, z: meta.crossingZ, radius: 0.85 },
      );
    }
    return out;
  }

  /** 装饰物摆放专用障碍：桥身 + 路边栅栏 + 木指路牌。 */
  getPlacementObstacles(): StaticObstacle[] {
    return this.getStaticObstacles();
  }

  /** 小羊行走专用精准障碍：路边细长木栅栏 OBB + 木指路牌细柱 + 桥两侧护栏。 */
  getSheepStaticObstacles(): ObstacleShape[] {
    return [...this.sheepStaticShapes, ...this.getBridgeRailObstacles()];
  }

  /** 逐帧驱动各桥段的搭建弹簧、落位缩放与入水/草浪反馈。 */
  private updateBridgeBuild(dt: number): void {
    const p = this.expansionProgress.value;
    if (p < 2.04) {
      this.bridgeGroup.visible = false;
      for (const part of this.bridgeParts) {
        part.spring.snapTo(0);
        part.triggered = false;
        part.splashed = false;
        part.mesh.visible = false;
      }
      return;
    }

    this.bridgeGroup.visible = true;
    for (const part of this.bridgeParts) {
      if (!part.triggered && p >= part.triggerProgress) {
        part.triggered = true;
        part.spring.setTarget(1);
      }
      if (part.triggered && !part.spring.isSettled()) {
        part.spring.step(dt);
      }
      const v = part.spring.value;
      part.mesh.visible = v > 0.02;
      if (part.mesh.visible) {
        part.mesh.position.set(
          part.basePos.x,
          part.basePos.y + Math.max(0, 1 - v) * 0.28,
          part.basePos.z,
        );
        const sXZ = 0.58 + 0.42 * v;
        part.mesh.scale.set(sXZ, Math.max(0.05, v), sXZ);
      }
      if (!part.splashed && v >= 0.88) {
        part.splashed = true;
        if (part.splashPos) {
          this.waterSplashHandler?.(part.splashPos.x, part.splashPos.z, 0.48);
          if (part.isBankFoot) {
            this.addGrassImpulse(part.splashPos.x, part.splashPos.z, 0.72);
          }
        }
      }
    }
  }

  private buildFences(wood: Carving): void {
    for (const [start, side] of [[-7.2, 1], [2.4, 1], [5.8, -1]]) {
      const posts: THREE.Vector3[] = [];
      for (let i = 0; i < 4; i++) {
        const x = start + 0.49 * i;
        const z = this.roadZ(x) + side * (0.65 + 0.07 * this.rng());
        const foot = V(x, this.groundY(x, z), z);
        const neck = foot.clone().add(V((this.rng() - 0.5) * 0.056, 0.4 + this.rng() * 0.045, 0.024 * side));
        wood.stem([foot, neck, neck.clone().add(V(0.011, 0.036, 0))], [0.064, 0.048, 0.027], 6, 0xaf8055);
        posts.push(foot.clone().lerp(neck, 0.55));
      }
      // 装饰摆放用圆形保护，小羊行走用精准贴身 OBB（厚度仅 0.16m，不产生空气墙）。
      for (const i of [1, 2]) {
        const p = posts[i];
        this.staticObstacles.push({ x: p.x, z: p.z, radius: 0.42 });
      }
      if (posts.length >= 2) {
        const first = posts[0];
        const last = posts[posts.length - 1];
        const dx = last.x - first.x;
        const dz = last.z - first.z;
        const len = Math.hypot(dx, dz);
        this.sheepStaticShapes.push({
          kind: 'box',
          x: (first.x + last.x) * 0.5,
          z: (first.z + last.z) * 0.5,
          halfW: len * 0.5 + 0.08,
          halfD: 0.08,
          yaw: Math.atan2(-dz, dx),
        });
      }
      for (const lift of [-0.076, 0.084]) {
        const rail = posts.map(p => p.clone().add(V(0, lift, 0.04 * side)));
        wood.stem(rail, [0.034, 0.038, 0.037, 0.032], 4, 0xc7996b, 0.75);
      }
    }
  }

  /** 东北村口「通往溪谷村庄」木指路牌：立在东北小路旁，作为村庄来访与远行的叙事路标。 */
  private buildVillageSignpost(wood: Carving): void {
    const x = 7.3;
    const roadCenter = this.roadZ(x);
    const z = roadCenter - 0.78;
    const y = this.groundY(x, z);
    this.staticObstacles.push({ x, z, radius: 0.55 });
    this.sheepStaticShapes.push({ kind: 'circle', x, z, radius: 0.14 });
    const foot = V(x, y, z);
    const top = V(x + 0.03, y + 1.24, z - 0.02);
    wood.stem([foot, V(x + 0.01, y + 0.62, z - 0.01), top, top.clone().add(V(0, 0.05, 0))],
      [0.088, 0.064, 0.052, 0.024], 8, 0x8b6242);

    // 用 CanvasTexture 绘制暖木质手写路牌字样（正反可读）
    const paintSign = (text: string, arrowRight: boolean): THREE.CanvasTexture => {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 80;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#c89b6a';
      ctx.fillRect(0, 0, 256, 80);
      ctx.strokeStyle = '#9b6f44';
      ctx.lineWidth = 6;
      ctx.strokeRect(4, 4, 248, 72);
      ctx.fillStyle = '#4f3724';
      ctx.font = 'bold 30px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(arrowRight ? `${text} →` : `← ${text}`, 128, 42);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.textures.add(tex);
      return tex;
    };

    const addArrowBoard = (label: string, heightOffset: number, yaw: number, arrowRight: boolean) => {
      const tex = paintSign(label, arrowRight);
      const mat = this.clay(0xffffff, 0.85, 0.35);
      mat.map = tex;
      const shape = new THREE.Shape();
      if (arrowRight) {
        shape.moveTo(-0.34, -0.095);
        shape.lineTo(0.26, -0.095);
        shape.lineTo(0.40, 0);
        shape.lineTo(0.26, 0.095);
        shape.lineTo(-0.34, 0.095);
        shape.closePath();
      } else {
        shape.moveTo(0.34, -0.095);
        shape.lineTo(-0.26, -0.095);
        shape.lineTo(-0.40, 0);
        shape.lineTo(-0.26, 0.095);
        shape.lineTo(0.34, 0.095);
        shape.closePath();
      }
      const geo = this.keep(new THREE.ExtrudeGeometry(shape, {
        depth: 0.036,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.008,
        bevelSegments: 2,
      }));
      geo.center();
      // 归一化平面 UV 让文字居中贴在正反两面
      const posAttr = geo.attributes.position;
      const uvAttr = geo.attributes.uv;
      for (let i = 0; i < posAttr.count; i++) {
        uvAttr.setXY(i, (posAttr.getX(i) + 0.40) / 0.80, (posAttr.getY(i) + 0.095) / 0.19);
      }
      const board = new THREE.Mesh(geo, mat);
      board.position.set(x + 0.025, y + heightOffset, z - 0.015);
      board.rotation.y = yaw;
      board.castShadow = board.receiveShadow = true;
      this.group.add(board);
    };

    addArrowBoard('溪谷村庄', 1.04, 0.56, true);
    addArrowBoard('小羊牧场', 0.80, 0.42, false);
  }

  private grassMaterial(): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff, 0.78, 0.28);
    material.side = THREE.DoubleSide;
    material.onBeforeCompile = shader => {
      this.applyGrassDeformation(shader);
      this.applyStageClip(shader);
      shader.vertexShader = 'attribute vec2 aGrassTint;\nvarying vec2 vTint;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `
        #include <uv_vertex>
        vTint = aGrassTint;
      `);
      shader.fragmentShader = `
        uniform vec3 uSunDir;
        varying float vBladeT, vWindHighlight, vTrample;
        varying vec2 vTint;
        varying vec3 vGrassWorldPos;
      ` + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        float tip = smoothstep(0.35, 1.0, vBladeT);
        // Linear-sRGB albedo: shaded roots #396329–#4f7d36, leaves #588c34–#89b84a.
        vec3 root = mix(vec3(0.041, 0.125, 0.022), vec3(0.078, 0.205, 0.037), vTint.x);
        vec3 leaf = mix(vec3(0.098, 0.262, 0.034), vec3(0.25, 0.479, 0.068), vTint.x);
        leaf = mix(leaf, vec3(0.31, 0.33, 0.063), tip * smoothstep(0.73, 0.92, vTint.x));
        leaf = mix(leaf, vec3(0.52, 0.36, 0.075), tip * vTint.y);
        diffuseColor.rgb = mix(root, leaf, smoothstep(0.0, 0.96, vBladeT))
          * mix(0.46, 1.0, smoothstep(0.0, 0.52, vBladeT));
        diffuseColor.rgb *= 1.0 - 0.14 * (1.0 - vWindHighlight) * tip;
        diffuseColor.rgb += vec3(0.18, 0.16, 0.035) * vWindHighlight * tip * (1.0 - vTrample);
      `).replace('#include <opaque_fragment>', `
        vec3 viewDir = normalize(cameraPosition - vGrassWorldPos);
        float sss = pow(clamp(dot(-viewDir, uSunDir), 0.0, 1.0), 3.0) * tip;
        outgoingLight += vec3(0.46, 0.52, 0.14) * sss * 0.42;
        #include <opaque_fragment>
      `);
    };
    return material;
  }

  /** Share the silhouette and soft blade normals between the beauty and GTAO passes. */
  private applyGrassDeformation(shader: THREE.WebGLProgramParametersWithUniforms): void {
    Object.assign(shader.uniforms, this.grassUniforms);
    shader.vertexShader = `
      uniform float uTime;
      uniform vec4 uSheepPositions[12];
      uniform vec4 uGrassImpulses[6];
      uniform int uSheepCount;
      varying float vBladeT, vWindHighlight, vTrample;
      varying vec3 vGrassWorldPos;
    ` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `
      #include <beginnormal_vertex>
      ${FIELD_WIND}
      vBladeT = uv.y;
      vWindHighlight = smoothstep(0.18, 0.92, wave);
      vTrample = pressure;
      float height = length(placement[1].xyz);
      bend += windDir * (0.18 * wave * (1.0 - pressure));
      drop += 0.09 * wave * wave * (1.0 - pressure);
      vec3 offset = vec3(bend.x, -drop, bend.y) * (height * position.y * uv.y);
      // The instance axes are orthogonal: project the world offset back into blade space.
      vec3 localOffset = vec3(dot(offset, placement[0].xyz), dot(offset, placement[1].xyz),
                              dot(offset, placement[2].xyz))
        / vec3(dot(placement[0].xyz, placement[0].xyz), height * height,
               dot(placement[2].xyz, placement[2].xyz));
    `).replace('#include <defaultnormal_vertex>', `
      #include <defaultnormal_vertex>
      // The groomed normal follows the tuft orientation independently of its height scale.
      vec3 groomed = normalize(placement[0].xyz) * normal.x + normalize(placement[1].xyz) * normal.y
                   + normalize(placement[2].xyz) * normal.z;
      transformedNormal = mat3(viewMatrix) * (groomed + vec3(bend.x, 0.0, bend.y) * (uv.y * 0.42));
    `).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      transformed += localOffset;
      vGrassWorldPos = (placement * vec4(transformed, 1.0)).xyz;
    `);
    // Undo Three's back-face flip: both sides share the same terrain lighting.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `
      #include <normal_fragment_begin>
      normal *= faceDirection;
    `);
  }

  private buildGrass(): void {
    const positions: number[] = [], normals: number[] = [], uvs: number[] = [];
    const indices: number[] = [];
    for (const [degrees, radius, width, reach, height] of [
      [0, 0.014, 0.018, 0.108, 0.76],
      [118, 0.018, 0.019, 0.135, 1],
      [242, 0.012, 0.016, 0.085, 0.88],
    ]) {
      const angle = THREE.MathUtils.degToRad(degrees);
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const base = positions.length / 3;
      for (const t of [0, 0.55, 1]) {
        const along = radius + reach * t * t;
        for (const side of t === 1 ? [0] : [-1, 1]) {
          const across = side * width * (1 - t * t);
          positions.push(dx * along - dz * across, height * t, dz * along + dx * across);
          normals.push(dx * 0.18 * t, 0.94, dz * 0.18 * t);
          uvs.push(side * 0.5 + 0.5, t);
        }
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.normalizeNormals();
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);

    const capacity = 76000;
    const tints = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    geometry.setAttribute('aGrassTint', tints);
    const mesh = this.batch('Windblown grass', geometry, this.grassMaterial(), capacity);
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    const random = mulberry32(0x65a38f);
    const noise = new ImprovedNoise();
    const { smoothstep, clamp } = THREE.MathUtils;
    const field = this.field;
    const streamLimit = field.streamHalfWidth * 1.05;
    let count = 0;
    for (let attempt = 0; count < capacity && attempt < capacity * 40; attempt++) {
      const x = (random() * 2 - 1) * field.boundsRadius;
      const z = (random() * 2 - 1) * field.boundsRadius;
      // Overlapping island lobes have a shallow interior saddle by the bridge.
      // Reserve the broad paper feather for the perimeter of the diorama.
      const margin = 0.72 * smoothstep(x * x + z * z, 3.2 ** 2, 4.4 ** 2);
      if (!field.isInsideFullIsland(x, z, margin)) continue;
      const bank = field.getStreamDistance(x, z) - streamLimit;
      const path = field.getPathDistance(x, z) - 0.36;
      const wheat = field.getWheatMask(x, z);
      const ground = field.getGroundHeight(x, z);
      // Hedge biomes include open gaps between shrubs. Only exclude submerged banks
      // and the planted wheat interior, including near the bridge approaches.
      if (bank < 0 || path < 0 || ground < field.waterLevel + 0.012) continue;
      const cropEdge = smoothstep(wheat, 0.24, 0.64) * smoothstep(path, 0.48, 0.76);
      if (cropEdge >= 1 || random() < cropEdge) continue;
      let treeDistSq = Infinity;
      for (const tree of this.treeBases) {
        treeDistSq = Math.min(treeDistSq, (x - tree.x) ** 2 + (z - tree.z) ** 2);
      }
      if (treeDistSq < 0.19 ** 2) continue;

      // The field exposes margin tests. Refine the distance only in the feather band.
      let edge = 1;
      if (!field.isInsideFullIsland(x, z, margin + 0.66)) {
        let lo = margin, hi = margin + 0.66;
        for (let j = 0; j < 6; j++) {
          const mid = (lo + hi) * 0.5;
          if (field.isInsideFullIsland(x, z, mid)) lo = mid;
          else hi = mid;
        }
        edge = smoothstep(lo, margin, margin + 0.66);
      }
      const fringe = Math.min(edge, smoothstep(bank, 0, 0.35), smoothstep(path, 0, 0.26), 1 - cropEdge);
      const zone = clamp(0.5 + noise.noise(x * 0.38, z * 0.38, 3.4), 0, 1);
      const shelter = Math.max(1 - smoothstep(treeDistSq, 0.4, 3.8), smoothstep(ground, 0.25, 0.57));
      const accent = random() < 0.08 ? 0.035 : 0;
      const height = (0.15 + 0.095 * zone + 0.045 * random() + 0.055 * shelter + accent)
        * (0.28 + 0.72 * fringe);
      this.dummy.position.set(x, ground - 0.005, z);
      this.dummy.rotation.set(0, random() * TAU, 0);
      const spread = (0.92 + 0.16 * random()) * (0.35 + 0.65 * fringe);
      this.dummy.scale.set(spread, height, spread);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(count, this.dummy.matrix);
      const gold = random() < 0.28 ? smoothstep(wheat, 0, 0.18) : 0;
      tints.setXY(count++, 0.76 * zone + random() * 0.24, gold);
    }
    mesh.count = this.grassFullCount = count;
    this.grassMesh = mesh;

    // r172 GTAO uses a shared scene.overrideMaterial. Draw this one mesh with the
    // matching deformed normal material, then skip its undeformed override draw.
    const normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
    normalMaterial.onBeforeCompile = shader => {
      this.applyGrassDeformation(shader);
      this.applyStageClip(shader, true);
    };
    this.materials.add(normalMaterial);
    let normalPassCount = 0;
    mesh.onBeforeRender = (renderer, scene, camera, geom, override, group) => {
      if (!(override instanceof THREE.MeshNormalMaterial)) return;
      mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
      renderer.renderBufferDirect(camera, scene, geom, normalMaterial, mesh, group);
      normalPassCount = mesh.count;
      mesh.count = 0;
    };
    mesh.onAfterRender = (_renderer, _scene, _camera, _geom, override) => {
      if (override instanceof THREE.MeshNormalMaterial) mesh.count = normalPassCount;
    };
  }

  private riverStone(seed: number): THREE.BufferGeometry {
    const noise = new ImprovedNoise();
    const sphere = new THREE.IcosahedronGeometry(1, 3);
    // Weld the UV seam and shared edges before averaging the deformed normals.
    sphere.deleteAttribute('normal');
    sphere.deleteAttribute('uv');
    const geometry = mergeVertices(sphere);
    sphere.dispose();
    const pos = geometry.getAttribute('position');
    const colors = new THREE.Float32BufferAttribute(pos.count * 3, 3);
    const wet = new THREE.Color(0x57564c), dry = new THREE.Color(0x92897a);
    const moss = new THREE.Color(0x637642);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const relief = noise.noise(x * 1.35 + seed, y * 1.35, z * 1.35);
      const r = 1 + 0.17 * relief;
      const h = y < -0.35 ? -0.35 + (y + 0.35) * 0.45 : y;
      pos.setXYZ(i, x * r + y * 0.08, h * r * (seed === 3 ? 0.76 : 0.64), z * r);
      const upper = THREE.MathUtils.smoothstep(y + relief * 0.3, -0.55, 0.8);
      const grain = noise.noise(x * 13, y * 13 + seed, z * 13);
      this.tint.copy(wet).lerp(dry, upper).lerp(moss, upper * (0.5 + relief * 0.6))
        .multiplyScalar(1 + grain * 0.065);
      colors.setXYZ(i, this.tint.r, this.tint.g, this.tint.b);
    }
    geometry.setAttribute('color', colors);
    geometry.computeVertexNormals();
    return geometry;
  }

  private buildBanks(footings: THREE.Vector3[]): void {

    const reeds = new Carving();
    for (let j = 0; j < 7; j++) {
      const a = j * 2.4, h = 0.22 + this.rng() * 0.25;
      const leaf = (r: number, y: number) => V(Math.cos(a) * r, y, Math.sin(a) * r);
      reeds.stem([leaf(0.026, 0), leaf(0.047, h * 0.61), leaf(0.114, h * 0.92), leaf(0.16, h)],
        [0.012, 0.022, 0.011, 0.001], 3, j % 2 ? 0x819a49 : 0x547c40, 0.48);
    }
    for (let j = 0; j < 2; j++) {
      const h = 0.49 + j * 0.095;
      const base = V(j * 0.038, 0, j * 0.024);
      const head = base.clone().add(V(0.035 - j * 0.07, h, 0.03));
      const end = head.clone().add(V(0.014 - j * 0.022, 0.11, 0.011));
      reeds.stem([base, base.clone().lerp(head, 0.55).add(V(0, 0, -0.023)), head, end],
        [0.009, 0.008, 0.007, 0.003], 5, 0x839451);
      reeds.stem([head, head.clone().lerp(end, 0.13), head.clone().lerp(end, 0.82), end],
        [0.011, 0.021, 0.02, 0.008], 6, 0x995c43);
    }
    const stoneMaterial = this.clay(0xffffff, 0.84, 0.45);
    stoneMaterial.vertexColors = true;
    const stones = [3, 17].map(seed => {
      const mesh = this.batch('Weathered river stones', this.riverStone(seed), stoneMaterial, 12);
      mesh.castShadow = true;
      mesh.count = 0;
      return mesh;
    });
    const rushes = this.batch('Bank reeds and cattails', reeds.geometry(), this.windMaterial(), 12);

    const pose = this.dummy;
    const occupied: THREE.Vector3[] = [...footings];
    // Distribute each bank along the creek, with reeds concentrated near bends.
    const shore = (index: number, total: number, bend: boolean) => {
      const sign = index % 2 ? -1 : 1;
      const center = (z: number) => this.field.getStreamCenterX(z);
      for (let attempt = 0; attempt < 240; attempt++) {
        const u = attempt < 24 ? (index + this.rng()) / total : this.rng();
        const z = -6.4 + u * 12.8;
        const x = center(z) + sign * this.field.streamHalfWidth * (0.9 + 0.42 * this.rng());
        if (bend && Math.abs(center(z - 0.55) + center(z + 0.55) - 2 * center(z)) < 0.054) continue;
        if (!this.field.isInsideFullIsland(x, z, 0.24) || this.field.getPathDistance(x, z) < 0.74
          || occupied.some(p => Math.hypot(x - p.x, z - p.z) < 0.28)) continue;
        const spot = V(x, this.field.getGroundHeight(x, z), z);
        occupied.push(spot);
        return spot;
      }
    };
    // 仅保留桥头 4 块垫石（其余装饰青苔河石已统一实体化进入 PastureDecorations，支持自由移动/转向/收回）
    for (let i = 0; i < footings.length; i++) {
      const p = footings[i];
      if (!p) continue;
      pose.position.set(p.x, this.field.getGroundHeight(p.x, p.z) - 0.015, p.z);
      pose.rotation.set(0.09 * this.rng(), TAU * this.rng(), 0.13 * this.rng());
      const size = 0.125;
      pose.scale.set(size * 1.14, size * 0.42, size * 0.88);
      pose.updateMatrix();
      const mesh = stones[i % stones.length];
      mesh.setMatrixAt(mesh.count++, pose.matrix);
    }

    let reedCount = 0;
    for (let i = 0; i < rushes.count; i++) {
      const p = shore(i, rushes.count, true);
      if (!p) continue;
      pose.position.copy(p);
      pose.position.y -= 0.016;
      pose.rotation.set(0, TAU * this.rng(), 0);
      pose.scale.setScalar(0.74 + this.rng() * 0.35);
      pose.updateMatrix();
      rushes.setMatrixAt(reedCount++, pose.matrix);
    }
    rushes.count = reedCount;
  }

  // ------------------------------------------------------------ cherry trees

  private buildCherryTrees(wood: Carving): void {
    // 西北樱花丘陵（Stage 3 单侧解锁的核心景观）
    const anchors: Array<[number, number, number]> = [
      [-8.4, -2.8, 1.06],
      [-7.2, -1.4, 0.94],
      [-10.2, -2.0, 1.02],
      [-9.0, -5.0, 0.98],
      [-12.0, -4.2, 1.08],
      [-13.4, -2.2, 0.96],
      [-11.2, -6.2, 0.92],
      [-7.8, -6.0, 0.88],
    ];
    const bark = 0xa8795e;
    const blossoms = [0xf7b7c8, 0xfad0dc, 0xf29eb6, 0xffe3ec];

    for (const [ax, az, scale] of anchors) {
      const x = ax + (this.rng() - 0.5) * 0.16;
      const z = az + (this.rng() - 0.5) * 0.16;
      if (!this.clearGround(x, z, 0.8)) continue;
      this.sakuraSpots.push({ x, z });
      this.addTree(x, z, scale, bark, blossoms, wood, true);
    }

    // 中央北坡一株精致小樱花树点缀
    const sx = -1.2;
    const sz = -4.2;
    if (this.clearGround(sx, sz, 0.5)) {
      this.sakuraSpots.push({ x: sx, z: sz });
      this.addTree(sx, sz, 0.68, bark, blossoms, wood, true);
    }
  }

  // -------------------------------------------------------------- green trees

  private buildGreenTrees(wood: Carving): void {
    const anchors: Array<[number, number, number]> = [
      [3.8, -4.2, 1.06],
      [5.8, -3.6, 0.92],
      [2.0, -4.8, 0.85],
      [9.4, -6.4, 0.95],
      [11.4, 3.2, 1.02],
      [10.2, 7.6, 0.94],
      [4.2, 7.2, 0.9],
      [-5.2, 2.2, 1.0],
      [-7.0, 1.8, 0.88],
      [-4.2, 3.4, 0.92],
    ];
    const bark = 0x9a7358;
    const greens = [0x57883e, 0x709b48, 0x456f36, 0x82a855];

    for (const [ax, az, scale] of anchors) {
      const x = ax + (this.rng() - 0.5) * 0.14;
      const z = az + (this.rng() - 0.5) * 0.14;
      if (!this.clearGround(x, z, 0.6)) continue;
      if (this.field.getWheatMask(x, z) > 0.25) continue;
      this.addTree(x, z, scale, bark, greens, wood, false);
    }
  }

  private addTree(
    x: number,
    z: number,
    scale: number,
    bark: number,
    palette: number[],
    wood: Carving,
    cherry: boolean,
  ): void {
    const base = V(x, this.groundY(x, z), z);
    this.treeBases.push(base);
    const yaw = this.rng() * TAU;
    const h = scale * (1.04 + this.rng() * 0.26);
    const point = (r: number, y: number, angle: number) =>
      base.clone().add(V(Math.cos(angle) * r * scale, y * h, Math.sin(angle) * r * scale));
    const spine = [base, point(0.025, 0.16, yaw), point(0.09, 0.47, yaw),
      point(0.14, 0.74, yaw + 0.4), point(0.22, 1.23, yaw + 0.7)];
    wood.stem(spine, [0.21, 0.124, 0.1, 0.083, 0.034].map(r => r * scale), 8, bark);
    for (let i = 0; i < 4; i++) {
      const a = yaw + i * 1.56 + this.rng() * 0.48;
      const toe = point(0.32 + this.rng() * 0.12, 0, a + 0.25);
      toe.y = this.field.getGroundHeight(toe.x, toe.z) - 0.016;
      wood.stem([spine[1], point(0.14, 0.06, a), toe],
        [0.097, 0.067, 0.013].map(r => r * scale), 6, bark);
    }

    const lobes: CrownLobe[] = [];
    const radius = scale * (cherry ? 0.51 : 0.57);
    const lobe = (center: THREE.Vector3, size: number) => lobes.push({
      center, radii: V(1.15, 0.72 + this.rng() * 0.16, 0.91).multiplyScalar(radius * size),
      color: palette[Math.floor(this.rng() * palette.length)], yaw: this.rng() * TAU, phase: 0, sway: 0,
    });
    lobe(spine[4], 1.05);
    const forks = 2 + Math.floor(this.rng() * 3);
    for (let i = 0; i < forks; i++) {
      const a = yaw + (i + 0.4 * this.rng()) * TAU / forks;
      const tip = point(0.38 + this.rng() * 0.28, 0.86 + this.rng() * 0.42, a);
      wood.stem([spine[2 + i % 2], point(0.24, 0.76 + i * 0.046, a - 0.17), tip],
        [0.072, 0.054, 0.021].map(r => r * scale), 7, bark);
      lobe(tip, 0.73 + this.rng() * 0.25);
      lobe(tip.clone().lerp(spine[4], 0.45).add(V(0, 0.19 * scale, 0)), 0.78);
    }
    if (cherry) this.canopies.push({ x: spine[4].x, y: spine[4].y, z: spine[4].z, r: radius });
    const phase = this.rng() * TAU;
    const sway = 0.015 + this.rng() * 0.01;
    for (const lobe of lobes) {
      lobe.phase = phase;
      lobe.sway = sway;
      this.lobes[cherry ? 'cherry' : 'green'].push(lobe);
    }
  }

  // ------------------------------------------------------------------- hedge

  private buildHedge(): void {
    const palette = [0x396437, 0x48783a, 0x598842];
    const spots: Array<{ x: number; z: number }> = [];
    let attempts = 0;

    while (spots.length < 24 && attempts < 4000) {
      attempts++;
      const east = this.rng() < 0.62;
      const x = east ? 5.0 + this.rng() * 3.4 : -0.4 + this.rng() * 8.2;
      const z = east ? 0.6 + this.rng() * 4.6 : -5.6 + this.rng() * 2.9;
      if (this.field.getHedgeMask(x, z) <= 0.35) continue;
      if (!this.clearGround(x, z, 0.25)) continue;
      if (spots.some((spot) => Math.hypot(spot.x - x, spot.z - z) < 0.5)) continue;
      spots.push({ x, z });
    }

    for (const { x, z } of spots) {
      const color = palette[Math.floor(this.rng() * palette.length)];
      const radius = 0.26 + this.rng() * 0.22;
      this.lobes.hedge.push({
        center: new THREE.Vector3(x, this.groundY(x, z) + radius * 0.72, z),
        radii: new THREE.Vector3(radius * (0.9 + this.rng() * 0.25), radius * (0.8 + this.rng() * 0.35), radius),
        yaw: this.rng() * TAU, color, phase: x + z, sway: 0.008,
      });
    }
  }

  private foliageMaterial(kind: FoliageKind, stamp: THREE.Texture): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff, 0.96, 0.42);
    material.map = stamp;
    material.alphaTest = 0.48;
    material.side = THREE.DoubleSide;
    material.customProgramCacheKey = () => 'foliage-cards-crisp';
    material.onBeforeCompile = (shader) => {
      this.applyStageClip(shader);
      shader.uniforms.uTime = this.time;
      shader.uniforms.uGlow = { value: new THREE.Color(kind === 'cherry' ? 0xffb7be : 0xd0e87e) };
      shader.vertexShader = `
        uniform float uTime;
        attribute vec2 crownWind;
        attribute vec3 crownCenter;
        varying float vCrownHeight;
      ` + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <defaultnormal_vertex>', `
        #include <defaultnormal_vertex>
        vec3 crownVertex = (instanceMatrix * vec4(position, 1.0)).xyz;
        vec3 radial = normalize(crownVertex - crownCenter);
        vCrownHeight = radial.y;
        transformedNormal = normalMatrix * radial;
      `).replace('#include <begin_vertex>', `
        #include <begin_vertex>
        float wind = sin(uTime * 0.9 + crownWind.x) * crownWind.y;
        wind += sin(2.6 * uTime + dot(instanceMatrix[3].xyz, vec3(17.,29.,13.))) * uv.y * 0.009;
        transformed += inverse(mat3(instanceMatrix)) * vec3(wind, 0.0, wind * 0.36);
      `);
      shader.fragmentShader = 'uniform vec3 uGlow; varying float vCrownHeight;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `
        #include <normal_fragment_begin>
        normal = normalize(vNormal);
      `).replace('#include <color_fragment>', `
        #include <color_fragment>
        diffuseColor.rgb *= mix(vec3(0.80,0.72,0.72), vec3(1.08,1.05,0.99),
                                smoothstep(-0.85, 0.9, vCrownHeight));
      `).replace('#include <opaque_fragment>', `
        #if NUM_DIR_LIGHTS > 0
          vec3 eye = normalize(vViewPosition);
          float backlight = smoothstep(0.1, 0.9, dot(-eye, directionalLights[0].direction));
          outgoingLight += uGlow * directionalLights[0].color * backlight * 0.045;
        #endif
        #include <opaque_fragment>
      `);
    };
    return material;
  }

  private buildFoliage(): void {
    const blossom = paintCluster(true);
    const leaf = paintCluster(false);
    this.textures.add(blossom).add(leaf);
    const random = mulberry32(0x3fbc47); // Independent of wheat, flowers and petal positions.
    const up = new THREE.Vector3(0, 1, 0);
    const front = new THREE.Vector3(0, 0, 1);
    const offset = new THREE.Vector3();
    const radial = new THREE.Vector3();
    const pose = new THREE.Object3D();
    for (const kind of ['cherry', 'green', 'hedge'] as const) {
      const lobes = this.lobes[kind];
      if (!lobes.length) continue;
      const innerCount = kind === 'hedge' ? 22 : 30;
      const outerCount = kind === 'hedge' ? 46 : 64;
      const perLobe = innerCount + outerCount;
      const geometry = this.keep(new THREE.PlaneGeometry(1, 1));
      const cards = new THREE.InstancedMesh(
        geometry,
        this.foliageMaterial(kind, kind === 'cherry' ? blossom : leaf),
        lobes.length * perLobe,
      );
      cards.name = kind + ' clusters';
      const centers = new Float32Array(cards.count * 3);
      const winds = new Float32Array(cards.count * 2);
      lobes.forEach((lobe, i) => {
        for (let j = 0; j < perLobe; j++) {
          const index = i * perLobe + j;
          const isInner = j < innerCount;
          const layerIdx = isInner ? j : j - innerCount;
          const layerTotal = isInner ? innerCount : outerCount;
          const y = 1 - 2 * (layerIdx + 0.15 + 0.7 * random()) / layerTotal;
          const ring = Math.sqrt(1 - y * y);
          const angle = layerIdx * 2.39996 + i * 1.7 + (isInner ? 0.8 : 0) + random() * 0.25;
          offset.set(Math.cos(angle) * ring, y, Math.sin(angle) * ring)
            .multiply(lobe.radii).applyAxisAngle(up, lobe.yaw);
          radial.copy(offset).normalize();
          const radiusScale = isInner ? (0.42 + random() * 0.30) : (0.84 + random() * 0.18);
          pose.position.copy(lobe.center).addScaledVector(offset, radiusScale);
          pose.quaternion.setFromUnitVectors(front, radial);
          pose.rotateZ(random() * TAU);
          pose.rotateX((random() - 0.5) * 1.15);
          const size = lobe.radii.z * (isInner ? (0.68 + 0.24 * random()) : (0.56 + 0.24 * random()));
          pose.scale.set(size, size * (0.85 + random() * 0.25), size);
          pose.updateMatrix();
          cards.setMatrixAt(index, pose.matrix);
          const shade = isInner ? (0.76 + random() * 0.13) : (0.93 + random() * 0.15);
          cards.setColorAt(index, this.tint.setHex(lobe.color).multiplyScalar(shade));
          lobe.center.toArray(centers, index * 3);
          winds.set([lobe.phase, lobe.sway], index * 2);
        }
      });
      geometry.setAttribute('crownWind', new THREE.InstancedBufferAttribute(winds, 2));
      geometry.setAttribute('crownCenter', new THREE.InstancedBufferAttribute(centers, 3));
      cards.castShadow = cards.receiveShadow = true;
      this.group.add(cards);
      this.instanced.push(cards);
      lobes.length = 0;
    }
  }

  // ------------------------------------------------------------------- wheat

  private wheatPlant(): THREE.BufferGeometry {
    const plant = new Carving(true);
    plant.stem([
      V(0, 0, 0), V(0, 0.22, 0), V(0.002, 0.23, 0), V(0.012, 0.46, 0),
      V(0.032, 0.59, 0), V(0.066, 0.68, 0), V(0.116, 0.723, 0), V(0.16, 0.72, 0),
    ], [0.008, 0.007, 0.008, 0.006, 0.0055, 0.005, 0.0045, 0.0045], 6, 0xd9b352);

    // Folded ribbon leaves have a raised midrib and taper back to a point.
    for (let j = 0; j < 3; j++) {
      const angle = j * 2.4 + 0.8;
      const rings = [];
      for (let k = 0; k <= 5; k++) {
        const t = k / 5;
        const reach = (0.24 - j * 0.025) * t;
        const width = 0.001 + 0.016 * Math.sin(Math.PI * t) * (1.3 - t);
        const x = j * 0.004 + Math.cos(angle) * reach, z = Math.sin(angle) * reach;
        const y = 0.15 + j * 0.105 + 0.27 * t - 0.29 * t * t;
        rings.push([V(x, y + width * 0.34, z),
          V(x - Math.sin(angle) * width, y, z + Math.cos(angle) * width),
          V(x, y - 0.001, z), V(x + Math.sin(angle) * width, y, z - Math.cos(angle) * width)]);
      }
      plant.loft(rings, 0xd9b352);
    }

    const spike = (t: number) => V(0.16 + 0.135 * t, 0.72 - 0.043 * t - 0.11 * t * t, 0.012 * t);
    plant.stem([spike(0), spike(0.5), spike(1)], [0.005, 0.0045, 0.003], 4, 0xecc55b);
    for (let j = 0; j < 12; j++) {
      const t = j / 12, angle = j * 2.4;
      const base = spike(t);
      const belly = spike(t + 0.065).add(V(0.012, 0.017 * Math.cos(angle), 0.021 * Math.sin(angle)));
      const tip = belly.clone().add(V(0.023, -0.019, 0.009 * Math.sin(angle)));
      plant.stem([base, belly, tip], [0.004, 0.016 * (1 - 0.28 * t), 0.002], 5,
        j % 3 ? 0xecc55b : 0xf8df8b);
      if (j % 2 === 0) {
        plant.stem([tip, tip.clone().add(V(0.052, -0.044 - t * 0.022, 0.024 * Math.sin(angle)))],
          [0.0018, 0.0003], 3, 0xf8df8b);
      }
    }
    const geometry = plant.geometry();
    const positions = geometry.getAttribute('position'), colors = geometry.getAttribute('color');
    const green = new THREE.Color(0x9bb058);
    for (let i = 0; i < positions.count; i++) {
      const mix = 1 - THREE.MathUtils.smoothstep(positions.getY(i), 0, 0.54);
      this.tint.fromBufferAttribute(colors, i).lerp(green, mix);
      colors.setXYZ(i, this.tint.r, this.tint.g, this.tint.b);
    }
    return geometry;
  }

  private applyWheatDeformation(
    shader: THREE.WebGLProgramParametersWithUniforms,
    emitGoldVarying = false,
  ): void {
    Object.assign(shader.uniforms, this.grassUniforms);
    shader.vertexShader = `
      uniform float uTime;
      uniform vec4 uSheepPositions[12];
      uniform vec4 uGrassImpulses[6];
      uniform int uSheepCount;
      ${emitGoldVarying ? 'varying float vGold;' : ''}
    ` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `
      #include <beginnormal_vertex>
      ${FIELD_WIND}
      float flex = smoothstep(0.05, 0.75, position.y);
      float head = smoothstep(0.13, 0.24, position.x) * smoothstep(0.52, 0.57, position.y);
      // The hanging spike moves with its attachment even below the stem tip.
      flex = mix(flex, 1.0, head);
      vec2 lean = bend * 0.38;
      vec2 drift = lean * flex + windDir * head * sin(front * 3.1 + uTime * 4.2) * 0.009;
      vec3 shift = vec3(drift.x, -0.12 * drop * flex, drift.y);
      ${emitGoldVarying ? 'vGold = flex;' : ''}
    `).replace('#include <defaultnormal_vertex>', `
      #include <defaultnormal_vertex>
      vec3 slope = mat3(viewMatrix) * vec3(lean.x, 0., lean.y);
      transformedNormal -= viewMatrix[1].xyz * dot(transformedNormal, slope) * (1.0 - head);
    `).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      transformed += transpose(mat3(placement)) * shift / dot(placement[0].xyz, placement[0].xyz);
    `);
  }

  private wheatMaterial(): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff, 0.84, 0.42);
    material.vertexColors = true;
    material.onBeforeCompile = shader => {
      this.applyStageClip(shader);
      this.applyWheatDeformation(shader, true);
      shader.fragmentShader = 'varying float vGold;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        #if NUM_DIR_LIGHTS > 0
          float through = smoothstep(0.05, 0.95, dot(-normalize(vViewPosition), directionalLights[0].direction));
          outgoingLight += vec3(0.35, 0.21, 0.045) * directionalLights[0].color * through * vGold * 0.25;
        #endif
        #include <opaque_fragment>
      `);
    };
    return material;
  }

  private buildWheat(): void {
    const mesh = this.batch('Ripening wheat', this.wheatPlant(), this.wheatMaterial(), 900);
    mesh.frustumCulled = false;
    let count = 0;
    for (let attempt = 0; count < 900 && attempt < 48000; attempt++) {
      const x = 1.6 + this.rng() * 8.2, z = 1.8 + this.rng() * 6.8;
      if (this.field.getWheatMask(x, z) <= 0.25 || !this.field.isInPlaceableZone(x, z, { radius: 0.15, allowWheat: true, useFullIsland: true })) continue;
      this.dummy.position.set(x, this.groundY(x, z), z);
      this.dummy.rotation.set(0, this.rng() * TAU, 0);
      this.dummy.scale.setScalar(0.78 + this.rng() * 0.43);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(count++, this.dummy.matrix);
    }
    mesh.count = count;

    // 与草海同款：为 GTAO 深度/法线通道提供同步风弯的 normalMaterial，彻底消除背后栅栏 AO 透印到麦穗上的半透明假象。
    const normalMaterial = new THREE.MeshNormalMaterial();
    normalMaterial.onBeforeCompile = shader => {
      this.applyWheatDeformation(shader, false);
      this.applyStageClip(shader, true);
    };
    this.materials.add(normalMaterial);
    let normalPassCount = 0;
    mesh.onBeforeRender = (renderer, scene, camera, geom, override, group) => {
      if (!(override instanceof THREE.MeshNormalMaterial)) return;
      mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
      renderer.renderBufferDirect(camera, scene, geom, normalMaterial, mesh, group);
      normalPassCount = mesh.count;
      mesh.count = 0;
    };
    mesh.onAfterRender = (_renderer, _scene, _camera, _geom, override) => {
      if (override instanceof THREE.MeshNormalMaterial) mesh.count = normalPassCount;
    };
  }

  // ------------------------------------------------------------------ daisies

  private buildDaisies(): void {
    const clusters: Array<{ x: number; y: number; z: number }> = [];
    let attempts = 0;
    while (clusters.length < 48 && attempts < 12000) {
      attempts++;
      const x = -15.5 + this.rng() * 31;
      const z = -12.5 + this.rng() * 25;
      if (this.field.getBiomeAt(x, z) !== 'meadow') continue;
      if (!this.field.isInPlaceableZone(x, z, { radius: 0.48, useFullIsland: true })) continue;
      if (clusters.some((c) => Math.hypot(c.x - x, c.z - z) < 1.35)) continue;
      clusters.push({ x, y: this.groundY(x, z), z });
      this.daisySpots.push({ x, z });
    }

    const flowers: DaisyState[] = [];
    for (const cluster of clusters) {
      const count = 3 + Math.floor(this.rng() * 3);
      for (let i = 0; i < count; i++) {
        const angle = this.rng() * TAU;
        const distance = 0.12 + this.rng() * 0.26;
        const x = cluster.x + Math.cos(angle) * distance;
        const z = cluster.z + Math.sin(angle) * distance;
        if (!this.field.isInPlaceableZone(x, z, { radius: 0.12, useFullIsland: true })) continue;
        flowers.push({
          x,
          y: this.field.getGroundHeight(x, z) - 0.03,
          z,
          scale: 0.85 + this.rng() * 0.4,
          rotation: this.rng() * TAU,
        });
      }
    }
    if (flowers.length === 0) return;

    const bloom = new Carving();
    const top = V(0.014, 0.145, 0);
    bloom.stem([V(0, 0, 0), V(0.004, 0.083, 0.004), top], [0.008, 0.006, 0.005], 5, 0x819f54);
    for (const side of [-1, 1]) {
      bloom.stem([V(0, 0.051, 0), V(side * 0.043, 0.063, 0.009), V(side * 0.081, 0.089, 0.012)],
        [0.004, 0.014, 0.001], 4, 0x8fbf66, 1.5);
    }
    for (let j = 0; j < 7; j++) {
      const a = j * TAU / 7;
      const petal = (r: number, lift: number) => top.clone().add(V(Math.cos(a) * r, lift, Math.sin(a) * r));
      bloom.stem([petal(0.012, 0), petal(0.04, 0.001), petal(0.071, 0.011), petal(0.084, 0.015)],
        [0.004, 0.007, 0.006, 0.0025], 6, j % 2 ? 0xffefaf : 0xfff6cc, 3.3);
    }
    bloom.stem([top, top.clone().add(V(0, 0.014, 0)), top.clone().add(V(0, 0.021, 0))],
      [0.026, 0.024, 0.012], 8, 0xf4c542);
    const mesh = this.batch('Cupped daisies', bloom.geometry(), this.carvedMaterial(), flowers.length);
    flowers.forEach((flower, i) => {
      this.dummy.position.set(flower.x, flower.y, flower.z);
      this.dummy.rotation.set(0.1, flower.rotation, 0.08);
      this.dummy.scale.setScalar(flower.scale);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
    });
  }

  // ------------------------------------------------------------- falling petals

  private buildPetals(): void {
    // Eight outline vertices around a raised midrib. The shorter vertex between
    // the two rounded lobes cuts the characteristic notch into the distal edge.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.13, 0, 0, 0, -1, -0.46, 0.03, -0.45, -0.64, 0.10, 0.38,
      -0.32, 0.17, 0.84, -0.04, 0.06, 0.63, 0.29, 0.13, 0.88,
      0.63, 0.075, 0.43, 0.47, 0.025, -0.32,
    ], 3));
    const colors = [];
    for (const color of [0xffe5ec, 0xf4b9ca, 0xffd3df, 0xffe5ec, 0xfff3f2,
      0xffe4e9, 0xfff4f2, 0xffe7ed, 0xffd7e2]) {
      this.tint.setHex(color);
      colors.push(this.tint.r, this.tint.g, this.tint.b);
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const indices = [];
    for (let i = 1; i <= 8; i++) indices.push(0, i, i % 8 + 1);
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = this.carvedMaterial();
    material.side = THREE.DoubleSide;
    const mesh = this.batch('Falling cherry petals', geometry, material, 72);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.userData.skipAO = true;
    mesh.frustumCulled = false;

    const fallback: Canopy = { x: 0, y: 4, z: 0, r: 1 };
    for (let i = 0; i < mesh.count; i++) {
      const petal: PetalState = {
        state: 'falling', canopy: this.canopies[i % this.canopies.length] ?? fallback,
        x: 0, y: 0, z: 0, localX: 0, localY: 0, localZ: 0, sheepIndex: -1, remaining: 0,
        speed: 0.22 + this.rng() * 0.22, phase: this.rng() * TAU, spin: 0.7 + this.rng(),
        size: 0.036 + this.rng() * 0.025, tumble: this.rng() * TAU,
      };
      this.respawnPetal(petal);
      petal.y = THREE.MathUtils.lerp(petal.y, this.field.getGroundHeight(petal.x, petal.z) + 0.1, this.rng());
      this.petals.push(petal);
    }
    this.petalMesh = mesh;
    this.updatePetals(0, 0);
  }

  private respawnPetal(p: PetalState): void {
    const angle = this.rng() * TAU, radius = p.canopy.r * Math.sqrt(this.rng());
    p.x = p.canopy.x + Math.cos(angle) * radius;
    p.z = p.canopy.z + Math.sin(angle) * radius;
    p.y = p.canopy.y + (this.rng() - 0.25) * 0.32;
    p.state = 'falling';
    p.sheepIndex = -1;
    p.remaining = 0;
  }

  private fallPetal(p: PetalState, dt: number, elapsed: number): void {
    const orbit = elapsed * 0.92 + p.phase;
    const flutter = Math.sin(elapsed * 2.15 + p.phase * 1.7);
    const gust = 0.5 + 0.5 * Math.sin(elapsed * 0.52 + p.x * 0.35 + p.z * 0.22);
    p.tumble += dt * (p.spin * (0.72 + 0.55 * Math.abs(flutter)));
    // Soft gliding arc along the pasture breeze with gentle figure-8 side sway.
    p.x += dt * (0.12 + 0.16 * gust + 0.28 * Math.cos(orbit) + 0.10 * flutter);
    p.z += dt * (0.04 + 0.08 * gust + 0.22 * Math.sin(orbit * 0.85) - 0.08 * Math.cos(orbit * 1.7));
    // Slide off the fleece before resuming the normal descending spiral.
    if (p.sheepIndex >= 0 && p.remaining > 0) {
      const impulse = p.remaining / 0.65;
      p.x += Math.cos(p.phase) * impulse * dt * 1.1;
      p.z += Math.sin(p.phase) * impulse * dt * 1.1;
      p.y += impulse * dt * 0.56;
      p.remaining -= dt;
    }
    // Buoyant glide: petals dip slower when tilting flat against the breeze.
    p.y -= dt * p.speed * (0.76 + 0.34 * (0.5 + 0.5 * Math.sin(orbit * 1.6)));

    const slots = this.grassUniforms.uSheepPositions.value;
    for (let i = 0; i < this.grassUniforms.uSheepCount.value; i++) {
      const s = slots[i];
      if (p.sheepIndex === i || s.w <= 0.5 || this.sheepShake[i]) continue;
      const dx = p.x - s.x, dz = p.z - s.z, dy = p.y - this.sheepCenterY[i];
      if (dx * dx + dz * dz >= 0.34 ** 2 || dy < 0.10 || dy > 0.44) continue;
      const cos = Math.cos(this.sheepYaw[i]), sin = Math.sin(this.sheepYaw[i]);
      const lx = cos * dx - sin * dz, lz = sin * dx + cos * dz;
      const back = 1 - (lx / 0.235) ** 2 - ((lz + 0.04) / 0.31) ** 2;
      const head = 1 - (lx / 0.14) ** 2 - ((lz - 0.22) / 0.14) ** 2;
      const surface = Math.max(back > 0 ? 0.14 + 0.23 * Math.sqrt(back) : 0,
        head > 0 ? 0.23 + 0.19 * Math.sqrt(head) : 0);
      if (dy > surface) continue;
      p.state = 'sheep';
      p.sheepIndex = i;
      p.localX = lx;
      p.localY = surface;
      p.localZ = lz;
      p.y = this.sheepCenterY[i] + surface;
      p.remaining = 4.5 + this.rng() * 3.5;
      return;
    }

    const field = this.field;
    const water = field.getStreamDistance(p.x, p.z) < field.streamHalfWidth * 0.95;
    const surface = water ? field.waterLevel + 0.015 : field.getGroundHeight(p.x, p.z) + 0.025;
    if (p.y > surface) return;
    p.y = surface;
    p.state = water ? 'water' : 'ground';
    p.remaining = 3.5 + this.rng() * (water ? 2 : 2.5);
    if (water) {
      p.localX = p.x - field.getStreamCenterX(p.z);
      this.waterSplashHandler?.(p.x, p.z, 0.26);
    } else {
      // Sample the slope once on landing. localX/Z hold pitch and roll at rest.
      p.localX = -Math.atan2(field.getGroundHeight(p.x, p.z + 0.05) + 0.025 - surface, 0.05);
      p.localZ = Math.atan2(field.getGroundHeight(p.x + 0.05, p.z) + 0.025 - surface, 0.05);
    }
  }

  private updatePetals(dt: number, elapsed: number): void {
    const mesh = this.petalMesh;
    if (!mesh || this.canopies.length === 0) return;
    const pose = this.dummy;
    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      let size = p.size;
      if (p.state === 'falling') this.fallPetal(p, dt, elapsed);
      if (p.state === 'sheep') {
        const index = p.sheepIndex;
        if (index < this.grassUniforms.uSheepCount.value) {
          const sheep = this.grassUniforms.uSheepPositions.value[index];
          const yaw = this.sheepYaw[index], cos = Math.cos(yaw), sin = Math.sin(yaw);
          p.x = sheep.x + cos * p.localX + sin * p.localZ;
          p.y = this.sheepCenterY[index] + p.localY;
          p.z = sheep.z - sin * p.localX + cos * p.localZ;
          pose.rotation.set(0.08, p.phase + yaw, 0.04);
        }
        p.remaining -= dt;
        if (index >= this.grassUniforms.uSheepCount.value || this.sheepShake[index] || p.remaining <= 0) {
          // Keep the former host index until respawn so the wool cannot catch it again.
          p.state = 'falling';
          p.remaining = 0.65;
          p.tumble = 0;
        }
      }
      if (p.state === 'water' || p.state === 'ground') {
        if (p.state === 'water') {
          p.z += dt * (0.11 + p.speed * 0.24);
          p.x = this.field.getStreamCenterX(p.z) + p.localX;
          pose.rotation.set(0, p.phase + elapsed * 0.12, 0);
        } else {
          pose.rotation.set(p.localX + 0.028 * Math.sin(p.phase), 0, p.localZ);
          pose.rotateY(p.phase);
        }
        p.remaining -= dt;
        size *= THREE.MathUtils.smoothstep(p.remaining, 0, 0.85);
        if (p.remaining <= 0) this.respawnPetal(p);
      }
      if (p.state === 'falling') pose.rotation.set(p.tumble, p.tumble * 0.62, p.tumble * 1.1);
      pose.position.set(p.x, p.y, p.z);
      pose.scale.setScalar(size);
      pose.updateMatrix();
      mesh.setMatrixAt(i, pose.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------------- clouds

  private buildClouds(): void {
    // 局部包围盒轻量 3D 体积云 Raymarching：
    // 多个云团在 3D 空间 Smooth-Union 平滑融合 + 3 层 FBM 绒絮噪点 + Beer-Lambert 阳光透射吸收，
    // 呈现出真正的半透明绒状蓬松云朵——无几何球缝、无碎纸片、俯视平视皆具柔和立体体积感。
    const boxHalf = new THREE.Vector3(2.2, 1.25, 1.55);
    const boxGeom = this.keep(new THREE.BoxGeometry(boxHalf.x * 2, boxHalf.y * 2, boxHalf.z * 2));

    const createVolumeCloudMaterial = (seed: number, flipX: number) => {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.BackSide,
        uniforms: {
          uTime: this.time,
          uSunDir: this.cloudSunDir,
          uLit: this.cloudLitColor,
          uShade: this.cloudShadeColor,
          uRim: this.cloudRimColor,
          uBoxHalf: { value: boxHalf },
          uSeed: { value: seed },
          uFlipX: { value: flipX },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          varying vec3 vCamLocal;
          varying float vEyeDist;
          void main() {
            vLocalPos = position;
            vec4 worldPos = modelMatrix * vec4(position, 1.0);
            vEyeDist = length(cameraPosition - worldPos.xyz);
            vCamLocal = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime, uSeed, uFlipX;
          uniform vec3 uSunDir, uLit, uShade, uRim, uBoxHalf;
          varying vec3 vLocalPos;
          varying vec3 vCamLocal;
          varying float vEyeDist;

          float cHash(vec3 p) {
            p = fract(p * 0.1031);
            p += dot(p, p.yzx + 33.33);
            return fract((p.x + p.y) * p.z);
          }

          float cNoise(vec3 p) {
            vec3 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            vec4 a = vec4(cHash(i), cHash(i + vec3(1, 0, 0)),
                          cHash(i + vec3(0, 1, 0)), cHash(i + vec3(1, 1, 0)));
            i.z += 1.0;
            vec4 b = vec4(cHash(i), cHash(i + vec3(1, 0, 0)),
                          cHash(i + vec3(0, 1, 0)), cHash(i + vec3(1, 1, 0)));
            vec4 v = mix(a, b, f.z);
            return mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
          }

          // 3 层 3D FBM：大绒块 + 中棉絮 + 细腻毛绒边缘。
          float cFbm(vec3 p) {
            float v = 0.56 * cNoise(p);
            v += 0.29 * cNoise(p * 2.13 + vec3(13.1, 7.4, 5.2));
            v += 0.15 * cNoise(p * 4.45 + vec3(2.7, 19.3, 11.8));
            return v;
          }

          float smin(float a, float b, float k) {
            float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
            return mix(b, a, h) - k * h * (1.0 - h);
          }

          float ellipSdf(vec3 p, vec3 c, vec3 r) {
            vec3 q = (p - c) / r;
            return (length(q) - 1.0) * min(r.x, min(r.y, r.z));
          }

          // 局部 3D 云密度：不规则平滑融合积云骨架 + 细腻绒絮边缘侵蚀。
          float sampleDensity(vec3 p) {
            vec3 q = vec3(p.x * uFlipX, p.y, p.z);
            // 7 个错落云团平滑融合，呈平底蓬顶、带小云尾的自然轮廓。
            float d = ellipSdf(q, vec3(-0.08, 0.14, 0.02), vec3(0.84, 0.62, 0.72));
            d = smin(d, ellipSdf(q, vec3(0.66, 0.04, -0.06), vec3(0.68, 0.48, 0.58)), 0.36);
            d = smin(d, ellipSdf(q, vec3(-0.74, -0.02, 0.10), vec3(0.66, 0.44, 0.56)), 0.36);
            d = smin(d, ellipSdf(q, vec3(0.18, 0.02, 0.44), vec3(0.58, 0.42, 0.48)), 0.32);
            d = smin(d, ellipSdf(q, vec3(-0.22, 0.00, -0.42), vec3(0.56, 0.40, 0.48)), 0.32);
            d = smin(d, ellipSdf(q, vec3(-0.34, 0.38, -0.04), vec3(0.48, 0.38, 0.44)), 0.30);
            d = smin(d, ellipSdf(q, vec3(1.26, -0.04, 0.14), vec3(0.36, 0.26, 0.32)), 0.26);
            // 底部略微收平，更有真实积云感。
            float flatBottom = -(q.y + 0.42);
            d = max(d, flatBottom - 0.18);

            // 3D FBM 雕琢出撕松的绒状棉絮质感与缓慢翻涌。
            vec3 drift = vec3(uTime * 0.11, -uTime * 0.04, uTime * 0.05) + vec3(uSeed * 7.3, uSeed * 3.1, uSeed * 5.7);
            float fbm = cFbm(p * 1.85 + drift);
            float wisp = cNoise(p * 5.2 - drift * 1.4);
            float shape = -d - (0.34 - fbm * 0.52) - (0.5 - wisp) * 0.11;

            // 包围盒边缘平滑归零，绝不裁出硬边。
            vec3 edge = smoothstep(uBoxHalf, uBoxHalf * 0.72, abs(p));
            float boxFade = edge.x * edge.y * edge.z;
            return max(0.0, shape) * boxFade * 2.15;
          }

          vec2 rayBox(vec3 ro, vec3 rd, vec3 bHalf) {
            vec3 invD = 1.0 / rd;
            vec3 t0 = (-bHalf - ro) * invD;
            vec3 t1 = (bHalf - ro) * invD;
            vec3 tmin = min(t0, t1);
            vec3 tmax = max(t0, t1);
            float nearT = max(max(tmin.x, tmin.y), tmin.z);
            float farT = min(min(tmax.x, tmax.y), tmax.z);
            return vec2(max(nearT, 0.0), farT);
          }

          void main() {
            vec3 ro = vCamLocal;
            vec3 rd = normalize(vLocalPos - vCamLocal);
            vec2 hit = rayBox(ro, rd, uBoxHalf);
            if (hit.y <= hit.x) discard;

            const int STEPS = 22;
            float marchLen = hit.y - hit.x;
            float stepSize = marchLen / float(STEPS);
            // 轻量蓝噪式抖动消除分层条纹。
            float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) + uSeed * 19.1) * 43758.5453);
            float t = hit.x + jitter * stepSize;

            vec3 sunDir = normalize(uSunDir);
            float cosTheta = dot(rd, sunDir);
            float forwardScatter = pow(max(cosTheta, 0.0), 4.0) * 0.42;

            vec3 accumColor = vec3(0.0);
            float transmittance = 1.0;

            for (int i = 0; i < STEPS; i++) {
              vec3 pos = ro + rd * t;
              float dens = sampleDensity(pos);
              if (dens > 0.01) {
                // 沿太阳方向 2 步光路吸收，形成饱满立体的顶亮底柔明暗层次。
                float d1 = sampleDensity(pos + sunDir * 0.26);
                float d2 = sampleDensity(pos + sunDir * 0.62);
                float lightDepth = (d1 * 0.28 + d2 * 0.42);
                float sunTrans = exp(-lightDepth * 1.45);
                // 柔和高度天光与棉花糖柔光散射（Powder 效应）。
                float heightLight = smoothstep(-0.48, 0.55, pos.y);
                float lightMix = clamp(sunTrans * 0.78 + heightLight * 0.28, 0.0, 1.0);
                vec3 scatterCol = mix(uShade, uLit, lightMix);
                scatterCol += uRim * (forwardScatter * sunTrans * 0.55);

                float stepAlpha = 1.0 - exp(-dens * stepSize * 1.55);
                accumColor += transmittance * scatterCol * stepAlpha;
                transmittance *= (1.0 - stepAlpha);
                if (transmittance < 0.03) break;
              }
              t += stepSize;
            }

            float camFade = smoothstep(2.6, 6.8, vEyeDist);
            float alpha = clamp((1.0 - transmittance) * 0.90 * camFade, 0.0, 0.92);
            if (alpha < 0.006) discard;
            // 解除预乘后交给 NormalBlending，线性 HDR 由 OutputPass 统一 ACES + sRGB。
            vec3 finalCol = accumColor / max(1.0 - transmittance, 0.001);
            gl_FragColor = vec4(finalCol, alpha);
          }
        `,
      });
      this.materials.add(mat);
      return mat;
    };

    // 预设 5 条错落航道：高低大小错落，全程可见不消失。
    const tracks: Array<{ x: number; y: number; z: number; scale: number; speed: number }> = [
      { x: -11.2, y: 6.2, z: -7.4, scale: 1.08, speed: 0.18 },
      { x: -3.4, y: 5.6, z: 2.0, scale: 0.88, speed: 0.21 },
      { x: 2.6, y: 6.8, z: -4.8, scale: 1.12, speed: 0.15 },
      { x: 8.6, y: 5.4, z: 5.6, scale: 0.84, speed: 0.19 },
      { x: -7.6, y: 5.9, z: -1.8, scale: 0.94, speed: 0.17 },
    ];

    tracks.forEach((track, idx) => {
      const group = new THREE.Group();
      group.position.set(track.x, track.y, track.z);
      const flipX = idx % 2 === 0 ? 1 : -1;
      const mat = createVolumeCloudMaterial(idx * 1.37 + 0.5, flipX);
      const volumeMesh = new THREE.Mesh(boxGeom, mat);
      volumeMesh.name = 'Volumetric fluffy cloud';
      volumeMesh.userData.skipAO = true;
      volumeMesh.castShadow = false;
      volumeMesh.receiveShadow = false;
      volumeMesh.renderOrder = 22 + idx;
      group.add(volumeMesh);
      this.group.add(group);
      this.clouds.push({
        group,
        speed: track.speed,
        baseY: track.y,
        baseScale: track.scale,
        shadowRadius: 2.25 * track.scale,
        phase: this.rng() * TAU,
      });
    });
    this.syncClouds(0);
  }
}
