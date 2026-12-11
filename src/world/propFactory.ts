import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PropAssetType } from '../systems/progression';

const TAU = Math.PI * 2;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
// One wood texture repeat per ~0.42 world units; grain runs along the loft axis.
const WOOD_UV_REPEAT = 0.42;

/** Closed ring lofts with per-face normals. Rings run counterclockwise about the spine. */
export class Carving {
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

/** Fixed-seed Mulberry32: identical layout on every refresh. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CrownLobe {
  center: THREE.Vector3;
  radii: THREE.Vector3;
  yaw: number;
  color: number;
  phase: number;
  sway: number;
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

function turned(profile: number[][], sides = 12) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides);
}
function wire(points: number[][], radius: number, steps: number) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0)));
  return new THREE.TubeGeometry(curve, steps, radius, 6, false);
}

const headX = 0.27;
const flameY = 1.08;
function ironwork() {
  const parts: THREE.BufferGeometry[] = [
    turned([[0.083, 0.07], [0.092, 0.11], [0.08, 0.16], [0.052, 0.19],
      [0.043, 0.23], [0.032, 1.24], [0.043, 1.27], [0.027, 1.31]]),
    wire([[0, 1.28], [0.014, 1.40], [0.09, 1.49], [0.21, 1.51],
      [0.275, 1.445], [headX, 1.36]], 0.022, 18),
    wire([[0.018, 1.24], [0.09, 1.29], [0.14, 1.37], [0.10, 1.405],
      [0.078, 1.38], [0.092, 1.36]], 0.012, 14),
    turned([[0.15, 1.2], [0.168, 1.212], [0.164, 1.235], [0.115, 1.254],
      [0.055, 1.318], [0.033, 1.34], [0.029, 1.365], [0, 1.374]], 6).translate(headX, 0, 0),
    turned([[0, 0.92], [0.044, 0.928], [0.067, 0.946], [0.117, 0.958],
      [0.122, 0.98], [0.11, 0.99]], 6).translate(headX, 0, 0),
  ];
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const foot = new THREE.Vector3(headX + 0.113 * Math.sin(a), 0.976, 0.113 * Math.cos(a));
    const top = new THREE.Vector3(headX + 0.148 * Math.sin(a), 1.216, 0.148 * Math.cos(a));
    const delta = top.clone().sub(foot);
    const rod = new THREE.CylinderGeometry(0.009, 0.008, delta.length(), 5);
    rod.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()));
    parts.push(rod.translate((foot.x + top.x) / 2, (foot.y + top.y) / 2, (foot.z + top.z) / 2));
  }
  const geometry = mergeGeometries(parts)!;
  for (const part of parts) part.dispose();
  return geometry;
}

function daisyGeometry() {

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
  return bloom.geometry();
}

export interface BuiltProp {
  readonly visual: THREE.Group;
  readonly hitBox: THREE.Object3D;
  setGrowth?: (progress: number) => void;
  light?: THREE.PointLight;
  wick?: THREE.MeshStandardMaterial;
  glowDisc?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  blades?: THREE.Group;
  swayPivot?: THREE.Group;
  bellPivot?: THREE.Group;
  bellWaveMat?: THREE.ShaderMaterial;
  notePivots?: Array<{ pivot: THREE.Group; mat: THREE.MeshStandardMaterial; phase: number }>;
}

export interface CreatePropOptions {
  seed?: number;
  growthProgress?: number;
  scale?: number;
  isPreview?: boolean;
}

type Asset = THREE.BufferGeometry | THREE.Material | THREE.Texture;
type Point = [number, number, number];
type Handles = Omit<BuiltProp, 'visual' | 'hitBox'>;
const smooth = THREE.MathUtils.smoothstep;

function group(parent: THREE.Group, name: string) {
  const child = new THREE.Group();
  child.name = name;
  parent.add(child);
  return child;
}

function place(parent: THREE.Group, geometry: THREE.BufferGeometry, material: THREE.Material,
  x = 0, y = 0, z = 0) {
  const part = new THREE.Mesh(geometry, material);
  part.position.set(x, y, z);
  part.castShadow = !material.transparent;
  part.receiveShadow = true;
  if (material.transparent || material.alphaTest > 0) part.userData.skipAO = true;
  parent.add(part);
  return part;
}

/** Leaves use flattened, tapered lofts with a lifted tip. */
function leaf(carving: Carving, origin: THREE.Vector3, angle: number, length: number, color: number) {
  const pt = (r: number, y: number) => origin.clone().add(V(Math.cos(angle)*r, y, Math.sin(angle)*r).multiplyScalar(length));
  carving.stem([pt(0,0), pt(.35,.30), pt(.74,.38), pt(1,.55)],
    [.018,.057,.048,.008].map(v => v*length), 6, color, 3.4);
}

export class PropFactory {
  private readonly assets = new Set<Asset>();
  private readonly palette = new Map<string, THREE.MeshStandardMaterial>();
  private readonly time = { value: 0 };
  private readonly environment: THREE.Texture | null;
  private readonly tint = new THREE.Color();
  private readonly wood;
  private readonly woodMaps;
  private readonly carved;
  private readonly foliage;
  private readonly foliageNormal;
  private readonly glassMat;
  private readonly iron = this.share(ironwork());
  private readonly glass = this.share(turned([[.106,.978],[.114,1.01],[.14,1.18],[.139,1.21]], 6));
  private readonly daisy = this.share(daisyGeometry());
  private readonly orb = this.share(new THREE.SphereGeometry(1, 16, 12));
  private readonly box = this.share(new THREE.BoxGeometry(1,1,1));
  private readonly hitMat = this.share(new THREE.MeshBasicMaterial({ visible: false }));
  private disposed = false;

