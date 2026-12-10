import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';
import {
  FARMLAND_GROWTH_SECONDS,
  PLANT_ECOLOGY_THRESHOLD,
  createDecorationSeed,
  deriveDecorationSeed,
} from '../systems/progression';
import type { SavedFarmlandPlot } from '../systems/saveSystem';
import {
  MAX_FARMLAND_PLOTS,
  STAGE_ENVELOPE_GLSL,
  type DioramaField,
  type FarmlandFieldSlot,
  type FarmlandUniformData,
} from './diorama';
import {
  FIELD_WIND_GLSL,
  createWheatPlantGeometry,
  type FieldWindUniforms,
} from './props';

const TAU = Math.PI * 2;
const MAX_STALKS = 3600;

export const FARMLAND_MIN_HALF_SIZE = 0.55;
export const FARMLAND_MAX_HALF_SIZE = 3.2;
/** 单块小巧耕地的标准半宽/半深（直径约 1.56m，相邻自动融合成任意不规则麦田）。 */
export const FARMLAND_PATCH_HALF_SIZE = 0.78;
/** 两块相邻小麦田中心的最小间距（既防原地叠放，又保证相邻无缝拼合）。 */
export const FARMLAND_MIN_CENTER_GAP = 0.96;

export interface FarmlandPlotHandle {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  readonly yaw: number;
  readonly growthProgress: number;
  readonly isNative: boolean;
  readonly isMature: boolean;
  getWorldAnchor(target?: THREE.Vector3): THREE.Vector3;
}

interface PlotRecord {
  id: string;
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  yaw: number;
  growthProgress: number;
  seed: number;
  isNative: boolean;
  alphaSpring: Spring1D;
  removing: boolean;
}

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

/** 生成初始 Stage 2 东南谷地原生示范麦田（由 5 块相邻小麦田拼成，每小块均可单独退田）。 */
export function createDefaultWorldFarmlands(): SavedFarmlandPlot[] {
  const patches: Array<[string, number, number, number, number]> = [
    ['native-se-wheat-c', 5.35, 4.75, 0.88, -0.24],
    ['native-se-wheat-nw', 4.15, 4.35, 0.84, -0.35],
    ['native-se-wheat-ne', 6.55, 4.35, 0.84, -0.18],
    ['native-se-wheat-sw', 4.45, 5.55, 0.82, -0.28],
    ['native-se-wheat-se', 6.25, 5.45, 0.84, -0.32],
  ];
  return patches.map(([id, x, z, half, yaw]) => ({
    id,
    x,
    z,
    halfWidth: half,
    halfDepth: half,
    yaw,
    growthProgress: 1,
    seed: deriveDecorationSeed(id),
    isNative: true,
  }));
}

function isPointInsidePlot(x: number, z: number, plot: PlotRecord, padding = 0): boolean {
  const dx = x - plot.x;
  const dz = z - plot.z;
  const cos = Math.cos(plot.yaw);
  const sin = Math.sin(plot.yaw);
  const lx = dx * cos + dz * sin;
  const lz = -dx * sin + dz * cos;
  const hw = plot.halfWidth + padding;
  const hd = plot.halfDepth + padding;
  const cornerR = Math.min(hw, hd) * 0.42;
  const qx = Math.abs(lx) - Math.max(hw - cornerR, 0.05);
  const qz = Math.abs(lz) - Math.max(hd - cornerR, 0.05);
  const sdf = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - cornerR;
  return sdf <= 0;
}

/**
 * Step 2.3e：动态耕地/麦田 3D 渲染与生长周期管理器
 * - 管理最多 12 块动态耕地，单次 1 Draw Call 渲染全部麦穗 InstancedMesh；
 * - GPU 实时驱动「嫩绿秧苗 → 抽穗 → 金黄饱满麦浪」形态与色泽演变 + 风浪/小羊拨麦；
 * - 严格遵守 GTAO 铁律：为 MeshNormalMaterial 覆写通道注入同款生长缩放与风弯变形，杜绝透印穿帮；
 * - 自动同步至 PastureDiorama（地形暖土与草海 GPU 退让）实现丝滑种田与退田恢复草地。
 */
export class PastureFarmland {
  readonly group = new THREE.Group();

