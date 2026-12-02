/**
 * [INPUT]: 依赖 three，依赖 ./kit.js 的 Kit，依赖 ./skerry.js 的 heightAt，依赖 render/materials.js 的 M/surface，
 *          依赖 core/state.js 的 climate(windX/windZ/wind/gust)，依赖 core/math.js 的 damp/smoothstep/lerp/TAU
 * [OUTPUT]: 对外提供 createWindmill(scene, { x, z }) → { update(dt), solid, parts:{head, rotor} }；solid 是给步行碰撞用的圆柱
 * [POS]: world 的门前小风机，造型对齐参考站：
 *        塔 = 带法兰与螺栓的锥形钢管 + 沿塔下来的电缆；
 *        机头 = 车削的流线白机舱 + 偏航轴承 + 尾杆 + 红色尾舵(带两片小翅)；
 *        转子 = 红色导流罩 + 三片真翼型桨叶(NACA 四位翼型截面，根宽梢窄、扭转、后掠；叶尖红、前缘深色，全写在顶点色里)。
 *        动态：机头按 climate 风矢量追风(慢、会过冲、被阵风推晃)；转速随风力且有惯性；
 *        转快了淡入三层逐层变淡的残影 + 一张带旋转扫纹与红色叶尖环的虚影盘
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit } from './kit.js';
import { heightAt } from './skerry.js';
import { M, surface } from '../render/materials.js';
import { climate } from '../core/state.js';
import { damp, smoothstep, lerp, TAU } from '../core/math.js';

const H = 4.1, HUB = 0.2, R_TIP = 0.805, SCALE = 1.12;
const GLOSS = surface({ rough: 0.27, grain: 0.18, snow: 0.08 });
const BLADE_MAT = surface({ rough: 0.27, grain: 0.1, snow: 0, side: THREE.DoubleSide });

/* ------------------------------------------------------------------ */
/* 桨叶：沿展向 34 段、截面 26 点的 NACA 翼型放样                         */
/* ------------------------------------------------------------------ */
function bladeGeometry() {
  const ns = 34, np = 26, pos = [], col = [], idx = [];
  const white = new THREE.Color(0xdde5ec), red = new THREE.Color(0xa92f26), edge = new THREE.Color(0x30343c);
  for (let i = 0; i <= ns; i++) {
    const s = i / ns, span = 0.062 + s * 0.74;
    let chord = s < 0.2 ? lerp(0.042, 0.132, smoothstep(0, 0.2, s)) : lerp(0.132, 0.034, Math.pow((s - 0.2) / 0.8, 0.85));
    chord *= 1 - 0.75 * smoothstep(0.955, 1, s);                                   // 叶尖收圆
    const twist = lerp(0.5, 0.05, Math.pow(s, 0.55)), thick = lerp(0.3, 0.085, smoothstep(0, 0.34, s)), sweep = -0.045 * s * s;
    for (let j = 0; j <= np; j++) {
      const th = j / np * TAU, x = 0.5 * (1 + Math.cos(th));
      const half = 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);
      const cx = (x - 0.32) * chord, cz = (Math.sin(th) >= 0 ? half : -half * 0.6) * chord;
      pos.push(cx * Math.cos(twist) - cz * Math.sin(twist) + sweep, span, cx * Math.sin(twist) + cz * Math.cos(twist));
      const c = s > 0.84 ? red : x < 0.07 && s > 0.45 ? edge : white;
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < ns; i++) for (let j = 0; j < np; j++) {
    const a = i * (np + 1) + j, b = a + np + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const lathe = profile => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 40);
const tube = (pts, r, seg = 24) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p))), seg, r, 6, false);
const ALONG_Z = [Math.PI / 2, 0, 0];

