/**
 * [INPUT]: 依赖 three，依赖 ./kit.js、./skerry.js 的 heightAt/SITES，依赖 render/materials.js 的 M，依赖 core/math.js 的 createRng/TAU
 * [OUTPUT]: 对外提供 createProps(scene) → { update(dt, t) }
 * [POS]: world 的生活痕迹：小路旁系着绳的护栏桩、上岸处一卷缆绳与雪下石块。不在门前堆杂物
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { heightAt, SITES } from './skerry.js';
import { M } from '../render/materials.js';
import { createRng, TAU } from '../core/math.js';

const V3 = THREE.Vector3;
const ground = (x, z, lift = 0) => [x, heightAt(x, z) + lift, z];

/* 小屋门前 → 上岸处：一条略弯的小路，后续的灯与护栏都沿它摆 */
const PATH = new THREE.CatmullRomCurve3([
  new V3(0.2, 0, 1.6), new V3(1.2, 0, 3.2), new V3(1.6, 0, 4.8), new V3(SITES.landing.x, 0, SITES.landing.z - 0.6)
]);

function fence(kit) {
  // 小路靠崖一侧：一排桩，桩顶之间垂着绳
  const posts = [];
  for (let u = 0.05; u <= 0.96; u += 0.13) {
    const p = PATH.getPointAt(u), tan = PATH.getTangentAt(u);
    const x = p.x + tan.z * 0.85, z = p.z - tan.x * 0.85, y = heightAt(x, z);
    kit.rod(M.timber, [x, y - 0.2, z], [x, y + 0.8, z], 0.05, shade(0x6a5a48, 0.12));
    posts.push(new V3(x, y + 0.72, z));
  }
  for (let i = 0; i < posts.length - 1; i++) {
    const a = posts[i], b = posts[i + 1], mid = a.clone().lerp(b, 0.5);
    mid.y -= 0.14;
    kit.add(M.dark, new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, mid, b), 8, 0.018, 4, false), { color: 0x4a3f33 });
  }
}

function clutter(kit) {
  const rng = createRng(55);
  // 上岸处：只留一卷缆绳，门前保持干净
  const L = SITES.landing;
  const [cx, cy, cz] = ground(L.x + 0.4, L.z - 1.4);
  kit.add(M.dark, new THREE.TorusGeometry(0.28, 0.07, 6, 20), { p: [cx, cy + 0.07, cz], r: [Math.PI / 2, 0, 0], color: 0x8b7553 });
  // 散落的雪下石块
  for (let i = 0; i < 10; i++) {
    const a = rng() * TAU, r = rng.range(2, 7), [x, y, z] = ground(Math.sin(a) * r, Math.cos(a) * r - 1);
    kit.ball(M.boulder, rng.range(0.15, 0.35), [x, y, z], 0xffffff, [1.3, 0.6, 1], 6);
  }
}

export function createProps(scene) {
  const group = new THREE.Group(), kit = new Kit();
  scene.add(group);
  fence(kit);
  clutter(kit);
  kit.build(group);
  return { update() {} };
}
