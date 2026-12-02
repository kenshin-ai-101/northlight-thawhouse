/**
 * [INPUT]: 依赖 three 与 toCreasedNormals，依赖 core/math.js 的噪声/随机，依赖 render/materials.js 的 M.ice(以实例化方式使用)与 M.berg，
 *          依赖 ./sea.js 的 waveHeight/BERG_SLOTS，依赖 ./skerry.js 的 shoreRadius/slabGeometry，依赖 core/state.js 的 climate.thaw/wind
 * [OUTPUT]: 对外提供 createIce(scene, bergSlots, keepClear) → { update(dt, t) }；keepClear 是 [{x,z,r}] 禁漂区
 * [POS]: world 的远景与中景层次：一圈冰山撑起地平线的轮廓（尺寸按米、比例对齐参考站，并把水下光晕登记到海面槽位）——脊状噪声出嶙峋棱、竖向冲沟、水平台阶兜雪，
 *        桌状型侧壁直立成崖；上百块碎冰(两组 InstancedMesh，形状借 skerry.slabGeometry 的平顶陡壁冰板)随长涌轻摇、随风绕岛漂；
 *        吃水深浅写在顶点色里，水线湿痕交给材质的世界高度；回暖时按 climate.thaw 化小
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { valueNoise3, smoothstep, lerp, createRng, TAU } from '../core/math.js';
import { M } from '../render/materials.js';
import { waveHeight, BERG_SLOTS } from './sea.js';
import { shoreRadius, slabGeometry } from './skerry.js';
import { climate } from '../core/state.js';

/* ------------------------------------------------------------------ */
/* 冰山：噪声捏的球，再刻出参考版的竖向冲沟、水平台阶与波蚀腰线   */
/* （台阶是给积雪落脚的：雪只停在朝上的面上，于是冰山身上挂满雪痕）     */
/* 尖塔型：宽基座上一座主峰 + 两三座副峰(高度场锥面取最大)；桌状型侧壁直立成崖、顶面削平                    */
/* ------------------------------------------------------------------ */
const ridge = (x, y, z) => 1 - Math.abs(valueNoise3(x, y, z) * 2 - 1);
const terrace = (y, step, k) => {
  const f = ((y / step) % 1 + 1) % 1;
  return lerp(y, (Math.floor(y / step) + smoothstep(0.55, 1, f)) * step, k);
};
function bergGeometry(seed, type) {
  // Build the cliff as a dense radial wall with a separately sampled crown.
  // This avoids stretched icosphere triangles at the waterline and gives the
  // reference's wave-cut notch a continuous, readable profile.
  const nA = 192, nW = 44, nT = 44, rows = nW + nT + 1;
  const n2 = (x, z) => valueNoise3(x + seed * 13.7, seed * 5.1, z);
  const fbm = (x, z) => n2(x, z) * 0.56 + n2(x * 2.15, z * 2.15) * 0.29 + n2(x * 4.7, z * 4.7) * 0.15;
  const ridge = (x, z) => 1 - Math.abs(fbm(x, z) * 2 - 1);
  const rng = createRng(Math.floor(seed * 977) + 11);
  const peaks = Array.from({length:4}, (_,i) => ({x:i ? (rng()-.5)*1.25 : (rng()-.5)*.3, z:(rng()-.5)*.8, a:i ? .32+rng()*.42 : 1, s:i ? .28+rng()*.3 : .7}));
  const heightAt = (x,z) => {
    if (type === 'table') return .68 + smoothstep(.46,.54,fbm(x*1.5+4,z*1.5))*.17 + .12*fbm(x*1.2,z*1.2) + .07*ridge(x*4.2,z*4.2)**3;
    if (type === 'spire') {
      let h=.17+.12*fbm(x*2.2,z*2.2);
      for (const q of peaks) { const d=Math.hypot((x-q.x)*(1+.5*(n2(x*3,z*3)-.5)),z-q.z)/q.s; if(d<1) h=Math.max(h,q.a*(1-d)**1.3+.15); }
      return h*(.70+.52*ridge(x*3.1,z*3.1)**1.6);
    }
    if (type === 'wedge') return lerp(.12,.96,smoothstep(-.8,.85,x+.35*(fbm(x*2,z*2)-.5)))*(.8+.32*ridge(x*3.3,z*3.3));
    const l=Math.max(0,1-Math.hypot((x+.46)/.52,z/.78)), r=Math.max(0,1-Math.hypot((x-.5)/.42,z/.72));
    return (.06+l**.5*.98+r**.62*.74)*(.76+.44*ridge(x*3.4,z*3.4));
  };
  const pos=[], col=[], idx=[];
  for(let i=0;i<=nA;i++) {
    const a=i/nA*TAU, c=Math.cos(a), s=Math.sin(a), foot=.62+.62*fbm(c*1.7+3,s*1.7+3);
    const rim=heightAt(s*foot*.94,c*foot*.94), phase=fbm(c*2.6,s*2.6)*13; let top=foot;
    for(let j=0;j<=nW;j++) {
      const t=j/nW, y=lerp(-.08,rim,t), flute=fbm(c*3.5+21,s*3.5);
      const groove=(Math.abs(Math.sin(a*13+phase+t*.9))**.35-.76)*smoothstep(.34,.62,flute);
      const fine=Math.abs(Math.sin(a*37+phase*2.1-t*1.7))**.5-.68;
      const buttress=fbm(c*4.4+7,s*4.4+t*1.4)-.5, ledge=fbm(c*6+t*5.5,s*6-t*4)-.5;
      const step=smoothstep(.38,.44,t+(fbm(c*3,s*3)-.5)*.5)*.06;
      const notch=Math.exp(-(((y*12-.5)/.5)**2));
      const rad=foot*(1+groove*.11*Math.sin(Math.PI*Math.min(1,t*1.12))+fine*.035+buttress*.24+ledge*.08-step-notch*.09+(1-t)**2*.08-t**3*.04);
      if(j===nW) top=rad;
      pos.push(s*rad,y,c*rad);
    }
    for(let k=1;k<=nT;k++) { const rho=1-k/nT*.995, x=s*top*rho,z=c*top*rho; pos.push(x,lerp(heightAt(x,z),rim,smoothstep(.8,1,rho)),z); }
  }
  for(let i=0;i<nA;i++) for(let j=0;j<rows-1;j++) { const q=i*rows+j,n=q+rows; idx.push(q,n,q+1,q+1,n,n+1); }
  for(let i=0;i<pos.length;i+=3) { const x=pos[i],y=pos[i+1],z=pos[i+2], k=smoothstep(-.5,.55,y), v=.93+.14*valueNoise3(x*.2,y*.3,z*.2); col.push(lerp(.62,1.04,k)*v,lerp(.86,1.05,k)*v,lerp(.97,1.06,k)*v); }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); g.setAttribute('color',new THREE.Float32BufferAttribute(col,3)); g.setIndex(idx); g.computeVertexNormals();
  return toCreasedNormals(g,.7);
}

