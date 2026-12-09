import * as THREE from 'three';
import { Spring1D, TACTILE_SNAP_PRESETS } from '../core/spring';

export type GizmoMode = 'valid' | 'invalid' | 'recall' | 'rotate';

interface ModePalette {
  main: number;
  emissive: number;
  glow: [number, number, number];
  spread: number;
  lift: number;
}

const MODE_PALETTES: Record<GizmoMode, ModePalette> = {
  valid: {
    main: 0x7bc966,
    emissive: 0x4b8f3c,
    glow: [0.51, 0.81, 0.41],
    spread: 1.0,
    lift: 0.045,
  },
  invalid: {
    main: 0xe27462,
    emissive: 0xa64133,
    glow: [0.89, 0.45, 0.38],
    spread: 1.13,
    lift: 0.11,
  },
  recall: {
    main: 0xeab254,
    emissive: 0xa87624,
    glow: [0.93, 0.71, 0.33],
    spread: 0.84,
    lift: 0.065,
  },
  rotate: {
    main: 0xe5a44b,
    emissive: 0xa66b22,
    glow: [0.91, 0.66, 0.30],
    spread: 1.04,
    lift: 0.05,
  },
};

const BRACKET_ARC = 0.92; // 每枚弯月括弧的弧度长度（约 53°）

/**
 * 全项目统一的 3D 软陶交互指示器（方案 B：4 枚立体圆角弯月软陶括弧 + 中心小定位豆 + 转向立体箭标）：
 * - 统一用于：新摆放预览、长按 0.5s 拎起搬家（合法/非法/拖出收回三态）、360° 自由转向；
 * - 后续拉墙篱笆与自由种田同样沿用此套软陶视觉语言。
 */
export class SoftClayGizmo {
  readonly group = new THREE.Group();

  private readonly ringGroup = new THREE.Group();
  private readonly arrowGroup = new THREE.Group();
  private readonly centerBead: THREE.Mesh;
  private readonly glowMat: THREE.ShaderMaterial;
  private readonly clayMat: THREE.MeshStandardMaterial;
  private readonly beadMat: THREE.MeshStandardMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly spreadSpring = new Spring1D(1, TACTILE_SNAP_PRESETS.snappy);
  private readonly liftSpring = new Spring1D(0.045, TACTILE_SNAP_PRESETS.snappy);
  private readonly scaleSpring = new Spring1D(0.01, TACTILE_SNAP_PRESETS.snappy);

  private mode: GizmoMode = 'valid';
  private baseRadius = 0.75;
  private visible = true;

