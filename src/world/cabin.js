/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit/shade，依赖 ./lamps.js 的灯具零件，依赖 ./windows.js 的窗玻璃材质与 PANE，依赖 ./interior.js 的屋内房间，
 *          依赖 ./icicles.js 的冰檐，依赖 ./snowcap.js 的雪被/雪卷几何，依赖 render/materials.js 的 M，依赖 core/state.js 的 U(cover/flicker)，依赖 core/math.js 的 lerp
 * [OUTPUT]: 对外提供 PALETTE(法伦红/奶白/门绿等站点共用色)、buildCabin(group) → { chimneyTop, window, panes, halos, spill, footprint: [{x0,x1,z0,z1}](group 局部坐标的行走碰撞盒), update() }
 * [POS]: world/station 的守塔人小屋。北极原木屋(laftehus)：圆木逐层叠砌、四角十字出头；
 *        主屋、门斗、柴棚三处屋面都铺扫掠出的雪被(snowOnSlope 摆到任意斜面)，主屋雪盖随 U.cover 增减；正门外挎法伦红防寒门斗；深嵌窗洞让墙体显出厚度。
 *        山墙上部用法伦红竖板封山；坐标系：group 局部，+z 为正面，屋脊沿 x；station 负责落位与朝向
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { WARM, emissive, glow } from './lamps.js';
import { windowMaterial, PANE } from './windows.js';
import { createIcicles } from './icicles.js';
import { roofBlanket, ridgeRoll } from './snowcap.js';
import { buildInterior } from './interior.js';
import { M } from '../render/materials.js';
import { U } from '../core/state.js';
import { lerp } from '../core/math.js';

const C = {
  log: 0x7d5c40, endGrain: 0xc8a47a, falu: 0x8a2a20, cream: 0xe8e0cc,
  door: 0x2b463b, iron: 0x23272c, antler: 0xd8ccb4, ski: 0x9c6a3a
};
/** 站上所有人造物的调色板：灯塔的红带/门/窗套直接取这里，两栋房子才是一家人 */
export const PALETTE = C;

/* ------------------------------------------------------------------ */
/* 尺寸：一处定义，墙、屋顶、窗、门斗都从这里推                           */
/* ------------------------------------------------------------------ */
const W = 4.6, D = 3.4;                     // 墙中心线围成的平面
const R = 0.13, P = 0.24, COURSES = 10;     // 原木半径、层距(<2R 才压得严)、檐下层数
const BASE = 0.32, OV = 0.26;               // 勒脚顶、榫角出头
const PITCH = 0.72, TAN = Math.tan(PITCH);
const EAVE = 0.45, GABLE_OV = 0.42;         // 檐口与山墙出挑
const Y0 = BASE + COURSES * P + 0.02;       // 墙顶(檐下)
const FACE = D / 2 + R;                     // 正/背面原木外皮
const RIDGE = Y0 + TAN * FACE;              // 屋面底线过 (±FACE, Y0)
const RUN = FACE + EAVE;                    // 屋脊到檐口的水平距
const DECK = 0.14, ROOF_W = W + 2 * (OV + GABLE_OV);
const WIN_Y = BASE + 1.38;                  // 窗心高度

/* 开洞：{ wall, a: 沿墙中心, w, y0, y1 }；墙名 front/back 沿 x，left/right 沿 z */
const WINDOWS = [
  { wall: 'front', a: 0.18, ry: 0 },
  { wall: 'front', a: 1.30, ry: 0 },
  { wall: 'right', a: -0.25, ry: Math.PI / 2 }
];
const OPEN = { w: PANE.w + 0.1, h: PANE.h + 0.1 };
const PORCH = { x: -1.45, w: 1.4, d: 1.25, h: 2.05 };

/* 墙面局部坐标 → group 坐标：a 沿墙，o 朝外偏移 */
/* 占地：第一人称行走的碰撞盒(group 局部坐标)，从建模常量推出，改尺寸时自动跟随。
 * 只算墙、柱、柴垛这些挡人的实体——檐下与台阶可以走 */
