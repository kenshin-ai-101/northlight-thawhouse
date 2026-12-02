/**
 * [INPUT]: 依赖 three 与 mergeGeometries，依赖 ./kit.js 的 projectUV，依赖 render/textures.js 的 PHOTO.planks/SPRITE.puff，
 *          依赖 render/renderer.js 的 noReflect，依赖 core/state.js 的 U(flicker/time)，依赖 core/math.js 的 smoothstep/createRng
 * [OUTPUT]: 对外提供 buildInterior(group, room) → { update() }；room 由 cabin.js 给出 { xi, zi, floor, ceil, logP, winY, pane, windows[{at,a,ry}], door, stove }
 * [POS]: world/cabin 的"屋里"：一间真几何的守塔人小屋——铸铁炉+铜壶(冒汽)、窗边桌(油灯/搪瓷杯/面包/刀)、吊灯、
 *        背墙搁架(罐/书/铁盒)、挂钟、海图、绳圈、条纹毛毯床铺、雨衣挂钉与靴、碎布地毯、束起的红格窗帘。
 *        四盏室内灯的光在建模时一次烘进顶点色(零实时灯)，全部零件合并成一个 Mesh；只有火、灯焰、壶汽每帧动。
 *        墙/地/顶都是朝内的单面，从窗外看进来时近侧墙自动剔除；不入倒影
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { projectUV } from './kit.js';
import { PHOTO, SPRITE } from '../render/textures.js';
import { noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { smoothstep, createRng } from '../core/math.js';

const V3 = THREE.Vector3;
const rnd = createRng(31);

/* ------------------------------------------------------------------ */
/* 烘光材质：顶点色 = 底色 × 室内灯光；木料再乘一层照片木纹；原木墙叠圆木层影 */
/* ------------------------------------------------------------------ */
function roomMaterial(logP, floor) {
  return new THREE.ShaderMaterial({
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTex: { value: PHOTO.planks.map }, uFlicker: U.flicker },
    vertexShader: /* glsl */`
      attribute vec4 tint; varying vec4 vTint; varying vec2 vUv; varying float vY;
      #include <fog_pars_vertex>
      void main(){
        vTint = tint; vUv = uv; vY = position.y;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex; uniform float uFlicker;
      varying vec4 vTint; varying vec2 vUv; varying float vY;
      #include <fog_pars_fragment>
      float lum(vec3 c){ return dot(c, vec3(0.30, 0.59, 0.11)); }
      void main(){
        // 木纹：本像素亮度 / 整张图的平均亮度(取最粗一级 mip)，只留纹理起伏不改色
        float grain = vUv.x < -5.0 ? 1.0 : clamp(lum(texture2D(uTex, vUv).rgb) / max(lum(texture2D(uTex, vUv, 12.0).rgb), 0.02), 0.3, 1.9);
        // 原木墙：每一层圆木中间鼓、上下缝暗
        float c = fract((vY - ${floor.toFixed(3)}) / ${logP.toFixed(3)});
        float logs = mix(1.0, 0.42 + 0.58 * sqrt(sin(c * 3.14159)), vTint.a);
        gl_FragColor = vec4(vTint.rgb * mix(1.0, grain, 0.7) * logs * uFlicker, 1.0);
        #include <fog_fragment>
      }`,
    fog: true
  });
}

