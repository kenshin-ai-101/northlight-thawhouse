/**
 * [INPUT]: 依赖 render/*（渲染器、倒影、后期）、world/*（天、海、礁、站、冰、物、风车、生灵、气、光，以及雾/风/水花/化冻特效）、
 *          camera/*（input + intro/fly/walk/chase/tour 模式 + director 调度与镜头语言）、audio/soundscape、ui/panel+picker、core/state
 * [OUTPUT]: 无导出；副作用是装配整座场景、启动主循环，并挂 window.lumen 调试句柄
 * [POS]: 项目入口与唯一的"装配车间"：只负责按依赖顺序把模块接起来、定义每帧的更新顺序，不含任何具体建模或着色逻辑。
 *        也是唯一同时认识 world 与 camera 的地方：地形/碰撞体/跟随目标/脚步声都在这里注入给相机模式
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { renderer, scene, camera } from './render/renderer.js';
import { reflection } from './render/reflection.js';
import { composer } from './render/post.js';
import { updateClimate } from './core/state.js';
import { createLights } from './world/lights.js';
import { createSky } from './world/sky.js';
import { createSea } from './world/sea.js';
import { createSkerry, SITES, heightAt, shoreRadius } from './world/skerry.js';
import { createStation } from './world/station.js';
import { createIce } from './world/ice.js';
import { createAtmosphere } from './world/atmosphere.js';
import { createLife, SEAMARKS } from './world/life.js';
import { createProps } from './world/props.js';
import { createMist } from './world/mist.js';
import { createWindFx } from './world/windfx.js';
import { createSpray } from './world/spray.js';
import { createThaw } from './world/thaw.js';
import { createWindmill } from './world/windmill.js';
import { createInput } from './camera/input.js';
import { createFly } from './camera/fly.js';
import { createWalk } from './camera/walk.js';
import { createChase } from './camera/chase.js';
import { createTour } from './camera/tour.js';
import { createIntro } from './camera/intro.js';
import { createDirector } from './camera/director.js';
import { createSoundscape } from './audio/soundscape.js';
import { mountPanel, revealScene } from './ui/panel.js';
import { mountPicker } from './ui/picker.js';

/* ------------------------------------------------------------------ */
/* 装配：先光与天，再地与水，再人造物与空气，最后是天气特效              */
/* ------------------------------------------------------------------ */
const lights = createLights(scene);
const sky = createSky(scene);
const sea = createSea(scene);
createSkerry(scene);
const station = createStation(scene);
/* 碎冰的禁漂区：栈桥(上岸处→系泊点连线中点)、系泊小船、三座浮标 */
const moor = station.mooring.position;
const ice = createIce(scene, sea.bergs, [
  { x: moor.x, z: moor.z, r: 2.4 },
  { x: (moor.x + SITES.landing.x) / 2, z: (moor.z + SITES.landing.z) / 2, r: 2.2 },
  ...SEAMARKS.map(({ p: [x, z] }) => ({ x, z, r: 1.4 }))
]);
const props = createProps(scene);
/* 门前风车：小屋右前方 (屋局部 x=4.4, z=2.2)，避开门斗、小路与护栏，主视角里不挡窗；朝向与转速只听风 */
const windmill = (() => {
  const cabin = station.solids.find(s => s.kind === 'box'), c = Math.cos(cabin.yaw), sn = Math.sin(cabin.yaw);
  const lx = 4.4, lz = 2.2;
  return createWindmill(scene, { x: cabin.x + lx * c + lz * sn, z: cabin.z - lx * sn + lz * c });
})();
const life = createLife(scene, { lamp: station.focus.lighthouse, mooring: station.mooring, bergs: sea.bergs });
const air = createAtmosphere(scene, station.smokeOrigin);
/* 天气特效：海雾、看得见的风、风暴水花、化冻水洼——都只读共享 uniform，天气一变自己显隐 */
createMist(scene);
createWindFx(scene, { ridge: station.ridge, solids: station.solids });
const spray = createSpray(scene, { boat: () => boatTarget() });
createThaw(scene, { solids: station.solids });
const sound = createSoundscape();

