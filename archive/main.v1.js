import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/* ------------------------------------------------------------------ */
/* Renderer / scene / camera                                           */
/* ------------------------------------------------------------------ */
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
const PR = Math.min(devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(PR);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const FOG = new THREE.Color(0x14384d);
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG, 0.0045);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.15, 1500);

const T = { time: { value: 0 } };
const U = {
  uSkyTop: { value: new THREE.Color(0x03081a) },
  uSkyMid: { value: new THREE.Color(0x0a2038) },
  uHorizon: { value: new THREE.Color(0x1b4f66) },
  uAurA: { value: new THREE.Color(0x35ff9c) },
  uAurB: { value: new THREE.Color(0x8a4bff) },
  uMoonDir: { value: new THREE.Vector3(-0.569, 0.16, -0.814).normalize() },
  uAurora: { value: 0.66 },
  uAurTime: { value: 0 }
};

/* camera rig: drag to orbit, wheel to dolly, gentle drift */
const rig = { yaw: 0, pitch: 0, dist: 0, ty: 0, tp: 0, td: 0 };
let dragging = false, lx = 0, ly = 0;
const mouse = new THREE.Vector2();
addEventListener('pointerdown', e => { dragging = true; lx = e.clientX; ly = e.clientY; });
addEventListener('pointerup', () => dragging = false);
addEventListener('pointermove', e => {
  mouse.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
  if (dragging) {
    rig.ty = THREE.MathUtils.clamp(rig.ty - (e.clientX - lx) * 0.004, -0.9, 0.9);
    rig.tp = THREE.MathUtils.clamp(rig.tp + (e.clientY - ly) * 0.003, -0.25, 0.5);
    lx = e.clientX; ly = e.clientY;
  }
});
addEventListener('wheel', e => { rig.td = THREE.MathUtils.clamp(rig.td + e.deltaY * 0.01, -8, 10); }, { passive: true });

/* ------------------------------------------------------------------ */
/* Shared GLSL: noise, sky, aurora, moon                               */
/* ------------------------------------------------------------------ */
const GLSL_NOISE = /* glsl */`
float hash21(vec2 p){ vec3 p3=fract(vec3(p.xyx)*0.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vnoise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),f.x),f.y); }
`;
const GLSL_SKY = /* glsl */`
uniform vec3 uSkyTop,uSkyMid,uHorizon,uAurA,uAurB,uMoonDir;
uniform float uAurora,uAurTime;
#ifndef AUR_LAYERS
#define AUR_LAYERS 3
#endif
vec3 auroraColor(vec3 d){
  if(d.y<0.0) return vec3(0.0);
  vec2 h=normalize(d.xz+vec2(1e-5));
  float az=atan(h.x,h.y);
  float t=uAurTime;
  vec3 col=vec3(0.0);
  for(int i=0;i<AUR_LAYERS;i++){
    float fi=float(i);
    float wob=(0.030+0.020*uAurora)*sin(az*(2.0+fi)+t*(0.45+0.13*fi)+fi*2.1)+0.018*sin(az*(6.0+fi*2.0)-t*0.8+fi*4.0);
    float base=0.040+fi*(0.070+0.055*uAurora)+wob;
    float y=d.y-base;
    vec2 hr=h+vec2(-h.y,h.x)*y*0.12*sin(t*0.3+fi);
    float r1=vnoise(hr*(36.0+fi*11.0)+vec2(t*0.8,-t*0.45)+fi*13.7);
    #ifdef AUR_LITE
    float r2=0.5;
    #else
    float r2=vnoise(hr*96.0-vec2(t*1.3,t*0.7)+fi*3.1);
    #endif
    float rays=0.22+1.15*r1*r1+0.38*r2;
    float curtain=smoothstep(-0.016,0.010,y)*exp(-max(y,0.0)*(19.0-11.0*uAurora+fi*1.5));
    float soft=exp(-abs(y)*22.0)*0.20;
    float patches=smoothstep(0.22,0.82,vnoise(h*2.3+vec2(fi*5.3+t*0.10,-t*0.07)));
    patches=mix(patches,1.0,uAurora*0.38);
    vec3 c=mix(uAurA,uAurB,smoothstep(0.004,0.095+0.03*fi,y));
    col+=c*(curtain*rays+soft)*patches*(1.0-fi*0.16);
  }
  float pulse=1.0+0.28*uAurora*uAurora*sin(t*1.7+az*3.0);
  return col*uAurora*(0.34+0.78*uAurora)*pulse;
}
vec3 skyColor(vec3 d){
  float y=max(d.y,0.0);
  vec3 c=mix(uHorizon,uSkyMid,smoothstep(0.0,0.17,y));
  c=mix(c,uSkyTop,smoothstep(0.12,0.62,y));
  c+=auroraColor(d);
  c+=uAurA*uAurora*uAurora*0.07*exp(-y*5.0);
  float md=dot(d,uMoonDir);
  float disc=smoothstep(0.99986,0.99990,md);
  c+=vec3(1.0,0.90,0.72)*(disc*1.25+pow(max(md,0.0),350.0)*0.10+pow(max(md,0.0),40.0)*0.035);
  return c;
}
`;

