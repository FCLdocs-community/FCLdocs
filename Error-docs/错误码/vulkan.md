---
title: "Vulkan 驱动 / 设备问题"
fingerprint:
  - "backend failure message: vk_error_incompatible_driver: error creating instance"
  - "com.mojang.renderpearl.api.device.backendcreationexception: vulkan loader library is missing"
  - "com.mojang.blaze3d.gpudevicelossexception: vk_error_device_lost: failed to wait for semaphore"
  - "com.mojang.renderpearl.api.device.backendcreationexception: vulkan is not supported: installed vulkan doesn't implement the vk_khr_surface extension"
aliases:
  - "com.mojang.renderpearl.api.device.gpudevicelossexception: vk_error_device_lost: failed to present image"
  - "backend failure message: vk_error_incompatible_driver: error creating instance"
  - "java.lang.illegalstateexception: vk_error_initialization_failed: can't compile pipeline minecraft:pipeline/gui_default"
  - "com.mojang.renderpearl.api.device.backendcreationexception: vulkan loader library is missing"
  - "com.mojang.renderpearl.api.device.gpudevicelossexception: vk_error_device_lost: failed to wait for semaphore"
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

# Vulkan 驱动 / 设备问题

## 问题表现

使用 Vulkan 后端或 Zink 时驱动报错、设备丢失。

```text
com.mojang.renderpearl.api.device.backendcreationexception: vulkan is not supported: installed vulkan doesn't implement the vk_khr_surface extension
```


## 可能原因

- Vulkan 驱动不满足要求或崩溃。

## 排查方法

- 看 `VK_ERROR` / `DEVICE_LOST` 与驱动信息。

## 解决方法

1. 切回 OpenGL 渲染后端；手机端不能单独换驱动，更新系统版本或换 MG/Zink。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
