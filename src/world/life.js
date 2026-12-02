/**
 * [INPUT]: 依赖 three，依赖 ./kit.js、./lamps.js、./sea.js 的 waveHeight、./gulls.js 的 createFlock/perchGull、./boat.js 的 createNordlandBoat，依赖 render/materials.js 的 M，依赖 core/math.js
 * [OUTPUT]: 对外提供 createLife(scene, { lamp, mooring, bergs }) → { update(dt, t), follow: { gull(), boat() } }，SEAMARKS(浮标位置与灯质，供 ice 让位)
 * [POS]: world 的"活气"：绕着灯塔光打转的鸥群(建模在 gulls.js)与歇在浮标/船上的海鸥、红罐绿锥的钢格构灯浮(三面各挂一块上仰太阳能板给灯笼供电，热惯性闪光)、系在栈桥边随浪摇的小划艇、
 *        远处横穿冰山航道的 Nordland 帆船(建模在 boat.js，此处把 ride 借给它)。所有漂浮物都踩着 sea.waveHeight，与海面同一节拍
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { WARM, emissive, glow } from './lamps.js';
import { waveHeight } from './sea.js';
import { createFlock, perchGull } from './gulls.js';
import { createNordlandBoat } from './boat.js';
import { M } from '../render/materials.js';
import { TAU, lerp, smoothstep } from '../core/math.js';

const V3 = THREE.Vector3;
const WHITE = new THREE.Color(1, 1, 1);

/* 漂浮物通用：按船体前后左右四点的浪高求出升沉、纵摇、横摇 */
function ride(obj, x, z, t, yaw, half = [0.5, 1.2], lift = 0) {
  const [hw, hl] = half;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const bow = waveHeight(x + fx * hl, z + fz * hl, t), stern = waveHeight(x - fx * hl, z - fz * hl, t);
  const port = waveHeight(x - fz * hw, z + fx * hw, t), star = waveHeight(x + fz * hw, z - fx * hw, t);
  obj.position.set(x, (bow + stern + port + star) / 4 + lift, z);
  obj.rotation.set(Math.atan2(stern - bow, hl * 2), yaw, Math.atan2(port - star, hw * 2), 'YXZ');
}

/* ================================================================== */
/* 航道浮标：钢制格构灯浮——圆肚浮体(水下防污漆)+橡胶护舷+三腿塔架，   */
/* 塔顶是侧面标(左舷红罐/右舷绿锥)与带棱纹透镜的灯笼，按各自灯质闪光    */
/* ================================================================== */
export const SEAMARKS = [
  { p: [9.5, 15.5], side: 'port', period: 4, offset: 0 },
  { p: [-3.5, 18.5], side: 'starboard', period: 5, offset: 1.7 },
  { p: [18, 25], side: 'port', period: 4, offset: 2.3 }
];
const MARK = {
  port: { body: 0xa8241c, lamp: 0xff3b2e },
  starboard: { body: 0x1d6e45, lamp: 0x3dff7a }
};
const BUOY_R = 0.72;                                                // 浮体半径，也是 ice.js 的禁漂半径参考

/* 浮体外形：一条车削轮廓，水线(y=0)以下收成碗底 */
const hullProfile = (from, to) => [
  [0.0, -0.58], [0.34, -0.55], [0.56, -0.4], [0.68, -0.18], [0.71, 0.02], [0.72, 0.2], [0.66, 0.26], [0.0, 0.26]
].filter(([, y]) => y >= from - 1e-6 && y <= to + 1e-6).map(([r, y]) => new THREE.Vector2(r, y));

/* 太阳能板：塔架每一面挂一块，朝外上仰，给灯笼蓄电。
   板面局部坐标 (x 横, y 竖, z 法向朝外)，零件都在这个框里摆，再一次性转到塔面上 */
