import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import type { SavedDecoration } from '../systems/saveSystem';
import { getDecorationCatalogItem, isDecorationType, type DecorationType } from '../systems/progression';
import type { DioramaField } from './diorama';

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
  light?: THREE.PointLight;
  wick?: THREE.MeshStandardMaterial;
  glowDisc?: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  blades?: THREE.Group;
  swayPivot?: THREE.Group;
  phase: number;
}

function clayMat(color: number, roughness = 0.84, metalness = 0.04): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function createGlowDisc(radius: number): THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial> {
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

interface BuiltParts {
  visual: THREE.Group;
  hitBox: THREE.Mesh;
  light?: THREE.PointLight;
  wick?: THREE.MeshStandardMaterial;
  glowDisc?: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  blades?: THREE.Group;
  swayPivot?: THREE.Group;
}

function buildDecorationModel(type: DecorationType, isPreview = false): BuiltParts {
  const visual = new THREE.Group();
  let light: THREE.PointLight | undefined;
  let wick: THREE.MeshStandardMaterial | undefined;
  let glowDisc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial> | undefined;
  let blades: THREE.Group | undefined;
  let swayPivot: THREE.Group | undefined;

  let hitW = 0.9;
  let hitH = 1.2;
  let hitD = 0.9;

  if (type === 'sakura_tree') {
    hitW = 1.35;
    hitH = 2.05;
    hitD = 1.35;
    const bark = clayMat(0x7c5842, 0.9);
    const blossomMain = clayMat(0xf4b3c5, 0.84);
    const blossomLight = clayMat(0xfad2de, 0.82);
    const blossomDeep = clayMat(0xe58ea8, 0.86);
    const moss = clayMat(0x7e9d5b, 0.92);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.19, 1.08, 10), bark);
    trunk.position.set(0, 0.52, 0);
    trunk.rotation.z = 0.06;
    trunk.castShadow = !isPreview;
    trunk.receiveShadow = !isPreview;
    visual.add(trunk);

    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.10, 0.62, 8), bark);
    branch.position.set(-0.22, 0.94, 0.06);
    branch.rotation.z = 0.58;
    branch.castShadow = !isPreview;
    visual.add(branch);

    const branch2 = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.085, 0.54, 8), bark);
    branch2.position.set(0.24, 0.98, -0.05);
    branch2.rotation.z = -0.52;
    branch2.castShadow = !isPreview;
    visual.add(branch2);

    const stone = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), moss);
    stone.position.set(0.18, 0.05, 0.12);
    stone.scale.set(1.2, 0.5, 0.9);
    visual.add(stone);

    const canopy = new THREE.Group();
    canopy.position.set(0, 1.05, 0);
    swayPivot = canopy;
    visual.add(canopy);

    const puffs: Array<[number, number, number, number, THREE.MeshStandardMaterial]> = [
      [0.0, 0.48, 0.0, 0.48, blossomMain],
      [-0.42, 0.24, 0.14, 0.36, blossomLight],
      [0.44, 0.26, -0.08, 0.38, blossomMain],
      [0.12, 0.30, 0.38, 0.34, blossomLight],
      [-0.14, 0.28, -0.36, 0.35, blossomDeep],
      [0.24, 0.62, 0.16, 0.30, blossomLight],
      [-0.26, 0.56, -0.14, 0.32, blossomDeep],
      [0.0, 0.14, 0.0, 0.34, blossomDeep],
    ];
    const puffGeo = new THREE.SphereGeometry(1, 12, 10);
    for (const [px, py, pz, r, mat] of puffs) {
      const m = new THREE.Mesh(puffGeo, mat);
      m.position.set(px, py, pz);
      m.scale.set(r * 1.12, r * 0.88, r * 1.08);
      m.castShadow = !isPreview;
      m.receiveShadow = !isPreview;
      canopy.add(m);
    }
  } else if (type === 'warm_lantern') {
    hitW = 0.72;
    hitH = 1.55;
    hitD = 0.72;
    const iron = clayMat(0x3f3a36, 0.6, 0.35);
    const stone = clayMat(0x988e7d, 0.94);
    const glass = new THREE.MeshStandardMaterial({
      color: 0xffe8b5,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      roughness: 0.4,
    });
    wick = new THREE.MeshStandardMaterial({
      color: 0xffe8b8,
      emissive: 0xffc76e,
      emissiveIntensity: isPreview ? 1.4 : 0,
      roughness: 0.7,
    });

    const base = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), stone);
    base.scale.set(1.1, 0.65, 1.0);
    base.position.y = 0.06;
    visual.add(base);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.044, 1.24, 10), iron);
    pole.position.y = 0.66;
    pole.castShadow = !isPreview;
    visual.add(pole);

    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.34, 8), iron);
    arm.position.set(0.12, 1.28, 0);
    arm.rotation.z = -1.18;
    arm.castShadow = !isPreview;
    visual.add(arm);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.14, 6), iron);
    cap.position.set(0.24, 1.24, 0);
    cap.castShadow = !isPreview;
    visual.add(cap);

    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.095, 0.21, 6), glass);
    shade.position.set(0.24, 1.08, 0);
    shade.userData.skipAO = true;
    visual.add(shade);

    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 8), wick);
    flame.position.set(0.24, 1.08, 0);
    flame.scale.set(1, 1.45, 1);
    visual.add(flame);

    if (!isPreview) {
      light = new THREE.PointLight(0xffc472, 0, 5.2, 1.8);
      light.position.set(0.24, 1.08, 0);
      visual.add(light);
      glowDisc = createGlowDisc(1.22);
      visual.add(glowDisc);
    }
  } else if (type === 'stone_lantern') {
    hitW = 0.72;
    hitH = 0.98;
    hitD = 0.72;
    const stone = clayMat(0xa59b8a, 0.94);
    const stoneDark = clayMat(0x887f70, 0.95);
    wick = new THREE.MeshStandardMaterial({
      color: 0xffebb8,
      emissive: 0xffbe5c,
      emissiveIntensity: isPreview ? 1.4 : 0,
      roughness: 0.72,
    });

    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.24, 0.14, 8), stoneDark);
    pedestal.position.y = 0.07;
    pedestal.castShadow = pedestal.receiveShadow = !isPreview;
    visual.add(pedestal);

    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.13, 0.34, 8), stone);
    pillar.position.y = 0.29;
    pillar.castShadow = pillar.receiveShadow = !isPreview;
    visual.add(pillar);

    const tray = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.14, 0.09, 6), stoneDark);
    tray.position.y = 0.49;
    tray.castShadow = !isPreview;
    visual.add(tray);

    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), wick);
    flame.position.y = 0.61;
    visual.add(flame);

    const cornerGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.17, 6);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const post = new THREE.Mesh(cornerGeo, stone);
      post.position.set(Math.cos(a) * 0.12, 0.61, Math.sin(a) * 0.12);
      visual.add(post);
    }

    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.17, 6), stone);
    roof.position.y = 0.78;
    roof.castShadow = !isPreview;
    visual.add(roof);

    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.048, 8, 8), stoneDark);
    finial.position.y = 0.89;
    visual.add(finial);

    if (!isPreview) {
      light = new THREE.PointLight(0xffbe64, 0, 4.4, 1.8);
      light.position.set(0, 0.61, 0);
      visual.add(light);
      glowDisc = createGlowDisc(1.05);
      visual.add(glowDisc);
    }
  } else if (type === 'flower_patch') {
    hitW = 1.05;
    hitH = 0.58;
    hitD = 1.05;
    const leafA = clayMat(0x5f9446, 0.86);
    const leafB = clayMat(0x76ab56, 0.84);
    const petalWhite = clayMat(0xfffaf0, 0.8);
    const petalYellow = clayMat(0xfae07a, 0.78);
    const centerGold = clayMat(0xebae34, 0.74);

    const tuft = new THREE.Group();
    swayPivot = tuft;
    visual.add(tuft);

    const leafGeo = new THREE.SphereGeometry(0.16, 10, 8);
    const bushCoords: Array<[number, number, number, number, THREE.MeshStandardMaterial]> = [
      [0, 0.10, 0, 1.15, leafA],
      [-0.24, 0.08, 0.12, 0.92, leafB],
      [0.24, 0.08, -0.10, 0.96, leafA],
      [0.10, 0.09, 0.22, 0.85, leafB],
      [-0.14, 0.09, -0.22, 0.88, leafB],
    ];
    for (const [bx, by, bz, s, mat] of bushCoords) {
      const m = new THREE.Mesh(leafGeo, mat);
      m.position.set(bx, by, bz);
      m.scale.set(s * 1.15, s * 0.68, s * 1.05);
      m.castShadow = !isPreview;
      m.receiveShadow = !isPreview;
      tuft.add(m);
    }

    const stemGeo = new THREE.CylinderGeometry(0.012, 0.015, 0.24, 6);
    const petalGeo = new THREE.SphereGeometry(0.042, 8, 6);
    const centerGeo = new THREE.SphereGeometry(0.036, 8, 6);
    const flowers: Array<[number, number, number, boolean]> = [
      [0.0, 0.27, 0.02, false],
      [-0.24, 0.22, 0.14, true],
      [0.25, 0.23, -0.08, false],
      [0.13, 0.24, 0.21, true],
      [-0.15, 0.24, -0.20, true],
      [-0.08, 0.21, 0.26, false],
      [0.20, 0.20, 0.16, false],
    ];
    for (const [fx, fy, fz, isYellow] of flowers) {
      const stem = new THREE.Mesh(stemGeo, leafA);
      stem.position.set(fx, fy * 0.5, fz);
      tuft.add(stem);

      const head = new THREE.Group();
      head.position.set(fx, fy, fz);
      const pMat = isYellow ? petalYellow : petalWhite;
      for (let k = 0; k < 5; k++) {
        const a = (k * Math.PI * 2) / 5;
        const p = new THREE.Mesh(petalGeo, pMat);
        p.position.set(Math.cos(a) * 0.048, 0, Math.sin(a) * 0.048);
        p.scale.set(1, 0.55, 1);
        head.add(p);
      }
      const c = new THREE.Mesh(centerGeo, centerGold);
      c.position.y = 0.014;
      head.add(c);
      tuft.add(head);
    }
  } else {
    // windmill
    hitW = 1.2;
    hitH = 2.05;
    hitD = 1.2;
    const plaster = clayMat(0xf4ead7, 0.88);
    const wood = clayMat(0x8b6242, 0.84);
    const roof = clayMat(0xc4694f, 0.82);
    const sailMat = clayMat(0xfdf7ea, 0.86);
    const stone = clayMat(0x9a9182, 0.94);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.24, 8), stone);
    base.position.y = 0.12;
    base.castShadow = base.receiveShadow = !isPreview;
    visual.add(base);

    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.40, 1.06, 8), plaster);
    tower.position.y = 0.74;
    tower.castShadow = tower.receiveShadow = !isPreview;
    visual.add(tower);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.37, 0.42, 8), roof);
    cap.position.y = 1.46;
    cap.castShadow = !isPreview;
    visual.add(cap);

    const door = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.30, 0.06), wood);
    door.position.set(0, 0.36, 0.37);
    visual.add(door);

    const hub = new THREE.Group();
    hub.position.set(0, 1.18, 0.33);
    blades = hub;
    visual.add(hub);

    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.12, 10).rotateX(Math.PI / 2), wood);
    hub.add(axle);

    const armGeo = new THREE.BoxGeometry(0.042, 0.68, 0.025);
    const sailGeo = new THREE.BoxGeometry(0.18, 0.48, 0.016);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Group();
      blade.rotation.z = (i * Math.PI) / 2;
      const arm = new THREE.Mesh(armGeo, wood);
      arm.position.set(0, 0.34, 0);
      arm.castShadow = !isPreview;
      blade.add(arm);

      const sail = new THREE.Mesh(sailGeo, sailMat);
      sail.position.set(0.09, 0.42, 0.01);
      sail.rotation.y = 0.16;
      sail.castShadow = !isPreview;
      blade.add(sail);
      hub.add(blade);
    }
  }

  const hitBox = new THREE.Mesh(
    new THREE.BoxGeometry(hitW, hitH, hitD),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitBox.position.y = hitH * 0.5;
  hitBox.userData.skipAO = true;

  return { visual, hitBox, light, wick, glowDisc, blades, swayPivot };
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      geometries.add(obj.geometry);
      if (Array.isArray(obj.material)) obj.material.forEach((m) => materials.add(m));
      else materials.add(obj.material);
    }
    if (obj instanceof THREE.PointLight) obj.dispose();
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}

