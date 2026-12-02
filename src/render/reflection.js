/**
 * [INPUT]: 依赖 three，依赖 ./renderer.js 的 renderer/scene/camera/LAYER/smallDevice/pixelRatio/onResize
 * [OUTPUT]: 对外提供 reflection（rt.texture 给海面采样，matrix 把世界点投到倒影贴图，render() 每帧刷新）
 * [POS]: render 的镜像通道。把相机沿海平面 y=0 翻下去只画 LAYER.solid，并用斜近裁面切掉水下部分——
 *        于是灯塔、礁石、冰山真的"站"在水里，倒影随波纹扭动；天空不画，留透明让海面用解析天空补
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { renderer, scene, camera, LAYER, smallDevice, pixelRatio, onResize } from './renderer.js';

const scale = smallDevice ? 0.34 : 0.5;
const rt = new THREE.WebGLRenderTarget(4, 4, {
  type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter
});
const mirrorCam = new THREE.PerspectiveCamera();
mirrorCam.layers.set(LAYER.solid);
const matrix = new THREE.Matrix4();

const _rot = new THREE.Matrix4(), _look = new THREE.Vector3(), _plane = new THREE.Plane();
const _clip = new THREE.Vector4(), _q = new THREE.Vector4(), _clear = new THREE.Color();
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

function render() {
  camera.updateMatrixWorld();
  _rot.extractRotation(camera.matrixWorld);

  // 相机与视线都关于 y=0 翻转
  mirrorCam.position.copy(camera.position).setY(-camera.position.y);
  _look.set(0, 0, -1).applyMatrix4(_rot).add(camera.position);
  _look.y = -_look.y;
  mirrorCam.up.set(0, 1, 0).applyMatrix4(_rot);
  mirrorCam.up.y = -mirrorCam.up.y;
  mirrorCam.lookAt(_look);
  mirrorCam.far = camera.far;
  mirrorCam.updateMatrixWorld();
  mirrorCam.projectionMatrix.copy(camera.projectionMatrix);
  matrix.copy(BIAS).multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);

  // 斜近裁面（Lengyel）：把近平面掰到水面上，水下的东西不进倒影
  _plane.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(mirrorCam.matrixWorldInverse);
  _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
  const e = mirrorCam.projectionMatrix.elements;
  _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
  _clip.multiplyScalar(2 / _clip.dot(_q));
  e[2] = _clip.x; e[6] = _clip.y; e[10] = _clip.z + 1 - 0.003; e[14] = _clip.w;

  renderer.getClearColor(_clear);
  const alpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(scene, mirrorCam);
  renderer.setRenderTarget(null);
  renderer.setClearColor(_clear, alpha);
}

onResize((w, h) => rt.setSize(Math.max(2, Math.floor(w * pixelRatio * scale)), Math.max(2, Math.floor(h * pixelRatio * scale))));

export const reflection = { texture: rt.texture, matrix, render };
