/**
 * [INPUT]: 依赖 three 的 BufferGeometry，依赖 core/math.js 的 clamp/smoothstep/valueNoise3/createRng
 * [OUTPUT]: 对外提供 roofBlanket({ width, length, thick, seed }) → 一坡屋面的雪被几何；ridgeRoll({ width, radius, seed }) → 屋脊雪卷几何
 * [POS]: world 的屋顶积雪造型。不再是"盒子 + 圆柱"：把一条闭合截面沿屋脊方向扫出来，逐列让厚度、檐口雪檐的挑出与下垂各自起伏，
 *        两端山墙处截面收成圆角——雪被因此有风吹出的波纹、檐口一段垂得深一段收得短、到山墙边自然圆下去。
 *        几何在"坡面局部坐标"里：x 沿屋脊、y 为屋面法线、z 顺坡向下；cabin.js 把它摆进每坡的雪盖组(scale.y 即雪厚)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { clamp, smoothstep, valueNoise3 } from '../core/math.js';

/* ------------------------------------------------------------------ */
/* 扫掠：xs 是列坐标，loop(x) 返回同点数的闭合截面 [[z, y], ...]           */
/* 截面顺序：顶面顺坡 → 檐鼻 → 底面回屋脊；三角形绕向令法线朝外          */
/* ------------------------------------------------------------------ */
function sweep(xs, loop) {
  const rings = xs.map(loop), n = rings[0].length;
  const pos = new Float32Array(xs.length * n * 3), idx = [];
  xs.forEach((x, i) => rings[i].forEach(([z, y], j) => pos.set([x, y, z], (i * n + j) * 3)));
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + (j + 1) % n, c = a + n, d = b + n;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** 列坐标：两端加密，山墙圆角才圆 */
const columns = (half, n) => Array.from({ length: n + 1 }, (_, i) => {
  const u = i / n * 2 - 1;
  return half * Math.sign(u) * Math.pow(Math.abs(u), 0.85);
});

/** 山墙收边：离端头 edge 米内截面按四分之一椭圆收成 0 */
const gableFalloff = (x, half, edge) => Math.sqrt(clamp((half - Math.abs(x)) / edge));

const cubic = (a, b, c, d, t) => {
  const s = 1 - t;
  return [0, 1].map(k => s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]);
};

/* ================================================================== */
/* 一坡雪被：顶面波纹 + 檐口雪檐(顺重力方向卷垂) + 平底                    */
/* gravity 是坡面局部坐标里的世界"向下"：[z 分量, y 分量]                 */
/* ================================================================== */
export function roofBlanket({ width, length, thick, pitch, seed = 0 }) {
  const half = width / 2, E = length, Z0 = -0.12;
  const gz = Math.sin(pitch), gy = -Math.cos(pitch);
  const nz = (x, z, f, o = 0) => valueNoise3(x * f + seed * 7.3, z * f + o, seed * 3.1);

  return sweep(columns(half, 120), x => {
    const f = gableFalloff(x, half, 0.2);
    // 每列一套雪檐参数：挑出 O、下垂 D——有的段垂成一道唇，有的段已经断落只剩短茬
    const lump = nz(x, 0, 0.9, 11), drape = Math.pow(nz(x, 0, 1.7, 23), 1.6);
    const O = (0.05 + 0.13 * lump) * f, D = (0.03 + 0.2 * drape) * f;
    const T = z => {
      const ridge = 0.72 + 0.28 * smoothstep(0, 0.7, z / E);            // 屋脊被风刮薄
      const dunes = 1 + 0.22 * (nz(x, z, 1.1, 5) - 0.5) * 2;              // 风吹出的大波
      const dimple = 0.025 * (nz(x, z, 7, 41) - 0.5);                      // 细碎的凹凸
      return Math.max(0, thick * ridge * dunes + dimple) * f;
    };
    const Te = T(E);
    const pts = [];
    // 1) 顶面：从屋脊一路顺坡到檐口
    for (let k = 0; k <= 26; k++) { const z = Z0 + (E - 0.08 - Z0) * k / 26; pts.push([z, T(z)]); }
    // 2) 雪檐外鼻：越过檐口往外鼓，再顺重力卷下去到垂尖
    const tip = [E + O + D * gz, Te * 0.15 + D * gy];
    const top = [E - 0.08, Te];
    for (let k = 1; k <= 12; k++) pts.push(cubic(top, [E + O * 0.8, Te * 1.02], [E + O + D * gz * 0.8, Te * 0.5], tip, k / 12));
    // 3) 雪檐里侧：从垂尖收回到檐口底下
    const under = [E - 0.02, -0.01];
    for (let k = 1; k <= 8; k++) pts.push(cubic(tip, [tip[0] - 0.04 * f, tip[1] + 0.02], [E + 0.03, -0.02 * f], under, k / 8));
    // 4) 平底回到屋脊
    for (let k = 1; k <= 4; k++) pts.push([E - 0.02 + (Z0 - E + 0.02) * k / 4, -0.01]);
    // 5) 屋脊端立面：底 → 顶（与第 1 段首点闭合）
    pts.push([Z0, T(Z0) * 0.5]);
    return pts;
  });
}

/* ================================================================== */
/* 屋脊雪卷：圆截面沿屋脊扫，半径逐列起伏，两端收圆                        */
/* ================================================================== */
export function ridgeRoll({ width, radius, seed = 0 }) {
  const half = width / 2, N = 18;
  return sweep(columns(half, 90), x => {
    const f = gableFalloff(x, half, 0.22);
    const r = radius * (0.8 + 0.4 * valueNoise3(x * 1.3 + seed, 0, 5)) * f;
    return Array.from({ length: N }, (_, j) => {
      const a = j / N * Math.PI * 2;
      return [Math.cos(a) * r * 1.15, Math.sin(a) * r * 0.8];
    });
  });
}
