/**
 * [INPUT]: 依赖 three，依赖 ./drift.js 的 createDrift，依赖 ./sea.js 的 WAVE_GLSL，依赖 ./skerry.js 的 SHORE_GLSL/heightAt/shoreRadius/SITES，依赖 render/renderer.js 的 camera
 * [OUTPUT]: 对外提供 createSpray(scene, { boat }) → { update() }；boat() 返回 { position, forward } 或 null
 * [POS]: world 的"风暴把海抛到空中"，四种水花，全部贴着 sea 同一个浪高公式(WAVE_GLSL)起落：
 *        ⓪ 拍岸水片：Canvas 画的撕裂水幕图集，沿竖直轴冲起再塌下；
 *        拍岸的起点是开场按 48 段量出的真实水边(礁石出水处 + 岸冰前沿，measureEdges)，水贴着岸面往上冲，不是在海面上凭空炸开；
 *        ① 拍岸：礁岸切成 48 段，每段按自己的节拍"炸"一次——浪峰恰好到岸时才炸，迎风一侧最猛；水片高抛、按重力落下；
 *        ② 岸雾：炸起的水雾顺风飘散、越飘越大越淡；
 *        ③ 浪尖飞沫：相机周围 60m 海面，浪峰处的水被风扯起、顺风跳一下就落；
 *        ④ 船：船头扎浪时两舷甩出的水花(随风加剧) + 船尾一条渐宽渐淡的航迹白沫。
 *        强度都乘 smoothstep(风)，平静天气里它们全部隐身
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { createDrift } from './drift.js';
import { WAVE_GLSL } from './sea.js';
import { SHORE_GLSL, heightAt, shoreRadius, SITES } from './skerry.js';
import { camera } from '../render/renderer.js';

const SEA = SHORE_GLSL + WAVE_GLSL;

/* 拍岸的公共算式：第 seg 段在 t 时刻的这一轮"炸"开始于 t0，已过 tau 秒；strength 由风、迎风面、浪峰决定 */
const BURST = /* glsl */`
void burst(vec4 h, out vec3 shore, out vec3 outward, out float tau, out float strength){
  float seg = floor(h.x * 48.0), a = (seg + 0.5) / 48.0 * 6.28318;
  outward = vec3(sin(a), 0.0, cos(a));
  shore = outward * uEdge[int(seg)];                                // 开场量好的真实水边：礁石出水处 + 岸冰板的前沿
  float period = 2.2 + fract(seg * 0.371) * 1.6;
  float k = uTime / period + fract(seg * 0.137);
  tau = fract(k) * period;
  float t0 = uTime - tau;
  float facing = 0.35 + 0.65 * smoothstep(-0.2, 0.8, -dot(outward.xz, uWindDir));
  float crest = smoothstep(-0.05, 0.25, waveHeight(shore.xz + outward.xz * 1.5, t0));
  strength = smoothstep(0.4, 0.9, uWind) * facing * crest * (0.6 + 0.4 * fract(seg * 0.913));
}`;

