/**
 * [INPUT]: 依赖 three，依赖 render/renderer.js 的 renderer/camera/noReflect/pixelRatio，依赖 core/state.js 的 U/climate(风矢量/阵风)，
 *          依赖 core/math.js 的 smoothstep/damp
 * [OUTPUT]: 对外提供 createSmoke(scene, origin) → { update(dt, t) }
 * [POS]: world 的炊烟。两步：
 *        ① 开场时在 GPU 上把四团"体积烟"光线步进一次，烘进一张 2×2 图集：rgb = 从左/右/上三个方向能照进这一点的光，a = 不透明度；
 *        ② 每帧在 CPU 上推 240 团烟：从烟囱口冒出，被风逐渐拉成顺风方向(风越大越平、越快散)，叠三维旋涡扰动，慢慢长大、转动、变淡；
 *           按远近排序后从后往前画，用场景主光(U.keyDir)在视空间的方向去读图集的三路光——烟团因此有真正的明暗面。
 *        出口处被炉火映暖，远处融进雾色；偶尔有火星顺着烟升起
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { renderer, camera, noReflect, pixelRatio } from '../render/renderer.js';
import { U, climate } from '../core/state.js';
import { smoothstep, damp } from '../core/math.js';

const PUFFS = 240, SPARKS = 36, TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* 烘焙：四团体积烟，三路受光                                           */
/* ------------------------------------------------------------------ */
function bakePuffAtlas() {
  const rt = new THREE.WebGLRenderTarget(512, 512, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const material = new THREE.ShaderMaterial({
    blending: THREE.NoBlending, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */`
      varying vec2 vUv;
      float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
      float n3(vec3 p){
        vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
                   mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
      }
      // 一团烟：球内的噪声云，先扭曲坐标让边缘翻卷，再三层噪声啃出团块
      float dens(vec3 p, float seed){
        float r = length(p); if(r > 0.98) return 0.0;
        vec3 w = p + (vec3(n3(p * 2.1 + seed), n3(p * 2.1 + seed + 9.0), n3(p * 2.1 + seed + 23.0)) - 0.5) * 0.55;
        float f = n3(w * 3.0 + seed) * 0.55 + n3(w * 6.3 + seed * 2.0) * 0.3 + n3(w * 13.0 + seed * 3.0) * 0.15;
        return clamp((0.74 - r + (f - 0.52) * 1.55) * 2.3, 0.0, 1.0) * (1.0 - smoothstep(0.76, 0.98, r));
      }
      float reach(vec3 p, vec3 d, float seed){ float od = 0.0; for(int k = 1; k <= 5; k++) od += dens(p + d * float(k) * 0.13, seed); return exp(-od * 0.62); }
      void main(){
        vec2 cell = floor(vUv * 2.0), q = fract(vUv * 2.0) * 2.0 - 1.0;
        float seed = cell.x * 7.3 + cell.y * 13.1 + 1.7, through = 1.0;
        vec3 light = vec3(0.0);
        for(int i = 0; i < 30; i++){
          vec3 p = vec3(q, 1.0 - (float(i) + 0.5) / 15.0);
          float d = dens(p, seed); if(d < 0.01) continue;
          float a = 1.0 - exp(-d * 0.27);
          light += vec3(reach(p, vec3(-1, 0, 0), seed), reach(p, vec3(1, 0, 0), seed), reach(p, vec3(0, 1, 0), seed)) * through * a;
          through *= 1.0 - a;
        }
        float alpha = 1.0 - through;
        gl_FragColor = vec4(clamp(light / max(alpha, 0.001), 0.0, 1.0), alpha);
      }`
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material), stage = new THREE.Scene();
  stage.add(quad);
  const was = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(stage, new THREE.Camera());
  renderer.setRenderTarget(was);
  material.dispose(); quad.geometry.dispose();
  return rt.texture;
}

/* ------------------------------------------------------------------ */
/* 实例化方片：位置、[尺寸, 转角, 不透明度, 图集格]、年龄              */
/* ------------------------------------------------------------------ */
function puffMesh(atlas) {
  const quad = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry();
  g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv);
  const at = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const look = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const age = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS), 1).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aAt', at); g.setAttribute('aLook', look); g.setAttribute('aAge', age);
  g.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlas }, uKey: U.keyDir, uHorizon: U.horizon, uSkyMid: U.skyMid, uAurGlow: U.aurGlow,
      uFogColor: U.fogColor, uFogDensity: U.fogDensity
    },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec3 aAt; attribute vec4 aLook; attribute float aAge;
      uniform vec3 uKey;
      varying vec2 vUv, vTurn; varying float vAlpha, vAge, vDepth, vLift; varying vec3 vKey;
      void main(){
        float s = sin(aLook.y), c = cos(aLook.y);
        vec4 mv = viewMatrix * vec4(aAt, 1.0);
        vec2 spun = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * aLook.x;
        gl_Position = projectionMatrix * vec4(mv.xy + spun, mv.zw);
        vUv = (uv + vec2(mod(aLook.w, 2.0), floor(aLook.w / 2.0))) * 0.5;
        vTurn = vec2(c, s); vAlpha = aLook.z; vAge = aAge; vDepth = -mv.z; vLift = position.y;
        vKey = normalize((viewMatrix * vec4(uKey, 0.0)).xyz);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uAtlas; uniform vec3 uHorizon, uSkyMid, uAurGlow, uFogColor; uniform float uFogDensity;
      varying vec2 vUv, vTurn; varying float vAlpha, vAge, vDepth, vLift; varying vec3 vKey;
      void main(){
        vec4 t = texture2D(uAtlas, vUv);
        float a = t.a * vAlpha;
        if(a < 0.004) discard;
        // 把主光方向转进这片烟自己的(旋转后的)坐标里，再按左/右/上三路读光
        vec2 L = vec2(vTurn.x * vKey.x + vTurn.y * vKey.y, vTurn.x * vKey.y - vTurn.y * vKey.x);
        float lit = t.r * max(-L.x, 0.0) + t.g * max(L.x, 0.0) + t.b * max(L.y, 0.0) + (1.0 - t.b) * max(-L.y, 0.0) * 0.35
                  + (t.r + t.g) * 0.5 * max(vKey.z, 0.0) * 0.55;
        vec3 sky = mix(uHorizon, uSkyMid, t.b * 0.5 + 0.35);
        vec3 base = mix(vec3(0.34, 0.31, 0.31), vec3(0.62, 0.66, 0.74), smoothstep(0.0, 0.45, vAge));   // 新烟偏褐、老烟偏冷灰
        vec3 col = base * (sky * 0.95 + vec3(0.62, 0.7, 0.88) * lit * 0.78) + uAurGlow * 1.6 * t.b;
        col += vec3(1.0, 0.4, 0.1) * pow(1.0 - smoothstep(0.0, 0.13, vAge), 2.0) * (0.55 - vLift) * 0.38;   // 炉火映亮出口
        float f = 1.0 - exp(-uFogDensity * uFogDensity * vDepth * vDepth);
        gl_FragColor = vec4(mix(col, uFogColor, f), a * smoothstep(0.4, 2.2, vDepth));
      }`
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false; mesh.renderOrder = 4;
  return { mesh, g, at, look, age };
}

/* 火星：加法混合的小亮点，跟着烟上升、逆风慢下来 */
function sparkPoints() {
  const g = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const glow = new THREE.BufferAttribute(new Float32Array(SPARKS), 1).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', pos); g.setAttribute('aGlow', glow);
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { uPR: { value: pixelRatio } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute float aGlow; uniform float uPR; varying float vG;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vG = aGlow;
        gl_PointSize = aGlow > 0.001 ? uPR * clamp(34.0 / -mv.z, 1.2, 7.0) : 0.0; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: 'varying float vG; void main(){ gl_FragColor = vec4(vec3(4.2, 1.35, 0.22) * vG, smoothstep(0.5, 0.1, length(gl_PointCoord - 0.5))); }'
  }));
  points.frustumCulled = false;
  return { points, pos, glow };
}

const swirl = (x, y, z, t) => Math.sin(y * 2.3 + t * 0.9 + Math.sin(z * 1.7)) + 0.6 * Math.sin(x * 3.1 - t * 1.3 + y * 1.1);

export function createSmoke(scene, origin) {
  const atlas = bakePuffAtlas();
  const puff = puffMesh(atlas), spark = sparkPoints();
  scene.add(noReflect(puff.mesh), noReflect(spark.points));
  const pool = Array.from({ length: PUFFS }, () => ({ on: false, age: 0, life: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), angle: 0, turn: 0, kind: 0, size: 1, far: 0 }));
  const sparks = Array.from({ length: SPARKS }, () => ({ age: 9, life: 1, p: new THREE.Vector3(), v: new THREE.Vector3() }));
  let next = 0, due = 0, sparkNext = 0;

  return {
    update(dt, t) {
      const wind = climate.wind, gust = climate.gust;
      // ---- 冒烟：风大冒得快、散得也快
      due += dt * (24 + 14 * wind);
      while (due >= 1) {
        due--;
        const q = pool[next++ % PUFFS];
        q.on = true; q.age = Math.random() * dt; q.life = (6.4 + Math.random() * 2.2) * (1 - 0.46 * wind);
        q.p.copy(origin); q.p.x += (Math.random() - 0.5) * 0.05; q.p.z += (Math.random() - 0.5) * 0.05;
        q.v.set((Math.random() - 0.5) * 0.12, 0.85 + Math.random() * 0.35 + 0.18 * Math.sin(t * 2.6), (Math.random() - 0.5) * 0.12);
        q.angle = Math.random() * TAU; q.turn = (Math.random() - 0.5) * 0.7; q.kind = (Math.random() * 4) | 0; q.size = 0.8 + Math.random() * 0.5;
      }
      // ---- 推进：被风拉过去、竖直速度慢慢衰减、叠旋涡
      const push = (0.22 + 3.6 * wind * wind) * (1 + 0.28 * gust);
      const wx = climate.windX * push, wz = climate.windZ * push, rise = 0.22 - 0.12 * wind;
      for (const q of pool) {
        if (!q.on) continue;
        q.age += dt;
        const k = q.age / q.life;
        if (k >= 1) { q.on = false; continue; }
        const pull = 1 - Math.exp(-dt * (0.45 + 1.1 * wind + k * 0.5));
        q.v.x += (wx - q.v.x) * pull; q.v.z += (wz - q.v.z) * pull; q.v.y = damp(q.v.y, rise, 0.75, dt);
        const stir = (0.1 + 0.55 * smoothstep(0.04, 0.5, k)) * dt;
        q.p.x += q.v.x * dt + swirl(q.p.x, q.p.y, q.p.z, t) * stir * 0.42;
        q.p.y += q.v.y * dt + swirl(q.p.z, q.p.x, q.p.y, t * 0.8) * stir * 0.17;
        q.p.z += q.v.z * dt + swirl(q.p.y, q.p.z, q.p.x, t * 1.15) * stir * 0.42;
        q.angle += q.turn * dt * (1 - 0.6 * k);
        q.far = q.p.distanceToSquared(camera.position);
      }
      // ---- 从后往前写进实例属性，半透明才叠得对
      const live = pool.filter(q => q.on).sort((a, b) => b.far - a.far);
      live.forEach((q, i) => {
        const k = q.age / q.life;
        puff.at.setXYZ(i, q.p.x, q.p.y, q.p.z);
        puff.look.setXYZW(i, (0.2 + 2.15 * Math.pow(k, 0.72)) * q.size, q.angle, 0.78 * smoothstep(0, 0.035, k) * Math.pow(1 - k, 1.5), q.kind);
        puff.age.setX(i, k);
      });
      puff.g.instanceCount = live.length;
      puff.at.needsUpdate = puff.look.needsUpdate = puff.age.needsUpdate = true;

      // ---- 火星
      if (Math.random() < dt * (1.6 + 4 * Math.pow(Math.max(0, Math.sin(t * 0.37)), 6) + 3 * wind)) {
        const s = sparks[sparkNext++ % SPARKS];
        s.age = 0; s.life = 0.7 + Math.random() * 1.4; s.p.copy(origin);
        s.v.set((Math.random() - 0.5) * 0.5, 0.9 + Math.random() * 1.1, (Math.random() - 0.5) * 0.5);
      }
      sparks.forEach((s, i) => {
        if (s.age >= s.life) { spark.glow.setX(i, 0); return; }
        s.age += dt;
        s.v.x += (wx * 0.8 - s.v.x) * dt * 0.9; s.v.y -= dt * 0.42; s.v.z += (wz * 0.8 - s.v.z) * dt * 0.9;
        s.p.addScaledVector(s.v, dt);
        spark.pos.setXYZ(i, s.p.x, s.p.y, s.p.z);
        spark.glow.setX(i, Math.max(0, 1 - s.age / s.life) * (0.65 + 0.35 * Math.sin(t * 31 + i * 7)));
      });
      spark.pos.needsUpdate = spark.glow.needsUpdate = true;
    }
  };
}
