/**
 * [INPUT]: 依赖 three，依赖 ./input.js 的输入快照，依赖 core/math.js 的 clamp；
 *          target() 由 main 注入，返回 { position: Vector3, forward: Vector3 } 或 null(目标暂不可用)
 * [OUTPUT]: 对外提供 createChase(input, target, opts) → 相机模式 { enter, update, hint, available() }
 * [POS]: camera 的跟随机位，"骑海鸥"与"跟船"共用：机位在目标自身坐标系里定(身后 back、上方 up、侧边 side)，
 *        视点在目标前方 ahead、上方 lookUp；拖拽绕视点转，滚轮/捏合抬高或压低机位(lift)。
 *        机位与视点各自指数追随——海鸥贴得紧(stiff 5)，船稳一些(2.5)。目标一帧挪出 30m 视为瞬移，机位直接切
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * @param opts.back/up/side  机位在目标坐标系里的偏移(m)    @param opts.ahead/lookUp 视点在目标前方/上方(m)
 * @param opts.stiff         机位追随刚度                   @param opts.liftGain    滚轮抬升的倍率
 * @param opts.hint          操作提示 { desk, touch }
 */
export function createChase(input, target, {
  back = 6, up = 2, side = 0, ahead = 0, lookUp = 0, orbitStart = 0, stiff = 3, liftGain = 1, hint = { desk: '', touch: '' }
} = {}) {
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), camGoal = new THREE.Vector3(), lookGoal = new THREE.Vector3();
  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), last = new THREE.Vector3();
  let orbit = 0, lift = 0;

  return {
    hint,
    available: () => !!target(),
    enter(camera) {
      eye.copy(camera.position);
      const tg = target();
      look.copy(tg ? tg.position : camera.position);
      last.copy(look);
      orbit = orbitStart; lift = 0;
    },
    update(dt, t, camera) {
      const tg = target();
      const { look: d, zoom } = input.take();
      orbit -= d[0] * 0.006;
      lift = clamp(lift + d[1] * 0.02 - zoom * 0.4, -1.5, 8);
      if (!tg) return;

      fwd.copy(tg.forward);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
      fwd.normalize();
      right.crossVectors(fwd, UP).normalize();
      lookGoal.copy(tg.position).addScaledVector(fwd, ahead).addScaledVector(UP, lookUp);
      camGoal.copy(tg.position).addScaledVector(fwd, -back).addScaledVector(UP, up).addScaledVector(right, side);
      camGoal.sub(lookGoal).applyAxisAngle(UP, orbit).add(lookGoal);
      camGoal.y = Math.max(camGoal.y + lift * liftGain, 0.8);

      // 目标瞬移(船跑完一圈回到起点)就直接切过去，不要横扫半张地图
      const jumped = last.distanceToSquared(tg.position) > 900;
      last.copy(tg.position);
      eye.lerp(camGoal, jumped ? 1 : 1 - Math.exp(-dt * stiff));
      look.lerp(lookGoal, jumped ? 1 : 1 - Math.exp(-dt * 6));
      camera.position.copy(eye);
      camera.lookAt(look);
    }
  };
}