const SHED = { x: -0.9, z: -D / 2 - R - 0.5, half: 1.3, back: 0.5 };     // 背面柴棚：柱网中心与半宽、后柱离中心
const FOOTPRINT = [
  { x0: -(W / 2 + OV), x1: W / 2 + OV, z0: -(D / 2 + OV), z1: D / 2 + OV },                       // 原木屋身(含四角出头)
  { x0: SHED.x - SHED.half - 0.05, x1: SHED.x + SHED.half + 0.05, z0: SHED.z - SHED.back - 0.05, z1: -FACE },  // 柴棚
  { x0: PORCH.x - PORCH.w / 2 - 0.1, x1: PORCH.x + PORCH.w / 2 + 0.1, z0: FACE - 0.02, z1: FACE + PORCH.d + 0.14 }  // 门斗(含门套)
];

const WALLS = {
  front: (a, y, o = 0) => [a, y, D / 2 + o],
  back:  (a, y, o = 0) => [-a, y, -D / 2 - o],
  right: (a, y, o = 0) => [W / 2 + o, y, -a],
  left:  (a, y, o = 0) => [-W / 2 - o, y, a]
};

/* ================================================================== */
/* 原木墙                                                              */
/* ================================================================== */
/** 区间 [lo,hi] 扣掉若干洞口，返回剩余段 */
function carve(lo, hi, holes) {
  let segs = [[lo, hi]];
  for (const [a0, a1] of holes) {
    segs = segs.flatMap(([s0, s1]) => (a1 <= s0 || a0 >= s1) ? [[s0, s1]] : [[s0, a0], [a1, s1]].filter(([u, v]) => v - u > 0.05));
  }
  return segs;
}

function buildLogs(kit) {
  const openings = { front: [], back: [], left: [], right: [] };
  for (const w of WINDOWS) openings[w.wall].push({ a0: w.a - OPEN.w / 2, a1: w.a + OPEN.w / 2, y0: WIN_Y - OPEN.h / 2, y1: WIN_Y + OPEN.h / 2 });

  /** 一段原木；open0/open1 标记该端是否露在榫角外(要贴年轮端面) */
  const log = (wall, a0, a1, y, open0 = false, open1 = false) => {
    const along = wall === 'front' || wall === 'back';
    const mid = WALLS[wall]((a0 + a1) / 2, y), len = a1 - a0;
    kit.cyl(M.timber, [R, R, len, 10], mid, shade(C.log, 0.14), along ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0]);
    // 榫角出头的端面：浅色年轮，一眼读出"这是一根根木头"
    for (const [a, sgn, open] of [[a0, -1, open0], [a1, 1, open1]]) {
      if (!open) continue;
      const p = WALLS[wall](a + sgn * 0.004, y);
      kit.cyl(M.plaster, [R * 0.92, R * 0.92, 0.012, 10], p, shade(C.endGrain, 0.1), along ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0]);
    }
  };

  // 正/背面：檐下 COURSES 层，全长带出头
  for (const wall of ['front', 'back']) {
    for (let k = 0; k < COURSES; k++) {
      const y = BASE + R + k * P, half = W / 2 + OV;
      const holes = openings[wall].filter(o => y + R > o.y0 + 0.02 && y - R < o.y1 - 0.02).map(o => [o.a0, o.a1]);
      carve(-half, half, holes).forEach(([s0, s1]) => log(wall, s0, s1, y, s0 === -half, s1 === half));
    }
  }
  // 侧墙：错半层砌到屋面底线为止；再往上的三角交给竖板封山
  let top = 0;
  for (const wall of ['left', 'right']) {
    for (let k = 0; ; k++) {
      const y = BASE + R + (k + 0.5) * P, half = D / 2 + OV;
      if ((RIDGE - (y + R)) / TAN < half) break;
      const holes = openings[wall].filter(o => y + R > o.y0 + 0.02 && y - R < o.y1 - 0.02).map(o => [o.a0, o.a1]);
      carve(-half, half, holes).forEach(([s0, s1]) => log(wall, s0, s1, y, s0 === -half, s1 === half));
      top = y + R;
    }
  }
  return top;
}

