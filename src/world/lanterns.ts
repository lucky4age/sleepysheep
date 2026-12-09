import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { DioramaField } from './diorama';
import type { PropFactory } from './propFactory';

type Spot = { x: number; z: number };
function besidePath(field: DioramaField, x0: number, z0: number): Spot {
  let best: Spot | undefined;
  let score = Infinity;
  for (let i = -18; i <= 18; i++) for (let j = -18; j <= 18; j++) {
    const x = x0 + i * 0.12, z = z0 + j * 0.12;
    const path = field.getPathDistance(x, z);
    if (path < 0.48 || path > 0.80 || field.getStreamDistance(x, z) <= 0.95
      || !field.isInsideFullIsland(x, z, 1.35)) continue;
    const cost = Math.hypot(x - x0, z - z0) + 2 * Math.abs(path - 0.64);
    if (cost < score) { score = cost; best = { x, z }; }
  }
  if (!best) throw new Error(`No dry path shoulder near (${x0}, ${z0})`);
  return best;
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

function groundGlow(field: DioramaField, spot: Spot) {
  // Concentric rings sample the interior as well as the rim on the sloping banks.
  const vertices: number[] = [], uv: number[] = [], indices: number[] = [];
  const rings = 8, sides = 36;
  for (let ring = 0; ring <= rings; ring++) for (let side = 0; side < sides; side++) {
    const a = side * 2 * Math.PI / sides;
    const u = ring / rings * Math.cos(a), v = ring / rings * Math.sin(a);
    const x = spot.x + 1.26 * u, z = spot.z + 1.26 * v;
    vertices.push(x, field.getGroundHeight(x, z) + 0.025, z);
    uv.push(u, v);
    if (!ring) continue;
    const i = ring * sides + side, j = ring * sides + (side + 1) % sides;
    indices.push(i - sides, j, i);
    if (ring > 1) indices.push(i - sides, j - sides, j);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending,
    uniforms: { uGlow: { value: 0 } },
    vertexShader: `
      varying vec2 vDisc;
      void main() {
        vDisc = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uGlow;
      varying vec2 vDisc;
      void main() {
        float r2 = dot(vDisc, vDisc);
        float fade = exp(-3.8 * r2) * (1.0 - smoothstep(0.65, 1.0, r2));
        gl_FragColor = vec4(1.0, 0.54, 0.17, 0.22 * fade * uGlow);
      }`,
  });
  const disc = new THREE.Mesh(geometry, material);
  disc.userData.skipAO = true;
  return disc;
}

interface LanternLamp {
  lamp: THREE.Object3D;
  spot: Spot;
  light: THREE.PointLight;
  wick: THREE.MeshStandardMaterial;
  disc: ReturnType<typeof groundGlow>;
}

export class PastureLanterns {
  readonly group = new THREE.Group();
  private readonly field: DioramaField;
  private readonly factory: PropFactory | null;
  private readonly spots: Spot[];
  private readonly lamps: LanternLamp[] = [];
  private readonly wick = new THREE.MeshStandardMaterial({
    color: 0xffe5b3, emissive: 0xffc76e, emissiveIntensity: 0, roughness: 0.75,
  });

