/**
 * [INPUT]: 依赖 three，依赖 render/glsl.js 的天空函数，依赖 render/reflection.js 的倒影贴图，依赖 render/textures.js 的 BAKED.water，
 *          依赖 ./skerry.js 的 SHORE_GLSL/shoreRadius，依赖 core/state.js 的 U，依赖 core/math.js 的 createRng
 * [OUTPUT]: 对外提供 createSea(scene) → { bergs: Vector4[]（冰山水下光晕槽位，x,z,半径x,半径z） }、waveHeight(x,z,t)、WAVE_GLSL(同一公式的着色器版)、BERG_SLOTS
 * [POS]: world 里最"贵"也最出效果的一块。海面 = 两层浪：
 *        ① 长涌 SWELLS(4 道正弦，振幅乘 U.swell)；② 风浪 WIND_WAVES(14 道 Gerstner，26m→2.2m，绕固定海风方向展开，
 *           浪高按风暴度 storm=(uSwell-1)/2.3 从细碎拉到汹涌，横向挤压让浪峰变尖、浪谷变平)。
 *        顶点按到相机的距离留下"网格画得出"的那几道；片元把全部风浪的坡度解析求出做法线，并用 Gerstner 雅可比找出浪面折叠处——
 *        那里就是白浪：被噪声撕成花边、顺风拉出长条；再加阵风压下的暗斑、浪尖透光的青绿、礁岸浅滩泡沫、冰山水下青光、暖灯拖影。
 *        JS 版 waveHeight 与 WAVE_GLSL 用同一张表(只取竖直分量)，浮冰与船因此贴着同一片浪起伏
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SKY, skyUniforms } from '../render/glsl.js';
import { reflection } from '../render/reflection.js';
import { BAKED } from '../render/textures.js';
import { noReflect, smallDevice } from '../render/renderer.js';
import { SHORE_GLSL, shoreRadius } from './skerry.js';
import { U } from '../core/state.js';
import { TAU, lerp, smoothstep, clamp, createRng } from '../core/math.js';

export const BERG_SLOTS = 10;

/* ------------------------------------------------------------------ */
/* 浪的两张表：JS 与着色器共用                                          */
/* ------------------------------------------------------------------ */
/* 长涌：方向x, 方向z, 振幅, 波长, 角速度 */
const SWELLS = [
  [0.78, 0.63, 0.15, 19.0, 0.7], [-0.36, 0.93, 0.08, 10.5, 0.96],
  [0.96, -0.27, 0.045, 6.4, 1.28], [-0.84, -0.54, 0.028, 4.2, 1.72]
];
/* 风浪：方向固定(与默认来向东北偏东一致)，只让振幅随风暴变化——风向一变就转浪会让整片海"扫"起来 */
const SEA_WIND = Math.atan2(0.259, -0.966);
const WIND_WAVES = (() => {
  const rng = createRng(911), n = 14, out = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1), L = 26 * Math.pow(2.2 / 26, f);
    const a = SEA_WIND + (rng() - 0.5) * (0.9 + 1.7 * f);            // 短浪方向更散：交叉成菱形浪面，不再一排排平行
    const k = TAU / L;
    out.push([Math.cos(a), Math.sin(a), (0.075 + 0.045 * rng()) / k, k, Math.sqrt(9.81 * k) * 0.7, rng() * TAU, L]);
  }
  return out;
})();
const CHOP = 0.72;                                                    // Gerstner 横向挤压：Σ Q·k·A 在满风暴时约 0.85，不打结
const stormOf = swell => clamp((swell - 1) / 2.3);
const windWaveGain = storm => 0.07 + 0.93 * Math.pow(storm, 1.2);

