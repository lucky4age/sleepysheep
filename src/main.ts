/// <reference types="vite/client" />

import './style.css';
import * as THREE from 'three';
import { Engine } from './core/engine';
import { PastureCamera } from './core/camera';
import { PastureDiorama } from './world/diorama';
import { PastureProps } from './world/props';
import { SheepFlock } from './entities/sheepAI';
import { WoolBallSystem } from './entities/woolBall';
import { PasturePointerController } from './interaction/pointer';
import { SheepToolbar } from './ui/sheepToolbar';
import { TransientWoolHud } from './ui/transientHud';

interface SheepDebug {
  setPowerSave(enabled: boolean): void;
  isPowerSave(): boolean;
  isPaused(): boolean;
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
  minDistance: 4.5,
  maxDistance: 28,
  panBounds: { minX: -7, maxX: 7, minZ: -5.5, maxZ: 5.5 },
  canStartOrbit: (event) => pointerController?.canStartOrbit(event) ?? true,
});

// 柔和绘本风暖光照
const hemisphere = new THREE.HemisphereLight(0xfff6e8, 0xa8c28c, 1.25);
engine.scene.add(hemisphere);

const sun = new THREE.DirectionalLight(0xffe7c4, 1.9);
// 高于浮云，让浮云也能在草甸上投下柔和阴影
sun.position.set(-7, 14, 9);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 40;
sun.shadow.camera.left = -13;
sun.shadow.camera.right = 13;
sun.shadow.camera.top = 11;
sun.shadow.camera.bottom = -11;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 3.5;
engine.scene.add(sun);
engine.scene.add(sun.target);

const diorama = new PastureDiorama();
engine.scene.add(diorama.group);

const props = new PastureProps(diorama.field);
engine.scene.add(props.group);

const flock = new SheepFlock(diorama.field, 7);
engine.scene.add(flock.group);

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
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') sheepToolbar.hide();
});

engine.onResize((width, height) => pastureCamera.resize(width, height));
engine.onUpdate((dt, elapsed) => {
  pastureCamera.update(dt);
  diorama.update(dt, elapsed);
  props.update(dt, elapsed);
  flock.update(dt, elapsed);
  pointerController?.update(dt, elapsed);
  woolBalls.update(dt, elapsed, pastureCamera.camera);
  woolHud.update(dt);
  sheepToolbar.update(dt, pastureCamera.camera);
});
engine.start(pastureCamera.camera);

// 开发期控制台调试入口（0 HUD，不创建任何界面 DOM）
window.__sheepDebug = {
  setPowerSave: (enabled) => engine.setPowerSave(enabled),
  isPowerSave: () => engine.isPowerSave(),
  isPaused: () => engine.isPaused(),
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
