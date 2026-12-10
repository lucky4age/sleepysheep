import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { STAGE_ENVELOPE_GLSL } from '../world/diorama';

export interface EngineOptions {
  container: HTMLElement;
  backgroundColor?: number;
  powerSave?: boolean;
  maxPixelRatio?: number;
  /** 是否启用轻量后期管线（接触阴影 + 克制辉光）。默认开启。 */
  postProcessing?: boolean;
}

type UpdateCallback = (dt: number, elapsed: number) => void;
type ResizeCallback = (width: number, height: number) => void;

const DEFAULT_BACKGROUND_COLOR = 0xf7f4ec;
const DEFAULT_MAX_PIXEL_RATIO = 2;
const POWER_SAVE_MAX_PIXEL_RATIO = 1.5;
const POWER_SAVE_FPS = 30;
const MAX_FRAME_DT = 0.1;
const BLOOM_STRENGTH = 0.22;
const BLOOM_RADIUS = 0.35;
// 纸色为匹配 #F7F4EC 经 ACES 逆补偿后约为 2.78（线性 HDR）；阈值需高于它，避免整张画布泛光。
const BLOOM_THRESHOLD = 2.95;
const AO_BLEND_INTENSITY = 0.60;

function shouldSkipAO(object: THREE.Object3D): boolean {
  if (object.userData.skipAO) return true;
  if (object.userData.customAONormal) return false;
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh) return false;
  const material = mesh.material;
  if (Array.isArray(material)) {
    return material.some((m) => m.transparent || m.alphaTest > 0 || !m.depthWrite);
  }
  return Boolean(material && (material.transparent || material.alphaTest > 0 || !material.depthWrite));
}

