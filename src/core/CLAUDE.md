# core/
> L2 | 父级: /src/CLAUDE.md

成员清单
math.js: 纯函数工具，clamp/lerp/smoothstep/damp(帧率无关阻尼)/xorshift 可复现随机/值噪声与 fbm，建模与相机共用
state.js: 单一事实源，settings(用户意图) → climate(平滑世界量) → U(共享 uniform)；PRESETS 六种天气(温/雪/极光取参考站原值，风=0.13+0.87·雪)；气温派生 frost/thaw/melt 与积雪 cover(堆得慢化得快，+4°C 化尽)；雪派生 haze/雾/云量 cloudCover(晴夜无云/小雪破碎/大雪近阴天)与云漂移/云量；风有强度与罗盘来向，派生风矢量、风程 windRun、涌浪 swell 与云漂移；回暖时地平线偏暖灰

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
