/**
 * [INPUT]: 依赖 three，依赖 render/glsl.js 的 GLSL_NOISE/GLSL_SKY/skyUniforms，依赖 ./skerry.js 的 heightAt/shoreRadius，
 *          依赖 core/state.js 的 U(melt/cover/thaw/time/fog)，依赖 core/math.js 的 createRng；solids 由 main 注入(避开建筑)
 * [OUTPUT]: 对外提供 createThaw(scene, { solids })
 * [POS]: world 的"化冻"：礁面上找七块平地放不规则水洼，回暖、雪化开时显形——
 *        水面是一面暗镜(映出 skyColor 的天、云与极光)，边缘湿润渐隐；滴水在水面上漾开一圈圈涟漪(着色器里按时间格子生成，零几何)。
 *        冷天整片不可见，不占画面
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SKY, skyUniforms } from '../render/glsl.js';
import { heightAt, shoreRadius } from './skerry.js';
import { U } from '../core/state.js';
import { createRng, TAU } from '../core/math.js';

/* 在礁面上找平地：坡度小、离岸够远、不压建筑 */
function findFlats(solids, n) {
  const rng = createRng(2218), spots = [];
  const blocked = (x, z, r) => solids.some(s => {
    if (s.top !== undefined) return false;
    const pad = r + (s.kind === 'circle' ? s.r : Math.max(s.x1 - s.x0, s.z1 - s.z0) * 0.6);
    return Math.hypot(x - s.x, z - s.z) < pad;
  });
  for (let tries = 0; tries < 600 && spots.length < n; tries++) {
    const a = rng() * TAU, R = shoreRadius(a) * Math.sqrt(rng()) * 0.78, x = Math.sin(a) * R, z = Math.cos(a) * R;
    const s = rng.range(0.4, 0.95), h = heightAt(x, z);
    const slope = Math.max(...[[s, 0], [-s, 0], [0, s], [0, -s]].map(([dx, dz]) => Math.abs(heightAt(x + dx, z + dz) - h)));
    if (slope > 0.08 || blocked(x, z, s) || spots.some(p => Math.hypot(p.x - x, p.z - z) < p.s + s + 0.6)) continue;
    spots.push({ x, z, s, h });
  }
  return spots;
}

function puddleGeometry({ x, z, s }) {
  const pos = [0, 0, 0], idx = [], n = 28;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * TAU, r = s * (1 + 0.28 * Math.sin(3 * a + x) + 0.14 * Math.sin(5 * a + z));
    pos.push(Math.sin(a) * r, 0, Math.cos(a) * r * 0.72);
    if (i) idx.push(0, i, i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

export function createThaw(scene, { solids = [] } = {}) {
  const material = new THREE.ShaderMaterial({
    uniforms: { ...skyUniforms(), uMelt: U.melt, uCover: U.cover, uThaw: U.thaw, uTime: U.time, uRadius: { value: 1 } },
    transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      varying vec3 vW; varying vec2 vL;
      void main(){ vL = position.xz; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: GLSL_NOISE + GLSL_SKY + /* glsl */`
      uniform float uMelt, uCover, uThaw, uTime, uRadius;
      varying vec3 vW; varying vec2 vL;
      void main(){
        float show = smoothstep(0.45, 0.9, uMelt) * (1.0 - smoothstep(0.15, 0.5, uCover));
        if(show < 0.01) discard;
        // 涟漪：时间切格，每格在水洼里随机落一滴，环从中心漾开
        vec3 n = vec3(0.0, 1.0, 0.0);
        for(int i = 0; i < 3; i++){
          float fi = float(i), cyc = uTime * (0.55 + 0.25 * fi) + fi * 3.7, cell = floor(cyc), age = fract(cyc);
          vec2 c = (vec2(hash12(vec2(cell, fi)), hash12(vec2(fi, cell + 7.0))) - 0.5) * uRadius * 1.1;
          vec2 dv = vL - c; float d = length(dv);
          float ring = sin((d - age * 0.9) * 40.0) * exp(-abs(d - age * 0.9) * 14.0) * (1.0 - age) * uThaw;
          n.xz += normalize(dv + 1e-4) * ring * 0.35;
        }
        n = normalize(n);
        vec3 v = normalize(cameraPosition - vW);
        float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 sky = skyColor(reflect(-v, n));
        vec3 col = mix(vec3(0.02, 0.035, 0.05), sky, 0.35 + 0.65 * fres);
        float edge = 1.0 - smoothstep(0.55, 1.0, length(vL / vec2(uRadius, uRadius * 0.72)));
        gl_FragColor = vec4(col, show * (0.25 + 0.75 * edge) * 0.92);
      }`
  });

  for (const spot of findFlats(solids, 7)) {
    const m = new THREE.Mesh(puddleGeometry(spot), material.clone());
    m.material.uniforms = { ...material.uniforms, uRadius: { value: spot.s } };
    m.position.set(spot.x, spot.h + 0.03, spot.z);
    m.renderOrder = 2;
    scene.add(m);
  }
}
