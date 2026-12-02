import * as THREE from 'three';
import type { DioramaField } from './diorama';

const TAU = Math.PI * 2;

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

interface SwayTree {
  crown: THREE.Group;
  phase: number;
  amount: number;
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

/**
 * Procedural soft-clay storybook props for chapter one (Spring Blossom Creek Meadow).
 * Every ground prop is sampled onto the diorama surface and kept clear of water and paths.
 */
export class PastureProps {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly rng: () => number;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly instanced: THREE.InstancedMesh[] = [];
  private readonly swayTrees: SwayTree[] = [];
  private readonly canopies: Canopy[] = [];
  private readonly clouds: CloudState[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tint = new THREE.Color();

  private petals: PetalState[] = [];
  private petalMesh: THREE.InstancedMesh | null = null;
  private wheat: WheatState[] = [];
  private wheatStalkMesh: THREE.InstancedMesh | null = null;
  private wheatHeadMesh: THREE.InstancedMesh | null = null;

  constructor(field: DioramaField) {
    this.field = field;
    this.rng = mulberry32(0x51a9c0de);
    this.group.name = 'Pasture props';

    const sphere = this.keep(new THREE.SphereGeometry(1, 14, 10));
    const branch = this.keep(new THREE.CylinderGeometry(1, 1, 1, 8));
    const stalk = this.keep(new THREE.ConeGeometry(1, 1, 6));

    this.buildCherryTrees(sphere, branch);
    this.buildGreenTrees(sphere, branch);
    this.buildHedge(sphere);
    this.buildWheat(stalk, sphere);
    this.buildDaisies(sphere);
    this.buildPetals();
    this.buildClouds(sphere);
  }

  update(dt: number, elapsed: number): void {
    for (const tree of this.swayTrees) {
      tree.crown.rotation.z = Math.sin(elapsed * 0.9 + tree.phase) * tree.amount;
      tree.crown.rotation.x = Math.cos(elapsed * 0.7 + tree.phase) * tree.amount * 0.6;
    }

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
    this.swayTrees.length = 0;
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

  // ------------------------------------------------------------ cherry trees

  private buildCherryTrees(sphere: THREE.BufferGeometry, branch: THREE.BufferGeometry): void {
    const anchors: Array<[number, number, number]> = [
      [-5.6, -3.3, 1.0],
      [-4.5, -2.2, 0.9],
      [-6.0, -1.8, 0.95],
      [-5.0, -4.1, 0.88],
    ];
    const bark = this.clay(0xa8795e, 0.95);
    const blossoms = [0xf7b7c8, 0xfad0dc, 0xf29eb6, 0xffe3ec]
      .map((color) => this.clay(color, 0.9));

    for (const [ax, az, scale] of anchors) {
      const x = ax + (this.rng() - 0.5) * 0.12;
      const z = az + (this.rng() - 0.5) * 0.12;
      if (!this.clearGround(x, z, 0.8)) continue;
      this.addTree(x, z, scale, bark, blossoms, sphere, branch, true);
    }

    // One delicate small tree as a north-central-west accent.
    const sx = -1.5;
    const sz = -3.8;
    if (this.clearGround(sx, sz, 0.5)) {
      this.addTree(sx, sz, 0.62, bark, blossoms, sphere, branch, true);
    }
  }

  // -------------------------------------------------------------- green trees

  private buildGreenTrees(sphere: THREE.BufferGeometry, branch: THREE.BufferGeometry): void {
    const anchors: Array<[number, number, number]> = [
      [3.6, -3.4, 1.05],
      [5.3, -3.0, 0.9],
      [2.2, -4.4, 0.8],
      [-3.6, 3.4, 1.0],
      [-4.4, 3.8, 0.85],
      [-2.8, 4.5, 0.95],
    ];
    const bark = this.clay(0x9a7358, 0.95);
    const greens = [0x6faf59, 0x84c469, 0x5d9a4b, 0x97d178]
      .map((color) => this.clay(color, 0.93));

    for (const [ax, az, scale] of anchors) {
      const x = ax + (this.rng() - 0.5) * 0.14;
      const z = az + (this.rng() - 0.5) * 0.14;
      if (!this.clearGround(x, z, 0.6)) continue;
      if (this.field.getWheatMask(x, z) > 0.25) continue;
      this.addTree(x, z, scale, bark, greens, sphere, branch, false);
    }
  }

  private addTree(
    x: number,
    z: number,
    scale: number,
    bark: THREE.Material,
    crownMaterials: THREE.Material[],
    sphere: THREE.BufferGeometry,
    branch: THREE.BufferGeometry,
    cherry: boolean,
  ): void {
    const tree = new THREE.Group();
    const baseY = this.groundY(x, z);
    tree.position.set(x, baseY, z);

    const trunkHeight = (0.95 + this.rng() * 0.35) * scale;
    const trunkRadius = 0.11 * scale;
    const bend = (this.rng() - 0.5) * 0.22;

    const trunk = new THREE.Mesh(branch, bark);
    trunk.scale.set(trunkRadius, trunkHeight, trunkRadius);
    trunk.position.set(bend * trunkHeight * 0.25, trunkHeight * 0.5, 0);
    trunk.rotation.z = -bend;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    tree.add(trunk);

    const crown = new THREE.Group();
    crown.position.set(bend * trunkHeight * 0.5, trunkHeight * 0.92, 0);
    tree.add(crown);

    const forks = 1 + Math.floor(this.rng() * 2);
    for (let i = 0; i < forks; i++) {
      const angle = this.rng() * TAU;
      const length = trunkHeight * (0.34 + this.rng() * 0.2);
      const fork = new THREE.Mesh(branch, bark);
      fork.scale.set(trunkRadius * 0.55, length, trunkRadius * 0.55);
      fork.position.set(
        Math.cos(angle) * length * 0.22,
        length * 0.42,
        Math.sin(angle) * length * 0.22,
      );
      fork.rotation.z = -Math.cos(angle) * 0.6;
      fork.rotation.x = Math.sin(angle) * 0.6;
      fork.castShadow = true;
      crown.add(fork);
    }

    const blobs = 5 + Math.floor(this.rng() * 3);
    const crownRadius = (cherry ? 0.62 : 0.72) * scale;
    for (let i = 0; i < blobs; i++) {
      const angle = (i / blobs) * TAU + this.rng() * 0.7;
      const distance = crownRadius * (0.32 + this.rng() * 0.55);
      const blob = new THREE.Mesh(
        sphere,
        crownMaterials[Math.floor(this.rng() * crownMaterials.length)],
      );
      blob.position.set(
        Math.cos(angle) * distance,
        (this.rng() - 0.35) * crownRadius * 0.9,
        Math.sin(angle) * distance,
      );
      const radius = crownRadius * (0.5 + this.rng() * 0.32);
      blob.scale.set(
        radius * (0.95 + this.rng() * 0.2),
        radius * (0.82 + this.rng() * 0.2),
        radius,
      );
      blob.castShadow = true;
      blob.receiveShadow = true;
      crown.add(blob);
    }

    if (cherry) {
      this.canopies.push({
        x: x + crown.position.x,
        y: baseY + crown.position.y,
        z: z + crown.position.z,
        r: crownRadius * 0.7,
      });
    }

    this.group.add(tree);
    this.swayTrees.push({
      crown,
      phase: this.rng() * TAU,
      amount: 0.015 + this.rng() * 0.01,
    });
  }

  // ------------------------------------------------------------------- hedge

  private buildHedge(sphere: THREE.BufferGeometry): void {
    const materials = [0x4e8247, 0x5e9452, 0x6ba35b]
      .map((color) => this.clay(color, 0.95));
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
      const bush = new THREE.Mesh(
        sphere,
        materials[Math.floor(this.rng() * materials.length)],
      );
      const radius = 0.26 + this.rng() * 0.22;
      bush.position.set(x, this.groundY(x, z) + radius * 0.72, z);
      bush.scale.set(
        radius * (0.9 + this.rng() * 0.25),
        radius * (0.8 + this.rng() * 0.35),
        radius,
      );
      bush.rotation.y = this.rng() * TAU;
      bush.castShadow = true;
      bush.receiveShadow = true;
      this.group.add(bush);
    }
  }

  // ------------------------------------------------------------------- wheat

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
    const headMaterial = this.clay(0xffffff, 0.9);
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

      dummy.position.set(
        w.x + Math.sin(tiltZ) * height,
        w.y + Math.cos(tiltZ) * Math.cos(tiltX) * height,
        w.z - Math.sin(tiltX) * height,
      );
      dummy.scale.set(0.1 * w.scale, 0.18 * w.scale, 0.1 * w.scale);
      dummy.updateMatrix();
      headMesh.setMatrixAt(i, dummy.matrix);
    }
    stalkMesh.instanceMatrix.needsUpdate = true;
    headMesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ daisies

