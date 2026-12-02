/**
 * [INPUT]: 依赖 three 的 MeshStandardMaterial(onBeforeCompile 注入)，依赖 core/state.js 的 U，
 *          依赖 ./textures.js 的 PHOTO/BAKED，依赖 ./glsl.js 的 GLSL_NOISE
 * [OUTPUT]: 对外提供 surface(options) 材质工厂(kind: plain/photo/ice/rock/snow/berg/clear)与 M 材质库（rock/boulder/plaster/paint/dark/steel/timber/planks/bark/roof/ice/icicle/berg/snow/feather/hull）
 * [POS]: render 的"统一光照语言"(普通与实例化网格通用)。全场所有实体共用这一套注入：朝上的面自动积雪、阴影里的雪发蓝、
 *        极光染亮朝天的面、光滑面映出天空；雪的照片颗粒走三平面，陡面(雪檐/雪堆侧壁)不被拉成竖条——画面之所以"浑然一体"，靠的就是没有任何物体游离在这套规则之外
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { U } from '../core/state.js';
import { PHOTO, BAKED } from './textures.js';
import { GLSL_NOISE } from './glsl.js';

const KIND = { plain: 0, photo: 1, ice: 2, rock: 3, snow: 4, berg: 5, clear: 6 };

/* ------------------------------------------------------------------ */
/* 顶点注入：世界坐标 + 世界法线                                        */
/* ------------------------------------------------------------------ */
const VERT_DECL = 'varying vec3 vSfW; varying vec3 vSfN;';
const VERT_BODY = /* glsl */`
  vec4 sfObjP = vec4(transformed, 1.0); vec3 sfObjN = objectNormal;
  #ifdef USE_INSTANCING
    sfObjP = instanceMatrix * sfObjP; sfObjN = mat3(instanceMatrix) * sfObjN;   // 实例化物体（碎冰群）也要拿到真实世界坐标
  #endif
  vSfW = (modelMatrix * sfObjP).xyz;
  vSfN = mat3(modelMatrix) * sfObjN;`;

/* ------------------------------------------------------------------ */
/* 片元声明：三平面采样 + 共享 uniform                                   */
/* ------------------------------------------------------------------ */
const FRAG_DECL = /* glsl */`
varying vec3 vSfW; varying vec3 vSfN;
uniform float uCover, uSnowMul, uGrain, uPhotoGain, uIceScale, uIceBand, uTime;
uniform vec3 uAurGlow, uHorizon, uSkyMid, uKeyDir;
uniform sampler2D uSnowPhoto, uSnowNormal, uSnowRipple, uIceTex, uIcePhoto, uIceNormal, uRockTex;
${GLSL_NOISE}
vec3 triWeights(vec3 n){ vec3 w = pow(abs(n), vec3(4.0)); return w / (w.x + w.y + w.z + 1e-4); }
vec4 tri(sampler2D t, vec3 p, vec3 w){ return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z; }
/* 三平面法线：把每个投影面的切线空间法线摆回世界轴 */
vec3 triNormal(sampler2D t, vec3 p, vec3 w){
  vec2 a = texture2D(t, p.zy).xy * 2.0 - 1.0, b = texture2D(t, p.xz).xy * 2.0 - 1.0, c = texture2D(t, p.xy).xy * 2.0 - 1.0;
  return vec3(0.0, a.y, a.x) * w.x + vec3(b.x, 0.0, b.y) * w.y + vec3(c.x, c.y, 0.0) * w.z;
}
float luma(vec3 c){ return dot(c, vec3(0.3, 0.59, 0.11)); }
`;

