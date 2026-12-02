/**
 * [INPUT]: 依赖 core/state.js 的 settings/TEMP/PRESETS，依赖 camera/director.js 返回的 director(set/home/mode/onChange)，
 *          依赖 audio/soundscape.js 返回的 sound(toggle/isOn)
 * [OUTPUT]: 对外提供 mountPanel({ director, sound }) → { caption(text), start() }、revealScene()
 * [POS]: ui 的 DOM 绑定层，交互模型对齐参考站"安静的界面"：
 *        底部胶囊栏 + 三个弹出菜单(相机/天气/操作)；闲置淡出、鼠标一动就回来、指针停在界面上不淡；H 整体收起(记在 localStorage)。
 *        DOM 只写 settings、只调 director/sound；场景从不反向读 DOM——反过来，键盘/导览/滑杆都可能改状态，所以每 250ms 读回一次(sync)。
 *        快捷键：F/T/G/B/V/R 相机，1–6 天气，M 声音，H 界面；默认静音；仅通过声音按钮或 M 键手动开声
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { settings, TEMP, PRESETS } from '../core/state.js';

const $ = s => document.querySelector(s);
const coarse = matchMedia('(pointer: coarse)').matches;
const STORE = 'lumen-interface';

/* ------------------------------------------------------------------ */
/* 滑杆表：滑杆原值 ↔ settings 的换算与读数                              */
/* ------------------------------------------------------------------ */
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const pct = { min: 0, max: 100, step: 1, to: x => x / 100, from: v => Math.round(v * 100), text: v => `${Math.round(v * 100)}%` };
const CONTROLS = {
  temp: { min: TEMP.min, max: TEMP.max, step: 0.5, to: x => x, from: v => Math.round(v * 2) / 2,
    text: v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 2) / 2)} °C` },
  snow: pct,
  wind: { ...pct, text: v => `${Math.round(v * 30)} m/s` },
  windFrom: { min: 0, max: 355, step: 5, to: x => x, from: v => Math.round(v / 5) * 5,
    text: v => `<i class="arrow" style="transform:rotate(${v + 180}deg)">↑</i>from ${COMPASS[Math.round(v / 45) % 8]}` },
  aurora: pct
};

/* 相机菜单：[模式, 菜单名, 快捷键]；栏上显示的名字另有一张表(和参考站一样，进入后叫"Walking"而非"Walk the ice") */
const VIEWS = [['fly', 'Free flight', 'F'], ['tour', 'Guided tour', 'T'], ['walk', 'Walk the ice', 'G'],
  ['gull', 'Ride a gull', 'B'], ['boat', 'Follow boat', 'V'], ['home', 'Back home', 'R']];
const MODE_NAMES = { intro: 'Free flight', fly: 'Free flight', tour: 'Guided tour', walk: 'Walking', gull: 'With a gull', boat: 'With the boat' };
const PRESET_KEYS = Object.keys(PRESETS);

export function mountPanel({ director, sound }) {
  const root = $('#ui'), show = $('#uiShow'), canvas = $('#scene');
  const menus = [...root.querySelectorAll('.pop')], openers = [...root.querySelectorAll('[data-menu]')];
  let away = false, awake = 0, over = false, dragging = false, press = null, muted = true;
  try { away = localStorage.getItem(STORE) === 'hidden'; } catch { /* 隐私窗口 */ }

  /* ---------------- 显隐：最近有动静 / 指针在界面上 / 键盘焦点在界面里 / 有菜单开着 → 可见 */
  const openMenu = () => menus.find(m => !m.hidden);
  const close = () => { for (const m of menus) m.hidden = true; for (const b of openers) b.setAttribute('aria-expanded', 'false'); };
  const wake = (seconds = 3.5) => { awake = Math.max(awake, performance.now() + seconds * 1000); paint(); };
  function paint() {
    const recent = performance.now() < awake;
    const keyboard = root.contains(document.activeElement) && document.activeElement.matches(':focus-visible');
    const visible = !away && !dragging && (recent || over || keyboard || !!openMenu());
    root.classList.toggle('away', away);
    root.classList.toggle('faded', !visible);
    show.hidden = !away;
    show.classList.toggle('peek', away && !dragging && (recent || document.activeElement === show));
    document.body.classList.toggle('still', away && !recent);
  }
  function setAway(next) {
    away = next; close(); over = false;
    try { localStorage.setItem(STORE, away ? 'hidden' : 'shown'); } catch { /* 无处可记 */ }
    if (away && root.contains(document.activeElement)) canvas.focus();
    wake(away ? 2.6 : 5);
  }

  for (const b of openers) b.addEventListener('click', () => {
    const menu = document.getElementById(b.dataset.menu), was = !menu.hidden;
    close(); menu.hidden = was; b.setAttribute('aria-expanded', String(!was)); wake();
  });

  /* ---------------- 相机菜单 */
  const viewBox = $('#viewChoices');
  for (const [id, label, key] of VIEWS) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.view = id; b.innerHTML = `${label}<kbd>${key}</kbd>`;
    b.addEventListener('click', () => { goView(id); close(); wake(); });
    viewBox.append(b);
  }
  const goView = id => {
    if (id === 'home') director.home();
    else if (id !== director.mode() && !director.set(id)) say('Not available right now');
    sync();
  };

  /* ---------------- 天气菜单：六个模式 + 五根滑杆 */
  const skyBox = $('#skyChoices');
  PRESET_KEYS.forEach((id, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.weather = id; b.innerHTML = `${PRESETS[id].label}<kbd>${i + 1}</kbd>`;
    b.addEventListener('click', () => { applyPreset(id); wake(); });
    skyBox.append(b);
  });
  const applyPreset = id => { for (const k of Object.keys(CONTROLS)) settings[k] = PRESETS[id][k]; sync(); };
  const sliders = Object.entries(CONTROLS).map(([key, c]) => {
    const input = $(`#${key}`), output = $(`#${key}Out`);
    Object.assign(input, { min: c.min, max: c.max, step: c.step });
    input.addEventListener('input', () => { settings[key] = c.to(+input.value); wake(); sync(); });
    return { key, c, input, output };
  });

  /* ---------------- 声音：默认静音；只响应声音按钮或 M 键 */
  const soundBtn = $('#uiSound');
  const toggleSound = async () => { muted = sound.isOn(); await sound.toggle(); sync(); };
  soundBtn.addEventListener('click', () => { toggleSound(); wake(); });

  $('#uiHide').addEventListener('click', () => setAway(true));
  show.addEventListener('click', () => { setAway(false); $('#uiHide').focus({ preventScroll: true }); });

  /* ---------------- 指针：鼠标一动唤回；在画布上拖动时让路；轻点画布也唤回 */
  addEventListener('pointermove', e => { if (!dragging && e.pointerType === 'mouse') wake(away ? 2.2 : 3.2); });
  canvas.addEventListener('pointerdown', e => { press = { x: e.clientX, y: e.clientY }; close(); paint(); });
  addEventListener('pointermove', e => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) { dragging = true; paint(); } });
  const lift = e => {
    if (!press) return;
    if (!dragging && e.type === 'pointerup') wake(away ? 2.6 : 4.5);
    press = null; if (dragging) { dragging = false; wake(1.4); }
  };
  addEventListener('pointerup', lift); addEventListener('pointercancel', lift);
  for (const part of [$('#bar'), ...menus]) {
    part.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') { over = true; paint(); } });
    part.addEventListener('pointerleave', () => { over = false; wake(2); });
  }
  root.addEventListener('focusin', () => wake());

  /* ---------------- 键盘 */
  const KEY_VIEWS = { KeyF: 'fly', KeyT: 'tour', KeyG: 'walk', KeyB: 'gull', KeyV: 'boat', KeyR: 'home', Home: 'home' };
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches?.('input')) return;
    const c = e.code;
    if (c === 'KeyH') { setAway(!away); e.preventDefault(); return; }
    if (c === 'Escape') { if (openMenu()) { const b = openers.find(o => o.getAttribute('aria-expanded') === 'true'); close(); b?.focus(); wake(); } return; }
    if (c === 'Tab') { if (!away) wake(5); return; }
    if (c === 'KeyM') { toggleSound(); return; }
    if (KEY_VIEWS[c]) { goView(KEY_VIEWS[c]); e.preventDefault(); }
    else if (/^Digit[1-6]$/.test(c)) { applyPreset(PRESET_KEYS[+c.slice(5) - 1]); e.preventDefault(); }
  });

  /* ---------------- 提示与字幕 */
  const hint = $('#hint'), cap = $('#caption');
  let hintTimer = 0;
  function say(text, ms = 4500) {
    if (!text) return;
    hint.textContent = text; hint.classList.add('show');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.classList.remove('show'), ms);
  }
  function caption(text) { cap.classList.toggle('show', !!text); if (text) cap.textContent = text; }

  director.onChange((mode, modeHint) => {
    document.body.dataset.mode = mode;
    $('#title').style.opacity = mode === 'intro' || mode === 'fly' ? '' : '0';
    if (mode !== 'intro' && mode !== 'fly') say(coarse ? modeHint.touch : modeHint.desk, 6000);
    if (mode !== 'tour') caption('');
    sync();
  });

  /* ---------------- 读回：键盘、导览、滑杆都可能改状态 */
  const put = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };
  function sync() {
    const mode = director.mode() === 'intro' ? 'fly' : director.mode();
    put($('#viewName'), MODE_NAMES[director.mode()] ?? 'Free flight');
    viewBox.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === mode)));
    const preset = PRESET_KEYS.find(id => Object.keys(CONTROLS).every(k => Math.abs(PRESETS[id][k] - settings[k]) < 1e-3));
    put($('#skyName'), preset ? PRESETS[preset].label : 'Your weather');
    skyBox.querySelectorAll('[data-weather]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.weather === preset)));
    for (const { key, c, input, output } of sliders) {
      const v = c.from(settings[key]);
      if (+input.value !== v) input.value = v;
      put(output, c.text(c.to(v)));
      input.style.setProperty('--p', `${((v - c.min) / (c.max - c.min)) * 100}%`);
    }
    soundBtn.setAttribute('aria-pressed', String(sound.isOn()));
  }
  sync();
  setInterval(() => { sync(); paint(); }, 250);

  return { caption, start: () => wake(away ? 3 : 8) };
}

export function revealScene() {
  $('#veil').classList.add('gone');
  window.__lumenReady = true;
}
