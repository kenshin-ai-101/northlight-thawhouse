/**
 * [INPUT]: 依赖 three，依赖 ./renderer.js 的 renderer，依赖 ./glsl.js 的 GLSL_NOISE，依赖 /tex/*.jpg 照片贴图
 * [OUTPUT]: 对外提供 PHOTO(六组照片：map 的 alpha 存粗糙度 + normal)、BAKED(snowRipple/ice/rock/water)、SPRITE(glow/puff)、maxAniso
 * [POS]: render 的贴图工厂。照片负责"真实颗粒"，GPU 烘焙的可平铺图负责"大尺度形态"——两者在 materials.js 里叠加，互相掩盖重复
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { renderer } from './renderer.js';
import { GLSL_NOISE } from './glsl.js';

export const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

const tiling = t => {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
};

/* ------------------------------------------------------------------ */
/* 照片贴图：color.rgb + rough.r → 一张 RGBA，省一个采样器               */
/* 必须走 DataTexture：canvas 回写会预乘 alpha，把颜色压脏               */
/* ------------------------------------------------------------------ */
const loadImage = src => new Promise((ok, fail) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => fail(new Error(`贴图加载失败: ${src}`));
  img.src = src;
});
function readPixels(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, c.width, c.height).data;
}
async function loadPhotoSet(name) {
  const base = new URL(`../../tex/${name}_`, import.meta.url).href;
  const [color, normal, rough] = await Promise.all(['color', 'normal', 'rough'].map(k => loadImage(`${base}${k}.jpg`)));
  const w = color.width, h = color.height, rgb = readPixels(color), r = readPixels(rough);
  const packed = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {                       // 行翻转，对齐 Image 上传时的 flipY
    const src = y * w * 4, dst = (h - 1 - y) * w * 4;
    for (let x = 0; x < w * 4; x += 4) {
      packed[dst + x] = rgb[src + x];
      packed[dst + x + 1] = rgb[src + x + 1];
      packed[dst + x + 2] = rgb[src + x + 2];
      packed[dst + x + 3] = r[src + x];
    }
  }
  const map = new THREE.DataTexture(packed, w, h);
  map.colorSpace = THREE.SRGBColorSpace;
  return { map: tiling(map), normal: tiling(new THREE.Texture(normal)) };
}
const PHOTO_NAMES = ['snow', 'ice', 'planks', 'timber', 'roof', 'bark'];
export const PHOTO = Object.fromEntries(await Promise.all(PHOTO_NAMES.map(async n => [n, await loadPhotoSet(n)])));

/* ------------------------------------------------------------------ */
/* GPU 烘焙：一张全屏四边形跑一次片元着色器，得到可平铺的数据贴图         */
/* ------------------------------------------------------------------ */
const GLSL_PERIODIC = /* glsl */`
varying vec2 vUv;
float pnoise(vec2 p, vec2 period){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  vec2 a = mod(i, period), b = mod(i + 1.0, period);
  return mix(mix(hash12(a), hash12(vec2(b.x, a.y)), f.x), mix(hash12(vec2(a.x, b.y)), hash12(b), f.x), f.y);
}
float pfbm(vec2 uv, vec2 period){
  float s = 0.0, a = 0.5;
  for(int i = 0; i < 5; i++){ s += a * pnoise(uv * period, period); period *= 2.0; a *= 0.5; }
  return s * 1.032;
}
// 可平铺 Voronoi：返回 (最近距离, 次近距离)，二者之差小处即裂纹
vec2 pvoronoi(vec2 uv, vec2 period){
  vec2 p = uv * period, i = floor(p), f = fract(p); float d1 = 9.0, d2 = 9.0;
  for(int y = -1; y <= 1; y++) for(int x = -1; x <= 1; x++){
    vec2 o = vec2(float(x), float(y)), cell = mod(i + o, period);
    vec2 r = o + vec2(hash12(cell + 1.7), hash12(cell + 17.3)) - f;
    float d = dot(r, r);
    if(d < d1){ d2 = d1; d1 = d; } else if(d < d2) d2 = d;
  }
  return sqrt(vec2(d1, d2));
}
`;
const bakeScene = new THREE.Scene();
const bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const bakeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
bakeScene.add(bakeQuad);

function bake(size, body) {
  const target = new THREE.WebGLRenderTarget(size, size, {
    depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping
  });
  target.texture.anisotropy = maxAniso;
  bakeQuad.material = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: GLSL_NOISE + GLSL_PERIODIC + body
  });
  renderer.setRenderTarget(target);
  renderer.render(bakeScene, bakeCamera);
  renderer.setRenderTarget(null);
  bakeQuad.material.dispose();
  return target.texture;
}