/* ------------------------------------------------------------------ */
/* Sky dome + stars                                                    */
/* ------------------------------------------------------------------ */
const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 40, 20), new THREE.ShaderMaterial({
  uniforms: U, side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: 'varying vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: GLSL_NOISE + GLSL_SKY + `varying vec3 vDir; void main(){
    vec3 d=normalize(vDir);
    vec3 c=skyColor(d);
    c*=0.94+0.09*vnoise(d.xz*7.0+d.y*26.0)+0.04*vnoise(d.xz*31.0-d.y*70.0);
    gl_FragColor=vec4(c,1.0); }`
}));
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

const starMat = new THREE.ShaderMaterial({
  uniforms: { uTime: T.time, uPR: { value: PR }, uAurora: U.uAurora },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  vertexShader: `attribute float aSize; attribute float aPhase; uniform float uTime,uPR,uAurora; varying float vA;
    void main(){ vec3 d=normalize(position);
      vA=(0.62+0.38*sin(uTime*(0.7+aPhase)+aPhase*40.0))*smoothstep(0.02,0.18,d.y)*(1.0-0.35*uAurora);
      gl_PointSize=aSize*uPR; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `varying float vA; void main(){ float r=length(gl_PointCoord-0.5);
    gl_FragColor=vec4(vec3(0.80,0.87,1.0),smoothstep(0.5,0.08,r)*vA); }`
});
const stars = (() => {
  const n = 1600, pos = new Float32Array(n * 3), size = new Float32Array(n), ph = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, y = Math.pow(Math.random(), 1.5) * 0.98 + 0.015, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(a) * r * 480, y * 480, Math.sin(a) * r * 480], i * 3);
    size[i] = Math.random() < 0.05 ? 3.8 + Math.random() * 1.8 : 1.4 + Math.random() * 1.5;
    ph[i] = Math.random() * 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
  const p = new THREE.Points(g, starMat);
  p.frustumCulled = false; p.renderOrder = -9;
  scene.add(p);
  return p;
})();

/* ------------------------------------------------------------------ */
/* Planar reflection (cabin, shore, mountains, ship mirrored in sea)   */
/* ------------------------------------------------------------------ */
const reflection = {
  rt: new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }),
  cam: new THREE.PerspectiveCamera(),
  matrix: new THREE.Matrix4()
};
const waterUniforms = {
  ...U,
  uTime: T.time,
  uFogColor: { value: FOG },
  uFogDensity: { value: 0.0045 },
  uRefl: { value: reflection.rt.texture },
  uReflMatrix: { value: reflection.matrix },
  uWinPos: { value: new THREE.Vector3() },
  uLanPos: { value: new THREE.Vector3() },
  uFlicker: { value: 1 }
};

