/**
 * [INPUT]: 依赖 three，依赖 render/textures.js 的 SPRITE.glow，依赖 render/renderer.js 的 noReflect
 * [OUTPUT]: 对外提供 WARM、emissive(hex, gain)、glow(color, size, opacity)
 * [POS]: world 的灯具零件：HDR 自发光材质（数值 >1 交给泛光晕开）与加法混合光晕精灵（不入倒影，倒影里的灯由海面 glint 负责）。
 *        station / life / props 三处共用，保证全场灯光是同一种"暖"
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { SPRITE } from '../render/textures.js';
import { noReflect } from '../render/renderer.js';

export const WARM = new THREE.Color(0xffa64a);

export const emissive = (hex, gain) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(gain) });

export function glow(color, size, opacity) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: SPRITE.glow, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  s.scale.setScalar(size);
  return noReflect(s);
}
