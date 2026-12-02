/**
 * [INPUT]: 依赖 three，依赖 render/renderer.js 的 camera/onResize，依赖 ./input.js，依赖 core/state.js 的 climate.wind，
 *          依赖 core/math.js 的 smoothstep/damp/clamp；各模式对象由 main 装配后注入
 * [OUTPUT]: 对外提供 createDirector(input, modes, home) → { set(name), home(), glide(pos, look), update(dt, t), mode(), onChange(fn) }
 * [POS]: camera 的调度台：同一时刻只有一个模式写相机(intro/fly/walk/gull/boat/tour)，默认是自由飞行。
 *        切换时快照相机末帧并在 1.6 秒里溶到新模式；再选一次当前模式就回到自由飞行(导览除外)。
 *        模式写完之后统一加三层"镜头语言"：转弯侧倾(fly.fx.bank)、手持晃动(随风²加重)、视场角(按画幅 44/54/64°，越快越广，最多 +13°)。
 *        自由飞行闲置 28 秒自动开始导览
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { camera, onResize } from '../render/renderer.js';
import { climate } from '../core/state.js';
import { smoothstep, damp, clamp } from '../core/math.js';

const BLEND = 1.6, IDLE_TOUR = 28;

export function createDirector(input, modes, homePose) {
  const listeners = [];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const snapP = new THREE.Vector3(), snapQ = new THREE.Quaternion(), q = new THREE.Quaternion();
  let current = null, blend = BLEND, idle = 0, roll = 0, fov = camera.fov, baseFov = 44;

  input.setActive(true);
  onResize((w, h) => { const a = w / h; baseFov = a < 0.8 ? 64 : a < 1.2 ? 54 : 44; });
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, () => { idle = 0; }, { passive: true });

  function set(name, { instant = false } = {}) {
    if (name === current && name !== 'tour') name = 'fly';
    const next = modes[name];
    if (!next || (next.available && !next.available())) return false;
    if (current) modes[current].exit?.();
    snapP.copy(camera.position); snapQ.copy(camera.quaternion);
    blend = instant || !current ? BLEND : 0;
    current = name; idle = 0;
    next.enter(camera);
    listeners.forEach(fn => fn(name, next.hint ?? { desk: '', touch: '' }));
    return true;
  }
  /** 滑到某处：切到自由飞行再让它自己飞过去 */
  function glide(pos, look) {
    if (current !== 'fly') set('fly');
    modes.fly.glide(pos, look);
  }
  const home = () => glide(homePose.pos, homePose.look);

  function update(dt, t) {
    idle += dt;
    if (current === 'fly' && idle > IDLE_TOUR && !reduceMotion && !modes.fly.gliding()) set('tour');
    modes[current].update(dt, t, camera);

    if (blend < BLEND) {
      blend += dt;
      const k = smoothstep(0, BLEND, blend);
      q.copy(camera.quaternion);
      camera.position.lerpVectors(snapP, camera.position, k);
      camera.quaternion.slerpQuaternions(snapQ, q, k);
    }

    // 镜头语言：侧倾 → 手持晃动 → 视场角
    const fx = modes[current].fx;
    roll = damp(roll, fx ? fx.bank : 0, 4, dt);
    camera.rotateZ(roll);
    if (!reduceMotion) {
      const shake = 0.004 + 0.012 * climate.wind * climate.wind;
      camera.position.x += Math.sin(t * 1.7) * Math.sin(t * 0.61) * shake;
      camera.position.y += Math.sin(t * 2.3 + 1) * Math.sin(t * 0.83) * shake;
    }
    const boost = fx ? clamp((fx.speed - 5) * 0.8, 0, 13) : 0;
    fov = damp(fov, baseFov + boost, 3, dt);
    if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
  }

  return { set, home, glide, update, mode: () => current, onChange: fn => listeners.push(fn) };
}
