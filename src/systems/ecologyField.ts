import * as THREE from 'three';
import type { DioramaField } from '../world/diorama';

const ECOLOGY_MIN_X = -22;
const ECOLOGY_MAX_X = 22;
const ECOLOGY_MIN_Z = -19;
const ECOLOGY_MAX_Z = 19;
const ECOLOGY_COLS = 64;
const ECOLOGY_ROWS = 56;
const TOTAL_CELLS = ECOLOGY_COLS * ECOLOGY_ROWS;
const CELL_WIDTH = (ECOLOGY_MAX_X - ECOLOGY_MIN_X) / ECOLOGY_COLS;
const CELL_DEPTH = (ECOLOGY_MAX_Z - ECOLOGY_MIN_Z) / ECOLOGY_ROWS;
const STATIC_INTERVAL = 0.85;
const TEXTURE_INTERVAL = 0.15;
const GRAZE_RADIUS = 0.95;
const FENCE_REACH = 4.6;
const FENCE_RAYS = Array.from({ length: 8 }, (_, i) => {
  const angle = i * Math.PI / 4;
  return { x: FENCE_REACH * Math.cos(angle), z: FENCE_REACH * Math.sin(angle) };
});

export const ECOLOGY_BOUNDS = new THREE.Vector4(
  ECOLOGY_MIN_X, ECOLOGY_MIN_Z, 1 / (ECOLOGY_MAX_X - ECOLOGY_MIN_X), 1 / (ECOLOGY_MAX_Z - ECOLOGY_MIN_Z),
);
export const MIN_GRASS_LUSH = 0.34;

export interface EcologySpot {
  x: number;
  z: number;
  /** 成熟度或其他强度权重，默认为 1。 */
  strength?: number;
}

