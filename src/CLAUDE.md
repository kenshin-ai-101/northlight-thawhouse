# src/
> L2 | 父级: /CLAUDE.md

依赖方向（只许向下）: main → ui / camera / world / audio → render → core（audio 只依赖 core）

成员清单
main.js: 装配车间，按"光与天 → 地与水 → 人造物与空气 → 声音"顺序创建模块，定义每帧更新顺序（气候→动画→相机→声音→倒影→合成），挂 window.lumen 调试句柄
core/: 数学与全局状态，无渲染依赖
render/: GL 上下文、着色器词汇、贴图、材质、倒影、后期——"怎么画"
world/: 场景内容——"画什么"，每个文件一个 createX(scene) 工厂并返回自己的 update
camera/: 相机调度——开场飞入、自由飞行(默认)、导览、踏雪步行、骑海鸥、跟船，模式间软切，统一加侧倾/手持晃动/视场角
audio/: 合成声景，零素材文件
ui/: 安静的界面(胶囊栏 + 菜单 + 快捷键)与场景内点击(点窗/双击滑行)

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