/* ------------------------------------------------------------------ */
/* 工厂                                                                */
/* ------------------------------------------------------------------ */
export function buildInterior(group, room) {
  const { xi, zi, floor: F, ceil, logP, winY, pane, windows, door, stove: S } = room;
  // 四盏灯：吊灯(主)、炉膛(橙红、低)、桌上油灯、床头蜡烛
  const LIGHTS = [
    { p: new V3(0.15, 1.98, 0.55), c: [3.1, 1.75, 0.7] },
    { p: new V3(S.x, F + 0.34, S.z + 0.45), c: [1.9, 0.6, 0.11] },
    { p: new V3(-0.05, F + 0.98, 0.72), c: [1.0, 0.56, 0.2] },
    { p: new V3(-1.62, F + 0.86, -1.32), c: [0.55, 0.3, 0.09] }
  ];
  const TIMBER = new Set([0x8a5a34, 0xa97a49, 0x7a5232, 0x5a381f, 0x9c6635, 0x6b4222, 0x8a5a30]);
  const bits = [];
  const v = new V3(), n = new V3(), d = new V3();

  /** 一个零件：变换 → 木纹 UV → 逐顶点烘光。faces[i] 可逐三角形改底色(格子布)，顺序同 index */
  function lit(geometry, hex, { p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], q = null, glow = 0, logs = 0, faces = null } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().compose(new V3(...p), q || new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), new V3(...s)));
    projectUV(g, 1.4);
    if (!TIMBER.has(hex)) g.attributes.uv.array.fill(-10);
    const pos = g.attributes.position, nor = g.attributes.normal, out = new Float32Array(pos.count * 4);
    const base = new THREE.Color(hex), tri = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const col = faces ? tri.set(faces[(i / 3) | 0]) : base;
      v.fromBufferAttribute(pos, i); n.fromBufferAttribute(nor, i).normalize();
      let lr = 0.15 + glow * 2, lg = 0.085 + glow * 2, lb = 0.06 + glow * 2;
      for (const L of LIGHTS) {
        d.subVectors(L.p, v); const dist = d.length() || 1;
        const f = (0.28 + 0.72 * Math.max(0, n.dot(d) / dist)) / (0.3 + dist * dist * 1.3);
        lr += L.c[0] * f; lg += L.c[1] * f; lb += L.c[2] * f;
      }
      // 墙角与踢脚线聚影
      const ao = 0.55 + 0.45 * smoothstep(0, 0.45, Math.min(v.y - F + 0.12, xi - Math.abs(v.x) + 0.1, zi - Math.abs(v.z) + 0.1, ceil - v.y + 0.15));
      out.set([col.r * lr * ao, col.g * lg * ao, col.b * lb * ao, logs], i * 4);
    }
    for (const key of Object.keys(g.attributes)) if (key !== 'position' && key !== 'uv') g.deleteAttribute(key);
    g.setAttribute('tint', new THREE.BufferAttribute(out, 4)); g.clearGroups(); bits.push(g);
  }
  const box = (w, h, dd, p, hex, o = {}) => lit(new THREE.BoxGeometry(w, h, dd, 3, 3, 3), hex, { p, ...o });
  const cyl = (r0, r1, h, p, hex, o = {}) => lit(new THREE.CylinderGeometry(r1, r0, h, 20, 3), hex, { p, ...o });
  const ball = (r, p, hex, s = [1, 1, 1], o = {}) => lit(new THREE.SphereGeometry(r, 18, 12), hex, { p, s, ...o });
  const rod = (a, b, r, hex) => {
    const A = new V3(...a), B = new V3(...b), dir = B.clone().sub(A);
    cyl(r, r, dir.length(), A.add(B).multiplyScalar(0.5).toArray(), hex, { q: new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), dir.normalize()) });
  };

  const interior = new THREE.Group();
  group.add(interior);
  const hots = [];
  const hot = (geometry, rgb, p, flick = 0.1) => {
    const m = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb) }));
    m.position.set(...p); m.userData = { base: m.material.color.clone(), flick, ph: rnd() * 9 };
    interior.add(m); hots.push(m); return m;
  };

  /* ---------------- 壳：松木地板、圆木墙(朝内单面)、梁顶 */
  const wallH = ceil - F, midY = F + wallH / 2;
  lit(new THREE.PlaneGeometry(2 * xi, 2 * zi, 36, 26), 0x8a5a34, { p: [0, F + 0.01, 0], r: [-Math.PI / 2, 0, 0] });
  lit(new THREE.PlaneGeometry(2 * xi, wallH, 40, 24), 0xa97a49, { p: [0, midY, -zi], logs: 1 });
  lit(new THREE.PlaneGeometry(2 * xi, wallH, 40, 24), 0xa97a49, { p: [0, midY, zi], r: [0, Math.PI, 0], logs: 1 });
  lit(new THREE.PlaneGeometry(2 * zi, wallH, 30, 24), 0xa97a49, { p: [-xi, midY, 0], r: [0, Math.PI / 2, 0], logs: 1 });
  lit(new THREE.PlaneGeometry(2 * zi, wallH, 30, 24), 0xa97a49, { p: [xi, midY, 0], r: [0, -Math.PI / 2, 0], logs: 1 });
  lit(new THREE.PlaneGeometry(2 * xi, 2 * zi, 26, 20), 0x7a5232, { p: [0, ceil, 0], r: [Math.PI / 2, 0, 0] });
  for (const z of [-0.95, -0.1, 0.75]) box(2 * xi, 0.1, 0.13, [0, ceil - 0.05, z], 0x5a381f);

  /* ---------------- 门：正墙内侧的 Z 撑木门 */
  box(0.84, 1.86, 0.04, [door.x, F + 0.93, zi - 0.03], 0x5a381f);
  for (const yy of [-0.62, 0.62]) box(0.78, 0.1, 0.03, [door.x, F + 0.93 + yy, zi - 0.06], 0x6b4222);
  ball(0.03, [door.x + 0.3, F + 1.0, zi - 0.08], 0x2a2420);

  /* ---------------- 铸铁炉 + 铜壶 */
  const sx = S.x, sz = S.z - 0.15, sy = F;
  box(0.56, 0.5, 0.46, [sx, sy + 0.39, sz], 0x35323a);
  box(0.64, 0.045, 0.54, [sx, sy + 0.66, sz], 0x4a4650);
  for (const x of [-0.22, 0.22]) for (const z of [-0.17, 0.17]) cyl(0.025, 0.035, 0.15, [sx + x, sy + 0.075, sz + z], 0x2a272e);
  box(0.34, 0.27, 0.02, [sx, sy + 0.36, sz + 0.235], 0x55505a);                         // 炉门框
  for (const x of [-0.07, 0, 0.07]) box(0.016, 0.2, 0.012, [sx + x, sy + 0.36, sz + 0.262], 0x26232a);   // 炉栅
  cyl(0.07, 0.07, ceil - sy - 0.68, [sx, (sy + 0.68 + ceil) / 2, sz - 0.12], 0x3b3840);          // 烟囱管直上屋顶
  cyl(0.1, 0.1, 0.03, [sx, sy + 1.45, sz - 0.12], 0x2a272e);                                     // 管上的风门箍
  const kx = sx - 0.12, kz = sz + 0.06, ky = sy + 0.69;
  cyl(0.13, 0.115, 0.025, [kx, ky, kz], 0x7a3c1c);
  ball(0.135, [kx, ky + 0.105, kz], 0xd2763a, [1, 0.82, 1], { glow: 0.12 });
  cyl(0.07, 0.065, 0.025, [kx, ky + 0.217, kz], 0xe08c4c);
  ball(0.022, [kx, ky + 0.25, kz], 0x2a1a10);
  rod([kx + 0.1, ky + 0.085, kz], [kx + 0.23, ky + 0.225, kz], 0.024, 0xc96f34);                // 壶嘴朝 +x
  lit(new THREE.TorusGeometry(0.11, 0.014, 8, 22, Math.PI), 0x2c1c12, { p: [kx, ky + 0.2, kz] });
  // 炉边柴筐
  box(0.42, 0.26, 0.32, [sx + 0.62, F + 0.13, sz - 0.1], 0x6b4222);
  for (let i = 0; i < 5; i++) cyl(0.045, 0.045, 0.44, [sx + 0.5 + (i % 3) * 0.1, F + 0.3 + Math.floor(i / 3) * 0.08, sz - 0.1 + (rnd() - 0.5) * 0.08], 0x9c6635, { r: [0, 0, Math.PI / 2 + (rnd() - 0.5) * 0.2] });

  /* ---------------- 窗边桌：油灯、搪瓷杯、面包、刀 + 一把椅 */
  const tx = 0.15, tz = 0.62, ty = F + 0.74;
  box(0.92, 0.045, 0.6, [tx, ty, tz], 0x9c6635);
  for (const x of [-0.4, 0.4]) for (const z of [-0.25, 0.25]) box(0.05, 0.72, 0.05, [tx + x, F + 0.36, tz + z], 0x6b4222);
  cyl(0.052, 0.055, 0.105, [tx + 0.3, ty + 0.075, tz + 0.1], 0xd9d5c8, { glow: 0.05 });
  lit(new THREE.TorusGeometry(0.054, 0.007, 8, 24), 0x2f5588, { p: [tx + 0.3, ty + 0.128, tz + 0.1], r: [Math.PI / 2, 0, 0] });
  lit(new THREE.TorusGeometry(0.032, 0.008, 8, 18), 0xd9d5c8, { p: [tx + 0.36, ty + 0.075, tz + 0.1] });
  const lx = tx - 0.2, lz = tz + 0.1;                                                           // 油灯
  cyl(0.075, 0.045, 0.06, [lx, ty + 0.052, lz], 0xb08a40);
  cyl(0.028, 0.032, 0.028, [lx, ty + 0.095, lz], 0x7a5c26);
  hot(new THREE.SphereGeometry(0.022, 10, 12).scale(1, 1.8, 1), [4.2, 2.2, 0.7], [lx, ty + 0.155, lz], 0.06);
  lit(new THREE.TorusGeometry(0.045, 0.004, 6, 20), 0xd8b070, { p: [lx, ty + 0.22, lz], r: [Math.PI / 2, 0, 0], glow: 0.4 });
  ball(0.09, [tx + 0.05, ty + 0.055, tz - 0.12], 0xb87636, [1.35, 0.55, 0.85]);                // 面包
  box(0.16, 0.008, 0.022, [tx + 0.08, ty + 0.03, tz + 0.18], 0xaab0b8, { r: [0, 0.3, 0] });     // 刀
  const cz = tz - 0.55;                                                                         // 椅：面朝窗
  box(0.42, 0.04, 0.4, [tx, F + 0.45, cz], 0x8a5a30);
  for (const x of [-0.18, 0.18]) for (const z of [-0.17, 0.17]) box(0.04, 0.45, 0.04, [tx + x, F + 0.225, cz + z], 0x6b4222);
  for (const x of [-0.18, 0.18]) box(0.04, 0.5, 0.04, [tx + x, F + 0.72, cz - 0.18], 0x6b4222);
  for (const y of [0.62, 0.86]) box(0.4, 0.06, 0.025, [tx, F + y, cz - 0.18], 0x8a5a30);

  /* ---------------- 吊灯：链 + 红灯罩 + 灯泡 */
  const hl = LIGHTS[0].p;
  rod([hl.x, ceil, hl.z], [hl.x, hl.y + 0.1, hl.z], 0.006, 0x201814);
  lit(new THREE.CylinderGeometry(0.045, 0.16, 0.12, 24, 2, true), 0x9c3524, { p: [hl.x, hl.y + 0.06, hl.z], glow: 0.25 });
  hot(new THREE.SphereGeometry(0.05, 14, 10), [6.5, 3.8, 1.5], [hl.x, hl.y, hl.z], 0.04);

  /* ---------------- 背墙：两层搁架(罐/书/铁盒)、海图、挂钟 */
  const bz = -zi + 0.1;
  box(1.1, 0.035, 0.2, [-0.75, F + 1.42, bz], 0x8a5a30);
  [[-1.15, 0xd08a30, 0.065, 0.17], [-1.0, 0x6f9c58, 0.052, 0.13], [-0.86, 0xb64a32, 0.06, 0.15], [-0.72, 0xcabf9a, 0.048, 0.19]].forEach(([x, c, rad, h]) => {
    cyl(rad, rad, h, [x, F + 1.44 + h / 2, bz + 0.01], c, { glow: 0.03 });
    cyl(rad * 0.8, rad * 0.8, 0.022, [x, F + 1.45 + h, bz + 0.01], 0x40301e);
  });
  for (let i = 0; i < 6; i++) {
    const h = 0.15 + rnd() * 0.08;
    box(0.042, h, 0.13, [-0.57 + i * 0.049, F + 1.44 + h / 2, bz + 0.01], [0x37506e, 0x8c3428, 0x5a6a38, 0xb98f4a][i % 4], { r: [0, 0, i === 5 ? 0.22 : 0] });
  }
  box(0.66, 0.032, 0.18, [-0.75, F + 1.02, bz], 0x8a5a30);
  for (const x of [-0.97, -0.77, -0.55]) cyl(0.075, 0.075, 0.1, [-0.75 + (x + 0.77), F + 1.09, bz + 0.01], x < -0.7 ? 0x9aa4aa : 0xb8703a);
  // 海图：画框 + 海蓝底 + 一块斜放的陆地
  box(0.62, 0.46, 0.025, [0.25, F + 1.6, -zi + 0.02], 0x6a4020);
  box(0.54, 0.38, 0.012, [0.25, F + 1.6, -zi + 0.04], 0x6f95a0);
  box(0.22, 0.13, 0.006, [0.2, F + 1.63, -zi + 0.05], 0xc9b888, { r: [0, 0, 0.5] });
  box(0.1, 0.07, 0.006, [0.37, F + 1.5, -zi + 0.05], 0xc9b888, { r: [0, 0, -0.3] });
  // 挂钟
  const ck = [0.92, F + 1.9, -zi + 0.03];
  cyl(0.13, 0.13, 0.035, ck, 0x6a4020, { r: [Math.PI / 2, 0, 0] });
  cyl(0.1, 0.1, 0.012, [ck[0], ck[1], ck[2] + 0.024], 0xe2d6b4, { r: [Math.PI / 2, 0, 0], glow: 0.04 });
  rod([ck[0], ck[1], ck[2] + 0.034], [ck[0], ck[1] + 0.075, ck[2] + 0.034], 0.0055, 0x15100c);
  rod([ck[0], ck[1], ck[2] + 0.034], [ck[0] + 0.045, ck[1] - 0.02, ck[2] + 0.034], 0.0055, 0x15100c);

  /* ---------------- 左墙：床铺(条纹毛毯)、床头蜡烛、绳圈、雨衣挂钉与靴 */
  const bx = -xi + 0.42, bzc = -0.62;
  box(0.78, 0.12, 1.9, [bx, F + 0.32, bzc], 0x6b4222);
  box(0.74, 0.12, 1.86, [bx, F + 0.44, bzc], 0xd8cdb4);
  box(0.76, 0.05, 1.3, [bx, F + 0.52, bzc + 0.26], 0x9e2f24);
  for (const z of [-0.2, -0.08, 0.72]) box(0.765, 0.006, 0.04, [bx, F + 0.548, bzc + z + 0.26], 0xe0d2ae);
  ball(0.15, [bx, F + 0.56, bzc - 0.72], 0xe6dcc6, [1.5, 0.45, 0.9]);
  for (const z of [-0.95, 0.95]) box(0.08, 0.78, 0.08, [bx + 0.35, F + 0.39, bzc + z], 0x6b4222);
  // 床头小凳 + 蜡烛
  const cp = LIGHTS[3].p;
  box(0.3, 0.04, 0.3, [cp.x, F + 0.5, cp.z], 0x8a5a30);
  for (const x of [-0.11, 0.11]) for (const z of [-0.11, 0.11]) box(0.035, 0.5, 0.035, [cp.x + x, F + 0.25, cp.z + z], 0x6b4222);
  cyl(0.045, 0.05, 0.02, [cp.x, F + 0.53, cp.z], 0xb08a40);
  cyl(0.022, 0.022, 0.14, [cp.x, F + 0.61, cp.z], 0xeee2c6, { glow: 0.15 });
  hot(new THREE.SphereGeometry(0.014, 8, 8).scale(1, 2, 1), [4.5, 2.4, 0.8], [cp.x, F + 0.71, cp.z], 0.12);
  for (let i = 0; i < 3; i++) lit(new THREE.TorusGeometry(0.12 - i * 0.014, 0.016, 6, 24), 0xb89a68, { p: [-xi + 0.04 + i * 0.012, F + 1.55 - i * 0.014, -0.45], r: [0, Math.PI / 2, 0] });
  rod([-xi, F + 1.68, -0.45], [-xi + 0.1, F + 1.68, -0.45], 0.012, 0x4a2e18);
  for (const [z, c] of [[0.72, 0xc48a22], [1.1, 0x2d4a66]]) {
    ball(0.15, [-xi + 0.09, F + 1.22, z], c, [0.55, 2.1, 1.0]);
    ball(0.08, [-xi + 0.09, F + 1.56, z], c, [0.7, 1, 1]);
    rod([-xi, F + 1.64, z], [-xi + 0.12, F + 1.64, z], 0.012, 0x4a2e18);
  }
  for (const z of [0.76, 0.94]) { cyl(0.06, 0.065, 0.22, [-xi + 0.12, F + 0.12, z], 0x4a2c18); ball(0.07, [-xi + 0.18, F + 0.05, z], 0x4a2c18, [1.4, 0.7, 0.9]); }

  /* ---------------- 碎布地毯：四圈椭圆叠成 */
  [[0.62, 0x7c2b22], [0.47, 0xcbb589], [0.33, 0x35546a], [0.18, 0x8c3a2a]].forEach(([rad, c], i) =>
    cyl(rad, rad, 0.006, [0.35, F + 0.02 + i * 0.003, -0.35], c, { s: [1.45, 1, 0.95] }));

  /* ---------------- 每扇窗：红格窗帘束在两侧 + 一条窗幔(两面都建：屋外隔着玻璃看的是背面) */
  // 红格布：按布面 UV(褶皱之前)排格子，两种红 + 交叉处的浅色，像织出来的
  // 网格与格子同步(横 8 格 × 竖 32 格，每格两列/一行四边形)，格界永远落在三角形边上，不出锯齿
  const GINGHAM = [0xd2b49c, 0xb83a2a, 0xb83a2a, 0x8e2418];
  const check = (u, w) => GINGHAM[(Math.floor(u * 8) & 1) + 2 * (Math.floor(w * 32) & 1)];
  for (const { at, a, ry } of windows) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0));
    const o = new V3(...at(a, winY, -(room.wall + 0.035)));
    const put = (lx, ly, lz) => new V3(lx, ly, lz).applyQuaternion(q).add(o).toArray();
    for (const s of [-1, 1]) {
      const g = new THREE.PlaneGeometry(0.26, pane.h + 0.1, 16, 32), pp = g.attributes.position, uv = g.attributes.uv;
      for (let i = 0; i < pp.count; i++) {
        const x = pp.getX(i), y = pp.getY(i), tie = Math.exp(-(((y + 0.15) / 0.14) ** 2)), pinch = 1 - 0.58 * tie - (y < -0.15 ? 0.2 : 0);
        pp.setXYZ(i, s * (0.13 - (0.13 - s * x) * pinch), y, Math.sin(x * 95 + y * 3) * 0.016);
      }
      g.computeVertexNormals();
      const cols = [];
      for (let face = 0; face < g.index.count / 3; face++) {
        const ids = [0, 1, 2].map(j => g.index.getX(face * 3 + j));
        cols.push(check(ids.reduce((acc, i) => acc + uv.getX(i), 0) / 3, ids.reduce((acc, i) => acc + uv.getY(i), 0) / 3));
      }
      const lx = s * (pane.w / 2 - 0.1);
      for (const flip of [0, Math.PI]) {
        lit(g, 0xb83222, { p: put(lx, 0, flip ? -0.005 : 0), q: q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, flip, 0))), glow: 0.04, faces: cols });
      }
      box(0.14, 0.03, 0.02, put(s * (pane.w / 2 - 0.03), -0.15, 0.015), 0xd8b45a, { q });
    }
    box(pane.w + 0.1, 0.09, 0.02, put(0, pane.h / 2 + 0.02, 0.01), 0x8a241a, { q });
    rod(put(-pane.w / 2 - 0.08, pane.h / 2 + 0.07, 0.0), put(pane.w / 2 + 0.08, pane.h / 2 + 0.07, 0.0), 0.012, 0x5a381f);
  }

  interior.add(new THREE.Mesh(mergeGeometries(bits), roomMaterial(logP, F)));
  const fire = hot(new THREE.PlaneGeometry(0.25, 0.18), [3.4, 1.15, 0.18], [sx, sy + 0.36, sz + 0.252], 0.16);
  const steam = Array.from({ length: 5 }, () => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: SPRITE.puff, color: 0xffdcb8, transparent: true, opacity: 0, depthWrite: false }));
    interior.add(sp); return sp;
  });
  noReflect(interior);

  return {
    update() {
      const t = U.time.value, f = U.flicker.value;
      for (const m of hots) {
        const j = 1 + m.userData.flick * Math.sin(t * 13.7 + m.userData.ph) * Math.sin(t * 7.1 + m.userData.ph * 2);
        m.material.color.copy(m.userData.base).multiplyScalar(f * j);
      }
      fire.material.color.multiplyScalar(0.85 + 0.15 * Math.sin(t * 3.3));
      // 壶汽：从壶嘴斜出，越升越大越淡
      steam.forEach((sp, i) => {
        const k = (t * 0.34 + i / steam.length) % 1;
        sp.position.set(kx + 0.25 + k * 0.12 + Math.sin(k * 7 + i) * 0.035, ky + 0.25 + k * 0.5, kz);
        sp.scale.setScalar(0.07 + k * 0.28);
        sp.material.opacity = 0.34 * smoothstep(0, 0.12, k) * (1 - k);
      });
    }
  };
}