/* ------------------------------------------------------------------ */
/* 片元：基色（按种类）→ 积雪覆盖                                       */
/* ------------------------------------------------------------------ */
const FRAG_COLOR = /* glsl */`
  vec3 sfN = normalize(vSfN);
  float sfUp = sfN.y;
  vec3 sfW3 = triWeights(sfN);
  vec3 sfTint = vec3(1.0);
  #ifdef USE_COLOR
    sfTint = vColor;
  #endif
  float sfRough = roughness, sfMetal = metalness, sfIce = 0.0;
  vec3 sfBump = vec3(0.0);
  float sfA = vnoise(vSfW.xz * 2.3 + vSfW.y * vec2(1.7, 2.9));
  float sfB = vnoise(vSfW.xy * vec2(11.0, 3.5) + vSfW.z * 7.3);

  #if SURF_KIND == 1
    // 照片：纹理给颗粒，顶点色给染色；alpha 里存的是粗糙度
    vec4 sfT = texture2D(map, vMapUv);
    diffuseColor.rgb *= sfTint * sfT.rgb * uPhotoGain;
    sfRough = clamp(mix(roughness, sfT.a, 0.8), 0.08, 1.0);
    sfMetal *= smoothstep(0.85, 0.4, sfT.a);
  #elif SURF_KIND == 2
    // 冰：两种尺度的烘焙冰 + 照片冰的裂纹，颜色始终留在自己的蓝里
    vec4 sfI = tri(uIceTex, vSfW * uIceScale * 0.34, sfW3);
    vec4 sfJ = tri(uIceTex, vSfW * uIceScale * 1.45 + 0.3, sfW3);
    float strata = vnoise(vec2(vSfW.y * uIceScale * 5.5 + sfI.r * 2.4, 3.1)) * 0.65 + vnoise(vec2(vSfW.y * uIceScale * 19.0 + sfJ.r, 7.7)) * 0.35;
    vec3 ice = mix(vec3(0.52, 0.71, 0.80), vec3(0.06, 0.28, 0.44), smoothstep(0.34, 0.82, sfI.r * 0.66 + strata * 0.46));
    ice = mix(ice, vec3(0.01, 0.095, 0.2), smoothstep(0.3, 0.85, sfI.g) * 0.8 + smoothstep(0.5, 0.95, sfJ.g) * 0.3);
    ice = mix(ice, vec3(0.74, 0.84, 0.9), smoothstep(0.55, 0.95, sfJ.b * 0.6 + sfI.b * 0.4) * 0.6);
    vec4 sfP = tri(uIcePhoto, vSfW * uIceScale * 0.55, sfW3);
    ice *= mix(1.0, clamp(luma(sfP.rgb) / 0.095, 0.55, 2.6), 0.36);
    vec3 crust = mix(vec3(0.27, 0.37, 0.43), vec3(0.62, 0.71, 0.76), smoothstep(0.25, 0.85, sfJ.b * 0.55 + sfI.b * 0.45));
    ice = mix(ice, crust, smoothstep(0.62, 0.92, sfUp) * 0.88);
    float wet = 1.0 - smoothstep(0.0, uIceBand * 0.55, vSfW.y);
    ice = mix(ice, ice * vec3(0.36, 0.66, 0.74), wet);
    float lap = (1.0 - smoothstep(0.0, uIceBand * 0.09 + 0.035, abs(vSfW.y - 0.035 - 0.035 * sin(uTime * 1.7 + vSfW.x * 2.1 + vSfW.z * 1.6))))
              * smoothstep(0.34, 0.74, vnoise(vSfW.xz * 5.5 + uTime * 0.55));
    ice = mix(ice, vec3(0.8, 0.88, 0.94), lap * 0.85);
    diffuseColor.rgb *= sfTint * ice;
    sfRough = mix(mix(0.2 + 0.42 * sfJ.b, clamp(sfP.a * 1.4, 0.1, 0.75), 0.5), 0.12, wet);
    sfIce = 1.0;
    sfBump += triNormal(uIceNormal, vSfW * uIceScale * 0.55, sfW3) * 0.8;
  #elif SURF_KIND == 3
    // 礁岩：深色玄武岩 + 节理裂缝 + 地衣，水线附近发黑、挂一层薄冰釉
    vec4 sfR = tri(uRockTex, vSfW * 0.16, sfW3);
    vec4 sfR2 = tri(uRockTex, vSfW * 0.61 + 0.27, sfW3);
    float tone = sfR.r * 0.6 + sfR2.r * 0.4;
    vec3 rock = mix(vec3(0.028, 0.032, 0.038), vec3(0.15, 0.15, 0.155), smoothstep(0.25, 0.8, tone));
    rock = mix(rock, vec3(0.01, 0.011, 0.014), max(sfR.g, sfR2.g * 0.6) * 0.85);
    rock = mix(rock, vec3(0.30, 0.25, 0.12), sfR.b * 0.55 * smoothstep(-0.2, 0.5, sfUp));
    float wetRock = 1.0 - smoothstep(0.15, 0.9, vSfW.y);
    rock *= mix(1.0, 0.45, wetRock);
    float glaze = (1.0 - smoothstep(0.0, 0.12, abs(vSfW.y - 0.28 - 0.06 * sin(vSfW.x * 1.3 + vSfW.z)))) * smoothstep(0.35, 0.6, vnoise(vSfW.xz * 3.0));
    rock = mix(rock, vec3(0.45, 0.6, 0.68), glaze * 0.7);
    diffuseColor.rgb *= sfTint * rock;
    sfRough = mix(0.82 - 0.2 * sfR2.r, 0.22, max(wetRock * 0.8, glaze));
    // 由烘焙层理求一个粗略梯度做凹凸
    vec4 sfRx = tri(uRockTex, vSfW * 0.16 + vec3(0.004), sfW3);
    sfBump += (vec3(sfRx.r - sfR.r, 0.0, sfRx.r - sfR.r) * 18.0 - vec3(sfR.g, 0.0, -sfR.g) * 0.5) * (1.0 - abs(sfUp) * 0.5);
  #elif SURF_KIND == 5
    // 冰山：借礁岩的烘焙层理当"冰岩"——钢蓝主体、幽蓝冲沟、霜白棱脊；吃水处发青发亮
    vec4 sfR = tri(uRockTex, vSfW * 0.11, sfW3);
    vec4 sfR2 = tri(uRockTex, vSfW * 0.43 + 0.27, sfW3);
    float tone = sfR.r * 0.6 + sfR2.r * 0.4;
    vec3 berg = mix(vec3(0.03, 0.13, 0.32), vec3(0.28, 0.53, 0.78), smoothstep(0.2, 0.85, tone));
    berg = mix(berg, vec3(0.01, 0.045, 0.12), max(sfR.g, sfR2.g * 0.7) * 0.55);
    berg = mix(berg, vec3(0.6, 0.76, 0.86), smoothstep(0.5, 0.95, sfR2.b) * 0.3);
    float wet = 1.0 - smoothstep(0.0, uIceBand * 0.4, vSfW.y);
    berg = mix(berg, vec3(0.1, 0.42, 0.55), wet * 0.7);
    diffuseColor.rgb *= sfTint * berg;
    sfRough = mix(0.5 - 0.2 * sfR2.r, 0.14, wet);
    sfIce = 0.55;
    vec4 sfRx = tri(uRockTex, vSfW * 0.11 + vec3(0.006), sfW3);
    sfBump += (vec3(sfRx.r - sfR.r, 0.0, sfRx.r - sfR.r) * 14.0 - vec3(sfR.g, 0.0, -sfR.g) * 0.6) * (1.0 - abs(sfUp) * 0.4);
  #elif SURF_KIND == 6
    // 清冰(冰凌)：顶点色就是反照率——乳白处是裹着气泡的浑冰，暗青处是清冰。
    // 清冰几乎是镜面、略透明，表面一圈圈冻结的水纹把高光打碎成一串亮点
    float sfClear = 1.0 - smoothstep(0.3, 0.7, luma(sfTint));
    diffuseColor.rgb *= sfTint;
    diffuseColor.a *= mix(1.0, 0.5, sfClear);                  // 清冰真透：背后的墙与窗光直接透过来，比任何近似都对
    sfRough = mix(0.32, 0.04, sfClear);
    float sfRip = vnoise(vec2(vSfW.y * 64.0, (vSfW.x + vSfW.z) * 7.0)) - 0.5;
    sfBump += vec3(sfRip, 0.0, vnoise(vec2(vSfW.y * 41.0 + 3.0, (vSfW.x - vSfW.z) * 9.0)) - 0.5) * 0.45;
  #else
    diffuseColor.rgb *= sfTint * (1.0 + uGrain * ((sfA - 0.5) * 0.28 + (sfB - 0.5) * 0.17));
  #endif

  // ---------------- 积雪：法线越朝上越容易积；边缘被噪声啃得参差
  float sfS = clamp(uCover * uSnowMul, 0.0, 1.0);
  float sfEdge = 1.06 - sfS * 0.76 + (vnoise(vSfW.xz * 2.1 + 7.0) - 0.5) * 0.55 + (vnoise(vSfW.xz * 11.0) - 0.5) * 0.24;
  float sfSnow = smoothstep(sfEdge - 0.05, sfEdge + 0.07, sfUp) * smoothstep(0.0, 0.14, sfS);
  #if SURF_KIND == 4
    sfSnow = 1.0;
  #elif SURF_KIND == 5
    // 冰山上的雪是一道道被风撕开的痕，不是整块铺满的面
    sfSnow *= smoothstep(0.26, 0.5, vnoise(vSfW.xz * 0.8 + vSfW.y * 1.4) * 0.55 + vnoise(vSfW.xy * 2.7 + vSfW.z * 1.9) * 0.45 + (sfUp - 0.6) * 0.5);
  #endif
  // 照片粉雪按两个尺度、两个朝向铺，互相打散重复
  mat2 sfRot = mat2(0.8, 0.6, -0.6, 0.8);
  vec2 sfUa = vSfW.xz * 0.27 + vSfW.y * 0.13, sfUb = sfRot * vSfW.xz * 0.105 + 0.37;
  // 颗粒走三平面：檐口雪檐、雪堆侧壁这类陡面不再被顶投影拉成竖条；凹凸只在朝上的面上用顶投影
  vec4 sfSa = tri(uSnowPhoto, vSfW * 0.27, sfW3), sfSb = tri(uSnowPhoto, vSfW * 0.105 + 0.37, sfW3);
  float sfFlat = smoothstep(0.15, 0.6, sfUp);
  vec2 sfN1 = (texture2D(uSnowNormal, sfUa).xy * 2.0 - 1.0) * sfFlat;
  vec2 sfN2 = (texture2D(uSnowNormal, sfUb).xy * 2.0 - 1.0) * sfRot * sfFlat;
  float sfGrain = clamp(1.0 + (luma(sfSa.rgb) / 0.38 - 1.0) * 1.7, 0.66, 1.18) * 0.62
                + clamp(1.0 + (luma(sfSb.rgb) / 0.38 - 1.0) * 1.5, 0.72, 1.16) * 0.38;
  vec3 sfSnowColor = vec3(0.76, 0.82, 0.9) * (0.93 + 0.08 * sfA + 0.06 * vnoise(vSfW.xz * 0.8)) * mix(1.0, sfGrain, 0.8);
  // 画进去的一点侧光：天光均匀时，雪面起伏仍然看得见
  sfSnowColor *= 1.0 + clamp(dot(sfN1, vec2(0.95, -0.7)) + dot(sfN2, vec2(0.6, -0.45)), -0.34, 0.24) * 0.5;
  diffuseColor.rgb = mix(diffuseColor.rgb, sfSnowColor, sfSnow);
  sfRough = mix(sfRough, mix(0.56, 0.86, sfSa.a), sfSnow);
  sfMetal *= 1.0 - sfSnow;
  sfIce *= 1.0 - sfSnow;
  vec2 sfWind = (texture2D(uSnowRipple, vSfW.xz * 0.21 + vSfW.y * 0.11).xy * 2.0 - 1.0) * sfFlat;
  sfBump = mix(sfBump, vec3(sfWind.x * 0.4 + sfN1.x * 1.45 + sfN2.x * 0.9, 0.0, sfWind.y * 0.4 + sfN1.y * 1.45 + sfN2.y * 0.9), sfSnow);
`;