/* ------------------------------------------------------------------ */
/* 封山：法伦红竖板 + 压条 + 顶部百叶通风口                              */
/* ------------------------------------------------------------------ */
function buildGables(kit, y0) {
  const half = y => (RIDGE - y) / TAN, x0 = W / 2 + R - 0.04;
  const tri = new THREE.Shape([new THREE.Vector2(-half(y0) - 0.2, 0), new THREE.Vector2(half(y0) + 0.2, 0), new THREE.Vector2(0, RIDGE - y0 + 0.2 * TAN)]);
  const panel = new THREE.ExtrudeGeometry(tri, { depth: 0.06, bevelEnabled: false });
  for (const s of [-1, 1]) {
    kit.add(M.planks, panel, { p: [s > 0 ? x0 - 0.02 : -x0 - 0.04, y0 - 0.04, 0], r: [0, Math.PI / 2, 0], color: shade(C.falu, 0.04) });
    // 压条：竖向，高度跟着屋面斜线走
    for (let z = -half(y0) + 0.12; z < half(y0); z += 0.2) {
      const h = RIDGE - TAN * Math.abs(z) - y0 - 0.02;
      if (h > 0.08) kit.box(M.paint, [0.04, h, 0.05], [s * (x0 + 0.06), y0 + h / 2 - 0.04, z], shade(C.falu, 0.12));
    }
    // 腰线：压住原木与竖板的接缝
    kit.box(M.paint, [0.08, 0.1, 2 * half(y0) + 0.3], [s * (x0 + 0.07), y0 - 0.02, 0], C.cream);
    // 通风口：奶白框 + 横百叶
    const vy = y0 + (RIDGE - y0) * 0.45;
    kit.box(M.paint, [0.05, 0.42, 0.42], [s * (x0 + 0.1), vy, 0], C.cream, [Math.PI / 4, 0, 0]);
    kit.box(M.dark, [0.05, 0.32, 0.32], [s * (x0 + 0.11), vy, 0], 0x2a2420, [Math.PI / 4, 0, 0]);
  }
}

/* ================================================================== */
/* 窗：深窗洞(内衬板显出墙厚) + 奶白贴脸 + 窗棂                           */
/* ================================================================== */
function buildWindowFrames(kit) {
  return WINDOWS.map(({ wall, a, ry }) => {
    const at = WALLS[wall], r = [0, ry, 0], hw = OPEN.w / 2, hh = OPEN.h / 2;
    // 洞口内衬：贯穿整个墙厚
    kit.box(M.planks, [OPEN.w, 0.05, 2 * R], at(a, WIN_Y + hh, 0), shade(C.cream, 0.04), r);
    kit.box(M.planks, [OPEN.w, 0.05, 2 * R], at(a, WIN_Y - hh, 0), shade(C.cream, 0.04), r);
    for (const s of [-1, 1]) kit.box(M.planks, [0.05, OPEN.h, 2 * R], at(a + s * hw, WIN_Y, 0), shade(C.cream, 0.04), [0, ry, 0]);
    // 外贴脸：压住原木被截断的端头
    kit.box(M.paint, [OPEN.w + 0.3, 0.13, 0.06], at(a, WIN_Y + hh + 0.06, R + 0.02), C.cream, r);
    kit.box(M.paint, [OPEN.w + 0.26, 0.07, 0.26], at(a, WIN_Y - hh - 0.03, R + 0.06), C.cream, r);   // 窗台：会积雪
    for (const s of [-1, 1]) kit.box(M.paint, [0.12, OPEN.h + 0.12, 0.06], at(a + s * (hw + 0.06), WIN_Y, R + 0.02), C.cream, r);
    // 窗楣：一块小三角山花，北欧木屋的老样子
    const crown = new THREE.Shape([new THREE.Vector2(-hw - 0.16, 0), new THREE.Vector2(hw + 0.16, 0), new THREE.Vector2(0, 0.18)]);
    kit.add(M.paint, new THREE.ExtrudeGeometry(crown, { depth: 0.05, bevelEnabled: false }), { p: at(a, WIN_Y + hh + 0.12, R + 0.0), r, color: C.cream });
    // 窗棂：十字，贴在玻璃外 2cm
    kit.box(M.paint, [0.05, PANE.h, 0.05], at(a, WIN_Y, 0.03), C.cream, r);
    kit.box(M.paint, [PANE.w, 0.05, 0.05], at(a, WIN_Y + PANE.barY, 0.03), C.cream, r);
    // 侧墙窗配一对法伦红百叶
    if (wall === 'right') for (const s of [-1, 1]) {
      kit.box(M.planks, [0.5, OPEN.h + 0.1, 0.05], at(a + s * (hw + 0.4), WIN_Y, R + 0.04), shade(C.falu, 0.05), r);
      for (const dy of [-0.3, 0.3]) kit.box(M.paint, [0.46, 0.06, 0.03], at(a + s * (hw + 0.4), WIN_Y + dy, R + 0.08), shade(C.falu, 0.1), r);
    }
    return { at, a, ry };
  });
}

