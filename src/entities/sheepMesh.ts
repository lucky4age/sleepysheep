import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

export type SheepExpression = 'normal' | 'happy' | 'sleepy' | 'surprised';
export type SheepHairstyle = 'parted' | 'puff' | 'side-sweep' | 'twin-bun' | 'curly-bangs';
export type SheepOrnament = 'none' | 'daisy' | 'sakura' | 'droplet';
export type SheepMeshLifeStage = 'lamb' | 'adult';

export interface SheepBreedVisual {
  /** 主羊毛基色（24-bit hex） */
  woolColor: number;
  /** 毛尖/顶层晕染色（用于 12~24h 渐染与成年双色层次） */
  tipColor: number;
  /** 脸、耳与四肢绒面色 */
  faceColor?: number;
  /** 绒毛侧逆光微光色 */
  sheenTint?: number;
  /** 蓬松度倍率（默认 1，如云朵羊 1.12） */
  fluffBoost?: number;
  /** 体型偏向（默认 1，如麦穗焦糖羊 1.08） */
  scaleBias?: number;
  /** 柔和自发光强度（默认 0，路灯暖光羊约 0.16） */
  emissiveGlow?: number;
  /** 头顶/毛尖微型软陶饰品 */
  ornament?: SheepOrnament;
}

const HAIRSTYLES: readonly SheepHairstyle[] = [
  'parted', 'puff', 'side-sweep', 'twin-bun', 'curly-bangs',
];

export interface SheepAppearance {
  seed?: number;
  scale?: number;
  woolColor?: THREE.ColorRepresentation;
  faceColor?: THREE.ColorRepresentation;
  initialWoolGrowth?: number;
  hairstyle?: SheepHairstyle;
  lifeStage?: SheepMeshLifeStage;
  growthProgress?: number;
  breedVisual?: SheepBreedVisual;
  tintProgress?: number;
}

export interface SheepPoseInput {
  dt: number;
  elapsed: number;
  walkCycle: number;
  walkSpeed: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  earBounce: number;
  tailWag: number;
  squashY: number;
  liftHeight: number;
  inAirKick: number;
  expression: SheepExpression;
  woolTremble?: number;
  lieDown?: number;
}

const clamp = THREE.MathUtils.clamp;
const tau = Math.PI * 2;
const sheepSunDir = { value: new THREE.Vector3(-13, 8.5, 6.5).normalize() };

export function setSheepSunDirection(direction: THREE.Vector3) {
  sheepSunDir.value.copy(direction).normalize();
}

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Overlapping rounded tufts sampled on one watertight silhouette.
// A smooth maximum leaves shallow warm folds where adjacent tufts meet.
function fleeceGeometry(random: () => number, count = 18, detail = 6) {
  const tufts = Array.from({ length: count }, (_, i) => {
    const z = 1 - (2 * i + 1) / count;
    const r = Math.sqrt(1 - z * z);
    const angle = i * 2.399963 + (random() - 0.5) * 0.19;
    return { x: r * Math.cos(angle), y: r * Math.sin(angle), z,
      width: (7.0 + random() * 1.5) * count / 16, height: 0.34 + random() * 0.11 };
  });
  function puff(x: number, y: number, z: number) {
    let h = 0;
    for (const t of tufts) {
      const cap = t.height * Math.exp(-t.width * (1 - x * t.x - y * t.y - z * t.z));
      const blend = Math.max(0.022 - Math.abs(h - cap), 0);
      h = Math.max(h, cap) + blend * blend / 0.088;
    }
    return h;
  }
  function field(x: number, y: number, z: number) {
    const r = Math.hypot(x, y, z);
    return r - 1 - puff(x / r, y / r, z / r);
  }
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  const positions = geometry.attributes.position;
  const normals = geometry.attributes.normal;
  const colors = new Float32Array(positions.count * 3);
  const normal = new THREE.Vector3();
  const e = 0.002;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
    const h = puff(x, y, z);
    // Shear the ellipsoid slightly upwards towards the chest.
    const a = x * (1 + h), b = y * (1 + h), c = z * (1 + h);
    positions.setXYZ(i, a * 0.196, b * 0.180 + c * 0.014, c * 0.249);
    const ny = (field(a, b + e, c) - field(a, b - e, c)) / 0.180;
    normal.set((field(a + e, b, c) - field(a - e, b, c)) / 0.196, ny,
      (field(a, b, c + e) - field(a, b, c - e) - ny * 0.014) / 0.249).normalize();
    normals.setXYZ(i, normal.x, normal.y, normal.z);
    const fold = 1 - THREE.MathUtils.smoothstep(h, 0.095, 0.28);
    colors.set([1 - 0.038 * fold, 1 - 0.082 * fold, 1 - 0.125 * fold], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

const feltNoiseGLSL = `
      float feltHash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float feltNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f*f*(3.0-2.0*f);
        vec3 d = vec3(1.,0.,0.);
        return mix(mix(mix(feltHash(i),feltHash(i+d.xyy),f.x),
                       mix(feltHash(i+d.yxy),feltHash(i+d.xxy),f.x),f.y),
                   mix(mix(feltHash(i+d.yyx),feltHash(i+d.xyx),f.x),
                       mix(feltHash(i+d.yxx),feltHash(i+1.),f.x),f.y),f.z);
      }`;

interface WoolTintUniforms {
  tipColor: { value: THREE.Color };
  tipMix: { value: number };
  sheenTint: { value: THREE.Color };
  glowStrength: { value: number };
}

function felt(
  color: THREE.ColorRepresentation,
  wool: boolean,
  sheen: { value: number },
  rubLocal?: { value: THREE.Vector3 },
  rubState?: { value: THREE.Vector2 },
  tintUniforms?: WoolTintUniforms,
) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0 });
  material.onBeforeCompile = shader => {
    shader.uniforms.feltSheen = sheen;
    shader.uniforms.uSunDir = sheepSunDir;
    if (wool && rubLocal && rubState) {
      shader.uniforms.uRubLocal = rubLocal;
      shader.uniforms.uRubState = rubState;
    }
    if (wool && tintUniforms) {
      shader.uniforms.uTipColor = tintUniforms.tipColor;
      shader.uniforms.uTipMix = tintUniforms.tipMix;
      shader.uniforms.uSheenTint = tintUniforms.sheenTint;
      shader.uniforms.uGlowStrength = tintUniforms.glowStrength;
    }
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `
      #include <common>
      varying vec3 feltPosition;
      ${wool && rubLocal ? 'uniform vec3 uRubLocal; uniform vec2 uRubState;' : ''}`).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      ${wool && rubLocal ? `
      if (uRubState.x > 0.002) {
        float rubDist = length(position - uRubLocal);
        float indent = exp(-rubDist * rubDist * 28.0);
        float halo = exp(-pow(rubDist - 0.145, 2.0) * 44.0);
        float rustle = sin(uRubState.y * 28.0 + rubDist * 34.0) * 0.0035;
        transformed += normal * ((-0.021 * indent + (0.0085 + rustle) * halo) * uRubState.x);
      }` : ''}
      feltPosition = transformed * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `
      #include <common>
      varying vec3 feltPosition;
      uniform float feltSheen;
      uniform vec3 uSunDir;
      ${wool && tintUniforms ? 'uniform vec3 uTipColor; uniform float uTipMix; uniform vec3 uSheenTint; uniform float uGlowStrength;' : ''}
      ${feltNoiseGLSL}
      float feltGrain(vec3 p) {
        float footprint = length(fwidth(p));
        return (feltNoise(p)-0.5)*(1.0-smoothstep(0.4,1.7,footprint));
      }`).replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 pFelt = feltPosition;
      float nap = feltGrain(pFelt * 42.0);
      float fibre = feltGrain(vec3(pFelt.x+pFelt.y*0.6,pFelt.z,pFelt.y-pFelt.x*0.6)*vec3(240.,165.,58.));
      ${wool && tintUniforms ? `
      if (uTipMix > 0.001) {
        float crownGrad = smoothstep(-0.14, 0.22, pFelt.y + nap * 0.06);
        diffuseColor.rgb = mix(diffuseColor.rgb, uTipColor * 0.88, clamp(uTipMix * (0.28 + 0.54 * crownGrad), 0.0, 0.92));
      }` : ''}
      diffuseColor.rgb *= 1.0 + (nap*0.12 + fibre*0.24)*${wool ? '1.0' : '0.36'};
      diffuseColor.rgb *= 1.0 - max(-nap,0.0)*vec3(0.02,0.062,0.11);`)
      .replace('#include <opaque_fragment>', `
      vec3 feltViewDir = normalize(vViewPosition);
      vec3 feltSunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
      float velvet = pow(1.0 - max(dot(normal, feltViewDir), 0.0), ${wool ? '2.05' : '2.35'});
      float sunWrap = smoothstep(-0.45, 0.72, dot(normal, feltSunView));
      float backlit = smoothstep(-0.15, 0.85, dot(-feltViewDir, feltSunView));
      float rimBoost = 0.42 + 0.78 * sunWrap + 0.68 * backlit;
      vec3 rimColor = mix(vec3(0.76, 0.86, 0.98), vec3(1.0, 0.90, 0.72), clamp(0.38 + 0.62 * max(sunWrap, backlit), 0.0, 1.0));
      ${wool && tintUniforms ? 'rimColor = mix(rimColor, uSheenTint, clamp(uTipMix * 0.72, 0.0, 0.72));' : ''}
      outgoingLight += feltSheen * velvet * rimBoost * rimColor;
      ${wool ? 'outgoingLight += diffuseColor.rgb * (0.045 * (1.0 - sunWrap) * vec3(1.0, 0.93, 0.84));' : ''}
      ${wool && tintUniforms ? 'if (uGlowStrength > 0.001) { outgoingLight += uSheenTint * uGlowStrength * (0.55 + 0.45 * velvet); }' : ''}
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => wool
    ? (tintUniforms ? 'sheep-fleece-breed-v4' : (rubLocal ? 'sheep-fleece-rub-v3' : 'sheep-fleece-v2'))
    : 'sheep-suede-v2';
  return material;
}