/* ------------------------------------------------------------------ */
/* Sea                                                                 */
/* ------------------------------------------------------------------ */
const WAVES = [ // dirX, dirZ, amplitude, wavelength, angular speed
  [0.80, 0.60, 0.150, 19.0, 0.72], [-0.34, 0.94, 0.080, 10.5, 0.98],
  [0.97, -0.24, 0.045, 6.4, 1.30], [-0.85, -0.52, 0.028, 4.2, 1.75]
];
const TAU = Math.PI * 2;
const sea = new THREE.Mesh((() => {
  const N = 200;
  const g = new THREE.PlaneGeometry(2, 2, N, N); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  const warp = v => Math.sign(v) * Math.pow(Math.abs(v), 2.2) * 600;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, warp(p.getX(i)), 0, warp(p.getZ(i)));
  return g;
})(), new THREE.ShaderMaterial({
  uniforms: waterUniforms,
  defines: { AUR_LITE: '', AUR_LAYERS: 2 },
  vertexShader: `uniform float uTime; uniform mat4 uReflMatrix; varying vec3 vW; varying vec2 vG; varying vec4 vRefl;
    void main(){
      vec3 p=position; float k,ph,h=0.0; vec2 g=vec2(0.0);
      ${WAVES.map(([dx, dz, A, L, w]) => `k=${(TAU / L).toFixed(5)}; ph=dot(vec2(${dx.toFixed(3)},${dz.toFixed(3)}),p.xz)*k-${w.toFixed(3)}*uTime;
      h+=${A.toFixed(4)}*sin(ph); g+=vec2(${dx.toFixed(3)},${dz.toFixed(3)})*(${A.toFixed(4)}*k*cos(ph));`).join('\n')}
      vRefl=uReflMatrix*vec4(p.x,0.0,p.z,1.0);
      p.y=h; vG=g; vW=p;
      gl_Position=projectionMatrix*viewMatrix*vec4(p,1.0);
    }`,
  fragmentShader: GLSL_NOISE + GLSL_SKY + `
    uniform float uTime,uFogDensity,uFlicker; uniform vec3 uFogColor,uWinPos,uLanPos;
    uniform sampler2D uRefl;
    varying vec3 vW; varying vec2 vG; varying vec4 vRefl;
    vec3 glint(vec3 R,vec3 lp,vec3 c){ vec3 L=lp-vW; float d=length(L); L/=d;
      return c*pow(max(dot(R,L),0.0),160.0)/(1.0+d*d*0.004); }
    vec2 ripple(vec2 p){ float e=0.12; float n=vnoise(p); return vec2(vnoise(p+vec2(e,0.))-n,vnoise(p+vec2(0.,e))-n)/e-0.5; }
    vec2 trains(vec2 p,float t,float dist){
      vec2 g=vec2(0.0); float angle=0.4,freq=0.85,amp=0.066,speed=1.3;
      for(int i=0;i<11;i++){
        vec2 d=vec2(sin(angle),cos(angle)); float x=dot(d,p)*freq+t*speed;
        float w=exp(sin(x)-1.0),slope=w*cos(x);
        g+=d*slope*freq*amp*(1.0-smoothstep(0.25,0.9,dist*freq*0.0105));
        p-=d*slope*amp*0.6; angle+=2.3999; freq*=1.22; amp*=0.787; speed*=1.085;
      }
      return g;
    }
    void main(){
      vec3 toCam=cameraPosition-vW; float dist=length(toCam); vec3 V=toCam/dist;
      vec2 p=vW.xz; float t=uTime;
      vec2 s=ripple(p*0.9+vec2(0.12,0.08)*t)*0.5+ripple(p*2.7+vec2(-0.2,0.3)*t)*0.3;
      float slick=smoothstep(0.30,0.68,vnoise(p*0.043+vec2(t*0.012,-t*0.008))*0.75+vnoise(p*0.17)*0.25);
      float rough=0.30*mix(0.40,1.0,slick)/(1.0+dist*0.011);
      vec2 swell=trains(p,t,dist);
      vec2 grad=vG+s*rough*0.35+swell*0.6*mix(0.45,1.0,slick);
      vec3 N=normalize(vec3(-grad.x,1.0,-grad.y));
      float ndv=clamp(dot(N,V),0.0,1.0);
      vec3 R=reflect(-V,N); R.y=abs(R.y);
      vec2 ruv=clamp(vRefl.xy/vRefl.w+vec2(N.x,N.z)*(0.55/(1.0+dist*0.045)),0.002,0.998);
      vec4 mirrored=texture2D(uRefl,ruv,clamp(dist*0.018-0.25,0.0,3.0));
      vec3 refl=skyColor(R)*(1.0-clamp(mirrored.a,0.0,1.0))+mirrored.rgb;
      float fres=clamp(0.035+0.965*pow(1.0-ndv,4.2),0.0,1.0);
      float lift=clamp(vW.y*2.2+0.4+(s.x+s.y)*0.55,0.0,1.0);
      vec3 body=mix(vec3(0.0016,0.0080,0.0175),vec3(0.0035,0.0360,0.0450),lift*(0.35+0.65*ndv));
      body+=uAurA*uAurora*uAurora*0.010*lift;
      vec3 col=mix(body,refl,fres);
      // moon road
      float md=max(dot(R,uMoonDir),0.0);
      float shine=mix(1500.0,260.0,smoothstep(10.0,110.0,dist));
      col+=vec3(1.0,0.90,0.72)*(pow(md,shine)*shine*0.0019+pow(md,170.0)*0.06);
      // wave crests catching the aurora
      col+=uAurA*uAurora*0.05*smoothstep(0.1,0.3,length(swell))*(1.0-smoothstep(20.0,120.0,dist));
      col+=glint(R,uWinPos,vec3(1.0,0.47,0.10))*1.7*uFlicker;
      col+=glint(R,uLanPos,vec3(1.0,0.55,0.14))*4.0*uFlicker;
      float f=1.0-exp(-uFogDensity*uFogDensity*dist*dist);
      f=max(f,smoothstep(300.0,700.0,dist));
      gl_FragColor=vec4(mix(col,uFogColor,f),1.0);
    }`
}));
sea.frustumCulled = false;
scene.add(sea);