/**
 * Three.js 渲染引擎：统一渲染循环、切后台自动暂停、30fps 省电模式与像素比上限。
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly domElement: HTMLCanvasElement;

  private readonly container: HTMLElement;
  private readonly updateCallbacks = new Set<UpdateCallback>();
  private readonly resizeCallbacks = new Set<ResizeCallback>();
  private readonly resizeObserver: ResizeObserver;

  private camera: THREE.Camera | null = null;
  private started = false;
  private manuallyPaused = false;
  private powerSave: boolean;
  private maxPixelRatio: number;
  private frameInterval = 0;

  private postProcessingEnabled: boolean;
  private stageClipUniform: THREE.IUniform<number> = { value: 3 };
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private aoPass: GTAOPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;

  private rafId: number | null = null;
  private lastTime = 0;
  private lastFrameTime = 0;
  private elapsed = 0;

  constructor(options: EngineOptions) {
    this.container = options.container;
    this.maxPixelRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO;
    this.powerSave = options.powerSave ?? false;
    this.postProcessingEnabled = options.postProcessing ?? true;

    const backgroundColor = options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(backgroundColor, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(backgroundColor);

    this.domElement = this.renderer.domElement;
    this.container.appendChild(this.domElement);

    this.applyFrameInterval();
    this.applyPixelRatio();
    this.renderer.setSize(
      Math.max(1, this.container.clientWidth),
      Math.max(1, this.container.clientHeight),
    );

    this.resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.max(1, Math.floor(entry.contentRect.width));
      const height = Math.max(1, Math.floor(entry.contentRect.height));
      this.renderer.setSize(width, height);
      if (this.composer) this.composer.setSize(width, height);
      for (const cb of this.resizeCallbacks) cb(width, height);
    });
    this.resizeObserver.observe(this.container);

    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  /** 订阅每帧更新，返回取消订阅函数。dt 已限幅到 0.1 秒以内。 */
  onUpdate(cb: UpdateCallback): () => void {
    this.updateCallbacks.add(cb);
    return () => {
      this.updateCallbacks.delete(cb);
    };
  }

  /** 订阅容器尺寸变化（ResizeObserver），返回取消订阅函数。 */
  onResize(cb: ResizeCallback): () => void {
    this.resizeCallbacks.add(cb);
    return () => {
      this.resizeCallbacks.delete(cb);
    };
  }

  start(camera: THREE.Camera): void {
    this.camera = camera;
    this.ensureComposer(camera);
    this.started = true;
    this.syncLoop();
  }

  /** 绑定牧场 3 阶扩张进度 uniform，让 GTAO 覆写通道同步裁剪未开放区域，避免画纸出现半透明鬼影。 */
  setStageClipUniform(uniform: THREE.IUniform<number>): void {
    this.stageClipUniform = uniform;
  }

  /** 是否启用后期管线（运行时切换立即生效）。 */
  setPostProcessing(enabled: boolean): void {
    if (this.postProcessingEnabled === enabled) return;
    this.postProcessingEnabled = enabled;
    if (enabled && this.camera) this.ensureComposer(this.camera);
  }

  isPostProcessingEnabled(): boolean {
    return this.postProcessingEnabled;
  }

  /** 调整辉光阈值；夜晚可适度降低，让路灯与星光的柔和光晕自然溢出。 */
  setBloomThreshold(threshold: number): void {
    if (this.bloomPass) this.bloomPass.threshold = threshold;
  }

  /**
   * 同步渲染一帧并立刻读取画布像素。因为 toDataURL 紧跟 render 在同一任务内执行，
   * 无需开启 preserveDrawingBuffer，既省性能也绝不会截出黑屏。
   */
  captureScreenshot(): string | null {
    if (!this.camera) return null;
    if (this.postProcessingEnabled && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    return this.renderer.domElement.toDataURL('image/png');
  }

  private ensureComposer(camera: THREE.Camera): void {
    if (!this.postProcessingEnabled) return;

    if (this.composer) {
      if (this.renderPass) this.renderPass.camera = camera;
      if (this.aoPass) this.aoPass.camera = camera;
      return;
    }

    const size = this.renderer.getSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    target.texture.name = 'Pasture.composer';

    const composer = new EffectComposer(this.renderer, target);
    this.composer = composer;

    this.renderPass = new RenderPass(this.scene, camera);
    composer.addPass(this.renderPass);

    // 接触阴影：让蹄子、桥柱与石头稳稳贴地；省电模式下关闭。
    this.aoPass = new GTAOPass(this.scene, camera, size.x, size.y);
    const applyAoStageClip = (mat: THREE.Material | undefined) => {
      if (!mat) return;
      const prevCompile = mat.onBeforeCompile;
      mat.onBeforeCompile = (shader, renderer) => {
        prevCompile?.call(mat, shader, renderer);
        shader.uniforms.uExpansionProgress = this.stageClipUniform;
        shader.vertexShader = 'varying vec2 vStageXZ;\n' + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
          vec4 stageWorldPos = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            stageWorldPos = instanceMatrix * stageWorldPos;
          #endif
          stageWorldPos = modelMatrix * stageWorldPos;
          vStageXZ = stageWorldPos.xz;
          #include <project_vertex>
        `);
        shader.fragmentShader = `
          uniform float uExpansionProgress;
          varying vec2 vStageXZ;
          ${STAGE_ENVELOPE_GLSL}
        ` + shader.fragmentShader;
        shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
          #include <clipping_planes_fragment>
          if (uExpansionProgress < 2.995 && dioramaStageEnvelope(vStageXZ, uExpansionProgress) < -0.15) discard;
        `);
      };
      mat.needsUpdate = true;
    };
    const aoInternal = this.aoPass as unknown as {
      normalMaterial?: THREE.Material;
      depthMaterial?: THREE.Material;
    };
    applyAoStageClip(aoInternal.normalMaterial);
    applyAoStageClip(aoInternal.depthMaterial);
    // GTAOPass 使用实心 MeshNormalMaterial 全局覆写场景，会丢失自定义 discard / alphaTest 镂空，
    // 导致短绒壳、花叶卡片、半透明云朵与天球在物体外围形成“半透明薄膜”假影；覆写阶段临时跳过它们。
    const origRenderOverride = this.aoPass.renderOverride.bind(this.aoPass);
    const hiddenForAO: THREE.Object3D[] = [];
    this.aoPass.renderOverride = (renderer, overrideMaterial, renderTarget, clearColor, clearAlpha) => {
      hiddenForAO.length = 0;
      this.scene.traverse((obj) => {
        if (obj.visible && shouldSkipAO(obj)) {
          obj.visible = false;
          hiddenForAO.push(obj);
        }
      });
      try {
        origRenderOverride(renderer, overrideMaterial, renderTarget, clearColor, clearAlpha);
      } finally {
        for (let i = 0; i < hiddenForAO.length; i++) hiddenForAO[i].visible = true;
        hiddenForAO.length = 0;
      }
    };
    this.aoPass.updateGtaoMaterial({
      radius: 0.2,
      distanceExponent: 1.7,
      thickness: 0.85,
      distanceFallOff: 1,
      scale: 1.0,
      samples: 12,
      screenSpaceRadius: false,
    });
    this.aoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 1.0,
      normalPhi: 3.5,
      radius: 3,
      radiusExponent: 2,
      rings: 2,
      samples: 12,
    });
    this.aoPass.output = GTAOPass.OUTPUT.Default;
    this.aoPass.blendIntensity = AO_BLEND_INTENSITY;
    this.aoPass.enabled = !this.powerSave;
    composer.addPass(this.aoPass);

    // 克制辉光：只让阳光高光、水面反光与草尖透光柔和溢出。
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(size.x, size.y),
      BLOOM_STRENGTH,
      BLOOM_RADIUS,
      BLOOM_THRESHOLD,
    );
    composer.addPass(this.bloomPass);

    // ACESFilmicToneMapping 与 sRGB 输出统一在末尾完成，避免中间目标被重复色调映射。
    composer.addPass(new OutputPass());

    composer.setSize(size.x, size.y);
    composer.setPixelRatio(this.renderer.getPixelRatio());
  }

  stop(): void {
    this.started = false;
    this.stopLoop();
    this.camera = null;
  }

  pause(): void {
    this.manuallyPaused = true;
    this.syncLoop();
  }

  resume(): void {
    this.manuallyPaused = false;
    this.syncLoop();
  }

  /** 返回手动暂停状态；切后台导致的暂停由 visibilitychange 独立管理。 */
  isPaused(): boolean {
    return this.manuallyPaused;
  }

  setPowerSave(enabled: boolean): void {
    if (this.powerSave === enabled) return;
    this.powerSave = enabled;
    this.applyFrameInterval();
    this.applyPixelRatio();
    // AO 需要额外渲染法线/深度与多级全屏 Pass，省电模式下让位给帧率。
    if (this.aoPass) this.aoPass.enabled = !enabled;
    this.resetTiming();
  }

  isPowerSave(): boolean {
    return this.powerSave;
  }

  setMaxPixelRatio(ratio: number): void {
    this.maxPixelRatio = ratio;
    this.applyPixelRatio();
  }

  dispose(): void {
    this.stop();
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.resizeObserver.disconnect();
    this.updateCallbacks.clear();
    this.resizeCallbacks.clear();
    this.composer?.dispose();
    this.composer = null;
    this.renderPass = null;
    this.aoPass = null;
    this.bloomPass = null;
    this.renderer.dispose();
  }

  private shouldRun(): boolean {
    return this.started && !this.manuallyPaused && !document.hidden && this.camera !== null;
  }

  private syncLoop(): void {
    if (this.shouldRun()) {
      if (this.rafId === null) {
        this.resetTiming();
        this.schedule();
      }
    } else {
      this.stopLoop();
    }
  }

  private schedule(): void {
    if (this.rafId !== null || !this.shouldRun()) return;
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** 恢复运行时重置时间戳，避免切后台回来后产生超大 dt。 */
  private resetTiming(): void {
    this.lastTime = performance.now();
    this.lastFrameTime = this.lastTime;
  }

  private applyFrameInterval(): void {
    this.frameInterval = this.powerSave ? 1000 / POWER_SAVE_FPS : 0;
  }

  private applyPixelRatio(): void {
    const cap = this.powerSave
      ? Math.min(this.maxPixelRatio, POWER_SAVE_MAX_PIXEL_RATIO)
      : this.maxPixelRatio;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
    if (this.composer) this.composer.setPixelRatio(this.renderer.getPixelRatio());
  }

  private readonly handleVisibilityChange = (): void => {
    this.syncLoop();
  };

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.shouldRun()) return;

    if (this.frameInterval > 0) {
      const delta = now - this.lastFrameTime;
      if (delta < this.frameInterval) {
        this.schedule();
        return;
      }
      this.lastFrameTime = now - (delta % this.frameInterval);
    }

    let dt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (dt < 0) dt = 0;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;
    this.elapsed += dt;

    for (const cb of this.updateCallbacks) cb(dt, this.elapsed);
    if (this.camera) {
      if (this.composer && this.postProcessingEnabled) {
        this.composer.render(dt);
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    }

    this.schedule();
  };
}
