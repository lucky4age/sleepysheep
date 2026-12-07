import * as THREE from 'three';
import type { DioramaField } from './diorama';

const TAU = Math.PI * 2;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Closed ring lofts with per-face normals. Rings run counterclockwise about the spine. */
class Carving {
  private positions: number[] = [];
  private colors: number[] = [];

  private face(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, tint: THREE.Color): void {
    for (const p of [a, b, c]) {
      this.positions.push(p.x, p.y, p.z);
      this.colors.push(tint.r, tint.g, tint.b);
    }
  }

  loft(rings: THREE.Vector3[][], color: number): void {
    const base = new THREE.Color(color);
    const tint = new THREE.Color();
    const n = rings[0].length;
    for (let k = 1; k < rings.length; k++) {
      const lo = rings[k - 1], hi = rings[k];
      for (let j = 0; j < n; j++) {
        const next = (j + 1) % n;
        tint.copy(base).multiplyScalar(0.96 + 0.045 * Math.sin(j * 4.2 + k * 0.35));
        this.face(lo[j], lo[next], hi[j], tint);
        this.face(lo[next], hi[next], hi[j], tint);
      }
    }
    const bottom = rings[0], top = rings[rings.length - 1];
    for (let j = 1; j < n - 1; j++) {
      this.face(bottom[0], bottom[j + 1], bottom[j], base);
      this.face(top[0], top[j], top[j + 1], base);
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
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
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
  x: number;
  y: number;
  z: number;
  originX: number;
  originY: number;
  originZ: number;
  groundY: number;
  speed: number;
  phase: number;
  spin: number;
  size: number;
  tumble: number;
}

interface WheatState {
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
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
  private readonly lobes: Record<FoliageKind, CrownLobe[]> = { cherry: [], green: [], hedge: [] };
  private readonly canopies: Canopy[] = [];
  private readonly clouds: CloudState[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tint = new THREE.Color();

  private readonly treeBases: THREE.Vector3[] = [];
  private petals: PetalState[] = [];
  private petalMesh: THREE.InstancedMesh | null = null;
  private wheat: WheatState[] = [];
  private wheatStalkMesh: THREE.InstancedMesh | null = null;
  private wheatHeadMesh: THREE.InstancedMesh | null = null;

  constructor(field: DioramaField) {
    this.field = field;
    this.rng = mulberry32(0x51a9c0de);
    this.group.name = 'Pasture props';

    const wood = new Carving();
    const stalk = this.keep(new THREE.ConeGeometry(1, 1, 6).translate(0, 0.5, 0));
    this.buildCherryTrees(wood);
    this.buildGreenTrees(wood);
    this.buildHedge();
    this.buildFoliage();
    this.buildWheat(stalk, this.wheatEar());
    this.buildDaisies();
    this.buildPetals();
    this.buildClouds();
    const footings = this.buildBridge(wood);
    this.buildFences(wood);
    const timber = new THREE.Mesh(this.keep(wood.geometry()), this.carvedMaterial());
    timber.name = 'Pasture timber';
    timber.castShadow = timber.receiveShadow = true;
    this.group.add(timber);
    this.buildBanks(footings);
    this.buildGrass();
  }

  update(dt: number, elapsed: number): void {
    this.time.value = elapsed;

    this.updatePetals(dt, elapsed);
    this.updateWheat(elapsed);

    for (const cloud of this.clouds) {
      cloud.group.position.x += cloud.speed * dt;
      if (cloud.group.position.x > 13.5) cloud.group.position.x = -13.5;
    }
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
    this.wheat.length = 0;
    this.geometries.clear();
    this.materials.clear();
    this.petalMesh = null;
    this.wheatStalkMesh = null;
    this.wheatHeadMesh = null;
  }

  // ---------------------------------------------------------------- helpers

  private keep<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry);
    return geometry;
  }

  private clay(color: THREE.ColorRepresentation, roughness = 0.92): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
    this.materials.add(material);
    return material;
  }

  /** Sink slightly into the sampled surface so nothing floats on a slope. */
  private groundY(x: number, z: number): number {
    return this.field.getGroundHeight(x, z) - 0.03;
  }

  private clearGround(x: number, z: number, margin: number): boolean {
    return this.field.isInsidePasture(x, z, margin)
      && this.field.getStreamDistance(x, z) > 1.1
      && this.field.getPathDistance(x, z) > 0.85;
  }

