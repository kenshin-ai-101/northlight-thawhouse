/**
 * [INPUT]: 依赖 core/state.js 的 U（skyUniforms 只做引用挑选）
 * [OUTPUT]: 对外提供 GLSL_NOISE、GLSL_SKY（skyColor/auroraColor/cloudLayer）、skyUniforms()
 * [POS]: render 的着色器词汇表。天空穹顶、海面反射、材质环境光三处共用同一个 skyColor——海里倒映的就是头顶的那片天。
 *        云(cloudLayer)也在这里：北极开阔海上的层积云——顺风拉长的云街 + billow 对流泡，按 cameraPosition 与 260m 云底求交(有视差)，
 *        厚核石板灰、薄边半透并被背后极光透亮，灯塔照暖正上方云底(uBeacon=U.glints[0])；风暴时再压一层 90m 碎雨云，地平线垂雪幡(snowVeil)。
 *        云量 U.cloudCover：晴夜/极光夜 0，小雪破碎，大雪近阴天；海面用 CLOUD_LITE 省掉细节与碎雨云。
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
uniform vec3 uSkyTop, uSkyMid, uHorizon, uAurA, uAurB, uCloudLight;
uniform float uAurora, uAurTime, uHaze, uCloudCover;
uniform vec2 uCloudDrift, uCloudWind;
uniform vec4 uBeacon;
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
/* ================================================================== */
/* 北极海上的云：冷空气从冰面吹上开阔海，云排成顺风的"云街"——             */
/* 主云底 ~260m 的层积云(顺风拉长的卷 + 团块)，风暴时其下压一层 ~90m 的碎雨云 */
/* 快速掠过；地平线垂下一幕幕雪幡。云在世界里(按 cameraPosition 求交)，飞行有视差。 */
/* 夜里云自己不发光：厚的云核是深石板灰，薄边透出背后的天与极光；             */
/* 灯塔从下方把正上方的云底照出一团暖。rgb = 云的光，a = 还透得过多少天       */
/* ================================================================== */
const float CLOUD_BASE = 260.0, SCUD_BASE = 90.0;
vec2 windFrame(vec2 p){ vec2 w = normalize(uCloudWind + vec2(1e-4, 0.0)); return vec2(dot(p, w), dot(p, vec2(-w.y, w.x))); }
float deckShape(vec2 p){
  vec2 a = windFrame(p);                                    // x 顺风、y 横风
  a.x *= 0.42;                                              // 顺风拉长
  a += 0.6 * vec2(vnoise(a * 0.9 + 4.3), vnoise(a * 0.9 - 2.1)) - 0.3;
  float streets = 0.5 + 0.5 * sin(a.y * 3.3 + 1.6 * vnoise(a * vec2(0.5, 1.4)));
  // 大尺度给团，中尺度用 billow(1-|2n-1|) 鼓出一个个对流泡，细尺度把边啃碎
  float s = vnoise(a * 1.3) * 0.42 + (1.0 - abs(vnoise(a * 2.9 + 3.1) * 2.0 - 1.0)) * 0.27 + vnoise(a * 6.1 - 1.7) * 0.14;
  #ifndef CLOUD_LITE
    s += (vnoise(a * 12.5 + 5.3) - 0.5) * 0.16 + (vnoise(a * 26.0 - 7.7) - 0.5) * 0.08;
  #endif
  return smoothstep(0.2, 0.68, s * 0.78 + streets * 0.3 * (0.4 + 0.6 * uCloudCover));   // 归一到 0..1
}
float coverMap(float shape, float cover){ return clamp((shape - (1.0 - cover)) / max(cover, 0.05) * 2.2, 0.0, 1.0); }