/* ------------------------------------------------------------------ */
/* 片元：环境光——极光染色、天空镜面、雪与冰的次表面蓝、雪晶闪烁          */
/* ------------------------------------------------------------------ */
const FRAG_EMISSIVE = /* glsl */`
  vec3 sfToEye = cameraPosition - vSfW; float sfDist = length(sfToEye); vec3 sfV = sfToEye / max(sfDist, 1e-4);
  vec3 sfNw = inverseTransformDirection(normal, viewMatrix);
  float sfSky = clamp(sfUp * 0.75 + 0.25, 0.0, 1.0);
  totalEmissiveRadiance += uAurGlow * sfSky * sfSky * (diffuseColor.rgb * 0.8 + 0.025);
  float sfNdV = clamp(dot(sfNw, sfV), 0.0, 1.0);
  float sfFres = 0.04 + 0.96 * pow(1.0 - sfNdV, 4.0);
  float sfRy = reflect(-sfV, sfNw).y;
  vec3 sfEnv = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.6, sfRy)) * mix(0.35, 1.0, smoothstep(-0.4, 0.1, sfRy));
  totalEmissiveRadiance += sfEnv * sfFres * pow(1.0 - roughnessFactor, 2.0) * 1.35;
  totalEmissiveRadiance += sfEnv * diffuseColor.rgb * metalnessFactor * (1.15 - roughnessFactor * 0.6) * 1.7;
  // 光在雪里散射：背光面不是黑，是蓝
  float sfKey = dot(sfNw, uKeyDir);
  totalEmissiveRadiance += sfSnow * (vec3(0.010, 0.026, 0.058)
                         + vec3(0.028, 0.058, 0.128) * max(clamp((sfKey + 0.75) / 1.75, 0.0, 1.0) - clamp(sfKey, 0.0, 1.0), 0.0));
  if(sfIce > 0.0){
    float low = 1.0 - smoothstep(0.0, uIceBand * 2.4, vSfW.y);
    totalEmissiveRadiance += sfIce * vec3(0.0, 0.062, 0.086) * (0.2 + low * 1.1) * (1.0 - clamp(sfUp, 0.0, 1.0) * 0.7);
    totalEmissiveRadiance += sfIce * vec3(0.008, 0.085, 0.125) * pow(1.0 - sfNdV, 2.6) * 0.85;
  }
  #if SURF_KIND == 6
    // 透光：视线穿过清冰看见的是身后的夜空与极光，正对视线(冰薄、直透)最亮；掠射处冰厚，泛出冰体自身的青
    float sfThrough = 1.0 - smoothstep(0.3, 0.7, luma(sfTint));
    vec3 sfBehind = mix(uHorizon, uSkyMid, 0.35) + uAurGlow * 0.7;
    totalEmissiveRadiance += sfBehind * vec3(0.8, 0.92, 1.0) * sfThrough * (0.25 + 0.75 * sfNdV) * 0.3;
    totalEmissiveRadiance += vec3(0.02, 0.05, 0.065) * pow(1.0 - sfNdV, 1.6) * (0.4 + 0.6 * sfThrough);
  #endif
  // 雪晶：近处才有，按格子随机挑出朝向恰好对着月光的那几颗
  if(sfSnow > 0.05 && sfDist < 30.0){
    vec2 cell = floor(vSfW.xz * 62.0 + vSfW.y * 37.0);
    vec3 facet = normalize(vec3(hash12(cell + 7.1) - 0.5, 0.55, hash12(cell + 3.3) - 0.5));
    float spark = step(0.962, hash12(cell)) * pow(max(dot(reflect(-sfV, facet), uKeyDir), 0.0), 26.0);
    totalEmissiveRadiance += vec3(0.8, 0.9, 1.0) * spark * 2.6 * sfSnow * smoothstep(30.0, 9.0, sfDist);
  }`;

