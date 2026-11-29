---
sidebar_position: 6
title: Vulkan 后端和渲染器有什么区别？
---

# Vulkan 后端和渲染器有什么区别？

Vulkan 是 Minecraft 26.2 起提供的图形后端选项，不是“另一个渲染器”。

渲染器负责把 Java 版的桌面 OpenGL 调用转换成手机能用的 OpenGL ES 或 Vulkan；Vulkan 后端则是游戏本身换了一条图形 API 路线。两者解决的层面不一样。

在 FCL 里：

- 渲染器仍然在版本设置里选，比如 MG、Zink、Krypton。
- Vulkan 后端只对支持的游戏版本出现，26.2 以下一般没有这个选项。
- Vulkan 还是实验性功能，遇到黑屏、花屏或驱动问题时，优先切回 OpenGL 路线。

不要把“开 Vulkan”当成“换渲染器”，也不要在旧版本里找这个选项。