vec4 cloudLayer(vec3 d){
  if(d.y < 0.004 || uCloudCover < 0.01) return vec4(0.0, 0.0, 0.0, 1.0);
  float camY = clamp(cameraPosition.y, -50.0, CLOUD_BASE - 40.0);
  float dist = (CLOUD_BASE - camY) / (d.y + 0.012);
  vec2 wp = cameraPosition.xz + d.xz * dist;
  vec2 q = (wp - uCloudDrift) * 0.0021;
  float cover = clamp(uCloudCover + (vnoise(q * 0.23 + 0.37) - 0.5) * 0.45, 0.0, 0.99);
  float shape = deckShape(q), dens = coverMap(shape, cover);
  float far = smoothstep(600.0, 2600.0, dist);                // 远处云挤成一片，溶进地平线雾
  dens = mix(dens, cover, far * 0.7);
  float alpha = smoothstep(0.0, 0.9, dens);

  // 朝主光偏一步再采一次：迎光的一侧薄而亮、背光的一侧厚而暗——夜里只是一点点立体
  #ifdef CLOUD_LITE
    float rim = 0.0;
  #else
    // 用原始形状而非覆盖率求差：阴天整片盖满(dens 饱和)时云团照样有起伏
    float rim = clamp((shape - deckShape(q + normalize(uCloudLight.xz + 1e-4) * 0.06)) * 2.5, -0.5, 0.5);
  #endif
  // 去掉地平线色里被极光染的绿：云底是灰蓝的，极光在云上面，只给薄边一丝
  vec3 base = vec3(dot(mix(uHorizon, uSkyMid, 0.5), vec3(0.3, 0.45, 0.25))) * vec3(0.7, 0.88, 1.3);
  vec3 slate = base * 0.48;                                                   // 厚云核：深石板蓝灰
  vec3 thin = base * 1.35 + mix(uAurA, uAurB, 0.3) * uAurora * uAurora * 0.05;
  // 明暗看云有多厚(shape)，不看盖没盖住(dens)：阴天整片盖满时，云团与云缝仍分得出深浅
  float thick = smoothstep(0.05, 0.95, dens * shape * 1.2);
  vec3 lit = mix(thin, slate, thick);
  lit *= 1.0 + rim * 1.2;
  alpha *= mix(0.45, 1.0, thick);                              // 薄处半透：极光和星从云边透过来
  // 灯塔把正上方的云底照暖：离灯越近越亮，大雪里光被雪幕吃掉一半
  float bd = length(wp - uBeacon.xz);
  lit += vec3(1.0, 0.62, 0.32) * 0.09 * uBeacon.w * exp(-bd * bd / 9000.0) * smoothstep(0.1, 0.6, dens);

  #ifndef CLOUD_LITE
    // 碎雨云：风暴时更低更快的破碎云片，从主云底下面掠过
    float scudAmt = smoothstep(0.55, 0.9, uCloudCover);
    if(scudAmt > 0.01){
      float ds = (SCUD_BASE - min(camY, SCUD_BASE - 25.0)) / (d.y + 0.012);
      vec2 sq = windFrame((cameraPosition.xz + d.xz * ds - uCloudDrift * 2.2) * 0.0085) * vec2(0.35, 1.0);
      float sc = vnoise(sq) * 0.55 + vnoise(sq * 2.3 + 1.7) * 0.3 + vnoise(sq * 5.1 - 3.3) * 0.15;
      float sa = smoothstep(0.52, 0.8, sc) * scudAmt * 0.75 * (1.0 - smoothstep(150.0, 450.0, ds));   // 远处碎云不采：高频噪声会摩尔纹
      lit = mix(lit, slate * 0.82, sa);
      alpha = 1.0 - (1.0 - alpha) * (1.0 - sa);
    }
  #endif
  lit = mix(lit, uHorizon, far * 0.8);
  alpha *= smoothstep(0.004, 0.05, d.y);
  return vec4(lit, 1.0 - alpha);
}
/* 雪幡：地平线上从云底垂到海面的一幕幕灰纱，随云漂移；只在云量大时出现 */
float snowVeil(vec3 d){
  if(uCloudCover < 0.2 || d.y > 0.16) return 0.0;
  vec2 h = normalize(d.xz + vec2(1e-5));
  float az = atan(h.x, h.y), drift = dot(uCloudDrift, vec2(0.0013, 0.0011));
  float body = smoothstep(0.42, 0.75, vnoise(vec2(az * 4.0 + drift, 1.3)) * 0.7 + vnoise(vec2(az * 9.0 - drift, 7.1)) * 0.3);
  float streak = 0.75 + 0.25 * vnoise(vec2(az * 70.0 + drift * 3.0, d.y * 6.0));
  return body * streak * smoothstep(0.16, 0.03, d.y) * smoothstep(0.2, 0.7, uCloudCover);
}
vec3 skyColor(vec3 d){
  vec4 cl = cloudLayer(d);
  vec3 aur = auroraColor(d);
  float y = max(d.y, 0.0);
  vec3 c = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.17, y));
  c = mix(c, uSkyTop, smoothstep(0.12, 0.62, y));
  c += aur * (1.0 - 0.82 * uHaze) * cl.a * cl.a;                   // 极光在云后面
  cl.rgb += aur * 0.4 * smoothstep(0.0, 0.5, cl.a + 0.25);          // 薄云边被背后的极光透亮，云核不亮
  c += uAurA * uAurora * uAurora * 0.07 * exp(-y * 5.0);           // 地平线被极光托起的一层绿
  c = c * cl.a + cl.rgb * (1.0 - cl.a);                             // 云盖住天与极光
  c = mix(c, mix(uHorizon, uSkyMid, 0.3) * 0.7, snowVeil(d) * 0.6);  // 远处的雪幡
  return mix(c, uHorizon, uHaze * (1.0 - 0.45 * smoothstep(0.0, 0.8, y)));
}
`;

export const skyUniforms = () => ({
  uSkyTop: U.skyTop, uSkyMid: U.skyMid, uHorizon: U.horizon, uAurA: U.aurA, uAurB: U.aurB,
  uAurora: U.aurora, uAurTime: U.aurTime, uHaze: U.haze,
  uCloudCover: U.cloudCover, uCloudDrift: U.cloudDrift, uCloudWind: U.windDir, uCloudLight: U.keyDir,
  uBeacon: { get value() { return U.glints.value[0]; } }                // 灯塔灯：xyz 世界位置，w 强度
});