  constructor(radius = 0.75, initialMode: GizmoMode = 'valid') {
    this.baseRadius = Math.max(0.45, radius);
    this.group.name = 'SoftClayGizmo';

    this.clayMat = new THREE.MeshStandardMaterial({
      color: MODE_PALETTES[initialMode].main,
      emissive: MODE_PALETTES[initialMode].emissive,
      emissiveIntensity: 0.24,
      roughness: 0.58,
      metalness: 0.04,
    });
    this.beadMat = new THREE.MeshStandardMaterial({
      color: 0xfff8ea,
      emissive: MODE_PALETTES[initialMode].emissive,
      emissiveIntensity: 0.16,
      roughness: 0.48,
      metalness: 0.02,
    });
    this.materials.push(this.clayMat, this.beadMat);

    // 贴地柔和径向光晕
    const glowGeo = new THREE.CircleGeometry(1.22, 36);
    glowGeo.rotateX(-Math.PI / 2);
    this.geometries.push(glowGeo);
    this.glowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(...MODE_PALETTES[initialMode].glow) },
        uOpacity: { value: 0.30 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float r2 = dot(vUv, vUv);
          float fade = exp(-2.6 * r2) * (1.0 - smoothstep(0.62, 1.0, r2));
          if (fade < 0.004) discard;
          gl_FragColor = vec4(uColor, fade * uOpacity);
        }
      `,
    });
    this.materials.push(this.glowMat);
    const glowMesh = new THREE.Mesh(glowGeo, this.glowMat);
    glowMesh.position.y = 0.025;
    glowMesh.userData.skipAO = true;
    glowMesh.renderOrder = 6;
    this.group.add(glowMesh);

    // 4 枚圆角立体弯月软陶括弧（归一化半径 1.0，通过 scale 适配不同物件占地半径）
    const tubeR = 0.068;
    const arcGeo = new THREE.TorusGeometry(1.0, tubeR, 12, 20, BRACKET_ARC);
    arcGeo.rotateX(Math.PI / 2);
    const capGeo = new THREE.SphereGeometry(tubeR * 1.02, 10, 8);
    this.geometries.push(arcGeo, capGeo);

    for (let i = 0; i < 4; i++) {
      const startAngle = i * (Math.PI / 2) + (Math.PI / 2 - BRACKET_ARC) * 0.5;
      const bracket = new THREE.Group();
      bracket.rotation.y = startAngle;

      const arcMesh = new THREE.Mesh(arcGeo, this.clayMat);
      arcMesh.userData.skipAO = true;
      bracket.add(arcMesh);

      // 弯月两端的圆润胶囊封头
      for (const a of [0, BRACKET_ARC]) {
        const cap = new THREE.Mesh(capGeo, this.clayMat);
        cap.position.set(Math.cos(a), 0, Math.sin(a));
        cap.userData.skipAO = true;
        bracket.add(cap);
      }
      this.ringGroup.add(bracket);
    }

    // 转向态专属立体软陶指向箭标（指向正前方 +Z）
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.28);
    arrowShape.lineTo(-0.15, 0);
    arrowShape.quadraticCurveTo(0, 0.05, 0.15, 0);
    arrowShape.closePath();
    const arrowGeo = new THREE.ExtrudeGeometry(arrowShape, {
      depth: 0.06,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.018,
      bevelSegments: 2,
    });
    arrowGeo.center();
    arrowGeo.rotateX(Math.PI / 2);
    this.geometries.push(arrowGeo);
    const arrowMesh = new THREE.Mesh(arrowGeo, this.clayMat);
    arrowMesh.position.set(0, 0.01, 1.24);
    arrowMesh.userData.skipAO = true;
    this.arrowGroup.add(arrowMesh);
    this.ringGroup.add(this.arrowGroup);

    // 中心软陶小定位豆（精确对准落点，零视差）
    const beadGeo = new THREE.SphereGeometry(0.085, 14, 12);
    this.geometries.push(beadGeo);
    this.centerBead = new THREE.Mesh(beadGeo, this.beadMat);
    this.centerBead.scale.set(1.05, 0.72, 1.05);
    this.centerBead.position.y = 0.055;
    this.centerBead.userData.skipAO = true;

    this.group.add(this.ringGroup, this.centerBead);
    this.setMode(initialMode, true);
    this.setRadius(this.baseRadius);
    this.scaleSpring.setTarget(1);
  }

  setRadius(radius: number): void {
    this.baseRadius = Math.max(0.48, radius * 1.06);
  }

  setPosition(x: number, y: number, z: number): void {
    this.group.position.set(x, y, z);
  }

  setYaw(yaw: number): void {
    this.ringGroup.rotation.y = yaw;
  }

  setMode(mode: GizmoMode, immediate = false): void {
    this.mode = mode;
    const pal = MODE_PALETTES[mode];
    this.clayMat.color.setHex(pal.main);
    this.clayMat.emissive.setHex(pal.emissive);
    this.beadMat.emissive.setHex(pal.emissive);
    this.glowMat.uniforms.uColor.value.setRGB(pal.glow[0], pal.glow[1], pal.glow[2]);
    this.arrowGroup.visible = mode === 'rotate';
    this.centerBead.visible = mode !== 'rotate';

    if (immediate) {
      this.spreadSpring.snapTo(pal.spread);
      this.liftSpring.snapTo(pal.lift);
    } else {
      this.spreadSpring.setTarget(pal.spread);
      this.liftSpring.setTarget(pal.lift);
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
    if (visible) {
      this.scaleSpring.snapTo(0.76);
      this.scaleSpring.setTarget(1);
    }
  }

  update(dt: number, elapsed: number): void {
    if (!this.visible) return;
    this.spreadSpring.step(dt);
    this.liftSpring.step(dt);
    this.scaleSpring.step(dt);

    const breathe = 1 + Math.sin(elapsed * 3.4) * 0.028;
    const r = this.baseRadius * this.spreadSpring.value * breathe * Math.max(0.01, this.scaleSpring.value);
    const lift = this.liftSpring.value + (this.mode === 'invalid' ? Math.sin(elapsed * 14) * 0.014 : Math.sin(elapsed * 3.4) * 0.008);

    this.ringGroup.scale.set(r, Math.max(0.65, this.baseRadius * 0.85), r);
    this.ringGroup.position.y = lift;

    if (this.mode === 'invalid') {
      this.ringGroup.position.x = Math.sin(elapsed * 32) * 0.022;
    } else {
      this.ringGroup.position.x = 0;
    }

    const beadScale = Math.max(0.01, this.scaleSpring.value) * (0.94 + Math.sin(elapsed * 4.2) * 0.08);
    this.centerBead.scale.set(beadScale * 1.05, beadScale * 0.72, beadScale * 1.05);
    this.centerBead.position.y = 0.055 + Math.sin(elapsed * 4.2) * 0.012;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }
}