/** 把一坡雪被摆到任意斜面：origin 是高边(屋脊)中点的板面，n 为板面法线，down 为顺坡向下 */
function snowOnSlope(kit, origin, n, down, opts) {
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(n, down), n, down));
  kit.add(M.snow, roofBlanket(opts), { p: origin.toArray(), q, color: 0xffffff });
}

/* ================================================================== */
/* 屋顶：板面 + 交叉封檐板 + 随积雪量增减的雪盖                            */
/* ================================================================== */
function buildRoof(kit, group) {
  const L = RUN / Math.cos(PITCH) + 0.06;
  const down = s => new THREE.Vector3(0, -Math.sin(PITCH), s * Math.cos(PITCH));
  const nrm = s => new THREE.Vector3(0, Math.cos(PITCH), s * Math.sin(PITCH));
  const ridge = new THREE.Vector3(0, RIDGE, 0);
  for (const s of [-1, 1]) {
    const c = ridge.clone().addScaledVector(down(s), L / 2 - 0.06).addScaledVector(nrm(s), DECK / 2);
    kit.box(M.planks, [ROOF_W, DECK, L], c.toArray(), shade(0x5b4a3c, 0.05), [s * PITCH, 0, 0]);
    // 檐口封板
    const e = ridge.clone().addScaledVector(down(s), L - 0.06).addScaledVector(nrm(s), DECK / 2);
    kit.box(M.paint, [ROOF_W + 0.02, DECK + 0.06, 0.05], e.toArray(), C.cream, [s * PITCH, 0, 0]);
    // 山墙封檐板：两条在屋脊交叉出头 (vindski)
    for (const x of [-ROOF_W / 2 - 0.03, ROOF_W / 2 + 0.03]) {
      const a = ridge.clone().addScaledVector(down(s), L - 0.06).add(new THREE.Vector3(x, 0, 0));
      const b = ridge.clone().addScaledVector(down(s), -0.42).add(new THREE.Vector3(x, 0, 0)).addScaledVector(nrm(s), 0.05);
      kit.beam(M.paint, a.toArray(), b.toArray(), [0.05, 0.24], shade(C.cream, 0.03));
    }
  }
  // 雪盖：每坡一组，组的局部 y 即屋面法线，scale.y 就是雪厚
  const caps = [-1, 1].map(s => {
    const g = new THREE.Group(), snow = new Kit();
    g.position.copy(ridge).addScaledVector(nrm(s), DECK);
    g.rotation.x = s * PITCH;
    // 坡面局部里顺坡是 s·z：北坡把雪被绕 y 转半圈，扫掠的绕向不变
    const blanket = roofBlanket({ width: ROOF_W + 0.1, length: L - 0.02, thick: 0.24, pitch: PITCH, seed: s > 0 ? 1 : 2 });
    snow.add(M.snow, blanket, { r: [0, s > 0 ? 0 : Math.PI, 0], color: 0xffffff });
    snow.build(g);
    group.add(g);
    return g;
  });
  // 屋脊雪卷：把两坡雪被的接缝圆过去，两端在山墙处收圆
  const ridgeCap = new Kit();
  ridgeCap.add(M.snow, ridgeRoll({ width: ROOF_W + 0.04, radius: 0.2, seed: 3 }), { p: [0, 0.04, 0], color: 0xffffff });
  const rg = new THREE.Group();
  rg.position.y = RIDGE + DECK;                     // 原点放在屋脊：scale.y 只改雪厚，不把雪脊压进山墙
  ridgeCap.build(rg);
  group.add(rg);
  caps.push(rg);
  return { caps, eaveY: RIDGE - TAN * RUN - 0.02, roofTop: z => RIDGE - TAN * Math.abs(z) + DECK / Math.cos(PITCH) };
}

