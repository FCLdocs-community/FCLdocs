---
sidebar_position: 3
title: 光影、Sodium、Iris 和渲染器不兼容怎么办？
---

# 光影、Sodium、Iris 和渲染器不兼容怎么办？

手机端优先用 MobileGlues。它对 Iris 光影、Sodium 和 Create 这类自绘模组的兼容做得比较多。

如果 MG 不行，再试 Zink；骁龙设备通常需要配合 Turnip 驱动。老设备或低版本游戏可以试 VGPU、Holy-GL4ES。

还要注意模组组合：

- Sodium 和 OptiFine 一般不要一起装。
- Iris 通常和 Sodium 搭配使用。
- 光影、Sodium、Iris 的版本要和游戏版本对应。
- 不是所有电脑光影都能在手机上跑，先换一个轻量光影测试。

换渲染器后先关光影进游戏，确认能进世界，再逐个开光影，别一次性全开。
