---
sidebar_position: 1
title: Vulkan 驱动问题
---

# Vulkan 驱动问题

## 症状

启动或进入渲染阶段崩溃、黑屏，日志里出现：

```text
Env: DRIVER_LIB=libvulkan_freedreno.so
VK_ERROR_...
vkCreate... failed
VkResult: VK_ERROR_DEVICE_LOST
```

## 先分清是哪一种 Vulkan

FCL 里出现 Vulkan 报错，可能是下面三条不同的路，不要混为一谈：

1. **游戏用 Vulkan 图形后端**（仅 Minecraft 26.2 及以后有）：版本设置里把「图形后端」设为 `vulkan`，游戏直接调用设备 Vulkan。要求 **Vulkan 1.2 及以上**，并需要 `VK_KHR_dynamic_rendering`、`VK_KHR_synchronization2`、`VK_KHR_swapchain`、`timelineSemaphore` 等一批扩展/特性。
2. **Zink 渲染器**：把游戏 OpenGL 翻译成 Vulkan，效果取决于设备 Vulkan 驱动质量（Adreno + Turnip 通常最好）。
3. **Vulkan 驱动插件**：`libvulkan_freedreno.so` 是 Adreno 的 **Turnip** 驱动；Mali 对应 **panvk**。装错 GPU 家族会用不上或直接崩。

## 原因

- 设备 Vulkan 驱动版本低或缺失，不满足游戏/渲染器要求。
- 驱动插件与 GPU 不匹配（如把 Adreno 用的 Turnip 套到 Mali 上）。
- Zink 依赖的 Vulkan 驱动有功能缺口或崩溃（`VK_ERROR_DEVICE_LOST`）。
- 26.2+ 开了 Vulkan 后端但设备扩展不全。

## 解决办法

1. **用游戏 Vulkan 后端报错**：版本设置 → 渲染组 →「检测 Vulkan」，看缺哪些扩展/特性；不达标就把「图形后端」**切回 `opengl`**，用 OpenGL 渲染器进游戏。
2. **用 Zink 报错**：换回默认的 **Krypton Wrapper** 或 **MobileGlues**；想继续用 Zink，换成与机型匹配的 Vulkan 驱动（Adreno→Turnip，Mali→panvk）。
3. **驱动插件**：在「版本设置 → 驱动」里选与自家 GPU 匹配的驱动；不匹配会回退系统驱动。
4. 遇到 `VK_ERROR_DEVICE_LOST` 多为驱动崩溃，换驱动版本或退回 OpenGL 路线。
5. 记录机型 + GPU + 驱动版本再排查，同样的设置在不同 GPU 上差别很大。

:::tip
日志里 `DRIVER_LIB=libvulkan_freedreno.so` 只说明**加载了哪个驱动库**，出现它不等于一定出错；要结合后面的 `VK_ERROR` / 崩溃堆栈判断。FCL 的 vkshim 兼容层能补一部分扩展缺口，但驱动本身缺能力时仍会失败。
:::