  constructor(field: DioramaField, factory?: PropFactory) {
    this.field = field;
    this.factory = factory ?? null;
    this.group.name = 'Pasture lanterns';
    // 1 盏在 1 阶下边缘路旁，1 盏在西北桥头，1 盏在东北通往村庄的路旁
    this.spots = [[3.25, 1.45], [-3.85, 0.65], [7.8, -1.65]].map(([x, z]) => besidePath(field, x, z));

    if (factory) {
      // 原生路灯复用共享工厂的高精铁艺灯体，地面光晕仍按坡面贴合。
      this.spots.forEach((spot, i) => {
        const built = factory.createProp('warm_lantern', { isPreview: false });
        const { light, wick } = built;
        if (!light || !wick) return;
        const lamp = built.visual;
        lamp.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
        lamp.rotation.y = [2.45, -0.48, 1.32][i];
        // 工厂自带的水平光盘会浮在坡面之上，隐藏后沿用下面的贴地光晕。
        if (built.glowDisc) built.glowDisc.visible = false;
        const disc = groundGlow(field, spot);
        this.group.add(lamp, disc);
        this.lamps.push({ lamp, spot, light, wick, disc });
      });
      this.update(0, 0, 0);
      return;
    }

    // 未注入工厂时保留原有兜底模型：三个灯体共享同一套几何体与材质。
    const model = new THREE.Group();
    const stone = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8),
      new THREE.MeshStandardMaterial({ color: 0x968b78, roughness: 0.96 }));
    stone.scale.set(0.189, 0.13, 0.159);
    stone.rotation.y = 0.35;
    stone.receiveShadow = true;
    const metal = new THREE.Mesh(ironwork(),
      new THREE.MeshStandardMaterial({ color: 0x3d3835, roughness: 0.62, metalness: 0.35 }));
    metal.castShadow = true;
    const glass = new THREE.Mesh(turned([[0.106, 0.978], [0.114, 1.01],
      [0.14, 1.18], [0.139, 1.21]], 6), new THREE.MeshStandardMaterial({
      color: 0xffe8b5, transparent: true, opacity: 0.32, depthWrite: false, roughness: 0.42,
    }));
    glass.position.x = headX;
    const core = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), this.wick);
    core.position.set(headX, flameY, 0);
    core.scale.set(0.052, 0.092, 0.052);
    model.add(stone, metal, glass, core);
    this.spots.forEach((spot, i) => {
      const lamp = model.clone();
      lamp.position.set(spot.x, field.getGroundHeight(spot.x, spot.z), spot.z);
      lamp.rotation.y = [2.45, -0.48, 1.32][i];
      const light = new THREE.PointLight(0xffc472, 0, 5.4, 1.8);
      light.position.set(headX, flameY, 0);
      light.castShadow = false;
      lamp.add(light);
      const disc = groundGlow(field, spot);
      this.group.add(lamp, disc);
      this.lamps.push({ lamp, spot, light, wick: this.wick, disc });
    });
    this.update(0, 0, 0);
  }

  getLanternSpots(): ReadonlyArray<{ x: number; z: number }> {
    return this.spots.filter((s) => this.field.getStageMask(s.x, s.z) > 0.35);
  }

  update(_dt: number, elapsed: number, lampGlow: number): void {
    const glow = THREE.MathUtils.clamp(lampGlow, 0, 1);
    for (let i = 0; i < this.lamps.length; i++) {
      const { lamp, spot, light, wick, disc } = this.lamps[i];
      const stageVis = this.field.getStageMask(spot.x, spot.z);
      lamp.visible = stageVis > 0.02;
      if (lamp.visible) {
        lamp.scale.setScalar(Math.max(0.01, stageVis));
      }
      const breath = 1 + 0.021 * Math.sin(elapsed * 1.7 + i * 2.1) + 0.009 * Math.sin(elapsed * 3.1 + i);
      const effectiveGlow = glow * stageVis;
      wick.emissiveIntensity = glow * 3.2;
      light.intensity = effectiveGlow * breath * 2.4;
      light.visible = disc.visible = effectiveGlow > 0.01;
      disc.material.uniforms.uGlow.value = effectiveGlow * breath;
    }
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
    for (const { lamp, disc } of this.lamps) {
      if (this.factory) {
        // 共享工厂只释放灯体实例自有的资源（例如灯芯材质），共享资产保持存活。
        this.factory.disposeProp(lamp);
      } else {
        lamp.traverse(obj => {
          if (obj instanceof THREE.Mesh) {
            geometries.add(obj.geometry);
            if (Array.isArray(obj.material)) obj.material.forEach(m => materials.add(m));
            else materials.add(obj.material);
          }
          if (obj instanceof THREE.PointLight) obj.dispose();
        });
      }
      geometries.add(disc.geometry);
      materials.add(disc.material);
    }
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    this.group.removeFromParent();
    this.group.clear();
    this.lamps.length = 0;
  }
}
