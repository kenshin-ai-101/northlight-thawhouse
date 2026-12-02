/**
 * [INPUT]: 依赖 three 的 ShaderMaterial/UniformsLib，依赖 render/glsl.js 的 GLSL_NOISE，依赖 core/state.js 的 U
 * [OUTPUT]: 对外提供 PANE(窗玻璃尺寸与窗棂位置)、windowMaterial(seed) → 透明 ShaderMaterial(预乘 alpha)
 * [POS]: world 的窗玻璃：透明的，屋里那间真几何的房间(interior.js)直接透出来；玻璃只负责三件事——
 *        掠射时映天(菲涅尔)、冷天从每格玻璃边框与窗棂向内长出羽状冰花(U.frost)、冰花被屋里灯光透成暖白。
 *        cabin.js 造窗，ui/picker.js 让它可被点击
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE } from '../render/glsl.js';
import { U } from '../core/state.js';

/* 窗玻璃：宽 0.84、高 0.94；十字窗棂竖在 x=0、横在 y=0.05（与 cabin.js 的窗洞与窗棂零件同形） */
export const PANE = { w: 0.84, h: 0.94, barY: 0.05, bar: 0.03 };

const vertexShader = /* glsl */`
  varying vec3 vPos; varying vec3 vCam; varying vec2 vUv;
  #include <fog_pars_vertex>
  void main(){
    vPos = position; vUv = uv;
    vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;   // 相机挪进玻璃的局部空间
    vec4 mvPosition = viewMatrix * modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;

const fragmentShader = /* glsl */`
  uniform float uFrost, uFlicker, uSeed;
  uniform vec3 uHorizon, uSkyMid;
  varying vec3 vPos; varying vec3 vCam; varying vec2 vUv;
  #include <fog_pars_fragment>
  ${GLSL_NOISE}

  /* ---------------- 冰花：从每一格玻璃的边框与窗棂向里长出的羽状枝晶，底边更厚
     每条边按切向切成格子，一格一根主枝：主枝长度随机，两侧斜出细羽，越往尖越细 */
  float frostMask(vec2 q, out float fern){
    float bar = ${PANE.bar.toFixed(3)}, hw = ${(PANE.w / 2).toFixed(3)}, hh = ${(PANE.h / 2).toFixed(3)}, by = ${PANE.barY.toFixed(3)};
    vec4 d = vec4(abs(q.x) - bar, hw - abs(q.x), abs(q.y - by) - bar, hh - abs(q.y));   // 到四种边的距离
    float e = min(min(d.x, d.y), min(d.z, d.w));
    float s = (e == d.x || e == d.y) ? q.y : q.x;                                     // 沿最近那条边的切向坐标
    float bottom = smoothstep(0.0, -0.45, q.y);
    float reach = uFrost * (0.07 + 0.11 * fbm3(q * 5.0 + uSeed * 5.0) + 0.1 * bottom);

    float cellN = 26.0, id = floor(s * cellN + uSeed * 7.0), u = fract(s * cellN + uSeed * 7.0) - 0.5;
    float len = reach * (0.45 + 0.9 * hash12(vec2(id, uSeed * 13.0)));
    float k = clamp(e / max(len, 1e-3), 0.0, 1.0);                                     // 0 根部 → 1 枝尖
    float bend = 0.18 * sin(e * 40.0 + id * 2.3);
    float stem = smoothstep(0.07, 0.02, abs(u + bend)) * step(e, len);
    float barbs = smoothstep(0.62, 0.92, sin((e * 2.2 + abs(u + bend)) * 150.0) * 0.5 + 0.5)
                * step(abs(u + bend), 0.42 * (1.0 - k)) * step(e, len);
    float crust = 1.0 - smoothstep(reach * 0.25, reach * 0.45, e + 0.015 * (vnoise(q * 60.0) - 0.5));
    fern = max(stem, barbs * 0.7) * (1.0 - 0.6 * k);
    return clamp(max(crust, fern) + 0.25 * fern, 0.0, 1.0) * step(0.004, uFrost);
  }

  void main(){
    vec3 V = normalize(vCam - vPos);                     // 玻璃局部空间：+z 朝屋外
    float fres = 0.05 + 0.95 * pow(1.0 - clamp(abs(V.z), 0.0, 1.0), 5.0);

    // 冰花把屋里的光漫射开：远看是一层暖白的毛玻璃，近看是蕨叶纹
    float fern; float m = frostMask(vPos.xy, fern) * 0.92;
    float grain = vnoise(vPos.xy * 140.0);
    vec3 frosted = (vec3(0.95, 0.66, 0.4) * (0.42 + 0.35 * grain) + vec3(1.0, 0.9, 0.78) * fern * 0.55) * uFlicker;
    float haze = uFrost * 0.18;                                                    // 整片玻璃一层薄雾
    vec3 sky = mix(uHorizon, uSkyMid, 0.5) * 0.8;

    // 预乘 alpha：冰花 → 雾 → 映天，一层层叠上去
    vec3 col = frosted * m;
    float a = m;
    col += vec3(0.9, 0.62, 0.36) * 0.5 * haze * (1.0 - a); a += haze * (1.0 - a);
    float r = fres * 0.7 * (1.0 - a);
    col += sky * r; a += r;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
    #include <fog_fragment>
  }`;

/** seed ∈ [0,1)：每扇窗的冰花长法不同 */
export function windowMaterial(seed) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uFrost: U.frost, uFlicker: U.flicker, uHorizon: U.horizon, uSkyMid: U.skyMid,
      uSeed: { value: seed }
    },
    vertexShader, fragmentShader, fog: true,
    transparent: true, premultipliedAlpha: true, depthWrite: false
  });
}
