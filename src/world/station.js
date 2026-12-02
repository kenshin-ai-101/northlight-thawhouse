/**
 * [INPUT]: 依赖 three，依赖 ./kit.js、./skerry.js 的 SITES/heightAt，依赖 render/materials.js 的 M，依赖 ./lamps.js 的灯具零件，
 *          依赖 ./cabin.js 的北极原木小屋，依赖 render/renderer.js 的 noReflect，依赖 core/state.js 的 U
 * [OUTPUT]: 对外提供 createStation(scene) → { update(t, eye), smokeOrigin: Vector3, mooring: {position, yaw}, focus: {lighthouse, cottage},
 *          windows: [{ mesh, center, normal }] 可点击推近的小屋窗, jetty: 甲板行走参数, solids: 行走碰撞体, ridge: [A, B] 屋脊两端(世界) }
 * [POS]: world 的主角——灯塔站：白塔红带 + 旋转光束，守塔人原木小屋(cabin.js 建模，此处只落位)，伸进海里的木栈桥。
 *        灯塔和窗户是暖色光源，并把位置写进 U.glints 让海面拖出暖光
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { Kit, shade } from './kit.js';
import { WARM, emissive, glow } from './lamps.js';
import { buildCabin } from './cabin.js';
import { SITES, heightAt } from './skerry.js';
import { M } from '../render/materials.js';
import { noReflect } from '../render/renderer.js';
import { U } from '../core/state.js';
import { TAU, lerp, smoothstep } from '../core/math.js';

const COLORS = {
  whitewash: 0xe6e3da, red: 0x9e231d,
  trim: 0xe9e4d8, door: 0x1d3c47, iron: 0x23272c
};

/* ================================================================== */
/* 灯塔                                                                */
/* ================================================================== */
const TOWER = { h: 7.4, r0: 1.28, r1: 0.9 };
const towerR = y => lerp(TOWER.r0, TOWER.r1, y / TOWER.h);

function buildLighthouse(group) {
  const kit = new Kit(), H = TOWER.h;
  // 八角石基
  kit.cyl(M.rock, [1.75, 1.95, 0.7, 8], [0, 0.15, 0], shade(0xffffff, 0.05));
  kit.cyl(M.plaster, [TOWER.r1, TOWER.r0, H, 36], [0, 0.5 + H / 2, 0], COLORS.whitewash);
  // 红带：贴着锥面的薄环
  for (const [y0, y1] of [[2.6, 4.0]]) {
    const ra = towerR(y0) + 0.015, rb = towerR(y1) + 0.015;
    kit.cyl(M.paint, [rb, ra, y1 - y0, 36], [0, 0.5 + (y0 + y1) / 2, 0], COLORS.red);
  }
  // 门与门楣
  kit.box(M.paint, [0.78, 1.5, 0.2], [0, 1.2, towerR(0.7) - 0.02], COLORS.door);
  kit.box(M.plaster, [1.05, 0.14, 0.34], [0, 2.02, towerR(1.5)], COLORS.trim);
  // 螺旋排布的小窗洞（窗框）
  const slits = [[2.0, 0.6], [4.6, -0.9], [6.3, 0.4]];
  for (const [y, a] of slits) {
    const r = towerR(y) + 0.02;
    kit.box(M.dark, [0.34, 0.62, 0.12], [Math.sin(a) * r, 0.5 + y, Math.cos(a) * r], COLORS.iron, [0, a, 0]);
  }
  // 回廊：平台 + 栏杆
  const top = 0.5 + H;
  kit.cyl(M.steel, [1.48, 1.3, 0.2, 32], [0, top + 0.1, 0], COLORS.iron);
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * TAU;
    kit.rod(M.steel, [Math.sin(a) * 1.4, top + 0.2, Math.cos(a) * 1.4], [Math.sin(a) * 1.4, top + 0.95, Math.cos(a) * 1.4], 0.025, COLORS.iron);
  }
  kit.add(M.steel, new THREE.TorusGeometry(1.4, 0.035, 6, 48), { p: [0, top + 0.95, 0], r: [Math.PI / 2, 0, 0], color: COLORS.iron });
  // 灯室：红色矮墙 + 铁窗棂 + 黑穹顶
  kit.cyl(M.paint, [0.86, 0.86, 0.5, 24], [0, top + 0.45, 0], COLORS.red);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU;
    kit.rod(M.steel, [Math.sin(a) * 0.83, top + 0.7, Math.cos(a) * 0.83], [Math.sin(a) * 0.83, top + 1.85, Math.cos(a) * 0.83], 0.03, COLORS.iron);
  }
  kit.add(M.steel, new THREE.SphereGeometry(0.98, 24, 10, 0, TAU, 0, Math.PI / 2), { p: [0, top + 1.85, 0], s: [1, 0.72, 1], color: COLORS.iron });
  kit.ball(M.steel, 0.16, [0, top + 2.62, 0], COLORS.iron);
  kit.rod(M.steel, [0, top + 2.7, 0], [0, top + 3.3, 0], 0.025, COLORS.iron);
  kit.build(group);

  // 小窗透光
  const windowGlow = emissive(0xffb45c, 2.2);
  for (const [y, a] of slits) {
    const r = towerR(y) + 0.08, pane = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.46), windowGlow);
    pane.position.set(Math.sin(a) * r, 0.5 + y, Math.cos(a) * r);
    pane.rotation.y = a;
    group.add(pane);
  }

  // 灯：玻璃里的暖芯 + 光晕 + 点光
  const lampY = top + 1.25;
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 1.12, 24, 1, true), new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xffc477).multiplyScalar(0.55), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  }));
  glass.position.y = lampY;
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 10), emissive(0xffe2a8, 7));
  core.position.y = lampY;
  const halo = glow(0xffd28a, 3.4, 0.6);
  halo.position.y = lampY;
  const light = new THREE.PointLight(0xffb066, 26, 22, 1.6);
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
  tower.position.set(SITES.lighthouse.x, heightAt(SITES.lighthouse.x, SITES.lighthouse.z) - 0.2, SITES.lighthouse.z);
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
      { kind: 'circle', x: tower.position.x, z: tower.position.z, r: 2.25 },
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