export interface EcologyFenceSegment {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

export interface EcologySnapshotInput {
  nightFactor: number;
  noonFactor: number;
  sakuraTrees: ReadonlyArray<EcologySpot>;
  greenTrees: ReadonlyArray<EcologySpot>;
  lanterns: ReadonlyArray<EcologySpot>;
  daisies: ReadonlyArray<EcologySpot>;
  riverStones: ReadonlyArray<EcologySpot>;
  windmills: ReadonlyArray<EcologySpot>;
  farmlands: ReadonlyArray<EcologySpot>;
  fences: ReadonlyArray<EcologyFenceSegment>;
  sheep: ReadonlyArray<{ id: number; x: number; z: number }>;
}

export interface EcologySample {
  forage: number;
  moisture: number;
  shelter: number;
  novelty: number;
  enclosure: number;
  grassLush: number;
}

export interface EcologyQueryWeights {
  forage?: number;
  moisture?: number;
  shelter?: number;
  novelty?: number;
  enclosure?: number;
  /** 每米距离惩罚，默认为 0.035。 */
  distancePenalty?: number;
  /** 每只邻近小羊的拥挤惩罚权重，默认为 0。 */
  avoidCrowd?: number;
}

interface EcologyQueryOptions {
  excludeSheepId?: number;
  minDist?: number;
  maxDist?: number;
  requireDry?: boolean;
  nearWaterBank?: boolean;
  predicate?: (x: number, z: number) => boolean;
  random?: () => number;
}

interface NoveltySpot {
  x: number;
  z: number;
  strength: number;
  duration: number;
  remaining: number;
}

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const cellX = (col: number) => ECOLOGY_MIN_X + (col + 0.5) * CELL_WIDTH;
const cellZ = (row: number) => ECOLOGY_MIN_Z + (row + 0.5) * CELL_DEPTH;
const spotStrength = (spot: EcologySpot) => clamp(spot.strength ?? 1, 0, 1);

function hasMatureNeighbor(spot: EcologySpot, neighbors: ReadonlyArray<EcologySpot>, radius: number): boolean {
  return neighbors.some(other => spotStrength(other) >= 0.5 && Math.hypot(spot.x - other.x, spot.z - other.z) <= radius);
}

function fenceDistance(x: number, z: number, fence: EcologyFenceSegment): number {
  const dx = fence.x2 - fence.x1;
  const dz = fence.z2 - fence.z1;
  const lengthSquared = dx * dx + dz * dz;
  const t = lengthSquared > 0 ? clamp(((x - fence.x1) * dx + (z - fence.z1) * dz) / lengthSquared, 0, 1) : 0;
  return Math.hypot(x - (fence.x1 + t * dx), z - (fence.z1 + t * dz));
}

function hitsFence(x: number, z: number, ray: EcologySpot, fence: EcologyFenceSegment): boolean {
  const dx = fence.x2 - fence.x1;
  const dz = fence.z2 - fence.z1;
  const cross = ray.x * dz - ray.z * dx;
  if (Math.abs(cross) < 1e-8) return false;
  const ox = fence.x1 - x;
  const oz = fence.z1 - z;
  const alongRay = (ox * dz - oz * dx) / cross;
  const alongFence = (ox * ray.z - oz * ray.x) / cross;
  return alongRay > 1e-8 && alongRay <= 1 && alongFence >= 0 && alongFence <= 1;
}

export class EcologyField {
  private readonly grassLush = new Float32Array(TOTAL_CELLS).fill(1);
  private readonly baseMoisture = new Float32Array(TOTAL_CELLS);
  private readonly staticForage = new Float32Array(TOTAL_CELLS);
  private readonly staticShelter = new Float32Array(TOTAL_CELLS);
  private readonly staticNovelty = new Float32Array(TOTAL_CELLS);
  private readonly enclosureField = new Float32Array(TOTAL_CELLS);
  private readonly dryLand = new Uint8Array(TOTAL_CELLS);
  private readonly grazedCells = new Set<number>();
  private readonly dynamicNovelty: NoveltySpot[] = [];
  private lastSheep: EcologySnapshotInput['sheep'] = [];
  private readonly texturePixels = new Uint8Array(TOTAL_CELLS * 4);
  private readonly grassLushTexture = new THREE.DataTexture(
    this.texturePixels, ECOLOGY_COLS, ECOLOGY_ROWS, THREE.RGBAFormat, THREE.UnsignedByteType,
  );
  private staticDirty = true;
  private staticElapsed = 0;
  private textureElapsed = 0;
  private textureDirty = false;

  constructor(private readonly field: DioramaField) {
    for (let i = 0; i < TOTAL_CELLS; i++) {
      const x = cellX(i % ECOLOGY_COLS);
      const z = cellZ(Math.floor(i / ECOLOGY_COLS));
      const bankDistance = field.getStreamDistance(x, z) - field.streamHalfWidth;
      const moisture = 1 - smoothstep(bankDistance, 0, 4.8);
      this.baseMoisture[i] = moisture;
      this.dryLand[i] = Number(
        field.isInsideFullIsland(x, z) && bankDistance >= 0 && field.getGroundHeight(x, z) > field.waterLevel,
      );
      const offset = i * 4;
      this.texturePixels[offset] = 255;
      this.texturePixels[offset + 1] = Math.round(this.baseMoisture[i] * 255);
      this.texturePixels[offset + 2] = 255;
      this.texturePixels[offset + 3] = 255;
    }
    const texture = this.grassLushTexture;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.flipY = false;
    texture.needsUpdate = true;
  }

  markStaticDirty(): void {
    this.staticDirty = true;
  }

  notifyNovelty(x: number, z: number, strength = 1, durationSeconds = 65): void {
    if (!(strength > 0 && durationSeconds > 0)) return;
    if (this.dynamicNovelty.length >= 12) this.dynamicNovelty.shift();
    this.dynamicNovelty.push({ x, z, strength: clamp(strength, 0, 1), duration: durationSeconds, remaining: durationSeconds });
  }

