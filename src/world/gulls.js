/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit(color:null 保留顶点色)，依赖 render/materials.js 的 M.feather，
 *          依赖 core/math.js 的 lerp/smoothstep/damp/createRng/TAU，依赖 core/state.js 的 climate.wind/snow
 * [OUTPUT]: 对外提供 createFlock(scene, lamp) → update(dt, t)(附 update.follow() → {position, velocity, quaternion})、perchGull(parent, at, yaw, seed, scale) → update(dt, t)
 * [POS]: world 的海鸥。外形是放样出的流线身体 + 肩/肘两段关节的翅膀，羽色全部写在顶点色里
 *        (灰背白腹、白色后缘、黑色初级飞羽与白镜斑、浅色翼下)，不靠贴图。
 *        飞行的盘旋在灯塔周围、振翅与长滑翔交替；停栖的站在浮标和小船上，会转头、偶尔伸翅。被 life.js 装配
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit } from './kit.js';
import { M } from '../render/materials.js';
import { lerp, smoothstep, damp, createRng, TAU } from '../core/math.js';
import { climate } from '../core/state.js';

const V3 = THREE.Vector3;

/* ------------------------------------------------------------------ */
/* 羽色：成年银鸥的配色                                                */
/* ------------------------------------------------------------------ */
const C = {
  white: new THREE.Color(0xe9eae6), under: new THREE.Color(0xd5dade),
  mantle: new THREE.Color(0x7d8794), mantleDeep: new THREE.Color(0x6a7480), underInk: new THREE.Color(0x3a3d44),
  black: new THREE.Color(0x141519), mirror: new THREE.Color(0xe2e3df),
  bill: new THREE.Color(0xe0aa22), gonys: new THREE.Color(0xc0331f), leg: new THREE.Color(0xd99a7a),
  eye: new THREE.Color(0x0c0c10)
};
const _c = new THREE.Color();

