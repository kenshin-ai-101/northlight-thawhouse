/**
 * [INPUT]: 依赖 three，依赖 render/renderer.js 的 pixelRatio/noReflect/camera/smallDevice，
 *          依赖 core/state.js 的 U/climate(含风矢量)，依赖 ./smoke.js 的 createSmoke(炊烟)
 * [OUTPUT]: 对外提供 createAtmosphere(scene, smokeOrigin) → { update(dt, t) }
 * [POS]: world 的空气层：降雪全在 GPU 上算（位置 = 种子 + 时间 + 顺风漂移，绕相机取模循环；下落量逐帧累加，雪只会落不会回飘）；
 *        炊烟交给 smoke.js(烘焙体积烟团 + CPU 风中推进)。都不入倒影
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { pixelRatio, noReflect, camera, smallDevice } from '../render/renderer.js';
import { U, climate } from '../core/state.js';
import { createRng, smoothstep } from '../core/math.js';
import { createSmoke } from './smoke.js';

/* ------------------------------------------------------------------ */
/* 降雪：一个 64m 立方的雪盒跟着相机走                                   */
/* ------------------------------------------------------------------ */
function createSnowfall() {
  const n = smallDevice ? 14000 : 28000, rng = createRng(61);    // 风暴要够密；uDensity 按比例点亮其中一部分
  const seed = new Float32Array(n * 3), props = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    seed.set([rng() * 64, rng() * 64, rng() * 64], i * 3);
    props.set([rng.range(0.6, 1.4), rng()], i * 2);           // 下落速度系数, 相位
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(seed, 3));
  g.setAttribute('aProps', new THREE.BufferAttribute(props, 2));
  const uniforms = { uTime: U.time, uWind: U.wind, uFall: { value: 0 }, uDensity: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uPR: { value: pixelRatio }, uDrift: { value: new THREE.Vector2() } };
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec2 aProps;
      uniform float uTime, uWind, uFall, uDensity, uPR; uniform vec2 uDrift; uniform vec3 uCenter;
      varying float vA;
      void main(){
        float fall = uFall * aProps.x;                               // 累加量：只增不减，雪永远往下落(用 时间×当前风速 会在阵风减弱时整体倒退上飘)
        vec3 p = position + vec3(uDrift.x + sin(uTime * 0.8 + aProps.y * 40.0) * 0.6, -fall, uDrift.y + cos(uTime * 0.6 + aProps.y * 23.0) * 0.4);
        p = uCenter + mod(p - uCenter + 32.0, 64.0) - 32.0;       // 绕相机循环
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float depth = -mv.z;
        vA = step(aProps.y, uDensity) * smoothstep(0.3, 2.0, depth) * (1.0 - smoothstep(22.0, 32.0, depth));
        gl_PointSize = uPR * (1.6 + 2.2 * aProps.x) * (22.0 + 14.0 * uDensity * uWind) / max(depth, 0.5);   // 风雪交加时雪片更大更糊
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vec3(0.86, 0.92, 1.0), smoothstep(0.5, 0.1, r) * vA * 0.85); }`
  }));
  points.frustumCulled = false;
  return { points, uniforms };
}

export function createAtmosphere(scene, smokeOrigin) {
  const snow = createSnowfall();
  const smoke = createSmoke(scene, smokeOrigin);
  scene.add(noReflect(snow.points));
  const drift = new THREE.Vector2();
  return {
    update(dt, t) {
      snow.uniforms.uCenter.value.copy(camera.position);
      // 小雪点亮的雪片数与以前相同；雪量过半后加倍——海上风暴约 2×、暴风雪满盒
      snow.uniforms.uDensity.value = Math.pow(climate.snow, 1.1) * (0.5 + 0.5 * smoothstep(0.5, 0.9, climate.snow));
      const speed = 0.3 + 2.0 * climate.wind + 6.0 * climate.wind * climate.wind;   // 暴风雪里雪是横着走的
      drift.x += dt * speed * climate.windX; drift.y += dt * speed * climate.windZ;
      snow.uniforms.uDrift.value.copy(drift);
      snow.uniforms.uFall.value += dt * (0.9 + 0.8 * climate.wind);
      smoke.update(dt, t);
    }
  };
}
