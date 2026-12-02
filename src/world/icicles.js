/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit，依赖 render/materials.js 的 M.icicle，依赖 render/renderer.js 的 pixelRatio/noReflect，
 *          依赖 core/state.js 的 U(time/thaw)，依赖 core/math.js 的 createRng/smoothstep，依赖 ./kit.js 的 color:null(保留顶点色)
 * [OUTPUT]: 对外提供 createIcicles(parent, eaves) → { update() }；eaves 为父级局部坐标里的檐口线 [{ a: Vector3, b: Vector3 }]
 * [POS]: world 的气温证据：屋檐下一条冻水冰唇 + 成簇的车削冰凌(根部外翻、冻结水波纹、针尖、微弯微扁，长的身边并生短的)；浑/清分布写进顶点色(根部气泡乳白、水纹浑白环带、针尖清透)，交给 M.icicle 的清冰着色，回暖时整排缩短(group.scale.y)，尖端挂起水珠、落下——
 *        水滴全在 GPU 上按周期算(悬挂→自由落体)，可见度 = U.thaw。由 cabin.js 挂到原木小屋的两条檐口上
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit } from './kit.js';
import { M } from '../render/materials.js';
import { pixelRatio, noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { createRng, smoothstep } from '../core/math.js';

const rng = createRng(919);
const MELT = 0.5;                                    // 全融时冰凌只剩一半长
/* 反照率两端：含气泡的浑冰 ↔ 清冰。M.icicle(kind:clear) 按顶点色的明度决定透光与光滑 */
const MILK = new THREE.Color(0.86, 0.9, 0.93), CLEAR = new THREE.Color(0.17, 0.22, 0.25);
const _c = new THREE.Color();

/* ------------------------------------------------------------------ */
/* 一根冰凌：车削截面——根部外翻并进檐口冰唇，身上一圈圈冻结的水波纹，      */
/* 越往下越细到针尖；整根顺着滴水方向微微弯，截面略扁不是正圆              */
/* ------------------------------------------------------------------ */
function icicleGeometry(h, r0) {
  const rings = Math.max(8, Math.round(h * 40)), pts = [];
  const freq = rng.range(28, 46), ph = rng() * 6.28, rip = rng.range(0.06, 0.16);
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const taper = Math.pow(1 - t, 1.25);
    const flare = 0.9 * Math.exp(-t * h * 30);                       // 根部外翻，并进冰唇
    const ripple = 1 + rip * Math.sin(t * h * freq + ph) * (1 - t);  // 冻结的水波：根粗处明显，尖上平
    pts.push(new THREE.Vector2(Math.max(r0 * (taper + flare) * ripple, 0.0008), -t * h));
  }
  pts.reverse();                                                     // Lathe 要求从下往上
  const g = new THREE.LatheGeometry(pts, 12, rng() * 6.28);
  // 弯与扁：越往下偏得越多(t²)，滴水顺风漂一点
  const bend = new THREE.Vector2(rng.range(-1, 1), rng.range(-1, 1)).multiplyScalar(h * 0.08);
  const squash = rng.range(0.75, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = -p.getY(i) / h;
    p.setX(i, p.getX(i) + bend.x * t * t);
    p.setZ(i, p.getZ(i) * squash + bend.y * t * t);
  }
  g.computeVertexNormals();
  // 浑与清：根部冻得急、裹满气泡发乳白；往下是一圈圈浑白的冻结水纹夹着清冰；针尖最清透
  const milkTop = rng.range(0.18, 0.4), col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = -p.getY(i) / h;
    const band = Math.max(0, Math.sin(t * h * freq + ph)) ** 6 * (1 - t) * 0.75;
    const milk = Math.min(1, (1 - smoothstep(0, milkTop, t)) * 0.95 + band);
    _c.copy(CLEAR).lerp(MILK, milk);
    col.set([_c.r, _c.g, _c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.userData.tip = new THREE.Vector3(bend.x, -h, bend.y);          // 水滴从弯过去的针尖落下
  return g;
}

/* ------------------------------------------------------------------ */
/* 一条檐：冰唇(檐口一条起伏的冻水) + 长短成簇的冰凌；                    */
/* 长的身边常并着几根短的，像一族一族地长；每条檐一个 group，缩放原点就在檐口 */
/* ------------------------------------------------------------------ */
function buildEave(parent, { a, b }, tips) {
  const group = new THREE.Group();
  group.position.copy(a);
  parent.add(group);
  const kit = new Kit(), span = b.clone().sub(a), len = span.length(), dir = span.clone().normalize();
  const along = d => span.clone().multiplyScalar(d / len);
  const hang = (d, h, r) => {
    const p = along(d);
    const g = icicleGeometry(h, r);
    kit.add(M.icicle, g, { p: [p.x, 0.005, p.z], color: null });    // 保留浑/清顶点色
    if (h > 0.22) tips.push(p.clone().add(a).add(g.userData.tip.setY(0)), h);
  };

  // 冰唇：沿檐口一串扁椭球，粗细随簇起伏，把冰凌的根连成一体
  for (let d = 0.02; d < len - 0.02; d += 0.04) {
    const cl = 0.5 + 0.5 * Math.sin(d * 2.3 + a.z);
    const p = along(d), r = 0.02 + 0.022 * cl * rng();
    kit.add(M.icicle, new THREE.SphereGeometry(1, 10, 6), {
      p: [p.x, -r * 0.35, p.z], s: [0.045, r, r * 1.25], q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir),
      color: _c.copy(CLEAR).lerp(MILK, 0.55 + 0.35 * rng()).clone()
    });
  }
  for (let d = 0.05; d < len - 0.05; d += rng.range(0.035, 0.1)) {
    const cluster = Math.pow(0.5 + 0.5 * Math.sin(d * 2.3 + a.z) * Math.cos(d * 0.9 + a.z * 2), 1.2);   // 成簇：有的地方长、有的地方秃
    if (rng() > 0.5 + 0.5 * cluster) continue;
    const h = rng.range(0.04, 0.13) + Math.pow(rng(), 1.8) * 0.95 * cluster;
    hang(d, h, 0.01 + h * 0.045);
    // 长冰凌身边并生的短冰凌
    if (h > 0.25) for (let k = rng.range(1, 3) | 0; k > 0; k--) {
      const off = rng.range(0.02, 0.045) * rng.sign();
      if (d + off > 0.03 && d + off < len - 0.03) hang(d + off, h * rng.range(0.2, 0.55), 0.01 + h * 0.035);
    }
  }
  kit.build(group, { cast: false });
  return group;
}

/* ------------------------------------------------------------------ */
/* 融水：每滴绑定一根长冰凌；周期里先在尖上鼓起，最后 0.6 秒自由落体     */
/* ------------------------------------------------------------------ */
function buildDrops(parent, tips, groundY) {
  const n = tips.length / 2;
  const pos = new Float32Array(n * 3), props = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = tips[i * 2];
    pos.set([p.x, p.y, p.z], i * 3);
    props.set([tips[i * 2 + 1], rng.range(1.4, 4.2), rng()], i * 3);   // 冰凌长, 周期, 相位
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aProps', new THREE.BufferAttribute(props, 3));
  const uniforms = { uTime: U.time, uThaw: U.thaw, uMelt: { value: 1 }, uGround: { value: groundY }, uPR: { value: pixelRatio } };
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 aProps;
      uniform float uTime, uThaw, uMelt, uGround, uPR;
      varying float vA;
      void main(){
        float period = aProps.y, fallT = 0.6;
        float k = fract(uTime / period + aProps.z) * period;      // 本周期内的秒数
        float drop = max(k - (period - fallT), 0.0);
        vec3 p = position;
        p.y -= aProps.x * uMelt + 0.012 * min(k / (period - fallT), 1.0) + 4.9 * drop * drop;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vA = uThaw * step(uGround, p.y) * smoothstep(0.0, 0.3, k);
        gl_PointSize = max(uPR * 16.0 / max(-mv.z, 0.3), 1.2) * (drop > 0.0 ? 0.8 : 0.6 + 0.4 * k / period);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vec3(1.0, 0.85, 0.62) * 1.4 * smoothstep(0.5, 0.15, r) * vA, 1.0); }`
  }));
  points.frustumCulled = false;
  parent.add(noReflect(points));
  return uniforms;
}

export function createIcicles(parent, eaves, groundY = 0.05) {
  const tips = [];
  const groups = eaves.map(e => buildEave(parent, e, tips));
  const drops = buildDrops(parent, tips, groundY);
  return {
    update() {
      const k = 1 - MELT * U.thaw.value;
      for (const g of groups) g.scale.y = k;
      drops.uMelt.value = k;
    }
  };
}