/* ------------------------------------------------------------------ */
/* 塔                                                                   */
/* ------------------------------------------------------------------ */
function buildMast(group) {
  const k = new Kit();
  k.add(M.steel, new THREE.CylinderGeometry(0.038, 0.075, H, 24), { p: [0, H / 2, 0], color: 0x98a3ae });
  k.add(M.steel, new THREE.CylinderGeometry(0.2, 0.24, 0.1, 24), { p: [0, 0.07, 0], color: 0x4f5861 });          // 法兰
  for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; k.ball(M.steel, 0.018, [Math.sin(a) * 0.17, 0.13, Math.cos(a) * 0.17], 0xb4bcc6, [1, 0.7, 1], 8); }
  k.add(M.dark, tube([[0.05, H - 0.2, 0], [0.09, 2.6, 0.02], [0.08, 1.2, 0], [0.12, 0.2, 0.06], [0.5, 0.05, 0.5]], 0.012, 40), { color: 0x0e0f12 });   // 电缆
  k.build(group);
}

/* ------------------------------------------------------------------ */
/* 机头与转子：机头局部 +z 迎风，转子装在 +z 端                         */
/* ------------------------------------------------------------------ */
function buildHead(head) {
  const k = new Kit();
  k.add(GLOSS, lathe([[0.001, -0.235], [0.036, -0.225], [0.066, -0.175], [0.088, -0.08], [0.094, 0.02], [0.088, 0.1], [0.07, 0.155], [0.058, 0.17], [0.001, 0.172]]), { r: ALONG_Z, color: 0xd9e1e8 });
  k.add(M.steel, new THREE.TorusGeometry(0.0915, 0.0055, 8, 40), { p: [0, 0, 0.065], color: 0x59616b });
  k.add(M.steel, new THREE.CylinderGeometry(0.048, 0.056, 0.085, 28), { p: [0, -0.095, -0.02], color: 0x333942 });   // 偏航轴承
  k.add(M.steel, tube([[0, 0.005, -0.2], [0, 0.012, -0.4], [0, 0.02, -0.62]], 0.0145, 16), { color: 0x8f9aa5 });    // 尾杆
  const vane = new THREE.Shape();
  vane.moveTo(-0.01, -0.035); vane.quadraticCurveTo(0.12, -0.1, 0.24, -0.085); vane.lineTo(0.28, 0.2);
  vane.quadraticCurveTo(0.2, 0.235, 0.14, 0.21); vane.quadraticCurveTo(0.07, 0.07, -0.01, 0.045); vane.lineTo(-0.01, -0.035);
  const fin = new THREE.ExtrudeGeometry(vane, { depth: 0.007, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 2 });
  k.add(GLOSS, fin, { p: [-0.004, 0.02, -0.55], r: [0, Math.PI / 2, 0], color: 0xa42c24 });                     // 红尾舵
  for (const s of [-1, 1]) k.add(GLOSS, new THREE.BoxGeometry(0.0015, 0.028, 0.12), { p: [s * 0.0065, 0.06, -0.69], r: [-0.14, 0, 0], color: 0xe6e0d0 });
  k.build(head);
}

function buildRotor(rotor, blade) {
  const k = new Kit();
  k.add(GLOSS, lathe([[0.001, 0.165], [0.022, 0.155], [0.047, 0.12], [0.064, 0.065], [0.07, 0.01], [0.068, -0.028], [0.001, -0.03]]), { r: ALONG_Z, color: 0xa42c24 });  // 红导流罩
  k.add(M.steel, new THREE.TorusGeometry(0.069, 0.006, 8, 36), { p: [0, 0, -0.012], color: 0x59616b });
  for (let i = 0; i < 3; i++) {
    const a = i / 3 * TAU, sx = -Math.sin(a), sy = Math.cos(a);
    k.add(BLADE_MAT, blade, { r: [0, 0, a], color: null });
    k.rod(M.steel, [sx * 0.045, sy * 0.045, 0.004], [sx * 0.105, sy * 0.105, 0.004], 0.019, 0x59616b, 14);         // 叶根套
    for (const d of [0.058, 0.088]) k.ball(M.steel, 0.006, [sx * d, sy * d, 0.025], 0xc3cad2, [1, 1, 0.6], 6);
  }
  k.build(rotor);
}