  constructor(options: { environment?: THREE.Texture | null } = {}) {
    this.environment = options.environment ?? null;
    this.woodMaps = makeWoodTextures();
    Object.values(this.woodMaps).forEach(t => this.share(t));
    // 不单独绑定 material.envMap，让全部工厂资产自动继承 scene.environment 与昼夜 scene.environmentIntensity，
    // 确保玩家种下的雏菊、樱花树、路灯、石灯、风车与原生场景在清晨/正午/黄昏/星夜 100% 同色域同亮度。
    this.wood = this.share(new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: .86, map: this.woodMaps.color, bumpMap: this.woodMaps.bump,
      bumpScale: .02, roughnessMap: this.woodMaps.roughness,
    }));
    this.carved = this.share(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92 }));
    const cherryStamp = this.share(paintCluster(true));
    const greenStamp = this.share(paintCluster(false));
    this.foliage = {
      cherry: this.foliageMaterial('cherry', cherryStamp),
      green: this.foliageMaterial('green', greenStamp),
    };
    this.foliageNormal = {
      cherry: this.foliageNormalMaterial(cherryStamp),
      green: this.foliageNormalMaterial(greenStamp),
    };
    this.glassMat = this.share(new THREE.MeshStandardMaterial({
      color: 0xffe8b5, roughness: .42, metalness: 0, transparent: true, opacity: .32, depthWrite: false,
    }));
  }

  private share<T extends Asset>(asset: T): T {
    asset.userData.sharedPropAsset = true;
    this.assets.add(asset);
    return asset;
  }

  private surface(color: number, roughness = .84, metalness = .04, grain = false) {
    const key = [color, roughness, metalness, grain].join('/');
    let mat = this.palette.get(key);
    if (!mat) {
      mat = this.share(new THREE.MeshStandardMaterial({ color, roughness, metalness,
        ...(grain && { map: this.woodMaps.color, bumpMap: this.woodMaps.bump, bumpScale: .009,
          roughnessMap: this.woodMaps.roughness }) }));
      this.palette.set(key, mat);
    }
    return mat;
  }

  update(elapsed: number): void { this.time.value = elapsed; }

  /** 共享手雕木纹材质：供拉墙篱笆与小木门复用完全一致的程序化木纹与光照响应。 */
  getWoodMaterial(): THREE.MeshStandardMaterial { return this.wood; }

  /** 共享隐形点击材质：供篱笆 / 小木门的拾取盒复用，样式与点状摆件完全一致。 */
  getHitMaterial(): THREE.MeshBasicMaterial { return this.hitMat; }

  /** 共享木纹贴图组（反照率 / 高度 / 粗糙度）：供需要自定义 UV 重复度的线状木质构件复用。 */
  getWoodMaps(): {
    color: THREE.CanvasTexture;
    bump: THREE.CanvasTexture;
    roughness: THREE.CanvasTexture;
  } { return this.woodMaps; }

  private foliageMaterial(kind: 'cherry' | 'green', stamp: THREE.Texture): THREE.MeshStandardMaterial {
    const material = this.share(new THREE.MeshStandardMaterial({ roughness: .96 }));
    material.map = stamp;
    material.alphaTest = 0.48;
    material.side = THREE.DoubleSide;
    material.customProgramCacheKey = () => 'foliage-cards-crisp';
    material.onBeforeCompile = (shader) => {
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

  private foliageNormalMaterial(stamp: THREE.Texture): THREE.MeshNormalMaterial {
    const material = this.share(new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }));
    material.customProgramCacheKey = () => 'foliage-cards-normal-crisp';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.time;
      shader.uniforms.uStamp = { value: stamp };
      shader.vertexShader = `
        uniform float uTime;
        attribute vec2 crownWind;
        attribute vec3 crownCenter;
        varying vec2 vStampUv;
      ` + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <defaultnormal_vertex>', `
        #include <defaultnormal_vertex>
        vec3 crownVertex = (instanceMatrix * vec4(position, 1.0)).xyz;
        vec3 radial = normalize(crownVertex - crownCenter);
        transformedNormal = normalMatrix * radial;
        vStampUv = uv;
      `).replace('#include <begin_vertex>', `
        #include <begin_vertex>
        float wind = sin(uTime * 0.9 + crownWind.x) * crownWind.y;
        wind += sin(2.6 * uTime + dot(instanceMatrix[3].xyz, vec3(17.,29.,13.))) * uv.y * 0.009;
        transformed += inverse(mat3(instanceMatrix)) * vec3(wind, 0.0, wind * 0.36);
      `);
      shader.fragmentShader = 'uniform sampler2D uStamp; varying vec2 vStampUv;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `
        if (texture2D(uStamp, vStampUv).a < 0.48) discard;
        #include <normal_fragment_begin>
      `);
    };
    return material;
  }

  private crown(kind: 'cherry' | 'green', lobes: CrownLobe[], random: () => number) {
    const up = new THREE.Vector3(0, 1, 0);
    const front = new THREE.Vector3(0, 0, 1);
    const offset = new THREE.Vector3();
    const radial = new THREE.Vector3();
    const pose = new THREE.Object3D();
    const innerCount = 28 + Math.floor(random()*5), outerCount = 58 + Math.floor(random()*10);
    const perLobe = innerCount + outerCount;
    const geometry = new THREE.PlaneGeometry(1, 1);
    const cards = new THREE.InstancedMesh(geometry, this.foliage[kind], lobes.length * perLobe);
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
        const radiusScale = isInner ? (0.36 + random() * 0.32) : (0.82 + random() * 0.18);
        pose.position.copy(lobe.center).addScaledVector(offset, radiusScale);
        pose.quaternion.setFromUnitVectors(front, radial);
        pose.rotateZ(random() * TAU);
        pose.rotateX((random() - 0.5) * 0.92);
        const size = lobe.radii.z * (isInner ? (0.78 + 0.24 * random()) : (0.62 + 0.24 * random()));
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
    // 外层花叶卡片跳过 GTAO 避免薄片侧视自遮蔽黑条；由下方缩小的实心树冠内芯自然承接体积深度并堵住透背孔洞。
    cards.userData.skipAO = true;

    const core = new THREE.InstancedMesh(this.orb, this.surface(0xffffff, 0.96, 0), lobes.length);
    core.name = kind + ' canopy core';
    core.castShadow = true;
    core.receiveShadow = true;
    lobes.forEach((lobe, i) => {
      pose.position.copy(lobe.center);
      pose.rotation.set(0, lobe.yaw, 0);
      // 缩小至 0.64 倍完全藏在蓬松花叶卡片内层：既看不出球形边界，又能 100% 堵住树冠中央透背。
      pose.scale.copy(lobe.radii).multiplyScalar(0.64);
      pose.updateMatrix();
      core.setMatrixAt(i, pose.matrix);
      core.setColorAt(i, this.tint.setHex(lobe.color).multiplyScalar(0.76));
    });

    const clusterGroup = new THREE.Group();
    clusterGroup.name = kind + ' crown';
    clusterGroup.add(core, cards);
    return clusterGroup;
  }

  private riverStone(seed: number, flatness: number, coverage: number): THREE.BufferGeometry {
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
      pos.setXYZ(i, x * r + y * 0.08, h * r * flatness, z * r);
      const upper = THREE.MathUtils.smoothstep(y + relief * 0.3, -0.55, 0.8);
      const grain = noise.noise(x * 13, y * 13 + seed, z * 13);
      this.tint.copy(wet).lerp(dry, upper).lerp(moss, upper * smooth(coverage + relief * 1.7, 0, 1))
        .multiplyScalar(1 + grain * 0.065);
      colors.setXYZ(i, this.tint.r, this.tint.g, this.tint.b);
    }
    geometry.setAttribute('color', colors);
    geometry.computeVertexNormals();
    return geometry;
  }

  createGroundGlowDisc(radius: number): THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial> {
    const geo = new THREE.CircleGeometry(radius, 28);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uGlow: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uGlow;
        varying vec2 vUv;
        void main() {
          float r2 = dot(vUv, vUv);
          float fade = exp(-3.4 * r2) * (1.0 - smoothstep(0.65, 1.0, r2));
          gl_FragColor = vec4(1.0, 0.56, 0.19, 0.24 * fade * uGlow);
        }
      `,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 0.03;
    mesh.userData.skipAO = true;
    return mesh;
  }

  private sprout(parent: THREE.Group, cherry: boolean) {
    const sprout = group(parent, 'sproutGroup');
    const c = new Carving(true);
    const tip = V(.031,.32,.012);
    c.stem([V(0,0,0), V(-.013,.11,0), V(.009,.23,.01), tip], [.025,.019,.012,.007], 8, 0x9ab574);
    for (let i = 0; i < 3; i++) leaf(c, V(i*.009,.12+.069*i,0), i*2.4, .14-i*.018, 0xa9c77f);
    place(sprout, c.geometry(), this.carved);
    if (cherry) for (const side of [-1,1]) {
      const bud = place(sprout, this.orb, this.surface(0xf1b4c2), tip.x+side*.014, tip.y, tip.z);
      bud.scale.set(.018,.026,.015);
      bud.rotation.z = -side*.36;
    }
    return sprout;
  }

  private tree(visual: THREE.Group, cherry: boolean, random: () => number): Handles {
    const sprout = this.sprout(visual, cherry);
    const trunk = group(visual, 'trunkGroup'), canopy = group(visual, 'canopyGroup');
    const bark = cherry ? 0xa8795e : 0x9a7358;
    const wood = new Carving();
    // Each shoot fades independently, including when growing backwards in a preview.
    const shootMaterials = new Map<THREE.Material, THREE.Material>();
    sprout.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      let mat = shootMaterials.get(obj.material);
      if (!mat) {
        mat = obj.material.clone() as THREE.Material;
        delete mat.userData.sharedPropAsset;
        mat.transparent = true;
        shootMaterials.set(obj.material,mat);
      }
      obj.material = mat;
      obj.userData.skipAO = true;
    });
    const yaw = random()*TAU, h = 1.04 + random()*.26, bend = .08 + random()*.17;
    const point = (r: number, y: number, a: number) => V(r*Math.cos(a), y*h, r*Math.sin(a));
    const spine = [V(0,0,0),point(.025,.16,yaw),point(bend*.4,.47,yaw),
      point(bend*.7,.74,yaw+.4),point(bend,1.23,yaw+.7)];
    wood.stem(spine,[.21,.124,.1,.083,.034],8,bark);
    const roots = 2 + Math.floor(random()*3);
    for (let i = 0; i < roots; i++) {
      const a = yaw + TAU*(i+random()*.36)/roots;
      wood.stem([spine[1],point(.15,.055,a),point(.31+random()*.13,.009,a+.25)], [.097,.065,.012],6,bark);
    }

    const palette = cherry ? [0xf7b7c8,0xfad0dc,0xf29eb6,0xffe3df] : [0x57883e,0x709b48,0x456f36,0x82a855];
    const tint = new THREE.Color(palette[Math.floor(random()*palette.length)]);
    const lobes: CrownLobe[] = [];
    const phase = random()*TAU, sway = .015 + random()*.01;
    const lobe = (center: THREE.Vector3, size: number) => lobes.push({
      center, radii: V(1.15,.72+random()*.16,.91).multiplyScalar(size*(cherry ? .51 : .57)),
      color: new THREE.Color(palette[Math.floor(random()*palette.length)]).lerp(tint,.42).getHex(),
      yaw: random()*TAU, phase, sway,
    });
    lobe(spine[4], 1.05);
    const forks = 2+Math.floor(random()*3);
    const count = 5+Math.floor(random()*4);
    for (let i=0; i<forks; i++) {
      const a = yaw + (i+random()*.4)*TAU/forks;
      const start = spine[2].clone().lerp(spine[3],random());
      const tip = point(.38+random()*.28,.91+random()*.36,a);
      wood.stem([start,point(.24,.78+random()*.1,a-.17),tip],[.072,.054,.021],7,bark);
      lobe(tip,.75+random()*.25);
    }
    while (lobes.length < count) {
      const tip = lobes[1+(lobes.length-1)%forks].center;
      lobe(tip.clone().lerp(spine[4],.26+random()*.42).add(V(0,.14+random()*.15,0)),.68+random()*.16);
    }
    place(trunk,wood.geometry(),this.wood);
    const cards = this.crown(cherry ? 'cherry' : 'green',lobes,random);
    canopy.add(cards);

    return { swayPivot: canopy, setGrowth(p) {
      const a = smooth(p,0,.28), b = smooth(p,.28,.65), c = smooth(p,.65,1);
      const height = .16+.18*a+.46*b+.20*c;
      const width = .24+.18*a+.38*b+.20*c;
      trunk.scale.set(width,height,width);
      sprout.visible = p < .65;
      sprout.scale.setScalar((.86+.23*a)*(1-b));
      for (const mat of shootMaterials.values()) mat.opacity = (mat.userData.previewOpacity ?? 1)*(1-b);
      canopy.visible = p > .28;
      const spread = .18+.60*b+.22*c;
      canopy.scale.setScalar(spread);
      // Grow out from the branch junction; even the first foliage stays attached.
      const reveal = smooth(p,.28,.35);
      cards.scale.setScalar(reveal);
      canopy.position.y = (height-spread*reveal)*h;
    }};
  }

  private flowers(visual: THREE.Group, random: () => number): Handles {
    const shoots = group(visual,'sproutGroup'), bloom = group(visual,'bloomGroup');
    const grass = new Carving(true);
    const tufts = 5+Math.floor(random()*3);
    for (let i=0; i<tufts; i++) {
      const a = (i+random()*.55)*TAU/tufts, r = .09+.19*random();
      const foot = V(Math.cos(a)*r,.003,Math.sin(a)*r);
      for (let j=0; j<4; j++) leaf(grass,foot,a+j*1.6,.08+.09*random(), j%2 ? 0x86ad65 : 0x9abb74);
    }
    place(shoots,grass.geometry(),this.carved);
    const count = 6+Math.floor(random()*4);
    const daisies = new THREE.InstancedMesh(this.daisy,this.carved,count);
    const pose = new THREE.Object3D();
    for (let i=0; i<count; i++) {
      const a = i*2.39996+random()*.34, r = .32*Math.sqrt((i+.25)/count);
      pose.position.set(r*Math.cos(a),0,r*Math.sin(a));
      pose.rotation.set(random()*.14,random()*TAU,random()*.14-.07);
      pose.scale.setScalar(1.05+random()*.46);
      pose.scale.y *= 1+random()*.34;
      pose.updateMatrix();
      daisies.setMatrixAt(i,pose.matrix);
    }
    daisies.castShadow = daisies.receiveShadow = true;
    bloom.add(daisies);
    return { swayPivot: bloom, setGrowth(p) {
      shoots.scale.setScalar(.58+.42*smooth(p,0,.35));
      bloom.visible = p > .35;
      const t = smooth(p,.35,1);
      const width = Math.sqrt(t);
      bloom.scale.set(width,t,width);
    }};
  }

  private plank(parent: THREE.Group, at: Point, size: Point, mat: THREE.Material) {
    const mesh = place(parent,this.box,mat,...at);
    mesh.scale.set(...size);
    return mesh;
  }

  private bead(parent: THREE.Group, at: Point, size: Point, mat: THREE.Material) {
    const mesh = place(parent,this.orb,mat,...at);
    mesh.scale.set(...size);
    return mesh;
  }

  private rod(parent: THREE.Group, from: Point, to: Point, radius: number, mat: THREE.Material) {
    const a = V(...from), b = V(...to), dir = b.clone().sub(a);
    const mesh = place(parent,new THREE.CylinderGeometry(radius,radius,dir.length(),8),mat);
    mesh.position.copy(a).lerp(b,.5);
    mesh.quaternion.setFromUnitVectors(V(0,1,0),dir.normalize());
    return mesh;
  }

  private lantern(visual: THREE.Group, stone: boolean, preview: boolean): Handles {
    const x = stone ? 0 : headX, y = stone ? .63 : flameY;
    if (!stone) {
      this.bead(visual,[0,0,0],[.189,.13,.159],this.surface(0x968b78,.96,0)).rotation.y = .35;
      place(visual,this.iron,this.surface(0x3d3835,.62,.35));
      place(visual,this.glass,this.glassMat,headX);
    } else {
      const gray = this.surface(0xa59b8a,.94), shadow = this.surface(0x887f70,.95);
      place(visual,turned([[.22,0],[.25,.022],[.24,.064],[.19,.084],[.21,.1],[.18,.15],[.12,.16]],6),
        this.surface(0x90917a,.95));
      for (let i=0;i<6;i++) {
        const a = i*TAU/6;
        const petal = this.bead(visual,[.147*Math.sin(a),.104,.147*Math.cos(a)],[.056,.037,.061],gray);
        petal.rotation.set(.30,a,0,'YXZ');
      }
      place(visual,turned([[.13,.15],[.14,.18],[.105,.21],[.079,.32],[.087,.40],[.13,.45]],16),gray);
      place(visual,turned([[.12,.44],[.20,.47],[.213,.51],[.18,.53]],6),shadow);
      for(let i=0;i<4;i++){
        const a = TAU*(i+.5)/4;
        place(visual,turned([[.033,.52],[.036,.54],[.023,.56],[.019,.70],[.033,.73],[.034,.75]],8),
          gray,.14*Math.cos(a),0,.14*Math.sin(a));
      }
      const roof = turned([[0,.737],[.19,.737],[.276,.758],[.28,.78],[.19,.79],[.12,.83],[.056,.896],[0,.90]],6);
      const pos = roof.getAttribute('position');
      // Lift the outer eave tips, leaving the underside of the chamber open.
      for(let i=0;i<pos.count;i++) if(Math.hypot(pos.getX(i),pos.getZ(i))>.26) pos.setY(i,pos.getY(i)+.024);
      roof.computeVertexNormals();
      place(visual,roof,gray);
      this.bead(visual,[0,.923,0],[.047,.057,.047],shadow);
    }
    const wick = new THREE.MeshStandardMaterial({color:0xffe5b3,emissive:stone ? 0xffbe5c : 0xffc76e,
      emissiveIntensity: preview ? 1.4 : 0, roughness:.75});
    this.bead(visual,[x,y,0],[stone ? .065 : .052,.092,stone ? .065 : .052],wick);
    if (preview) return { wick };
    const light = new THREE.PointLight(stone ? 0xffbe64 : 0xffc472,0,stone ? 4.6 : 5.4,1.8);
    light.position.set(x,y,0);
    const glowDisc = this.createGroundGlowDisc(stone ? 1.05 : 1.26);
    visual.add(light,glowDisc);
    return {light,wick,glowDisc};
  }

  private windmill(visual: THREE.Group): Handles {
    const timber = this.surface(0xa57449,.84,.04,true), oak = this.surface(0x815c43,.87,.04,true);
    const copper = this.surface(0xb48a53,.49,.46), plaster = this.surface(0xe4d6ba,.94);
    place(visual,turned([[.33,0],[.34,.045],[.32,.057],[.32,.14],[.346,.15],[.34,.185],[.29,.19]],8),
      this.surface(0xa89b85,.93));
    place(visual,turned([[.285,.18],[.29,.21],[.26,.65],[.215,1.02],[.226,1.045]],20),plaster);
    const arch = (width: number, height: number, z: number, mat: THREE.Material) => {
      const r = width/2, shape = new THREE.Shape();
      shape.moveTo(-r,0); shape.lineTo(r,0); shape.lineTo(r,height-r);
      shape.absarc(0,height-r,r,0,Math.PI,false); shape.closePath();
      return place(visual,new THREE.ExtrudeGeometry(shape,{depth:.017,bevelEnabled:true,
        bevelSegments:2,steps:1,bevelSize:.006,bevelThickness:.004}),mat,0,.17,z);
    };
    arch(.195,.32,.268,oak);
    arch(.153,.293,.288,timber);
    this.bead(visual,[.049,.287,.314],[.015,.015,.012],copper);
    const window = group(visual,'Round window');
    window.position.set(.244,.66,.012); window.rotation.y = Math.PI/2;
    this.bead(window,[0,0,0],[.081,.081,.014],this.surface(0x5e6860));
    place(window,new THREE.TorusGeometry(.076,.012,8,24),oak);
    this.plank(window,[0,0,.014],[.009,.139,.009],timber);
    this.plank(window,[0,0,.015],[.139,.009,.009],timber);
    place(visual,turned([[0,1.016],[.305,1.016],[.317,1.046],[.288,1.074],[.035,1.34],[0,1.35]],16),oak);
    this.rod(visual,[0,1.325,0],[0,1.49,0],.009,copper);
    this.rod(visual,[-.105,1.448,0],[.126,1.448,0],.006,copper);
    this.plank(visual,[-.082,1.454,0],[.055,.04,.008],copper).rotation.z = .20;
    place(visual,new THREE.ConeGeometry(.025,.056,3),copper,.129,1.448,0).rotation.z = -Math.PI/2;

    const blades = group(visual,'blades');
    blades.position.set(0,.91,.31);
    this.rod(visual,[0,.91,.17],[0,.91,.32],.045,oak);
    const linen = this.surface(0xf1e5c9,.95);
    for(let i=0;i<4;i++){
      const wing = group(blades,'Sail');
      wing.rotation.z = i*Math.PI/2;
      this.plank(wing,[0,.255,0],[.023,.50,.025],oak);
      const cloth = this.plank(wing,[.058,.325,-.006],[.092,.30,.008],linen);
      cloth.rotation.y = -.18;
      this.plank(wing,[.111,.325,.008],[.012,.32,.012],timber);
      for(let j=0;j<5;j++) this.plank(wing,[.054,.17+j*.079,.014],[.123,.009,.009],timber);
    }
    this.bead(blades,[0,0,.03],[.045,.045,.029],copper);
    return { blades };
  }

  createWishBoard(): BuiltProp {
    this.ensureLive();
    const visual = new THREE.Group();
    visual.name = 'wish_board';
    const oak = this.surface(0x815b40,.86,.04,true), honey = this.surface(0xac7a50,.84,.04,true);
    const stone = this.surface(0x98907f,.95), cork = this.surface(0xd4b284,.92);
    for(const side of [-1,1]){
      const x = side*.35;
      this.bead(visual,[x,.041,0],[.106,.068,.098],stone);
      this.rod(visual,[x,.057,0],[x,.99,0],.045,oak);
      this.rod(visual,[x,.72,0],[side*.19,.985,0],.023,honey);
    }
    place(visual,new RoundedBoxGeometry(.85,.55,.076,2,.022),honey,0,.66,0);
    place(visual,new RoundedBoxGeometry(.754,.461,.018,2,.009),cork,0,.66,.038);
    for(const side of [-1,1]){
      const slope = this.plank(visual,[0,.998,side*.093],[.98,.04,.236],oak);
      slope.rotation.x = side*.40;
      for(let i=0;i<8;i++){
        const tile = this.plank(visual,[(i-3.5)*.119,1.021,side*.10],[.115,.014,.244],i%3 ? honey : oak);
        tile.rotation.x = slope.rotation.x;
      }
    }
    this.rod(visual,[-.51,1.066,0],[.51,1.066,0],.029,oak);
    this.plank(visual,[0,.363,.065],[.90,.038,.207],honey);
    const wool = this.surface(0xf0e2c9,.98);
    this.bead(visual,[-.267,.428,.103],[.054,.052,.051],wool);
    for(let i=0;i<5;i++){
      const loop = place(visual,new THREE.TorusGeometry(.048,.0036,6,22),wool,-.267,.428,.103);
      loop.rotation.set(.4+i*.39,i*.58,.5);
    }
    this.plank(visual,[.25,.408,.086],[.112,.058,.085],oak);
    this.plank(visual,[.25,.439,.086],[.12,.012,.09],honey);
    const notePivots: NonNullable<BuiltProp['notePivots']> = [];
    for(let i=0;i<3;i++){
      const pivot = group(visual,'Pinned wish');
      pivot.position.set((i-1)*.216,.796-(i%2)*.017,.061);
      pivot.rotation.z = [.085,-.058,.044][i];
      const mat = new THREE.MeshStandardMaterial({color:0xfff9eb,roughness:.90});
      this.plank(pivot,[0,-.111,0],[.177,.222,.008],mat);
      this.bead(pivot,[0,-.014,.007],[.016,.016,.010],this.surface([0xd96b5c,0xe8b548,0x73a88a][i]));
      for(let j=0;j<3;j++){
        const y = -.077-j*.033, end = .052-.011*((i+j)%3);
        const stroke = wire([[-.060,y],[ -.033,y+.003],[.002,y-.002],[end,y+.002]],.0026,8);
        place(pivot,stroke,this.surface(0xa38b71,.94),0,0,.006);
      }
      notePivots.push({pivot,mat,phase:i*2.1+.5});
    }
    return this.finish(visual,{notePivots},{});
  }

  createGardenCart(): BuiltProp {
    this.ensureLive();
    const visual = new THREE.Group();
    visual.name = 'garden_cart';
    const oak = this.surface(0x885f3c,.86,.04,true), honey = this.surface(0xc49562,.84,.04,true);
    const iron = this.surface(0x514c45,.65,.33), brass = this.surface(0xc79c5c,.5,.45);
    const soil = this.surface(0x5b4433,.98), terra = this.surface(0xc57a55,.91);
    this.plank(visual,[-.025,.256,0],[.54,.032,.324],oak);
    for(const side of [-1,1]){
      for(let j=0;j<3;j++){
        const y=.291+j*.061;
        const sidewall=this.plank(visual,[-.025,y,side*(.164+.019*j)],[.57+j*.034,.065,.018],honey);
        sidewall.rotation.x = side*.28;
        const end=this.plank(visual,[-.025+side*(.273+j*.017),y,0],[.018,.065,.33+.037*j],oak);
        end.rotation.z = -side*.27;
      }
      const handle = wire([[.32,.225],[.04,.235],[-.25,.25],[-.46,.29],[-.60,.35]],.024,16);
      place(visual,handle,oak,0,0,side*.147);
      this.rod(visual,[-.27,.015,side*.161],[-.22,.26,side*.135],.023,oak);
    }
    this.bead(visual,[-.025,.385,0],[.293,.051,.195],soil);
    const wheel = group(visual,'Spoked wheel');
    wheel.position.set(.35,.166,0);
    place(wheel,new THREE.TorusGeometry(.146,.020,8,32),oak);
    place(wheel,new THREE.TorusGeometry(.161,.008,8,32),iron);
    for(let j=0;j<6;j++){
      const a=TAU*j/6;
      this.rod(wheel,[0,0,0],[.145*Math.cos(a),.145*Math.sin(a),0],.012,honey);
    }
    this.rod(wheel,[0,0,-.17],[0,0,.17],.022,iron);
    for(const s of [-1,1]){
      this.bead(wheel,[0,0,s*.047],[.034,.034,.022],brass);
      this.rod(visual,[.35,.166,s*.15],[.18,.25,s*.15],.021,oak);
    }
    for(const [x,z,r] of [[-.153,-.042,.089],[.079,.084,.066]]){
      place(visual,turned([[r*.7,0],[r*.75,.014],[r,.106],[r*1.11,.108],[r*1.11,.13],[r,.132]],16),terra,x,.417,z);
      this.bead(visual,[x,.546,z],[r,.009,r],soil);
    }
    const sapling = this.sprout(visual,true);
    sapling.position.set(-.153,.548,-.042); sapling.scale.setScalar(.77);
    place(visual,this.daisy,this.carved,.079,.547,.084).scale.setScalar(.78);
    const can = group(visual,'Watering can');
    can.position.set(.176,.419,-.073);
    const enamel = this.surface(0x85a79a,.64,.19);
    place(can,turned([[.046,0],[.063,.012],[.068,.071],[.058,.101],[.036,.108]],16),enamel);
    place(can,wire([[-.044,.023],[-.093,.039],[-.096,.084],[-.05,.091]],.009,12),enamel);
    this.rod(can,[.045,.028,0],[.114,.103,0],.012,enamel);
    this.bead(can,[.115,.105,0],[.023,.012,.021],enamel).rotation.z = -.70;
    const trowel = group(visual,'Hand trowel');
    trowel.position.set(-.034,.432,.124); trowel.rotation.set(.12,.4,-.48);
    this.rod(trowel,[0,0,0],[0,.093,0],.008,iron);
    this.rod(trowel,[0,.082,0],[0,.158,0],.014,honey);
    const scoop = new Carving(true);
    scoop.stem([V(0,.024,0),V(0,-.008,0),V(0,-.065,.013)],[.009,.027,.002],8,0xaaa79a,.26);
    place(trowel,scoop.geometry(),this.carved);
    return this.finish(visual,{},{});
  }

  private buildPastureBell(visual: THREE.Group, random: () => number): Handles {
    const bend = (random() - 0.5) * 0.044;
    const wood = new Carving();
    wood.stem([V(0, -.02, 0), V(0, .036, 0), V(0, .071, 0)],
      [.13, .136, .089], 12, 0x896141);
    wood.stem([V(0, .03, 0), V(-.027, .32, 0), V(bend, .68, .011), V(.02 + bend, .95, 0)],
      [.071, .055, .05, .038], 10, 0xb78455);
    wood.stem([V(-.083 + bend, .915, 0), V(.05 + bend, .97, 0), V(.23 + bend, .965, 0), V(.36 + bend, .907, 0)],
      [.041, .05, .043, .025], 10, 0xc99a68);
    wood.stem([V(bend, .69, 0), V(.108 + bend, .817, 0), V(.244 + bend, .942, 0)],
      [.028, .031, .025], 8, 0xa57249);
    place(visual, wood.geometry(), this.wood);

    const stoneMat = this.surface(0xa79f89);
    for (let i = 0; i < 6; i++) {
      const angle = TAU * i / 6 + (random() - 0.5) * .18;
      const stone = place(visual, this.orb, stoneMat, .117 * Math.cos(angle), .026, .117 * Math.sin(angle));
      stone.scale.set(.047 + random() * .012, .025 + random() * .01, .049);
      stone.rotation.y = angle;
    }

    const hookX = .326 + bend;
    const cord = new Carving();
    for (const z of [-.012, .012]) {
      cord.stem([V(hookX, .95, z), V(hookX + .01, .891, z * 2), V(hookX, .852, 0)],
        [.009, .009, .011], 8, 0xaa5040);
    }
    cord.stem([V(hookX - .018, .864, .006), V(hookX, .854, .015), V(hookX + .02, .829, .011)],
      [.01, .014, .006], 8, 0xba5c48);
    place(visual, cord.geometry(), this.carved);

    const bellPivot = group(visual, 'BellPivot');
    bellPivot.position.set(hookX, .85, 0);
    const bellMat = this.surface(0xe6b55c, .36, .45);
    const bronzeMat = this.surface(0xa67239, .48, .42);
    place(bellPivot, new THREE.TorusGeometry(.021, .006, 8, 20), bellMat, 0, -.009, 0);
    const shell = turned([
      [0, -.067], [.027, -.072], [.044, -.088], [.056, -.117], [.07, -.148],
      [.09, -.174], [.104, -.18], [.108, -.175], [.108, -.165], [.103, -.157],
      [.086, -.148], [.071, -.127], [.062, -.095], [.05, -.063], [.035, -.042], [.02, -.032], [0, -.032],
    ], 40);
    place(bellPivot, shell, bellMat);
    const rim = place(bellPivot, new THREE.TorusGeometry(.098, .004, 8, 40), bronzeMat, 0, -.16, 0);
    rim.rotation.x = Math.PI * 0.5;
    const clapper = place(bellPivot, this.orb, bronzeMat, 0, -.184, 0);
    clapper.scale.set(.023, .03, .023);

    const bellWaveMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uProgress: { value: 1 }, uColor: { value: new THREE.Color(0xffce78) } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uProgress;
        uniform vec3 uColor;
        varying vec2 vUv;

        float ring(float radius, float progress, float width) {
          float center = mix(0.07, 0.94, progress);
          return 1.0 - smoothstep(0.0, width, abs(radius - center));
        }

        void main() {
          if (uProgress >= 1.0) discard;
          float radius = length(vUv * 2.0 - 1.0);
          float echo = smoothstep(0.11, 0.28, uProgress);
          float echoProgress = max(0.0, uProgress - 0.14);
          float rings = ring(radius, uProgress, 0.042) + 0.58 * echo * ring(radius, echoProgress, 0.031);
          float fade = smoothstep(0.0, 0.11, uProgress) * (1.0 - smoothstep(0.32, 1.0, uProgress));
          float alpha = 0.36 * fade * rings;
          if (alpha < 0.002) discard;
          gl_FragColor = vec4(uColor, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const wave = place(visual, new THREE.PlaneGeometry(4.4, 4.4), bellWaveMat, 0, .04, 0);
    wave.rotation.x = -Math.PI * 0.5;
    wave.receiveShadow = false;
    wave.renderOrder = 4;
    return { bellPivot, bellWaveMat };
  }

  createProp(type: PropAssetType, options: CreatePropOptions = {}): BuiltProp {
    this.ensureLive();
    const visual = new THREE.Group();
    visual.name = type;
    const random = mulberry32(options.seed ?? 0);
    let handles: Handles = {};
    switch(type) {
      case 'sakura_tree': case 'green_tree':
        handles = this.tree(visual,type === 'sakura_tree',random);
        break;
      case 'flower_patch':
        handles = this.flowers(visual,random);
        break;
      case 'river_stone': {
        const angle = random()*TAU;
        for (const [r,x,z] of [[.37,0,0],[.153,.435*Math.cos(angle),.435*Math.sin(angle)]]) {
          const geo = this.riverStone(random()*231,.51+.23*random(),.25+.48*random());
          geo.computeBoundingBox();
          const stone = place(visual,geo,this.carved,x,-geo.boundingBox!.min.y*r*.87,z);
          stone.rotation.y = random()*TAU;
          stone.scale.set(r*1.13,r,r*.92);
        }
        break;
      }
      case 'warm_lantern': case 'stone_lantern':
        handles = this.lantern(visual,type === 'stone_lantern',options.isPreview ?? false);
        break;
      case 'windmill':
        handles = this.windmill(visual);
        break;
      case 'pasture_bell':
        handles = this.buildPastureBell(visual, random);
        break;
    }
    return this.finish(visual,handles,options);
  }

  /** As in decorations.ts, hitBox is a sibling of visual in the caller's placement root. */
  private finish(visual: THREE.Group, handles: Handles, options: CreatePropOptions): BuiltProp {
    const scale = options.scale ?? 1;
    visual.scale.setScalar(scale);
    visual.updateMatrixWorld(true);

    const measure = (root: THREE.Object3D): THREE.Box3 => {
      const box = new THREE.Box3();
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh && obj !== handles.glowDisc
          && (!handles.bellWaveMat || obj.material !== handles.bellWaveMat) && obj.name !== 'sproutGroup') {
          const source = obj instanceof THREE.InstancedMesh ? obj : obj.geometry;
          if (!source.boundingBox) source.computeBoundingBox();
          box.union(source.boundingBox!.clone().applyMatrix4(obj.matrixWorld));
        }
      });
      return box;
    };

    const trunkGroup = visual.getObjectByName('trunkGroup');
    const canopyGroup = visual.getObjectByName('canopyGroup');
    let hitBox: THREE.Object3D;

    if (trunkGroup && canopyGroup) {
      // 树木改用「细树干盒 + 树冠紧贴椭球」组合拾取体，切掉树冠下方大片隐形空气角落，告别误触！
      const hitGroup = new THREE.Group();
      hitGroup.name = 'TreeHitGroup';

      const trunkBox = measure(trunkGroup);
      if (!trunkBox.isEmpty()) {
        const trunkHit = new THREE.Mesh(this.box, this.hitMat);
        trunkBox.getCenter(trunkHit.position);
        const tSize = trunkBox.getSize(new THREE.Vector3());
        trunkHit.scale.set(Math.min(0.46, tSize.x), tSize.y, Math.min(0.46, tSize.z));
        trunkHit.userData.skipAO = true;
        hitGroup.add(trunkHit);
      }

      const canopyBox = measure(canopyGroup);
      if (!canopyBox.isEmpty()) {
        const canopyHit = new THREE.Mesh(this.orb, this.hitMat);
        canopyBox.getCenter(canopyHit.position);
        const cSize = canopyBox.getSize(new THREE.Vector3());
        // 球体几何半径为 1，半尺寸 * 0.78 紧贴蓬松树冠本体，不再向四周空气溢出。
        canopyHit.scale.set(cSize.x * 0.39, cSize.y * 0.39, cSize.z * 0.39);
        canopyHit.userData.skipAO = true;
        hitGroup.add(canopyHit);
      }
      hitBox = hitGroup;
    } else {
      const bounds = measure(visual);
      const boxHit = new THREE.Mesh(this.box, this.hitMat);
      bounds.getCenter(boxHit.position);
      bounds.getSize(boxHit.scale).multiplyScalar(handles.bellPivot ? 1.08 : 0.92);
      // 细高灯柱收紧水平拾取宽，避免点到路灯旁草地误触。
      if (visual.name === 'warm_lantern') {
        boxHit.scale.x = Math.min(boxHit.scale.x, 0.44);
        boxHit.scale.z = Math.min(boxHit.scale.z, 0.44);
      }
      boxHit.userData.skipAO = true;
      hitBox = boxHit;
    }
    if (options.isPreview) {
      const copies = new Map<THREE.Material,THREE.Material>();
      const ghost = (material: THREE.Material) => {
        let copy = copies.get(material);
        if (!copy) {
          // Shared originals stay opaque. Instance-owned parts (e.g. wick) keep their handles.
          copy = material.userData.sharedPropAsset ? material.clone() : material;
          delete copy.userData.sharedPropAsset;
          copy.onBeforeCompile = material.onBeforeCompile;
          copy.customProgramCacheKey = material.customProgramCacheKey;
          copy.transparent = true;
          copy.opacity *= .57;
          copy.userData.previewOpacity = copy.opacity;
          copy.depthWrite = false;
          copies.set(material,copy);
        }
        return copy;
      };
      visual.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.material = Array.isArray(obj.material) ? obj.material.map(ghost) : ghost(obj.material);
        obj.castShadow = obj.receiveShadow = false;
        obj.userData.skipAO = true;
      });
    }
    handles.setGrowth?.(options.growthProgress ?? 1);
    return {visual,hitBox,...handles};
  }

  private ensureLive() {
    if (this.disposed) throw new Error('PropFactory has been disposed');
  }

  disposeProp(root: THREE.Object3D): void {
    const owned = new Set<THREE.Material | THREE.BufferGeometry>();
    root.traverse(obj => {
      if (obj instanceof THREE.PointLight) obj.dispose();
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      for (const item of [obj.geometry,...(Array.isArray(obj.material) ? obj.material : [obj.material])]) {
        if (item.userData.sharedPropAsset !== true) owned.add(item);
      }
    });
    for (const item of owned) item.dispose();
  }

  /** Dispose live placements first. The supplied environment texture belongs to the caller. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const asset of this.assets) asset.dispose();
    this.assets.clear();
    this.palette.clear();
  }
}
