/**
 * [INPUT]: 依赖 three，依赖 three/addons 的 mergeGeometries，依赖 core/math.js 的 createRng
 * [OUTPUT]: 对外提供 Kit 类（box/cyl/ball/rod/beam/add → build 合并成每材质一个 Mesh；add 传 color:null 保留零件自带顶点色）、shade(hex, jitter)、projectUV(g, density)(interior 复用同一套木纹投影)
 * [POS]: world 的建模工具。几百个零件按材质合并成寥寥几个 draw call；照片材质的 UV 在合并前按零件自身的长轴投影，
 *        木纹因此永远顺着木料走，每块料还从贴图不同位置起笔
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../core/math.js';

const rng = createRng(4127);
const V3 = THREE.Vector3;

/** 颜色微抖：同一种料，每块都不完全一样 */
export const shade = (hex, jitter = 0) => new THREE.Color(hex).multiplyScalar(1 + (rng() * 2 - 1) * jitter);

/* ------------------------------------------------------------------ */
/* 盒式投影：每个三角形取主法线轴，剩下两轴里长轴做 u                    */
/* ------------------------------------------------------------------ */
export function projectUV(g, density) {
  g.computeBoundingBox();
  const size = g.boundingBox.getSize(new V3()).toArray();
  const longAxis = size.indexOf(Math.max(...size));
  const p = g.attributes.position.array, n = g.attributes.position.count;
  const uv = new Float32Array(n * 2), ou = rng(), ov = rng();
  const a = new V3(), b = new V3(), c = new V3();
  for (let i = 0; i < n; i += 3) {
    a.fromArray(p, i * 3); b.fromArray(p, i * 3 + 3); c.fromArray(p, i * 3 + 6);
    const nrm = b.sub(a).cross(c.sub(a));
    const mags = [Math.abs(nrm.x), Math.abs(nrm.y), Math.abs(nrm.z)];
    const face = mags.indexOf(Math.max(...mags));
    let [u, v] = [0, 1, 2].filter(k => k !== face);
    if (v === longAxis) [u, v] = [v, u];
    for (let j = 0; j < 3; j++) {
      uv[(i + j) * 2] = p[(i + j) * 3 + u] * density + ou;
      uv[(i + j) * 2 + 1] = p[(i + j) * 3 + v] * density + ov;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

export class Kit {
  constructor() { this.bins = new Map(); }

  /** 万能入口：geometry 会被克隆、投 UV、上色、变换后放进对应材质的桶 */
  add(material, geometry, { p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], q = null, color = 0xffffff } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    const density = material.userData.uvDensity;
    if (density) projectUV(g, density);
    const keep = color === null && g.attributes.color;           // color: null → 保留零件自带的逐顶点配色（如羽毛分区）
    for (const key of Object.keys(g.attributes)) {
      if (!['position', 'normal'].includes(key) && !(density && key === 'uv') && !(keep && key === 'color')) g.deleteAttribute(key);
    }
    const quat = q || new THREE.Quaternion().setFromEuler(new THREE.Euler(...r));
    g.applyMatrix4(new THREE.Matrix4().compose(new V3(...p), quat, new V3(...s)));
    if (!keep) {
      const col = color?.isColor ? color : new THREE.Color(color ?? 0xffffff);
      const count = g.attributes.position.count, rgb = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) rgb.set([col.r, col.g, col.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    }
    g.clearGroups();
    if (!this.bins.has(material)) this.bins.set(material, []);
    this.bins.get(material).push(g);
    return this;
  }

  box(material, [w, h, d], p, color, r) { return this.add(material, new THREE.BoxGeometry(w, h, d), { p, r, color }); }
  cyl(material, [rTop, rBottom, h, seg = 16], p, color, r) {
    return this.add(material, new THREE.CylinderGeometry(rTop, rBottom, h, seg), { p, r, color });
  }
  ball(material, radius, p, color, s, seg = 12) {
    return this.add(material, new THREE.SphereGeometry(radius, seg, Math.max(6, seg - 4)), { p, s, color });
  }

  /** 两点之间放一段：圆杆或方料 */
  between(material, makeGeo, a, b, color) {
    const A = new V3(...a), B = new V3(...b), d = B.clone().sub(A), len = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), d.normalize());
    return this.add(material, makeGeo(len), { p: A.add(B).multiplyScalar(0.5).toArray(), q, color });
  }
  rod(material, a, b, radius, color, seg = 8) { return this.between(material, l => new THREE.CylinderGeometry(radius, radius, l, seg), a, b, color); }
  beam(material, a, b, [w, d], color) { return this.between(material, l => new THREE.BoxGeometry(w, l, d), a, b, color); }

  build(parent, { cast = true, receive = true } = {}) {
    const meshes = [];
    for (const [material, list] of this.bins) {
      const mesh = new THREE.Mesh(mergeGeometries(list), material);
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      parent.add(mesh);
      meshes.push(mesh);
    }
    return meshes;
  }
}
