/**
 * Tactile Snap 弹簧工具。
 *
 * 物理模型为二阶阻尼振子：
 *   x'' + 2ζω_n x' + ω_n² (x - x_target) = 0
 * 其最大过冲比为 Mp = exp(-πζ / sqrt(1 - ζ²))。
 * 由目标过冲比反解 ζ 后，取 stiffness = ω_n²、damping = 2ζω_n，
 * 即可得到「单次克制微过冲、随即落锁」的手感，而不是多次果冻式晃动。
 */

export interface SpringConfig {
  /** 刚度 k = ω_n² */
  stiffness: number;
  /** 阻尼 c = 2ζω_n */
  damping: number;
  /** 位置收敛阈值，默认 1e-4 */
  precision?: number;
  /** 速度收敛阈值，默认 1e-3 */
  velocityPrecision?: number;
}

const DEFAULT_POSITION_PRECISION = 1e-4;
const DEFAULT_VELOCITY_PRECISION = 1e-3;

/** 单帧最大积分步长，避免切后台后回来出现大 dt 导致数值爆炸 */
const MAX_DELTA_TIME = 0.1;
/** 半隐式欧拉的最大子步长，保证 30fps 省电模式下同样稳定精确 */
const MAX_SUB_STEP = 1 / 120;

/** 由目标过冲比 Mp 反解阻尼比 ζ：ζ = -ln(Mp) / sqrt(π² + ln²(Mp)) */
function dampingRatioFromOvershoot(overshoot: number): number {
  if (overshoot <= 0) return 1; // 0% 过冲 => 临界阻尼
  if (overshoot >= 1) return 0; // 100% 过冲 => 无阻尼
  const logMp = Math.log(overshoot);
  return -logMp / Math.sqrt(Math.PI * Math.PI + logMp * logMp);
}

/**
 * 由固有角频率（rad/s）与目标过冲比生成弹簧参数。
 * 默认 frequency = 16、overshoot = 0.05（5% 微过冲，ζ ≈ 0.6901）。
 */
export function createTactileSpringConfig(
  frequency = 16,
  overshoot = 0.05,
): SpringConfig {
  const omega = frequency;
  const zeta = dampingRatioFromOvershoot(overshoot);
  return {
    stiffness: omega * omega,
    damping: 2 * zeta * omega,
    precision: DEFAULT_POSITION_PRECISION,
    velocityPrecision: DEFAULT_VELOCITY_PRECISION,
  };
}

/** 预设手感：放下小羊/摆下装饰的利落落位、镜头收尾的柔和复位、拖拽跟随的临界阻尼。 */
export const TACTILE_SNAP_PRESETS: Record<
  'snappy' | 'gentle' | 'smooth',
  SpringConfig
> = {
  snappy: createTactileSpringConfig(18, 0.05),
  gentle: createTactileSpringConfig(13, 0.045),
  smooth: {
    stiffness: 180,
    damping: 2 * Math.sqrt(180),
    precision: DEFAULT_POSITION_PRECISION,
    velocityPrecision: DEFAULT_VELOCITY_PRECISION,
  },
};

/** 一维弹簧。step(dt) 推进物理并就地收敛到 target。 */
export class Spring1D {
  private _value: number;
  private _target: number;
  private _velocity = 0;

  private readonly stiffness: number;
  private readonly damping: number;
  private readonly precision: number;
  private readonly velocityPrecision: number;

  constructor(value = 0, config: SpringConfig = TACTILE_SNAP_PRESETS.snappy) {
    this._value = value;
    this._target = value;
    this.stiffness = config.stiffness;
    this.damping = config.damping;
    this.precision = config.precision ?? DEFAULT_POSITION_PRECISION;
    this.velocityPrecision = config.velocityPrecision ?? DEFAULT_VELOCITY_PRECISION;
  }

  get value(): number {
    return this._value;
  }

  get target(): number {
    return this._target;
  }

  get velocity(): number {
    return this._velocity;
  }

