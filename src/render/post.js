/**
 * [INPUT]: 依赖 three 的 EffectComposer/RenderPass/UnrealBloomPass/ShaderPass，依赖 ./renderer.js、./glsl.js 的 GLSL_NOISE
 * [OUTPUT]: 对外提供 composer（render() 即出最终画面）
 * [POS]: render 的最后一道工序：HDR 线性 → 泛光 → 胶片调色。场景里所有颜色都在线性空间里"过曝"地写，交给这里收口
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { renderer, scene, camera, pixelRatio, onResize } from './renderer.js';
import { GLSL_NOISE } from './glsl.js';

const target = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  samples: (devicePixelRatio || 1) > 1.2 ? 2 : 4
});
export const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));

const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.42, 0.55, 0.95);
// 半浮点里偶发的 NaN/Inf 会被泛光放大成整屏黑块，进门先拦下
bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace(
  'vec4 texel = texture2D( tDiffuse, vUv );',
  'vec4 texel = texture2D( tDiffuse, vUv ); if(!(abs(texel.r) + abs(texel.g) + abs(texel.b) < 30000.0)) texel = vec4(0.0);');
composer.addPass(bloom);

/* ------------------------------------------------------------------ */
/* 调色：软肩压高光 → sRGB → 轻 S 曲线 → 暗部抬蓝 → 暗角 → 颗粒         */
/* ------------------------------------------------------------------ */
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: GLSL_NOISE + /* glsl */`
    uniform sampler2D tDiffuse; uniform vec2 uRes; varying vec2 vUv;
    vec3 toSRGB(vec3 c){ return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, step(c, vec3(0.0031308))); }
    void main(){
      vec3 c = max(texture2D(tDiffuse, vUv).rgb, 0.0);
      vec3 over = max(c - 0.72, 0.0);
      c = min(c, vec3(0.72)) + 0.28 * (1.0 - exp(-over / 0.34));
      c = toSRGB(c);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.2);
      c += vec3(0.010, 0.012, 0.032) * (1.0 - c) * (1.0 - c);
      float v = smoothstep(0.95, 0.3, length((vUv - 0.5) * vec2(1.0, 0.92)));
      c *= mix(0.74, 1.0, v);
      c += (vnoise(vUv * uRes * 0.62) * 0.65 + vnoise(vUv * uRes * 0.17) * 0.35 - 0.5) * 0.015;
      gl_FragColor = vec4(c, 1.0);
    }`
});
composer.addPass(grade);

onResize((w, h) => {
  composer.setPixelRatio(pixelRatio);
  composer.setSize(w, h);
  grade.uniforms.uRes.value.set(w * pixelRatio, h * pixelRatio);
});
