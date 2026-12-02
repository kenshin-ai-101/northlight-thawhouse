/**
 * [INPUT]: 依赖 three，依赖 ./kit.js、./skerry.js 的 SITES/heightAt，依赖 render/materials.js 的 M，依赖 ./lamps.js 的灯具零件，
 *          依赖 ./cabin.js 的北极原木小屋与站点调色板 PALETTE，依赖 render/renderer.js 的 noReflect，依赖 core/state.js 的 U
 * [OUTPUT]: 对外提供 createStation(scene) → { update(t, eye), smokeOrigin: Vector3, mooring: {position, yaw}, focus: {lighthouse, cottage},
 *          windows: [{ mesh, center, normal }] 可点击推近的小屋窗, jetty: 甲板行走参数, solids: 行走碰撞体, ridge: [A, B] 屋脊两端(世界) }
 * [POS]: world 的主角——灯塔站：白塔红带(花岗岩基座/挑檐托架/1m 栏杆回廊/十面玻璃灯室，门朝小屋) + 旋转光束，守塔人原木小屋(cabin.js 建模，此处只落位)，伸进海里的木栈桥。
 *        灯塔和窗户是暖色光源，并把位置写进 U.glints 让海面拖出暖光
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { WARM, emissive, glow } from './lamps.js';
import { buildCabin, PALETTE } from './cabin.js';
import { SITES, heightAt } from './skerry.js';
import { M } from '../render/materials.js';
import { noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { TAU, lerp, smoothstep } from '../core/math.js';

/* 白灰塔身 + 与小屋同一套法伦红/奶白/门绿：站上两栋房子是同一个人刷的漆 */
const COLORS = {
  whitewash: 0xe6e3da, granite: 0xa29d95,
  red: PALETTE.falu, trim: PALETTE.cream, door: PALETTE.door, iron: PALETTE.iron
};

/* ================================================================== */
/* 灯塔：以小屋门高(1.82m)为人体尺度                                    */
/*   花岗岩八角基座 → 收分圆塔(上 1/3 一道红带) → 挑出的檐口与托架 →      */
/*   带 1m 栏杆的回廊 → 红色矮墙 + 十面玻璃灯室 + 红穹顶与通风球          */
/* ================================================================== */
const TOWER = { base: 0.32, h: 9.2, r0: 1.6, r1: 1.1, plinth: 2.15 };
const towerR = y => lerp(TOWER.r0, TOWER.r1, y / TOWER.h);           // y：从塔身底算起

