/**
 * [INPUT]: 依赖 three 的 Color/Vector2/Vector3/Vector4，依赖 ./math.js 的 damp/smoothstep/clamp
 * [OUTPUT]: 对外提供 settings(用户目标值)、climate(平滑后的世界量)、U(全场共享 uniform)、PALETTE、TEMP(气温区间)、
 *          PRESETS(六种天气模式)、windToward(deg)、updateClimate(dt,t)
 * [POS]: core 的单一事实源。所有着色器读同一份 U，所有 UI 只写 settings——"天气"在这里一处被翻译成颜色、雾、光、浪。
 *        三根主轴：气温 T 派生 frost(窗霜)/thaw(滴水)/melt(融化)与积雪 cover(堆得慢、化得快，+4°C 化尽)；
 *        降雪 S 派生 haze(雪雾)、雾浓度与云量(晴夜无云，小雪破碎层积云，大雪近阴天)；风有强度与来向，派生风矢量、风程 windRun(吹雪/飞沫的相位)与涌浪 swell。
 *        曲线与参考站一致(haze=S^2.1·0.74、fog=0.0048+0.0185·S^2.2、swell=1+2.3·smooth(.36,.96,wind))。
 *        方位约定：世界 -z 为北、+x 为东；settings.windFrom 是"风从哪来"的罗盘角，climate/U 里存的是"往哪吹"的单位矢量(按最短角度转过去，风向掉头不卡顿)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { damp, smoothstep, clamp } from './math.js';

/* ------------------------------------------------------------------ */
/* 天气模式：温度/雪/极光取参考站原值，风 = 0.13 + 0.87·雪，风向取参考站的平均来向(东北偏东) */
/* ------------------------------------------------------------------ */
const preset = (label, temp, snow, aurora, windFrom = 75) => ({ label, temp, snow, aurora, wind: +(0.13 + 0.87 * snow).toFixed(3), windFrom });
export const PRESETS = {
  calm:        preset('Calm', -18, 0, 0.62),
  lightSnow:   preset('Light snow', -14, 0.22, 0.48),
  seaStorm:    preset('Sea storm', -6, 0.86, 0.3, 245),
  blizzard:    preset('Blizzard', -22, 1, 0.3, 10),
  thaw:        preset('Thaw', 4, 0, 0.3, 200),
  auroraStorm: preset('Aurora storm', -20, 0.05, 1)
};

/* ------------------------------------------------------------------ */
/* 用户意图 → 平滑世界量                                               */
/* ------------------------------------------------------------------ */
export const TEMP = { min: -30, max: 5 };                      // 摄氏度，滑杆两端
export const settings = (({ label, ...v }) => v)(PRESETS.lightSnow);   // 开场是"小雪"，与参考站一致

/** 罗盘来向(度) → 世界里"往哪吹"的单位矢量 [x, z] */
export const windToward = deg => {
  const a = (deg + 180) * Math.PI / 180;
  return [Math.sin(a), -Math.cos(a)];
};
/** 积雪目标：冷才积得住；回暖化尽 */
const coverTarget = (T, S) => clamp(0.6 * smoothstep(0.5, -13, T) + 0.5 * S * smoothstep(2, -4, T));

const [w0x, w0z] = windToward(settings.windFrom);
export const climate = {
  aurora: settings.aurora, snow: settings.snow, temp: settings.temp,
  frost: smoothstep(0, -27, settings.temp), thaw: 0, melt: smoothstep(-16, 5, settings.temp),
  cover: coverTarget(settings.temp, settings.snow), wind: settings.wind, gust: 0,
  windX: w0x, windZ: w0z, windDir: Math.atan2(w0z, w0x), swell: 1
};

/* ------------------------------------------------------------------ */
/* 调色板：夜空三段 + 极光双色；[晴, 雪雾] 成对插值；回暖时地平线偏灰暖  */
/* ------------------------------------------------------------------ */
export const PALETTE = {
  top: [new THREE.Color(0x070a24), new THREE.Color(0x151f33)],
  mid: [new THREE.Color(0x15265a), new THREE.Color(0x2b3c55)],
  horizon: [new THREE.Color(0x24627a), new THREE.Color(0x4d6179)],
  warmHorizon: new THREE.Color(0x55718c),
  auroraHorizon: new THREE.Color(0x1f8a74),
  green: new THREE.Color(0x35ff9c), teal: new THREE.Color(0x2fe8d8),
  violet: new THREE.Color(0x8a4bff), rose: new THREE.Color(0xe04bd0)
};

