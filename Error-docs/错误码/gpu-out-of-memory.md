---
title: "GPU 显存不足（GpuOutOfMemoryException）"
fingerprint:
  - "com.mojang.renderpearl.api.device.gpuoutofmemoryexception: could not allocate buffer"
  - "com.mojang.renderpearl.api.device.gpuoutofmemoryexception: could not allocate texture"
  - "com.mojang.renderpearl.api.device.GpuOutOfMemoryException: Could not allocate buffer of ..."
  - "com.mojang.renderpearl.api.device.GpuOutOfMemoryException: Could not allocate texture of 2048x2048"
aliases:
  - "java.util.concurrent.completionexception: com.mojang.renderpearl.api.device.gpuoutofmemoryexception: could not allocate texture of 2048x2048"
  - "caused by: com.mojang.renderpearl.api.device.gpuoutofmemoryexception: could not allocate buffer"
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

# GPU 显存不足（GpuOutOfMemoryException）

## 问题表现

渲染时崩溃或黑屏，日志里出现：

```text
com.mojang.renderpearl.api.device.GpuOutOfMemoryException: Could not allocate buffer of ...
com.mojang.renderpearl.api.device.GpuOutOfMemoryException: Could not allocate texture of 2048x2048
```

## 这类日志属于什么

- 属于显卡显存分配失败。
- `Could not allocate buffer/texture` 后面通常有大小和用途（Sodium、UberBuffer、贴图）。
- 常见于高分辨率材质、光影、超大渲染距离、多个渲染模组同时占用显存。

## 可能原因

1. 显存不足：高分辨率、光影、高渲染距离、大材质包。
2. 渲染模组/图形后端与设备能力不匹配。
3. 显卡驱动问题或显存被其他程序占用。
4. 多个渲染模组重复分配大缓冲。
5. 集成显卡/移动设备显存有限。

## 日志定位

1. 看 `Could not allocate` 后面的大小与对象（buffer/texture）。
2. 看日志里是否有 `Sodium`、`UberBuffer`、`Iris` 等渲染模组。
3. 记录显卡型号、显存、是否开光影。
4. 看崩溃发生在进入世界、切换维度还是打开界面。

## 排查步骤

1. 降低分辨率、渲染距离、模拟距离。
2. 关闭光影，换轻量材质包。
3. 移除重复的渲染优化模组，只保留一套。
4. 更新显卡驱动。
5. 关闭其他占用显存的程序。

## 解决方法

### 情况 A：显存不足

降低画质/渲染距离，关闭光影或大材质包。

### 情况 B：渲染模组冲突

核对渲染模组的兼容性，暂时停用重复或冲突的渲染优化模组。

### 情况 C：驱动/设备限制

先降低分辨率和渲染距离、关闭光影与高分辨率材质。若仍分配失败，可尝试其他受支持的渲染器，并检查系统或显卡驱动更新。

## 还解决不了怎么办


请提供：显卡型号/显存、驱动版本、光影与材质包、渲染模组列表、完整日志。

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

- [内存不足（OutOfMemoryError）](/error/错误码/out-of-memory-heap)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
- [渲染线程违规（RenderSystem called from wrong thread / render pass）](/error/错误码/illegal-state-render-thread)
