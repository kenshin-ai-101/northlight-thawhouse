/**
 * [INPUT]: 依赖 three，依赖 ./input.js(任何拖拽/按键都算"接管")，依赖 core/math.js 的 lerp；
 *          marks 由 main 注入：{ home: { pos, look }, lamp, window: { center, normal }, boat(), gull() }，后两者返回 { position, forward } 或 null
 * [OUTPUT]: 对外提供 createTour(input, marks, { onCaption, onTakeover }) → 相机模式 { enter, update, exit, hint }
 * [POS]: camera 的"导览"：九个镜头，每个镜头是 k∈[0,1] 的函数，给出 [机位, 视点]——可以绕灯室转、贴着船舷走、跟一只海鸥。
 *        机位/视点对镜头路径做指数追随(1.5 / 2.2)，所以镜头之间天然是软切；k 用"三成缓动 + 七成匀速"，走得稳又不拖。
 *        字幕通过 onCaption 交给 ui；观众一动手就 onTakeover，由 main 接到自由飞行
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { lerp } from '../core/math.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const around = (c, r, h, a) => V(c.x + Math.sin(a) * r, h, c.z + Math.cos(a) * r);

/* 镜头表：{ for: 秒, text: 字幕, at: k => [机位, 视点] }；全部从 marks 推，换布局不改数字 */
function shots(m) {
  const w = m.window, out = (d, y = 0, s = 0) => w.center.clone().addScaledVector(w.normal, d).add(V(w.normal.z * s, y, -w.normal.x * s));
  const lamp = m.lamp, homeLook = m.home.look;
  const boatView = (back, up, side) => {
    const b = m.boat(); if (!b) return null;
    const f = b.forward.clone().setY(0).normalize(), r = V(-f.z, 0, f.x);
    return [b.position.clone().addScaledVector(f, -back).addScaledVector(r, side).add(V(0, up, 0)), b.position.clone().add(V(0, 1.3, 0))];
  };
  const gullView = () => {
    const g = m.gull(); if (!g) return null;
    const f = g.forward.clone().normalize();
    return [g.position.clone().addScaledVector(f, -2.3).add(V(0, 0.75, 0)), g.position.clone().addScaledVector(f, 3.5).add(V(0, -0.35, 0))];
  };
  return [
    { for: 14, text: 'Station 7 — one lighthouse on a basalt skerry, 71° north',
      at: k => [around(homeLook, 25 - 5 * k, 7.5 - 2 * k, 0.9 - 1.5 * k), V(0, 2.8, -0.6)] },
    { for: 10, text: 'Low on the water, the swell rolls in from the open sea',
      at: k => [V(lerp(24, 9, k), 1.35, lerp(20, 12, k)), V(-1, 2.4, -0.5)] },
    { for: 9, text: 'The lamp turns all night, two beams sweeping the ice',
      at: k => [around(lamp, 3.4 - 1.4 * k, lamp.y + 0.35 - 0.2 * k, -0.35 + 0.9 * k), lamp.clone()] },
    { for: 10, text: 'Inside, the keeper’s stove is lit. Frost grows on the glass when it’s cold',
      at: k => [out(lerp(5.5, 2.4, k), 0.3, lerp(-2.2, 0.6, k)), w.center.clone()] },
    { for: 14, text: 'A trawler works the edge of the ice',
      at: k => boatView(lerp(10, -3, k), lerp(4.2, 2.6, k), lerp(6.5, 7.5, k)) },
    { for: 12, text: 'Pack ice drifts on the long swell around the rock',
      at: k => [V(lerp(-26, -50, k), 3.1 + Math.sin(k * Math.PI) * 0.6, lerp(13.5, 28, k)), V(lerp(-41, -66, k), 2.6, lerp(22, 36, k))] },
    { for: 10, text: 'The gulls never land for long',
      at: () => gullView() },
    { for: 11, text: 'From above: the station, the jetty, the drifting floes',
      at: k => [around(V(0, 0, 0), 30 - 12 * k, 34 - 14 * k, 2.2 + 1.4 * k), V(0, 0.8, 0)] },
    { for: 10, text: 'And over all of it, the aurora',
      at: k => [V(lerp(9, 3, k), 1.9, lerp(17, 14, k)), V(-4, lerp(4, 17, k), -30)] }
  ];
}

export function createTour(input, marks, { onCaption = () => {}, onTakeover = () => {} } = {}) {
  const list = shots(marks);
  const pos = new THREE.Vector3(), look = new THREE.Vector3();
  let i = 0, clock = 0;

  const begin = k => { i = k % list.length; clock = 0; onCaption(list[i].text); };

  return {
    hint: { desk: 'Sit back. Drag or press a key to take the controls', touch: 'Sit back. Drag to take the controls' },
    enter(camera) {
      pos.copy(camera.position);
      look.set(0, 0, -8).applyQuaternion(camera.quaternion).add(camera.position);
      begin(0);
    },
    exit() { onCaption(''); },
    update(dt, t, camera) {
      const { look: d, move, zoom } = input.take();
      if (d[0] || d[1] || move[0] || move[1] || move[2] || zoom) { onTakeover(); return; }

      clock += dt;
      if (clock > list[i].for) begin(i + 1);
      const k = clock / list[i].for, eased = k * k * (3 - 2 * k) * 0.35 + k * 0.65;
      const shot = list[i].at(eased);
      if (!shot) { begin(i + 1); return; }                      // 目标暂不可用(没有船/鸥)就跳过这一镜
      pos.lerp(shot[0], 1 - Math.exp(-dt * 1.5));
      look.lerp(shot[1], 1 - Math.exp(-dt * 2.2));
      camera.position.copy(pos);
      camera.lookAt(look);
    }
  };
}
