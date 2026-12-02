/**
 * [INPUT]: 依赖浏览器指针/键盘/滚轮事件，依赖 #stick 元素(可选，触屏虚拟摇杆)
 * [OUTPUT]: 对外提供 createInput(canvas) → { active, setActive(on), take(): { look:[dx,dy], move:[fwd,side,up], boost, zoom, dragging } }
 * [POS]: camera 的唯一输入层，所有相机模式共用：拖拽看、WASD/方向键走、E/Q 升降、Shift 加速、滚轮与双指捏合推拉；
 *        触屏上另有一个虚拟摇杆给"走"。dragging 告诉 fly"手还按着"，松手后它才放视角惯性滑行
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
const KEYS = {
  KeyW: [1, 0, 0], ArrowUp: [1, 0, 0], KeyS: [-1, 0, 0], ArrowDown: [-1, 0, 0],
  KeyA: [0, -1, 0], KeyD: [0, 1, 0], KeyE: [0, 0, 1], Space: [0, 0, 1], KeyQ: [0, 0, -1], KeyC: [0, 0, -1]
};
const TURN = { ArrowLeft: -1, ArrowRight: 1 };

export function createInput(canvas) {
  const self = { active: false };
  const held = new Set(), pointers = new Map();
  let look = [0, 0], zoom = 0, pinch = 0, boost = false;
  const stick = { id: null, x: 0, y: 0, el: document.querySelector('#stick') };

  /* ---------------- 键盘：只记按住了什么，每帧再折算 */
  addEventListener('keydown', e => {
    if (!self.active || e.target.matches?.('input') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (KEYS[e.code] || TURN[e.code] || e.key === 'Shift') { held.add(e.code); e.preventDefault(); }
    boost = e.shiftKey;
  });
  addEventListener('keyup', e => { held.delete(e.code); boost = e.shiftKey; });
  addEventListener('blur', () => held.clear());

  /* ---------------- 指针：单指拖拽看，双指捏合推拉 */
  canvas.addEventListener('pointerdown', e => {
    if (!self.active) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
  });
  canvas.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    if (!self.active || !p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 1) { look[0] += dx; look[1] += dy; canvas.classList.add('dragging'); }
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0) zoom += (d - pinch) * 0.02;
      pinch = d;
    }
  });
  const release = e => { pointers.delete(e.pointerId); pinch = 0; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', e => {
    if (!self.active) return;
    e.preventDefault();
    zoom -= Math.max(-240, Math.min(240, e.deltaY * (e.deltaMode === 1 ? 32 : 1))) * 0.01;
  }, { passive: false });

  /* ---------------- 触屏摇杆：按住拖，矢量长度即油门 */
  if (stick.el) {
    const knob = stick.el.querySelector('i');
    const setKnob = () => { knob.style.transform = `translate(${stick.x * 30}px, ${stick.y * 30}px)`; };
    stick.el.addEventListener('pointerdown', e => { stick.id = e.pointerId; stick.el.setPointerCapture(e.pointerId); e.stopPropagation(); });
    stick.el.addEventListener('pointermove', e => {
      if (e.pointerId !== stick.id) return;
      const r = stick.el.getBoundingClientRect();
      let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      stick.x = x; stick.y = y; setKnob();
    });
    const end = e => { if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; setKnob(); } };
    stick.el.addEventListener('pointerup', end);
    stick.el.addEventListener('pointercancel', end);
  }

  /** 每帧取一次：返回自上次以来累积的视角增量与当前移动意图 */
  self.take = () => {
    const move = [0, 0, 0];
    for (const code of held) {
      const k = KEYS[code];
      if (k) { move[0] += k[0]; move[1] += k[1]; move[2] += k[2]; }
      if (TURN[code]) look[0] += TURN[code] * 9;
    }
    move[0] -= stick.y; move[1] += stick.x;
    const out = { look, move, boost, zoom, dragging: pointers.size > 0 };
    look = [0, 0]; zoom = 0;
    return out;
  };
  self.setActive = on => {
    self.active = on;
    if (!on) { held.clear(); pointers.clear(); }
  };
  return self;
}