  /** 返回本次咬食实际取得的丰茂度，按咬食范围内的高斯权重归一化。 */
  consumeForage(x: number, z: number, amount: number): number {
    if (!(amount > 0) || !this.field.isInsidePasture(x, z)) return 0;
    let consumed = 0;
    let totalWeight = 0;
    this.forEachNearbyCell(x, z, GRAZE_RADIUS, (i, distance) => {
      if (!this.dryLand[i]) return;
      const weight = Math.exp(-3 * (distance / GRAZE_RADIUS) ** 2);
      const previous = this.grassLush[i];
      const next = Math.fround(Math.max(MIN_GRASS_LUSH, previous - amount * weight));
      if (next < previous) {
        this.grassLush[i] = next;
        this.grazedCells.add(i);
        this.textureDirty = true;
        consumed += previous - next;
      }
      totalWeight += weight;
    });
    if (consumed > 0) this.syncGrassTexture();
    return totalWeight > 0 ? consumed / totalWeight : 0;
  }

  applyOfflineRecovery(elapsedSeconds: number): void {
    if (!(elapsedSeconds > 0)) return;
    this.recoverGrass(elapsedSeconds);
    this.ageNovelty(elapsedSeconds);
    this.syncGrassTexture();
  }

  update(dt: number, input: EcologySnapshotInput): void {
    const elapsed = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    this.lastSheep = input.sheep.map(({ id, x, z }) => ({ id, x, z }));
    this.staticElapsed += elapsed;
    if (this.staticDirty || this.staticElapsed >= STATIC_INTERVAL) {
      this.rebuildStaticFields(input);
      this.staticElapsed = this.staticDirty ? 0 : this.staticElapsed % STATIC_INTERVAL;
      this.staticDirty = false;
    }
    this.ageNovelty(elapsed);
    this.recoverGrass(elapsed);
    this.textureElapsed += elapsed;
    if (this.textureElapsed >= TEXTURE_INTERVAL) {
      this.syncGrassTexture();
      this.textureElapsed %= TEXTURE_INTERVAL;
    }
  }

  sample(x: number, z: number, excludeSheepId?: number): EcologySample {
    const gx = clamp((x - ECOLOGY_MIN_X) / CELL_WIDTH - 0.5, 0, ECOLOGY_COLS - 1);
    const gz = clamp((z - ECOLOGY_MIN_Z) / CELL_DEPTH - 0.5, 0, ECOLOGY_ROWS - 1);
    const col = Math.floor(gx);
    const row = Math.floor(gz);
    const i = row * ECOLOGY_COLS + col;
    const right = col < ECOLOGY_COLS - 1 ? 1 : 0;
    const below = row < ECOLOGY_ROWS - 1 ? ECOLOGY_COLS : 0;
    const read = (layer: Float32Array | Uint8Array) => lerp(
      lerp(layer[i], layer[i + right], gx - col),
      lerp(layer[i + below], layer[i + below + right], gx - col),
      gz - row,
    );
    const grassLush = clamp(read(this.grassLush), MIN_GRASS_LUSH, 1);
    const crowd = this.crowdAt(x, z, excludeSheepId);
    return {
      forage: clamp(read(this.staticForage) + 0.72 * grassLush * read(this.dryLand), 0, 1),
      moisture: read(this.baseMoisture),
      shelter: clamp(read(this.staticShelter), 0, 1),
      novelty: clamp(read(this.staticNovelty) + this.hotspotNovelty(x, z) + 0.18 * crowd, 0, 1),
      enclosure: read(this.enclosureField),
      grassLush,
    };
  }