/* ------------------------------------------------------------------ */
/* Lights                                                              */
/* ------------------------------------------------------------------ */
scene.add(new THREE.HemisphereLight(0x86a6e8, 0x53688c, 1.0));
const moon = new THREE.DirectionalLight(0xbccfff, 1.6);
moon.position.copy(U.uMoonDir.value).multiplyScalar(60);
scene.add(moon);
const snowFill = new THREE.DirectionalLight(0xb9c6e8, 0.5);
snowFill.position.set(12, 2.5, 18);
scene.add(snowFill);
const auroraLight = new THREE.DirectionalLight(0x4dffb0, 0.55);
auroraLight.position.set(5, 7, -10);
scene.add(auroraLight);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
function makeMirror(obj) { return obj; } // reflections are rendered by the planar pass now
function radialTexture(stops, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => gr.addColorStop(o, col));
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const glowTex = radialTexture([[0, 'rgba(255,200,120,1)'], [0.25, 'rgba(255,160,70,0.5)'], [1, 'rgba(255,120,40,0)']]);
function glowSprite(scale, color = 0xffffff, boost = 1.6) {
  const c = new THREE.Color(color).multiplyScalar(boost);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex, color: c, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false
  }));
  s.scale.set(scale, scale, 1);
  return s;
}

/* ------------------------------------------------------------------ */
/* Far mountains                                                       */
/* ------------------------------------------------------------------ */
function buildMountains() {
  const g = new THREE.Group();
  const seg = 300, W = 700;
  function ridge(z, hMul, color, seed) {
    const pos = [], idx = [], col = [];
    const top = new THREE.Color(color).multiplyScalar(2.2), bot = new THREE.Color(color).multiplyScalar(0.5);
    const noise1 = x => Math.sin(x * 0.021 + seed) * 0.5 + Math.sin(x * 0.057 + seed * 2.3) * 0.3 + Math.sin(x * 0.13 + seed * 5.1) * 0.15 + Math.sin(x * 0.31 + seed) * 0.05;
    for (let i = 0; i <= seg; i++) {
      const x = -W / 2 + (W * i) / seg;
      const h = Math.max(1.5, (0.5 + noise1(x)) * hMul * (0.4 + 0.6 * Math.abs(Math.sin(x * 0.009 + seed))));
      pos.push(x, h, z, x, -1, z); col.push(...top.toArray(), ...bot.toArray());
      if (i < seg) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    g.add(m);
  }
  ridge(-300, 90, 0x16314a, 1.0);
  ridge(-230, 55, 0x12304a, 4.0);
  ridge(-150, 30, 0x0e2a42, 7.0);
  return g;
}
const mountains = buildMountains();
scene.add(mountains);
makeMirror(mountains);

/* ------------------------------------------------------------------ */
/* Shore terrain                                                       */
/* ------------------------------------------------------------------ */
const terrainCenter = new THREE.Vector2(-9, -2);
const terrainRad = new THREE.Vector2(24, 13);
function terrainH(x, z) {
  const dx = (x - terrainCenter.x) / terrainRad.x;
  const dz = (z - terrainCenter.y) / terrainRad.y;
  const d = Math.sqrt(dx * dx + dz * dz);
  const n = Math.sin(x * 0.4) * 0.12 + Math.sin(z * 0.55 + x * 0.2) * 0.1 + Math.sin(x * 1.3 + z) * 0.03;
  const base = 3.2 * Math.pow(Math.max(0, 1 - d), 0.8);
  return base + n * Math.min(1, base) - 0.6 + (d > 1 ? -1 * (d - 1) : 0);
}
function buildTerrain() {
  const geo = new THREE.PlaneGeometry(60, 34, 150, 85);
  geo.rotateX(-Math.PI / 2);
  geo.translate(terrainCenter.x, 0, terrainCenter.y);
  const p = geo.attributes.position;
  const colors = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const h = terrainH(p.getX(i), p.getZ(i));
    p.setY(i, h);
    const t = THREE.MathUtils.clamp((h + 0.2) / 1.5, 0, 1);
    const c = new THREE.Color().lerpColors(new THREE.Color(0x1a2a3a), new THREE.Color(0xdbe9f7), t);
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
}
const terrain = buildTerrain();
scene.add(terrain);
makeMirror(terrain);

/* ------------------------------------------------------------------ */
/* Cabin + pines                                                       */
/* ------------------------------------------------------------------ */
function logTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  for (let y = 0; y < 128; y += 16) {
    g.fillStyle = y % 32 ? '#5a3a24' : '#6b4630';
    g.fillRect(0, y, 128, 16);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(0, y + 14, 128, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function buildCabin() {
  const g = new THREE.Group();
  const logs = logTexture(); logs.repeat.set(2, 1);
  const wall = new THREE.MeshLambertMaterial({ map: logs });
  const body = new THREE.Mesh(new THREE.BoxGeometry(5, 2.6, 4), wall);
  body.position.y = 1.3;
  g.add(body);

  const roofMat = new THREE.MeshLambertMaterial({ color: 0x2a1c16 });
  const snowMat = new THREE.MeshLambertMaterial({ color: 0xeaf4ff, emissive: 0x16222e });
  const slope = 0.62, rw = 3.4;
  for (const s of [-1, 1]) {
    const roof = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.18, rw), roofMat);
    roof.position.set(0, 3.2, s * 1.4);
    roof.rotation.x = s * slope;
    g.add(roof);
    const snow = new THREE.Mesh(new THREE.BoxGeometry(5.7, 0.28, rw + 0.1), snowMat);
    snow.position.set(0, 3.36, s * 1.42);
    snow.rotation.x = s * slope;
    g.add(snow);
  }
  // gables
  const gableShape = new THREE.Shape([new THREE.Vector2(-2, 0), new THREE.Vector2(2, 0), new THREE.Vector2(0, 1.95)]);
  for (const s of [-1, 1]) {
    const gab = new THREE.Mesh(new THREE.ShapeGeometry(gableShape), wall);
    gab.rotation.y = Math.PI / 2;
    gab.position.set(s * 2.51, 2.6, 0);
    if (s < 0) gab.rotation.y = -Math.PI / 2;
    g.add(gab);
  }
  // chimney
  const chim = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.2, 0.7), new THREE.MeshLambertMaterial({ color: 0x4a403c }));
  chim.position.set(1.4, 3.9, -0.4);
  g.add(chim);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.15, 0.85), snowMat);
  cap.position.set(1.4, 5.05, -0.4);
  g.add(cap);

  // door + windows (emissive warm)
  const warm = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffb04a).multiplyScalar(2.6) });
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.7, 0.1), new THREE.MeshLambertMaterial({ color: 0x2a1a12 }));
  door.position.set(-1.2, 0.85, 2.03);
  g.add(door);
  for (const x of [0.9, 2.0]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), warm);
    w.position.set(x * 0.8 + 0.2, 1.5, 2.02);
    g.add(w);
    const gl = glowSprite(3.2);
    gl.position.set(x * 0.8 + 0.2, 1.5, 2.4);
    g.add(gl);
  }
  const side = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), warm);
  side.position.set(2.51, 1.5, 0.3); side.rotation.y = Math.PI / 2;
  g.add(side);
  const L = new THREE.PointLight(0xff9a40, 18, 14, 1.6);
  L.position.set(0, 1.6, 3.2);
  g.add(L);

  // porch snow mound
  const mound = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), snowMat);
  mound.scale.set(3.6, 0.35, 2.6);
  mound.position.set(0, 0, 0);
  g.add(mound);
  return g;
}
const cabin = new THREE.Group();
const cabinBody = buildCabin();
cabin.add(cabinBody);
cabin.position.set(-7.5, terrainH(-7.5, -3) - 0.05, -3);
cabin.rotation.y = 0.35;
scene.add(cabin);
makeMirror(cabin);