/* ================================================================== */
/* 防寒门斗：法伦红竖板 + 压条，自带小山墙，Z 撑门                        */
/* ================================================================== */
function buildPorch(kit) {
  const { x, w, d, h } = PORCH, z0 = FACE - 0.02, z1 = FACE + d, zc = (z0 + z1) / 2, yb = BASE - 0.05;
  const pr = Math.tan(PITCH) * (w / 2 + 0.2);
  // 地台 + 台阶
  kit.box(M.timber, [w + 0.2, 0.14, d + 0.15], [x, yb - 0.02, zc + 0.05], shade(0x7d6a57, 0.08));
  kit.box(M.timber, [w * 0.8, 0.12, 0.34], [x, 0.12, z1 + 0.3], shade(0x7d6a57, 0.1));
  kit.box(M.timber, [w * 0.8, 0.12, 0.34], [x, -0.02, z1 + 0.62], shade(0x7d6a57, 0.1));
  // 三面墙：竖板 + 压条
  kit.box(M.planks, [0.08, h, d], [x - w / 2, yb + h / 2, zc], shade(C.falu, 0.04));
  kit.box(M.planks, [0.08, h, d], [x + w / 2, yb + h / 2, zc], shade(C.falu, 0.04));
  kit.box(M.planks, [w + 0.08, h, 0.08], [x, yb + h / 2, z1], shade(C.falu, 0.04));
  for (let i = 0; i <= 6; i++) {
    const u = -w / 2 + (i / 6) * w;
    if (Math.abs(u) > 0.48) kit.box(M.paint, [0.05, h, 0.04], [x + u, yb + h / 2, z1 + 0.05], shade(C.falu, 0.12));
    const v = z0 + 0.1 + (i / 6) * (d - 0.2);
    for (const s of [-1, 1]) kit.box(M.paint, [0.04, h, 0.05], [x + s * (w / 2 + 0.05), yb + h / 2, v], shade(C.falu, 0.12));
  }
  // 小山墙三角
  const tri = new THREE.Shape([new THREE.Vector2(-w / 2 - 0.04, 0), new THREE.Vector2(w / 2 + 0.04, 0), new THREE.Vector2(0, pr - 0.12)]);
  kit.add(M.planks, new THREE.ExtrudeGeometry(tri, { depth: 0.08, bevelEnabled: false }), { p: [x, yb + h, z1 - 0.04], color: shade(C.falu, 0.04) });
  // 门：Z 撑木门 + 奶白门套 + 铁把手
  const dy = yb + 0.95;
  kit.box(M.planks, [0.82, 1.82, 0.06], [x, dy, z1 + 0.06], shade(C.door, 0.04));
  for (const yy of [-0.62, 0.62]) kit.box(M.paint, [0.78, 0.1, 0.04], [x, dy + yy, z1 + 0.11], shade(C.door, 0.1));
  kit.beam(M.paint, [x - 0.33, dy - 0.58, z1 + 0.11], [x + 0.33, dy + 0.58, z1 + 0.11], [0.09, 0.035], shade(C.door, 0.1));
  kit.box(M.paint, [1.04, 0.1, 0.1], [x, dy + 0.96, z1 + 0.07], C.cream);
  for (const s of [-1, 1]) kit.box(M.paint, [0.09, 1.9, 0.1], [x + s * 0.46, dy - 0.02, z1 + 0.07], C.cream);
  kit.ball(M.steel, 0.035, [x + 0.3, dy, z1 + 0.14], C.iron);
  // 门斗屋面：屋脊沿 z，后端插进主屋檐下
  const len = d + 0.55, slope = (w / 2 + 0.2) / Math.cos(PITCH);
  for (const s of [-1, 1]) {
    const c = [x + s * (w / 4 + 0.1), yb + h + pr / 2 - 0.02, zc + 0.05];
    kit.box(M.planks, [slope, 0.1, len], c, shade(0x5b4a3c, 0.05), [0, 0, -s * PITCH]);
    const n = new THREE.Vector3(s * Math.sin(PITCH), Math.cos(PITCH), 0), down = new THREE.Vector3(s * Math.cos(PITCH), -Math.sin(PITCH), 0);
    const top = new THREE.Vector3(...c).addScaledVector(n, 0.05).addScaledVector(down, -slope / 2);
    snowOnSlope(kit, top, n, down, { width: len + 0.06, length: slope + 0.02, thick: 0.15, pitch: PITCH, seed: 5 + s });
  }
  kit.add(M.snow, ridgeRoll({ width: len + 0.06, radius: 0.1, seed: 7 }), { p: [x, yb + h + pr + 0.02, zc + 0.05], r: [0, Math.PI / 2, 0], color: 0xffffff });
  // 门楣上一副驯鹿角
  const ay = yb + h + 0.34, az = z1 + 0.06;
  kit.box(M.timber, [0.24, 0.16, 0.05], [x, ay, az], shade(0x5a4636, 0.05));
  for (const s of [-1, 1]) {
    const pts = [[0.06, 0], [0.2, 0.12], [0.32, 0.34], [0.36, 0.56], [0.3, 0.74]].map(([u, v]) => [x + s * u, ay + v, az + 0.06 + v * 0.12]);
    for (let i = 0; i < pts.length - 1; i++) kit.rod(M.paint, pts[i], pts[i + 1], 0.026 - i * 0.003, C.antler, 6);
    for (const [i, du, dv] of [[1, 0.1, 0.12], [2, -0.06, 0.2], [3, 0.12, 0.1]]) {
      const b = pts[i];
      kit.rod(M.paint, b, [b[0] + s * du, b[1] + dv, b[2] + 0.04], 0.014, C.antler, 5);
    }
  }
  return { lamp: [x + w / 2 + 0.16, dy + 0.62, z1 + 0.18], door: [x, z1] };
}