/* ------------------------------------------------------------------ */
/* 相机：开场飞入 → 自由飞行(默认)，另有导览/步行/骑海鸥/跟船，director 调度。 */
/* camera 不直接认识 world——地形、碰撞体、跟随目标、脚步声都在这里注入    */
/* ------------------------------------------------------------------ */
const canvas = renderer.domElement;
const HOME = { pos: new THREE.Vector3(14, 7.2, 24), look: new THREE.Vector3(-1.2, 5.0, -0.8) };   // 视点抬高：灯室要整个落在画里
const input = createInput(canvas);
/* 冰山当作有顶的圆柱：飞过顶就不挡 */
const bergSolids = sea.bergs.filter(b => b.z > 0).map(b => ({ kind: 'circle', x: b.x, z: b.y, r: Math.max(b.z, b.w) * 0.95, top: Math.max(b.z, b.w) * 1.5 }));
const terrain = {
  heightAt, shoreRadius, jetty: station.jetty, solids: [...station.solids, windmill.solid, ...bergSolids],
  floorAt: (x, z) => Math.max(heightAt(x, z), 0.35)                       // 礁石或海面，取高者
};
const gullTarget = () => {
  const f = life.follow.gull?.();
  return f && { position: f.position, forward: f.velocity };
};
const boatForward = new THREE.Vector3();
const boatTarget = () => {
  const f = life.follow.boat?.();
  return f && { position: f.position, forward: boatForward.set(Math.cos(f.heading), 0, -Math.sin(f.heading)) };
};
let ui = null;
const director = createDirector(input, {
  intro: createIntro(HOME, { onDone: () => { director.set('fly'); ui?.start(); } }),
  fly: createFly(input, terrain),
  walk: createWalk(input, terrain, { onStep: force => sound.step(force) }),
  gull: createChase(input, gullTarget, {
    back: 2.3, up: 0.75, ahead: 3.5, lookUp: -0.35, stiff: 5, liftGain: 0.4,
    hint: { desk: 'Drag to look around · scroll to rise or drop', touch: 'Drag to look around · pinch to rise or drop' }
  }),
  boat: createChase(input, boatTarget, {
    back: 22, up: 7, side: 6, lookUp: 1.8, orbitStart: 0, stiff: 2.5,       // 拉远抬高完整呈现船身，避免固定斜角扫入漂移冰山
    hint: { desk: 'Drag to circle the boat · scroll to rise', touch: 'Drag to circle the boat · pinch to rise' }
  }),
  tour: createTour(input, {
    home: HOME, lamp: station.focus.lighthouse, window: station.windows[0], boat: boatTarget, gull: gullTarget
  }, {
    onCaption: text => ui?.caption(text),
    onTakeover: () => director.set('fly')                                 // 观众一动手，就从这一帧接着自由飞
  })
}, HOME);
director.set('intro', { instant: true });
ui = mountPanel({ director, sound });
mountPicker(canvas, {
  windows: station.windows,
  glide: (pos, look) => director.glide(pos, look),
  enabled: () => ['fly', 'walk', 'intro'].includes(director.mode())
});

/* 调试句柄：控制台里可直接拿到场景与相机 */
window.lumen = { scene, camera, renderer, director, sound, station, life, windmill };

/* 阴影只有月光一盏且场景静态居多：每帧刷新一次，倒影与主画面共用 */
renderer.shadowMap.autoUpdate = false;

/* ------------------------------------------------------------------ */
/* 主循环：状态 → 动画 → 相机 → 倒影 → 合成                             */
/* ------------------------------------------------------------------ */
const clock = new THREE.Clock();
let first = true;
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
  updateClimate(dt, t, scene, lights);
  station.update(t, camera.position);
  ice.update(dt, t);
  props.update(dt, t);
  windmill.update(dt);
  life.update(dt, t);
  director.update(dt, t);
  sky.follow(camera);
  air.update(dt, t);
  spray.update();
  sound.update(dt, t);

  renderer.shadowMap.needsUpdate = true;
  reflection.render();
  composer.render();

  if (first) { first = false; revealScene(); }
  requestAnimationFrame(frame);
}
frame();