  /**
   * 扫描牧场返回最多 `limit` 个空间分散的高分候选点（默认彼此间距 >= 1.4m），
   * 供 AI 进一步按 A* 真实步行距离择优，避免只看直线距离绕远路。
   */
  findTopSpots(
    originX: number,
    originZ: number,
    weights: EcologyQueryWeights,
    options: EcologyQueryOptions = {},
    limit = 4,
    minSeparation = 1.4,
  ): Array<{ x: number; z: number; score: number; rawScore: number }> {
    const { excludeSheepId, minDist = 0, maxDist = Infinity, requireDry, nearWaterBank, predicate, random = Math.random } = options;
    const { forage = 0, moisture = 0, shelter = 0, novelty = 0, enclosure = 0, distancePenalty = 0.035, avoidCrowd = 0 } = weights;
    const best: Array<{ x: number; z: number; score: number; rawScore: number }> = [];
    const sep2 = minSeparation * minSeparation;
    for (let i = 0; i < TOTAL_CELLS; i++) {
      if ((requireDry || nearWaterBank) && !this.dryLand[i]) continue;
      const x = cellX(i % ECOLOGY_COLS);
      const z = cellZ(Math.floor(i / ECOLOGY_COLS));
      const distance = Math.hypot(x - originX, z - originZ);
      if (distance < minDist || distance > maxDist || !this.field.isInsidePasture(x, z)) continue;
      if ((requireDry || nearWaterBank) && this.field.getBiomeAt(x, z) === 'stream') continue;
      if (nearWaterBank && this.field.getStreamDistance(x, z) > this.field.streamHalfWidth + 1.45) continue;
      if (predicate && !predicate(x, z)) continue;
      const crowd = novelty || avoidCrowd ? this.crowdAt(x, z, excludeSheepId) : 0;
      const rawScore = forage * clamp(this.staticForage[i] + 0.72 * this.grassLush[i] * this.dryLand[i], 0, 1)
        + moisture * this.baseMoisture[i]
        + shelter * clamp(this.staticShelter[i], 0, 1)
        + novelty * clamp(this.staticNovelty[i] + this.hotspotNovelty(x, z) + 0.18 * crowd, 0, 1)
        + enclosure * this.enclosureField[i] - avoidCrowd * crowd
        + 0.006 * (random() - 0.5);
      const score = rawScore - distancePenalty * distance;

      // 同一片区域内只保留最高分格，保证返回的多候选点覆盖不同方向/岸边/草坡。
      let merged = false;
      for (let j = 0; j < best.length; j++) {
        const dx = best[j].x - x;
        const dz = best[j].z - z;
        if (dx * dx + dz * dz < sep2) {
          if (score > best[j].score) {
            best[j] = { x, z, score, rawScore };
            best.sort((a, b) => b.score - a.score);
          }
          merged = true;
          break;
        }
      }
      if (merged) continue;
      if (best.length >= limit && score <= best[best.length - 1].score) continue;
      best.push({ x, z, score, rawScore });
      best.sort((a, b) => b.score - a.score);
      if (best.length > limit) best.pop();
    }
    return best;
  }

  findBestSpot(
    originX: number, originZ: number, weights: EcologyQueryWeights, options: EcologyQueryOptions = {},
  ): { x: number; z: number; score: number } | null {
    const best = this.findTopSpots(originX, originZ, weights, options, 4, 1.4);
    if (best.length === 0) return null;
    const random = options.random ?? Math.random;
    const chances = best.map(spot => Math.exp((spot.score - best[0].score) / 0.12));
    let roll = random() * chances.reduce((sum, chance) => sum + chance, 0);
    for (let i = 0; i < best.length - 1; i++) {
      roll -= chances[i];
      if (roll < 0) return best[i];
    }
    return best[best.length - 1];
  }

  getAverageGrassLush(): number {
    let total = 0;
    let count = 0;
    for (let i = 0; i < TOTAL_CELLS; i++) {
      if (!this.dryLand[i]) continue;
      total += Math.max(MIN_GRASS_LUSH, this.grassLush[i]);
      count++;
    }
    return count > 0 ? total / count : 1;
  }

  getGrassLushTexture(): THREE.DataTexture {
    return this.grassLushTexture;
  }

