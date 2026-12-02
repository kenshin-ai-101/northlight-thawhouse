/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit/shade，依赖 ./lamps.js 的灯具零件，依赖 life.js 传入的 ride(四点浪高求升沉与纵横摇)，
 *          依赖 render/materials.js 的 M(hull/timber/planks/dark/paint/sail)，依赖 core/math.js 的 lerp
 * [OUTPUT]: 对外提供 createNordlandBoat(scene, bergs, ride) → update(dt, t)，update.follow() → { position, heading }
 * [POS]: world/life 的远航船：北挪威 Nordlandsbåt(åttring 级，约 9m)。双尖艏艉、六道宽搭接外板、艏艉柱高高翘起，
 *        船壳涂焦油；船内肋骨/坐板/铺板/桨栓，一根桅挂鞣皮色方帆(纵幅缝 + 两道缩帆点)，艉柱挂舵、横向舵柄(hjelm)。
 *        全部按米建模，局部 +x 为航向、y=0 为水线；life 负责把它交给海面起伏
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { WARM, emissive, glow } from './lamps.js';
import { M } from '../render/materials.js';
import { lerp } from '../core/math.js';

const V3 = THREE.Vector3;
const C = {
  tar: 0x3a2b20, ripa: 0x8a6846, rib: 0x6e5238, sole: 0x7d6349, rope: 0x4a4034,
  sail: 0xd6aa66, iron: 0x2a2c2e, float: 0x2f6b55
};

/* ------------------------------------------------------------------ */
/* 船形：u ∈ [-1,1] 从艉到艏，v ∈ [0,1] 从龙骨到舷缘                     */
/* ------------------------------------------------------------------ */
const L = 9.0, BEAM = 1.12, STRAKES = 6, LAP = 0.04;
const sheer = u => 0.72 + 0.9 * Math.abs(u) ** 2.6;            // 舷弧：两头猛地翘起，Nordland 船的招牌
const keel = u => -0.78 * (1 - 0.5 * u * u);                  // 吃水约 0.8m                  // 龙骨弧(rocker)：两头抬起
const halfBeam = u => BEAM * Math.max(0, 1 - Math.abs(u) ** 2.4) ** 0.55;
const flare = v => 0.5 * v ** 0.7 + 0.5 * (1 - (1 - v) ** 2);  // 尖 V 底 + 外飘舷侧
/** 船壳上一点；side = ±1 为右/左舷，lap 为搭接外凸量 */
const P = (u, v, side = 1, lap = 0) => new V3(
  u * (L / 2) * (0.84 + 0.16 * v ** 1.4),                       // 艏艉柱前倾：上面长、下面短
  keel(u) + (sheer(u) - keel(u)) * v - lap * 0.3,
  side * (halfBeam(u) * flare(v) + lap)
);

/* 一片网格面：fn(i/nu, j/nv) → V3，返回非索引几何 */
function sheet(nu, nv, fn) {
  const pos = [], idx = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) pos.push(...fn(i / nu, j / nv).toArray());
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * (nv + 1) + j, b = a + nv + 1;
    idx.push(a, b, b + 1, a, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* ================================================================== */
/* 船壳：每道外板一片，下沿压在下一道板外侧——搭接的台阶就是板缝          */
/* ================================================================== */
function buildHull(k) {
  for (const side of [-1, 1]) for (let s = 0; s < STRAKES; s++) {
    const v0 = s / STRAKES, v1 = (s + 1) / STRAKES;
    const g = sheet(56, 3, (a, b) => P(a * 2 - 1, lerp(v0, v1 + 0.012, b), side, LAP * (1 - b)));
    if (side < 0) g.index.array.reverse();                       // 左舷镜像：翻转绕序，法线朝外
    g.computeVertexNormals();
    k.add(M.hull, g, { color: shade(s === STRAKES - 1 ? 0x4a3828 : C.tar, 0.05) });
    // 搭接处一排铆钉
    if (s > 0) for (let u = -0.88; u <= 0.88; u += 0.085) {
      k.ball(M.dark, 0.011, P(u, v0, side, LAP + 0.004).toArray(), 0x1c1a18, [1, 1, 1], 4);
    }
  }
  // 舷缘(ripa)：天然木色，压住最上一道板
  for (const side of [-1, 1]) {
    const pts = Array.from({ length: 29 }, (_, i) => P(-0.97 + i * 0.0693, 1, side).add(new V3(0, 0.03, side * 0.02)));
    k.add(M.timber, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, 0.055, 6, false), { color: shade(C.ripa, 0.04) });
  }
  // 龙骨
  const kpts = Array.from({ length: 21 }, (_, i) => P(-1 + i * 0.1, 0).add(new V3(0, -0.06, 0)));
  k.add(M.timber, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(kpts), 40, 0.065, 6, false), { color: C.tar });
  // 艏艉柱：沿船壳端线升起，越过舷缘再往上挑一截，顶端略向内勾
  for (const dir of [-1, 1]) {
    const pts = Array.from({ length: 11 }, (_, i) => P(dir, i / 10));
    const top = pts[10];
    pts.push(new V3(top.x + dir * 0.08, top.y + 0.32, 0), new V3(top.x + dir * 0.02, top.y + 0.62, 0), new V3(top.x - dir * 0.08, top.y + 0.78, 0));
    pts[0].y -= 0.06;
    k.add(M.timber, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.07, 6, false), { color: shade(C.tar, 0.05) });
  }
}