/* ================================================================== */
/* 屋边：勒脚毛石、石砌烟囱、柴棚、雪板、铲子、墙根雪堆                   */
/* ================================================================== */
function buildSurrounds(kit, roofTop) {
  // 毛石勒脚：芯 + 外圈一颗颗石头
  kit.box(M.rock, [W + 0.25, BASE + 0.1, D + 0.25], [0, (BASE - 0.1) / 2, 0], 0xffffff);
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const wall of ['front', 'back', 'left', 'right']) {
    const len = (wall === 'front' || wall === 'back' ? W : D) + 0.2;
    for (let a = -len / 2; a < len / 2; a += 0.3 + rnd() * 0.08) {
      const r = 0.15 + rnd() * 0.05;
      kit.ball(M.boulder, r, WALLS[wall](a, 0.14 + rnd() * 0.04, 0.12), shade(0xffffff, 0.12), [1.25, 0.8 + rnd() * 0.3, 0.9], 7);
    }
  }
  // 石砌烟囱：从屋里穿出，顶上一块压檐石
  const cx = 1.25, cz = -0.5, top = RIDGE + 1.0, bottom = roofTop(cz) - 0.5;
  for (let y = bottom, i = 0; y < top; y += 0.22, i++) {
    kit.box(M.rock, [0.66 + (i % 2) * 0.04, 0.23, 0.66 + ((i + 1) % 2) * 0.04], [cx, y + 0.11, cz], shade(0xd8d4cc, 0.1));
  }
  kit.box(M.dark, [0.86, 0.08, 0.86], [cx, top + 0.04, cz], C.iron);
  kit.rod(M.steel, [cx + 0.12, top + 0.08, cz], [cx + 0.12, top + 0.32, cz], 0.07, C.iron, 10);
  kit.box(M.steel, [0.22, 0.03, 0.22], [cx + 0.12, top + 0.38, cz], C.iron);

  // 背面柴棚：四根柱 + 单坡顶，柴火码齐
  const sx = SHED.x, sz = SHED.z, sh = SHED.half - 0.05, sb = SHED.back - 0.05;
  for (const [dx, dz, hh] of [[-sh, -sb, 1.6], [sh, -sb, 1.6], [-sh, 0.4, 1.85], [sh, 0.4, 1.85]]) {
    kit.box(M.timber, [0.1, hh, 0.1], [sx + dx, hh / 2, sz + dz], shade(0x6f6255, 0.1));
  }
  kit.box(M.planks, [2.8, 0.07, 1.25], [sx, 1.78, sz], shade(0x5b4a3c, 0.06), [-0.2, 0, 0]);
  {
    const n = new THREE.Vector3(0, Math.cos(0.2), -Math.sin(0.2)), down = new THREE.Vector3(0, -Math.sin(0.2), -Math.cos(0.2));
    const top = new THREE.Vector3(sx, 1.78, sz).addScaledVector(n, 0.035).addScaledVector(down, -0.625);
    snowOnSlope(kit, top, n, down, { width: 2.86, length: 1.27, thick: 0.13, pitch: 0.2, seed: 9 });
  }
  for (let row = 0; row < 5; row++) for (let col = 0; col < 10; col++) {
    kit.add(M.bark, new THREE.CylinderGeometry(0.1, 0.11, 0.72, 7), {
      p: [sx - 1.1 + col * 0.235 + (row % 2) * 0.1, 0.12 + row * 0.19, sz], r: [Math.PI / 2, (rnd() - 0.5) * 0.12, 0], color: shade(0xffffff, 0.18)
    });
  }

  // 门斗侧面靠着一副雪板与雪杖
  const kx = PORCH.x + PORCH.w / 2 + 0.12;
  for (const [dz, lean] of [[0.35, 0.16], [0.52, 0.2]]) {
    const z = FACE + dz, len = 1.9;
    const foot = [kx + 0.36, 0.06, z], head = [kx + 0.36 - Math.sin(lean) * len, 0.06 + Math.cos(lean) * len, z];
    kit.beam(M.planks, foot, head, [0.04, 0.08], shade(C.ski, 0.06));
    kit.box(M.planks, [0.1, 0.14, 0.08], [head[0] + 0.02, head[1] + 0.03, z], shade(C.ski, 0.06), [0, 0, lean + 0.6]);
  }
  for (const dz of [0.75, 0.86]) {
    kit.rod(M.steel, [kx + 0.5, 0.0, FACE + dz], [kx + 0.06, 1.35, FACE + dz - 0.04], 0.012, 0x3a3d40, 5);
    kit.cyl(M.dark, [0.06, 0.06, 0.012, 10], [kx + 0.47, 0.1, FACE + dz], 0x2a2c2e);
  }
  // 铲子插在雪里
  kit.rod(M.timber, [2.7, 0.0, 2.6], [2.62, 1.15, 2.45], 0.02, shade(0x8d6b48, 0.05), 6);
  kit.box(M.steel, [0.24, 0.3, 0.02], [2.71, 0.08, 2.62], 0x3e4a52, [0.12, 0, 0.06]);
  kit.box(M.timber, [0.14, 0.03, 0.03], [2.62, 1.16, 2.45], shade(0x8d6b48, 0.05));
  // 墙根雪堆：迎风面(背面与左侧)堆得高；椭球在地板高度(BASE+0.1)处不得越过内墙，否则会从屋里地板下冒出来
  for (const [x, z, sx2, sy, sz2] of [[-2.85, 0.3, 0.9, 0.55, 2.4], [-2.3, -2.3, 1.5, 0.7, 0.9], [1.4, -2.15, 1.3, 0.45, 0.7], [2.75, 1.0, 0.6, 0.35, 1.6]]) {
    kit.ball(M.snow, 1, [x, 0, z], 0xffffff, [sx2, sy, sz2], 16);
  }
}