const PANEL = { w: 0.4, h: 0.32, y: 1.0, out: 0.27, tilt: 0.6 };   // tilt≈34°，高纬太阳低，板要立得陡
function solarPanel(kit, leg, i) {
  const { w, h, y, out, tilt } = PANEL;
  const a = ((i + 0.5) / 3) * TAU + 0.3;                               // 两腿之间那一面的朝向
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-tilt, a, 0, 'YXZ'));
  const c = new V3(Math.sin(a) * out, y + 0.26, Math.cos(a) * out);
  const at = (x, yy, z) => new V3(x, yy, z).applyQuaternion(q).add(c).toArray();
  const part = (mat, [bw, bh, bd], [x, yy, z], color) => kit.add(mat, new THREE.BoxGeometry(bw, bh, bd), { p: at(x, yy, z), q, color });
  // 铝边框 + 深蓝电池片 + 栅线（3 列 × 3 行）
  part(M.steel, [w, h, 0.024], [0, 0, 0], 0xaeb4ba);
  part(M.solar, [w - 0.024, h - 0.024, 0.01], [0, 0, 0.0085], 0x15264a);
  for (const x of [-w / 6, w / 6]) part(M.dark, [0.005, h - 0.026, 0.004], [x, 0, 0.0145], 0x8a93a0);
  for (const yy of [-h / 6, h / 6]) part(M.dark, [w - 0.026, 0.005, 0.004], [0, yy, 0.0145], 0x8a93a0);
  // 背后两根支架抓住左右两条腿
  for (const [s, k] of [[-1, i], [1, (i + 1) % 3]]) kit.rod(M.steel, at(s * w * 0.3, 0, -0.014), leg(k, y), 0.011, 0x8d949b, 5);
}

function buildBuoy(kit, spec) {
  const { body } = MARK[spec.side];
  const paintC = shade(body, 0.03), deep = new THREE.Color(body).multiplyScalar(0.32);
  // 浮体：水线下暗色防污漆，水线上满涂标志色；护舷一圈黑橡胶
  kit.add(M.paint, new THREE.LatheGeometry(hullProfile(-0.6, 0.02), 28), { color: deep });
  kit.add(M.paint, new THREE.LatheGeometry(hullProfile(0.02, 0.27), 28), { color: paintC });
  kit.add(M.dark, new THREE.TorusGeometry(BUOY_R + 0.01, 0.055, 8, 32), { p: [0, 0.11, 0], r: [Math.PI / 2, 0, 0], color: 0x1b1d20 });
  // 三腿塔架：腿向上收拢，三层水平横撑 + 每跨一根斜撑
  const H = 1.95, leg = (i, y) => {
    const a = (i / 3) * TAU + 0.3, r = lerp(0.42, 0.15, y / H);
    return [Math.sin(a) * r, y + 0.26, Math.cos(a) * r];
  };
  for (let i = 0; i < 3; i++) {
    kit.rod(M.paint, leg(i, 0), leg(i, H), 0.032, paintC, 6);
    for (const [y0, y1] of [[0.05, 0.7], [0.7, 1.35]]) kit.rod(M.paint, leg(i, y0), leg((i + 1) % 3, y1), 0.016, paintC, 5);
  }
  for (const y of [0.05, 0.7, 1.35]) for (let i = 0; i < 3; i++) kit.rod(M.paint, leg(i, y), leg((i + 1) % 3, y), 0.018, paintC, 5);
  for (let i = 0; i < 3; i++) solarPanel(kit, leg, i);
  const top = H + 0.26;
  kit.cyl(M.paint, [0.24, 0.24, 0.04, 20], [0, top, 0], paintC);                 // 顶平台
  // 侧面标：左舷红罐，右舷绿锥（锥尖朝上）
  if (spec.side === 'port') kit.cyl(M.paint, [0.17, 0.17, 0.3, 18], [0, top + 0.19, 0], paintC);
  else kit.cyl(M.paint, [0.0, 0.21, 0.34, 18], [0, top + 0.21, 0], paintC);
  // 灯笼底座与顶帽（透镜本体是发光件，单独挂）
  kit.cyl(M.dark, [0.1, 0.11, 0.06, 16], [0, top + 0.4, 0], 0x15171a);
  kit.cyl(M.dark, [0.03, 0.11, 0.06, 16], [0, top + 0.67, 0], 0x15171a);
  kit.ball(M.steel, 0.02, [0, top + 0.71, 0], 0x9aa0a6);
  for (const y of [0.49, 0.55, 0.61]) kit.add(M.dark, new THREE.TorusGeometry(0.083, 0.006, 4, 20), { p: [0, top + y, 0], r: [Math.PI / 2, 0, 0], color: 0x2a2d31 });
  return top + 0.55;                                                // 灯心高度
}

