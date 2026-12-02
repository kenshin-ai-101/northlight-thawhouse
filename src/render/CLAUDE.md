# render/
> L2 | 父级: /src/CLAUDE.md

成员清单
renderer.js: 唯一 GL 上下文，PCF 软阴影，FOV38 相机；LAYER 图层约定与 noReflect()；onResize 订阅总线
glsl.js: 着色器词汇，vnoise/fbm 与 skyColor(三段渐变+多层极光幕+雪雾，无月)，天空穹顶/海面/材质环境光共用同一片天；cloudLayer 是北极海上的层积云(U.cloudCover：晴夜/极光夜 0、小雪破碎、大雪近阴天)：260m 世界坐标云底(按 cameraPosition 求交，有视差)，顺风云街 + billow 对流泡，厚核暗薄边半透、薄边被背后极光透亮，灯塔照暖云底(uBeacon)；风暴加 90m 碎雨云，地平线雪幡 snowVeil；盖住极光与星，海面用 CLOUD_LITE
textures.js: 照片贴图打包(rgb+粗糙度进 alpha，走 DataTexture 避免预乘)、GPU 烘焙可平铺图(雪纹/冰/礁岩/海涟漪)、画布光晕与烟团精灵；顶层 await
materials.js: surface() 工厂，onBeforeCompile 注入(世界坐标已乘 instanceMatrix，实例化物体同样适用)：按 SURF_KIND 出基色(plain/photo/ice/rock/snow/berg：冰山借礁岩层理着钢蓝冰岩色，积雪被噪声撕成雪痕；clear：清冰)→朝上积雪(雪颗粒三平面采样，凹凸只用在朝上的面)→极光染色→天空菲涅尔→雪冰次表面蓝→雪晶闪烁；M 材质库(含 icicle：kind:clear 的冰凌；solar：近镜面映天的光伏玻璃)；M.sail 为双面帆布(几乎不挂雪，颜色全在顶点色)；clear=清冰(顶点色明度定浑/清，清处 alpha≈0.5 真透明、近镜面、碎水纹凹凸，唯一的透明 surface)
reflection.js: 平面倒影，镜像相机只画 LAYER.solid，Lengyel 斜近裁面切掉水下；半分辨率 HalfFloat + mipmap 供海面按距离模糊
post.js: HalfFloat MSAA 合成，泛光(带 NaN 拦截) + 调色(软肩/sRGB/S 曲线/暗部抬蓝/暗角/颗粒)

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
