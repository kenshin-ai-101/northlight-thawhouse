# Lumen Skerry - 北极光下雪覆礁石上的灯塔站，交互式 3D 场景（产品型重写：渲染技术对齐参考站，场景为自有设计）
Three.js 0.160 (WebGL2, importmap CDN) + EffectComposer/UnrealBloom + onBeforeCompile 注入的统一材质 + 手写 GLSL + Web Audio 合成声景，零构建、原生 ES Module

<directory>
src/ - 运行时源码 (6 子目录: core, render, world, camera, audio, ui)，入口 src/main.js
tex/ - 六组 CC0 照片贴图 (snow/ice/planks/timber/roof/bark × color/normal/rough)，Poly Haven / ambientCG
reference/ - 参考站经典版的 1:1 本地移植，仅作视觉对照基准；原站无 LICENSE，禁止随产品部署
archive/ - v1 凭印象重写的岸边版本，仅存档
</directory>

<config>
index.html - 页面骨架、安静的胶囊栏界面与菜单、importmap
</config>

架构要点:
- 单一事实源: core/state.js 的 U 是全场共享 uniform；UI 只写 settings，updateClimate 把天气翻译成颜色/雾/光
- 统一光照语言: render/materials.js 的 surface() 注入积雪/极光染色/天空镜面/雪的次表面蓝，所有实体共用
- 图层约定: LAYER.overlay(天/海/雪/烟/光束/光晕) 不进倒影；新增覆盖物用 noReflect() 包一层
- 风链: settings.wind/windFrom(罗盘来向) → climate.windX/windZ + swell → U.windDir/U.swell；雪、烟、海涌、风声共读
- 相机链: camera/director 调度 intro/fly(默认)/tour/walk/gull/boat，无环绕相机；camera 不 import world，main 注入地形/碰撞/跟随目标
- 天气特效链: 海雾、吹雪/雪烟、风暴水花、化冻水洼都只读 U，天气一变自己显隐；天空保留极光与星空，不绘制云；交互与特效对齐参考站 northlight-thawhouse.vercel.app
- 气温链: settings.temp(°C) → climate.frost/thaw → U.frost/U.thaw；窗霜、冰凌、浮冰、积雪、滴水声都只读这两个量
- 岸线双写: world/skerry.js 的 shoreRadius 在 JS 与 GLSL 各一份，必须同形

运行: 项目根 `python3 -m http.server 5178` → http://127.0.0.1:5178/ (参考站对照: /reference/)
上线前: 删除 reference/ 与 archive/（含原站代码），只发布 index.html + src/ + tex/

法则: 极简·稳定·导航·版本精确；单文件 ≤800 行；改着色器后必须浏览器截图验证（含控制台）
