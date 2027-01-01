---
title: "模组着色器注册失败（Mixin 回调异常）"
fingerprint:
  - "Invalid shaders/core/rendertype_cloak.json: The call m_166612_ is not cancellable."
  - "Exception caught during firing event: Invalid shaders/core/rendertype_cloak.json"
  - "org.spongepowered.asm.mixin.injection.callback.CancellationException: The call m_166612_ is not cancellable."
  - "com.awesomehippo.chamelemobs.client.CloakRenderType register(Lnet/minecraftforge/client/event/RegisterShadersEvent;)V"
aliases:
  - "RegisterShadersEvent"
  - "CloakRenderType"
  - "The call m_166612_ is not cancellable"
  - "handler$bnl000$iris$causeException"
category: "shader"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.20.1"
java_version: "17"
related_mods: [chamelemobs, oculus, iris, embeddium]
count: 1
confidence: "high"
status: "reviewed"
---

# 模组着色器注册失败（Mixin 回调异常）

## 问题表现

游戏加载资源时崩溃，日志类似：

```text
[Render thread/ERROR]: Exception caught during firing event: Invalid shaders/core/rendertype_cloak.json: The call m_166612_ is not cancellable.
Caught exception during event net.minecraftforge.client.event.RegisterShadersEvent dispatch for modid chamelemobs
Caused by: org.spongepowered.asm.mixin.injection.callback.CancellationException: The call m_166612_ is not cancellable.
```

## 这类日志属于什么

这是 **模组注册自己的着色器时失败**，不是光影包编译失败。

- Chamelemobs 在 `RegisterShadersEvent` 中注册 `rendertype_cloak`。
- 创建 `ShaderInstance` 时进入 `Program.m_166612_`，Iris 注入的回调尝试取消调用。
- 但该方法不允许取消，于是 Mixin 抛出 `CancellationException`。
- 外层显示为“Invalid shaders/...”，实际直接原因是 **Mixin 回调行为冲突**。

日志里即使写着 `ShaderInstance`，也不等于 GLSL 编译或链接错误。先看 `Caused by` 中的 `not cancellable`。

## 可能原因

1. Chamelemobs 与 Oculus/Iris 的版本组合不兼容。
2. Iris 对 `Program.m_166612_` 的注入和当前游戏、Forge 或其他渲染模组不匹配。
3. 混装多个渲染优化分支，或 Embeddium/Oculus 等模组版本不一致。
4. 日志中的 `Shaders are disabled` 只表示光影包被关闭，不代表这些注入不会运行。

## 排查步骤

1. 核对 Chamelemobs、Oculus/Iris、Embeddium 是否都支持 Minecraft 1.20.1 和当前 Forge 小版本。
2. 更新或回退到相互兼容的版本；不要只更新其中一个。
3. 在备份实例中暂时移除 Chamelemobs，验证是否恢复。
4. 若需要 Chamelemobs，再暂时移除 Oculus/Iris 做对照，确认是哪一个组合触发。
5. 删除重复的渲染优化分支，只保留一套。
6. 仍复现时，把完整 `Caused by` 段和模组版本列表反馈给相关作者。

## 还解决不了怎么办

请提供完整 `RegisterShadersEvent` 异常段、`Caused by`、Chamelemobs/Oculus/Iris/Embeddium 版本、Minecraft 与 Forge 版本。

## 相关页面

- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [Mixin 目标类不存在](/error/错误码/mixin-class-target-missing)
- [着色器编译 / 链接失败（光影通用）](/error/错误码/shader-compile-failed)
