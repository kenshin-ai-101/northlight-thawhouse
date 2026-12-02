/**
 * [INPUT]: 依赖 core/state.js 的 U（skyUniforms 只做引用挑选）
 * [OUTPUT]: 对外提供 GLSL_NOISE、GLSL_SKY（skyColor/auroraColor）、skyUniforms()
 * [POS]: render 的着色器词汇表。天空穹顶、海面反射、材质环境光三处共用同一个 skyColor——海里倒映的就是头顶的那片天。
 * * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { U } from '../core/state.js';

export const GLSL_NOISE = /* glsl */`
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm3(vec2 p){ return vnoise(p) * 0.55 + vnoise(p * 2.07 + 7.1) * 0.29 + vnoise(p * 4.13 - 3.7) * 0.16; }
`;

/* ------------------------------------------------------------------ */
/* 天空：三段渐变 + 多层极光幕 + 雪雾                                   */
/* 极光噪声采样在单位圆 h=dir.xz 上，绕一圈无接缝；sin 的方位倍频取整数  */
/* ------------------------------------------------------------------ */
export const GLSL_SKY = /* glsl */`
uniform vec3 uSkyTop, uSkyMid, uHorizon, uAurA, uAurB;
uniform float uAurora, uAurTime, uHaze;
#ifndef AURORA_BANDS
#define AURORA_BANDS 3
#endif
vec3 auroraColor(vec3 d){
  if(uAurora < 0.003 || d.y <= 0.0) return vec3(0.0);
  vec2 h = normalize(d.xz + vec2(1e-5));
  float az = atan(h.x, h.y), t = uAurTime;
  vec3 acc = vec3(0.0);
  for(int i = 0; i < AURORA_BANDS; i++){
    float fi = float(i);
    // 幕的下缘随方位蛇行：低频大摆 + 高频小褶
    float hem = 0.045 + fi * (0.068 + 0.05 * uAurora)
              + (0.028 + 0.02 * uAurora) * sin(az * (2.0 + fi) + t * (0.42 + 0.12 * fi) + fi * 1.9)
              + 0.016 * sin(az * (7.0 + 2.0 * fi) - t * 0.75 + fi * 3.7);
    float y = d.y - hem;
    // 越往上越被"吹斜"，垂直光柱因此有了帷幔的褶
    vec2 drift = h + vec2(-h.y, h.x) * y * 0.13 * sin(t * 0.28 + fi * 1.7);
    float coarse = vnoise(drift * (34.0 + 10.0 * fi) + vec2(t * 0.75, -t * 0.4) + fi * 11.3);
    #ifdef AURORA_LITE
      float fine = 0.5;
    #else
      float fine = vnoise(drift * 92.0 - vec2(t * 1.25, t * 0.65) + fi * 2.9);
    #endif
    float rays = 0.2 + 1.2 * coarse * coarse + 0.36 * fine;
    float curtain = smoothstep(-0.015, 0.011, y) * exp(-max(y, 0.0) * (18.5 - 10.5 * uAurora + 1.6 * fi));
    float underglow = exp(-abs(y) * 23.0) * 0.19;
    float patchy = smoothstep(0.2, 0.8, vnoise(h * 2.2 + vec2(fi * 5.1 + t * 0.09, -t * 0.065)));
    patchy = mix(patchy, 1.0, uAurora * 0.4);
    vec3 tint = mix(uAurA, uAurB, smoothstep(0.004, 0.09 + 0.03 * fi, y));
    acc += tint * (curtain * rays + underglow) * patchy * (1.0 - 0.15 * fi);
  }
  float pulse = 1.0 + 0.26 * uAurora * uAurora * sin(t * 1.6 + az * 3.0);
  return acc * uAurora * (0.34 + 0.8 * uAurora) * pulse;
}
vec3 skyColor(vec3 d){
  float y = max(d.y, 0.0);
  vec3 c = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.17, y));
  c = mix(c, uSkyTop, smoothstep(0.12, 0.62, y));
  c += auroraColor(d) * (1.0 - 0.82 * uHaze);
  c += uAurA * uAurora * uAurora * 0.07 * exp(-y * 5.0);           // 地平线被极光托起的一层绿
  return mix(c, uHorizon, uHaze * (1.0 - 0.45 * smoothstep(0.0, 0.8, y)));
}
`;

export const skyUniforms = () => ({
  uSkyTop: U.skyTop, uSkyMid: U.skyMid, uHorizon: U.horizon, uAurA: U.aurA, uAurB: U.aurB,
  uAurora: U.aurora, uAurTime: U.aurTime, uHaze: U.haze
});
