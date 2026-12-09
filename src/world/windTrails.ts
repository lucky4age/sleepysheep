import * as THREE from 'three';
import type { DioramaField } from './diorama';

// Matches FIELD_WIND in src/world/props.ts so wind lines flow along the grass wave direction.
const WIND_DIR_X = 0.8944;
const WIND_DIR_Z = 0.4472;
const SIDE_X = -WIND_DIR_Z;
const SIDE_Z = WIND_DIR_X;

const POOL_SIZE = 9;
const SEGMENTS = 64;
const VERTICES_PER_TRAIL = (SEGMENTS + 1) * 2;
const TAU = Math.PI * 2;

const { clamp } = THREE.MathUtils;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TrailSlot {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  positions: Float32Array;
  tangents: Float32Array;
  posAttr: THREE.BufferAttribute;
  tanAttr: THREE.BufferAttribute;
  active: boolean;
  progress: number;
  duration: number;
  cooldown: number;
}

const VERTEX_SHADER = /* glsl */ `
  attribute vec3 aTangent;
  attribute vec2 aUv;
  attribute float aWidth;

  uniform float uHalfWidth;

  varying vec2 vUv;

  void main() {
    vec4 worldCenter = modelMatrix * vec4(position, 1.0);
    vec3 worldTangent = normalize(mat3(modelMatrix) * aTangent);
    vec3 viewDir = normalize(cameraPosition - worldCenter.xyz);
    vec3 side = cross(viewDir, worldTangent);
    float sideLen = length(side);
    side = sideLen > 0.001 ? side / sideLen : vec3(0.0, 1.0, 0.0);

    vec3 displaced = worldCenter.xyz + side * (aUv.y * uHalfWidth * aWidth);
    vUv = aUv;
    gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uProgress;
  uniform float uHeadSpan;
  uniform float uOpacity;
  uniform float uSeed;
  uniform vec3 uColor;

  varying vec2 vUv;

  void main() {
    float head = uProgress * (1.0 + uHeadSpan);
    float tail = head - uHeadSpan;
    if (vUv.x > head || vUv.x < tail) discard;

    float segT = clamp((vUv.x - tail) / max(0.001, uHeadSpan), 0.0, 1.0);
    // Soft leading tip with a longer painterly trailing fade.
    float along = smoothstep(0.0, 0.65, segT) * (1.0 - smoothstep(0.84, 1.0, segT));
    // Fade cleanly at both ends of the full spline path.
    float pathEnds = smoothstep(0.0, 0.12, vUv.x) * (1.0 - smoothstep(0.88, 1.0, vUv.x));
    // Soft feathered stroke width.
    float across = clamp(1.0 - abs(vUv.y), 0.0, 1.0);
    across = pow(smoothstep(0.0, 1.0, across), 1.35);
    // Subtle chalk/watercolor grain along the stroke.
    float grain = 0.85 + 0.15 * sin(vUv.x * 26.0 + uSeed * 6.2831);

    float alpha = along * pathEnds * across * grain * uOpacity;
    if (alpha < 0.003) discard;

    gl_FragColor = vec4(uColor, alpha);
  }
`;

/**
 * 吉卜力 / 绘本风「淡淡的风吹线条」：
 * 沿草浪同向贴地滑过的 3D 流动丝带，两头尖细、从头画出从尾淡出，偶带柔和卷尾。
 */
export class WindTrails {
  readonly group = new THREE.Group();

  private readonly field: DioramaField;
  private readonly rng = mulberry32(0x7a3d91c5);
  private readonly slots: TrailSlot[] = [];
  private readonly spine = Array.from({ length: SEGMENTS + 1 }, () => new THREE.Vector3());
  private readonly tangentTmp = new THREE.Vector3();
  private powerSave = false;