function createBuoys(scene) {
  return SEAMARKS.map((spec, n) => {
    const g = new THREE.Group(), k = new Kit();
    const lampY = buildBuoy(k, spec);
    k.build(g);
    const base = new THREE.Color(MARK[spec.side].lamp);
    // 透镜：熄灭时是一枚带色的玻璃，点亮时整颗透镜发光，光心再叠一颗更亮的灯丝
    const lensMat = emissive(base, 0.2);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.2, 20), lensMat);
    lens.position.y = lampY;
    const coreMat = emissive(base, 0);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), coreMat);
    core.position.y = lampY;
    const halo = glow(base, 1.9, 0), flare = glow(base, 0.7, 0);
    halo.position.y = flare.position.y = lampY;
    g.add(lens, core, halo, flare);
    g.scale.setScalar(0.82);
    scene.add(g);
    // 第一座浮标的甲板上歇着一只海鸥（浮体整体缩过，鸥要反向放大回原尺寸）
    const perch = n === 0 ? perchGull(g, new V3(0.44, 0.39, 0.12), 2.2, 1, 1 / 0.82) : null;
    return (dt, t) => {
      perch?.(dt, t);
      ride(g, spec.p[0], spec.p[1], t, spec.offset, [BUOY_R, BUOY_R], 0);
      g.rotation.x *= 1.8; g.rotation.z *= 1.8;                     // 高塔浮标比小船晃得更明显
      // 灯质：短闪——灯丝有热惯性，亮起约 0.1s、熄灭拖 0.3s 余辉
      const tt = (t + spec.offset) % spec.period;
      const on = tt < 0.6 ? smoothstep(0, 0.1, tt) : Math.exp(-(tt - 0.6) * 12);
      lensMat.color.copy(base).multiplyScalar(0.12 + 3.2 * on);
      coreMat.color.copy(base).lerp(WHITE, 0.6).multiplyScalar(8 * on);
      halo.material.opacity = 0.75 * on;
      flare.material.opacity = 0.9 * on;
    };
  });
}

/* ================================================================== */
/* 小划艇：碗形船底 + 舷缘 + 座板，系在栈桥边                            */
/* ================================================================== */
function createRowboat(scene, mooring) {
  const g = new THREE.Group(), k = new Kit();
  const hull = new THREE.SphereGeometry(1, 18, 8, 0, TAU, Math.PI / 2, Math.PI / 2);   // 下半球
  k.add(M.hull, hull, { s: [0.72, 0.42, 1.9], color: shade(0x2f6f7a, 0.04) });
  k.add(M.paint, new THREE.TorusGeometry(1, 0.045, 6, 40), { r: [Math.PI / 2, 0, 0], s: [0.72, 1.9, 1], color: 0xe8e2d4 });
  for (const z of [-0.55, 0.15, 0.95]) k.box(M.timber, [1.25, 0.05, 0.22], [0, -0.12, z], shade(0x8a7660, 0.08));
  k.box(M.timber, [0.06, 0.04, 1.8], [0.5, 0.0, 0.4], 0x6e5c48, [0, 0.08, 0.3]);          // 一支桨搭在舷上
  k.box(M.timber, [0.06, 0.04, 1.8], [-0.46, -0.05, 0.3], 0x6e5c48, [0, -0.05, -0.2]);
  k.build(g);
  scene.add(g);
  const perch = perchGull(g, new V3(0, 0.035, -0.55), Math.PI + 0.4, 2);   // 船尾座板上的一只
  const { position: p, yaw } = mooring;
  return (dt, t) => {
    perch(dt, t);
    const swing = Math.sin(t * 0.21) * 0.12;                         // 被缆绳拴着，小幅来回荡
    ride(g, p.x + Math.cos(yaw) * swing, p.z - Math.sin(yaw) * swing, t, yaw + swing * 0.4, [0.7, 1.8], 0.12);
  };
}

export function createLife(scene, { lamp, mooring, bergs = [] }) {
  const flock = createFlock(scene, lamp), sailingBoat = createNordlandBoat(scene, bergs, ride);
  const updates = [flock, ...createBuoys(scene), createRowboat(scene, mooring), sailingBoat];
  return {
    update(dt, t) { for (const u of updates) u(dt, t); },
    follow: { gull: flock.follow, boat: sailingBoat.follow }     // 供 camera 跟随，返回的向量是活引用
  };
}