/* ================================================================== */
/* 船内：肋骨、铺板(高于水线，免得海面从船底透上来)、坐板、桨栓          */
/* ================================================================== */
const SOLE = 0.16;                                                 // 铺板离水线的高度
const vAt = (u, y) => THREE.MathUtils.clamp((y - keel(u)) / (sheer(u) - keel(u)), 0, 1);

function buildInterior(k) {
  // 肋骨：从左舷缘绕过船底到右舷缘，贴着船壳内侧
  for (let u = -0.78; u <= 0.8; u += 0.13) {
    const pts = [];
    for (let i = 10; i >= 0; i--) pts.push(P(u, i / 10, -1).multiply(new V3(1, 1, 0.93)).add(new V3(0, 0.02, 0)));
    for (let i = 1; i <= 10; i++) pts.push(P(u, i / 10, 1).multiply(new V3(1, 1, 0.93)).add(new V3(0, 0.02, 0)));
    k.add(M.timber, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.03, 4, false), { color: shade(C.rib, 0.08) });
  }
  // 铺板：五条纵向板，随龙骨弧起伏，宽度取该处船壳内宽
  const strips = 5;
  for (let s = 0; s < strips; s++) {
    const g = sheet(40, 1, (a, b) => {
      const u = lerp(-0.7, 0.72, a), y = Math.max(SOLE, P(u, 0.24).y), hw = halfBeam(u) * flare(vAt(u, y)) * 0.9;
      const w = ((s + (1 - b) * 0.94) / strips) * 2 - 1;       // b 反向：法线朝上
      return new V3(P(u, 0).x, y + 0.01, w * hw);
    });
    k.add(M.planks, g, { color: shade(C.sole, 0.08) });
  }
  // 坐板(tofter)：最中间一道是桅座板，更宽
  for (const [u, depth] of [[-0.6, 0.24], [-0.32, 0.24], [-0.04, 0.24], [0.08, 0.34], [0.36, 0.24], [0.6, 0.24]]) {
    const v = 0.84, p = P(u, v), w = halfBeam(u) * flare(v) * 2 * 0.95;
    k.box(M.timber, [depth, 0.055, w], [p.x, p.y, 0], shade(0x8f6e4b, 0.06));
    k.box(M.timber, [0.08, 0.1, 0.08], [p.x, (p.y + SOLE) / 2, 0], shade(C.rib, 0.06));   // 坐板下的立柱
  }
  // 桨栓(keip)：舷缘上一排短木栓，各绕一圈绳环
  for (const side of [-1, 1]) for (const u of [-0.5, -0.22, 0.06, 0.34]) {
    const a = P(u, 1, side).add(new V3(0, 0.06, side * 0.02));
    k.rod(M.timber, a.toArray(), [a.x + 0.05, a.y + 0.22, a.z], 0.025, shade(C.ripa, 0.08), 5);
    k.add(M.dark, new THREE.TorusGeometry(0.05, 0.012, 4, 10), { p: [a.x + 0.02, a.y + 0.09, a.z], r: [Math.PI / 2, 0, 0], color: C.rope });
  }
  // 收起的长桨：四支顺着船沿搁在坐板上
  for (const [z, y] of [[-0.42, 0.06], [-0.3, 0.1], [0.32, 0.08], [0.44, 0.06]]) {
    const yy = P(0, 0.84).y + y;
    k.rod(M.timber, [-2.6, yy, z], [2.3, yy + 0.05, z * 0.9], 0.03, shade(0xa98257, 0.05), 6);
    k.box(M.timber, [0.7, 0.025, 0.12], [2.55, yy + 0.06, z * 0.88], shade(0xa98257, 0.05));
  }
  // 渔具：两只盘绳木桶(延绳钓)、一堆网与几颗绿玻璃浮球
  for (const [x, z] of [[-2.05, 0.3], [-1.6, -0.32]]) {
    k.cyl(M.timber, [0.24, 0.2, 0.3, 12], [x, SOLE + 0.16, z], shade(0x7a5a3c, 0.1));
    k.add(M.dark, new THREE.TorusGeometry(0.17, 0.035, 5, 14), { p: [x, SOLE + 0.31, z], r: [Math.PI / 2, 0, 0], color: 0x5c5040 });
  }
  for (const [x, z, r] of [[1.35, -0.2, 0.32], [1.6, 0.15, 0.28], [1.15, 0.22, 0.22]]) {
    k.ball(M.dark, r, [x, SOLE + r * 0.35, z], shade(0x3a3a34, 0.1), [1.3, 0.55, 1.1], 8);
  }
  for (const [x, z] of [[1.42, 0.05], [1.7, -0.12], [1.25, -0.05]]) k.ball(M.paint, 0.08, [x, SOLE + 0.22, z], C.float, [1, 1, 1], 8);
}