  private readonly plots: PlotRecord[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly normalMaterial: THREE.MeshNormalMaterial;
  private readonly cropMetaAttr: THREE.InstancedBufferAttribute;
  private readonly stagePaperColor = { value: new THREE.Color(0xf7f4ec) };
  private readonly dummy = new THREE.Object3D();
  private dirtyUniforms = true;
  private nextIdCounter = 1;

  constructor(
    private readonly field: DioramaField,
    private readonly windUniforms: FieldWindUniforms,
    private readonly farmlandUniforms: FarmlandUniformData,
    private readonly onSyncSlots: (slots: ReadonlyArray<FarmlandFieldSlot>) => void,
    private readonly expansionProgress: THREE.IUniform<number>,
    private readonly environment: THREE.Texture | null = null,
  ) {
    this.group.name = 'Dynamic farmland crops';
    this.geometry = createWheatPlantGeometry();
    this.cropMetaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STALKS * 2), 2);
    this.geometry.setAttribute('aCropMeta', this.cropMetaAttr);

    this.material = this.createCropMaterial();
    this.normalMaterial = this.createCropNormalMaterial();

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_STALKS);
    this.mesh.name = 'Dynamic wheat stalks';
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    // 与草海同款：为 GTAO 深度/法线通道提供同步生长缩放与风弯的 normalMaterial，杜绝背景阴影透印。
    let normalPassCount = 0;
    this.mesh.onBeforeRender = (renderer, scene, camera, geom, override, group) => {
      if (!(override instanceof THREE.MeshNormalMaterial)) return;
      if (this.mesh.count <= 0) return;
      this.mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, this.mesh.matrixWorld);
      this.mesh.normalMatrix.getNormalMatrix(this.mesh.modelViewMatrix);
      renderer.renderBufferDirect(camera, scene, geom, this.normalMaterial, this.mesh, group);
      normalPassCount = this.mesh.count;
      this.mesh.count = 0;
    };
    this.mesh.onAfterRender = (_renderer, _scene, _camera, _geom, override) => {
      if (override instanceof THREE.MeshNormalMaterial) this.mesh.count = normalPassCount;
    };

    this.group.add(this.mesh);
  }

  /** 同步昼夜画纸底色，供未开放区域体积柔雾融合。 */
  setPaperColor(color: THREE.ColorRepresentation): void {
    this.stagePaperColor.value.set(color);
  }

  canAddMore(): boolean {
    return this.getActivePlots().length < MAX_FARMLAND_PLOTS;
  }

  getCount(): number {
    return this.getActivePlots().length;
  }

  getAverageGrowth(): number | null {
    const active = this.getActivePlots();
    if (active.length === 0) return null;
    const sum = active.reduce((acc, p) => acc + p.growthProgress, 0);
    return sum / active.length;
  }

  /** 从存档恢复所有动态麦田地块（直接到位无开场弹出动画）。 */
  loadFromSave(saved: ReadonlyArray<SavedFarmlandPlot>): void {
    this.plots.length = 0;
    for (const item of saved) {
      if (this.plots.length >= MAX_FARMLAND_PLOTS) break;
      const spring = new Spring1D(1, TACTILE_SNAP_PRESETS.gentle);
      spring.snapTo(1);
      this.plots.push({
        id: item.id,
        x: item.x,
        z: item.z,
        halfWidth: THREE.MathUtils.clamp(item.halfWidth, FARMLAND_MIN_HALF_SIZE, FARMLAND_MAX_HALF_SIZE),
        halfDepth: THREE.MathUtils.clamp(item.halfDepth, FARMLAND_MIN_HALF_SIZE, FARMLAND_MAX_HALF_SIZE),
        yaw: item.yaw,
        growthProgress: THREE.MathUtils.clamp(item.growthProgress, 0, 1),
        seed: item.seed ?? deriveDecorationSeed(item.id),
        isNative: item.isNative === true,
        alphaSpring: spring,
        removing: false,
      });
    }
    this.rebuildInstances();
    this.syncSlotsNow();
  }

  /** 新增一块动态麦田（默认从 0 嫩绿秧苗起步，带 Tactile Snap 破土展开）。 */
  addPlot(params: {
    x: number;
    z: number;
    halfWidth: number;
    halfDepth: number;
    yaw?: number;
    growthProgress?: number;
    isNative?: boolean;
  }): FarmlandPlotHandle | null {
    if (this.plots.length >= MAX_FARMLAND_PLOTS) {
      // 若有正在退田中的地块，先立即清理腾出槽位
      const removingIdx = this.plots.findIndex((p) => p.removing);
      if (removingIdx >= 0) {
        this.plots.splice(removingIdx, 1);
      } else {
        return null;
      }
    }

    const id = `farm-${Date.now().toString(36)}-${this.nextIdCounter++}`;
    const spring = new Spring1D(0, TACTILE_SNAP_PRESETS.gentle);
    spring.snapTo(0.02);
    spring.setTarget(1);

    const plot: PlotRecord = {
      id,
      x: params.x,
      z: params.z,
      halfWidth: THREE.MathUtils.clamp(params.halfWidth, FARMLAND_MIN_HALF_SIZE, FARMLAND_MAX_HALF_SIZE),
      halfDepth: THREE.MathUtils.clamp(params.halfDepth, FARMLAND_MIN_HALF_SIZE, FARMLAND_MAX_HALF_SIZE),
      yaw: params.yaw ?? 0,
      growthProgress: THREE.MathUtils.clamp(params.growthProgress ?? 0, 0, 1),
      seed: createDecorationSeed(),
      isNative: params.isNative === true,
      alphaSpring: spring,
      removing: false,
    };

    this.plots.push(plot);
    this.rebuildInstances();
    this.syncSlotsNow();
    return this.toHandle(plot);
  }

  /** 执行「退田恢复草地」：麦穗平滑缩回入土，地表暖土淡回草地，草叶原地长回。 */
  removePlot(id: string): { removed: boolean; wasNative: boolean } {
    const plot = this.plots.find((p) => p.id === id && !p.removing);
    if (!plot) return { removed: false, wasNative: false };
    plot.removing = true;
    plot.alphaSpring.setTarget(0);
    this.dirtyUniforms = true;
    return { removed: true, wasNative: plot.isNative };
  }

  /** 批量设置所有激活麦田的生长进度（供调试台使用）。 */
  setAllGrowth(progress: number): void {
    const target = THREE.MathUtils.clamp(progress, 0, 1);
    for (const plot of this.plots) {
      if (plot.removing) continue;
      plot.growthProgress = target;
    }
    this.dirtyUniforms = true;
  }

  /** 批量推进所有激活麦田的生长时间（秒）。 */
  advanceGrowth(seconds: number): void {
    if (seconds <= 0) return;
    const delta = seconds / FARMLAND_GROWTH_SECONDS;
    for (const plot of this.plots) {
      if (plot.removing || plot.growthProgress >= 1) continue;
      plot.growthProgress = Math.min(1, plot.growthProgress + delta);
    }
    this.dirtyUniforms = true;
  }

  /** 命中检测：在多块相邻拼接的麦田中精准选中距离点击点最近的一小块。 */
  hitPlotAtPoint(x: number, z: number): FarmlandPlotHandle | null {
    let best: PlotRecord | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.plots.length; i++) {
      const plot = this.plots[i];
      if (plot.removing) continue;
      if (this.field.getStageMask(plot.x, plot.z) < 0.35) continue;
      if (!isPointInsidePlot(x, z, plot, 0.12)) continue;
      const d2 = (x - plot.x) ** 2 + (z - plot.z) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = plot;
      }
    }
    return best ? this.toHandle(best) : null;
  }

  getPlotById(id: string): FarmlandPlotHandle | null {
    const plot = this.plots.find((p) => p.id === id && !p.removing);
    return plot ? this.toHandle(plot) : null;
  }

  /** 检测单点新种小块是否与已有麦田中心靠得太近（允许相邻拼接，仅防重复叠放）。 */
  isTooCloseToExistingPlot(x: number, z: number, minGap = FARMLAND_MIN_CENTER_GAP): boolean {
    const minSq = minGap * minGap;
    for (const plot of this.plots) {
      if (plot.removing) continue;
      const dx = x - plot.x;
      const dz = z - plot.z;
      if (dx * dx + dz * dz < minSq) return true;
      // 若已有较大旧地块，也避免直接种在旧地块核心里
      if ((plot.halfWidth > 1.1 || plot.halfDepth > 1.1) && isPointInsidePlot(x, z, plot, -0.25)) {
        return true;
      }
    }
    return false;
  }

  /** 检测拟新划的麦田矩形是否与已有激活麦田过度重叠。 */
  overlapsExistingPlot(x: number, z: number, halfWidth: number, halfDepth: number, yaw = 0): boolean {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const samples: Array<[number, number]> = [
      [0, 0],
      [-halfWidth * 0.78, -halfDepth * 0.78],
      [halfWidth * 0.78, -halfDepth * 0.78],
      [-halfWidth * 0.78, halfDepth * 0.78],
      [halfWidth * 0.78, halfDepth * 0.78],
      [halfWidth * 0.82, 0],
      [-halfWidth * 0.82, 0],
      [0, halfDepth * 0.82],
      [0, -halfDepth * 0.82],
    ];
    for (const plot of this.plots) {
      if (plot.removing) continue;
      for (const [lx, lz] of samples) {
        const wx = x + lx * cos - lz * sin;
        const wz = z + lx * sin + lz * cos;
        if (isPointInsidePlot(wx, wz, plot, 0.12)) return true;
      }
      // 反向检查已有地块中心是否落在新地块内
      const dx = plot.x - x;
      const dz = plot.z - z;
      const rlx = dx * cos + dz * sin;
      const rlz = -dx * sin + dz * cos;
      if (Math.abs(rlx) < halfWidth + 0.12 && Math.abs(rlz) < halfDepth + 0.12) {
        return true;
      }
    }
    return false;
  }

  /** 导出当前激活麦田快照（排除正在退田中的地块）。 */
  exportSaveData(): SavedFarmlandPlot[] {
    return this.getActivePlots().map((p) => {
      const out: SavedFarmlandPlot = {
        id: p.id,
        x: p.x,
        z: p.z,
        halfWidth: p.halfWidth,
        halfDepth: p.halfDepth,
        yaw: p.yaw,
        growthProgress: p.growthProgress,
        seed: p.seed,
      };
      if (p.isNative) out.isNative = true;
      return out;
    });
  }

  update(dt: number): void {
    let needsRebuild = false;
    let needsSync = this.dirtyUniforms;

    for (let i = this.plots.length - 1; i >= 0; i--) {
      const plot = this.plots[i];
      if (!plot.removing && plot.growthProgress < 1 && dt > 0) {
        plot.growthProgress = Math.min(1, plot.growthProgress + dt / FARMLAND_GROWTH_SECONDS);
        needsSync = true;
      }
      if (!plot.alphaSpring.isSettled()) {
        plot.alphaSpring.step(dt);
        needsSync = true;
      }
      if (plot.removing && plot.alphaSpring.value <= 0.015) {
        this.plots.splice(i, 1);
        needsRebuild = true;
        needsSync = true;
      }
    }

    if (needsRebuild) {
      this.rebuildInstances();
    }
    if (needsSync) {
      this.syncSlotsNow();
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.normalMaterial.dispose();
    this.plots.length = 0;
  }

  // ---------------------------------------------------------------- helpers

  private getActivePlots(): PlotRecord[] {
    return this.plots.filter((p) => !p.removing);
  }

  private toHandle(plot: PlotRecord): FarmlandPlotHandle {
    const field = this.field;
    return {
      id: plot.id,
      x: plot.x,
      z: plot.z,
      halfWidth: plot.halfWidth,
      halfDepth: plot.halfDepth,
      yaw: plot.yaw,
      growthProgress: plot.growthProgress,
      isNative: plot.isNative,
      isMature: plot.growthProgress >= PLANT_ECOLOGY_THRESHOLD,
      getWorldAnchor: (target = new THREE.Vector3()) => {
        const y = field.getGroundHeight(plot.x, plot.z) + 0.45 + plot.growthProgress * 0.45;
        return target.set(plot.x, y, plot.z);
      },
    };
  }

  private syncSlotsNow(): void {
    this.dirtyUniforms = false;
    const slots: FarmlandFieldSlot[] = this.plots.map((p) => ({
      x: p.x,
      z: p.z,
      halfWidth: p.halfWidth,
      halfDepth: p.halfDepth,
      yaw: p.yaw,
      growth: p.growthProgress,
      activeAlpha: THREE.MathUtils.clamp(p.alphaSpring.value, 0, 1),
    }));
    this.onSyncSlots(slots);
  }

  private rebuildInstances(): void {
    let totalCount = 0;
    const metaArray = this.cropMetaAttr.array as Float32Array;
    const plotCount = this.plots.length;

    // 根据全部地块的总面积按比例分配麦穗配额，保证每块田都饱满细腻且不超 MAX_STALKS
    const areas = this.plots.map((p) => 4 * p.halfWidth * p.halfDepth * 0.88);
    const totalArea = areas.reduce((a, b) => a + b, 0);
    const densityPerSqm = totalArea > 0 ? Math.min(44, MAX_STALKS / totalArea) : 40;

    for (let slotIndex = 0; slotIndex < plotCount; slotIndex++) {
      const plot = this.plots[slotIndex];
      const rng = mulberry32(plot.seed ^ 0x4641524d);
      const targetForPlot = Math.min(
        MAX_STALKS - totalCount,
        Math.max(40, Math.round(areas[slotIndex] * densityPerSqm)),
      );
      if (targetForPlot <= 0) break;

      const cos = Math.cos(plot.yaw);
      const sin = Math.sin(plot.yaw);
      let placed = 0;
      const maxAttempts = targetForPlot * 14;

      for (let attempt = 0; placed < targetForPlot && attempt < maxAttempts; attempt++) {
        const lx = (rng() * 2 - 1) * (plot.halfWidth + 0.14);
        const lz = (rng() * 2 - 1) * (plot.halfDepth + 0.14);
        const wx = plot.x + lx * cos - lz * sin;
        const wz = plot.z + lx * sin + lz * cos;

        if (!isPointInsidePlot(wx, wz, plot, -0.05)) continue;
        // 相邻小块拼接重叠区去重：若该点已归属前面编号的地块，跳过以保持全田麦穗密度均匀。
        let coveredByEarlier = false;
        for (let prev = 0; prev < slotIndex; prev++) {
          const earlier = this.plots[prev];
          if (earlier.removing) continue;
          if (isPointInsidePlot(wx, wz, earlier, -0.04)) {
            coveredByEarlier = true;
            break;
          }
        }
        if (coveredByEarlier) continue;
        if (!this.field.isInPlaceableZone(wx, wz, { radius: 0.15, allowWheat: true, useFullIsland: true })) {
          continue;
        }

        const y = this.field.getGroundHeight(wx, wz) - 0.03;
        this.dummy.position.set(wx, y, wz);
        this.dummy.rotation.set(0, rng() * TAU, 0);
        this.dummy.scale.setScalar(0.76 + rng() * 0.44);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(totalCount, this.dummy.matrix);

        metaArray[totalCount * 2] = slotIndex;
        metaArray[totalCount * 2 + 1] = rng();
        totalCount++;
        placed++;
      }
    }

    this.mesh.count = totalCount;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.cropMetaAttr.needsUpdate = true;
  }

  private applyStageClip(shader: THREE.WebGLProgramParametersWithUniforms, clipOnly = false): void {
    shader.uniforms.uExpansionProgress = this.expansionProgress;
    shader.uniforms.uStagePaperColor = this.stagePaperColor;
    shader.uniforms.uStageFogTime = this.windUniforms.uTime;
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
        if (stageFogPre > 0.992) discard;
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

  private applyCropDeformation(
    shader: THREE.WebGLProgramParametersWithUniforms,
    emitVaryings: boolean,
  ): void {
    Object.assign(shader.uniforms, this.windUniforms, {
      uFarmlandMeta: this.farmlandUniforms.meta,
    });
    shader.vertexShader = `
      uniform float uTime;
      uniform vec4 uSheepPositions[12];
      uniform vec4 uGrassImpulses[6];
      uniform int uSheepCount;
      uniform vec4 uFarmlandMeta[${MAX_FARMLAND_PLOTS}];
      attribute vec2 aCropMeta;
      ${emitVaryings ? 'varying float vGold;\nvarying float vCropGrowth;\nvarying float vStalkY;' : ''}
    ` + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `
      #include <beginnormal_vertex>
      ${FIELD_WIND_GLSL}
      int plotIdx = int(aCropMeta.x + 0.5);
      vec4 cropMeta = uFarmlandMeta[0];
      for (int i = 0; i < ${MAX_FARMLAND_PLOTS}; i++) {
        if (i == plotIdx) {
          cropMeta = uFarmlandMeta[i];
          break;
        }
      }
      float cropGrowth = clamp(cropMeta.z, 0.0, 1.0);
      float cropAlpha = clamp(cropMeta.w, 0.0, 1.0);
      float stalkBias = (aCropMeta.y - 0.5) * 0.14;
      float localGrowth = clamp(cropGrowth + stalkBias * (1.0 - cropGrowth * 0.6), 0.0, 1.0);

      // 生长高度与抽穗形态：幼苗期矮嫩、穗头收拢；抽穗后逐渐饱胀弯垂。
      float growHeight = mix(0.24, 1.0, smoothstep(0.0, 0.94, localGrowth)) * cropAlpha;
      float growWidth = mix(0.74, 1.0, smoothstep(0.0, 0.8, localGrowth)) * smoothstep(0.0, 0.18, cropAlpha);
      float spikeReveal = smoothstep(0.28, 0.72, localGrowth);

      float flex = smoothstep(0.05, 0.75, position.y);
      float head = smoothstep(0.13, 0.24, position.x) * smoothstep(0.52, 0.57, position.y);
      flex = mix(flex, 1.0, head);
      float windAmp = mix(0.24, 0.38, localGrowth) * growHeight;
      vec2 lean = bend * windAmp;
      vec2 drift = lean * flex + windDir * head * sin(front * 3.1 + uTime * 4.2) * (0.009 * spikeReveal);
      vec3 shift = vec3(drift.x, -0.12 * drop * flex * growHeight, drift.y);
      ${emitVaryings ? 'vGold = flex;\nvCropGrowth = localGrowth;\nvStalkY = clamp(position.y / 0.75, 0.0, 1.0);' : ''}
    `).replace('#include <defaultnormal_vertex>', `
      #include <defaultnormal_vertex>
      vec3 slope = mat3(viewMatrix) * vec3(lean.x, 0.0, lean.y);
      transformedNormal -= viewMatrix[1].xyz * dot(transformedNormal, slope) * (1.0 - head);
    `).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      if (cropAlpha <= 0.015) {
        transformed = vec3(0.0, -3.5, 0.0);
      } else {
        // 幼苗期将弯垂穗头向茎尖收拢，使幼苗呈现鲜嫩挺拔的秧苗廓形。
        vec3 stemTip = vec3(0.04, 0.58, 0.0);
        transformed = mix(transformed, mix(stemTip, transformed, 0.12 + 0.88 * spikeReveal), head);
        transformed.x *= growWidth;
        transformed.z *= growWidth;
        transformed.y *= growHeight;
        transformed += transpose(mat3(placement)) * shift / dot(placement[0].xyz, placement[0].xyz);
      }
    `);
  }

  private createCropMaterial(): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0,
      vertexColors: true,
    });
    if (this.environment) {
      material.envMap = this.environment;
      material.envMapIntensity = 0.42;
    }
    material.onBeforeCompile = (shader) => {
      this.applyStageClip(shader);
      this.applyCropDeformation(shader, true);
      shader.fragmentShader = `
        varying float vGold;
        varying float vCropGrowth;
        varying float vStalkY;
      ` + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        // 生长色泽演变：嫩绿秧苗 → 抽穗青黄 → 金黄饱满麦穗（线性 sRGB 空间）。
        vec3 seedlingRoot = vec3(0.095, 0.245, 0.038);
        vec3 seedlingTip = vec3(0.245, 0.485, 0.072);
        vec3 seedlingCol = mix(seedlingRoot, seedlingTip, smoothstep(0.08, 0.92, vStalkY));
        vec3 headingCol = mix(vec3(0.22, 0.38, 0.055), vec3(0.56, 0.52, 0.095), smoothstep(0.12, 0.9, vStalkY));
        float toHeading = smoothstep(0.18, 0.56, vCropGrowth);
        float toGolden = smoothstep(0.52, 0.92, vCropGrowth);
        vec3 youngCol = mix(seedlingCol, headingCol, toHeading);
        diffuseColor.rgb = mix(youngCol, diffuseColor.rgb, toGolden);
      `).replace('#include <opaque_fragment>', `
        #if NUM_DIR_LIGHTS > 0
          float through = smoothstep(0.05, 0.95, dot(-normalize(vViewPosition), directionalLights[0].direction));
          vec3 sssTint = mix(vec3(0.22, 0.34, 0.06), vec3(0.35, 0.21, 0.045), smoothstep(0.45, 0.9, vCropGrowth));
          outgoingLight += sssTint * directionalLights[0].color * through * vGold * 0.25;
        #endif
        #include <opaque_fragment>
      `);
    };
    return material;
  }

  private createCropNormalMaterial(): THREE.MeshNormalMaterial {
    const normalMat = new THREE.MeshNormalMaterial();
    normalMat.onBeforeCompile = (shader) => {
      this.applyCropDeformation(shader, false);
      this.applyStageClip(shader, true);
    };
    return normalMat;
  }
}
