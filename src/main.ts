/// <reference types="vite/client" />

import './style.css';
import * as THREE from 'three';
import { Engine } from './core/engine';
import { PastureCamera } from './core/camera';
import { PastureDiorama } from './world/diorama';
import { PastureProps } from './world/props';
import { WindTrails } from './world/windTrails';
import { SheepFlock } from './entities/sheepAI';
import { setSheepSunDirection } from './entities/sheepMesh';
import { WoolBallSystem } from './entities/woolBall';
import { PasturePointerController } from './interaction/pointer';
import { SheepToolbar } from './ui/sheepToolbar';
import { TransientWoolHud } from './ui/transientHud';

// 阶段 1 光影升级：后期管线在末尾统一做 ACESFilmic 色调映射，
// 以下线性 HDR 颜色是目标屏幕色经 ACES 逆补偿后的值，确保纸色背景与
// 沙盘羽化边缘经过色调映射后仍精确回到 #F7F4EC，不会出现接缝或色偏。
const PAPER_LINEAR = new THREE.Vector3(2.7781, 2.1842, 1.2473);
const SUN_POSITION = new THREE.Vector3(-13, 8.5, 6.5);
const SUN_DIRECTION = SUN_POSITION.clone().normalize();
const SKY_COOL_LINEAR = new THREE.Vector3(1.4634, 1.7968, 2.2423);
const SKY_WARM_LINEAR = new THREE.Vector3(1.8756, 1.1884, 0.5486);

function linearColor(v: THREE.Vector3): THREE.Color {
  return new THREE.Color().setRGB(v.x, v.y, v.z);
}

/** 程序化暖天光环境（IBL）：淡蓝天顶 + 米白地平线 + 暖绿地表 + 柔和太阳高光。 */
function createEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const geometry = new THREE.SphereGeometry(1, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSky: { value: new THREE.Color(0xb2d4f0) },
      uHorizon: { value: new THREE.Color(0xeee5d6) },
      uGround: { value: new THREE.Color(0x4c6838) },
      uSunDir: { value: SUN_DIRECTION },
      uSun: { value: new THREE.Color(0xffd6a5) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSky, uHorizon, uGround, uSun, uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(uHorizon, uSky, smoothstep(0.0, 0.75, d.y));
        col = mix(uGround, col, smoothstep(-0.5, 0.06, d.y));
        float sun = pow(max(dot(d, uSunDir), 0.0), 42.0);
        col += uSun * sun * 2.4;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.04);
  pmrem.dispose();
  geometry.dispose();
  material.dispose();
  return target;
}

/** 柔和暖天光渐变穹顶：中心锚定纸色，底部微微泛暖，与沙盘羽化边缘无缝衔接。 */
function createSkyDome(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uSunDir: { value: SUN_DIRECTION },
      uPaper: { value: PAPER_LINEAR },
      uCool: { value: SKY_COOL_LINEAR },
      uWarm: { value: SKY_WARM_LINEAR },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uPaper, uCool, uWarm, uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = uPaper;
        col = mix(col, uCool, smoothstep(0.28, 0.78, d.y) * 0.7);
        col = mix(col, uWarm, smoothstep(0.45, 0.88, -d.y) * 0.4);
        float halo = pow(max(dot(d, uSunDir), 0.0), 12.0) * smoothstep(0.0, 0.2, d.y);
        col += vec3(0.18, 0.09, 0.025) * halo;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), material);
  dome.name = 'Warm sky dome';
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  return dome;
}

/** 极淡斜射暖阳光晕层：顺太阳方向轻洒在牧场上空，边缘与掠射角自动柔隐、不挡暖米白纸面。 */
function createSunbeams(timeUniform: { value: number }): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Warm sunbeams';
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(0xffe7bd) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vViewFade;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
        vec3 viewDir = normalize(cameraPosition - worldPos.xyz);
        // Grazing angles fade out cleanly so beam cards never show hard edges while orbiting.
        vViewFade = smoothstep(0.16, 0.72, abs(dot(worldNormal, viewDir)));
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vViewFade;
      void main() {
        float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
        across = smoothstep(0.0, 1.0, across);
        across *= across;
        float vertical = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.35, vUv.y);
        float streak = 0.72 + 0.28 * sin(vUv.x * 16.0 + uTime * 0.22);
        float breath = 0.84 + 0.16 * sin(uTime * 0.42 + vUv.x * 3.1);
        float alpha = across * vertical * streak * breath * vViewFade * 0.052;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });

  // Align shaft Y-axis with SUN_DIRECTION so rays slant naturally from the sun into the meadow.
  const shaftQuat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    SUN_DIRECTION,
  );
  const geometry = new THREE.PlaneGeometry(4.8, 10.5);
  const placements: Array<[number, number, number, number]> = [
    [-2.4, 3.3, -1.2, 0.15],
    [1.6, 3.5, 0.4, 0.95],
    [-0.4, 3.1, 2.1, -0.65],
  ];
  for (const [x, y, z, spin] of placements) {
    const shaft = new THREE.Mesh(geometry, material);
    shaft.position.set(x, y, z);
    shaft.quaternion.copy(shaftQuat);
    shaft.rotateY(spin);
    shaft.userData.skipAO = true;
    shaft.renderOrder = 2;
    group.add(shaft);
  }
  return group;
}