/** 礁石背风处浪小；风暴里浪照样扑到岸边，削弱随之减轻 */
const calm = (x, z) => {
  const a = Math.atan2(x, z), R = shoreRadius(a);
  return lerp(0.3 + 0.45 * stormOf(U.swell.value), 1, smoothstep(R, R + 11, Math.hypot(x, z)));
};
export function waveHeight(x, z, t) {
  let h = 0;
  for (const [dx, dz, A, L, w] of SWELLS) h += A * Math.sin((dx * x + dz * z) * TAU / L - w * t);
  h *= U.swell.value;
  const gain = windWaveGain(stormOf(U.swell.value));
  for (const [dx, dz, A, k, w, ph] of WIND_WAVES) h += A * gain * Math.sin((dx * x + dz * z) * k - w * t + ph);
  return h * calm(x, z);                                              // 与着色器同一公式：漂浮物才贴得住海面
}

const f5 = v => v.toFixed(5);
/** GLSL 版海面高度(含背风削弱)：水花、飞沫在着色器里贴着同一片浪起落；调用方需声明 uSwell 并拼上 SHORE_GLSL */
export const WAVE_GLSL = /* glsl */`
float waveHeight(vec2 p, float t){
  float h = 0.0;${SWELLS.map(([dx, dz, A, L, w]) => `
  h += ${f5(A)} * sin(dot(vec2(${f5(dx)}, ${f5(dz)}), p) * ${f5(TAU / L)} - ${f5(w)} * t);`).join('')}
  h *= uSwell;
  float gain = 0.07 + 0.93 * pow(clamp((uSwell - 1.0) / 2.3, 0.0, 1.0), 1.2);${WIND_WAVES.map(([dx, dz, A, k, w, ph]) => `
  h += ${f5(A)} * gain * sin(dot(vec2(${f5(dx)}, ${f5(dz)}), p) * ${f5(k)} - ${f5(w)} * t + ${f5(ph)});`).join('')}
  float R = shoreRadius(atan(p.x, p.y));
  return h * mix(0.3 + 0.45 * clamp((uSwell - 1.0) / 2.3, 0.0, 1.0), 1.0, smoothstep(R, R + 11.0, length(p)));
}`;

/* 风浪逐道展开：keep 让太短、太远的浪淡出(顶点网格画不出、片元会闪) */
const windWavesGLSL = (keepNear, keepFar) => WIND_WAVES.map(([dx, dz, A, k, w, ph, L]) => `
      { vec2 d = vec2(${f5(dx)}, ${f5(dz)}); float ph = dot(d, p0) * ${f5(k)} - ${f5(w)} * uTime + ${f5(ph)};
        float keep = 1.0 - smoothstep(${f5(L * keepNear)}, ${f5(L * keepFar)}, camDist);
        float a = ${f5(A)} * gain * keep, s = sin(ph), c = cos(ph), qka = ${f5(CHOP * k)} * a;
        WAVE_BODY }`).join('');

