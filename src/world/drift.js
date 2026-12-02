/**
 * [INPUT]: 依赖 three 的 InstancedBufferGeometry/ShaderMaterial，依赖 render/glsl.js 的 GLSL_NOISE，依赖 render/renderer.js 的 noReflect，
 *          依赖 core/state.js 的 U(time/wind/windDir/windRun/haze/fogColor/aurGlow/swell/cover)
 * [OUTPUT]: 对外提供 createDrift(scene, { count, body, uniforms, color, order, additive, glsl, map }) → { mesh, uniforms }
 * [POS]: world 的"看得见的风"底座：一群一生都在 GPU 上算的软粒子，每个是一张面向相机、可沿风向拉长的小方片。
 *        调用方只写一段顶点 GLSL(body)：读 vec4 h(每粒的随机种子)，写出 centre/size/stretch/alpha 四个量，
 *        可选改 axis(拉长方向，默认顺风；水片用竖直)与 cell(map 为 2×2 图集时取哪一格)——
 *        吹雪、屋脊雪烟、浪尖飞沫、岸边水花都用它，所以全场的风长同一个样子。不入倒影、不进雾(自己按 haze 掺雾色)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE } from '../render/glsl.js';
import { noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';

/**
 * @param body     顶点 GLSL：可读 h(vec4 种子)、uTime/uWind/uWindDir/uWindRun/uSwell/uCover；必须写 centre/size/stretch/alpha
 * @param glsl     body 之前要拼进来的函数(如 WAVE_GLSL)
 * @param uniforms 额外 uniform(会与公共 uniform 合并)
 */
export function createDrift(scene, { count, body, glsl = '', uniforms = {}, color = [0.86, 0.92, 1.0], order = 6, additive = false, map = null }) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('uv', quad.attributes.uv);
  const seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) seed.set([Math.random(), Math.random(), Math.random(), (i + 0.5) / count], i * 4);
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  g.instanceCount = count;

  const all = {
    uTime: U.time, uWind: U.wind, uWindDir: U.windDir, uWindRun: U.windRun, uSwell: U.swell, uCover: U.cover,
    uHaze: U.haze, uFogColor: U.fogColor, uAurGlow: U.aurGlow, uColor: { value: new THREE.Vector3(...color) }, ...uniforms,
    ...(map ? { uMap: { value: map } } : {})
  };
  const decl = Object.entries(all).map(([k, u]) => {
    const v = u.value;
    if (Array.isArray(v)) return `uniform ${typeof v[0] === 'number' ? 'float' : v[0].isVector4 ? 'vec4' : v[0].isVector3 ? 'vec3' : 'vec2'} ${k}[${v.length}];`;
    const type = typeof v === 'number' ? 'float' : v.isVector2 ? 'vec2' : v.isVector3 || v.isColor ? 'vec3' : v.isVector4 ? 'vec4' : v.isTexture ? 'sampler2D' : 'float';
    return `uniform ${type} ${k};`;
  }).join('\n');

  const material = new THREE.ShaderMaterial({
    uniforms: all, transparent: true, depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    vertexShader: GLSL_NOISE + decl + glsl + /* glsl */`
      attribute vec4 aSeed;
      varying float vA; varying vec2 vUv;
      void main(){
        vec4 h = aSeed;
        vec3 centre; float size, stretch = 1.0, alpha, cell = floor(h.w * 4.0);
        vec3 wind3 = vec3(uWindDir.x, 0.0, uWindDir.y), axis = wind3;
        ${body}
        vec4 mv = viewMatrix * vec4(centre, 1.0);
        vec2 along = (viewMatrix * vec4(axis, 0.0)).xy;
        vec2 ax = normalize(along + vec2(1e-4, 1e-5)), ay = vec2(-ax.y, ax.x);
        vec2 spread = ax * position.x * size * stretch + ay * position.y * size;
        gl_Position = projectionMatrix * vec4(mv.xy + spread, mv.zw);
        float dist = -mv.z;
        vA = alpha * smoothstep(0.5, 2.2, dist) * (1.0 - smoothstep(40.0, 95.0, dist));
        vUv = ${map ? '(uv + vec2(mod(cell, 2.0), floor(cell / 2.0))) * 0.5' : 'uv'};
      }`,
    fragmentShader: decl + /* glsl */`
      varying float vA; varying vec2 vUv;
      void main(){
        float a = ${map ? 'texture2D(uMap, vUv).a' : 'smoothstep(0.5, 0.05, length(vUv - 0.5))'} * vA;
        if(a < 0.004) discard;
        vec3 c = mix(uColor + uAurGlow * 0.5, uFogColor, uHaze * 0.35);
        gl_FragColor = vec4(c, a);
      }`
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  scene.add(noReflect(mesh));
  return { mesh, uniforms: all };
}
