/**
 * [INPUT]: 依赖浏览器 Web Audio API，依赖 core/state.js 的 climate(wind/gust/thaw) 与 U.haze，依赖 core/math.js 的 clamp/smoothstep
 * [OUTPUT]: 对外提供 createSoundscape() → { toggle(): Promise<boolean>, update(dt, t), step(force), isOn() }
 * [POS]: audio 的唯一实现：零素材文件，全部由噪声与振荡器合成——风(带通噪声 + 高频呼啸)、海(两路褐噪声随长涌起落、浪头嘶声)、
 *        远处雾笛(双锯齿差拍 + 尾音下沉 + 程序生成的混响)、回暖时冰檐滴答、步行时踩雪的咯吱声。和画面读同一份 climate，所以天气一变，声音跟着变。
 *        浏览器要求用户手势才能出声：AudioContext 在第一次 toggle 时才建
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { climate, U } from '../core/state.js';
import { clamp, smoothstep, lerp } from '../core/math.js';

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* 噪声与混响素材：开局一次性算好                                       */
/* ------------------------------------------------------------------ */
function noiseBuffer(ctx, seconds, brown = false) {
  const len = ctx.sampleRate * seconds, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    d[i] = brown ? (last = (last + 0.02 * w) / 1.02) * 3.5 : w;
  }
  return buf;
}

/** 混响冲激：指数衰减的立体声噪声，高频比低频先死——像空旷海面上的回声 */
function impulse(ctx, seconds = 4.5) {
  const len = ctx.sampleRate * seconds, buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const k = i / len;
      lp += (Math.random() * 2 - 1 - lp) * (0.5 - 0.42 * k);
      d[i] = lp * Math.pow(1 - k, 2.6);
    }
  }
  return buf;
}

function loop(ctx, buffer) {
  const s = ctx.createBufferSource();
  s.buffer = buffer; s.loop = true;
  s.loopStart = Math.random() * buffer.duration * 0.5;
  s.start(0, s.loopStart);
  return s;
}

const chain = (...nodes) => { nodes.reduce((a, b) => (a.connect(b), b)); return nodes[nodes.length - 1]; };

/* ------------------------------------------------------------------ */
/* 声场搭建                                                            */
/* ------------------------------------------------------------------ */
function build() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const master = ctx.createGain(); master.gain.value = 0;
  const comp = ctx.createDynamicsCompressor();
  chain(master, comp, ctx.destination);
  const verb = ctx.createConvolver(); verb.buffer = impulse(ctx);
  const send = ctx.createGain(); send.gain.value = 0.8;
  chain(send, verb, master);

  const white = noiseBuffer(ctx, 4), brown = noiseBuffer(ctx, 6, true);

  // 风：宽带通 + 一根窄带通的呼啸
  const wind = { bp: ctx.createBiquadFilter(), gain: ctx.createGain(), pan: ctx.createStereoPanner() };
  wind.bp.type = 'bandpass'; wind.bp.Q.value = 0.6; wind.gain.gain.value = 0;
  chain(loop(ctx, white), wind.bp, wind.gain, wind.pan, master);
  const howl = { bp: ctx.createBiquadFilter(), gain: ctx.createGain() };
  howl.bp.type = 'bandpass'; howl.bp.Q.value = 14; howl.gain.gain.value = 0;
  chain(loop(ctx, white), howl.bp, howl.gain, master);
  howl.gain.connect(send);

  // 海：左右两路褐噪声，各自跟一组长涌节拍；浪头处叠一层高频嘶声
  const sea = [-0.65, 0.65].map((p, i) => {
    const lp = ctx.createBiquadFilter(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
    lp.type = 'lowpass'; lp.Q.value = 0.4; gain.gain.value = 0; pan.pan.value = p;
    chain(loop(ctx, brown), lp, gain, pan, master);
    const hp = ctx.createBiquadFilter(), hiss = ctx.createGain();
    hp.type = 'highpass'; hp.frequency.value = 1800; hiss.gain.value = 0;
    chain(loop(ctx, white), hp, hiss, pan);
    return { lp, gain, hiss, period: [7.3, 9.1][i], phase: i * 2.1 };
  });

  return { ctx, master, send, wind, howl, sea, white };
}

/* ------------------------------------------------------------------ */
/* 一次性事件：雾笛与水滴                                               */
/* ------------------------------------------------------------------ */
function foghorn(S) {
  const { ctx } = S, t0 = ctx.currentTime + 0.05, hold = 2.6, end = t0 + 0.4 + hold;
  const lp = ctx.createBiquadFilter(), env = ctx.createGain(), pan = ctx.createStereoPanner();
  lp.type = 'lowpass'; lp.frequency.value = 480; lp.Q.value = 3;
  pan.pan.value = -0.35;
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(0.16, t0 + 0.45);
  env.gain.setValueAtTime(0.16, end - 0.2);
  env.gain.exponentialRampToValueAtTime(0.0001, end + 1.1);
  chain(lp, env, pan, S.master);
  env.connect(S.send);                                             // 远处的声音：混响比直达声多
  for (const [type, f, g] of [['sawtooth', 92, 1], ['sawtooth', 92.8, 1], ['square', 46, 0.6]]) {
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = type; og.gain.value = g;
    o.frequency.setValueAtTime(f * 0.94, t0);
    o.frequency.linearRampToValueAtTime(f, t0 + 0.35);
    o.frequency.setValueAtTime(f, end - 0.3);
    o.frequency.exponentialRampToValueAtTime(f * 0.78, end + 0.6);   // 尾音"咕"一下沉下去
    chain(o, og, lp);
    o.start(t0); o.stop(end + 1.3);
  }
}