/* 虚影盘：随转子转的三道扫纹 + 叶尖红环，转得越快越显 */
function sweptDisc() {
  const uniforms = { uAmount: { value: 0 }, uTurn: { value: 0 } };
  const m = new THREE.Mesh(new THREE.CircleGeometry(R_TIP, 72), new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */`
      uniform float uAmount, uTurn; varying vec2 vP;
      void main(){
        vec2 p = vP / ${R_TIP.toFixed(3)}; float r = length(p), a = atan(p.y, p.x);
        float streak = pow(max(cos((a - uTurn) * 3.0 + r * 1.4) * 0.5 + 0.5, 0.0), 2.0);
        float tip = smoothstep(0.84, 0.88, r) * (1.0 - smoothstep(0.97, 1.0, r));
        float alpha = uAmount * (streak * 0.075 + 0.045 + tip * 0.12) * smoothstep(0.09, 0.2, r) * (1.0 - smoothstep(0.97, 1.0, r));
        gl_FragColor = vec4(mix(vec3(0.46, 0.55, 0.68), vec3(0.5, 0.16, 0.14), tip), alpha);
      }`
  }));
  return { mesh: m, uniforms };
}

export function createWindmill(scene, { x, z }) {
  const group = new THREE.Group(), y0 = heightAt(x, z);
  group.position.set(x, y0 - 0.02, z);
  scene.add(group);
  buildMast(group);

  const head = new THREE.Group();
  head.position.y = H + 0.06;
  head.scale.setScalar(SCALE);
  group.add(head);
  buildHead(head);
  const blade = bladeGeometry();
  const rotor = new THREE.Group();
  rotor.position.z = HUB;
  head.add(rotor);
  buildRotor(rotor, blade);

  // 残影：三组桨叶，每组落后一点相位、更淡
  const ghostMats = [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ color: 0x9fb2c8, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  const ghosts = ghostMats.map(mat => {
    const g = new THREE.Group(); g.position.z = HUB; head.add(g);
    for (let i = 0; i < 3; i++) { const m = new THREE.Mesh(blade, mat); m.rotation.z = i / 3 * TAU; g.add(m); }
    return g;
  });
  const disc = sweptDisc();
  disc.mesh.position.z = HUB;
  head.add(disc.mesh);

  let yaw = Math.atan2(-climate.windX, -climate.windZ), spin = 1, turned = 0;
  return {
    solid: { kind: 'circle', x, z, r: 0.35 },
    parts: { head, rotor },                                          // 调试/测试用
    update(dt) {
      const W = climate.wind, gust = climate.gust;
      // 迎风：尾舵式风机追风慢、会被阵风推着小幅摆
      const want = Math.atan2(-climate.windX, -climate.windZ) + 0.08 * gust * W;
      yaw += Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw)) * (1 - Math.exp(-dt * (0.6 + 1.4 * W)));
      head.rotation.y = yaw;
      // 转速：与参考站同一条曲线，带惯性；风极小时几乎停住
      spin = damp(spin, smoothstep(0.02, 0.1, W) * (0.9 + 15 * Math.pow(W, 1.3)) + 0.7 * gust * (0.2 + W) * smoothstep(0.02, 0.1, W), 0.55, dt);
      turned -= spin * dt;
      rotor.rotation.z = turned;
      const blur = smoothstep(4.5, 13, spin);
      ghosts.forEach((g, i) => { g.rotation.z = turned + spin * 0.0105 * (i + 1); ghostMats[i].opacity = blur * (0.3 - i * 0.075); g.visible = blur > 0.01; });
      disc.uniforms.uAmount.value = blur; disc.uniforms.uTurn.value = turned; disc.mesh.visible = blur > 0.01;
    }
  };
}