/* ------------------------------------------------------------------ */
/* 碎冰：与岸冰同一种冰板(skerry.slabGeometry)——平顶、陡壁、水下发青   */
/* ------------------------------------------------------------------ */
const soundNormals = g => {                                        // 退化三角形的零法线朝上兜底
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) if (Math.abs(n.getX(i)) + Math.abs(n.getY(i)) + Math.abs(n.getZ(i)) < 0.1) n.setXYZ(i, 0, 1, 0);
  return g;
};
const chunkGeometry = seed => soundNormals(slabGeometry(seed, { sides: 8 + (seed % 4), jag: 0.34, depth: 0.42 }));

/* 碎冰场：两组实例（两种形状打散重复），绕岛随风缓漂，靠岸被推开，绕开栈桥与小船 */
function createDrift(group, rng, keepClear) {
  const dummy = new THREE.Object3D();
  const fields = [70, 48].map((count, v) => {
    const mesh = new THREE.InstancedMesh(chunkGeometry(3 + v * 9), M.ice, count);
    mesh.frustumCulled = false; mesh.receiveShadow = true;
    group.add(mesh);
    const items = Array.from({ length: count }, () => {
      const a = rng() * TAU, r = shoreRadius(a) + 1.8 + Math.pow(rng(), 1.4) * 44, big = rng() < 0.08;
      return {
        a, r, s: big ? rng.range(0.9, 1.7) : rng.range(0.12, 0.62), yaw: rng() * TAU, spin: rng.range(-0.05, 0.05),
        speed: rng.range(0.6, 1.4), phase: rng() * TAU, squash: rng.range(0.75, 1.3)
      };
    });
    return { mesh, items };
  });

  return (dt, t) => {
    const melt = 1 - 0.55 * climate.thaw;                          // 回暖：碎冰化小、吃水变浅
    for (const { mesh, items } of fields) {
      items.forEach((c, i) => {
        c.a += (0.004 + 0.012 * climate.wind) * c.speed * dt * 12 / Math.max(c.r, 6);   // 近岸转得快一点，像被潮流裹着
        c.yaw += c.spin * dt;
        let x = Math.sin(c.a) * c.r, z = Math.cos(c.a) * c.r;
        const keep = shoreRadius(c.a) + c.s * 1.5 + 1.2;
        if (c.r < keep) c.r += (keep - c.r) * Math.min(1, dt * 1.4);
        for (const o of keepClear) {                               // 让开栈桥与系泊的小船
          const dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz), reach = o.r + c.s;
          if (d < reach) { x += dx / (d || 1) * (reach - d); z += dz / (d || 1) * (reach - d); c.a = Math.atan2(x, z); c.r = Math.hypot(x, z); }
        }
        const s = c.s * melt;
        dummy.position.set(x, waveHeight(x, z, t) + 0.01, z);
        dummy.rotation.set(Math.sin(t * 0.8 + c.phase) * 0.07, c.yaw, Math.cos(t * 0.66 + c.phase) * 0.07);
        dummy.scale.set(s * c.squash, c.s * (0.7 + 0.3 * melt), s / c.squash);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
}

/* 尺寸以米计，分布对齐参考站：距岛 58–176m、出水 5–21m，高/距 ≈ 0.09–0.13。
 * 冰山是"远处的山"，不是"岛边的塔"——比这更近更高，岛上的木屋就会被衬成玩具 */
const BERGS = [ // 方位角, 距离, 宽, 出水高, 深, 类型
  [-0.55,  92, 25, 11.5, 16, 'spire'], [-0.25, 176, 36, 21, 22, 'spire'], [0.18, 128, 44, 11, 26, 'table'],
  [0.62,  118, 25, 15,   18, 'spire'], [1.05,  102, 23, 10, 15, 'table'], [-1.0, 136, 38, 10, 24, 'table'],
  [-1.45,  86, 16,  8,   12, 'spire'], [1.5,    80, 19, 8.5, 14, 'spire'], [2.6, 146, 50, 11, 30, 'table'],
  [-2.4,   58, 12,  5.2,  9, 'table']
];

export function createIce(scene, bergSlots, keepClear = []) {
  const rng = createRng(2203);
  const group = new THREE.Group();
  scene.add(group);

  BERGS.slice(0, BERG_SLOTS).forEach(([az, dist, width, height, depth, type], i) => {
    const a = az + Math.PI;                                       // 默认机位朝 -z 看，冰山排在岛后方
    const geo = bergGeometry(i * 7.31, type);
    geo.computeBoundingBox();
    const bb = geo.boundingBox;                                   // 噪声捏出的形状大小不定：先量，再按米数缩放
    const sx = width / (bb.max.x - bb.min.x), sz = depth / (bb.max.z - bb.min.z), sy = height / bb.max.y;
    const mesh = new THREE.Mesh(geo, M.berg);
    mesh.scale.set(sx, sy, sz);
    mesh.position.set(Math.sin(a) * dist, -0.15, Math.cos(a) * dist);
    mesh.rotation.y = rng() * TAU;
    mesh.castShadow = false; mesh.receiveShadow = false;
    group.add(mesh);
    const reach = (width + depth) * 0.29;                         // 水下光晕半径：与参考站同式
    bergSlots[i].set(mesh.position.x, mesh.position.z, reach, reach);
  });

  const drift = createDrift(group, rng, keepClear);

  return { update: drift };
}