// Vertices stay in each core's local frame. The three animated parts share one draw.
function fleeceShells(
  cores: THREE.Mesh[],
  color: THREE.Color,
  furLength: { value: number },
  rubLocal: { value: THREE.Vector3 },
  rubState: { value: THREE.Vector2 },
  tintUniforms: WoolTintUniforms,
) {
  const positions: number[] = [], normals: number[] = [], shades: number[] = [];
  const layers: number[] = [], parts: number[] = [], indices: number[] = [];
  const frames = cores.map(() => new THREE.Matrix4());
  cores.forEach((core, partIndex) => {
    const source = core.geometry.index ? core.geometry : mergeVertices(core.geometry);
    const { position, normal, color } = source.attributes;
    const index = source.getIndex()!;
    const count = partIndex === 0 ? 6 : 4;
    for (let layer = count; layer > 0; layer--) {
      const start = layers.length;
      for (let i = 0; i < position.count; i++) {
        positions.push(position.getX(i), position.getY(i), position.getZ(i));
        normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
        shades.push(color.getX(i), color.getY(i), color.getZ(i));
        layers.push(layer / count);
        parts.push(partIndex);
      }
      for (let i = 0; i < index.count; i++) indices.push(start + index.getX(i));
    }
    if (source !== core.geometry) source.dispose();
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  geometry.setAttribute('aShellLayer', new THREE.Float32BufferAttribute(layers, 1));
  geometry.setAttribute('aPart', new THREE.Uint8BufferAttribute(parts, 1));

  const material = new THREE.MeshStandardMaterial({
    color, vertexColors: true, roughness: 1, transparent: false, depthWrite: true,
  });
  material.onBeforeCompile = shader => {
    shader.uniforms.uFurLength = furLength;
    shader.uniforms.uPartFrame = { value: frames };
    shader.uniforms.uSunDir = sheepSunDir;
    shader.uniforms.uRubLocal = rubLocal;
    shader.uniforms.uRubState = rubState;
    shader.uniforms.uTipColor = tintUniforms.tipColor;
    shader.uniforms.uTipMix = tintUniforms.tipMix;
    shader.uniforms.uSheenTint = tintUniforms.sheenTint;
    shader.uniforms.uGlowStrength = tintUniforms.glowStrength;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `
      #include <common>
      attribute float aShellLayer, aPart;
      uniform float uFurLength;
      uniform mat4 uPartFrame[3];
      uniform vec3 uRubLocal;
      uniform vec2 uRubState;
      varying float vLayer;
      varying vec3 vLocalPos;`).replace('#include <beginnormal_vertex>', `
      #include <beginnormal_vertex>
      mat4 frame = uPartFrame[int(aPart)];
      // Inverse-transpose for rotation times nonuniform scale (the tail).
      mat3 basis = mat3(frame);
      objectNormal = basis * (normal / vec3(dot(basis[0],basis[0]),
        dot(basis[1],basis[1]), dot(basis[2],basis[2])));`).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      float lengthScale = aPart == 1.0 ? 0.42 : 1.0;
      vec3 basePos = position;
      if (aPart < 0.5 && uRubState.x > 0.002) {
        float rubDist = length(position - uRubLocal);
        float indent = exp(-rubDist * rubDist * 28.0);
        float halo = exp(-pow(rubDist - 0.145, 2.0) * 44.0);
        float rustle = sin(uRubState.y * 28.0 + rubDist * 34.0 + aShellLayer * 2.2) * 0.0045;
        basePos += normal * ((-0.021 * indent + (0.009 + rustle * (0.45 + 0.55 * aShellLayer)) * halo) * uRubState.x);
      }
      transformed = (frame * vec4(basePos + normal * (aShellLayer * uFurLength * lengthScale), 1.0)).xyz;
      vLocalPos = position * (aPart == 2.0 ? 0.45 : 1.0);
      vLayer = aShellLayer;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `
      #include <common>
      uniform vec3 uSunDir;
      uniform vec3 uTipColor;
      uniform float uTipMix;
      uniform vec3 uSheenTint;
      uniform float uGlowStrength;
      varying float vLayer;
      varying vec3 vLocalPos;
      ${feltNoiseGLSL}`).replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 p = vLocalPos * 31.0;
      float clump = feltNoise(p);
      float phase = clump * 8.0;
      float bend = vLayer * 1.65;
      vec3 curlOffset = vec3(cos(phase + bend) - cos(phase),
        sin(phase + bend) - sin(phase), 0.45 * vLayer);
      vec3 fibrePos = p * 7.2 + curlOffset * 0.72;
      float fine = feltNoise(fibrePos) - 0.5;
      // Limit grazing-angle anisotropy: a silhouette pixel can still resolve
      // fibres along the contour even when its depth footprint is very long.
      vec3 dx = dFdx(p), dy = dFdy(p);
      float narrow = length(cross(dx, dy)) / max(max(length(dx), length(dy)), 0.00001);
      float footprint = min(length(fwidth(p)), 2.0 * narrow);
      float fineWeight = 1.0 - smoothstep(0.45, 1.8, footprint * 7.2);
      float lockWeight = 1.0 - smoothstep(0.45, 1.6, footprint);
      float farSoft = 1.0 - fineWeight;
      float density = 0.54
        + (clump - 0.5) * mix(0.42, 0.18, farSoft) * lockWeight
        + fine * 0.92 * fineWeight;
      float threshold = mix(0.22, mix(0.76, 0.60, farSoft), vLayer);
      if (density < threshold) discard;
      if (uTipMix > 0.001) {
        float tipGrad = clamp(0.18 + 0.68 * vLayer + 0.24 * smoothstep(-0.12, 0.22, vLocalPos.y), 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, uTipColor, clamp(uTipMix * tipGrad, 0.0, 0.95));
      }
      diffuseColor.rgb *= mix(vec3(0.89, 0.84, 0.78), vec3(1.03, 1.01, 0.99), vLayer)
        * (1.0 + (density - 0.54) * mix(0.18, 0.08, farSoft));`)
      .replace('#include <opaque_fragment>', `
      vec3 furViewDir = normalize(vViewPosition);
      vec3 furSunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
      float furRim = pow(1.0 - max(dot(normal, furViewDir), 0.0), 1.9) * (0.35 + 0.65 * vLayer);
      float furSunSide = smoothstep(-0.38, 0.75, dot(normal, furSunView));
      float furBacklit = smoothstep(-0.10, 0.85, dot(-furViewDir, furSunView));
      float furSss = (0.32 + 0.78 * furSunSide + 0.95 * furBacklit) * furRim;
      vec3 furGlow = mix(vec3(0.84, 0.90, 0.98), vec3(1.0, 0.91, 0.73), clamp(0.45 + 0.55 * max(furSunSide, furBacklit), 0.0, 1.0));
      furGlow = mix(furGlow, uSheenTint, clamp(uTipMix * 0.78, 0.0, 0.78));
      outgoingLight += furGlow * furSss * 0.24;
      if (uGlowStrength > 0.001) {
        outgoingLight += uSheenTint * uGlowStrength * (0.38 + 0.62 * vLayer);
      }
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'sheep-shell-fur-breed-v4';
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'fleeceShells';
  mesh.userData.skipAO = true;
  mesh.receiveShadow = true;
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.36, 0), 0.75);
  mesh.onBeforeRender = () => {
    cores.forEach((core, i) => frames[i].multiplyMatrices(core.parent!.matrix, core.matrix));
  };
  return mesh;
}