/* 放样：沿 +z 走的一条路径扫出圆截面，逐顶点上色 */
function loft(path, radius, colorAt, { squash = 1, nt = 24, nr = 16 } = {}) {
  const pos = [], col = [], idx = [], up0 = new V3(0, 1, 0);
  for (let i = 0; i <= nt; i++) {
    const t = i / nt, p = path(t), tan = path(Math.min(1, t + 0.01)).sub(path(Math.max(0, t - 0.01))).normalize();
    const side = up0.clone().cross(tan).normalize(), up = tan.clone().cross(side).normalize(), r = radius(t);
    for (let j = 0; j <= nr; j++) {
      const f = (j / nr) * TAU;
      const q = p.clone().addScaledVector(side, Math.cos(f) * r).addScaledVector(up, Math.sin(f) * r * squash);
      pos.push(q.x, q.y, q.z);
      const c = colorAt(t, f); col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < nt; i++) for (let j = 0; j < nr; j++) {
    const a = i * (nr + 1) + j, b = a + nr + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/* 分段插值的截面半径 */
const profile = stops => t => {
  for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) {
    const [a, va] = stops[i - 1], [b, vb] = stops[i];
    return lerp(va, vb, smoothstep(a, b, t));
  }
  return stops[stops.length - 1][1];
};

/* 薄片：平面轮廓挤出成单色小片（尾羽、蹼） */
function sheet(points, paint, depth = 0.006) {
  const s = new THREE.Shape();
  points.forEach(([x, z], i) => (i ? s.lineTo(x, z) : s.moveTo(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 1 });   // 本身即非索引
  g.rotateX(Math.PI / 2);
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const c = paint(p.getX(i), p.getZ(i), n.getY(i) < -0.5);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/* 翼面：沿翼展(u)与翼弦(v)细分的拱形薄壳。前缘厚、后缘薄、截面上拱——
 * 细分是为了让羽色分区(黑翼尖、白镜斑、白后缘)落在顶点上，而不是被几个大三角形插值糊掉
 * edge: [[x, 前缘z, 后缘z], ...] 按 x 递增；paint(x, v, 朝下?) 给颜色 */
function wingSurface(edge, side, paint, { nu = 10, nv = 6, camber = 0.012, thick = 0.008 } = {}) {
  const at = x => {
    for (let i = 1; i < edge.length; i++) if (x <= edge[i][0] + 1e-6) {
      const [x0, l0, t0] = edge[i - 1], [x1, l1, t1] = edge[i], k = (x - x0) / (x1 - x0 || 1);
      return [lerp(l0, l1, k), lerp(t0, t1, k)];
    }
    return edge[edge.length - 1].slice(1);
  };
  const span = edge[edge.length - 1][0], pos = [], col = [], idx = [];
  for (const below of [false, true]) {
    const base = pos.length / 3;
    for (let i = 0; i <= nu; i++) {
      const x = (i / nu) * span, [lead, trail] = at(x), taper = 1 - 0.6 * (i / nu);
      for (let j = 0; j <= nv; j++) {
        const v = j / nv, arch = Math.sin(Math.PI * Math.pow(v, 0.7));   // 最高点靠前缘
        const y = camber * taper * arch - (below ? thick * taper * arch : 0);
        pos.push(x * side, y, lerp(lead, trail, v));
        const c = paint(x, v, below); col.push(c.r, c.g, c.b);
      }
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = base + i * (nv + 1) + j, b = a + nv + 1;
      // 上表面朝 +y、下表面朝 -y；镜像到左翼时绕序随之翻转
      const flip = below !== (side < 0);
      if (flip) idx.push(a, a + 1, b, b, a + 1, b + 1); else idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* 身体轮廓：放样与收拢翅膀共用，翅膀才能刚好贴住身侧 */
const BODY = { z0: -0.21, z1: 0.175, r: profile([[0, 0.006], [0.28, 0.047], [0.62, 0.074], [0.86, 0.044], [1, 0.026]]) };
const bodyRadius = z => BODY.r(Math.min(1, Math.max(0, (z - BODY.z0) / (BODY.z1 - BODY.z0))));

/* 收拢的翅膀：一片竖着贴在身侧的弧面，从肩部斜向后延伸，翼尖在尾羽上方交叉。
 * 上缘灰、下缘一道白(三级飞羽)、后段黑并带两枚白点(初级飞羽羽尖) */
function foldedWing(side) {
  const nu = 16, nv = 5, pos = [], col = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu, z = lerp(0.07, -0.37, u);
    const h = 0.068 * (1 - u * u) + 0.008, top = lerp(0.052, 0.03, u);
    const x = Math.max(bodyRadius(z) * 0.96 + 0.006, lerp(0.02, -0.004, smoothstep(0.75, 1, u)));
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      pos.push(side * (x + 0.008 * Math.sin(Math.PI * v) * (1 - u)), top - v * h, z);
      const ink = smoothstep(0.58, 0.66, u);
      const dots = Math.max(1 - smoothstep(0.012, 0.025, Math.abs(u - 0.78)), 1 - smoothstep(0.012, 0.025, Math.abs(u - 0.97))) * smoothstep(0.2, 0.5, v);
      _c.copy(C.mantle).lerp(C.white, smoothstep(0.7, 0.95, v) * (1 - ink)).lerp(C.black, ink).lerp(C.mirror, dots * ink);
      col.push(_c.r, _c.g, _c.b);
    }
  }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * (nv + 1) + j, b = a + nv + 1;
    if (side > 0) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const node = (parent, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };

/* ------------------------------------------------------------------ */
/* 一只海鸥：头朝 +z，翼展约 1.3m                                       */
/* ------------------------------------------------------------------ */
function buildGull(parent) {
  const g = node(parent), k = new Kit();
  // 身体：背上一块灰色披风，向腹部柔和过渡
  k.add(M.feather, loft(
    t => new V3(0, 0, lerp(BODY.z0, BODY.z1, t)),
    BODY.r,
    (t, f) => _c.copy(C.white).lerp(C.mantle, smoothstep(0.05, 0.45, Math.sin(f)) * smoothstep(0.8, 0.62, t) * smoothstep(0.02, 0.2, t)),
    { squash: 0.92 }
  ), { color: null });
  // 头：额头低平、向前拉长；喙长而壮，上喙前端下钩，下喙近端一点红斑
  k.ball(M.feather, 0.04, [0, 0.034, 0.19], C.white, [0.92, 0.86, 1.3], 16);
  k.add(M.feather, new THREE.CylinderGeometry(0.0085, 0.013, 0.06, 10), { p: [0, 0.03, 0.258], r: [Math.PI / 2 + 0.06, 0, 0], s: [0.8, 1, 1.15], color: C.bill });
  k.add(M.feather, new THREE.ConeGeometry(0.0085, 0.018, 8), { p: [0, 0.026, 0.294], r: [Math.PI / 2 + 0.7, 0, 0], s: [0.8, 1, 1], color: C.bill });
  k.ball(M.feather, 0.0055, [0, 0.022, 0.277], C.gonys, [0.9, 1.1, 1.4], 6);
  for (const s of [-1, 1]) k.ball(M.feather, 0.0048, [s * 0.031, 0.047, 0.213], C.eye, [1, 1, 1], 6);
  // 尾：白色扇形
  k.add(M.feather, sheet([[-0.018, -0.15], [-0.075, -0.3], [0, -0.325], [0.075, -0.3], [0.018, -0.15]], () => C.white), { p: [0, 0.012, 0], color: null });
  k.build(g, { cast: false, receive: false });

  // 脚：飞行时收起，停栖时放下
  const feet = node(g), legs = new Kit();
  for (const s of [-1, 1]) {
    legs.rod(M.feather, [s * 0.027, -0.045, 0], [s * 0.029, -0.128, 0.012], 0.0055, C.leg, 5);
    legs.add(M.feather, sheet([[-0.018, 0.045], [0.018, 0.045], [0, -0.008]], () => C.leg, 0.004), { p: [s * 0.029, -0.127, 0.012], color: null });
  }
  legs.build(feet, { cast: false, receive: false });

  // 翅膀：肩(臂翼，灰 + 白色后缘) → 肘(手翼，灰渐黑 + 白镜斑)；翼下一律偏浅
  const wings = [1, -1].map(side => {
    const shoulder = node(g, side * 0.045, 0.026, 0.025), elbow = node(shoulder, side * 0.3, 0, 0);
    // 臂翼：背灰，后缘一道白（次级飞羽白端）；翼下近白
    const arm = (x, v, below) => _c.copy(below ? C.under : C.mantle).lerp(C.white, smoothstep(0.72, 0.95, v) * (below ? 0.6 : 0.95));
    // 手翼：灰向翼尖转黑；黑区里一枚白镜斑，最外侧羽尖再点一点白
    const hand = (x, v, below) => {
      const ink = smoothstep(0.24, 0.33, x) * (1 - 0.5 * smoothstep(0.75, 1, v) * (1 - smoothstep(0.3, 0.36, x)));
      const spot = 1 - smoothstep(0.35, 0.75, Math.hypot((x - 0.405) / 0.022, (v - 0.55) / 0.3));
      const tip = smoothstep(0.436, 0.45, x);
      _c.copy(below ? C.under : C.mantleDeep).lerp(below ? C.underInk : C.black, ink);
      return _c.lerp(C.mirror, Math.max(spot, tip * 0.8));
    };
    const a = new Kit();
    a.add(M.feather, wingSurface([[0, 0.068, -0.1], [0.14, 0.092, -0.095], [0.3, 0.078, -0.058]], side, arm, { nu: 6, camber: 0.014, thick: 0.012 }), { color: null });
    a.build(shoulder, { cast: false, receive: false });
    const b = new Kit();
    b.add(M.feather, wingSurface([[0, 0.078, -0.06], [0.14, 0.062, -0.07], [0.27, 0.018, -0.066], [0.38, -0.028, -0.082], [0.45, -0.088, -0.094]], side, hand, { nu: 14, camber: 0.01, thick: 0.007 }), { color: null });
    b.build(elbow, { cast: false, receive: false });
    return { side, shoulder, elbow };
  });
  // 收拢的一对，默认隐藏；停栖时显示
  const folded = node(g), f = new Kit();
  for (const side of [1, -1]) f.add(M.feather, foldedWing(side), { color: null });
  f.build(folded, { cast: false, receive: false });
  folded.visible = false;
  g.rotation.order = 'YXZ';
  g.name = 'gull';                                                  // 调试时可按名字从场景里找
  return { g, feet, wings, folded };
}

/* ------------------------------------------------------------------ */
/* 盘旋的鸥群：绕灯塔转圈，振翅一阵、长滑一阵；风大扇得更勤             */
/* ------------------------------------------------------------------ */
export function createFlock(scene, lamp) {
  const rng = createRng(808);
  const birds = Array.from({ length: 7 }, (_, i) => {
    const bird = buildGull(scene);
    bird.feet.visible = false;
    bird.g.scale.setScalar(rng.range(0.95, 1.2));
    return Object.assign(bird, {
      cx: lamp.x + rng.range(-3, 4), cz: lamp.z + rng.range(-4, 3), radius: rng.range(6.5, 15),
      height: Math.max(4.5, lamp.y + rng.range(-4.5, 2.5)), speed: rng.range(1.7, 2.5) * (i % 3 ? 1 : -1),
      a: rng() * TAU, phase: rng() * TAU, flap: rng() * TAU, effort: 0.5
    });
  });
  const prev = new V3(), vel = new V3();
  const update = (dt, t) => {
    const lead = birds[0].g.position;
    prev.copy(lead);
    const wind = climate.wind, storm = climate.snow > 0.75;
    birds.forEach((b, i) => {
      b.g.visible = !(storm && i > 2);                                 // 暴风雪里只剩三只还在飞
      b.a += dt * b.speed / b.radius;
      const dir = Math.sign(b.speed), bob = Math.sin(b.a * 1.7 + b.phase);
      b.g.position.set(b.cx + Math.cos(b.a) * b.radius, b.height * (1 - 0.3 * climate.snow) + bob * 0.75, b.cz + Math.sin(b.a) * b.radius);
      // 航向沿切线；爬升时抬头、下滑时低头；盘旋时向圆心侧倾
      b.g.rotation.set(-Math.cos(b.a * 1.7 + b.phase) * 0.1, Math.atan2(-Math.sin(b.a) * dir, Math.cos(b.a) * dir), dir * (0.3 + 0.08 * bob));
      // 一阵振翅、一段滑翔：effort 平滑地在两者之间切换
      b.effort = damp(b.effort, Math.sin(t * 0.43 + b.phase * 2) + 0.8 * wind > 0.15 ? 1 : 0.06, 3, dt);
      b.flap += dt * (8.5 + 3 * wind) * (0.35 + 0.65 * b.effort);
      for (const w of b.wings) {
        // 手翼比臂翼慢约 1 弧度：下拍时翼尖最后到位，上挑时手翼先折回
        w.shoulder.rotation.set(0, 0, w.side * (0.1 + b.effort * 0.58 * Math.sin(b.flap)));
        w.elbow.rotation.set(0, w.side * -0.05, w.side * (-0.08 + b.effort * 0.52 * Math.sin(b.flap - 0.95)));
      }
    });
    if (dt > 0) vel.subVectors(lead, prev).divideScalar(dt);
  };
  // 相机"骑海鸥"用：领头那只的位置与速度（引用语义，每帧原地更新）
  update.follow = () => ({ position: birds[0].g.position, velocity: vel, quaternion: birds[0].g.quaternion });
  return update;
}

/* ------------------------------------------------------------------ */
/* 停栖的一只：翅膀折贴身侧，左右张望，偶尔伸展一下翅膀                 */
/* ------------------------------------------------------------------ */
export function perchGull(parent, at, yaw, seed = 1, scale = 1) {
  const bird = buildGull(parent);
  bird.g.position.copy(at);
  bird.g.scale.setScalar(scale);                                    // 父级缩放过(浮标)时在这里抵消
  bird.g.rotation.y = yaw;
  const phase = seed * 2.7;
  return (dt, t) => {
    const look = Math.sin(t * 0.31 + phase) + Math.sin(t * 0.77 + phase * 3) * 0.5;
    const stretch = Math.max(0, Math.sin(t * 0.13 + phase * 2) - 0.96) * 25;   // 约每 48 秒伸一次翅，持续一秒多
    bird.g.rotation.y = damp(bird.g.rotation.y, yaw + Math.round(look) * 0.45, 3, dt);   // 转头是一下一下的，不是匀速扫
    bird.g.position.y = at.y + Math.max(0, Math.sin(t * 1.9 + phase)) * 0.004;
    // 平时收翅(贴身的那对)；伸展的一两秒里换成关节翅膀张开
    const open = stretch > 0.02;
    bird.folded.visible = !open;
    for (const w of bird.wings) {
      w.shoulder.visible = open;
      w.shoulder.rotation.set(0, w.side * lerp(1.47, 0.15, stretch), w.side * (stretch * (0.8 + 0.3 * Math.sin(t * 9)) - 0.1));
      w.elbow.rotation.set(0, w.side * 0.12 * (1 - stretch), w.side * -0.05);
    }
  };
}
