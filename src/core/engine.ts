import * as THREE from 'three';

export interface EngineOptions {
  container: HTMLElement;
  backgroundColor?: number;
  powerSave?: boolean;
  maxPixelRatio?: number;
}

type UpdateCallback = (dt: number, elapsed: number) => void;
type ResizeCallback = (width: number, height: number) => void;

const DEFAULT_BACKGROUND_COLOR = 0xf7f4ec;
const DEFAULT_MAX_PIXEL_RATIO = 2;
const POWER_SAVE_MAX_PIXEL_RATIO = 1.5;
const POWER_SAVE_FPS = 30;
const MAX_FRAME_DT = 0.1;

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

  private rafId: number | null = null;
  private lastTime = 0;
  private lastFrameTime = 0;
  private elapsed = 0;

  constructor(options: EngineOptions) {
    this.container = options.container;
    this.maxPixelRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO;
    this.powerSave = options.powerSave ?? false;

    const backgroundColor = options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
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
    this.started = true;
    this.syncLoop();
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
    if (this.camera) this.renderer.render(this.scene, this.camera);

    this.schedule();
  };
}