/* ------------------------------------------------------------------ */
/* 水片图集：2×2 四张撕裂的水幕，画成"从左往右喷"——drift 里 axis 朝上时，  */
/* uv.x 就是高度方向；底部厚、顶部散成水珠                                 */
/* ------------------------------------------------------------------ */
function sprayAtlas() {
  const S = 512, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  let seed = 91;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const soft = (x, y, r, a) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  for (let c = 0; c < 4; c++) {
    const ox = (c % 2) * S / 2, oy = Math.floor(c / 2) * S / 2, W = S / 2;
    g.save(); g.beginPath(); g.rect(ox, oy, W, W); g.clip();
    // 一束向上张开的水柱：沿 x 从根部往外，宽度随高度张开，越高越碎
    const jets = 9 + (rnd() * 6 | 0);
    for (let j = 0; j < jets; j++) {
      const lean = (rnd() - 0.5) * 0.9, reach = 0.55 + rnd() * 0.42;
      for (let k = 0; k < 60; k++) {
        const u = k / 60;
        if (u > reach) break;
        const x = ox + W * (0.06 + u * 0.9), y = oy + W * (0.5 + lean * u * 0.8 + (rnd() - 0.5) * 0.04 * u);
        const r = W * (0.05 - 0.032 * u) * (0.7 + rnd() * 0.6);
        soft(x, y, r, (0.32 - 0.22 * u) * (u > reach * 0.7 ? 0.5 : 1));
      }
    }
    // 根部一道厚水幕
    soft(ox + W * 0.1, oy + W * 0.5, W * 0.2, 0.55);
    // 抛散的水珠
    for (let k = 0; k < 140; k++) {
      const u = 0.25 + rnd() * 0.75, x = ox + W * (0.06 + u * 0.9), y = oy + W * (0.5 + (rnd() - 0.5) * u * 0.9);
      soft(x, y, W * (0.004 + rnd() * 0.01), 0.5 + rnd() * 0.5);
    }
    g.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.generateMipmaps = true;
  return tex;
}

/* ------------------------------------------------------------------ */
/* 量水边：每段沿射线从海里往回走，碰到出水的礁石(heightAt ≥ 0.05)就停；  */
/* 再往外让出岸冰板的厚度(skerry.js 的岸冰叠在出水处外 ~0.6m，栈桥上岸处留口) */
/* ------------------------------------------------------------------ */
function measureEdges() {
  const landA = Math.atan2(SITES.landing.x, SITES.landing.z);
  return Array.from({ length: 48 }, (_, i) => {
    const a = (i + 0.5) / 48 * Math.PI * 2;
    let r = shoreRadius(a) * 1.3;
    while (r > shoreRadius(a) * 0.5 && heightAt(Math.sin(a) * r, Math.cos(a) * r) < 0.05) r -= 0.05;
    const gap = Math.abs(Math.atan2(Math.sin(a - landA), Math.cos(a - landA))) < 0.26;
    return r + (gap ? 0.1 : 0.55);
  });
}

export function createSpray(scene, { boat = () => null } = {}) {
  const edge = { uEdge: { value: measureEdges() } };
  /* ---------------- ⓪ 拍岸水片：竖着冲起来的撕裂水幕，冲到顶再塌下 */
  createDrift(scene, {
    count: 320, order: 7, color: [1.0, 1.02, 1.06], map: sprayAtlas(), uniforms: edge,
    glsl: SEA + BURST,
    body: /* glsl */`
      vec3 shore, outward; float tau, strength;
      burst(h, shore, outward, tau, strength);
      vec3 side = vec3(-outward.z, 0.0, outward.x) * (h.y - 0.5) * 1.6;
      float rise = smoothstep(0.0, 0.35, tau), fall = smoothstep(0.55, 1.6, tau);
      float tall = (1.6 + h.z * 1.8) * (0.55 + 0.45 * strength);
      axis = normalize(vec3(0.0, 1.0, 0.0) + outward * 0.2 + wind3 * uWind * 0.35 + side * 0.25);   // 贴着岸面往上冲
      centre = shore + side * 0.6 + outward * (0.05 + 0.25 * tau) + axis * tall * 0.45 * (rise - fall * 0.7);
      size = tall * 0.55 * (0.6 + 0.6 * rise);                       // 宽：一团炸开的水，而不是一根光柱
      stretch = 1.25 + 0.35 * rise;
      cell = floor(h.w * 4.0);
      alpha = strength * rise * (1.0 - fall);`
  });

  /* ---------------- ① 拍岸水滴 */
  createDrift(scene, {
    count: 3200, order: 7, color: [0.9, 0.95, 1.0], uniforms: edge,
    glsl: SEA + BURST,
    body: /* glsl */`
      vec3 shore, outward; float tau, strength;
      burst(h, shore, outward, tau, strength);
      float up = (3.2 + h.y * 3.6) * (0.6 + 0.4 * strength), out2 = 0.1 + h.z * 0.9;   // 水滴大多往上抛，少数落回海里
      vec3 side = vec3(-outward.z, 0.0, outward.x) * (h.w - 0.5) * 2.2;
      centre = shore + side + outward * out2 * tau + wind3 * uWind * 1.6 * tau * tau + vec3(0.0, up * tau - 4.9 * tau * tau, 0.0);
      size = 0.06 + h.y * 0.1;
      stretch = 1.6;
      alpha = strength * smoothstep(0.0, 0.05, tau) * (1.0 - smoothstep(0.6, 1.5, tau)) * step(-0.2, centre.y) * 0.95;`
  });

  /* ---------------- ② 岸雾：炸完留下的一团水汽，顺风飘走 */
  createDrift(scene, {
    count: 520, order: 7, color: [0.92, 0.96, 1.0], uniforms: edge,
    glsl: SEA + BURST,
    body: /* glsl */`
      vec3 shore, outward; float tau, strength;
      burst(h, shore, outward, tau, strength);
      float life = clamp(tau / 2.6, 0.0, 1.0);
      // 雾从岸面腾起、贴着岸散开，被风带走的距离不超过两米：不能变成飘在海上的亮团
      centre = shore + outward * (0.1 + h.z * 0.3) + wind3 * (0.3 + 1.6 * uWind) * life + vec3((h.y - 0.5) * 1.4, 0.6 + 1.8 * life * h.y, (h.w - 0.5) * 1.4);
      size = 0.8 + 1.8 * life;
      stretch = 1.15;
      alpha = strength * smoothstep(0.0, 0.08, life) * pow(1.0 - life, 2.4) * 0.42;   // 炸开那一刻一团亮雾，随后顺风淡去`
  });

  /* ---------------- ③ 浪尖飞沫：只在相机周围，离岸才有 */
  const spin = createDrift(scene, {
    count: 1800, order: 6, color: [0.9, 0.95, 1.0],
    uniforms: { uCenter: { value: new THREE.Vector2() } },
    glsl: SEA,
    body: /* glsl */`
      float box = 60.0;
      vec2 blown = h.xy * box + uWindDir * uWindRun * (h.z * 0.5 + 0.3);
      vec2 p = mod(blown - uCenter + box * 0.5, vec2(box)) - box * 0.5 + uCenter;
      float hop = fract(h.w * 7.0 + uTime * (h.z + 0.8));
      float wave = waveHeight(p, uTime);
      centre = vec3(p.x, wave + hop * uWind * 0.75 + 0.05, p.y);
      size = hop * 0.3 + 0.07;
      stretch = uWind * 3.0 + 1.0;
      float shoreR = shoreRadius(atan(p.x, p.y));
      alpha = smoothstep(0.05, 0.25, wave) * smoothstep(0.5, 0.9, uWind) * (1.0 - hop) * smoothstep(shoreR + 0.5, shoreR + 3.0, length(p)) * 0.62;`
  });

  /* ---------------- ④ 船：船头水花 + 船尾航迹 */
  const boatU = { uBoat: { value: new THREE.Vector3(0, -99, 0) }, uFwd: { value: new THREE.Vector3(1, 0, 0) } };
  createDrift(scene, {
    count: 360, order: 7, color: [0.89, 0.94, 0.98], uniforms: boatU,
    glsl: SEA,
    body: /* glsl */`
      vec3 right = normalize(cross(uFwd, vec3(0.0, 1.0, 0.0)));
      float period = 0.9 + h.z * 0.7, tau = fract(uTime / period + h.x) * period;
      float sideSign = h.y < 0.5 ? -1.0 : 1.0;
      vec3 bow = uBoat + uFwd * 4.8 + right * sideSign * 0.9;
      vec3 v = right * sideSign * (1.2 + h.w * 1.6) + uFwd * 0.8 + vec3(0.0, 1.6 + h.w * 2.2, 0.0);
      centre = bow + v * tau + vec3(0.0, -4.9 * tau * tau, 0.0) + wind3 * uWind * tau;
      size = 0.06 + h.w * 0.1;
      alpha = (0.15 + 0.85 * smoothstep(0.2, 0.8, uWind)) * smoothstep(0.0, 0.05, tau) * (1.0 - smoothstep(0.4, 0.9, tau / period)) * step(-0.3, centre.y - waveHeight(centre.xz, uTime)) * 0.6;`
  });
  createDrift(scene, {
    count: 1100, order: 6, color: [0.82, 0.9, 0.95], uniforms: boatU,
    glsl: SEA,
    body: /* glsl */`
      vec3 right = normalize(cross(uFwd, vec3(0.0, 1.0, 0.0)));
      float d = h.x * 20.0;                                         // 船尾往后的距离
      float side = h.y < 0.5 ? -1.0 : 1.0;
      float wakeLine = side * (0.3 + d * 0.06);
      float jitter = (h.w - 0.5) * (0.12 + d * 0.025);
      vec3 p = uBoat - uFwd * (4.0 + d) + right * (wakeLine + jitter);
      centre = vec3(p.x, waveHeight(p.xz, uTime) + 0.04, p.z);
      size = 0.06 + d * 0.005 + h.z * 0.07;
      stretch = 1.55;
      alpha = (1.0 - h.x) * (1.0 - h.x) * smoothstep(0.0, 0.08, h.x) * (0.3 + 0.35 * h.w) * 0.18;`
  });

  return {
    update() {
      spin.uniforms.uCenter.value.set(camera.position.x, camera.position.z);
      const b = boat();
      if (b) { boatU.uBoat.value.copy(b.position); boatU.uFwd.value.copy(b.forward).setY(0).normalize(); }
    }
  };
}