  constructor(field: DioramaField) {
    this.field = field;
    this.group.name = 'Wind trails';

    // Shared static attributes & index buffer across slots are not needed since geometry is tiny,
    // keeping each slot self-contained for clean disposal.
    const indices: number[] = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    for (let s = 0; s < POOL_SIZE; s++) {
      const positions = new Float32Array(VERTICES_PER_TRAIL * 3);
      const tangents = new Float32Array(VERTICES_PER_TRAIL * 3);
      const uvs = new Float32Array(VERTICES_PER_TRAIL * 2);
      const widths = new Float32Array(VERTICES_PER_TRAIL);

      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        const widthProfile = Math.pow(Math.sin(u * Math.PI), 0.72);
        const v0 = i * 2;
        const v1 = v0 + 1;
        uvs[v0 * 2] = u;
        uvs[v0 * 2 + 1] = -1;
        uvs[v1 * 2] = u;
        uvs[v1 * 2 + 1] = 1;
        widths[v0] = widthProfile;
        widths[v1] = widthProfile;
      }

      const geometry = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(positions, 3);
      const tanAttr = new THREE.BufferAttribute(tangents, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      tanAttr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', posAttr);
      geometry.setAttribute('aTangent', tanAttr);
      geometry.setAttribute('aUv', new THREE.BufferAttribute(uvs, 2));
      geometry.setAttribute('aWidth', new THREE.BufferAttribute(widths, 1));
      geometry.setIndex(indices);

      // Linear HDR warm ivory white; OutputPass ACESFilmic maps it to a soft sunlit cream-white.
      const material = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        toneMapped: false,
        uniforms: {
          uProgress: { value: 0 },
          uHeadSpan: { value: 0.44 },
          uHalfWidth: { value: 0.024 },
          uOpacity: { value: 0.34 },
          uSeed: { value: this.rng() },
          uColor: { value: new THREE.Color().setRGB(1.55, 1.48, 1.34) },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `Wind trail ${s + 1}`;
      mesh.frustumCulled = false;
      mesh.userData.skipAO = true;
      mesh.renderOrder = 3;
      this.group.add(mesh);

      const slot: TrailSlot = {
        mesh,
        positions,
        tangents,
        posAttr,
        tanAttr,
        active: false,
        progress: 0,
        duration: 4.2,
        cooldown: 1.0 + s * 1.15,
      };
      this.slots.push(slot);
    }

    // Stagger two initial trails so gentle wind lines are visible right away on load.
    this.spawnSlot(this.slots[0], 0.18, true);
    this.spawnSlot(this.slots[1], 0.56, false);
    for (let s = 2; s < this.slots.length; s++) {
      this.slots[s].mesh.visible = false;
      this.slots[s].cooldown = 0.8 + (s - 2) * 0.95;
    }
  }

  setPowerSave(enabled: boolean): void {
    this.powerSave = enabled;
  }

  update(dt: number, _elapsed: number): void {
    // 随牧场扩张面积动态增加同时飘过的微风线条数量（1 阶 3 条 → 2 阶 5 条 → 3 阶 7 条；省电模式减半）。
    const stageScale = this.field.expansionProgress >= 2.5 ? 7 : this.field.expansionProgress >= 1.5 ? 5 : 3;
    const maxActive = this.powerSave ? Math.max(2, Math.floor(stageScale * 0.5)) : stageScale;
    let activeCount = 0;
    for (const slot of this.slots) {
      if (slot.active) activeCount++;
    }

    for (const slot of this.slots) {
      if (slot.active) {
        slot.progress += dt / slot.duration;
        if (slot.progress >= 1.0) {
          slot.active = false;
          slot.mesh.visible = false;
          slot.cooldown = (this.powerSave ? 4.4 : 1.8) + this.rng() * (this.powerSave ? 4.2 : 2.8);
          activeCount--;
        } else {
          slot.mesh.material.uniforms.uProgress.value = slot.progress;
        }
      } else {
        slot.cooldown -= dt;
        if (slot.cooldown <= 0 && activeCount < maxActive) {
          this.spawnSlot(slot, 0);
          activeCount++;
        }
      }
    }
  }

  private spawnSlot(slot: TrailSlot, initialProgress = 0, forceCurl?: boolean): void {
    const length = 4.8 + this.rng() * 3.2;
    // 覆盖当前已解锁的全岛范围（1 阶草甸 / 2 阶麦田 / 3 阶西岸樱花林与南部大草坪），
    // 并确保起点与中点均落在已解锁草地上，避免飘入未开放柔雾中。
    const p = this.field.expansionProgress;
    const minX = p >= 2.15 ? -17.6 : -3.8;
    const maxX = 8.4;
    const minZ = p >= 2.15 ? -8.4 : -7.6;
    const maxZ = p >= 1.15 ? 8.6 : 2.6;

    let startX = 1.2;
    let startZ = -2.2;
    for (let attempt = 0; attempt < 48; attempt++) {
      const cx = minX + this.rng() * (maxX - minX);
      const cz = minZ + this.rng() * (maxZ - minZ);
      const midX = cx + WIND_DIR_X * length * 0.45;
      const midZ = cz + WIND_DIR_Z * length * 0.45;
      if (
        this.field.isInsidePasture(cx, cz, 0.15)
        && this.field.isInsidePasture(midX, midZ, 0.15)
      ) {
        startX = cx;
        startZ = cz;
        break;
      }
    }
    const baseHeight = 0.45 + this.rng() * 1.15;
    const swayAmp1 = (this.rng() < 0.5 ? -1 : 1) * (0.32 + this.rng() * 0.34);
    const swayFreq1 = 1.15 + this.rng() * 0.65;
    const swayPhase1 = this.rng() * TAU;
    const swayAmp2 = (this.rng() - 0.5) * 0.14;
    const vertAmp = 0.08 + this.rng() * 0.10;
    const vertPhase = this.rng() * TAU;

    const hasCurl = forceCurl ?? this.rng() < 0.36;
    const curlStart = 0.64 + this.rng() * 0.08;
    const curlTurns = (1.45 + this.rng() * 0.38) * Math.PI;
    const curlSideSign = this.rng() < 0.5 ? -1 : 1;
    const curlArcScale = 0.24 + this.rng() * 0.10;

    let curlAlong = 0;
    let curlSide = 0;
    let curlLift = 0;
    let curlStartX = startX;
    let curlStartZ = startZ;
    let curlStartBaseY = baseHeight;
    let enteredCurl = false;

    for (let i = 0; i <= SEGMENTS; i++) {
      const u = i / SEGMENTS;
      if (!hasCurl || u <= curlStart) {
        const along = u * length;
        const lateral = swayAmp1 * Math.sin(u * Math.PI * swayFreq1 + swayPhase1)
          + swayAmp2 * Math.sin(u * Math.PI * 2.2 + swayPhase1 * 1.7);
        const x = startX + WIND_DIR_X * along + SIDE_X * lateral;
        const z = startZ + WIND_DIR_Z * along + SIDE_Z * lateral;
        const groundY = this.field.getGroundHeight(x, z);
        const y = groundY + baseHeight + vertAmp * Math.sin(u * Math.PI * 1.85 + vertPhase);
        this.spine[i].set(x, y, z);
        curlStartX = x;
        curlStartZ = z;
        curlStartBaseY = y - groundY;
      } else {
        if (!enteredCurl) {
          enteredCurl = true;
          curlAlong = 0;
          curlSide = 0;
          curlLift = 0;
        }
        // Tangent-continuous shrinking spiral so the wind curl lifts and tucks cleanly without kinks.
        const c = clamp((u - curlStart) / (1 - curlStart), 0, 1);
        const prevC = clamp(((i - 1) / SEGMENTS - curlStart) / (1 - curlStart), 0, 1);
        const dc = Math.max(0, c - prevC);
        const phi = c * c * (3 - 2 * c) * curlTurns;
        const step = dc * curlArcScale * length * (1 - 0.48 * c);
        curlAlong += Math.cos(phi) * step;
        curlLift += Math.sin(phi) * step * 0.72;
        curlSide += Math.sin(phi * 0.65) * step * 0.28 * curlSideSign;

        const x = curlStartX + WIND_DIR_X * curlAlong + SIDE_X * curlSide;
        const z = curlStartZ + WIND_DIR_Z * curlAlong + SIDE_Z * curlSide;
        const groundY = this.field.getGroundHeight(x, z);
        const y = groundY + Math.max(0.28, curlStartBaseY + curlLift);
        this.spine[i].set(x, y, z);
      }
    }

    const { positions, tangents, posAttr, tanAttr } = slot;
    for (let i = 0; i <= SEGMENTS; i++) {
      const prev = this.spine[Math.max(0, i - 1)];
      const next = this.spine[Math.min(SEGMENTS, i + 1)];
      this.tangentTmp.subVectors(next, prev);
      if (this.tangentTmp.lengthSq() < 1e-8) {
        this.tangentTmp.set(WIND_DIR_X, 0, WIND_DIR_Z);
      } else {
        this.tangentTmp.normalize();
      }

      const p = this.spine[i];
      const base = i * 6;
      positions[base] = p.x;
      positions[base + 1] = p.y;
      positions[base + 2] = p.z;
      positions[base + 3] = p.x;
      positions[base + 4] = p.y;
      positions[base + 5] = p.z;

      tangents[base] = this.tangentTmp.x;
      tangents[base + 1] = this.tangentTmp.y;
      tangents[base + 2] = this.tangentTmp.z;
      tangents[base + 3] = this.tangentTmp.x;
      tangents[base + 4] = this.tangentTmp.y;
      tangents[base + 5] = this.tangentTmp.z;
    }

    posAttr.needsUpdate = true;
    tanAttr.needsUpdate = true;

    const uniforms = slot.mesh.material.uniforms;
    uniforms.uProgress.value = initialProgress;
    uniforms.uHeadSpan.value = 0.38 + this.rng() * 0.16;
    uniforms.uHalfWidth.value = 0.018 + this.rng() * 0.016;
    uniforms.uOpacity.value = 0.30 + this.rng() * 0.14;
    uniforms.uSeed.value = this.rng();

    slot.active = true;
    slot.progress = initialProgress;
    slot.duration = 3.6 + this.rng() * 1.8;
    slot.cooldown = 0;
    slot.mesh.visible = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const slot of this.slots) {
      slot.mesh.geometry.dispose();
      slot.mesh.material.dispose();
    }
    this.slots.length = 0;
  }
}