function buildLighthouse(group) {
  const kit = new Kit(), { base: B, h: H, r1, plinth } = TOWER;
  // 塔面坐标 → group：y 高度、a 方位、out 离墙面外偏、t 沿切向偏
  const onWall = (y, a, out, t = 0) => [Math.sin(a) * (towerR(y) + out) + Math.cos(a) * t, B + y, Math.cos(a) * (towerR(y) + out) - Math.sin(a) * t];

  // 基座：花岗岩八角台 + 压顶石，正门前三级台阶
  kit.cyl(M.plaster, [plinth - 0.1, plinth, 0.7, 8], [0, B - 0.35, 0], shade(COLORS.granite, 0.05));
  kit.cyl(M.plaster, [plinth - 0.04, plinth - 0.04, 0.08, 8], [0, B + 0.04, 0], shade(0xc4bfb6, 0.04));
  for (let i = 0; i < 2; i++) kit.box(M.plaster, [1.36, 0.16, 0.36], [0, B - 0.08 - i * 0.16, plinth + 0.05 + i * 0.32], shade(COLORS.granite, 0.08));
  // 塔身：收分圆柱；底部一圈勒脚
  kit.cyl(M.plaster, [r1, TOWER.r0, H, 40], [0, B + H / 2, 0], COLORS.whitewash);
  kit.cyl(M.plaster, [TOWER.r0 + 0.05, TOWER.r0 + 0.08, 0.4, 40], [0, B + 0.2, 0], shade(0xd2cec4, 0.03));
  // 红带：塔身上三分之一，白天的识别标
  const [y0, y1] = [5.6, 7.3];
  kit.cyl(M.paint, [towerR(y1) + 0.015, towerR(y0) + 0.015, y1 - y0, 40], [0, B + (y0 + y1) / 2, 0], COLORS.red);

  // 正门：塔身外凸一块白灰门套(压过勒脚)，门绿木门 + 奶白门框 + 与小屋窗同款的三角门楣
  const dz = TOWER.r0 + 0.12;
  kit.box(M.plaster, [1.36, 2.5, 0.4], [0, B + 1.25, dz - 0.2], COLORS.whitewash);
  kit.box(M.planks, [0.92, 2.0, 0.06], [0, B + 1.0, dz + 0.01], shade(COLORS.door, 0.04));
  kit.beam(M.paint, [-0.36, B + 0.12, dz + 0.05], [0.36, B + 1.88, dz + 0.05], [0.08, 0.03], shade(COLORS.door, 0.1));
  for (const s of [-1, 1]) kit.box(M.paint, [0.12, 2.12, 0.08], [s * 0.52, B + 1.06, dz + 0.03], COLORS.trim);
  kit.box(M.paint, [1.2, 0.12, 0.14], [0, B + 2.16, dz + 0.05], COLORS.trim);
  const crown = new THREE.Shape([new THREE.Vector2(-0.66, 0), new THREE.Vector2(0.66, 0), new THREE.Vector2(0, 0.24)]);
  kit.add(M.paint, new THREE.ExtrudeGeometry(crown, { depth: 0.06, bevelEnabled: false }), { p: [0, B + 2.22, dz - 0.01], color: COLORS.trim });
  kit.ball(M.steel, 0.035, [0.3, B + 1.0, dz + 0.06], 0x9a8a60);

  // 小窗：沿楼梯螺旋上升；奶白窗套四边 + 凸出的窗台(会积雪)，玻璃单独发光
  const windows = [[2.6, 0.9], [4.4, -0.7], [8.2, 0.35]];
  for (const [y, a] of windows) {
    const r = [0, a, 0];
    kit.box(M.dark, [0.5, 0.82, 0.1], onWall(y, a, -0.02), COLORS.iron, r);
    for (const s of [-1, 1]) kit.box(M.paint, [0.08, 0.9, 0.08], onWall(y, a, 0.03, s * 0.29), COLORS.trim, r);
    kit.box(M.paint, [0.66, 0.08, 0.08], onWall(y + 0.47, a, 0.03), COLORS.trim, r);
    kit.box(M.paint, [0.7, 0.06, 0.2], onWall(y - 0.47, a, 0.08), COLORS.trim, r);
  }

  // 檐口：塔顶外挑的喇叭口 + 一圈托架，托住回廊
  const top = B + H;
  kit.cyl(M.plaster, [r1 + 0.42, r1 + 0.02, 0.42, 40], [0, top + 0.21, 0], COLORS.whitewash);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    kit.box(M.plaster, [0.09, 0.36, 0.24], [Math.sin(a) * (r1 + 0.12), top - 0.1, Math.cos(a) * (r1 + 0.12)], COLORS.whitewash, [0, a, 0]);   // 顶端埋进喇叭口
  }
  // 回廊：铁甲板(积雪) + 1m 栏杆(立柱、扶手、中栏)
  const deck = top + 0.42, gr = r1 + 0.6;
  kit.cyl(M.dark, [gr, gr, 0.12, 40], [0, deck + 0.06, 0], COLORS.iron);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    kit.rod(M.steel, [Math.sin(a) * (gr - 0.05), deck + 0.12, Math.cos(a) * (gr - 0.05)], [Math.sin(a) * (gr - 0.05), deck + 1.06, Math.cos(a) * (gr - 0.05)], 0.022, COLORS.iron, 5);
  }
  for (const [y, t] of [[1.06, 0.035], [0.58, 0.018]]) kit.add(M.steel, new THREE.TorusGeometry(gr - 0.05, t, 6, 56), { p: [0, deck + y, 0], r: [Math.PI / 2, 0, 0], color: COLORS.iron });

  // 灯室：十面体红色矮墙 → 铁窗棂玻璃(1.6m) → 红穹顶 + 通风球 + 避雷针
  const LR = 1.0, wallTop = deck + 0.12 + 0.62, glassH = 1.6;
  kit.cyl(M.paint, [LR, LR, 0.62, 10], [0, deck + 0.12 + 0.31, 0], COLORS.red);
  kit.cyl(M.steel, [LR + 0.04, LR + 0.04, 0.06, 10], [0, wallTop, 0], COLORS.iron);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU + Math.PI / 10;
    kit.rod(M.steel, [Math.sin(a) * LR, wallTop, Math.cos(a) * LR], [Math.sin(a) * LR, wallTop + glassH, Math.cos(a) * LR], 0.028, COLORS.iron, 5);
  }
  kit.cyl(M.steel, [LR + 0.02, LR + 0.02, 0.04, 10], [0, wallTop + glassH * 0.5, 0], COLORS.iron);
  kit.cyl(M.steel, [LR + 0.1, LR + 0.06, 0.1, 10], [0, wallTop + glassH + 0.05, 0], COLORS.iron);
  kit.add(M.paint, new THREE.SphereGeometry(LR + 0.1, 30, 10, 0, TAU, 0, Math.PI / 2), { p: [0, wallTop + glassH + 0.1, 0], s: [1, 0.62, 1], color: COLORS.red });
  const domeTop = wallTop + glassH + 0.1 + (LR + 0.1) * 0.62;
  kit.cyl(M.steel, [0.1, 0.14, 0.16, 12], [0, domeTop + 0.04, 0], COLORS.iron);
  kit.ball(M.steel, 0.2, [0, domeTop + 0.3, 0], COLORS.iron);
  kit.rod(M.steel, [0, domeTop + 0.48, 0], [0, domeTop + 1.15, 0], 0.022, COLORS.iron);
  kit.box(M.steel, [0.32, 0.12, 0.012], [0.12, domeTop + 0.98, 0], COLORS.iron);            // 风向标
  kit.build(group);

  // 小窗透光：窗洞里的楼梯间灯
  const windowGlow = emissive(0xffb45c, 2.2);
  for (const [y, a] of windows) {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.72), windowGlow);
    pane.position.set(...onWall(y, a, 0.035));
    pane.rotation.y = a;
    group.add(pane);
  }

  // 灯：玻璃里的暖芯 + 光晕 + 点光，灯心在玻璃正中
  const lampY = wallTop + glassH * 0.5;
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(LR - 0.04, LR - 0.04, glassH, 10, 1, true), new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xffc477).multiplyScalar(0.5), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  }));
  glass.position.y = lampY;
  glass.rotation.y = Math.PI / 10;
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.34, 16, 10), emissive(0xffe2a8, 7));
  core.position.y = lampY;
  const halo = glow(0xffd28a, 4.0, 0.6);
  halo.position.y = lampY;
  const light = new THREE.PointLight(0xffb066, 30, 26, 1.6);
  light.position.y = lampY;
  group.add(glass, core, halo, light);

  const beams = buildBeams();
  beams.position.y = lampY;
  group.add(beams);
  return { lampY, light, halo, beams };
}

