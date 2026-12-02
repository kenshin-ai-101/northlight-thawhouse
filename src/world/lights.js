/**
 * [INPUT]: 依赖 three，依赖 core/state.js 的 U.keyDir
 * [OUTPUT]: 对外提供 createLights(scene) → { hemi, moon, fill, auroraLight }
 * [POS]: world 的冷光骨架：半球天光打底、月光主灯投影、低角度雪面反光补侧、极光灯从北方染色。
 *        暖光不在这里——它们属于 station.js 的具体灯具；强度随天气的变化由 core/state.updateClimate 驱动
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { smallDevice } from '../render/renderer.js';
import { U } from '../core/state.js';

export function createLights(scene) {
  const hemi = new THREE.HemisphereLight(0x86a6e8, 0x53688c, 1.3);

  const moon = new THREE.DirectionalLight(0xbccfff, 1.9);
  moon.position.copy(U.keyDir.value).multiplyScalar(18);
  moon.castShadow = true;
  moon.shadow.mapSize.setScalar(smallDevice ? 1024 : 2048);
  Object.assign(moon.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 50 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.035;
  moon.shadow.radius = 4;

  const fill = new THREE.DirectionalLight(0xb9c6e8, 0.62);
  fill.position.set(12, 2.5, 3.5);

  const auroraLight = new THREE.DirectionalLight(0x4dffb0, 0.5);
  auroraLight.position.set(4, 7, -10);

  scene.add(hemi, moon, fill, auroraLight);
  return { hemi, moon, fill, auroraLight };
}