  private buildDaisies(sphere: THREE.BufferGeometry): void {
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

    const petalsPerFlower = 5;
    const petalMesh = new THREE.InstancedMesh(
      sphere,
      this.clay(0xfff6cc, 0.92),
      flowers.length * petalsPerFlower,
    );
    const centerMesh = new THREE.InstancedMesh(
      sphere,
      this.clay(0xf4c542, 0.9),
      flowers.length,
    );
    const leafMesh = new THREE.InstancedMesh(
      sphere,
      this.clay(0x8fbf66, 0.95),
      flowers.length * 2,
    );

    const dummy = this.dummy;
    let petalIndex = 0;
    let centerIndex = 0;
    let leafIndex = 0;
    for (const flower of flowers) {
      const s = flower.scale;
      dummy.rotation.set(0, 0, 0);
      dummy.position.set(flower.x, flower.y + 0.055 * s, flower.z);
      dummy.scale.setScalar(0.042 * s);
      dummy.updateMatrix();
      centerMesh.setMatrixAt(centerIndex++, dummy.matrix);

      for (let p = 0; p < petalsPerFlower; p++) {
        const angle = flower.rotation + (p / petalsPerFlower) * TAU;
        dummy.position.set(
          flower.x + Math.cos(angle) * 0.07 * s,
          flower.y + 0.05 * s,
          flower.z + Math.sin(angle) * 0.07 * s,
        );
        dummy.rotation.set(0, -angle, 0);
        dummy.scale.set(0.055 * s, 0.02 * s, 0.032 * s);
        dummy.updateMatrix();
        petalMesh.setMatrixAt(petalIndex++, dummy.matrix);
      }

      for (let leaf = 0; leaf < 2; leaf++) {
        const angle = flower.rotation + leaf * Math.PI + 0.6;
        dummy.position.set(
          flower.x + Math.cos(angle) * 0.1 * s,
          flower.y + 0.012 * s,
          flower.z + Math.sin(angle) * 0.1 * s,
        );
        dummy.rotation.set(0, -angle, 0);
        dummy.scale.set(0.075 * s, 0.012 * s, 0.04 * s);
        dummy.updateMatrix();
        leafMesh.setMatrixAt(leafIndex++, dummy.matrix);
      }
    }

    this.instanced.push(petalMesh, centerMesh, leafMesh);
    this.group.add(petalMesh, centerMesh, leafMesh);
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

  private buildClouds(sphere: THREE.BufferGeometry): void {
    const material = this.clay(0xfffdf9, 0.96);
    for (let c = 0; c < 4; c++) {
      const group = new THREE.Group();
      group.position.set(
        -10 + c * 6.5 + (this.rng() - 0.5) * 2,
        6.2 + this.rng() * 1.2,
        -5 + this.rng() * 10,
      );
      const puffs = 4 + Math.floor(this.rng() * 3);
      for (let p = 0; p < puffs; p++) {
        const angle = (p / puffs) * TAU + this.rng() * 0.6;
        const spread = 0.5 + this.rng() * 0.9;
        const puff = new THREE.Mesh(sphere, material);
        puff.position.set(
          Math.cos(angle) * spread,
          (this.rng() - 0.4) * 0.35,
          Math.sin(angle) * spread * 0.6,
        );
        const radius = 0.42 + this.rng() * 0.38;
        puff.scale.set(radius * 1.25, radius * 0.8, radius);
        puff.castShadow = true;
        puff.receiveShadow = false;
        group.add(puff);
      }
      this.group.add(group);
      this.clouds.push({ group, speed: 0.16 + this.rng() * 0.12 });
    }
  }
}