/* ------------------------------------------------------------------ */
/* 共享 uniform：引用语义，材质直接持有这些对象                          */
/* ------------------------------------------------------------------ */
export const U = {
  time: { value: 0 },
  cover: { value: climate.cover },
  wind: { value: climate.wind },
  windDir: { value: new THREE.Vector2(climate.windX, climate.windZ) },   // 往哪吹，世界 xz 单位矢量
  windRun: { value: 0 },                        // 风程：风吹过的累积距离，吹雪/飞沫/阵风场都按它推进
  swell: { value: 1 },                          // 涌浪振幅增益：海面顶点与 sea.waveHeight 共读，必须同值
  cloudCover: { value: 0 },                     // 云量：晴夜/极光夜 0，小雪破碎，大雪近阴天
  cloudDrift: { value: new THREE.Vector2() },   // 云底随风漂过的距离
  flicker: { value: 1 },
  frost: { value: climate.frost },              // 0 清玻璃 → 1 满窗冰花
  thaw: { value: 0 },                           // 0 冻实 → 1 冰檐滴水
  melt: { value: climate.melt },                // 0 → 1 融化：水洼、浮冰缩小
  aurora: { value: climate.aurora },
  aurTime: { value: 0 },
  aurA: { value: PALETTE.green.clone() },
  aurB: { value: PALETTE.violet.clone() },
  aurGlow: { value: new THREE.Color() },        // 极光染在朝上表面的颜色
  haze: { value: 0 },
  skyTop: { value: new THREE.Color() },
  skyMid: { value: new THREE.Color() },
  horizon: { value: new THREE.Color() },
  fogColor: { value: new THREE.Color() },
  fogDensity: { value: 0.006 },
  keyDir: { value: new THREE.Vector3(-0.32, 0.78, 0.54).normalize() }, // 月光主灯在世界里的方向
  /* 海面暖色高光：灯塔灯、小屋窗、栈桥灯，由 world/station.js 每帧写入 */
  glints: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] }
};

/* ------------------------------------------------------------------ */
/* 每帧：意图 → 颜色/雾/光/浪                                       */
/* ------------------------------------------------------------------ */
const _glow = new THREE.Color();