  private carvedMaterial(): THREE.MeshStandardMaterial {
    const material = this.clay(0xffffff);
    material.vertexColors = true;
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
    const material = this.carvedMaterial();
    material.onBeforeCompile = shader => {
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
    return minimum(z => this.field.getPathDistance(x, z), -4, 4, 16);
  }

  private buildBridge(wood: Carving): THREE.Vector3[] {
    const field = this.field;
    const crossingZ = minimum(z => {
      const x = field.getStreamCenterX(z);
      return field.getStreamDistance(x, z) + field.getPathDistance(x, z);
    }, -4, 4, 128);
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

    const footings: THREE.Vector3[] = [];
    for (const side of [-1, 1]) {
      for (const [offset, lift, radius] of [[0.285, -0.083, 0.065], [0.365, 0.4, 0.034]]) {
        const line = Array.from({ length: 15 }, (_, j) => deck(j / 14, side * offset, lift));
        wood.stem(line, line.map(() => radius), 7, 0x996c49);
      }
      for (const t of [0.025, 0.34, 0.66, 0.975]) {
        const foot = deck(t, side * 0.35, -0.105);
        const neck = deck(t, side * 0.365, 0.424);
        wood.stem([foot, neck, neck.clone().add(V(0, 0.021, 0))], [0.055, 0.044, 0.032], 7, 0xb9895b);
      }
      for (const t of [0.025, 0.975]) footings.push(deck(t, side * 0.36));
    }

    const palette = [0xb9895b, 0xa8784d, 0xc7996b];
    for (let i = 0; i < 12; i++) {
      const t = (i + 0.5) / 12;
      const half = (0.48 + 0.012 * this.rng()) / 12;
      const width = 0.376 + this.rng() * 0.018;
      const tilt = (this.rng() - 0.5) * 0.018 * Math.sin(t * Math.PI);
      // Three octagonal outlines give each plank clipped corners and a narrow top bevel.
      const rings = [[1, -0.062], [1, -0.009], [0.95, 0.004]].map(([inset, lift]) =>
        [[-1,-0.92], [-1,0.92], [-0.87,1], [0.87,1], [1,0.92], [1,-0.92], [0.87,-1], [-0.87,-1]]
          .map(([u, v]) => deck(t + u * half * inset, v * (width - (1 - inset) * 0.1), lift + v * tilt)));
      wood.loft(rings, palette[(i + Math.floor(this.rng() * 2)) % 3]);
    }
    return footings;
  }

  private buildFences(wood: Carving): void {
    for (const [start, side] of [[-6.95, 1], [2.55, 1], [5.35, -1]]) {
      const posts: THREE.Vector3[] = [];
      for (let i = 0; i < 4; i++) {
        const x = start + 0.49 * i;
        const z = this.roadZ(x) + side * (0.65 + 0.07 * this.rng());
        const foot = V(x, this.groundY(x, z), z);
        const neck = foot.clone().add(V((this.rng() - 0.5) * 0.056, 0.4 + this.rng() * 0.045, 0.024 * side));
        wood.stem([foot, neck, neck.clone().add(V(0.011, 0.036, 0))], [0.064, 0.048, 0.027], 6, 0xaf8055);
        posts.push(foot.clone().lerp(neck, 0.55));
      }
      for (const lift of [-0.076, 0.084]) {
        const rail = posts.map(p => p.clone().add(V(0, lift, 0.04 * side)));
        wood.stem(rail, [0.034, 0.038, 0.037, 0.032], 4, 0xc7996b, 0.75);
      }
    }
  }

  private buildGrass(): void {
    const positions: number[] = [], colors: number[] = [], indices: number[] = [];
    const root = new THREE.Color(0x79ae5a), tip = new THREE.Color(0xbce07a);
    // Two triangular cross sections and a pointed apex per blade (ten triangles).
    for (let blade = 0; blade < 3; blade++) {
      const yaw = blade * 2.3;
      const dx = Math.cos(yaw), dz = Math.sin(yaw);
      const h = [0.105, 0.15, 0.125][blade];
      const base = positions.length / 3;
      for (const t of [0, 0.57, 1]) {
        const spread = 0.012 + 0.048 * t * t;
        const color = root.clone().lerp(tip, t);
        const width = 0.019 * (1 - t * 0.74);
        const outline = t === 1 ? [[0, 0]] : [[-1, 0], [1, 0], [0, 0.52]];
        for (const [side, ridge] of outline) {
          positions.push(dx * (spread + ridge * width) - dz * side * width, t * h,
            dz * (spread + ridge * width) + dx * side * width);
          colors.push(color.r, color.g, color.b);
        }
      }
      indices.push(base, base + 2, base + 1);
      for (let j = 0; j < 3; j++) {
        const a = base + j, b = base + (j + 1) % 3;
        indices.push(a, b, a + 3, b, b + 3, a + 3, a + 3, b + 3, base + 6);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = this.batch('Windblown grass', geometry, this.windMaterial(), 3800);
    const random = mulberry32(0x65a38f);
    const pose = this.dummy;
    let count = 0;
    for (let attempt = 0; count < mesh.count && attempt < 100000; attempt++) {
      const x = (random() * 2 - 1) * this.field.boundsRadius;
      const z = (random() * 2 - 1) * this.field.boundsRadius;
      if (!this.field.isInsidePasture(x, z, 0.9) || this.field.getBiomeAt(x, z) !== 'meadow'
        || this.field.getStreamDistance(x, z) < this.field.streamHalfWidth * 1.55
        || this.field.getPathDistance(x, z) < 0.52 || this.field.getWheatMask(x, z) > 0.12
        || this.treeBases.some(p => Math.hypot(x - p.x, z - p.z) < 0.46)) continue;
      pose.position.set(x, this.field.getGroundHeight(x, z) - 0.012, z);
      pose.rotation.set(0, random() * TAU, 0);
      pose.scale.setScalar(0.58 + random() * 0.63);
      pose.updateMatrix();
      mesh.setMatrixAt(count++, pose.matrix);
    }
    mesh.count = count;
  }

  private buildBanks(footings: THREE.Vector3[]): void {
    const rock = new Carving();
    const angles = Array.from({ length: 8 }, (_, j) => -TAU * (j + this.rng() * 0.28) / 8);
    const shoulders = angles.map(() => 0.8 + this.rng() * 0.32);
    rock.loft([[-0.58, 0.7], [-0.12, 1], [0.44, 0.86], [0.66, 0.48]].map(([y, radius], k) =>
      angles.map((a, j) => V(Math.cos(a + k * 0.07) * shoulders[j] * radius - k * 0.046,
        y + 0.085 * Math.sin(a * 2 + k), Math.sin(a + k * 0.07) * radius))), 0xffffff);

    const reeds = new Carving();
    for (let j = 0; j < 7; j++) {
      const a = j * 2.4, h = 0.22 + this.rng() * 0.25;
      const leaf = (r: number, y: number) => V(Math.cos(a) * r, y, Math.sin(a) * r);
      reeds.stem([leaf(0.026, 0), leaf(0.047, h * 0.61), leaf(0.114, h * 0.92), leaf(0.16, h)],
        [0.012, 0.022, 0.011, 0.001], 3, j % 2 ? 0x8da957 : 0x6d935a, 0.48);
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
    const stones = this.batch('Carved river stones', rock.geometry(), this.carvedMaterial(), 24);
    stones.castShadow = true;
    const rushes = this.batch('Bank reeds and cattails', reeds.geometry(), this.windMaterial(), 12);
    const palette = [0xa8a498, 0x8f958b, 0x859a74];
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
        if (!this.field.isInsidePasture(x, z, 0.24) || this.field.getPathDistance(x, z) < 0.74
          || occupied.some(p => Math.hypot(x - p.x, z - p.z) < 0.28)) continue;
        const spot = V(x, this.field.getGroundHeight(x, z), z);
        occupied.push(spot);
        return spot;
      }
    };
    let stoneCount = 0;
    for (let i = 0; i < stones.count; i++) {
      const footing = i < footings.length;
      const p = footing ? footings[i] : shore(i - footings.length, 20, false);
      if (!p) continue;
      pose.position.set(p.x, this.field.getGroundHeight(p.x, p.z) + 0.015, p.z);
      pose.rotation.set(0.09 * this.rng(), TAU * this.rng(), 0.13 * this.rng());
      const size = footing ? 0.18 : 0.11 + this.rng() * 0.14;
      pose.scale.set(size * 1.14, size * (footing ? 1.05 : 0.74), size * 0.84);
      pose.updateMatrix();
      stones.setMatrixAt(stoneCount, pose.matrix);
      stones.setColorAt(stoneCount++, this.tint.setHex(palette[i % 3]));
    }
    stones.count = stoneCount;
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
    const anchors: Array<[number, number, number]> = [
      [-5.6, -3.3, 1.0],
      [-4.5, -2.2, 0.9],
      [-6.0, -1.8, 0.95],
      [-5.0, -4.1, 0.88],
    ];
    const bark = 0xa8795e;
    const blossoms = [0xf7b7c8, 0xfad0dc, 0xf29eb6, 0xffe3ec];

    for (const [ax, az, scale] of anchors) {
      const x = ax + (this.rng() - 0.5) * 0.12;
      const z = az + (this.rng() - 0.5) * 0.12;
      if (!this.clearGround(x, z, 0.8)) continue;
      this.addTree(x, z, scale, bark, blossoms, wood, true);
    }

    // One delicate small tree as a north-central-west accent.
    const sx = -1.5;
    const sz = -3.8;
    if (this.clearGround(sx, sz, 0.5)) {
      this.addTree(sx, sz, 0.62, bark, blossoms, wood, true);
    }
  }

  // -------------------------------------------------------------- green trees

  private buildGreenTrees(wood: Carving): void {
    const anchors: Array<[number, number, number]> = [
      [3.6, -3.4, 1.05],
      [5.3, -3.0, 0.9],
      [2.2, -4.4, 0.8],
      [-3.6, 3.4, 1.0],
      [-4.4, 3.8, 0.85],
      [-2.8, 4.5, 0.95],
    ];
    const bark = 0x9a7358;
    const greens = [0x6faf59, 0x84c469, 0x5d9a4b, 0x97d178];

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
    const palette = [0x4e8247, 0x5e9452, 0x6ba35b];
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
    const material = this.clay(0xffffff, 0.96);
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

  private wheatEar(): THREE.BufferGeometry {
    const ear = new Carving();
    ear.stem([V(0, -0.23, 0), V(0, 0.64, 0), V(0.06, 1.12, 0)],
      [0.13, 0.14, 0.018], 5, 0xfff0c2);
    for (let j = 0; j < 6; j++) {
      const a = j * 2.4, y = j * 0.12 - 0.24;
      const grain = (r: number, h: number) => V(Math.cos(a) * r, y + h, Math.sin(a) * r);
      ear.stem([grain(0, 0), grain(0.22, 0.22), grain(0.32, 0.36), grain(0.48, 0.59)],
        [0.09, 0.21, 0.17, 0.014], 5, j % 2 ? 0xffedba : 0xfff6da);
    }
    return this.keep(ear.geometry());
  }

  private buildWheat(stalkGeometry: THREE.BufferGeometry, headGeometry: THREE.BufferGeometry): void {
    const spots: WheatState[] = [];
    let attempts = 0;
    while (spots.length < 300 && attempts < 30000) {
      attempts++;
      const x = 1.8 + this.rng() * 5.2;
      const z = 0.4 + this.rng() * 5.0;
      if (this.field.getWheatMask(x, z) <= 0.25) continue;
      if (!this.clearGround(x, z, 0.15)) continue;
      spots.push({
        x,
        y: this.groundY(x, z),
        z,
        scale: 0.8 + this.rng() * 0.5,
        yaw: this.rng() * TAU,
      });
    }
    this.wheat = spots;
    if (spots.length === 0) return;

    const stalkMaterial = this.clay(0xffffff, 0.92);
    const headMaterial = this.carvedMaterial();
    const stalkMesh = new THREE.InstancedMesh(stalkGeometry, stalkMaterial, spots.length);
    const headMesh = new THREE.InstancedMesh(headGeometry, headMaterial, spots.length);
    stalkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    headMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const palette = [0xe8be54, 0xf2ce6b, 0xd9a944];
    for (let i = 0; i < spots.length; i++) {
      this.tint.setHex(palette[Math.floor(this.rng() * palette.length)]);
      stalkMesh.setColorAt(i, this.tint);
      this.tint.setHex(palette[Math.floor(this.rng() * palette.length)]);
      headMesh.setColorAt(i, this.tint);
    }
    if (stalkMesh.instanceColor) stalkMesh.instanceColor.needsUpdate = true;
    if (headMesh.instanceColor) headMesh.instanceColor.needsUpdate = true;

    this.wheatStalkMesh = stalkMesh;
    this.wheatHeadMesh = headMesh;
    this.instanced.push(stalkMesh, headMesh);
    this.group.add(stalkMesh, headMesh);
    this.updateWheat(0);
  }

  private updateWheat(elapsed: number): void {
    const stalkMesh = this.wheatStalkMesh;
    const headMesh = this.wheatHeadMesh;
    if (!stalkMesh || !headMesh) return;

    const dummy = this.dummy;
    for (let i = 0; i < this.wheat.length; i++) {
      const w = this.wheat[i];
      const wave = Math.sin(elapsed * 1.6 + w.x * 0.7 + w.z * 0.5);
      const tiltZ = wave * 0.13;
      const tiltX = wave * 0.08;
      const height = 0.55 * w.scale;

      dummy.rotation.set(tiltX, w.yaw, tiltZ);
      dummy.position.set(w.x, w.y, w.z);
      dummy.scale.set(0.045 * w.scale, height, 0.045 * w.scale);
      dummy.updateMatrix();
      stalkMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(0, height, 0).applyQuaternion(dummy.quaternion);
      dummy.position.x += w.x;
      dummy.position.y += w.y;
      dummy.position.z += w.z;
      dummy.scale.set(0.1 * w.scale, 0.18 * w.scale, 0.1 * w.scale);
      dummy.updateMatrix();
      headMesh.setMatrixAt(i, dummy.matrix);
    }
    stalkMesh.instanceMatrix.needsUpdate = true;
    headMesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ daisies

  private buildDaisies(): void {
    const clusters: Array<{ x: number; y: number; z: number }> = [];
    let attempts = 0;
    while (clusters.length < 26 && attempts < 6000) {
      attempts++;
      const x = -9 + this.rng() * 18;
      const z = -8 + this.rng() * 16;
      if (this.field.getBiomeAt(x, z) !== 'meadow') continue;
      if (!this.clearGround(x, z, 0.2)) continue;
      if (this.field.getWheatMask(x, z) > 0.25) continue;
      if (clusters.some((c) => Math.hypot(c.x - x, c.z - z) < 1.1)) continue;
      clusters.push({ x, y: this.groundY(x, z), z });
    }

    const flowers: DaisyState[] = [];
    for (const cluster of clusters) {
      const count = 3 + Math.floor(this.rng() * 3);
      for (let i = 0; i < count; i++) {
        const angle = this.rng() * TAU;
        const distance = 0.12 + this.rng() * 0.26;
        const x = cluster.x + Math.cos(angle) * distance;
        const z = cluster.z + Math.sin(angle) * distance;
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
    const geometry = this.keep(new THREE.CircleGeometry(1, 6));
    const material = this.clay(0xffd7e4, 0.9);
    material.side = THREE.DoubleSide;
    const count = 46;
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const fallback: Canopy = { x: 0, y: 4, z: 0, r: 1 };
    this.petals = [];
    for (let i = 0; i < count; i++) {
      const canopy = this.canopies.length
        ? this.canopies[i % this.canopies.length]
        : fallback;
      const angle = this.rng() * TAU;
      const radius = canopy.r * Math.sqrt(this.rng());
      const ox = canopy.x + Math.cos(angle) * radius;
      const oz = canopy.z + Math.sin(angle) * radius;
      const oy = canopy.y + (this.rng() - 0.3) * 0.3;
      this.petals.push({
        x: ox,
        y: oy,
        z: oz,
        originX: ox,
        originY: oy,
        originZ: oz,
        groundY: this.field.getGroundHeight(ox, oz) + 0.04,
        speed: 0.22 + this.rng() * 0.28,
        phase: this.rng() * TAU,
        spin: 0.7 + this.rng() * 1.4,
        size: 0.045 + this.rng() * 0.035,
        tumble: this.rng() * TAU,
      });
    }

    this.petalMesh = mesh;
    this.instanced.push(mesh);
    this.group.add(mesh);
    this.updatePetals(0, 0);
  }

  private updatePetals(dt: number, elapsed: number): void {
    const mesh = this.petalMesh;
    if (!mesh) return;
    const dummy = this.dummy;
    for (let i = 0; i < this.petals.length; i++) {
      const petal = this.petals[i];
      petal.y -= petal.speed * dt;
      petal.tumble += dt * petal.spin;
      petal.x = petal.originX + Math.sin(elapsed * 0.8 + petal.phase) * 0.32;
      petal.z = petal.originZ + Math.cos(elapsed * 0.62 + petal.phase * 1.3) * 0.24;
      if (petal.y < petal.groundY) {
        petal.y = petal.originY;
        petal.x = petal.originX;
        petal.z = petal.originZ;
      }
      dummy.position.set(petal.x, petal.y, petal.z);
      dummy.rotation.set(petal.tumble, petal.tumble * 0.6, petal.tumble * 1.4);
      dummy.scale.set(petal.size, petal.size * 1.35, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------------- clouds

  private buildClouds(): void {
    const sphere = this.keep(new THREE.SphereGeometry(1, 32, 22));
    const noise = `
      float cloudHash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yxz + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float cloudNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f*f*(3.0-2.0*f);
        vec4 a = vec4(cloudHash(i), cloudHash(i+vec3(1,0,0)),
                      cloudHash(i+vec3(0,1,0)), cloudHash(i+vec3(1,1,0)));
        i.z += 1.0;
        vec4 b = vec4(cloudHash(i), cloudHash(i+vec3(1,0,0)),
                      cloudHash(i+vec3(0,1,0)), cloudHash(i+vec3(1,1,0)));
        vec4 v = mix(a,b,f.z);
        return mix(mix(v.x,v.y,f.x), mix(v.z,v.w,f.x), f.y);
      }
      varying vec3 vFiber;
      varying vec3 vCloudNormal;
      varying vec3 vEye;
      varying float vHeight;
    `;
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        milk: { value: new THREE.Color('#FFFDF9') },
        shade: { value: new THREE.Color('#E8E3DC') },
      },
      vertexShader: noise + `
        void main() {
          vFiber = position * 2.1 + instanceMatrix[3].xyz * 1.3;
          float billow = cloudNoise(vFiber) + 0.32 * cloudNoise(vFiber * 2.2);
          vec4 puff = instanceMatrix * vec4(position * (0.9 + 0.19 * billow), 1.0);
          vHeight = puff.y;
          vec4 mv = modelViewMatrix * puff;
          vEye = -mv.xyz;
          vCloudNormal = normalMatrix * (transpose(inverse(mat3(instanceMatrix))) * normal);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: noise + `
        uniform vec3 milk, shade;
        void main() {
          float fiber = cloudNoise(vFiber * 1.3) * 0.74 + cloudNoise(vFiber * 3.1) * 0.26;
          float facing = max(dot(normalize(vEye), normalize(vCloudNormal)), 0.0);
          float density = smoothstep(0.06, 0.76, facing + (fiber - 0.5) * 0.26);
          float sunlight = smoothstep(-0.55, 0.40, vHeight + (fiber - 0.5) * 0.52);
          gl_FragColor = vec4(mix(shade, milk, sunlight), density * 0.94);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    // r172 uses a separate depth material in the directional-light shadow pass.
    const shadowOnly = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    this.materials.add(material).add(shadowOnly);
    for (let c = 0; c < 4; c++) {
      const group = new THREE.Group();
      group.position.set(
        -10 + c * 6.5 + (this.rng() - 0.5) * 2,
        6.2 + this.rng() * 1.2,
        -5 + this.rng() * 10,
      );
      const puffs = 4 + Math.floor(this.rng() * 3);
      const tufts = new THREE.InstancedMesh(sphere, material, puffs);
      const pose = new THREE.Object3D();
      for (let p = 0; p < puffs; p++) {
        const angle = (p / puffs) * TAU + this.rng() * 0.6;
        const spread = 0.5 + this.rng() * 0.9;
        pose.position.set(
          Math.cos(angle) * spread * 0.83,
          (this.rng() - 0.4) * 0.35,
          Math.sin(angle) * spread * 0.43,
        );
        const radius = 0.42 + this.rng() * 0.38;
        pose.scale.set(radius * 1.65, radius * 0.94, radius * 1.18);
        pose.updateMatrix();
        tufts.setMatrixAt(p, pose.matrix);
      }
      const proxy = new THREE.Mesh(sphere, shadowOnly);
      proxy.scale.set(1.04, 0.32, 0.58);
      proxy.castShadow = true;
      group.add(tufts, proxy);
      this.instanced.push(tufts);
      this.group.add(group);
      this.clouds.push({ group, speed: 0.16 + this.rng() * 0.12 });
    }
  }
}