// Horizontal sections run from crown to sole. The end sections are single
// vertices; shared ring indices keep normals continuous around the seam.
type Section = [y: number, width: number, depth: number, centerZ: number];
type Sculpt = (p: THREE.Vector3, ring: number, across: number, forward: number) => void;

function loft(sections: Section[], sides: number, sculpt?: Sculpt) {
  const positions: number[] = [], indices: number[] = [];
  const p = new THREE.Vector3();
  let previous = 0;
  for (let row = 0; row < sections.length; row++) {
    const [y, width, depth, centerZ] = sections[row];
    const start = positions.length / 3;
    const pole = row === 0 || row === sections.length - 1;
    for (let i = 0; i < (pole ? 1 : sides); i++) {
      const across = pole ? 0 : Math.cos(tau * i / sides);
      const forward = pole ? 0 : Math.sin(tau * i / sides);
      p.set(width * across, y, centerZ + depth * forward);
      sculpt?.(p, row, across, forward);
      positions.push(p.x, p.y, p.z);
    }
    if (row > 0) {
      for (let i = 0; i < sides; i++) {
        const next = (i + 1) % sides;
        if (row > 1) indices.push(previous + i, previous + next, pole ? start : start + next);
        if (!pole) indices.push(row === 1 ? previous : previous + i, start + next, start + i);
      }
    }
    previous = start;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function bell(distance: number, radius: number) {
  return Math.exp(-((distance / radius) ** 2));
}

function headGeometry() {
  const colors: number[] = [];
  const geometry = loft([
    [0.263, 0, 0, 0.113], [0.254, 0.068, 0.064, 0.114],
    [0.231, 0.114, 0.100, 0.115], [0.198, 0.140, 0.122, 0.118],
    [0.172, 0.148, 0.129, 0.120], [0.153, 0.148, 0.132, 0.123],
    [0.131, 0.145, 0.135, 0.125], [0.112, 0.138, 0.139, 0.129],
    [0.096, 0.130, 0.140, 0.133], [0.082, 0.121, 0.140, 0.135],
    [0.073, 0.115, 0.138, 0.135], [0.063, 0.108, 0.133, 0.133],
    [0.051, 0.098, 0.122, 0.126], [0.031, 0.081, 0.095, 0.100],
    [0.005, 0.063, 0.070, 0.065], [-0.043, 0, 0, 0.032],
  ], 32, (p, _row, _across, forward) => {
    const facing = Math.max(0, forward);
    const x = Math.abs(p.x);
    const socket = bell(x - 0.080, 0.031) * bell(p.y - 0.154, 0.022);
    const cheek = bell(x - 0.090, 0.042) * bell(p.y - 0.119, 0.027);
    const lip = bell(x - 0.034, 0.025) * bell(p.y - 0.086, 0.020);
    const cleft = bell(x, 0.012) * bell(p.y - 0.086, 0.015);
    const mouth = bell(p.y - (0.073 + 0.14 * x), 0.005) * bell(x - 0.028, 0.034);
    p.z += facing * (0.013 * cheek - 0.012 * socket + 0.018 * lip - 0.006 * cleft - 0.006 * mouth);
    const shade = 1 - facing * (0.34 * mouth + 0.20 * cleft + 0.06 * socket);
    colors.push(shade, shade, shade);
  });
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

// Cozy sculpted wool hood covering the crown and nape so the hairstyle flows
// seamlessly down the back of the head into the body fleece.
function crownHoodGeometry(style: SheepHairstyle) {
  const heightBoost = style === 'puff' ? 0.018 : style === 'twin-bun' ? 0.01 : 0;
  const sections: Section[] = [
    [0.044 + heightBoost, 0, 0, -0.046],
    [0.036 + heightBoost, 0.088, 0.068, -0.048],
    [0.014 + heightBoost * 0.6, 0.132, 0.095, -0.066],
    [-0.022, 0.144, 0.104, -0.092],
    [-0.066, 0.142, 0.106, -0.114],
    [-0.116, 0.138, 0.108, -0.132],
    [-0.168, 0.132, 0.102, -0.144],
    [-0.214, 0.106, 0.082, -0.148],
    [-0.242, 0, 0, -0.144],
  ];
  const colors: number[] = [];
  const geometry = loft(sections, 16, (p, row, across, forward) => {
    const t = row / (sections.length - 1);
    const wave = 0.5 + 0.5 * Math.cos(tau * (2.6 * t + 1.5 * across + 0.7 * forward));
    const tuft = wave * Math.sin(Math.PI * t);
    // Keep the front-lower cheek area open while keeping the back/nape plush.
    const backMask = THREE.MathUtils.smoothstep(-forward, -0.35, 0.35);
    const swell = 1 + 0.09 * tuft * (0.4 + 0.6 * backMask);
    p.x *= swell;
    p.z -= 0.012 * tuft * backMask;
    const fold = (1 - tuft) * 0.7;
    colors.push(1 - 0.038 * fold, 1 - 0.082 * fold, 1 - 0.125 * fold);
  });
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

function combineHair(bangs: THREE.BufferGeometry, hood: THREE.BufferGeometry): THREE.BufferGeometry {
  const merged = mergeGeometries([bangs, hood], false);
  bangs.dispose();
  hood.dispose();
  return merged;
}

// Five procedural forelock hairstyles merged with a continuous crown-to-nape wool hood.
function forelockGeometry(style: SheepHairstyle, random: () => number) {
  const sections: Section[] = [];
  const rings = 18;
  const flip = random() < 0.5 ? 1 : -1;
  const hood = crownHoodGeometry(style);

  if (style === 'puff') {
    // Tall plump cloud crown perched high on the forehead.
    for (let i = 0; i <= rings; i++) {
      const a = Math.PI * i / rings;
      const s = Math.sin(a) ** 0.72;
      sections.push([0.095 * Math.cos(a), 0.086 * s, 0.082 * s, 0.008 * s]);
    }
    const colors: number[] = [];
    const geometry = loft(sections, 12, (p, row, across, forward) => {
      const along = row / rings;
      const wave = 0.5 + 0.5 * Math.cos(tau * (2.6 * along + 0.35 * across + 0.2 * forward));
      const fold = wave * wave * Math.sin(Math.PI * along);
      p.x *= 1 - 0.16 * fold;
      p.z *= 1 - 0.16 * fold;
      p.y += 0.032;
      colors.push(1 - 0.038 * fold, 1 - 0.082 * fold, 1 - 0.125 * fold);
    });
    geometry.rotateZ(Math.PI * 0.5);
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return combineHair(geometry, hood);
  }

  if (style === 'twin-bun') {
    // Two cute pinched puffs on either side of the crown.
    for (let i = 0; i <= rings; i++) {
      const a = Math.PI * i / rings;
      const t = i / rings;
      const pinch = 0.42 + 0.58 * Math.abs(Math.cos(Math.PI * t));
      const s = Math.sin(a) ** 0.7 * pinch;
      sections.push([0.132 * Math.cos(a), 0.072 * s, 0.076 * s, 0.006 * s]);
    }
    const colors: number[] = [];
    const geometry = loft(sections, 12, (p, row, across) => {
      const along = row / rings;
      const midPinch = Math.exp(-(((along - 0.5) / 0.16) ** 2));
      const wave = 0.5 + 0.5 * Math.cos(tau * (2.0 * along + 0.25 * across));
      const fold = clamp(midPinch * 0.85 + wave * 0.35 * Math.sin(Math.PI * along), 0, 1);
      p.x += 0.022 * Math.sin(Math.PI * along);
      colors.push(1 - 0.038 * fold, 1 - 0.082 * fold, 1 - 0.125 * fold);
    });
    geometry.rotateZ(Math.PI * 0.5);
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return combineHair(geometry, hood);
  }

  for (let i = 0; i <= rings; i++) {
    const a = Math.PI * i / rings;
    const t = i / rings;
    const asym = style === 'side-sweep' ? (0.78 + 0.46 * (flip > 0 ? t : 1 - t)) : 1;
    const widthScale = style === 'curly-bangs' ? 0.056 : 0.044;
    const depthScale = style === 'curly-bangs' ? 0.082 : 0.070;
    const span = style === 'curly-bangs' ? 0.130 : 0.121;
    sections.push([
      span * Math.cos(a),
      widthScale * asym * Math.sin(a) ** 0.74,
      depthScale * asym * Math.sin(a) ** 0.74,
      (style === 'curly-bangs' ? 0.024 : 0.012) * Math.sin(a),
    ]);
  }
  const colors: number[] = [];
  const freq = style === 'curly-bangs' ? 4.5 : style === 'side-sweep' ? 2.5 : 3.5;
  const geometry = loft(sections, 10, (p, row, across, forward) => {
    const along = row / rings;
    const wave = 0.5 + 0.5 * Math.cos(tau * (freq * along + 0.21 * across - 0.12 * forward));
    const fold = wave * wave * Math.sin(Math.PI * along);
    p.x = p.x * (1 - 0.30 * fold) + 0.017 * Math.sin(Math.PI * along);
    p.z *= 1 - 0.22 * fold;
    if (style === 'curly-bangs') p.z += 0.014 * Math.sin(Math.PI * along);
    colors.push(1 - 0.038 * fold, 1 - 0.082 * fold, 1 - 0.125 * fold);
  });
  const tilt = style === 'side-sweep' ? 0.28 * flip : style === 'curly-bangs' ? 0.02 : -0.11;
  geometry.rotateZ(Math.PI * 0.5 + tilt);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return combineHair(geometry, hood);
}

function earGeometry(outer: THREE.Color, inner: THREE.Color) {
  const colors: number[] = [];
  const tint = new THREE.Color();
  const sections: Section[] = [
    [0.012, 0, 0, 0], [0, 0.019, 0.013, 0], [-0.030, 0.033, 0.023, 0.006],
    [-0.062, 0.045, 0.031, 0.010], [-0.095, 0.049, 0.034, 0.009],
    [-0.122, 0.043, 0.030, 0.003], [-0.145, 0.028, 0.021, -0.006],
    [-0.156, 0.014, 0.011, -0.012], [-0.160, 0, 0, -0.015],
  ];
  const geometry = loft(sections, 16, (p, row, across, forward) => {
    const bowl = Math.sin(Math.PI * row / (sections.length - 1));
    if (forward > 0) {
      p.z -= 0.040 * bowl * bowl * forward ** 5;
      p.y += 0.008 * bowl * across * across;
    }
    tint.copy(outer).lerp(inner, THREE.MathUtils.smoothstep(bowl * forward, 0.41, 0.69));
    colors.push(tint.r, tint.g, tint.b);
  });
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

function legGeometry(hind: boolean) {
  return loft([
    [0.088, 0, 0, 0],
    [0.072, 0.042, 0.046, hind ? 0.006 : -0.006],
    [0.040, 0.049, 0.055, hind ? 0.004 : -0.004],
    [0.005, 0.050, 0.056, 0],
    [-0.032, 0.048, 0.054, 0],
    [-0.071, 0.040, 0.043, hind ? 0.012 : 0.006],
    [-0.108, 0.033, 0.035, hind ? -0.010 : 0.001],
    [-0.135, 0.031, 0.036, hind ? -0.016 : -0.005],
    [-0.160, 0.027, 0.029, -0.003],
    [-0.184, 0.031, 0.033, 0.003],
    [-0.194, 0, 0, 0.004],
  ], 9);
}

function hoofGeometry() {
  return loft([
    [-0.157, 0, 0, 0], [-0.164, 0.030, 0.031, 0],
    [-0.177, 0.040, 0.045, 0.006], [-0.198, 0.045, 0.051, 0.012],
    [-0.210, 0.042, 0.047, 0.013], [-0.215, 0.032, 0.036, 0.012],
    [-0.216, 0, 0, 0.009],
  ], 16, (p, _row, _across, forward) => {
    // The two toes share a heel. Their central groove deepens towards the toe tips.
    const split = Math.max(0, forward) * bell(p.x, 0.012);
    p.z -= 0.017 * split;
    p.y -= 0.005 * split * bell(p.y + 0.176, 0.013);
  });
}

function group(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) {
  const pivot = new THREE.Group();
  pivot.name = name;
  pivot.position.set(x, y, z);
  parent.add(pivot);
  return pivot;
}

export class SheepMesh {
  readonly root = new THREE.Group();
  readonly bodyGroup = group(this.root, 'bodyGroup');
  readonly woolGroup = group(this.bodyGroup, 'woolGroup', 0, 0.335, -0.04);
  readonly headGroup = group(this.bodyGroup, 'headGroup', 0, 0.385, 0.134);
  readonly leftEarPivot = group(this.headGroup, 'leftEarPivot', 0.116, 0.169, 0.104);
  readonly rightEarPivot = group(this.headGroup, 'rightEarPivot', -0.116, 0.169, 0.104);
  readonly legPivots: THREE.Group[] = []; // FL, FR, BL, BR (sheep faces +Z)
  readonly tailPivot = group(this.bodyGroup, 'tailPivot', 0, 0.374, -0.293);
  readonly hitMeshes: THREE.Object3D[] = [];
  readonly groundShadow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly eyes: { bead: THREE.Group; smile: THREE.Mesh; cheek: THREE.Mesh }[] = [];
  private readonly furLength = { value: 0.008 };
  private readonly sheen = { value: 0.055 };
  private readonly rubLocal = { value: new THREE.Vector3(0, 0.2, 0) };
  private readonly rubState = { value: new THREE.Vector2(0, 0) };
  private readonly rubTargetLocal = new THREE.Vector3(0, 0.2, 0);
  private readonly tintUniforms: WoolTintUniforms = {
    tipColor: { value: new THREE.Color(0xfaf5ea) },
    tipMix: { value: 0 },
    sheenTint: { value: new THREE.Color(0xfff0d0) },
    glowStrength: { value: 0 },
  };
  private readonly fleeceMaterial: THREE.MeshStandardMaterial;
  private readonly shellMaterial: THREE.MeshStandardMaterial;
  private readonly baseWoolColor = new THREE.Color(0xfaf5ea);
  private readonly targetWoolColor = new THREE.Color(0xfaf5ea);
  private readonly coreDarken = new THREE.Color(0.84, 0.78, 0.71);
  private readonly ornamentGroups: Record<Exclude<SheepOrnament, 'none'>, THREE.Group>;
  private readonly baseScale: number;
  private breedScaleBias = 1;
  private breedFluffBoost = 1;
  private lifeStage: SheepMeshLifeStage = 'adult';
  private growthProgress = 1;
  private currentOrnament: SheepOrnament = 'none';
  private ornamentMix = 0;
  private rubTargetStrength = 0;
  private readonly random: () => number;
  private readonly phase: number;
  private interactionLieDown = 0;
  private blinkIn: number;
  private happy = 0;
  private sleepy = 0;
  private surprise = 0;
  private growth = 0;

  constructor(appearance: SheepAppearance = {}) {
    this.random = seededRandom(appearance.seed ?? Math.random() * 4294967296);
    this.phase = this.random() * tau;
    this.blinkIn = 2.4 + 2.8 * this.random();
    this.root.name = 'Sheep';
    this.baseScale = appearance.scale ?? 0.94 + this.random() * 0.12;
    this.baseWoolColor.set(appearance.woolColor ?? 0xfaf5ea);
    this.targetWoolColor.copy(this.baseWoolColor);
    const fleece = felt(
      this.baseWoolColor,
      true,
      this.sheen,
      this.rubLocal,
      this.rubState,
      this.tintUniforms,
    );
    fleece.vertexColors = true;
    this.fleeceMaterial = fleece;
    const shellColor = this.baseWoolColor.clone();
    fleece.color.copy(this.baseWoolColor).multiply(this.coreDarken);
    const suede = felt(appearance.faceColor ?? 0x5a4f49, false, { value: 0.078 });
    const hoof = felt(0x3a302c, false, { value: 0.032 });
    hoof.roughness = 0.62;
    const pink = felt(0xefadb3, false, { value: 0.042 });
    const blush = new THREE.MeshStandardMaterial({ color: 0xde9d9d, roughness: 1, transparent: true, opacity: 0, depthWrite: false });
    const obsidian = new THREE.MeshPhysicalMaterial({
      color: 0x1b1414,
      roughness: 0.07,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.65,
    });
    const smileMat = new THREE.MeshStandardMaterial({ color: 0x2a2220, roughness: 0.55 });
    const glint = new THREE.MeshBasicMaterial({ color: 0xfffaf1 });
    const glintSub = new THREE.MeshBasicMaterial({ color: 0xdbeeff, transparent: true, opacity: 0.78 });
    const small = new THREE.SphereGeometry(1, 14, 10);
    const bead = new THREE.SphereGeometry(1, 8, 6);
    const part = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material,
      x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, hit = true) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(sx, sy, sz);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      this.geometries.add(geometry);
      this.materials.add(material);
      if (hit) this.hitMeshes.push(mesh);
      return mesh;
    };
    const fleeceGeo = fleeceGeometry(this.random);
    const trunk = part(this.woolGroup, fleeceGeo, fleece, 0, 0, 0);
    // 贴身短绒内芯：固定包覆四肢根部、脖颈与尾根，确保剪毛后（growth -> 0）绝不露缝穿帮。
    const innerGeo = new THREE.SphereGeometry(1, 18, 14);
    const innerColors = new Float32Array(innerGeo.attributes.position.count * 3);
    innerColors.fill(1);
    innerGeo.setAttribute('color', new THREE.BufferAttribute(innerColors, 3));
    part(this.bodyGroup, innerGeo, fleece, 0, 0.312, -0.034, 0.162, 0.142, 0.236, false);
    const tail = fleeceGeometry(this.random, 8, 2);
    const pom = part(this.tailPivot, tail, fleece, 0, 0.018, -0.051, 0.33, 0.36, 0.25);
    const face = felt(suede.color, false, { value: 0.078 });
    face.vertexColors = true;
    part(this.headGroup, headGeometry(), face, 0, 0, 0);
    const nose = loft([
      [0.114, 0, 0, 0.267], [0.111, 0.018, 0.008, 0.268],
      [0.105, 0.025, 0.012, 0.269], [0.099, 0.021, 0.012, 0.270],
      [0.093, 0.012, 0.008, 0.271], [0.090, 0, 0, 0.271],
    ], 12);
    part(this.headGroup, nose, pink, 0, 0, 0);
    const hairstyle = appearance.hairstyle ?? HAIRSTYLES[Math.floor(this.random() * HAIRSTYLES.length)];
    const forelock = part(this.headGroup, forelockGeometry(hairstyle, this.random), fleece, 0, 0.232, 0.157);
    const shells = fleeceShells(
      [trunk, forelock, pom],
      shellColor,
      this.furLength,
      this.rubLocal,
      this.rubState,
      this.tintUniforms,
    );
    this.shellMaterial = shells.material;
    this.bodyGroup.add(shells);
    this.geometries.add(shells.geometry);
    this.materials.add(shells.material);
    this.ornamentGroups = this.createOrnaments(small, bead);
    const earSuede = felt(0xffffff, false, { value: 0.078 });
    earSuede.vertexColors = true;
    const leaf = earGeometry(suede.color, pink.color);
    const arc = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-0.027, -0.008, 0), new THREE.Vector3(0, 0.032, 0.009),
      new THREE.Vector3(0.027, -0.008, 0)), 8, 0.0048, 5, false);
    for (const side of [1, -1]) {
      const ear = side === 1 ? this.leftEarPivot : this.rightEarPivot;
      ear.rotation.z = side * 0.98;
      part(ear, leaf, earSuede, 0, 0, 0);
      const socket = group(this.headGroup, 'eye', side * 0.080, 0.155, 0.226);
      socket.rotation.y = side * 0.53;
      socket.rotation.x = -0.20;
      const eye = group(socket, 'bead');
      part(eye, small, obsidian, 0, 0, 0, 0.025, 0.030, 0.017, false);
      part(eye, bead, glint, -0.008, 0.010, 0.0145, 0.0074, 0.0074, 0.004, false);
      part(eye, bead, glintSub, 0.007, -0.0055, 0.016, 0.0038, 0.0038, 0.0022, false);
      const smile = part(socket, arc, smileMat, 0, 0, 0.009, 1, 1, 1, false);
      const cheek = part(socket, small, blush, side * 0.008, -0.037, 0.018, 0.026, 0.012, 0.007, false);
      smile.visible = cheek.visible = false;
      this.eyes.push({ bead: eye, smile, cheek });
    }
    const toes = hoofGeometry();
    for (const front of [true, false]) {
      const limb = legGeometry(!front);
      for (const side of [1, -1]) {
        const leg = group(this.bodyGroup, (front ? 'F' : 'B') + (side > 0 ? 'L' : 'R'),
          side * 0.116, 0.216, front ? 0.110 : -0.178);
        this.legPivots.push(leg);
        part(leg, limb, suede, 0, 0, 0);
        part(leg, toes, hoof, 0, 0, 0);
      }
    }
    const shadowMaterial = new THREE.ShaderMaterial({
      uniforms: { opacity: { value: 0.24 }, tint: { value: new THREE.Color(0x495044) } },
      vertexShader: `varying vec2 disc;
        void main(){disc=uv*2.0-1.0; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `varying vec2 disc; uniform vec3 tint; uniform float opacity;
        void main(){
          float falloff=1.0-smoothstep(0.0,1.0,dot(disc,disc));
          gl_FragColor=vec4(tint,opacity*falloff*falloff);
        }`,
      transparent: true, depthWrite: false,
    });
    this.groundShadow = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.92), shadowMaterial);
    this.groundShadow.name = 'groundShadow';
    this.groundShadow.rotation.x = -Math.PI / 2;
    this.groundShadow.position.y = 0.018;
    this.root.add(this.groundShadow);
    this.materials.add(shadowMaterial);
    this.geometries.add(this.groundShadow.geometry);
    this.lifeStage = appearance.lifeStage ?? 'adult';
    this.growthProgress = clamp(appearance.growthProgress ?? (this.lifeStage === 'adult' ? 1 : 0), 0, 1);
    if (appearance.breedVisual) {
      this.applyBreedVisual(appearance.breedVisual, appearance.tintProgress ?? (this.lifeStage === 'adult' ? 1 : 0));
    } else {
      this.refreshBodyProportions();
    }
    this.setWoolGrowth(appearance.initialWoolGrowth ?? 0.55);
  }

  /** 构建低面数软陶微饰（小雏菊 / 落樱花瓣 / 露珠），默认隐藏，按品种与渐染进度显现。 */
  private createOrnaments(
    small: THREE.SphereGeometry,
    bead: THREE.SphereGeometry,
  ): Record<Exclude<SheepOrnament, 'none'>, THREE.Group> {
    const petalGeo = new THREE.SphereGeometry(1, 8, 6);
    this.geometries.add(petalGeo);

    // 1) 小雏菊绒羊：头顶侧边 2 朵鹅黄蕊白瓣迷你雏菊
    const daisyGroup = new THREE.Group();
    daisyGroup.name = 'OrnamentDaisy';
    daisyGroup.visible = false;
    const daisyWhite = new THREE.MeshStandardMaterial({ color: 0xfffcf4, roughness: 0.78 });
    const daisyGold = new THREE.MeshStandardMaterial({ color: 0xf4c542, roughness: 0.72 });
    this.materials.add(daisyWhite);
    this.materials.add(daisyGold);
    const daisySpots: Array<[number, number, number, number, number, number]> = [
      [0.068, 0.278, 0.165, -0.35, 0.35, 1.0],
      [-0.056, 0.268, 0.188, -0.25, -0.45, 0.78],
    ];
    for (const [x, y, z, rx, rz, s] of daisySpots) {
      const flower = new THREE.Group();
      flower.position.set(x, y, z);
      flower.rotation.set(rx, 0, rz);
      flower.scale.setScalar(s);
      const center = new THREE.Mesh(bead, daisyGold);
      center.scale.set(0.014, 0.009, 0.014);
      flower.add(center);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * tau;
        const p = new THREE.Mesh(petalGeo, daisyWhite);
        p.position.set(Math.cos(a) * 0.020, -0.002, Math.sin(a) * 0.020);
        p.rotation.y = -a;
        p.scale.set(0.013, 0.0045, 0.0075);
        flower.add(p);
      }
      daisyGroup.add(flower);
    }
    this.headGroup.add(daisyGroup);

    // 2) 落樱粉绒羊：刘海与耳畔轻沾 2 片柔粉微卷花瓣
    const sakuraGroup = new THREE.Group();
    sakuraGroup.name = 'OrnamentSakura';
    sakuraGroup.visible = false;
    const sakuraPink = new THREE.MeshStandardMaterial({ color: 0xf8b9cc, roughness: 0.76 });
    const sakuraLight = new THREE.MeshStandardMaterial({ color: 0xffd7e3, roughness: 0.74 });
    this.materials.add(sakuraPink);
    this.materials.add(sakuraLight);
    const petalSpots: Array<[number, number, number, number, number, number, THREE.Material]> = [
      [0.048, 0.285, 0.168, 0.38, 0.55, -0.32, sakuraPink],
      [-0.064, 0.266, 0.152, 0.52, -0.48, 0.44, sakuraLight],
    ];
    for (const [x, y, z, rx, ry, rz, mat] of petalSpots) {
      const petal = new THREE.Mesh(petalGeo, mat);
      petal.position.set(x, y, z);
      petal.rotation.set(rx, ry, rz);
      petal.scale.set(0.024, 0.0055, 0.016);
      sakuraGroup.add(petal);
    }
    this.headGroup.add(sakuraGroup);

    // 3) 溪畔水波羊 / 朝露蜜桃羊：毛尖 3 颗清漆微光小水珠
    const dropletGroup = new THREE.Group();
    dropletGroup.name = 'OrnamentDroplet';
    dropletGroup.visible = false;
    const dewMat = new THREE.MeshPhysicalMaterial({
      color: 0xdff5ff,
      roughness: 0.06,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.8,
    });
    this.materials.add(dewMat);
    const dewSpots: Array<[number, number, number, number]> = [
      [0.052, 0.282, 0.174, 0.011],
      [-0.045, 0.274, 0.184, 0.009],
      [0.012, 0.295, 0.145, 0.008],
    ];
    for (const [x, y, z, r] of dewSpots) {
      const drop = new THREE.Mesh(small, dewMat);
      drop.position.set(x, y, z);
      drop.scale.set(r, r * 1.15, r);
      dropletGroup.add(drop);
    }
    this.headGroup.add(dropletGroup);

    return {
      daisy: daisyGroup,
      sakura: sakuraGroup,
      droplet: dropletGroup,
    };
  }

  /** 应用品种外观与渐染进度（0 = 奶白底色，1 = 完整品种色泽与微饰），零重建 Mesh。 */
  applyBreedVisual(visual: SheepBreedVisual, tintProgress: number): void {
    const mix = clamp(tintProgress, 0, 1);
    this.breedScaleBias = visual.scaleBias ?? 1;
    this.breedFluffBoost = visual.fluffBoost ?? 1;

    this.targetWoolColor.setHex(visual.woolColor);
    const blendedWool = this.baseWoolColor.clone().lerp(this.targetWoolColor, mix);
    this.shellMaterial.color.copy(blendedWool);
    this.fleeceMaterial.color.copy(blendedWool).multiply(this.coreDarken);

    this.tintUniforms.tipColor.value.setHex(visual.tipColor);
    this.tintUniforms.tipMix.value = mix;
    this.tintUniforms.sheenTint.value.setHex(visual.sheenTint ?? 0xfff0d0);
    this.tintUniforms.glowStrength.value = (visual.emissiveGlow ?? 0) * mix;

    this.currentOrnament = visual.ornament ?? 'none';
    this.ornamentMix = mix;
    this.refreshOrnaments();
    this.refreshBodyProportions();
    this.setWoolGrowth(this.growth);
  }

  /** 设置幼年/成年形态与成长进度：幼年圆滚滚小体型、大头萌感与短软绒毛。 */
  setLifeStage(stage: SheepMeshLifeStage, growthProgress: number): void {
    this.lifeStage = stage;
    this.growthProgress = clamp(growthProgress, 0, 1);
    this.refreshBodyProportions();
    this.refreshOrnaments();
    this.setWoolGrowth(this.growth);
  }

  private refreshBodyProportions(): void {
    const isLamb = this.lifeStage === 'lamb';
    const growT = isLamb ? this.growthProgress : 1;
    const stageScale = isLamb ? THREE.MathUtils.lerp(0.64, 0.94, growT) : 1;
    const bias = THREE.MathUtils.lerp(1, this.breedScaleBias, growT);
    this.root.scale.setScalar(this.baseScale * stageScale * bias);

    const headRatio = isLamb ? THREE.MathUtils.lerp(1.18, 1.02, growT) : 1;
    this.headGroup.scale.setScalar(headRatio);
  }

  private refreshOrnaments(): void {
    const active = this.currentOrnament;
    const appear = THREE.MathUtils.smoothstep(this.ornamentMix, 0.38, 0.95);
    const show = active !== 'none' && appear > 0.02;
    for (const key of ['daisy', 'sakura', 'droplet'] as const) {
      const grp = this.ornamentGroups[key];
      const visible = show && key === active;
      grp.visible = visible;
      if (visible) grp.scale.setScalar(0.45 + 0.55 * appear);
    }
  }

  setWoolGrowth(growth: number) {
    this.growth = clamp(growth, 0, 1);
    const isLamb = this.lifeStage === 'lamb';
    const furStageMul = isLamb ? THREE.MathUtils.lerp(0.58, 0.94, this.growthProgress) : 1;
    const fluff = THREE.MathUtils.lerp(1, this.breedFluffBoost, isLamb ? this.growthProgress : 1);
    this.furLength.value = (0.008 + 0.024 * this.growth) * furStageMul * fluff;
    this.woolGroup.scale.setScalar((0.85 + 0.41 * this.growth) * (0.94 + 0.06 * fluff));
    this.tailPivot.position.z = THREE.MathUtils.lerp(-0.258, -0.322, this.growth);
    this.sheen.value = 0.065 + 0.045 * this.growth;
  }

  getWoolGrowth() { return this.growth; }

  /** 设置撸毛时的世界空间命中点，驱动羊背局部毛团压陷与周围蓬松微颤。 */
  setRubPointWorld(worldPoint: THREE.Vector3 | null, strength: number): void {
    if (worldPoint) {
      this.woolGroup.updateWorldMatrix(true, false);
      this.rubTargetLocal.copy(worldPoint);
      this.woolGroup.worldToLocal(this.rubTargetLocal);
    }
    this.rubTargetStrength = clamp(strength, 0, 1);
  }

  /** Retain the wake-up blend while pointer poses own the rest of the rig. */
  setInteractionLieDown(lieDown: number): void {
    this.interactionLieDown = lieDown;
  }

  applyPose(pose: SheepPoseInput) {
    const t = pose.elapsed, cycle = pose.walkCycle, speed = clamp(pose.walkSpeed, 0, 1.4);
    const lift = Math.max(0, pose.liftHeight), kick = clamp(pose.inAirKick, 0, 1);
    const stretch = clamp(pose.squashY, 0.35, 2.5), width = 1 / Math.sqrt(stretch);
    const lie = clamp(pose.lieDown ?? this.interactionLieDown, 0, 1);
    const groundContact = clamp(1 - lift * 6, 0, 1) * (1 - lie);
    const stepBob = Math.abs(Math.sin(cycle)) * 0.015 * speed * groundContact;
    if (lie > 0.001) {
      const breathe = Math.sin(t * 2.1 + this.phase) * 0.016 * lie;
      const bodyWidth = width * (1 + 0.045 * lie + breathe * 0.6);
      this.bodyGroup.scale.set(bodyWidth, stretch * (1 - 0.06 * lie - breathe * 0.4), bodyWidth);
      this.bodyGroup.position.y = lift + stepBob - 0.118 * lie + breathe;
    } else {
      this.bodyGroup.scale.set(width, stretch, width);
      this.bodyGroup.position.y = lift + stepBob;
    }
    // 扎实踩地的轻微重心左右摇摆与前后微倾，消除贴地漂浮感。
    this.bodyGroup.rotation.z = Math.sin(cycle) * 0.042 * speed * groundContact;
    this.bodyGroup.rotation.x = Math.sin(2 * cycle - 0.4) * 0.020 * speed * groundContact;
    // The neck reaches out of the chest as the muzzle approaches the grass.
    const reach = THREE.MathUtils.smoothstep(pose.headPitch, 0.15, 1.55);
    this.headGroup.position.set(0, 0.385 - 0.091 * reach, 0.134 + 0.048 * reach);
    this.headGroup.rotation.set(pose.headPitch + Math.sin(2 * cycle) * speed * 0.04,
      pose.headYaw, pose.headRoll, 'YXZ');
    for (let i = 0; i < 4; i++) {
      const diagonal = i === 0 || i === 3 ? 0 : Math.PI;
      const hindLag = i >= 2 ? -0.26 : 0;
      const legPhase = cycle + diagonal + hindLag;
      const swing = Math.sin(legPhase);
      const liftPhase = Math.max(0, Math.cos(legPhase));
      const stride = swing * speed * 0.60
        + kick * (0.18 + 0.40 * Math.sin(t * 11 + i * 1.9 + this.phase))
        + (i < 2 ? 0.35 : -0.30) * Math.min(lift * 3, 1);
      const stepLift = liftPhase * 0.026 * Math.min(speed, 1.15) * groundContact;
      this.legPivots[i].position.y = 0.216 + stepLift;
      this.legPivots[i].rotation.x = lie > 0.001
        ? THREE.MathUtils.lerp(stride, i < 2 ? -1.15 : 1.10, lie)
        : stride;
    }
    const flutter = 0.085 * speed * Math.sin(2 * cycle - 0.65)
      + (0.22 * pose.earBounce + 0.10 * kick) * Math.sin(t * 13 + this.phase);
    this.leftEarPivot.rotation.z = 0.98 + flutter - 0.13 * pose.headRoll;
    this.rightEarPivot.rotation.z = -0.98 - flutter - 0.13 * pose.headRoll;
    this.tailPivot.rotation.y = Math.sin(t * 9 + this.phase) * (0.16 * speed + 0.42 * pose.tailWag);
    const tremble = clamp(pose.woolTremble ?? 0, 0, 1);
    this.woolGroup.rotation.z = 0.068 * tremble * Math.sin(t * 28 + this.phase);
    this.woolGroup.rotation.x = 0.036 * tremble * Math.cos(t * 23 + this.phase);
    this.woolGroup.position.y = 0.335 + 0.011 * tremble * Math.sin(t * 26 + this.phase);

    const fade = 1 / (1 + 1.7 * lift);
    this.groundShadow.material.uniforms.opacity.value = 0.24 * fade;
    this.groundShadow.scale.setScalar((0.73 + 0.27 * fade) * (1 + 0.12 * lie));
    this.groundShadow.position.set(0.055 * (1 - fade), 0.018, -0.027 * (1 - fade));

    const dt = Math.max(0, pose.dt), ease = 1 - Math.exp(-15 * dt);
    const rubEase = 1 - Math.exp(-18 * dt);
    this.rubLocal.value.lerp(this.rubTargetLocal, rubEase);
    this.rubState.value.x += (this.rubTargetStrength - this.rubState.value.x) * rubEase;
    this.rubState.value.y = t;
    this.rubTargetStrength = Math.max(0, this.rubTargetStrength - dt * 2.8);
    this.happy += (Number(pose.expression === 'happy') - this.happy) * ease;
    this.sleepy += (Number(pose.expression === 'sleepy') - this.sleepy) * ease;
    this.surprise += (Number(pose.expression === 'surprised') - this.surprise) * ease;
    this.blinkIn -= dt;
    if (this.blinkIn <= -0.16) this.blinkIn = 2.4 + this.random() * 2.8 - 0.16;
    const blink = this.blinkIn < 0 ? Math.sin(-this.blinkIn * Math.PI / 0.16) : 0;
    const closure = this.happy + 0.90 * this.sleepy;
    for (const eye of this.eyes) {
      eye.bead.visible = closure < 0.98;
      eye.bead.scale.set(1 + 0.13 * this.surprise,
        (1 - closure) * (1 - 0.97 * blink) * (1 + 0.23 * this.surprise), 1 - closure * 0.55);
      eye.smile.visible = closure > 0.015;
      eye.smile.scale.set(closure, this.happy + 0.30 * this.sleepy, closure);
      eye.cheek.visible = this.happy > 0.015;
      (eye.cheek.material as THREE.MeshStandardMaterial).opacity = 0.62 * this.happy;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.root.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.hitMeshes.length = 0;
  }
}