/** @param lights { hemi, moon, auroraLight } 由 world/lights.js 提供 */
export function updateClimate(dt, t, scene, lights) {
  climate.aurora = damp(climate.aurora, settings.aurora, 1.7, dt);
  climate.snow = damp(climate.snow, settings.snow, 1.4, dt);
  climate.temp = damp(climate.temp, settings.temp, 1.5, dt);
  const A = climate.aurora, S = climate.snow, T = climate.temp;

  // ---------------- 气温：霜、滴水、融化、积雪(堆得慢，化得快)
  climate.frost = damp(climate.frost, smoothstep(0, -27, T), 0.7, dt);
  climate.thaw = smoothstep(-8, 3, T);
  climate.melt = damp(climate.melt, smoothstep(-16, 5, T), 0.75, dt);
  const goal = coverTarget(T, S), cold = smoothstep(2, -4, T);
  climate.cover = climate.cover < goal
    ? Math.min(goal, climate.cover + dt * (0.03 + 0.11 * S) * (0.35 + 0.65 * cold))
    : Math.max(goal, climate.cover - dt * (0.014 + 0.17 * smoothstep(-7, 4, T)));
  U.frost.value = climate.frost; U.thaw.value = climate.thaw; U.melt.value = climate.melt; U.cover.value = climate.cover;

  // ---------------- 风：平均风阻尼追随，阵风叠在上面给着色器
  climate.gust = clamp(Math.sin(t * 0.61) * Math.sin(t * 0.27 + 1.1) * 1.05 + 0.4 * Math.sin(t * 1.7) * Math.sin(t * 0.37), -1.1, 1.35);
  climate.wind = damp(climate.wind, settings.wind, 0.9, dt);
  const W = climate.wind, windNow = clamp(W + 0.15 * climate.gust * (0.35 + W));
  const [tx, tz] = windToward(settings.windFrom);
  // 风向按最短角度"转"过去而不是矢量插值：掉头 180° 时矢量会先缩成零、方向卡住好几秒才翻
  const cur = Math.atan2(climate.windZ, climate.windX), goalA = Math.atan2(tz, tx);
  const turned = cur + Math.atan2(Math.sin(goalA - cur), Math.cos(goalA - cur)) * (1 - Math.exp(-0.7 * dt));
  climate.windX = Math.cos(turned); climate.windZ = Math.sin(turned);
  climate.windDir = Math.atan2(climate.windZ, climate.windX);
  U.windDir.value.set(climate.windX, climate.windZ);
  U.windRun.value += dt * (0.5 + 6.5 * W * W + 0.8 * Math.max(0, climate.gust) * W);
  // 云量：晴夜/极光夜无云；小雪是破碎的层积云(缝里见极光)，大雪近乎阴天
  U.cloudCover.value = 0.95 * Math.pow(clamp(S * 1.4), 0.8) * smoothstep(0.03, 0.12, S);
  const cloudRun = dt * (1.4 + 11 * W);
  U.cloudDrift.value.x += climate.windX * cloudRun; U.cloudDrift.value.y += climate.windZ * cloudRun;
  climate.swell = damp(climate.swell, 1 + 2.3 * smoothstep(0.36, 0.96, W), 0.45, dt);
  U.swell.value = climate.swell;
  U.wind.value = windNow;

  U.time.value = t;
  U.flicker.value = 1 + 0.035 * Math.sin(t * 11.3) * Math.sin(t * 4.7) + 0.025 * Math.sin(t * 23.0 + 2);

  // ---------------- 极光：越强越快、越偏冷艳
  U.aurora.value = A;
  U.aurTime.value += dt * (0.25 + 2.1 * A * A);
  const storm = smoothstep(0.6, 1, A), at = U.aurTime.value;
  U.aurA.value.copy(PALETTE.green).lerp(PALETTE.teal, storm * (0.5 + 0.5 * Math.sin(at * 0.37)));
  U.aurB.value.copy(PALETTE.violet).lerp(PALETTE.rose, storm * (0.5 + 0.5 * Math.sin(at * 0.29 + 2)));

  // ---------------- 天空/雾：雪越大越灰；回暖地平线偏暖灰；极光把地平线染绿——雾色永远等于地平线色
  const haze = Math.pow(S, 2.1) * 0.74, warm = smoothstep(-10, 5, T);
  U.haze.value = haze;
  U.skyTop.value.copy(PALETTE.top[0]).lerp(PALETTE.top[1], haze);
  U.skyMid.value.copy(PALETTE.mid[0]).lerp(PALETTE.mid[1], haze);
  U.horizon.value.copy(PALETTE.horizon[0]).lerp(PALETTE.warmHorizon, warm * 0.65)
    .lerp(PALETTE.auroraHorizon, A * A * 0.55).lerp(PALETTE.horizon[1], haze * 0.8);
  U.fogColor.value.copy(U.horizon.value);
  scene.fog.color.copy(U.horizon.value);
  U.fogDensity.value = scene.fog.density = 0.0048 + 0.0185 * Math.pow(S, 2.2);

  const shimmer = 1 + 0.22 * A * Math.sin(at * 1.9) * Math.sin(at * 0.83);
  _glow.copy(U.aurA.value).lerp(U.aurB.value, 0.5 + 0.45 * Math.sin(at * 0.55));
  U.aurGlow.value.copy(_glow).multiplyScalar(Math.pow(A, 1.35) * 0.27 * shimmer * (1 - haze * 0.6));

  if (lights) {
    lights.auroraLight.color.copy(_glow);
    lights.auroraLight.intensity = Math.pow(A, 1.2) * 2.2 * shimmer * (1 - haze * 0.5);
    lights.hemi.intensity = 1.3 + haze * 0.42;
    lights.moon.intensity = 1.9 * (1 - haze * 0.55);
  }
}