  getDynamicNoveltySpots(): ReadonlyArray<{ x: number; z: number; strength: number }> {
    return this.dynamicNovelty.map(spot => ({
      x: spot.x, z: spot.z, strength: spot.strength * spot.remaining / spot.duration,
    }));
  }

  dispose(): void {
    this.grassLushTexture.dispose();
  }

  private forEachNearbyCell(x: number, z: number, radius: number, visit: (i: number, distance: number) => void): void {
    const minCol = Math.max(0, Math.ceil((x - radius - ECOLOGY_MIN_X) / CELL_WIDTH - 0.5));
    const maxCol = Math.min(ECOLOGY_COLS - 1, Math.floor((x + radius - ECOLOGY_MIN_X) / CELL_WIDTH - 0.5));
    const minRow = Math.max(0, Math.ceil((z - radius - ECOLOGY_MIN_Z) / CELL_DEPTH - 0.5));
    const maxRow = Math.min(ECOLOGY_ROWS - 1, Math.floor((z + radius - ECOLOGY_MIN_Z) / CELL_DEPTH - 0.5));
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const distance = Math.hypot(cellX(col) - x, cellZ(row) - z);
        if (distance <= radius) visit(row * ECOLOGY_COLS + col, distance);
      }
    }
  }

  private addInfluence(layer: Float32Array, x: number, z: number, radius: number, strength: number): void {
    if (strength <= 0) return;
    this.forEachNearbyCell(x, z, radius, (i, distance) => {
      layer[i] += strength * (1 - smoothstep(distance, 0, radius));
    });
  }

  private rebuildStaticFields(input: EcologySnapshotInput): void {
    this.staticForage.fill(0);
    this.staticShelter.fill(0);
    this.staticNovelty.fill(0);
    this.enclosureField.fill(0);
    const { sakuraTrees, greenTrees, lanterns, daisies, riverStones, windmills, farmlands, fences } = input;
    const trees = [...sakuraTrees, ...greenTrees];
    const night = clamp(input.nightFactor, 0, 1);
    const noon = clamp(input.noonFactor, 0, 1);
    for (const tree of trees) {
      this.addInfluence(this.staticShelter, tree.x, tree.z, 3.8, spotStrength(tree) * (0.20 + 0.24 * noon));
    }
    for (const tree of sakuraTrees) {
      this.addInfluence(this.staticNovelty, tree.x, tree.z, 3.8, 0.24 * spotStrength(tree));
    }
    for (const lantern of lanterns) {
      this.addInfluence(this.staticShelter, lantern.x, lantern.z, 3.6, 0.46 * night * spotStrength(lantern));
      for (const tree of trees) {
        if (spotStrength(tree) < 0.5 || Math.hypot(tree.x - lantern.x, tree.z - lantern.z) > 3.6) continue;
        this.addInfluence(this.staticShelter, (tree.x + lantern.x) / 2, (tree.z + lantern.z) / 2, 3.2, 0.28);
      }
    }
    for (const daisy of daisies) {
      this.addInfluence(this.staticForage, daisy.x, daisy.z, 2.8, 0.22 * spotStrength(daisy));
    }
    for (const farm of farmlands) {
      this.addInfluence(this.staticForage, farm.x, farm.z, 3.8, 0.44 * spotStrength(farm));
    }
    for (const windmill of windmills) {
      this.addInfluence(this.staticNovelty, windmill.x, windmill.z, 4, 0.32 * spotStrength(windmill));
      if (hasMatureNeighbor(windmill, farmlands, 4.8) || hasMatureNeighbor(windmill, daisies, 4.8)) {
        this.addInfluence(this.staticForage, windmill.x, windmill.z, 5.5, 0.22);
        this.addInfluence(this.staticNovelty, windmill.x, windmill.z, 5.5, 0.18);
      }
    }
    for (const stone of riverStones) {
      const paired = sakuraTrees.some(tree => Math.hypot(stone.x - tree.x, stone.z - tree.z) <= 3.2)
        || fences.some(fence => fenceDistance(stone.x, stone.z, fence) <= 2.2);
      this.addInfluence(this.staticShelter, stone.x, stone.z, 2.0, 0.16 * spotStrength(stone) + (paired ? 0.12 : 0));
    }
    for (const fence of fences) {
      // Visit the segment's bounding circle, then measure distance from the segment itself.
      const x = (fence.x1 + fence.x2) / 2;
      const z = (fence.z1 + fence.z2) / 2;
      const radius = Math.hypot(fence.x2 - fence.x1, fence.z2 - fence.z1) / 2 + 2.2;
      this.forEachNearbyCell(x, z, radius, i => {
        const distance = fenceDistance(cellX(i % ECOLOGY_COLS), cellZ(Math.floor(i / ECOLOGY_COLS)), fence);
        this.staticShelter[i] += 0.10 * (1 - smoothstep(distance, 0, 2.2));
      });
    }
    if (fences.length < 2) return;
    const nearby: EcologyFenceSegment[] = [];
    for (let i = 0; i < TOTAL_CELLS; i++) {
      if (!this.dryLand[i]) continue;
      const x = cellX(i % ECOLOGY_COLS);
      const z = cellZ(Math.floor(i / ECOLOGY_COLS));
      nearby.length = 0;
      for (const fence of fences) {
        if (fenceDistance(x, z, fence) <= FENCE_REACH) nearby.push(fence);
      }
      if (nearby.length === 0) continue;
      let hits = 0;
      for (const ray of FENCE_RAYS) {
        if (nearby.some(fence => hitsFence(x, z, ray, fence))) hits++;
      }
      const enclosure = clamp((hits - 2) / 5, 0, 1);
      this.enclosureField[i] = enclosure;
      this.staticShelter[i] += enclosure * 0.42;
    }
  }

  private recoverGrass(seconds: number): void {
    if (seconds <= 0) return;
    for (const i of this.grazedCells) {
      const rate = 0.0085 * (1 + 2.0 * this.baseMoisture[i]);
      const lush = Math.min(1, this.grassLush[i] + rate * seconds);
      this.grassLush[i] = lush;
      if (this.grassLush[i] === 1) this.grazedCells.delete(i);
      this.textureDirty = true;
    }
  }

  private syncGrassTexture(): void {
    if (!this.textureDirty) return;
    let changed = false;
    for (let i = 0; i < TOTAL_CELLS; i++) {
      const red = Math.round(this.grassLush[i] * 255);
      const offset = i * 4;
      if (this.texturePixels[offset] === red) continue;
      this.texturePixels[offset] = red;
      changed = true;
    }
    if (changed) this.grassLushTexture.needsUpdate = true;
    this.textureDirty = false;
  }

  private ageNovelty(seconds: number): void {
    for (let i = this.dynamicNovelty.length - 1; i >= 0; i--) {
      this.dynamicNovelty[i].remaining -= seconds;
      if (this.dynamicNovelty[i].remaining <= 0) this.dynamicNovelty.splice(i, 1);
    }
  }

  private hotspotNovelty(x: number, z: number): number {
    let novelty = 0;
    for (const spot of this.dynamicNovelty) {
      const distance = Math.hypot(x - spot.x, z - spot.z);
      novelty += spot.strength * (spot.remaining / spot.duration) * (1 - smoothstep(distance, 0, 4));
    }
    return novelty;
  }

  private crowdAt(x: number, z: number, excludeSheepId?: number): number {
    let crowd = 0;
    for (const sheep of this.lastSheep) {
      if (sheep.id === excludeSheepId) continue;
      crowd += 1 - smoothstep(Math.hypot(x - sheep.x, z - sheep.z), 0, 3);
    }
    return crowd;
  }
}