function drip(S) {
  const { ctx } = S, t0 = ctx.currentTime + Math.random() * 0.05, f = lerp(1500, 3400, Math.random());
  const o = ctx.createOscillator(), env = ctx.createGain(), pan = ctx.createStereoPanner();
  o.type = 'sine';
  o.frequency.setValueAtTime(f, t0);
  o.frequency.exponentialRampToValueAtTime(f * 0.55, t0 + 0.07);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(0.05, t0 + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
  pan.pan.value = Math.random() * 1.2 - 0.6;
  chain(o, env, pan, S.master);
  env.connect(S.send);
  o.start(t0); o.stop(t0 + 0.2);
}

/** 踩雪：一小段带通噪声的"咯吱"(两三粒高频碎响) + 一记闷沉的落脚 */
function footstep(S, force) {
  const { ctx } = S, t0 = ctx.currentTime + 0.01, src = ctx.createBufferSource();
  src.buffer = S.white;
  const bp = ctx.createBiquadFilter(), env = ctx.createGain(), lp = ctx.createBiquadFilter(), thud = ctx.createGain();
  bp.type = 'bandpass'; bp.frequency.value = lerp(1400, 2600, Math.random()); bp.Q.value = 1.2;
  env.gain.setValueAtTime(0, t0);
  for (let i = 0, t = t0; i < 3; i++, t += 0.035 + Math.random() * 0.03) {
    env.gain.linearRampToValueAtTime((0.05 + 0.06 * force) * (1 - i * 0.25), t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.004, t + 0.03);
  }
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
  lp.type = 'lowpass'; lp.frequency.value = 220;
  thud.gain.setValueAtTime(0.12 + 0.1 * force, t0);
  thud.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
  chain(src, bp, env, S.master);
  chain(src, lp, thud, S.master);
  src.start(t0, Math.random() * 3, 0.25);
}

/* ------------------------------------------------------------------ */
export function createSoundscape() {
  let S = null, on = false, nextHorn = 0, clock = 0;
  const glide = (param, v, k = 0.12) => param.setTargetAtTime(v, S.ctx.currentTime, k);

  async function toggle() {
    if (!S) S = build();
    on = !on;
    if (on) {
      await S.ctx.resume();
      nextHorn = clock + 5;                                        // 开声后先给几秒风与浪，再让雾笛进来
      glide(S.master.gain, 0.9, 0.6);
    } else {
      glide(S.master.gain, 0, 0.25);
      setTimeout(() => { if (!on) S.ctx.suspend(); }, 1200);
    }
    return on;
  }

  // 切到后台就静音：雾笛不该在别的标签页里响
  document.addEventListener('visibilitychange', () => {
    if (!S || !on) return;
    document.hidden ? S.ctx.suspend() : S.ctx.resume();
  });

  function update(dt, t) {
    clock = t;
    if (!S || !on) return;
    const w = climate.wind, g = climate.gust;

    glide(S.wind.gain.gain, 0.05 + 0.34 * Math.pow(w, 1.3) * (0.75 + 0.25 * g), 0.25);
    glide(S.wind.bp.frequency, 320 + 720 * w + 160 * g, 0.25);
    S.wind.pan.pan.value = 0.4 * Math.sin(t * 0.13);
    glide(S.howl.gain.gain, 0.045 * smoothstep(0.3, 1, w) * clamp(0.4 + 0.6 * g), 0.3);
    glide(S.howl.bp.frequency, 820 + 300 * w + 260 * Math.sin(t * 0.21) + 120 * g, 0.3);

    for (const s of S.sea) {
      const swell = Math.pow(0.5 + 0.5 * Math.sin(t * TAU / s.period + s.phase), 3);
      glide(s.gain.gain, 0.07 + 0.3 * swell, 0.2);
      glide(s.lp.frequency, 260 + 640 * swell, 0.2);
      glide(s.hiss.gain, 0.035 * Math.pow(swell, 5), 0.15);
    }

    if (t >= nextHorn) {
      foghorn(S);
      nextHorn = t + lerp(44, 20, U.haze.value) + Math.random() * 8;   // 雪雾越重，雾笛越勤
    }
    if (climate.thaw > 0.03 && Math.random() < dt * climate.thaw * 2.4) drip(S);
  }

  /** 第一人称每落一步调一次；force ∈ [0,1]，跑起来更重 */
  const step = force => { if (S && on) footstep(S, force); };

  return { toggle, update, step, isOn: () => on };
}