  setTarget(target: number): void {
    this._target = target;
  }

  /** 立即归位：用于初始化、瞬移或重置，不产生过冲。 */
  snapTo(value: number): void {
    this._value = value;
    this._target = value;
    this._velocity = 0;
  }

  impulse(deltaVelocity: number): void {
    this._velocity += deltaVelocity;
  }

  /** 推进 dt 秒并返回当前值；内部限制步长并自动锁定到目标。 */
  step(dt: number): number {
    if (this.isSettled() || !(dt > 0)) return this._value;

    const total = Math.min(dt, MAX_DELTA_TIME);
    const steps = Math.max(1, Math.ceil(total / MAX_SUB_STEP));
    const h = total / steps;

    for (let i = 0; i < steps; i++) {
      // 半隐式欧拉：先更新速度，再用新速度更新位置。
      const acceleration =
        -this.stiffness * (this._value - this._target) -
        this.damping * this._velocity;
      this._velocity += acceleration * h;
      this._value += this._velocity * h;

      // 进入精度阈值即落锁，杜绝阈值附近的余振。
      if (this.isSettled()) {
        this._value = this._target;
        this._velocity = 0;
        break;
      }
    }

    return this._value;
  }

  isSettled(): boolean {
    return (
      Math.abs(this._value - this._target) <= this.precision &&
      Math.abs(this._velocity) <= this.velocityPrecision
    );
  }
}

/** 二维弹簧：由两个独立的一维弹簧组合。 */
export class Spring2D {
  private readonly springX: Spring1D;
  private readonly springY: Spring1D;

  constructor(x = 0, y = 0, config: SpringConfig = TACTILE_SNAP_PRESETS.snappy) {
    this.springX = new Spring1D(x, config);
    this.springY = new Spring1D(y, config);
  }

  get x(): number {
    return this.springX.value;
  }

  get y(): number {
    return this.springY.value;
  }

  get velocityX(): number {
    return this.springX.velocity;
  }

  get velocityY(): number {
    return this.springY.velocity;
  }

  setTarget(x: number, y: number): void {
    this.springX.setTarget(x);
    this.springY.setTarget(y);
  }

  snapTo(x: number, y: number): void {
    this.springX.snapTo(x);
    this.springY.snapTo(y);
  }

  step(dt: number): void {
    this.springX.step(dt);
    this.springY.step(dt);
  }

  isSettled(): boolean {
    return this.springX.isSettled() && this.springY.isSettled();
  }
}

/** 三维弹簧：由三个独立的一维弹簧组合。 */
export class Spring3D {
  private readonly springX: Spring1D;
  private readonly springY: Spring1D;
  private readonly springZ: Spring1D;

  constructor(
    x = 0,
    y = 0,
    z = 0,
    config: SpringConfig = TACTILE_SNAP_PRESETS.snappy,
  ) {
    this.springX = new Spring1D(x, config);
    this.springY = new Spring1D(y, config);
    this.springZ = new Spring1D(z, config);
  }

  get x(): number {
    return this.springX.value;
  }

  get y(): number {
    return this.springY.value;
  }

  get z(): number {
    return this.springZ.value;
  }

  get velocityX(): number {
    return this.springX.velocity;
  }

  get velocityY(): number {
    return this.springY.velocity;
  }

  get velocityZ(): number {
    return this.springZ.velocity;
  }

  setTarget(x: number, y: number, z: number): void {
    this.springX.setTarget(x);
    this.springY.setTarget(y);
    this.springZ.setTarget(z);
  }

  snapTo(x: number, y: number, z: number): void {
    this.springX.snapTo(x);
    this.springY.snapTo(y);
    this.springZ.snapTo(z);
  }

  step(dt: number): void {
    this.springX.step(dt);
    this.springY.step(dt);
    this.springZ.step(dt);
  }

  isSettled(): boolean {
    return (
      this.springX.isSettled() &&
      this.springY.isSettled() &&
      this.springZ.isSettled()
    );
  }
}
