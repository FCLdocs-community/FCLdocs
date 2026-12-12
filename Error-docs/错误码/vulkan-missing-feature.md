---
title: "Vulkan 缺少必需特性（Device missing capabilities）"
fingerprint:
  - "com.mojang.renderpearl.api.device.backendcreationexception: device missing capabilities"
  - "device [<...>] does not support required features from featureset [<...>], missing: [<...>]"
  - "device [<...>] does not support required extensions from featureset [<...>], missing: [<...>]"
  - "vk_error_feature_not_present"
  - "device[gpu] does not have required feature[fillmodenonsolid]"
aliases:
  - "Device missing capabilities"
  - "does not support required features from FeatureSet"
  - "does not support required extensions from FeatureSet"
  - "VK_EXT_vertex_attribute_divisor"
  - "VK_KHR_dynamic_rendering"
  - "VK_KHR_synchronization2"
  - "fillModeNonSolid"
keywords:
  - "device missing capabilities"
  - "required features"
category: "vulkan"
severity: "crash"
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

# Vulkan 缺少必需特性（Device missing capabilities）

## 问题表现

```text
Device [Mali-G57 MC2] does not support required features from FeatureSet [Minecraft base required], missing:
[VkPhysicalDeviceVertexAttributeDivisorFeaturesEXT.vertexAttributeInstanceRateDivisor, VkPhysicalDeviceFeatures2.multiDrawIndirect]

Device [Mali-G57 MC2] does not support required extensions from FeatureSet [Minecraft base required], missing:
[VK_EXT_vertex_attribute_divisor]

com.mojang.renderpearl.api.device.BackendCreationException: Device missing capabilities
```

随后通常出现 `Description: Initializing game` 和 `Game crashed`。

## 这类日志属于什么

- **这是真正的崩溃原因**：设备的 Vulkan 驱动不支持 Minecraft/RenderPearl 要求的特性或扩展。
- 常见缺失项：
  - `VkPhysicalDeviceSynchronization2Features.synchronization2`
  - `VkPhysicalDeviceDynamicRenderingFeatures.dynamicRendering`
  - `VkPhysicalDeviceFeatures2.multiDrawIndirect`
  - `VkPhysicalDeviceVertexAttributeDivisorFeaturesEXT.vertexAttributeInstanceRateDivisor`
  - `VK_KHR_dynamic_rendering`、`VK_KHR_synchronization2`、`VK_EXT_vertex_attribute_divisor`
- 多见于 Mali、老 AMD 核显、部分移动端 GPU。

## 排查步骤

1. 确认日志里有 `Device ... does not support required features/extensions` 和 `Device missing capabilities`。
2. **换图形后端**：FCL 版本设置 → 渲染 → 图形后端选 `opengl`；渲染器可试 MG / KW / Zink。
3. 降低 Minecraft 版本，或使用不要求这些 Vulkan 特性的版本。
4. 这不是模组冲突，装/删模组通常无效。

## 实战补充（玩到一半渲染帧崩溃：Failed to wait for frame completion）

有些设备不会在启动时直接崩，而是先带着缺失特性进去，玩一段时间后在渲染帧提交时崩：

```text
Device [Mali-G57 MC2] does not support required features ... missing: [...]
Device ... does not support required extensions ... missing: [...]
```

游戏正常运行几十分钟后：

```text
java.lang.IllegalStateException: Failed to wait for frame completion
	at com.mojang.renderpearl.backend.opengl.GlCommandEncoder.submit(GlCommandEncoder.java:87)
	at com.mojang.renderpearl.frontend.FrontendCommandEncoder.submit(FrontendCommandEncoder.java:49)
	at net.minecraft.client.Minecraft.renderFrame(Minecraft.java:1399)
```

崩溃报告里再确认一遍：

```text
Backend failure message: Device missing capabilities
Backend failure reason: vulkan_missing_extension
```

这还是同一个问题：DirectVulkan / Magma 后端依赖的特性设备并不完整，启动时只是警告，真正提交渲染帧时才失败。

处理：

1. 在 FCL 版本设置 → 渲染 → 图形后端选 `opengl`；渲染器用 MG 或 KW，不要继续用 Magma 的 DirectVulkan。
2. 日志里的 `Realms 401`、`Friends service unauthorized`、皮肤 404、Netty NPE 都是联机/网络警告，与这次渲染帧崩溃无关。

更多图形后端说明见 [Vulkan 报错](/SuperDocs/报错解决/Vulkan报错)。

## 注意

- 和 `vk_error_initialization_failed: failed to get number of physical devices` 不同：那条通常只是警告；缺少 required feature 这条会直接导致后端创建失败。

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