/**
 * 玩家摆放的功能装饰物管理器：
 * 负责 3D 软陶模型构建、Tactile Snap 落位与拎起动画、夜间暖光联动及生态锚点导出。
 */
export class PastureDecorations {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly items = new Map<string, InternalDecoration>();
  private phaseCounter = 0;

  constructor(field: DioramaField, initial: ReadonlyArray<SavedDecoration> = []) {
    this.field = field;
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
    const built = buildDecorationModel(saved.type, false);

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
      scaleSpring,
      liftSpring,
      charge: 0,
      lifted: false,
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
    disposeObjectTree(entry.root);
    return {
      id: entry.id,
      type: entry.type,
      x: entry.x,
      z: entry.z,
      yaw: entry.yaw,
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
    const group = new THREE.Group();
    group.name = `DecorationPreview:${type}`;
    const built = buildDecorationModel(type, true);
    built.visual.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData.skipAO = true;
        obj.castShadow = false;
        const mat = obj.material;
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.transparent = true;
          mat.opacity = Math.min(mat.opacity, 0.78);
        }
      }
    });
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
        disposeObjectTree(group);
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
      if (d.type === 'sakura_tree') out.push({ x: d.x, z: d.z });
    }
    return out;
  }

  getDaisySpots(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const d of this.items.values()) {
      if (d.type === 'flower_patch') out.push({ x: d.x, z: d.z });
    }
    return out;
  }

  update(dt: number, elapsed: number, lampGlow: number): void {
    const glow = THREE.MathUtils.clamp(lampGlow, 0, 1);

    for (const entry of this.items.values()) {
      entry.scaleSpring.step(dt);
      entry.liftSpring.step(dt);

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
        entry.light.intensity = eff * breath * (entry.type === 'warm_lantern' ? 2.3 : 1.7);
        entry.light.visible = eff > 0.01;
        entry.glowDisc.visible = eff > 0.01 && !entry.lifted;
        entry.glowDisc.material.uniforms.uGlow.value = eff * breath;
      }
    }
  }

  dispose(): void {
    for (const entry of this.items.values()) {
      disposeObjectTree(entry.root);
    }
    this.items.clear();
    this.group.removeFromParent();
    this.group.clear();
  }
}