/* ------------------------------------------------------------------ */
/* 光束：两道背对背的锥体，沿视线方向越"侧"越淡，免得露出几何边           */
/* ------------------------------------------------------------------ */
function buildBeams() {
  const len = 52;
  const geo = new THREE.CylinderGeometry(0.22, 6.2, len, 40, 1, true);
  geo.translate(0, -len / 2, 0);
  geo.rotateZ(Math.PI / 2);                                // 尖端在原点，朝 +x 张开
  const material = new THREE.ShaderMaterial({
    uniforms: { uHaze: U.haze, uFlicker: U.flicker, uLen: { value: len } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      varying float vAlong; varying vec3 vN; varying vec3 vV;
      uniform float uLen;
      void main(){
        vAlong = clamp(position.x / uLen, 0.0, 1.0);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal);
        vV = normalize(cameraPosition - w.xyz);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      varying float vAlong; varying vec3 vN; varying vec3 vV;
      uniform float uHaze, uFlicker;
      void main(){
        float facing = pow(abs(dot(vN, vV)), 1.6);
        // 插值会让 vAlong 越过 1 一丁点，pow(负数) 在 Metal 上是 NaN——远端圆口因此出现黑色虚线，必须先夹住
        float along = clamp(vAlong, 0.0, 1.0);
        float fall = pow(max(1.0 - along, 0.0), 2.2) * smoothstep(0.0, 0.04, along);
        float k = facing * fall * (0.16 + 0.34 * uHaze) * uFlicker;
        gl_FragColor = vec4(vec3(1.0, 0.86, 0.6) * k, 1.0);
      }`
  });
  const group = new THREE.Group();
  for (const yaw of [0, Math.PI]) {
    const m = new THREE.Mesh(geo, material);
    m.rotation.set(0, yaw, -0.045);                        // 微微下压，远端擦过海面
    m.frustumCulled = false;
    group.add(m);
  }
  return noReflect(group);
}

/* ================================================================== */
/* 栈桥：从上岸处的平台一路下坡，伸进海里                                */
/* ================================================================== */
function buildJetty(group) {
  const kit = new Kit();
  const start = new THREE.Vector3(SITES.landing.x, heightAt(SITES.landing.x, SITES.landing.z) + 0.12, SITES.landing.z);
  const dir = new THREE.Vector3(0.12, 0, 1).normalize(), side = new THREE.Vector3(dir.z, 0, -dir.x);
  const length = 8.5, width = 1.5, deckY = 0.62;
  const at = d => start.clone().addScaledVector(dir, d).setY(lerp(start.y, deckY, Math.min(1, d / 3.2)));
  const yaw = Math.atan2(dir.x, dir.z);
  // 甲板
  for (let d = 0.15; d < length; d += 0.27) {
    const p = at(d);
    kit.box(M.timber, [width, 0.07, 0.23], p.toArray(), shade(0x9d8f7c, 0.12), [0, yaw, 0]);
  }
  // 桩与纵梁
  for (let d = 1.4; d < length + 0.1; d += 1.8) for (const s of [-1, 1]) {
    const top = at(d).addScaledVector(side, s * (width / 2 - 0.05));
    kit.rod(M.timber, [top.x, top.y + 0.35, top.z], [top.x, -1.6, top.z], 0.11, shade(0x6f6255, 0.1), 9);
  }
  for (const s of [-1, 1]) {
    const a = at(0.1).addScaledVector(side, s * 0.62), b = at(length).addScaledVector(side, s * 0.62);
    kit.beam(M.timber, [a.x, a.y - 0.12, a.z], [b.x, b.y - 0.12, b.z], [0.12, 0.18], shade(0x6f6255, 0.05));
  }
  kit.build(group);

  // 系泊点：栈桥外侧，船头顺着栈桥
  const mooring = at(length - 2.6).addScaledVector(side, -1.75).setY(0);
  /* 可走的甲板：给第一人称"走"用——沿 dir 的距离 d 处甲板高度 */
  const walk = { start: start.clone(), dir: dir.clone(), side: side.clone(), length, halfWidth: width / 2 - 0.12, deckAt: d => at(d).y + 0.035 };
  return { mooring, yaw, walk };
}

/* ================================================================== */
export function createStation(scene) {
  const root = new THREE.Group();
  scene.add(root);

  const tower = new THREE.Group();
  tower.position.set(SITES.lighthouse.x, heightAt(SITES.lighthouse.x, SITES.lighthouse.z), SITES.lighthouse.z);
  tower.rotation.y = Math.atan2(SITES.cottage.x - SITES.lighthouse.x, SITES.cottage.z - SITES.lighthouse.z);   // 门朝小屋
  root.add(tower);
  const lighthouse = buildLighthouse(tower);

  const house = new THREE.Group();
  house.position.set(SITES.cottage.x, heightAt(SITES.cottage.x, SITES.cottage.z) - 0.15, SITES.cottage.z);
  house.rotation.y = -0.38;
  root.add(house);
  const cottage = buildCabin(house);

  const jetty = buildJetty(root);
  root.updateMatrixWorld(true);

  const smokeOrigin = house.localToWorld(cottage.chimneyTop.clone());
  const lampWorld = tower.localToWorld(new THREE.Vector3(0, lighthouse.lampY, 0));
  const windowWorld = cottage.window.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0, 0.3));
  U.glints.value[0].set(lampWorld.x, lampWorld.y, lampWorld.z, 2.6);
  U.glints.value[1].set(windowWorld.x, windowWorld.y, windowWorld.z, 1.7);
  U.glints.value[2].set(0, -9999, 0, 0);

  /* 可点击的窗：世界坐标中心 + 朝外法线，交给 ui/picker → director.glide 滑到窗前 */
  /* 屋脊：从高处往下打三条射线量出屋顶最高线(沿小屋局部 x)，给"屋脊雪烟"用——不依赖 cabin 的内部尺寸 */
  const ridge = (() => {
    const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), axis = new THREE.Vector3(1, 0, 0).applyQuaternion(house.quaternion);
    const top = dx => {
      const from = house.position.clone().addScaledVector(axis, dx).setY(40);
      ray.set(from, down);
      const hit = ray.intersectObject(house, true).find(h => h.object.isMesh && !h.object.isSprite);
      return hit ? hit.point : null;
    };
    const pts = [-1.9, 1.9].map(top).filter(Boolean);
    return pts.length === 2 ? pts : null;
  })();

  const windowsOut = cottage.panes.map(pane => ({
    mesh: pane,
    center: pane.getWorldPosition(new THREE.Vector3()),
    normal: new THREE.Vector3(0, 0, 1).transformDirection(pane.matrixWorld)
  }));

  return {
    smokeOrigin,
    ridge,
    windows: windowsOut,
    mooring: { position: jetty.mooring, yaw: jetty.yaw },
    focus: { lighthouse: lampWorld, cottage: house.position.clone() },
    jetty: jetty.walk,
    /* 实体占地：第一人称行走的碰撞体（小屋为旋转盒，含屋后柴垛） */
    solids: [
      { kind: 'circle', x: tower.position.x, z: tower.position.z, r: TOWER.plinth + 0.15 },
      // 原木屋身、背面柴棚、正门门斗：占地由 cabin.js 从建模常量推出，这里只按小屋落位摆进世界
      ...cottage.footprint.map(b => ({ kind: 'box', x: house.position.x, z: house.position.z, yaw: house.rotation.y, ...b }))
    ],
    /** eye：相机世界坐标；贴近窗户时窗前光晕淡出，免得糊住屋里 */
    update(t, eye) {
      lighthouse.beams.rotation.y = t * 0.42;
      cottage.update();
      cottage.halos.forEach((h, i) => { h.material.opacity = 0.5 * smoothstep(2.5, 8, eye.distanceTo(windowsOut[i].center)); });
      const f = U.flicker.value;
      lighthouse.light.intensity = 26 * f;
      lighthouse.halo.material.opacity = 0.6 * f;
      cottage.spill.intensity = 16 * f;
    }
  };
}
