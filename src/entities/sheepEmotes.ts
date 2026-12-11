import * as THREE from 'three';

export type SheepEmoteKind =
  | 'graze'
  | 'drink'
  | 'zzz'
  | 'social'
  | 'inspect'
  | 'bell'
  | 'sparkle';

interface EmoteStyle {
  duration: number;
  rise: number;
  opacity: number;
  size: number;
}

const styles = {
  graze: { size: 0.36, duration: 2.1, rise: 0.28, opacity: 0.94 },
  drink: { size: 0.35, duration: 2.0, rise: 0.26, opacity: 0.94 },
  zzz: { size: 0.34, duration: 2.3, rise: 0.32, opacity: 0.94 },
  social: { size: 0.36, duration: 2.0, rise: 0.26, opacity: 0.94 },
  inspect: { size: 0.35, duration: 2.0, rise: 0.28, opacity: 0.94 },
  bell: { size: 0.36, duration: 1.9, rise: 0.30, opacity: 0.94 },
  sparkle: { size: 0.34, duration: 1.9, rise: 0.32, opacity: 0.94 },
} satisfies Record<SheepEmoteKind, EmoteStyle>;

/** 单次克制微过冲：0~18% 进度从 0.55 弹到 1.06 再回稳到 1.0。 */
function entryScale(progress: number): number {
  if (progress >= 0.18) return 1;
  const t = progress / 0.18;
  if (t < 0.55) {
    const u = t / 0.55;
    return 0.55 + (1.06 - 0.55) * (1 - (1 - u) ** 3);
  }
  const u = (t - 0.55) / 0.45;
  return 1.06 - 0.06 * (u * u * (3 - 2 * u));
}

/** 统一的暖米白软陶绘本气泡底：圆润主体 + 底部居中指向 (64,112) 的小尾尖。 */
function traceBubble(ctx: CanvasRenderingContext2D): void {
  const cx = 64;
  const cy = 58;
  const r = 42;
  const spread = 0.38;
  const brX = cx + Math.cos(Math.PI / 2 - spread) * r;
  const brY = cy + Math.sin(Math.PI / 2 - spread) * r;
  ctx.beginPath();
  // 绕顶部从右下走到左下，留出底部缺口接尾尖。
  ctx.arc(cx, cy, r, Math.PI / 2 - spread, Math.PI / 2 + spread - Math.PI * 2, true);
  ctx.quadraticCurveTo(cx - 8, 100, cx, 112);
  ctx.quadraticCurveTo(cx + 8, 100, brX, brY);
  ctx.closePath();
}