/* 一个高度函数 → 中心差分出斜率，存进 RG（0.5 为平） */
const slopeOf = (fn, size, gain) => `
${fn}
void main(){ float e = 1.0 / ${size}.0;
  vec2 g = vec2(height(vUv + vec2(e, 0.0)) - height(vUv - vec2(e, 0.0)),
                height(vUv + vec2(0.0, e)) - height(vUv - vec2(0.0, e))) / (2.0 * e);
  gl_FragColor = vec4(clamp(-g * ${gain} + 0.5, 0.0, 1.0), 0.5, 1.0); }`;

export const BAKED = {
  /* 风雕雪面：斜向的波纹 + 团簇 */
  snowRipple: bake(512, slopeOf(`
    float height(vec2 uv){
      float warp = pfbm(uv, vec2(3.0));
      float crest = pow(1.0 - abs(sin((uv.x * 6.0 + uv.y * 4.0 + warp * 2.3) * 3.14159)), 2.4);
      crest *= smoothstep(0.34, 0.7, pfbm(uv + 0.29, vec2(4.0)));
      return crest * 0.33 + pfbm(uv, vec2(6.0)) * 0.6 + pfbm(uv, vec2(26.0)) * 0.14;
    }`, 512, '0.075')),

  /* 冰：r = 大块致密度，g = 裂隙，b = 霜粒 */
  ice: bake(1024, `
    void main(){
      vec2 w = vUv + (vec2(pfbm(vUv, vec2(5.0)), pfbm(vUv + 0.41, vec2(5.0))) - 0.5) * 0.12;
      vec2 big = pvoronoi(w, vec2(6.0)), small = pvoronoi(w + 0.23, vec2(16.0));
      float veins = (1.0 - smoothstep(0.0, 0.07, big.y - big.x)) * smoothstep(0.38, 0.66, pfbm(vUv, vec2(4.0)));
      veins = max(veins, (1.0 - smoothstep(0.0, 0.05, small.y - small.x)) * smoothstep(0.5, 0.75, pfbm(vUv + 0.6, vec2(6.0))) * 0.6);
      gl_FragColor = vec4(smoothstep(0.24, 0.76, pfbm(w, vec2(3.0))), veins, smoothstep(0.28, 0.76, pfbm(w, vec2(16.0))), 1.0);
    }`),

  /* 礁岩：r = 明暗层理，g = 节理裂缝，b = 地衣/水渍 */
  rock: bake(1024, `
    void main(){
      vec2 w = vUv + (vec2(pfbm(vUv, vec2(4.0)), pfbm(vUv + 0.73, vec2(4.0))) - 0.5) * 0.18;
      float tone = pfbm(w, vec2(5.0)) * 0.7 + pfbm(w, vec2(23.0)) * 0.3;
      vec2 v = pvoronoi(w, vec2(5.0)), v2 = pvoronoi(w + 0.37, vec2(13.0));
      float joints = max(1.0 - smoothstep(0.0, 0.045, v.y - v.x), (1.0 - smoothstep(0.0, 0.03, v2.y - v2.x)) * 0.55);
      float lichen = smoothstep(0.58, 0.72, pfbm(vUv + 0.11, vec2(7.0))) * smoothstep(0.3, 0.6, pnoise(vUv * 90.0, vec2(90.0)));
      gl_FragColor = vec4(tone, joints, lichen, 1.0);
    }`),

  /* 海面细涟漪：48 个可平铺余弦波的斜率和 */
  water: bake(512, `
    void main(){
      vec2 slope = vec2(0.0);
      for(int i = 0; i < 48; i++){
        float fi = float(i);
        float ang = (hash12(vec2(fi, 2.3)) - 0.5) * 3.0 + 0.5;
        float mag = 2.0 + pow(hash12(vec2(fi, 6.1)), 1.5) * 30.0;
        vec2 k = floor(vec2(cos(ang), sin(ang)) * mag + 0.5);
        slope += k * pow(max(length(k), 1.0), -1.6) * cos(6.28318 * (dot(k, vUv) + hash12(vec2(fi, 8.7))));
      }
      gl_FragColor = vec4(clamp(slope * 0.19 + 0.5, 0.0, 1.0), 0.5, 1.0);
    }`)
};

/* ------------------------------------------------------------------ */
/* 画布小精灵：光晕、烟团                                              */
/* ------------------------------------------------------------------ */
function canvasTexture(draw, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function softDot(g, x, y, r, a) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, `rgba(255,255,255,${a})`);
  gr.addColorStop(0.45, `rgba(255,255,255,${a * 0.42})`);
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}
export const SPRITE = {
  glow: canvasTexture((g, s) => softDot(g, s / 2, s / 2, s / 2, 1)),
  puff: canvasTexture(g => {
    softDot(g, 64, 66, 50, 0.7);
    for (const [x, y, r] of [[42, 58, 30], [84, 54, 31], [64, 86, 29], [58, 40, 24], [90, 78, 22], [36, 82, 22]]) softDot(g, x, y, r, 0.55);
  })
};
