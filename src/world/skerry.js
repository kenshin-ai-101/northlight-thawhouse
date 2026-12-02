/**
 * [INPUT]: 依赖 three 与 BufferGeometryUtils.toCreasedNormals，依赖 core/math.js 的噪声/随机，依赖 render/materials.js 的 M，依赖 ./kit.js
 * [OUTPUT]: 对外提供 shoreRadius(a)、SHORE_GLSL、heightAt(x,z)、SITES(建筑落点)、boulderGeometry、slabGeometry(冰板，碎冰共用)、createSkerry(scene)
 * [POS]: world 的地基——一块被雪盖住的玄武岩礁。岸线函数在 JS 与 GLSL 各写一份且必须同形：
 *        海面靠它画浅滩与浪花，建筑靠 heightAt 落地；改一边必须改另一边。礁石入水处叠一圈翘起的岸冰(栈桥上岸处留口)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm2, valueNoise3, smoothstep, lerp, createRng, TAU } from '../core/math.js';
import { M } from '../render/materials.js';
import { Kit, shade } from './kit.js';

/* ------------------------------------------------------------------ */
/* 岸线：方位角的整数倍正弦叠加，绕一圈自然闭合                          */
/* ------------------------------------------------------------------ */
const R0 = 10.5;
export const shoreRadius = a => R0 * (1 + 0.08 * Math.sin(2 * a + 0.7) + 0.05 * Math.sin(5 * a + 2.1) + 0.03 * Math.sin(11 * a + 0.4));
export const SHORE_GLSL = /* glsl */`
float shoreRadius(float a){ return ${R0.toFixed(2)} * (1.0 + 0.08 * sin(2.0 * a + 0.7) + 0.05 * sin(5.0 * a + 2.1) + 0.03 * sin(11.0 * a + 0.4)); }`;

/* ------------------------------------------------------------------ */
/* 建筑落点：平台在地形里被"削平"，建筑再按平台高度落地                  */
/* ------------------------------------------------------------------ */
export const SITES = {
  lighthouse: { x: -5.2, z: -1.4, r: 2.5 },   // 离小屋 7.1m 且偏西：主视角里塔与屋左右分开，不叠在一起
  cottage: { x: 1.9, z: -1.2, r: 3.2 },
  landing: { x: 2.2, z: 6.4, r: 1.8 }        // 栈桥上岸处
};

function rawHeight(x, z) {
  const a = Math.atan2(x, z), u = Math.hypot(x, z) / shoreRadius(a);
  // 岸的陡缓随方位变化：有的地方是崖，有的地方是缓缓入水的岩架
  const steep = smoothstep(0.35, 0.7, fbm2(Math.sin(a) * 1.3 + 4, Math.cos(a) * 1.3 - 1, 3));
  const inside = smoothstep(1.06, lerp(0.5, 0.9, steep), u);      // 1 = 礁顶，0 = 海底
  const lumps = fbm2(x * 0.19 + 3.1, z * 0.19 - 2.3, 4);
  const crag = 1 - Math.abs(fbm2(x * 0.52 - 5, z * 0.52 + 8, 3) * 2 - 1);
  const knoll = 1.6 * Math.exp(-((x - SITES.lighthouse.x) ** 2 + (z - SITES.lighthouse.z) ** 2) / 13);
  let h = -1.9 + inside * (1.9 + 0.35 + 1.5 * lumps * lumps + 0.55 * crag * inside + knoll);
  // 少量层状台阶：玄武岩的节理感
  const step = 0.38, f = ((h / step) % 1 + 1) % 1;
  return lerp(h, (Math.floor(h / step) + smoothstep(0.6, 1, f)) * step, 0.22 * inside);
}

/** 平台高度在第一次查询时冻结，保证削平的地形与落地的建筑永远对齐 */
const padHeight = {};
for (const [k, s] of Object.entries(SITES)) padHeight[k] = rawHeight(s.x, s.z);

export function heightAt(x, z) {
  let h = rawHeight(x, z);
  for (const [k, s] of Object.entries(SITES)) {
    const w = smoothstep(s.r * 1.6, s.r, Math.hypot(x - s.x, z - s.z));
    h = lerp(h, padHeight[k], w);
  }
  return h;
}

