/**
 * [INPUT]: 依赖 three，依赖 core/math.js 的 smoothstep/lerp；home 由 main 注入 { pos, look }
 * [OUTPUT]: 对外提供 createIntro(home, { onDone }) → 相机模式 { enter, update, done() }
 * [POS]: camera 的开场：从远海高处沿一道弧线滑到"家"的机位(7 秒，中段抬高 2.5m)，视线从岛的上空收到家的视点。
 *        结束时 onDone()，由 main 交给自由飞行；减少动效偏好下直接落到终点
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { smoothstep } from '../core/math.js';

const FROM = new THREE.Vector3(40, 22, 66), FROM_LOOK = new THREE.Vector3(0, 5, 0), SECONDS = 7;

export function createIntro(home, { onDone = () => {} } = {}) {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const look = new THREE.Vector3();
  let time = 0, finished = false;

  return {
    hint: { desk: '', touch: '' },
    enter(camera) { time = 0; finished = false; camera.position.copy(FROM); camera.lookAt(FROM_LOOK); },
    done: () => finished,
    update(dt, t, camera) {
      time += dt;
      const k = reduceMotion ? 1 : smoothstep(0, 1, time / SECONDS);
      camera.position.lerpVectors(FROM, home.pos, k);
      camera.position.y += Math.sin(k * Math.PI) * 2.5;
      look.lerpVectors(FROM_LOOK, home.look, k);
      camera.lookAt(look);
      if (k >= 1 && !finished) { finished = true; onDone(); }
    }
  };
}