/* ================================================================== */
export function buildCabin(group) {
  const kit = new Kit();
  buildGables(kit, buildLogs(kit));
  const frames = buildWindowFrames(kit);
  const roof = buildRoof(kit, group);
  const porch = buildPorch(kit);
  buildSurrounds(kit, roof.roofTop);
  // 门灯铁架
  const [lx, ly, lz] = porch.lamp;
  kit.box(M.steel, [0.04, 0.04, 0.2], [lx, ly + 0.2, lz - 0.1], C.iron);
  kit.box(M.steel, [0.18, 0.04, 0.18], [lx, ly + 0.15, lz], C.iron);
  kit.box(M.steel, [0.2, 0.03, 0.2], [lx, ly - 0.14, lz], C.iron);
  kit.build(group);

  // 门灯：小而暖，照亮门斗与台阶
  const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.12), emissive(0xffc070, 3.5));
  bulb.position.set(lx, ly, lz);
  const lampHalo = glow(WARM, 1.1, 0.45);
  lampHalo.position.set(lx, ly, lz + 0.05);
  const lampLight = new THREE.PointLight(0xffa050, 2.4, 4.5, 1.8);
  lampLight.position.set(lx + 0.15, ly - 0.1, lz + 0.25);
  group.add(bulb, lampHalo, lampLight);

  // 屋里：真几何的房间，灯光烘进顶点；尺寸全从墙体常量推出(内墙离圆木内切面 2cm，免得和圆木打架)
  const interior = buildInterior(group, {
    xi: W / 2 - R - 0.02, zi: D / 2 - R - 0.02, floor: BASE + 0.1, ceil: Y0 - 0.02, logP: P, wall: R,
    winY: WIN_Y, pane: PANE, windows: frames, door: { x: PORCH.x }, stove: { x: 1.25, z: -0.5 }
  });

  // 窗玻璃嵌在墙厚正中，透明；屋里的房间(world/interior.js)隔着它透出来
  const panes = [], halos = [];
  frames.forEach(({ at, a, ry }, i) => {
    const out = (o, dy = 0) => new THREE.Vector3(...at(a, WIN_Y + dy, o));
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(PANE.w, PANE.h), windowMaterial([0.15, 0.85, 0.5][i]));
    pane.position.copy(out(0.0));
    pane.rotation.y = ry;
    const halo = glow(WARM, 2.6, 0.5);
    halo.position.copy(out(0.45));
    const leak = new THREE.PointLight(0xffa050, 0.5, 1.2, 2);          // 漏到自家窗洞与窗台上的那一点暖
    leak.position.copy(out(0.4, -0.1));
    group.add(pane, halo, leak);
    panes.push(pane); halos.push(halo);
  });

  const icicles = createIcicles(group, [-1, 1].map(s => ({
    a: new THREE.Vector3(-ROOF_W / 2 + 0.1, roof.eaveY, s * (RUN - 0.04)), b: new THREE.Vector3(ROOF_W / 2 - 0.1, roof.eaveY, s * (RUN - 0.04))
  })));
  // 窗光洒到门前雪地：从窗口斜向下往外打——真实的窗光照不到自己所在的那面墙
  const spill = new THREE.SpotLight(0xff9a45, 16, 10, 1.0, 0.9, 1.6);
  spill.position.set(0.75, 1.75, FACE + 0.3);
  spill.target.position.set(0.75, -0.6, FACE + 3.3);
  group.add(spill, spill.target);

  return {
    chimneyTop: new THREE.Vector3(1.25, RIDGE + 1.1, -0.5),               // 与 interior 的炉子 stove 同一根烟道
    window: panes[0], panes, halos, spill,
    footprint: FOOTPRINT,
    update() {
      icicles.update();
      interior.update();
      // 雪盖厚度跟着覆雪量：大雪压檐，回暖变薄
      const k = lerp(0.3, 1.1, U.cover.value);
      for (const g of roof.caps) g.scale.y = k;
      const f = U.flicker.value;
      lampLight.intensity = 2.4 * f;
      lampHalo.material.opacity = 0.45 * f;
    }
  };
}