/* ------------------------------------------------------------------ */
/* 工厂                                                                */
/* ------------------------------------------------------------------ */
export function surface({
  kind = 'plain', color = 0xffffff, rough = 0.86, metal = 0, snow = 1, grain = 1,
  photo = null, photoGain = 1, relief = 1, uvDensity = 0.5, iceScale = 1, iceBand = 0.3,
  side = THREE.FrontSide, vertexColors = true
} = {}) {
  const tex = photo ? PHOTO[photo] : null;
  const m = new THREE.MeshStandardMaterial({
    color, roughness: rough, metalness: metal, side, vertexColors,
    ...(tex ? { map: tex.map, normalMap: tex.normal } : {})
  });
  if (tex) m.normalScale.set(relief, relief);
  m.defines = { SURF_KIND: KIND[tex ? 'photo' : kind] };
  if (kind === 'clear') m.transparent = true;            // 清冰的 alpha 在着色器里按浑/清逐点给
  m.userData.uvDensity = tex ? uvDensity : null;          // world/kit.js 据此为几何体投影 UV
  const own = {
    uSnowMul: { value: snow }, uGrain: { value: grain }, uPhotoGain: { value: photoGain },
    uIceScale: { value: iceScale }, uIceBand: { value: iceBand }
  };
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, own, {
      uCover: U.cover, uTime: U.time, uAurGlow: U.aurGlow, uHorizon: U.horizon, uSkyMid: U.skyMid, uKeyDir: U.keyDir,
      uSnowPhoto: { value: PHOTO.snow.map }, uSnowNormal: { value: PHOTO.snow.normal }, uSnowRipple: { value: BAKED.snowRipple },
      uIceTex: { value: BAKED.ice }, uIcePhoto: { value: PHOTO.ice.map }, uIceNormal: { value: PHOTO.ice.normal },
      uRockTex: { value: BAKED.rock }
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_DECL}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_BODY}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_DECL}`)
      .replace('#include <map_fragment>', '')
      .replace('#include <color_fragment>', FRAG_COLOR)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(sfRough, 0.05, 1.0);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = clamp(sfMetal, 0.0, 1.0);')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + mat3(viewMatrix) * sfBump);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAG_EMISSIVE}`);
  };
  return m;
}