function buildPine(h) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, h * 0.2, 6), new THREE.MeshLambertMaterial({ color: 0x2b1b12 }));
  trunk.position.y = h * 0.1;
  g.add(trunk);
  const green = new THREE.MeshLambertMaterial({ color: 0x0f2a24 });
  const snow = new THREE.MeshLambertMaterial({ color: 0xcfe2f5, emissive: 0x0d1822 });
  for (let i = 0; i < 4; i++) {
    const r = (1 - i * 0.2) * h * 0.28, ch = h * 0.32;
    const y = h * 0.2 + i * h * 0.19;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, ch, 8), green);
    cone.position.y = y + ch / 2;
    g.add(cone);
    const sc = new THREE.Mesh(new THREE.ConeGeometry(r * 0.78, ch * 0.5, 8), snow);
    sc.position.y = y + ch * 0.72;
    g.add(sc);
  }
  return g;
}
const pines = new THREE.Group();
const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
const pinePts = [[-17, 0], [-19, 3], [-15, -2], [-21, -1], [-6.5, -2.5], [-14, 5.5], [-23, 4], [-4.5, 0.5], [-18, 6.5], [-8, 5.5]];
pinePts.forEach(([x0, z0]) => {
  const x = x0 + 4, z = z0 - 4;
  const h = 3 + rnd() * 3;
  const p = buildPine(h);
  p.position.set(x, terrainH(x, z) - 0.1, z);
  pines.add(p);
});
scene.add(pines);
makeMirror(pines);

