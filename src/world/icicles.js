/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit，依赖 render/materials.js 的 M.icicle，依赖 render/renderer.js 的 pixelRatio/noReflect，
 *          依赖 core/state.js 的 U(time/thaw)，依赖 core/math.js 的 createRng
 * [OUTPUT]: 对外提供 createIcicles(parent, eaves) → { update() }；eaves 为父级局部坐标里的檐口线 [{ a: Vector3, b: Vector3 }]
 * [POS]: world 的气温证据：屋檐下一排冰凌，回暖时整排缩短(group.scale.y)，尖端挂起水珠、落下——
 *        水滴全在 GPU 上按周期算(悬挂→自由落体)，可见度 = U.thaw。由 cabin.js 挂到原木小屋的两条檐口上
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit } from './kit.js';
import { M } from '../render/materials.js';
import { pixelRatio, noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { createRng } from '../core/math.js';

const rng = createRng(919);
const MELT = 0.5;                                    // 全融时冰凌只剩一半长

/* ------------------------------------------------------------------ */
/* 冰凌：圆锥倒挂，长短成簇；每条檐一个 group，缩放原点就在檐口           */
/* ------------------------------------------------------------------ */
function buildEave(parent, { a, b }, tips) {
  const group = new THREE.Group();
  group.position.copy(a);
  parent.add(group);
  const kit = new Kit(), span = b.clone().sub(a), len = span.length();
  for (let d = 0.08; d < len - 0.05; d += rng.range(0.07, 0.17)) {
    const cluster = 0.5 + 0.5 * Math.sin(d * 2.3 + a.z);           // 成簇：有的地方长、有的地方秃
    const h = rng.range(0.05, 0.16) + Math.pow(rng(), 2) * 0.55 * cluster;
    const r = 0.018 + h * 0.07;
    const p = span.clone().multiplyScalar(d / len);
    kit.add(M.icicle, new THREE.CylinderGeometry(r, 0.002, h, 6), { p: [p.x, -h / 2, p.z], color: 0xffffff });
    if (h > 0.22) tips.push(p.clone().add(a), h);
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