function drawIcon(ctx: CanvasRenderingContext2D, kind: SheepEmoteKind): void {
  ctx.shadowBlur = 0;

  if (kind === 'graze') {
    // 三片鲜嫩草芽：主叶 + 两侧叶 + 底部微弧草根。
    ctx.fillStyle = '#5fa642';
    ctx.beginPath();
    ctx.moveTo(64, 76);
    ctx.quadraticCurveTo(57, 56, 64, 40);
    ctx.quadraticCurveTo(71, 56, 64, 76);
    ctx.fill();
    ctx.fillStyle = '#84c259';
    ctx.beginPath();
    ctx.moveTo(64, 76);
    ctx.quadraticCurveTo(48, 67, 43, 50);
    ctx.quadraticCurveTo(57, 57, 64, 76);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(64, 76);
    ctx.quadraticCurveTo(80, 67, 85, 50);
    ctx.quadraticCurveTo(71, 57, 64, 76);
    ctx.fill();
    ctx.strokeStyle = '#5fa642';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(64, 78, 12, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
  } else if (kind === 'drink') {
    // 清透水蓝水滴 + 左上柔和白色弧形高光。
    ctx.fillStyle = '#4aa6d6';
    ctx.beginPath();
    ctx.moveTo(64, 36);
    ctx.bezierCurveTo(70, 50, 82, 64, 82, 71);
    ctx.bezierCurveTo(82, 81, 74, 88, 64, 88);
    ctx.bezierCurveTo(54, 88, 46, 81, 46, 71);
    ctx.bezierCurveTo(46, 64, 58, 50, 64, 36);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(58, 70, 9, Math.PI * 1.04, Math.PI * 1.52);
    ctx.stroke();
  } else if (kind === 'zzz') {
    // 圆润暖棕紫手写 zZ，加粗圆角易读。
    ctx.fillStyle = '#7d7396';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 27px "Comic Sans MS", "Segoe UI Rounded", "Trebuchet MS", cursive, sans-serif';
    ctx.fillText('z', 48, 72);
    ctx.font = 'bold 42px "Comic Sans MS", "Segoe UI Rounded", "Trebuchet MS", cursive, sans-serif';
    ctx.fillText('Z', 76, 52);
  } else if (kind === 'social') {
    // 饱满暖粉小爱心 + 左上白色高光。
    ctx.fillStyle = '#e87f8a';
    ctx.beginPath();
    ctx.moveTo(64, 82);
    ctx.bezierCurveTo(40, 66, 36, 48, 50, 44);
    ctx.bezierCurveTo(58, 42, 64, 48, 64, 53);
    ctx.bezierCurveTo(64, 48, 70, 42, 78, 44);
    ctx.bezierCurveTo(92, 48, 88, 66, 64, 82);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.beginPath();
    ctx.ellipse(55, 52, 5.5, 3, -0.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'inspect') {
    // 圆润暖金问号：粗圆笔触 + 底部圆点。
    ctx.strokeStyle = '#d99338';
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(52, 50);
    ctx.arc(64, 50, 12, Math.PI, 0, false);
    ctx.bezierCurveTo(76, 60, 64, 62, 64, 72);
    ctx.stroke();
    ctx.fillStyle = '#d99338';
    ctx.beginPath();
    ctx.arc(64, 84, 5, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'bell') {
    // 暖金小铃铛：钟身 + 顶部小环 + 底部小铃舌。
    ctx.strokeStyle = '#e2a642';
    ctx.fillStyle = '#e2a642';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(64, 44);
    ctx.bezierCurveTo(52, 44, 47, 60, 45, 72);
    ctx.quadraticCurveTo(64, 80, 83, 72);
    ctx.bezierCurveTo(81, 60, 76, 44, 64, 44);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(64, 41, 5, Math.PI, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(64, 82, 5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // 暖金四角小星星。
    ctx.fillStyle = '#efb84b';
    ctx.beginPath();
    ctx.moveTo(64, 36);
    ctx.quadraticCurveTo(66, 58, 88, 60);
    ctx.quadraticCurveTo(66, 62, 64, 84);
    ctx.quadraticCurveTo(62, 62, 40, 60);
    ctx.quadraticCurveTo(62, 58, 64, 36);
    ctx.closePath();
    ctx.fill();
  }
}

function makeTexture(kind: SheepEmoteKind): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // 柔和暖棕外投影的暖米白气泡底。
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.shadowBlur = 8;
  ctx.shadowColor = 'rgba(92, 74, 58, 0.22)';
  ctx.fillStyle = 'rgba(255, 251, 243, 0.94)';
  traceBubble(ctx);
  ctx.fill();
  ctx.restore();

  // 气泡描边独立描一次，避免与投影重复叠加。
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(146, 122, 98, 0.42)';
  ctx.lineWidth = 4;
  traceBubble(ctx);
  ctx.stroke();
  ctx.restore();

  drawIcon(ctx, kind);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

interface Emote {
  sprite: THREE.Sprite;
  kind: SheepEmoteKind;
  age: number;
  origin: THREE.Vector3;
}

export class SheepEmoteLayer {
  readonly group = new THREE.Group();
  private readonly textures = {
    graze: makeTexture('graze'),
    drink: makeTexture('drink'),
    zzz: makeTexture('zzz'),
    social: makeTexture('social'),
    inspect: makeTexture('inspect'),
    bell: makeTexture('bell'),
    sparkle: makeTexture('sparkle'),
  };
  private readonly pool: Emote[] = [];

  constructor() {
    this.group.name = 'Sheep Emotes';
    for (let i = 0; i < 40; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        transparent: true,
        depthWrite: false,
        opacity: 0,
        toneMapped: false,
      }));
      sprite.visible = false;
      sprite.userData.skipAO = true;
      sprite.renderOrder = 6;
      this.group.add(sprite);
      this.pool.push({ sprite, kind: 'graze', age: 0, origin: new THREE.Vector3() });
    }
  }

  emit(kind: SheepEmoteKind, x: number, y: number, z: number): void {
    const texture = this.textures[kind];
    const emote = this.pool.find(({ sprite }) => !sprite.visible);
    if (!texture || !emote) return;
    const { sprite } = emote;
    emote.kind = kind;
    emote.age = 0;
    emote.origin.set(x, y, z);
    sprite.position.copy(emote.origin);
    sprite.scale.setScalar(styles[kind].size * entryScale(0));
    if (sprite.material.map !== texture) {
      sprite.material.map = texture;
      sprite.material.needsUpdate = true;
    }
    sprite.material.opacity = 0;
    sprite.visible = true;
  }

  update(dt: number, elapsed: number): void {
    for (const emote of this.pool) {
      const { sprite, kind, origin } = emote;
      if (!sprite.visible) continue;
      emote.age += dt;
      const { duration, rise, opacity, size } = styles[kind];
      const progress = emote.age / duration;
      if (progress >= 1 - 1e-6) {
        sprite.visible = false;
        continue;
      }
      const drift = kind === 'zzz' ? 0.04 * Math.sin(elapsed * 3 + origin.x) * progress : 0;
      const height = progress * (2 - progress);
      sprite.position.set(origin.x + drift, origin.y + rise * height, origin.z);
      sprite.scale.setScalar(size * entryScale(progress));
      const fadeIn = THREE.MathUtils.smoothstep(progress, 0, 0.12);
      const fadeOut = 1 - THREE.MathUtils.smoothstep(progress, 0.72, 1);
      sprite.material.opacity = opacity * fadeIn * fadeOut;
    }
  }

  dispose(): void {
    for (const { sprite } of this.pool) sprite.material.dispose();
    for (const texture of Object.values(this.textures)) texture?.dispose();
    this.pool.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }
}
