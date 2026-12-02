/**
 * [INPUT]: 无外部依赖
 * [OUTPUT]: 对外提供 TAU / clamp / lerp / smoothstep / damp / wrapAngle / createRng / valueNoise2 / valueNoise3 / fbm2
 * [POS]: core 的数学基座，被 world/* 的程序化建模与 camera/* 的阻尼插值消费；GLSL 侧的对应噪声在 render/glsl.js
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

export const TAU = Math.PI * 2;

export const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

/** 与 GLSL smoothstep 同义，允许 e0 > e1 做反向过渡 */
export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** 帧率无关的指数趋近：rate 越大越快 */
export const damp = (current, target, rate, dt) => lerp(current, target, 1 - Math.exp(-rate * dt));

export const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

/* ------------------------------------------------------------------ */
/* 可复现随机数：xorshift32，同一种子 → 同一座岛                         */
/* ------------------------------------------------------------------ */
export function createRng(seed = 1) {
  let s = (seed >>> 0) || 0x9e3779b9;
  const next = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  next.range = (a, b) => a + next() * (b - a);
  next.pick = arr => arr[Math.floor(next() * arr.length)];
  next.sign = () => (next() < 0.5 ? -1 : 1);
  return next;
}

/* ------------------------------------------------------------------ */
/* 值噪声：建模用，不追求速度                                            */
/* ------------------------------------------------------------------ */
function lattice(ix, iy, iz) {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(iz, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
const fade = t => t * t * (3 - 2 * t);

export function valueNoise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
  const plane = k => lerp(
    lerp(lattice(ix, iy, k), lattice(ix + 1, iy, k), fx),
    lerp(lattice(ix, iy + 1, k), lattice(ix + 1, iy + 1, k), fx), fy);
  return lerp(plane(iz), plane(iz + 1), fz);
}

export const valueNoise2 = (x, y) => valueNoise3(x, y, 0.5);

/** 分形叠加，返回约 [0,1] */
export function fbm2(x, y, octaves = 4) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(x, y);
    norm += amp;
    x = x * 2.03 + 17.1; y = y * 2.03 - 9.4; amp *= 0.5;
  }
  return sum / norm;
}
