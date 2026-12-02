/**
 * [INPUT]: 依赖 three，依赖 render/glsl.js 的 GLSL_NOISE/GLSL_SKY/skyUniforms，依赖 render/renderer.js 的 pixelRatio/noReflect，依赖 core/state.js 的 U
 * [OUTPUT]: 对外提供 createSky(scene) → { follow(camera) }
 * [POS]: world 的穹顶层：天空球(skyColor：渐变/极光/层积云/雪幡) + 闪烁星点(被云遮)，跟随相机平移、永不入倒影（海面自己解析计算天空）
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SKY, skyUniforms } from '../render/glsl.js';
import { pixelRatio, noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { createRng, TAU } from '../core/math.js';

export function createSky(scene) {
  const dome = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), new THREE.ShaderMaterial({
    uniforms: skyUniforms(), side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: GLSL_NOISE + GLSL_SKY + /* glsl */`
      varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        vec3 c = skyColor(d);
        gl_FragColor = vec4(c, 1.0);
      }`
  }));
  dome.renderOrder = -10;
  dome.frustumCulled = false;

  /* 星：上半球、近地平线稀疏，极光越亮星越淡 */
  const rng = createRng(77), n = 1500;
  const pos = new Float32Array(n * 3), size = new Float32Array(n), phase = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU, y = Math.pow(rng(), 1.5) * 0.98 + 0.015, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(a) * r * 480, y * 480, Math.sin(a) * r * 480], i * 3);
    size[i] = rng() < 0.05 ? rng.range(3.8, 5.6) : rng.range(1.4, 2.9);
    phase[i] = rng() * 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  const stars = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { ...skyUniforms(), uTime: U.time, uPR: { value: pixelRatio } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: GLSL_NOISE + GLSL_SKY + /* glsl */`
      attribute float aSize; attribute float aPhase; uniform float uTime, uPR; varying float vA;
      void main(){
        vec3 d = normalize(position);
        float clear = cloudLayer(d).a;                                // 星躲在风暴云后
        vA = (0.62 + 0.38 * sin(uTime * (0.7 + aPhase) + aPhase * 40.0)) * smoothstep(0.02, 0.18, d.y) * (1.0 - uHaze) * (1.0 - 0.35 * uAurora) * clear * clear;
        gl_PointSize = aSize * uPR;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vec3(0.8, 0.87, 1.0), smoothstep(0.5, 0.08, r) * vA); }'
  }));
  stars.frustumCulled = false;
  stars.renderOrder = -9;

  scene.add(noReflect(dome), noReflect(stars));
  return {
    follow(camera) { dome.position.copy(camera.position); stars.position.copy(camera.position); }
  };
}
