---
title: "Vulkan 设备枚举失败（警告）"
fingerprint:
  - "backend failure message: vk_error_initialization_failed: failed to get number of physical devices"
  - "vk_error_initialization_failed: failed to get number of physical devices"
  - "com.mojang.renderpearl.api.device.backendcreationexception: no vulkan capable devices"
  - "backend failure message: no vulkan capable devices"
  - "backend failure reason: vulkan_no_device"
aliases:
  - "failed to get number of physical devices"
  - "vk_error_initialization_failed"
  - "No Vulkan capable devices"
  - "vulkan_no_device"
keywords:
  - "vk_error_initialization_failed"
  - "no vulkan capable devices"
  - "vulkan_no_device"
category: "vulkan"
severity: "warning"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# Vulkan 设备枚举失败（Backend failure message）

## 问题表现

```text
Backend failure message: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices
```

通常出现在启动阶段，`Description: Initializing game` 或 `Unexpected error`。

## 这类日志属于什么

- Vulkan 后端在枚举物理设备时失败，属于**启动阶段的兼容性/驱动告警**。
- 它经常不是根因：日志里如果有更深的 `Caused by`（oshi/MioLibPatcher、render pipeline、shader、401 等），先处理深层原因。
- 单独出现、且没有更具体异常时，按**警告**处理，不要直接判定为硬件损坏。

## 另一种：No Vulkan capable devices

```text
BackendCreationException: No Vulkan capable devices
Backend failure reason: vulkan_no_device
```

表示当前驱动/Vulkan 实现没有暴露可用的物理设备，游戏会回退 OpenGL（常见是 MobileGlues）。

- 如果回退后能正常进入游戏，这条只是**警告**。
- 如果回退后出现 `Failed to load required shader programs`，真正要处理的是 shader/渲染器问题，见 [启动时必需着色器程序缺失](/error/错误码/runtimeexception)。
- 自定义 Vulkan 驱动（如 purplevk / Turnip）与系统版本不匹配时，也可能报这条；可移除或更新驱动后再试。

## 排查步骤

1. 先搜索日志里的 `Caused by`，找到最内层异常。
2. 如果只有这一行、且卡在 `Initializing game`：切到 OpenGL / Krypton 渲染后端，更新系统版本和 FCL；手机端换 MG / Zink 渲染器（不能单独换 GPU 驱动）。
3. 如果同一份日志里还有 `BackendCreationException`、`render-pipeline-missing`、`shader` 错误，优先按那些错误处理。

## 注意

这条信息说明 Vulkan 设备枚举没成功，但并不等于 Vulkan 一定坏了；多数情况下换后端或更新驱动即可恢复。

## 还解决不了怎么办


请提供：完整堆栈（`Math.floorDiv` 下面的模组行）、复现场景、配置改动。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。
