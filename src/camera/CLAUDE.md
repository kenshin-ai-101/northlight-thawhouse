# camera/
> L2 | 父级: /src/CLAUDE.md

结构: director 调度一个"当前模式"写相机：intro(开场飞入) → fly(默认) / tour / walk / gull / boat，没有环绕相机；
模式实现 { enter, update, exit?, hint{desk,touch}, available?, fx? }，director 在其后统一加"镜头语言"(侧倾/手持晃动/视场角)。
camera 不 import world——地形、碰撞体、跟随目标、脚步声回调都由 main 注入。交互模型与参考站一致

成员清单
director.js: 调度台，set(name)/home()/glide(pos, look)；切换时快照末帧 1.6 秒溶入；再选当前模式回到 fly；镜头语言：fly.fx.bank 侧倾、0.004+0.012·风² 手持晃动、视场角按画幅 44/54/64° 且随速度最多 +13°；fly 闲置 28 秒自动导览
input.js: 唯一输入层，拖拽看、WASD/方向键、E/Q 升降、Shift 加速、滚轮与双指捏合、触屏摇杆 #stick；take() 每帧取一次累积量(含 dragging)
intro.js: 开场：远海高处沿弧线 7 秒滑到"家"的机位，结束 onDone 交给 fly；减少动效时直接落位
fly.js: 自由飞行(默认)，惯性六自由度，松手后视角带角速度滑行，glide() 自动滑到某处(双击/回家/点窗)；离地 0.6m、碰撞小屋与冰山、半径 150m 顶高 70m；fx 输出 bank/speed；导出 yawPitchOf/applyYawPitch/aim
walk.js: 踏雪步行，眼高 1.62m，走 1.9 跑 3.8m/s，可走范围 = 礁石(岸线内缩 0.7m) ∪ 栈桥甲板，碰撞 0.55m 肩宽、贴边滑行；在礁石上空进入就地落脚，否则站到栈桥中段；步频驱动头部起伏并回调 onStep
chase.js: 跟随机位(骑海鸥/跟船共用)，机位在目标自身坐标系里定(back/up/side)、视点在 ahead/lookUp，拖拽绕视点转、滚轮抬升；目标瞬移(>30m/帧)直接切
tour.js: 导览，九个镜头(机位/视点是 k 的函数，可绕灯室、贴船舷、跟海鸥)，对路径做指数追随所以镜间天然软切，字幕走 onCaption；缺目标的镜头自动跳过；观众一动手 onTakeover
collide.js: 碰撞几何，pushOut(p, solids, pad)：竖直圆柱与旋转盒两种实体，可带 top(飞过顶不挡)；fly 与 walk 共用

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
