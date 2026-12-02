/**
 * [INPUT]: 依赖 three 的 WebGLRenderer/Scene/PerspectiveCamera/FogExp2
 * [OUTPUT]: 对外提供 renderer、scene、camera、pixelRatio、smallDevice、LAYER、onResize(fn)、noReflect(obj)
 * [POS]: render 的根。持有唯一的 GL 上下文与图层约定：LAYER.overlay 上的东西（天空/海/雪/光束/光晕）不进入倒影
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';

export const smallDevice = Math.min(innerWidth, innerHeight) < 600;
export const pixelRatio = Math.min(devicePixelRatio || 1, smallDevice ? 1.4 : 1.5);

const canvas = document.querySelector('#scene');
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

export const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x226378, 0.006);

export const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.15, 900);

/* ------------------------------------------------------------------ */
/* 图层约定：0 = 实体（会被倒映），1 = 覆盖层（只在主视角出现）          */
/* ------------------------------------------------------------------ */
export const LAYER = { solid: 0, overlay: 1 };
camera.layers.enable(LAYER.overlay);

export function noReflect(obj) {
  obj.traverse(o => o.layers.set(LAYER.overlay));
  return obj;
}

/* ------------------------------------------------------------------ */
/* resize 总线：谁关心尺寸谁订阅                                        */
/* ------------------------------------------------------------------ */
const listeners = [];
export function onResize(fn) { listeners.push(fn); fn(innerWidth, innerHeight); }

addEventListener('resize', () => {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  for (const fn of listeners) fn(w, h);
});
camera.aspect = innerWidth / innerHeight;
camera.updateProjectionMatrix();
