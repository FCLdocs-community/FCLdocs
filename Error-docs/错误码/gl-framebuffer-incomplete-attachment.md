---
title: "帧缓冲附件不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）"
fingerprint:
  - "java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT"
  - "RenderTarget.checkStatus(RenderTarget.java:159)"
  - "RenderTarget.createBuffers(RenderTarget.java:131)"
aliases:
  - "GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT"
  - "INCOMPLETE_ATTACHMENT"
  - "RenderTarget.enableStencil"
  - "RenderTarget.createBuffers"
category: "render"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.21.1"
java_version: "21"
related_mods: [iris, sodium, veil, immediatelyfast, gpumemleakfix]
count: 1
confidence: "high"
status: "reviewed"
---

# 帧缓冲附件不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）

## 问题表现

调整窗口大小或渲染目标时崩溃，日志类似：

```text
java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT
  at com.mojang.blaze3d.pipeline.RenderTarget.checkStatus(RenderTarget.java:159)
  at com.mojang.blaze3d.pipeline.RenderTarget.createBuffers(RenderTarget.java:131)
  at com.mojang.blaze3d.pipeline.RenderTarget._resize(RenderTarget.java:56)
  at com.mojang.blaze3d.pipeline.RenderTarget.resize(RenderTarget.java:45)
  at com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:284)
```

## 这类日志属于什么

这是 **帧缓冲附件配置不完整**，不是 `GL_FRAMEBUFFER_UNSUPPORTED`。

- 游戏创建或调整颜色、深度、模板附件后，检查帧缓冲是否可用。
- `INCOMPLETE_ATTACHMENT` 表示附件本身没有完整、正确地挂接。
- 本次日志发生在 `RenderTarget.enableStencil` 的调整大小流程中，并涉及 Iris、Sodium、Veil 等渲染模组的 Mixin。
- 它不等同于“显卡完全不支持帧缓冲”，也不能仅凭这一行断定是 TACZ 或某一个模组单独造成。

## 可能原因

1. 渲染模组或渲染器在创建、调整、销毁附件时状态不一致。
2. Iris、Sodium、Veil、ImmediatelyFast 等版本不配套。
3. 当前渲染器对深度/模板附件或窗口调整的处理有问题。
4. 光影包或资源包引入了当前组合无法正确处理的渲染流程。

## 排查步骤

1. 记录崩溃发生在启动、调整窗口大小还是进入世界时。
2. 更新或回退 Iris、Sodium 等渲染模组，确认它们支持当前游戏版本。
3. 在备份实例中暂时关闭光影，再逐个停用 Veil、ImmediatelyFast 等渲染模组做对照。
4. 换用设备支持且版本匹配的渲染器测试，例如 MobileGlues 或 Zink；不要混用多个渲染器。
5. 重新启动游戏后再调整窗口大小，确认是否只在连续调整大小时出现。
6. 仍复现时，保留完整堆栈和模组版本列表，反馈给渲染模组作者。

## 相关页面

- [帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）](/error/错误码/gl-framebuffer-unsupported)
- [着色器编译 / 链接失败（光影通用）](/error/错误码/shader-compile-failed)
- [渲染管线缺失](/error/错误码/render-pipeline-missing)
