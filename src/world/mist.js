/**
 * [INPUT]: 依赖 three 的 InstancedBufferGeometry/ShaderMaterial，依赖 render/glsl.js 的 GLSL_NOISE，依赖 render/renderer.js 的 noReflect，
 *          依赖 core/state.js 的 U(time/haze/fogColor)
 * [OUTPUT]: 对外提供 createMist(scene)
 * [POS]: world 的低空海雾：40 片贴着海面、绕 y 轴转向相机的薄雾带，散在 30–155m 的冰山之间，噪声揉出絮状边，慢慢横向游移。
 *        近处(16m 内)淡掉，免得糊在镜头上；雪雾(haze)越重越淡——暴风雪时整片天都是雾，不必再叠一层
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE } from '../render/glsl.js';
import { noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { createRng, TAU } from '../core/math.js';

const COUNT = 40;

export function createMist(scene) {
  const rng = createRng(2926);
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('uv', quad.attributes.uv);
  const at = new Float32Array(COUNT * 3), size = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) {
    const a = rng() * TAU, r = 30 + Math.pow(rng(), 0.8) * 125, h = rng.range(1.3, 2.6) + r * 0.014;
    at.set([Math.sin(a) * r, h * 0.28, Math.cos(a) * r], i * 3);
    size.set([rng.range(14, 30) + r * 0.12, h, rng() * 40], i * 3);      // 宽, 高, 种子
  }
  g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 3));
  g.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 3));
  g.instanceCount = COUNT;

  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: { uTime: U.time, uHaze: U.haze, uFogColor: U.fogColor },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec3 aAt, aSize; uniform float uTime;
      varying vec2 vUv; varying float vSeed, vDist;
      void main(){
        vec3 centre = aAt + vec3(sin(uTime * 0.035 + aSize.z) * 3.0, 0.0, 0.0);
        vec3 to = cameraPosition - centre;
        vec3 right = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-4));
        vec3 p = centre + right * position.x * aSize.x + vec3(0.0, position.y * aSize.y, 0.0);
        vUv = uv; vSeed = aSize.z; vDist = length(to);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: GLSL_NOISE + /* glsl */`
      uniform float uTime, uHaze; uniform vec3 uFogColor;
      varying vec2 vUv; varying float vSeed, vDist;
      void main(){
        vec2 q = vUv - 0.5;
        float shape = (1.0 - smoothstep(0.08, 0.5, abs(q.x))) * (1.0 - smoothstep(0.02, 0.5, abs(q.y)));
        float n = vnoise(vec2(q.x * 7.0 + vSeed - uTime * 0.06, q.y * 2.4 + vSeed)) * 0.65
                + vnoise(vec2(q.x * 19.0 - uTime * 0.1, q.y * 5.0 - vSeed)) * 0.35;
        float a = shape * smoothstep(0.30, 0.82, n) * 0.46 * (1.0 - uHaze * 0.7) * smoothstep(16.0, 44.0, vDist);
        if(a < 0.004) discard;
        gl_FragColor = vec4(mix(uFogColor, vec3(0.50, 0.66, 0.76), 0.38), a);
      }`
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(noReflect(mesh));
}
