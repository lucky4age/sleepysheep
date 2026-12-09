import * as THREE from 'three';
import { STAGE_ENVELOPE_GLSL, type DioramaField } from './diorama';

const FOG_WIDTH = 25;
const FOG_DEPTH = 21;
const SEG_X = 96;
const SEG_Z = 80;

interface FogLayerSpec {
  /** 离地高度偏移（米） */
  yOffset: number;
  /** 该层前沿相对阶段包络线的偏移（越大越靠外，形成阶梯状立体雾坡） */
  edgeBias: number;
  /** 过渡带宽度 */
  bandWidth: number;
  /** 该层最大不透明度（外围叠加迅速达到 1.0 实打实遮蔽） */
  maxOpacity: number;
  /** 噪点滚动速度倍率 */
  speed: number;
  /** 噪点种子偏移 */
  seed: number;
  /** 立体阴影权重（中高层更有云团起伏感） */
  shadeWeight: number;
}

const FOG_LAYERS: readonly FogLayerSpec[] = [
  // 底层：贴地轻雾，最先丝丝缕缕漫过草尖与花脚
  { yOffset: 0.08, edgeBias: 0.55, bandWidth: 1.55, maxOpacity: 0.72, speed: 0.24, seed: 1.3, shadeWeight: 0.16 },
  // 中低层：浓密翻涌的乳白雾带，柔和掩住草丛与矮栅栏
  { yOffset: 0.34, edgeBias: 0.18, bandWidth: 1.35, maxOpacity: 0.88, speed: 0.18, seed: 4.7, shadeWeight: 0.26 },
  // 中高层：厚实蓬松的绘本云海，实打实遮住未开放区主体
  { yOffset: 0.70, edgeBias: -0.22, bandWidth: 1.20, maxOpacity: 0.96, speed: 0.14, seed: 9.1, shadeWeight: 0.30 },
  // 顶层：蓬松高云顶盖，将树冠与远景彻底融进画纸底色
  { yOffset: 1.18, edgeBias: -0.58, bandWidth: 1.15, maxOpacity: 1.0, speed: 0.11, seed: 14.5, shadeWeight: 0.22 },
];

/**
 * RTS 战争迷雾风格的立体绘本云海（Stage Fog of War）：
 * - 在 Stage 1 / 2 阶段，用 4 层错落高度、随风缓缓翻涌的 FBM 云海柔和覆盖未开放区域；
 * - 近处边界丝丝缕缕漫过草尖，外侧迅速叠厚至 100% 不透明并零色差融入画纸底色；
 * - 扩张至 Stage 3 时如潮水般向四周翻卷退散并自动隐藏（0 开销）。
 */
export class StageFogOfWar {
  readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly timeUniform = { value: 0 };
  private readonly paperColorUniform = { value: new THREE.Color(0xf7f4ec) };
  private readonly shadeColorUniform = { value: new THREE.Color(0xd9d2c4) };
  private readonly sunDirUniform = { value: new THREE.Vector3(-13, 8.5, 6.5).normalize() };
  private readonly expansionProgress: THREE.IUniform<number>;

  constructor(
    field: DioramaField,
    expansionProgress: THREE.IUniform<number>,
    initialPaperColor: THREE.ColorRepresentation = 0xf7f4ec,
  ) {
    this.expansionProgress = expansionProgress;
    this.paperColorUniform.value.set(initialPaperColor);
    this.updateShadeFromPaper();
    this.group.name = 'Stage cloud fog of war';

    // 构建一份贴合地形起伏的基础网格顶点，4 层复用各自高度偏移
    const baseGeo = new THREE.PlaneGeometry(FOG_WIDTH, FOG_DEPTH, SEG_X, SEG_Z);
    baseGeo.rotateX(-Math.PI / 2);
    const pos = baseGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const ground = Math.max(field.waterLevel, field.getGroundHeight(x, z));
      pos.setY(i, ground);
    }
    baseGeo.computeVertexNormals();
    this.geometries.push(baseGeo);

    FOG_LAYERS.forEach((layer, idx) => {
      const mat = this.createLayerMaterial(layer);
      this.materials.push(mat);

      const mesh = new THREE.Mesh(baseGeo, mat);
      mesh.name = `StageFogLayer_${idx}`;
      mesh.position.y = layer.yOffset;
      mesh.renderOrder = 14 + idx;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.userData.skipAO = true;
      this.group.add(mesh);
    });