/* ------------------------------------------------------------------ */
/* Chimney smoke                                                       */
/* ------------------------------------------------------------------ */
const smokeTex = radialTexture([[0, 'rgba(255,255,255,0.9)'], [0.4, 'rgba(235,245,255,0.45)'], [1, 'rgba(220,235,255,0)']]);
const smoke = [];
const smokeOrigin = new THREE.Vector3(1.4, 5.15, -0.4);
cabinBody.updateMatrixWorld(true);
cabin.updateMatrixWorld(true);
const smokeWorldOrigin = cabin.localToWorld(smokeOrigin.clone());
for (let i = 0; i < 46; i++) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: smokeTex, color: 0xdbe8f5, transparent: true, depthWrite: false, opacity: 0, fog: false
  }));
  s.userData = { age: (i / 46) * 9, life: 9, seed: Math.random() * 10 };
  scene.add(s);
  smoke.push(s);
}
function updateSmoke(dt, t) {
  for (const s of smoke) {
    const u = s.userData;
    u.age += dt;
    if (u.age > u.life) { u.age -= u.life; u.seed = Math.random() * 10; }
    const k = u.age / u.life;
    const wind = 1.4;
    s.position.set(
      smokeWorldOrigin.x + k * k * 7 * wind + Math.sin(t * 0.7 + u.seed + k * 6) * 0.3 * k * 3,
      smokeWorldOrigin.y + k * 9 - k * k * 2,
      smokeWorldOrigin.z + Math.sin(u.seed + k * 3) * 0.8 * k
    );
    const sc = 0.4 + k * 2.6;
    s.scale.set(sc, sc, 1);
    s.material.opacity = Math.sin(Math.min(k * 4, 1) * Math.PI / 2) * (1 - k) * 0.4;
  }
}

/* ------------------------------------------------------------------ */
/* Lightship (swaying)                                                 */
/* ------------------------------------------------------------------ */
function buildShip() {
  const g = new THREE.Group();
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-4, 0.9);
  hullShape.lineTo(-3.4, -0.8);
  hullShape.lineTo(3.2, -0.8);
  hullShape.lineTo(4.6, 0.9);
  hullShape.lineTo(-4, 0.9);
  const hull = new THREE.Mesh(
    new THREE.ExtrudeGeometry(hullShape, { depth: 2.2, bevelEnabled: false }),
    new THREE.MeshLambertMaterial({ color: 0x8a1c1c })
  );
  hull.position.z = -1.1;
  g.add(hull);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.25, 2.25), new THREE.MeshLambertMaterial({ color: 0xe8e0d0 }));
  stripe.position.set(0.3, 0.75, 0);
  g.add(stripe);
  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.2, 1.6), new THREE.MeshLambertMaterial({ color: 0xd8d2c4 }));
  cab.position.set(-0.8, 1.6, 0);
  g.add(cab);
  const win = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.3, 1.65), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffc060).multiplyScalar(2.2) }));
  win.position.set(-0.8, 1.75, 0);
  g.add(win);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 6, 6), new THREE.MeshLambertMaterial({ color: 0x777777 }));
  mast.position.set(1.2, 3.8, 0);
  g.add(mast);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe2a0).multiplyScalar(3) }));
  lamp.position.set(1.2, 7.0, 0);
  g.add(lamp);
  const glow = glowSprite(4.5, 0xffffff, 1.2);
  glow.position.copy(lamp.position);
  g.add(glow);
  const glow2 = glowSprite(4, 0xffd080);
  glow2.position.set(-0.8, 1.7, 1.0);
  g.add(glow2);
  return g;
}
const ship = new THREE.Group();
const shipModel = buildShip();
ship.add(shipModel);
ship.scale.setScalar(1.6);
ship.position.set(16, 0, -52);
ship.rotation.y = 0.3;
scene.add(ship);
// mirror clone follows ship transform every frame
const shipMirror = makeMirror(ship);

