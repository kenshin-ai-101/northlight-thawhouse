/**
 * [INPUT]: 依赖 three，依赖 ./input.js 的输入快照，依赖 ./collide.js 的 pushOut，依赖 core/math.js 的 damp/clamp；
 *          terrain 由 main 注入({ floorAt(x,z), solids })——camera 不直接依赖 world
 * [OUTPUT]: 对外提供 createFly(input, terrain) → 相机模式 { enter, update, hint, fx, glide(pos, look) }；
 *          以及 yawPitchOf / applyYawPitch / aim(工具，YXZ 欧拉，与 FPS 视角同构)
 * [POS]: camera 的"自由飞行"，也是默认模式：带惯性的六自由度飞行；拖拽松手后视角带着角速度滑行一会儿；
 *        glide() 让相机自己滑到某处(双击、回家、点窗)；离地留 0.6m，撞不进小屋与冰山，活动半径 150m、顶高 70m。
 *        fx 给 director 两个量：bank(转弯侧倾) 与 speed(视场角随速度张开)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { damp, clamp } from '../core/math.js';
import { pushOut } from './collide.js';

const SPEED = 7, BOOST = 3.2, LOOK = 0.0032, ROOM = 150, CEIL = 70;

export function yawPitchOf(camera) {
  const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
  return [e.y, e.x];
}
export function applyYawPitch(camera, yaw, pitch) {
  camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
}
/** 从 from 看向 to 的 [yaw, pitch]（相机 -z 朝前） */
export function aim(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  return [Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))];
}

export function createFly(input, terrain) {
  const pos = new THREE.Vector3(), vel = new THREE.Vector3(), wish = new THREE.Vector3();
  const glideTo = { on: false, pos: new THREE.Vector3(), look: new THREE.Vector3() };
  let yaw = 0, pitch = 0, yawVel = 0, pitchVel = 0;
  const fx = { bank: 0, speed: 0 };

  return {
    fx,
    hint: { desk: 'Drag to look · W A S D to fly · E / Q up and down · Shift for speed · double-click to glide', touch: 'Drag to look · stick to fly · double-tap to glide' },
    enter(camera) {
      pos.copy(camera.position); vel.set(0, 0, 0);
      [yaw, pitch] = yawPitchOf(camera);
      yawVel = pitchVel = 0;
    },
    /** 自动滑到 pos，同时把视线转向 look；任何手动输入都会打断 */
    glide(p, look) { glideTo.on = true; glideTo.pos.copy(p); glideTo.look.copy(look); },
    gliding: () => glideTo.on,
    update(dt, t, camera) {
      const { look, move, boost, zoom, dragging } = input.take();
      const touched = look[0] || look[1] || move[0] || move[1] || move[2] || zoom;
      if (touched) glideTo.on = false;

      if (glideTo.on) {
        const k = 1 - Math.exp(-dt * 1.9);
        pos.lerp(glideTo.pos, k); vel.set(0, 0, 0);
        const [gy, gp] = aim(pos, glideTo.look);
        yaw += Math.atan2(Math.sin(gy - yaw), Math.cos(gy - yaw)) * Math.min(1, k * 1.4);
        pitch += (gp - pitch) * Math.min(1, k * 1.4);
        if (pos.distanceTo(glideTo.pos) < 0.25) glideTo.on = false;
      } else {
        // 拖拽时直接转；松手后带着最后的角速度滑行、衰减
        if (dragging) {
          yaw -= look[0] * LOOK; pitch = clamp(pitch - look[1] * LOOK, -1.35, 1.35);
          yawVel = clamp(damp(yawVel, -look[0] * 0.12, 30, dt), -1.5, 1.5);
          pitchVel = clamp(damp(pitchVel, -look[1] * 0.1, 30, dt), -0.8, 0.8);
        } else {
          yaw -= look[0] * LOOK;                                       // 方向键转向也走 look
          yaw += yawVel * dt; pitch = clamp(pitch + pitchVel * dt, -1.35, 1.35);
        }
        yawVel *= Math.exp(-dt * 4.5); pitchVel *= Math.exp(-dt * 4.5);

        const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
        wish.set(-sy * cp * move[0] + cy * move[1], sp * move[0] + move[2] * 0.8, -cy * cp * move[0] - sy * move[1]);
        if (wish.lengthSq() > 1) wish.normalize();
        wish.multiplyScalar(SPEED * (boost ? BOOST : 1));
        const k = 1 - Math.exp(-dt * 3.2);
        vel.lerp(wish, k);
        if (zoom) vel.add(new THREE.Vector3(-sy * cp, sp, -cy * cp).multiplyScalar(zoom * 3.5));
        pos.addScaledVector(vel, dt);
        // 侧倾：横移与转向都会让机身压一点
        const side = vel.x * cy - vel.z * sy;
        fx.bank = clamp(-yawVel * 0.05 - side * 0.011, -0.2, 0.2);
      }
      fx.speed = vel.length();

      const r = Math.hypot(pos.x, pos.z);
      if (r > ROOM) { pos.x *= ROOM / r; pos.z *= ROOM / r; }
      pushOut(pos, terrain.solids, 0.35);
      pos.y = clamp(pos.y, terrain.floorAt(pos.x, pos.z) + 0.6, CEIL);

      camera.position.copy(pos);
      applyYawPitch(camera, yaw, pitch);
    }
  };
}
