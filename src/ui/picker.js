/**
 * [INPUT]: 依赖 three 的 Raycaster/Vector2/Plane，依赖 render/renderer.js 的 camera/scene
 * [OUTPUT]: 对外提供 mountPicker(canvas, { windows, glide, enabled })
 *          windows: [{ mesh, center, normal }]（world/station.js）；glide(pos, look) 由 main 接到 director.glide
 * [POS]: ui 的场景内点击层，两种手势：
 *        单击(按下到抬起移动 <6px)亮着的窗 → 滑到窗前 2.4m 看进屋里；
 *        双击任意处 → 滑到那里：射线只打实体图层(天空/海/雪等覆盖层天然不在其中)，打不到就落在海平面上。
 *        它不认识相机模式，只调 glide；enabled() 为假时(跟随/导览中)单击不响应
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import * as THREE from 'three';
import { camera, scene } from '../render/renderer.js';

const CLICK_SLOP = 6, UP = new THREE.Vector3(0, 1, 0), SEA = new THREE.Plane(UP, 0);

export function mountPicker(canvas, { windows, glide, enabled = () => true }) {
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hitSea = new THREE.Vector3();
  const panes = windows.map(t => t.mesh);

  const cast = e => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  };
  const windowAt = e => {
    cast(e);
    const hit = ray.intersectObjects(panes, false)[0];
    const w = hit && windows[panes.indexOf(hit.object)];
    return w && w.normal.dot(ray.ray.direction) < 0 ? w : null;     // 背对相机的窗隔着墙，不算
  };

  let down = null;
  canvas.addEventListener('pointerdown', e => { down = e.isPrimary ? { x: e.clientX, y: e.clientY } : null; });
  canvas.addEventListener('pointerup', e => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP || !enabled()) return;
    down = null;
    const w = windowAt(e);
    if (w) glide(w.center.clone().addScaledVector(w.normal, 2.4).add(new THREE.Vector3(0, 0.1, 0)), w.center.clone());
  });
  canvas.addEventListener('pointermove', e => {
    if (e.buttons) return;                                          // 拖拽时不做射线
    canvas.classList.toggle('pickable', enabled() && !!windowAt(e));
  });

  /* 双击：滑到被点中的地方，停在它前方、略高处，距离随远近伸缩 */
  canvas.addEventListener('dblclick', e => {
    cast(e);
    const hit = ray.intersectObjects(scene.children, true).find(h => h.object.isMesh && h.distance < 160);
    const point = hit ? hit.point : ray.ray.intersectPlane(SEA, hitSea);
    if (!point || camera.position.distanceTo(point) > 160) return;
    const back = camera.position.clone().sub(point), far = back.length();
    back.setY(0).normalize();
    const to = point.clone().addScaledVector(back, THREE.MathUtils.clamp(far * 0.28, 2.6, 9)).addScaledVector(UP, THREE.MathUtils.clamp(far * 0.1, 0.9, 3));
    glide(to, point.clone().addScaledVector(UP, 0.2));
  });
}