/** 极淡阳光光尘 / 花粉微粒：纯 GPU 缓慢漂浮，不写深度并自动跳过 GTAO。 */
function createSunMotes(timeUniform: { value: number }): THREE.Points {
  const count = 110;
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3);
  let state = 0x91e10da5;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = Math.sqrt(rand()) * 7.8;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = 0.35 + rand() * 2.4;
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.82;
    seeds[i * 3] = rand() * Math.PI * 2;
    seeds[i * 3 + 1] = 0.55 + rand() * 0.9;
    seeds[i * 3 + 2] = 0.65 + rand() * 0.85;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: { uTime: timeUniform },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      varying float vAlpha;
      void main() {
        float t = uTime * 0.38 * aSeed.y + aSeed.x;
        vec3 p = position;
        p.x += sin(t) * 0.42 + cos(t * 0.43) * 0.18;
        p.y += sin(t * 0.72 + aSeed.x) * 0.18;
        p.z += cos(t * 0.86) * 0.32;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((24.0 * aSeed.z) / max(1.0, -mv.z), 1.8, 7.5);
        vAlpha = (0.24 + 0.24 * sin(t * 1.45)) * smoothstep(26.0, 6.0, -mv.z);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      void main() {
        vec2 d = gl_PointCoord - vec2(0.5);
        float r2 = dot(d, d);
        if (r2 > 0.25) discard;
        float glow = exp(-r2 * 14.0);
        gl_FragColor = vec4(vec3(1.0, 0.96, 0.82), glow * vAlpha);
      }
    `,
  });
  const motes = new THREE.Points(geometry, material);
  motes.name = 'Sunlight pollen motes';
  motes.userData.skipAO = true;
  motes.frustumCulled = false;
  return motes;
}

interface SheepDebug {
  setPowerSave(enabled: boolean): void;
  isPowerSave(): boolean;
  isPaused(): boolean;
  setPostProcessing(enabled: boolean): void;
  isPostProcessing(): boolean;
  resetView(): void;
  setAllWoolGrowth(growth: number): void;
  getWoolCount(): number;
  spawnWoolBurst(): void;
}

declare global {
  interface Window {
    __sheepDebug?: SheepDebug;
  }
}

const app = document.getElementById('app');
if (!app) {
  throw new Error('缺少 #app 容器');
}

const engine = new Engine({ container: app });
let pointerController: PasturePointerController | null = null;
const pastureCamera = new PastureCamera({
  domElement: engine.domElement,
  aspect: Math.max(1, app.clientWidth) / Math.max(1, app.clientHeight),
  defaultDistance: 17.5,
  minDistance: 3.2,
  maxDistance: 28,
  minElevationDeg: 8,
  panBounds: { minX: -7, maxX: 7, minZ: -5.5, maxZ: 5.5 },
  canStartOrbit: (event) => pointerController?.canStartOrbit(event) ?? true,
});

// IBL 环境光：让所有 MeshStandardMaterial 获得暖天光 / 暖绿地的柔和反射与暗部色彩
const paperColor = linearColor(PAPER_LINEAR);
const environmentTarget = createEnvironment(engine.renderer);
engine.scene.environment = environmentTarget.texture;
engine.scene.environmentIntensity = 0.36;
engine.scene.background = paperColor;
engine.scene.fog = new THREE.FogExp2(paperColor, 0.011);
engine.scene.add(createSkyDome());
const motesTime = { value: 0 };
engine.scene.add(createSunMotes(motesTime));
engine.scene.add(createSunbeams(motesTime));

// 拉开主光与暗部反差：淡蓝天光 + 暖绿地面反射，强侧逆光勾勒草尖、树冠与羊毛边缘
const hemisphere = new THREE.HemisphereLight(0xc8dff5, 0x4c6838, 0.34);
engine.scene.add(hemisphere);

const sun = new THREE.DirectionalLight(0xffe0b2, 3.1);
// 压低仰角形成侧逆光；仍高于浮云，让浮云也能在草甸上投下柔和阴影
sun.position.copy(SUN_POSITION);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 50;
sun.shadow.camera.left = -16;
sun.shadow.camera.right = 16;
sun.shadow.camera.top = 14;
sun.shadow.camera.bottom = -14;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.022;
sun.shadow.radius = 2.8;
engine.scene.add(sun);
engine.scene.add(sun.target);

const diorama = new PastureDiorama({ paperColor, sunDirection: SUN_DIRECTION });
engine.scene.add(diorama.group);

const props = new PastureProps(diorama.field, environmentTarget.texture);
props.setSunDirection(sun.position);
diorama.setCloudShadows(props.getCloudShadows());
props.setWaterSplashHandler((x, z, strength) => diorama.addWaterRipple(x, z, strength));
engine.scene.add(props.group);

const windTrails = new WindTrails(diorama.field);
engine.scene.add(windTrails.group);

setSheepSunDirection(SUN_DIRECTION);
const flock = new SheepFlock(diorama.field, 7);
engine.scene.add(flock.group);
const grassContacts = flock.agents.slice(0, 12).map(() => ({
  x: 0, y: 0, z: 0, weight: 0, centerY: 0, yaw: 0, shake: false,
}));
const wadeCooldown = new Float32Array(grassContacts.length);
const lastSheepXZ = grassContacts.map(() => ({ x: 0, z: 0, ready: false }));
const sheepWorldPosition = new THREE.Vector3();

const woolHud = new TransientWoolHud(app);
const woolBalls = new WoolBallSystem({
  field: diorama.field,
  getTargetViewportPoint: () => woolHud.getTargetViewportPoint(),
  onArrive: (amount) => woolHud.onWoolArrived(amount),
});
engine.scene.add(woolBalls.group);

flock.setNaturalDropHandler((agent, origin) => {
  woolBalls.spawnNaturalDrop(origin, agent.woolColor);
});

const sheepToolbar = new SheepToolbar({
  container: app,
  onPet: (agent) => pointerController?.petAgent(agent),
  onShear: (agent) => {
    pointerController?.shearAgent(agent);
  },
});

pointerController = new PasturePointerController({
  domElement: engine.domElement,
  camera: pastureCamera.camera,
  field: diorama.field,
  flock,
  woolBalls,
  onSelectAgent: (agent) => sheepToolbar.show(agent),
  onSheepLand: (x, z, biome) => {
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.72);
    else props.addGrassImpulse(x, z, 1.15);
  },
  onGroundTap: (x, z, biome) => {
    if (biome === 'stream') diorama.addWaterRipple(x, z, 0.58);
    else props.addGrassImpulse(x, z, 0.85);
  },
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') sheepToolbar.hide();
});

engine.onResize((width, height) => pastureCamera.resize(width, height));
engine.onUpdate((dt, elapsed) => {
  motesTime.value = elapsed;
  pastureCamera.update(dt);
  diorama.update(dt, elapsed);
  flock.update(dt, elapsed);
  pointerController?.update(dt, elapsed);
  for (let i = 0; i < grassContacts.length; i++) {
    const agent = flock.agents[i];
    agent.mesh.bodyGroup.getWorldPosition(sheepWorldPosition);
    const { x, y, z } = sheepWorldPosition;
    const contact = grassContacts[i];
    contact.x = x;
    contact.y = y;
    contact.z = z;
    // Grass uses the hoof-level origin. Petals measure their contact band from the lower torso.
    contact.centerY = y + 0.20 * agent.mesh.bodyGroup.matrixWorld.elements[5];
    contact.yaw = agent.yaw;
    contact.shake = agent.state === 'hop' || agent.externalControl;
    contact.weight = THREE.MathUtils.clamp(1 - (y - diorama.field.getGroundHeight(x, z)) / 0.65, 0, 1);

    // 小羊涉水跨溪时轻轻荡出克制单圈水纹（仅迈步时触发，避免站立堆叠过多圈）
    const prev = lastSheepXZ[i];
    const moved = prev.ready ? Math.hypot(x - prev.x, z - prev.z) : 0;
    prev.x = x;
    prev.z = z;
    prev.ready = true;
    wadeCooldown[i] = Math.max(0, wadeCooldown[i] - dt);
    if (contact.weight > 0.72 && wadeCooldown[i] <= 0 && moved > 0.005
      && diorama.field.getStreamDistance(x, z) < diorama.field.streamHalfWidth * 0.92) {
      diorama.addWaterRipple(x, z, 0.42);
      wadeCooldown[i] = 0.85;
    }
  }
  props.setSheepPositions(grassContacts);
  props.update(dt, elapsed);
  diorama.setCloudShadows(props.getCloudShadows());
  windTrails.update(dt, elapsed);
  woolBalls.update(dt, elapsed, pastureCamera.camera);
  woolHud.update(dt);
  sheepToolbar.update(dt, pastureCamera.camera);
});
engine.start(pastureCamera.camera);

// 开发期控制台调试入口（0 HUD，不创建任何界面 DOM）
window.__sheepDebug = {
  setPowerSave: (enabled) => {
    engine.setPowerSave(enabled);
    props.setGrassDensityScale(enabled ? 0.55 : 1);
    windTrails.setPowerSave(enabled);
  },
  isPowerSave: () => engine.isPowerSave(),
  isPaused: () => engine.isPaused(),
  setPostProcessing: (enabled) => engine.setPostProcessing(enabled),
  isPostProcessing: () => engine.isPostProcessingEnabled(),
  resetView: () => pastureCamera.resetView(),
  setAllWoolGrowth: (growth) => flock.setAllWoolGrowth(growth),
  getWoolCount: () => woolHud.getCount(),
  spawnWoolBurst: () => {
    const first = flock.agents[0];
    if (!first) return;
    const origin = new THREE.Vector3(
      first.x,
      diorama.field.getGroundHeight(first.x, first.z) + 0.45,
      first.z,
    );
    woolBalls.spawnBurst(origin, 4, first.woolColor);
  },
};
