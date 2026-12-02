/**
 * [INPUT]: 依赖 three 的 DataTexture，依赖 ./drift.js 的 createDrift，依赖 ./skerry.js 的 heightAt/shoreRadius/SHORE_GLSL
 * [OUTPUT]: 对外提供 createWindFx(scene, { ridge, solids })——无需每帧更新，一切由共享 uniform 驱动
 * [POS]: world 的"风看得见"：两种贴着实物跑的吹雪，强度都由风与积雪决定，风小、雪化了就自然消失。
 *        ① 地面吹雪：礁石雪面上贴地蛇行的细雪流(略亮于雪面，绕开 solids 里的建筑)，沿风向拉长、随阵风场成片涌过(阵风场随风程 uWindRun 平移，所以能"看见"阵风在走)；
 *           礁面高度在 GPU 上查一张由 heightAt 烘出的高度图，雪流因此贴着起伏走、不钻地。
 *        ② 屋脊雪烟：station 量出的屋脊线上被风扯起的粉雪，顺风卷出去、越飞越散
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { createDrift } from './drift.js';
import { heightAt, shoreRadius, SHORE_GLSL } from './skerry.js';

/* ------------------------------------------------------------------ */
/* 礁面高度图：覆盖 [-R, R]²，字节编码 h ∈ [-2, 6] m，线性过滤          */
/* ------------------------------------------------------------------ */
function bakeHeight() {
  let R = 0;
  for (let i = 0; i < 64; i++) R = Math.max(R, shoreRadius((i / 64) * Math.PI * 2));
  R = Math.ceil(R + 1);
  const N = 128, data = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = ((i + 0.5) / N * 2 - 1) * R, z = ((j + 0.5) / N * 2 - 1) * R;
    data[(j * N + i) * 4] = Math.round(THREE.MathUtils.clamp((heightAt(x, z) + 2) / 8, 0, 1) * 255);
    data[(j * N + i) * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, N, N);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { tex, R };
}

/* 阵风场：一张随风程平移的噪声，沿风向能看到一阵一阵涌过 */
const GUST = /* glsl */`
float gustAt(vec2 p){
  return smoothstep(0.42, 0.78, vnoise(p * 0.21 - uWindDir * uWindRun * 0.21) * 0.72 + vnoise(p * 0.67 - uWindDir * uWindRun * 0.9) * 0.28);
}`;
const GROUND = /* glsl */`
float groundAt(vec2 p){ return texture2D(uHeight, p / (2.0 * uR) + 0.5).r * 8.0 - 2.0; }`;

export function createWindFx(scene, { ridge = null, solids = [] } = {}) {
  const { tex, R } = bakeHeight();
  /* 建筑占地近似成三个圆(x, z, 半径)：雪流在里面淡出 */
  const solidsVec = Array.from({ length: 3 }, (_, i) => {
    const s = solids[i];
    if (!s) return new THREE.Vector4(9999, 9999, 0, 0);
    const r = s.kind === 'circle' ? s.r : Math.hypot(s.x1 - s.x0, s.z1 - s.z0) * 0.5;
    const cx = s.kind === 'circle' ? 0 : (s.x0 + s.x1) / 2, cz = s.kind === 'circle' ? 0 : (s.z0 + s.z1) / 2;
    const c = Math.cos(s.yaw || 0), sn = Math.sin(s.yaw || 0);
    return new THREE.Vector4(s.x + cx * c + cz * sn, s.z - cx * sn + cz * c, r, 0);
  });

  /* ---------------- 地面吹雪 */
  createDrift(scene, {
    count: 5200, order: 6, color: [1.18, 1.22, 1.3],                 // 比雪面亮一点：白叠白要靠亮度差才读得出
    uniforms: { uHeight: { value: tex }, uR: { value: R }, uSolids: { value: solidsVec } },
    glsl: SHORE_GLSL + GUST + GROUND,
    body: /* glsl */`
      float box = uR * 2.0, run = uWindRun * (h.z * 0.7 + 0.65);
      vec2 flat2 = mod(h.xy * box + uWindDir * run + box * 0.5, vec2(box)) - box * 0.5;
      vec2 side = vec2(-uWindDir.y, uWindDir.x);
      vec2 p = flat2 + side * sin(run * 1.3 + h.w * 40.0) * 0.16;
      float rim = shoreRadius(atan(p.x, p.y)) * 0.93;
      float lift = pow(h.z, 4.0) * (uWind * 0.22 + 0.03);             // 贴地：绝大多数在 10cm 以内，偶尔一缕扬起
      centre = vec3(p.x, groundAt(p) + 0.06 + lift + sin(run * 2.1 + h.w * 90.0) * 0.015, p.y);
      size = h.w * 0.03 + 0.025;
      stretch = uWind * 6.0 + 2.0;
      // 绕开灯塔与小屋(屋前那片墙不该有雪流穿过)
      float clear = 1.0;
      for(int i = 0; i < 3; i++){ vec4 sd = uSolids[i]; clear *= smoothstep(sd.z, sd.z + 0.6, length(p - sd.xy)); }
      alpha = gustAt(p) * uCover * smoothstep(0.12, 0.55, uWind) * (1.0 - smoothstep(rim * 0.85, rim, length(p))) * clear * 0.85;`
  });

  /* ---------------- 屋脊雪烟 */
  if (ridge) {
    const [a, b] = ridge;
    createDrift(scene, {
      count: 520, order: 6, color: [0.92, 0.95, 1.0],
      uniforms: { uA: { value: a.clone().add(new THREE.Vector3(0, 0.1, 0)) }, uB: { value: b.clone().add(new THREE.Vector3(0, 0.1, 0)) } },
      glsl: GUST,
      body: /* glsl */`
        float life = fract(uWindRun * (h.z * 0.5 + 0.45) * 0.16 + h.y * 7.0);
        vec3 start = mix(uA, uB, h.x);
        float curl = sin(life * 11.0 + h.w * 60.0) * life * 0.35;
        centre = start + wind3 * life * (uWind * 4.4 + 0.5) + vec3(0.0, curl + life * (h.z - 0.55) * 1.1, curl * 0.6);
        size = life * 0.2 + 0.035;
        stretch = uWind * 2.5 + 1.2;
        alpha = gustAt(start.xz + vec2(h.x * 2.0)) * smoothstep(0.3, 0.8, uWind) * uCover * smoothstep(0.0, 0.1, life) * (1.0 - life) * 0.55;`
    });
  }
}
