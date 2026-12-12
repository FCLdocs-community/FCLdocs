---
title: "Vulkan 渲染超时（等待 VK semaphore）"
fingerprint:
  - "java.lang.IllegalStateException: 6s timeout reached when waiting for VK semaphore: Queue"
  - "net.minecraft.ReportedException: Render Frame"
  - "VulkanCommandEncoder.submit(VulkanCommandEncoder.java:280)"
aliases:
  - "VK semaphore 超时"
  - "Vulkan 渲染卡死"
  - "Render Frame ReportedException"
category: "render"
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

# Vulkan 渲染超时（等待 VK semaphore）

## 问题表现

使用 Vulkan 图形后端时，渲染线程等信号量（VK semaphore）超过 6 秒，抛出台阶异常后整局退出：

```text
net.minecraft.ReportedException: Render Frame
Caused by: java.lang.IllegalStateException: 6s timeout reached when waiting for VK semaphore: Queue 0x...
	at com.mojang.renderpearl.backend.vulkan.VulkanCommandEncoder.submit(...)
```

日志前面通常有 `Using graphics backend Vulkan` 和驱动版本。属于新版 Vulkan 后端的等待超时，不是某个模组的 Java 异常。

## 解决方法

1. 启动器图形设置里从 Vulkan 切回 OpenGL（或反过来验证），重启。
2. 手机端不能单独换 GPU 驱动；更新系统版本，或直接切回 OpenGL。
3. 降低渲染距离、关闭光影和 VSync 后再试。
4. 仍复现就用 OpenGL 实例运行；Vulkan 后端在 26.x 早期版本还不稳定。