/* ------------------------------------------------------------------ */
/* 地形网格：极坐标格，径向从中心铺到岸线外 25%                          */
/* ------------------------------------------------------------------ */
function terrainGeometry() {
  const rings = 78, spokes = 180, pos = [], idx = [];
  pos.push(0, heightAt(0, 0), 0);
  for (let i = 1; i <= rings; i++) {
    const t = Math.pow(i / rings, 0.85) * 1.25;
    for (let j = 0; j < spokes; j++) {
      const a = (j / spokes) * TAU, R = shoreRadius(a) * t;
      const x = Math.sin(a) * R, z = Math.cos(a) * R;
      pos.push(x, heightAt(x, z), z);
    }
  }
  for (let j = 0; j < spokes; j++) idx.push(0, 1 + j, 1 + ((j + 1) % spokes));
  for (let i = 1; i < rings; i++) {
    const a0 = 1 + (i - 1) * spokes, a1 = 1 + i * spokes;
    for (let j = 0; j < spokes; j++) {
      const j1 = (j + 1) % spokes;
      idx.push(a0 + j, a1 + j, a1 + j1, a0 + j, a1 + j1, a0 + j1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return toCreasedNormals(g, 0.55);
}

/* ------------------------------------------------------------------ */
/* 卵石与离岸小礁：噪声捏过的二十面体，折痕法线保留岩面棱角             */
/* ------------------------------------------------------------------ */
export function boulderGeometry(seed, rough = 0.42) {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    const k = 1 + (valueNoise3(v.x * 1.6 + seed, v.y * 1.6, v.z * 1.6 - seed) - 0.5) * rough * 2;
    v.multiplyScalar(k);
    v.y = v.y > 0 ? v.y * 0.72 : v.y;                             // 上半压扁：被冰雪磨过
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return toCreasedNormals(g, 0.5);
}

/* ------------------------------------------------------------------ */
/* 冰板：锯齿多边形挤出 + 倒角，侧壁按高度起伏出层理与棱面              */
/* 顶面平、侧面陡——碎冰与岸冰共用；吃水深浅写进顶点色(水下发暗发青)     */
/* ------------------------------------------------------------------ */
export function slabGeometry(seed, { sides = 10, jag = 0.3, depth = 0.5, top = 0.16 } = {}) {
  const rng = createRng(Math.floor(seed * 997) + 17), pts = [];
  for (let i = 0; i < sides; i++) {
    const a = (i + rng.range(-0.32, 0.32)) / sides * TAU, r = 1 - jag * rng();
    pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
  }
  const bevel = 0.07;
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), {
    depth, steps: 3, bevelEnabled: true, bevelThickness: bevel, bevelSize: 0.06, bevelSegments: 1
  });
  g.rotateX(-Math.PI / 2);                                         // 挤出方向 → +y
  g.translate(0, top - depth - bevel, 0);
  g.deleteAttribute('uv'); g.deleteAttribute('normal'); g.clearGroups();
  const p = g.attributes.position, colors = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // 噪声只取决于位置：共点的顶点位移一致，网格不会裂
    const k = 1 + (valueNoise3(x * 2.3 + seed, y * 6.5, z * 2.3 - seed) - 0.5) * 0.24 + (valueNoise3(x * 7, y * 14, z * 7) - 0.5) * 0.06;
    p.setXYZ(i, x * k, y, z * k);
    const wet = smoothstep(top - 0.55, top - 0.02, y);
    colors.push(lerp(0.5, 1.05, wet), lerp(0.76, 1.08, wet), lerp(0.88, 1.1, wet));
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return toCreasedNormals(g, 0.5);
}

/* 岸冰：沿岸线叠一圈翘起的冰板，礁石像是从冻住的海里拱出来；栈桥上岸处留口 */
function shoreIce(kit, rng) {
  const n = 34, landA = Math.atan2(SITES.landing.x, SITES.landing.z);
  for (let j = 0; j < n; j++) {
    const a = (j + rng.range(-0.3, 0.3)) / n * TAU;
    if (Math.abs(Math.atan2(Math.sin(a - landA), Math.cos(a - landA))) < 0.26) continue;
    let r = shoreRadius(a) * 1.1;                                  // 从海里沿射线往回找礁石出水处
    while (r > shoreRadius(a) * 0.5 && heightAt(Math.sin(a) * r, Math.cos(a) * r) < 0.05) r -= 0.1;
    r += rng.range(-0.2, 0.5);
    const tang = rng.range(1.3, 2.1), rad = rng.range(0.9, 1.5), up = rng.range(1.2, 2.4);
    kit.add(M.ice, slabGeometry(j * 1.37 + 5, { sides: 9, jag: 0.25, depth: 0.55 }), {
      p: [Math.sin(a) * r, rng.range(0.02, 0.22), Math.cos(a) * r], s: [tang, up, rad],
      r: [rng.range(-0.12, 0.06), a, rng.range(-0.08, 0.08)], color: null
    });
  }
}

export function createSkerry(scene) {
  const group = new THREE.Group();
  const kit = new Kit();
  kit.add(M.rock, terrainGeometry(), { color: 0xffffff });

  const rng = createRng(913);
  // 岸边：半浸水的乱石
  for (let i = 0; i < 34; i++) {
    const a = rng() * TAU, u = rng.range(0.93, 1.1), R = shoreRadius(a) * u;
    const x = Math.sin(a) * R, z = Math.cos(a) * R, s = rng.range(0.3, 0.95);
    if (Math.hypot(x - SITES.landing.x, z - SITES.landing.z) < 3) continue;   // 给栈桥让路
    kit.add(M.boulder, boulderGeometry(i * 3.7), {
      p: [x, Math.max(heightAt(x, z), -0.5) - s * 0.25, z], s: [s * rng.range(0.9, 1.5), s, s * rng.range(0.9, 1.4)],
      r: [0, rng() * TAU, 0], color: shade(0xffffff, 0.12)
    });
  }
  shoreIce(kit, rng);
  // 离岸小礁
  for (const [x, z, s] of [[-17, -6, 1.9], [-15.5, -8.5, 1.1], [15, -11, 1.5], [19, 4, 1.1], [-12, 13, 0.9]]) {
    kit.add(M.boulder, boulderGeometry(x + z, 0.45), { p: [x, -0.15, z], s: [s * 1.6, s * 1.1, s * 1.3], r: [0, x, 0] });
  }
  kit.build(group);
  scene.add(group);
  return group;
}
