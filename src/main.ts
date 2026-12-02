/// <reference types="vite/client" />

import './style.css';
import * as THREE from 'three';
import { Engine } from './core/engine';
import { PastureCamera } from './core/camera';

interface SheepDebug {
  setPowerSave(enabled: boolean): void;
  isPowerSave(): boolean;
  isPaused(): boolean;
  resetView(): void;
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
const pastureCamera = new PastureCamera({
  domElement: engine.domElement,
  aspect: Math.max(1, app.clientWidth) / Math.max(1, app.clientHeight),
});

// 柔和绘本风暖光照
const hemisphere = new THREE.HemisphereLight(0xfff4e2, 0xb9caa4, 1.3);
engine.scene.add(hemisphere);

const sun = new THREE.DirectionalLight(0xffe3bd, 2);
sun.position.set(-6, 11, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.near = 0.5;
sun.shadow.camera.far = 40;
sun.shadow.camera.left = -10;
sun.shadow.camera.right = 10;
sun.shadow.camera.top = 10;
sun.shadow.camera.bottom = -10;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 3;
engine.scene.add(sun);
engine.scene.add(sun.target);

// 占位草地沙盘：低矮圆润的嫩绿圆丘 + 错落的浅色鹅卵石/小树墩
const GRASS_RADIUS = 5;
const GRASS_HEIGHT = 0.6;

const grassGeometry = new THREE.SphereGeometry(GRASS_RADIUS, 64, 32);
grassGeometry.scale(1, GRASS_HEIGHT / GRASS_RADIUS, 1);
const grass = new THREE.Mesh(
  grassGeometry,
  new THREE.MeshStandardMaterial({ color: 0x9fd086, roughness: 0.95, metalness: 0 }),
);
grass.castShadow = true;
grass.receiveShadow = true;
engine.scene.add(grass);

function grassSurfaceY(x: number, z: number): number {
  const normalized = (x * x + z * z) / (GRASS_RADIUS * GRASS_RADIUS);
  return GRASS_HEIGHT * Math.sqrt(Math.max(0, 1 - normalized));
}

const pebbleGeometry = new THREE.IcosahedronGeometry(0.5, 1);
const pebbleMaterial = new THREE.MeshStandardMaterial({
  color: 0xf2ead9,
  roughness: 1,
  metalness: 0,
});
const pebbles: Array<[number, number, number]> = [
  [-2.4, 0.9, 0.62],
  [1.7, -1.6, 0.5],
  [3.1, 1.1, 0.42],
  [-0.8, -2.7, 0.55],
];
for (const [x, z, scale] of pebbles) {
  const pebble = new THREE.Mesh(pebbleGeometry, pebbleMaterial);
  pebble.position.set(x, grassSurfaceY(x, z) + scale * 0.3, z);
  pebble.scale.set(scale, scale * 0.7, scale);
  pebble.rotation.y = x + z;
  pebble.castShadow = true;
  pebble.receiveShadow = true;
  engine.scene.add(pebble);
}

const stumpGeometry = new THREE.CylinderGeometry(0.32, 0.4, 0.55, 14);
const stumpMaterial = new THREE.MeshStandardMaterial({
  color: 0xd8b892,
  roughness: 1,
  metalness: 0,
});
const stumps: Array<[number, number]> = [
  [-3.1, -1.2],
  [2.5, 2.4],
];
for (const [x, z] of stumps) {
  const stump = new THREE.Mesh(stumpGeometry, stumpMaterial);
  stump.position.set(x, grassSurfaceY(x, z) + 0.275, z);
  stump.castShadow = true;
  stump.receiveShadow = true;
  engine.scene.add(stump);
}

engine.onResize((width, height) => pastureCamera.resize(width, height));
engine.onUpdate((dt) => pastureCamera.update(dt));
engine.start(pastureCamera.camera);

// 开发期控制台调试入口（0 HUD，不创建任何界面 DOM）
window.__sheepDebug = {
  setPowerSave: (enabled) => engine.setPowerSave(enabled),
  isPowerSave: () => engine.isPowerSave(),
  isPaused: () => engine.isPaused(),
  resetView: () => pastureCamera.resetView(),
};