/* ------------------------------------------------------------------ */
/* 材质库：建模只挑名字，不碰参数                                       */
/* ------------------------------------------------------------------ */
export const M = {
  rock: surface({ kind: 'rock', rough: 0.8 }),
  boulder: surface({ kind: 'rock', rough: 0.8, snow: 0.55 }),
  plaster: surface({ rough: 0.9, grain: 0.7, snow: 0.35 }),
  paint: surface({ rough: 0.55, grain: 0.35, snow: 0.3 }),
  dark: surface({ rough: 0.7, grain: 0.5, snow: 0.4 }),
  steel: surface({ rough: 0.36, metal: 0.82, grain: 0.4, snow: 0.15 }),
  solar: surface({ rough: 0.14, metal: 0.35, grain: 0.1, snow: 0.2 }),         // 光伏玻璃：近镜面映天，斜面少积雪
  timber: surface({ photo: 'timber', photoGain: 1.9, uvDensity: 0.55, snow: 0.85 }),
  planks: surface({ photo: 'planks', photoGain: 1.6, uvDensity: 0.38, snow: 0.6 }),
  bark: surface({ photo: 'bark', photoGain: 1.2, uvDensity: 0.8, snow: 0.5 }),
  roof: surface({ photo: 'roof', photoGain: 1.0, uvDensity: 0.45, metal: 0.55, rough: 0.5, relief: 0.7 }),
  ice: surface({ kind: 'ice', iceScale: 1.2, iceBand: 0.18 }),
  icicle: surface({ kind: 'clear', rough: 0.1, snow: 0 }),    // 冰凌：浑/清分布写在顶点色里，清冰透光近镜面
  berg: surface({ kind: 'berg', iceBand: 1.9, snow: 1.25 }),            // 冰山：冰岩质感，台阶与棱脊兜住积雪
  snow: surface({ kind: 'snow', snow: 0 }),
  feather: surface({ rough: 0.85, grain: 0.25, snow: 0, side: THREE.DoubleSide }),
  sail: surface({ rough: 0.92, grain: 0.45, snow: 0.08, side: THREE.DoubleSide }),   // 帆布：双面、几乎不挂雪，颜色全在顶点色
  hull: surface({ photo: 'planks', photoGain: 1.6, uvDensity: 0.5, snow: 0.6, side: THREE.DoubleSide })
};