/* ------------------------------------------------------------------ */
/* Seagulls                                                            */
/* ------------------------------------------------------------------ */
function wingGeo(side) {
  const geo = new THREE.BufferGeometry();
  const v = [
    0, 0, 0.25, 0, 0, -0.25, side * 0.9, 0.1, -0.05,
    side * 0.9, 0.1, -0.05, side * 1.8, 0.0, -0.35, side * 0.9, 0.1, 0.12
  ];
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  geo.computeVertexNormals();
  return geo;
}
const gullMat = new THREE.MeshLambertMaterial({ color: 0xf2f6ff, side: THREE.DoubleSide, emissive: 0x1c2630 });
function buildGull() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), gullMat);
  body.scale.set(0.8, 0.7, 2);
  g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), gullMat);
  head.position.set(0, 0.05, -0.45);
  g.add(head);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.2, 6), new THREE.MeshLambertMaterial({ color: 0xe8a33a }));
  beak.rotation.x = -Math.PI / 2;
  beak.position.set(0, 0.03, -0.62);
  g.add(beak);
  const wl = new THREE.Group(), wr = new THREE.Group();
  wl.add(new THREE.Mesh(wingGeo(-1), gullMat));
  wr.add(new THREE.Mesh(wingGeo(1), gullMat));
  wl.position.set(-0.05, 0.05, 0);
  wr.position.set(0.05, 0.05, 0);
  g.add(wl, wr);
  g.userData = { wl, wr };
  return g;
}
const gulls = [];
for (let i = 0; i < 6; i++) {
  const g = buildGull();
  g.scale.setScalar(1.3 + Math.random() * 0.5);
  g.userData.orbit = {
    cx: -4 + Math.random() * 10, cz: -12 - Math.random() * 14,
    r: 8 + Math.random() * 14, rz: 5 + Math.random() * 8,
    y: 7 + Math.random() * 7, sp: (0.12 + Math.random() * 0.1) * (i % 2 ? 1 : -1),
    ph: Math.random() * 6.28, flap: 5 + Math.random() * 3, bob: Math.random() * 6
  };
  scene.add(g);
  gulls.push(g);
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3();
function updateGulls(t) {
  for (const g of gulls) {
    const o = g.userData.orbit;
    const pos = (tt) => _a.set(
      o.cx + Math.cos(o.ph + tt * o.sp) * o.r,
      o.y + Math.sin(tt * 0.5 + o.bob) * 1.2,
      o.cz + Math.sin(o.ph + tt * o.sp) * o.rz
    );
    g.position.copy(pos(t));
    _b.copy(pos(t + 0.3));
    g.lookAt(_b.x, _b.y, _b.z);
    g.rotateZ(-Math.sign(o.sp) * 0.35 * 1);
    const f = Math.sin(t * o.flap + o.bob) * 0.55 + Math.sin(t * 0.7 + o.bob) * 0.1;
    g.userData.wl.rotation.z = -f;
    g.userData.wr.rotation.z = f;
  }
}

/* ------------------------------------------------------------------ */
/* Falling snow                                                        */
/* ------------------------------------------------------------------ */
const snowN = 700;
const snowGeo = new THREE.BufferGeometry();
const snowPos = new Float32Array(snowN * 3);
for (let i = 0; i < snowN; i++) {
  snowPos[i * 3] = (Math.random() - 0.5) * 60;
  snowPos[i * 3 + 1] = Math.random() * 25;
  snowPos[i * 3 + 2] = Math.random() * -40 + 20;
}
snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
const snowPts = new THREE.Points(snowGeo, new THREE.PointsMaterial({
  size: 0.12, map: smokeTex, transparent: true, opacity: 0.8, depthWrite: false, color: 0xeaf4ff
}));
scene.add(snowPts);
function updateSnow(dt, t) {
  const p = snowGeo.attributes.position;
  for (let i = 0; i < snowN; i++) {
    let y = p.getY(i) - dt * (0.6 + (i % 5) * 0.12);
    let x = p.getX(i) + Math.sin(t + i) * dt * 0.3 + dt * 0.4;
    if (y < 0) y = 25;
    if (x > 30) x = -30;
    p.setXYZ(i, x, y, p.getZ(i));
  }
  p.needsUpdate = true;
}

/* ------------------------------------------------------------------ */
/* Post-processing: bloom + grade                                      */
/* ------------------------------------------------------------------ */
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.42, 0.55, 0.95);
composer.addPass(bloom);
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: GLSL_NOISE + `uniform sampler2D tDiffuse; uniform vec2 uRes; varying vec2 vUv;
    vec3 srgb(vec3 c){ return mix(1.055*pow(c,vec3(1.0/2.4))-0.055,c*12.92,step(c,vec3(0.0031308))); }
    void main(){
      vec3 c=max(texture2D(tDiffuse,vUv).rgb,0.0);
      vec3 over=max(c-0.72,0.0);
      c=min(c,vec3(0.72))+0.28*(1.0-exp(-over/0.34));
      c=srgb(c);
      c=mix(c,c*c*(3.0-2.0*c),0.20);
      c+=vec3(0.010,0.012,0.032)*(1.0-c)*(1.0-c);
      float v=smoothstep(0.95,0.30,length((vUv-0.5)*vec2(1.0,0.92)));
      c*=mix(0.74,1.0,v);
      float grain=vnoise(vUv*uRes*0.62)*0.65+vnoise(vUv*uRes*0.17)*0.35-0.5;
      c+=grain*0.015;
      gl_FragColor=vec4(c,1.0);
    }`
}));
const gradePass = composer.passes[2];

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  composer.setPixelRatio(PR);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  gradePass.uniforms.uRes.value.set(w * PR, h * PR);
  camera.aspect = w / h;
  camera.fov = camera.aspect < 0.8 ? 66 : camera.aspect < 1.2 ? 58 : 50;
  camera.updateProjectionMatrix();
  reflection.rt.setSize(Math.max(2, Math.floor(w * PR * 0.5)), Math.max(2, Math.floor(h * PR * 0.5)));
}
addEventListener('resize', resize);
resize();

