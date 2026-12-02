/**
 * [INPUT]: 依赖 three，依赖 ./input.js 的输入快照，依赖 ./fly.js 的 applyYawPitch/yawPitchOf、./collide.js 的 pushOut，依赖 core/math.js 的 damp/clamp；
 *          terrain 由 main 注入({ heightAt, shoreRadius, jetty, solids })——camera 不直接依赖 world
 * [OUTPUT]: 对外提供 createWalk(input, terrain, { onStep }) → 相机模式 { enter(camera), update(dt, t, camera), hint }
 * [POS]: camera 的"踏雪步行"：第一人称，眼高 1.62m，只能走在礁石雪地与栈桥甲板上；灯塔与小屋是碰撞体(0.55m 肩宽)，岸线是边界；
 *        进入时若人已在礁石上空就地落脚，否则站到栈桥中段面朝礁石。
 *        步频驱动头部起伏，每落一步回调 onStep(力度)——声音由 main 接到 audio，camera 不认识 audio
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { damp, clamp } from '../core/math.js';
import { applyYawPitch, yawPitchOf } from './fly.js';
import { pushOut } from './collide.js';

const EYE = 1.62, WALK = 1.9, RUN = 3.8, LOOK = 0.0028, STRIDE = 0.72, SHORE_PAD = 0.7, BODY = 0.55;

export function createWalk(input, terrain, { onStep = () => {} } = {}) {
  const pos = new THREE.Vector3(), vel = new THREE.Vector2();
  const { jetty, solids } = terrain;
  let yaw = 0, pitch = 0, phase = 0, lastStep = 0, eyeY = 0;

  /* ---------------- 脚下：甲板上返回甲板高，礁石上返回地面高，都不是就 null（不可走） */
  function deckAt(x, z) {
    const dx = x - jetty.start.x, dz = z - jetty.start.z;
    const d = dx * jetty.dir.x + dz * jetty.dir.z, s = dx * jetty.side.x + dz * jetty.side.z;
    return d > -0.4 && d < jetty.length && Math.abs(s) < jetty.halfWidth ? jetty.deckAt(Math.max(d, 0)) : null;
  }
  function groundAt(x, z) {
    const deck = deckAt(x, z);
    if (deck !== null) return deck;
    const inside = Math.hypot(x, z) < terrain.shoreRadius(Math.atan2(x, z)) - SHORE_PAD;
    return inside ? terrain.heightAt(x, z) : null;
  }

  const resolve = p => pushOut(p, solids, BODY);

  return {
    hint: { desk: 'Drag to look · W A S D to walk · Shift to run', touch: 'Drag to look · stick to walk' },
    enter(camera) {
      if (groundAt(camera.position.x, camera.position.z) !== null) {
        // 已经在礁石上空：就地落脚，朝向不变（只压平俯仰）
        pos.set(camera.position.x, 0, camera.position.z);
        [yaw, pitch] = yawPitchOf(camera);
        pitch = clamp(pitch, -0.5, 0.4);
      } else {
        // 远在海上：站到栈桥中段，回身面朝礁石——灯塔、小屋、上岸的坡道都在眼前
        const s = jetty.start;
        pos.set(s.x + jetty.dir.x * 4.5, 0, s.z + jetty.dir.z * 4.5);
        yaw = Math.atan2(jetty.dir.x, jetty.dir.z);                 // 相机 -z 朝前：yaw 指向 -dir 即朝岸
        pitch = 0.12;
      }
      eyeY = (groundAt(pos.x, pos.z) ?? 0) + EYE;
      vel.set(0, 0); phase = 0;
    },
    update(dt, t, camera) {
      const { look, move, boost } = input.take();
      yaw -= look[0] * LOOK;
      pitch = clamp(pitch - look[1] * LOOK, -1.2, 1.25);

      const speed = boost ? RUN : WALK, cy = Math.cos(yaw), sy = Math.sin(yaw);
      let fx = -sy * move[0] + cy * move[1], fz = -cy * move[0] - sy * move[1];
      const l = Math.hypot(fx, fz);
      if (l > 1) { fx /= l; fz /= l; }
      vel.x = damp(vel.x, fx * speed, 6, dt); vel.y = damp(vel.y, fz * speed, 6, dt);

      // 先试走，走不了就沿两个轴各试一次（贴着岸线/墙滑）
      const tryAt = (x, z) => groundAt(x, z) !== null;
      const nx = pos.x + vel.x * dt, nz = pos.z + vel.y * dt;
      if (tryAt(nx, nz)) { pos.x = nx; pos.z = nz; }
      else if (tryAt(nx, pos.z)) { pos.x = nx; vel.y = 0; }
      else if (tryAt(pos.x, nz)) { pos.z = nz; vel.x = 0; }
      else vel.set(0, 0);
      resolve(pos);

      // 步态：走得越快步子越密，头部起伏一步一次
      const v = vel.length();
      phase += (v / STRIDE) * dt * Math.PI;
      const step = Math.floor(phase / Math.PI);
      if (step !== lastStep && v > 0.3) { lastStep = step; onStep(clamp(v / RUN)); }
      const bob = Math.abs(Math.sin(phase)) * 0.045 * clamp(v / WALK);

      eyeY = damp(eyeY, (groundAt(pos.x, pos.z) ?? eyeY - EYE) + EYE, 10, dt);
      camera.position.set(pos.x, eyeY + bob - 0.02, pos.z);
      applyYawPitch(camera, yaw, pitch + 0.008 * Math.sin(phase * 2) * clamp(v / WALK));
    }
  };
}