    this.group.visible = this.expansionProgress.value < 2.995;
  }

  private createLayerMaterial(layer: FogLayerSpec): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.FrontSide,
      uniforms: {
        uTime: this.timeUniform,
        uExpansionProgress: this.expansionProgress,
        uPaperColor: this.paperColorUniform,
        uShadeColor: this.shadeColorUniform,
        uSunDir: this.sunDirUniform,
        uEdgeBias: { value: layer.edgeBias },
        uBandWidth: { value: layer.bandWidth },
        uMaxOpacity: { value: layer.maxOpacity },
        uSpeed: { value: layer.speed },
        uSeed: { value: layer.seed },
        uShadeWeight: { value: layer.shadeWeight },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSpeed;
        uniform float uSeed;
        varying vec3 vWorldPos;
        void main() {
          vec3 p = position;
          // 轻微的云海呼吸起伏，让迷雾像活的晨雾缓缓流淌
          float billow = sin(p.x * 0.55 + uTime * uSpeed * 1.4 + uSeed)
                       * cos(p.z * 0.48 - uTime * uSpeed * 1.1 + uSeed * 0.7);
          p.y += billow * 0.08;
          vec4 worldPos = modelMatrix * vec4(p, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uExpansionProgress;
        uniform vec3 uPaperColor;
        uniform vec3 uShadeColor;
        uniform vec3 uSunDir;
        uniform float uEdgeBias;
        uniform float uBandWidth;
        uniform float uMaxOpacity;
        uniform float uSpeed;
        uniform float uSeed;
        uniform float uShadeWeight;
        varying vec3 vWorldPos;

        ${STAGE_ENVELOPE_GLSL}

        float fHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float fNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = fHash(i);
          float b = fHash(i + vec2(1.0, 0.0));
          float c = fHash(i + vec2(0.0, 1.0));
          float d = fHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fFbm(vec2 p) {
          float v = 0.0;
          float amp = 0.54;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += amp * fNoise(p);
            p = rot * p * 2.04 + vec2(17.1, 31.7);
            amp *= 0.5;
          }
          return v;
        }

        void main() {
          if (uExpansionProgress >= 2.995) discard;

          vec2 xz = vWorldPos.xz;
          // 随微风缓缓向东南飘散的双层卷云噪点
          vec2 wind = vec2(uTime * uSpeed * 0.62, uTime * uSpeed * 0.28);
          float nLarge = fFbm(xz * 0.42 - wind + vec2(uSeed, uSeed * 1.7));
          float nFine = fFbm(xz * 1.15 - wind * 1.45 + vec2(uSeed * 2.3, -uSeed));
          float cloudShape = nLarge * 0.68 + nFine * 0.32;

          // 计算相对当前开放边界的距离（正值在已开放区内，负值在未开放区内）
          float env = dioramaStageEnvelope(xz, uExpansionProgress);

          // 用云朵卷曲噪点有机扰动雾气前沿，彻底打破生硬椭圆感
          float warp = (cloudShape - 0.5) * 1.38;
          float fogCoord = -(env - uEdgeBias) + warp;

          // 从前沿丝丝缕缕渐起，到未开放区外侧迅速叠实
          float density = smoothstep(-0.35, uBandWidth, fogCoord);
          // 扩张至 3 阶尾声时整体轻盈消散
          float stageActive = 1.0 - smoothstep(2.72, 2.99, uExpansionProgress);
          float alpha = density * uMaxOpacity * stageActive;

          // 外围网格边界柔和归零，避免看到大矩形边
          vec2 boxEdge = smoothstep(vec2(12.2, 10.2), vec2(9.2, 7.6), abs(xz));
          alpha *= boxEdge.x * boxEdge.y;

          if (alpha < 0.004) discard;

          // 云海边缘处带细腻的太阳迎光面与云谷柔影，外围深处抚平融入画纸底色
          vec2 sunXZ = normalize(uSunDir.xz + vec2(0.001));
          float nLit = fFbm((xz + sunXZ * 0.55) * 0.42 - wind + vec2(uSeed, uSeed * 1.7));
          float relief = clamp((nLarge - nLit) * 2.2 + 0.5, 0.0, 1.0);
          float edgeBand = smoothstep(0.0, 0.45, density) * (1.0 - smoothstep(0.55, 1.0, density));
          float shadowAmt = (1.0 - relief) * edgeBand * uShadeWeight;

          vec3 col = mix(uPaperColor, uShadeColor, shadowAmt);
          // 迎光云脊一丝极淡暖亮
          col += uPaperColor * (relief * edgeBand * 0.04);

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  setPaperColor(paperColor: THREE.Color, sunDirection?: THREE.Vector3): void {
    this.paperColorUniform.value.copy(paperColor);
    this.updateShadeFromPaper();
    if (sunDirection) this.sunDirUniform.value.copy(sunDirection).normalize();
  }

  private updateShadeFromPaper(): void {
    // 云海底部柔影始终比当前画纸底色略暗且微带冷灰，保持绘本高级层次
    this.shadeColorUniform.value.copy(this.paperColorUniform.value).multiplyScalar(0.84);
  }

  update(elapsed: number): void {
    this.timeUniform.value = elapsed;
    this.group.visible = this.expansionProgress.value < 2.995;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }
}