/* ================================================================== */
/* 帆装：一根桅、一根帆桁、一面方帆；帆向前鼓(顺风)，绳索拉回船尾         */
/* ================================================================== */
const MAST_X = 0.45, MAST_TOP = 7.2, YARD_Y = 6.5, YARD = 5.2;
function sailPoint(a, b) {                                       // a: 横向 0..1，b: 由上到下 0..1
  const w = lerp(4.7, 5.0, b), z = (a - 0.5) * w;
  const y = YARD_Y - 0.08 - b * 4.4;
  const belly = 0.7 * Math.sin(Math.PI * a) * Math.sin(Math.PI * b * 0.78) + 0.12 * b;
  return new V3(MAST_X + 0.12 + belly, y, z);
}

function buildRig(k) {
  const foot = P(MAST_X / (L / 2) * 1.0, 0).y + 0.05;
  k.rod(M.timber, [MAST_X, foot, 0], [MAST_X, MAST_TOP, 0], 0.1, shade(0x7a5838, 0.04), 10);
  k.ball(M.timber, 0.12, [MAST_X, MAST_TOP + 0.05, 0], 0x6a4c32, [1, 0.7, 1], 8);
  k.rod(M.timber, [MAST_X + 0.12, YARD_Y, -YARD / 2], [MAST_X + 0.12, YARD_Y, YARD / 2], 0.075, shade(0x7a5838, 0.04), 8);
  // 帆：纵向布幅明暗相间，两道缩帆点，边缘缝了绳(更深)
  const cols = 24, rows = 18;
  const g = sheet(cols, rows, (a, b) => sailPoint(a, b));
  const n = g.attributes.position.count, rgb = new Float32Array(n * 3), base = new THREE.Color(C.sail);
  for (let i = 0; i <= cols; i++) for (let j = 0; j <= rows; j++) {
    const a = i / cols, b = j / rows, panel = Math.floor(a * 8 - 1e-6);
    let s = panel % 2 ? 0.84 : 1.0;
    if (Math.abs(a * 8 - Math.round(a * 8)) < 0.06) s *= 0.72;               // 布幅缝线
    if (Math.abs(b - 0.62) < 0.02 || Math.abs(b - 0.78) < 0.02) s *= 0.78;    // 缩帆点带
    if (a < 0.02 || a > 0.98 || b > 0.97) s *= 0.7;                            // 边绳
    s *= 0.95 + 0.1 * Math.sin(a * 37 + b * 11);
    rgb.set([base.r * s, base.g * s, base.b * s], (i * (rows + 1) + j) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  k.add(M.sail, g, { color: null });
  // 缩帆短绳：两排小绳头垂在帆面前
  for (const b of [0.62, 0.78]) for (let a = 0.08; a < 0.95; a += 0.1) {
    const p = sailPoint(a, b).add(new V3(0.03, 0, 0));
    k.rod(M.dark, p.toArray(), [p.x + 0.02, p.y - 0.16, p.z], 0.008, C.rope, 3);
  }
  // 绳索：艏支索、两侧侧支索、帆桁转帆索与帆脚索都拉向船尾
  const rope = (a, b, r = 0.014) => k.rod(M.dark, a, b, r, C.rope, 4);
  const stem = P(1, 1).add(new V3(0.05, 0.5, 0));
  rope([MAST_X, MAST_TOP - 0.15, 0], stem.toArray());
  for (const side of [-1, 1]) {
    for (const u of [-0.12, -0.3]) rope([MAST_X, MAST_TOP - 0.3, side * 0.05], P(u, 1, side).add(new V3(0, 0.05, 0)).toArray());
    const yardEnd = [MAST_X + 0.12, YARD_Y, side * YARD / 2];
    rope(yardEnd, P(-0.78, 1, side).add(new V3(0, 0.05, 0)).toArray(), 0.011);                 // 转帆索(brace)
    const clew = sailPoint(side > 0 ? 1 : 0, 1);
    rope(clew.toArray(), P(-0.55, 1, side).add(new V3(0, 0.05, 0)).toArray(), 0.013);          // 帆脚索(sheet)
  }
  rope([MAST_X + 0.03, MAST_TOP, 0.06], [MAST_X + 0.05, foot + 1.0, 0.1], 0.012);                // 升帆索
}

/* ================================================================== */
/* 舵：吊在艉柱上，舵柄横向伸出(hjelm)——北挪威船的老做法                */
/* ================================================================== */
function buildRudder(k) {
  const post = P(-1, 0.3), x0 = post.x - 0.08;
  const blade = new THREE.Shape([
    new THREE.Vector2(0, -0.55), new THREE.Vector2(-0.62, -0.5), new THREE.Vector2(-0.5, 0.05),
    new THREE.Vector2(-0.16, 0.9), new THREE.Vector2(-0.1, 1.75), new THREE.Vector2(0.04, 1.75), new THREE.Vector2(0.04, -0.55)
  ]);
  const g = new THREE.ExtrudeGeometry(blade, { depth: 0.06, bevelEnabled: false });
  g.translate(0, 0, -0.03);
  k.add(M.timber, g, { p: [x0, keel(-1) - 0.1, 0], color: shade(C.tar, 0.05) });
  for (const y of [0.0, 0.9]) k.box(M.steel, [0.16, 0.03, 0.09], [x0 - 0.02, keel(-1) + y, 0], C.iron);
  const head = new V3(x0 - 0.05, keel(-1) - 0.1 + 1.65, 0);
  k.rod(M.timber, head.toArray(), [head.x + 0.1, head.y + 0.08, -1.15], 0.035, shade(C.ripa, 0.05), 6);
  k.ball(M.timber, 0.05, [head.x + 0.1, head.y + 0.08, -1.15], C.ripa, [1, 1, 1], 6);
}

/* ================================================================== */
export function createNordlandBoat(scene, bergs, ride) {
  const g = new THREE.Group(), k = new Kit();
  buildHull(k);
  buildInterior(k);
  buildRig(k);
  buildRudder(k);
  k.build(g, { cast: false, receive: false });
  // 桅顶白灯 + 船尾一盏挂灯
  const mastLight = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), emissive(0xfff0d0, 3));
  mastLight.position.set(MAST_X, MAST_TOP + 0.2, 0);
  const stern = P(-1, 1).add(new V3(0.15, 0.45, 0));
  const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.2, 0.14), emissive(0xffc070, 3.2));
  lantern.position.copy(stern);
  const halo = glow(WARM, 2.2, 0.35);
  halo.position.copy(stern);
  g.add(mastLight, lantern, halo);
  scene.add(g);

  // 航线：在冰山之间挑一条最宽的平行航道，并离岛岸留足余量
  const lanes = Array.from({ length: 61 }, (_, i) => -42 + i);
  const z = lanes.reduce((best, lane) => {
    const clearance = bergs.reduce((min, berg) => {
      if (berg.z <= 0 || Math.abs(berg.x) > 215) return min;
      return Math.min(min, Math.abs(lane - berg.y) - (berg.z * 1.35 + 5));
    }, Math.abs(lane) - 17);
    return clearance > best.clearance ? { lane, clearance } : best;
  }, { lane: -30, clearance: -Infinity }).lane;

  const lap = 360;
  const update = (dt, t) => {
    const x = lerp(-210, 210, ((t + 70) % lap) / lap);
    // 船身沿局部 x：纵摇取 ±4m、横摇取 ±1.1m 的浪高；升沉取四点平均——比船短的碎浪被船长滤掉，风暴里不会抖
    ride(g, x, z, t, 0, [4.0, 1.1], 0);
  };
  update.follow = () => ({ position: g.position, heading: 0 });   // 相机"跟船"：航向恒为 +x
  return update;
}