/* ------------------------------------------------------------------ */
/* Reflection pass (oblique near-plane clip on the waterline)          */
/* ------------------------------------------------------------------ */
const mirrorPlane = new THREE.Plane(), clipPlane = new THREE.Vector4(), corner = new THREE.Vector4();
const turned = new THREE.Matrix4(), lookPoint = new THREE.Vector3(), clearWas = new THREE.Color();
function renderReflection() {
  const cam = reflection.cam;
  camera.updateMatrixWorld();
  turned.extractRotation(camera.matrixWorld);
  lookPoint.set(0, 0, -1).applyMatrix4(turned).add(camera.position); lookPoint.y *= -1;
  cam.position.copy(camera.position); cam.position.y *= -1;
  cam.up.set(0, 1, 0).applyMatrix4(turned); cam.up.y *= -1;
  cam.lookAt(lookPoint); cam.far = camera.far; cam.updateMatrixWorld();
  cam.projectionMatrix.copy(camera.projectionMatrix);
  reflection.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
    .multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  mirrorPlane.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(cam.matrixWorldInverse);
  clipPlane.set(mirrorPlane.normal.x, mirrorPlane.normal.y, mirrorPlane.normal.z, mirrorPlane.constant);
  const e = cam.projectionMatrix.elements;
  corner.set((Math.sign(clipPlane.x) + e[8]) / e[0], (Math.sign(clipPlane.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
  clipPlane.multiplyScalar(2 / clipPlane.dot(corner));
  e[2] = clipPlane.x; e[6] = clipPlane.y; e[10] = clipPlane.z + 1 - 0.003; e[14] = clipPlane.w;
  const skip = [sea, sky, stars, snowPts];
  const was = skip.map(o => o.visible); skip.forEach(o => o.visible = false);
  renderer.getClearColor(clearWas); const alphaWas = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(reflection.rt); renderer.clear(); renderer.render(scene, cam);
  renderer.setRenderTarget(null); renderer.setClearColor(clearWas, alphaWas);
  skip.forEach((o, i) => o.visible = was[i]);
}

/* ------------------------------------------------------------------ */
/* Loop                                                                */
/* ------------------------------------------------------------------ */
const clock = new THREE.Clock();
const _tgt = new THREE.Vector3(), _w = new THREE.Vector3();
const lampLocal = new THREE.Vector3(1.2, 7.0, 0);
const winLocal = new THREE.Vector3(1.4, 1.5, 2.4);
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  T.time.value = t;
  U.uAurTime.value = t * 0.55;

  rig.yaw += (rig.ty - rig.yaw) * 0.06;
  rig.pitch += (rig.tp - rig.pitch) * 0.06;
  rig.dist += (rig.td - rig.dist) * 0.06;
  const yaw = rig.yaw + mouse.x * 0.05 + Math.sin(t * 0.12) * 0.04;
  const d = 19 + rig.dist;
  const cy = 3.0 + rig.pitch * 6 + Math.sin(t * 0.3) * 0.06;
  camera.position.set(2 + Math.sin(yaw) * d * 0.9, cy, Math.cos(yaw) * d);
  _tgt.set(-1 + Math.sin(yaw) * -10, 6.5 - mouse.y * 1.0 - rig.pitch * 8, -40);
  camera.lookAt(_tgt);
  sky.position.copy(camera.position);
  stars.position.copy(camera.position);

  // ship sway
  ship.position.y = Math.sin(t * 0.9) * 0.35 - 0.2;
  ship.rotation.z = Math.sin(t * 0.8) * 0.06;
  ship.rotation.x = Math.sin(t * 0.6 + 1.0) * 0.035;
  ship.updateMatrixWorld(true);
  waterUniforms.uLanPos.value.copy(lampLocal).applyMatrix4(ship.matrixWorld);
  waterUniforms.uWinPos.value.copy(winLocal).applyMatrix4(cabin.matrixWorld);
  waterUniforms.uFlicker.value = 0.92 + Math.sin(t * 7.3) * 0.04 + Math.sin(t * 13.1) * 0.03;

  updateSmoke(dt, t);
  updateGulls(t);
  updateSnow(dt, t);

  renderReflection();
  composer.render();
  requestAnimationFrame(frame);
}
frame();