export function createSea(scene) {
  const bergs = Array.from({ length: BERG_SLOTS }, () => new THREE.Vector4(9999, 9999, -1, 1));
  const material = new THREE.ShaderMaterial({
    defines: { AURORA_LITE: '', AURORA_BANDS: 2, CLOUD_LITE: '' },
    uniforms: {
      ...skyUniforms(), uTime: U.time, uWind: U.wind, uWindDir: U.windDir, uWindRun: U.windRun, uSwell: U.swell,
      uFlicker: U.flicker, uGlints: U.glints, uFogColor: U.fogColor, uFogDensity: U.fogDensity,
      uRipple: { value: BAKED.water }, uRefl: { value: reflection.texture }, uReflMatrix: { value: reflection.matrix },
      uBergs: { value: bergs }
    },
    vertexShader: /* glsl */`
      uniform float uTime, uSwell; uniform mat4 uReflMatrix;
      varying vec3 vW; varying vec2 vP, vG; varying vec4 vRefl; varying float vCalm;
      ${SHORE_GLSL}
      void main(){
        vec2 p0 = position.xz; vec3 p = position; float k, ph, h = 0.0; vec2 g = vec2(0.0);
        float camDist = length(cameraPosition.xz - p0);
        // ---- 长涌
        ${SWELLS.map(([dx, dz, A, L, w]) => `
        k = ${f5(TAU / L)}; ph = dot(vec2(${f5(dx)}, ${f5(dz)}), p0) * k - ${f5(w)} * uTime;
        h += ${f5(A)} * sin(ph); g += vec2(${f5(dx)}, ${f5(dz)}) * (${f5(A)} * k * cos(ph));`).join('')}
        h *= uSwell; g *= uSwell;
        // ---- 风浪：竖直起伏 + 横向挤压(浪峰变尖)
        float gain = 0.07 + 0.93 * pow(clamp((uSwell - 1.0) / 2.3, 0.0, 1.0), 1.2);
        vec2 shift = vec2(0.0);
        ${windWavesGLSL(6, 20).replace(/WAVE_BODY/g, `h += a * s; shift += d * ${f5(CHOP)} * a * c;`)}
        float R = shoreRadius(atan(p0.x, p0.y));
        vCalm = mix(0.3 + 0.45 * clamp((uSwell - 1.0) / 2.3, 0.0, 1.0), 1.0, smoothstep(R, R + 11.0, length(p0)));
        p.xz += shift * smoothstep(0.55, 1.0, vCalm);                   // 横向挤压让浪峰变尖；贴岸处不挤，免得把浅滩岸线拖走
        p.y = h * vCalm; vG = g * vCalm; vW = p; vP = p0;
        vRefl = uReflMatrix * vec4(p.x, 0.0, p.z, 1.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: GLSL_NOISE + GLSL_SKY + SHORE_GLSL + /* glsl */`
      uniform float uTime, uWind, uWindRun, uFlicker, uFogDensity, uSwell; uniform vec2 uWindDir; uniform vec3 uFogColor;
      uniform sampler2D uRipple, uRefl; uniform vec4 uBergs[${BERG_SLOTS}]; uniform vec4 uGlints[3];
      varying vec3 vW; varying vec2 vP, vG; varying vec4 vRefl; varying float vCalm;

      vec2 ripple(vec2 uv){ return texture2D(uRipple, uv).xy - 0.5; }
      vec3 glint(vec3 R, vec4 L){
        vec3 d = L.xyz - vW; float len = length(d);
        return vec3(1.0, 0.5, 0.13) * L.w * pow(max(dot(R, d / len), 0.0), 160.0) / (1.0 + len * len * 0.018);
      }

      void main(){
        vec3 toCam = cameraPosition - vW; float dist = length(toCam); vec3 V = toCam / dist;
        vec2 p = vW.xz, p0 = vP; float t = uTime, camDist = dist;
        float storm = clamp((uSwell - 1.0) / 2.3, 0.0, 1.0);
        float gain = 0.07 + 0.93 * pow(storm, 1.2);

        // ---- 风浪的解析坡度与雅可比(Gerstner)：法线、浪峰高度、折叠度
        vec2 slope = vec2(0.0); float crest = 0.0, jxx = 1.0, jzz = 1.0, jxz = 0.0;
        ${windWavesGLSL(28, 70).replace(/WAVE_BODY/g, `slope += d * (qka / ${f5(CHOP)}) * c; crest += a * s; jxx -= qka * d.x * d.x * s; jzz -= qka * d.y * d.y * s; jxz -= qka * d.x * d.y * s;`)}
        slope *= vCalm; crest *= vCalm;
        float fold = jxx * jzz - jxz * jxz;                             // < 1 处水面被挤：越小越接近翻卷

        // ---- 细节：三层涟漪(随风变粗)，平滑水带(slick)处收敛
        vec2 s = ripple(p * 0.029 + vec2(0.0055, 0.0038) * t) * 0.62
               + ripple(mat2(0.8, 0.6, -0.6, 0.8) * p * 0.093 + vec2(-0.01, 0.017) * t) * 0.46
               + ripple(mat2(0.6, -0.8, 0.8, 0.6) * p * 0.31 + vec2(0.031, -0.016) * t) * 0.26;
        float slick = smoothstep(0.3, 0.68, vnoise(p * 0.043 + vec2(t * 0.012, -t * 0.008)) * 0.75 + vnoise(p * 0.17) * 0.25);
        float rough = (0.16 + 0.8 * uWind) * mix(0.4, 1.0, slick) / (1.0 + dist * 0.011);
        // 风暴碎浪：6 列 1.8m→0.35m 的尖峰短浪(exp∘sin 浪峰尖、浪谷平)，彼此推挤成碎乱的水面——参考站 FFT 最短那层的替身
        vec2 chop = vec2(0.0), cp = p + 0.6 * vec2(vnoise(p * 0.35 + t * 0.05), vnoise(p * 0.35 - 3.1)) ;
        float cf = 3.5, ca = 0.05, cang = ${f5(SEA_WIND)};
        for(int i = 0; i < 6; i++){
          vec2 cd = vec2(cos(cang), sin(cang)); float x = dot(cd, cp) * cf - t * sqrt(9.81 * cf) * 0.7;
          float w = exp(sin(x) - 1.0), sl = w * cos(x);
          chop += cd * sl * cf * ca * (1.0 - smoothstep(6.0, 40.0, dist * cf * 0.25));
          cp -= cd * sl * ca * 0.8;
          cang += 2.3999 * 0.42; cf *= 1.38; ca *= 0.8;
        }
        vec2 grad = vG + slope + s * rough * mix(0.7, 0.45, storm) + chop * storm * vCalm * 1.6;
        vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        vec3 R = reflect(-V, N); R.y = abs(R.y);

        // ---- 反射：倒影贴图（被法线扰动）盖在解析天空上
        vec2 wob = N.xz / (1.0 + length(N.xz) * 3.0);                   // 风暴里法线很大：收敛扰动，倒影别被扯成油膜
        vec2 ruv = clamp(vRefl.xy / vRefl.w + wob * (0.55 / (1.0 + dist * 0.045)), 0.002, 0.998);
        vec4 mirrored = texture2D(uRefl, ruv, clamp(dist * 0.018 + uWind * 1.5 - 0.25, 0.0, 3.0));
        vec3 refl = skyColor(R) * (1.0 - clamp(mirrored.a, 0.0, 1.0)) + mirrored.rgb;
        float fres = clamp(0.035 + 0.965 * pow(1.0 - ndv, 4.2), 0.0, 1.0);

        // ---- 水体：浪峰抬高处更亮更青；背光时浪尖被月光透出一层绿
        float lift = clamp(vW.y * 1.5 + 0.4 + crest * 1.2 + (s.x + s.y) * 0.35, 0.0, 1.0);
        vec3 body = mix(vec3(0.0016, 0.008, 0.0175), vec3(0.0035, 0.038, 0.0475), lift * (0.35 + 0.65 * ndv));
        body += uAurA * uAurora * uAurora * 0.01 * lift;
        float through = pow(max(dot(V, vec3(-0.59, 0.0, 0.805)), 0.0), 3.0) * 0.9 + 0.1;
        body += vec3(0.004, 0.06, 0.055) * smoothstep(0.04, 0.38, vW.y + crest * 0.5) * through * (0.4 + 0.6 * storm);
        vec3 col = mix(body, refl, fres);

        // ---- 礁岸：水下岩架泛青、断续泡沫线、碎冰泥(风暴里泡沫更宽更白)
        float a = atan(p.x, p.y);
        float edge = length(p) - shoreRadius(a) * 0.96;
        float n1 = vnoise(p * 2.1 + vec2(t * 0.2, -t * 0.15)), n2 = vnoise(p * 6.5 - vec2(t * 0.11, t * 0.23));
        float shelf = exp(-max(edge + (vnoise(p * 0.9) - 0.5) * 0.6, 0.0) * 1.5);
        vec3 shelfCol = mix(vec3(0.004, 0.07, 0.1), vec3(0.025, 0.2, 0.23), shelf * shelf * (0.45 + 0.55 * n1));
        col = mix(col, shelfCol + refl * fres * 0.6, shelf * 0.75 * (1.0 - fres * 0.45));
        float lapW = 0.32 + 0.9 * storm;
        float lap = 1.0 - smoothstep(0.0, lapW, abs(edge - 0.1 - (0.09 + 0.4 * storm) * sin(a * 19.0 + t * 1.3) - (n1 - 0.5) * 0.25));
        float foam = lap * smoothstep(0.46 - 0.2 * storm, 0.8, n1 * 0.55 + n2 * 0.45);
        col = mix(col, vec3(0.3, 0.44, 0.55) + refl * 0.2, clamp(foam * (0.6 + 0.3 * storm), 0.0, 1.0));

        // ---- 白浪：雅可比说浪面在翻卷的地方，撕成花边、顺浪向拉长
        vec2 wd = vec2(${f5(Math.cos(SEA_WIND))}, ${f5(Math.sin(SEA_WIND))});
        vec2 along = vec2(dot(p, wd), dot(p, vec2(-wd.y, wd.x)));
        float lace = vnoise(along * vec2(0.55, 1.5) * 2.6 + vec2(t * 0.9, 0.0)) * 0.35 + vnoise(p * 7.5 - t * 0.3) * 0.27
                   + vnoise(p * 19.0 + t * 0.2) * 0.21 + vnoise(p * 47.0 - t * 0.35) * 0.17;
        float capPatch = max(smoothstep(0.98, 0.5, fold), smoothstep(0.35, 0.9, crest) * 0.45) * smoothstep(-0.1, 0.2, crest) * vCalm;
        float caps = (capPatch * 0.04 + smoothstep(0.56, 0.68, lace + capPatch * 0.12) * smoothstep(0.0, 0.55, capPatch) * 0.88)
                   * smoothstep(0.25, 0.75, uWind) * (1.0 - smoothstep(70.0, 220.0, dist));
        col = mix(col, vec3(0.56, 0.68, 0.78) + uAurA * uAurora * 0.04, caps * 0.93);

        // ---- 被风刮出的长条白沫(沿真实风向，随风程漂走) 与 阵风压下的暗斑
        vec2 wdir = normalize(uWindDir + 1e-4), across = vec2(-wdir.y, wdir.x);
        vec2 lanes = vec2(dot(p, wdir) * 0.09 - uWindRun * 0.05, dot(p, across) * 2.6);   // 细长的线，不是宽带
        float streak = smoothstep(0.62, 0.86, vnoise(lanes) * 0.65 + vnoise(lanes * vec2(3.1, 2.7)) * 0.35)
                     * smoothstep(0.6, 0.97, uWind) * vCalm * (1.0 - smoothstep(35.0, 120.0, dist));
        col = mix(col, vec3(0.4, 0.52, 0.62), streak * smoothstep(0.45, 0.75, lace) * 0.5);   // 被花边噪声撕断
        float paw = smoothstep(0.55, 0.82, vnoise(p * 0.11 - wdir * uWindRun * 0.11)) * smoothstep(0.12, 0.5, uWind) * (1.0 - smoothstep(40.0, 110.0, dist));
        col *= 1.0 - paw * 0.2;

        // ---- 冰山藏在水下的那九成：透出一圈青光
        float halo = 0.0;
        for(int i = 0; i < ${BERG_SLOTS}; i++){
          vec2 q = (p - uBergs[i].xy) / uBergs[i].zw;
          halo += exp(-max(length(q) - 0.92, 0.0) * 7.0) * step(0.0, uBergs[i].z);
        }
        col = mix(col, vec3(0.006, 0.135, 0.165) + refl * fres, clamp(halo, 0.0, 1.0) * 0.55 * (1.0 - fres * 0.6));

        // ---- 暖灯在水里拖出的长影
        for(int i = 0; i < 3; i++) col += glint(R, uGlints[i]) * uFlicker;

        float f = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        f = max(f, smoothstep(190.0, 370.0, dist));
        gl_FragColor = vec4(mix(col, uFogColor, f), 1.0);
      }`
  });

  /* 网格：中心密、外圈疏（坐标做幂次拉伸），一张网铺到 420m */
  const N = smallDevice ? 170 : 260;
  const g = new THREE.PlaneGeometry(2, 2, N, N);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const stretch = v => Math.sign(v) * Math.pow(Math.abs(v), 2.2) * 420;
  for (let i = 0; i < pos.count; i++) pos.setXYZ(i, stretch(pos.getX(i)), 0, stretch(pos.getZ(i)));
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  scene.add(noReflect(mesh));
  return { bergs };
}
