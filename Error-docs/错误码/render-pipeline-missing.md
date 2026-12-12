---
title: "渲染管线缺失（Failed to find or load pipeline）"
fingerprint:
  - "java.lang.illegalstateexception: failed to find or load pipeline minecraft:pipeline/gui_default"
  - "java.lang.illegalstateexception: failed to find or load pipeline minecraft:pipeline/gui"
  - "java.lang.illegalstateexception: unable to initialize quartz gl33core due to missing gl capability, report this error!"
  - "java.lang.IllegalStateException: Failed to find or load pipeline modernui:pipeline/modern_text_gui_normal"
aliases:
  - "java.lang.illegalstateexception: render type punchy_particle_emissive_overlay does not have oit pipelines set up."
  - "java.lang.illegalstateexception: failed to find or load pipeline modernui:pipeline/modern_text_gui_normal"
  - "java.lang.IllegalStateException: Unable to initialize Quartz GL33Core due to missing GL capability, report this error!"
  - "java.lang.IllegalStateException: Render type ... does not have OIT pipelines set up."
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

# 渲染管线缺失（Failed to find or load pipeline）

## 问题表现

启动或渲染界面时崩溃，日志里出现：

```text
java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default
java.lang.IllegalStateException: Failed to find or load pipeline modernui:pipeline/modern_text_gui_normal
java.lang.IllegalStateException: Unable to initialize Quartz GL33Core due to missing GL capability, report this error!
java.lang.IllegalStateException: Render type ... does not have OIT pipelines set up.
```

## 这类日志属于什么

- 属于渲染管线/核心着色器没有正确注册。
- `minecraft:pipeline/gui` 是原版界面管线；`modernui:` 是 ModernUI 的管线；`Quartz`/`OIT` 则与特定渲染模组有关。
- 常见于渲染模组、界面模组、光影加载器或资源包替换了核心着色器。

## 可能原因

1. 渲染/界面模组与当前游戏版本不匹配。
2. 多个渲染模组同时替换核心管线（ModernUI、Sodium 分支、光影加载器等）。
3. 显卡/驱动不支持所需的 OpenGL 能力（例如缺少 compute/GL 特性）。
4. 资源包替换了核心 shader，但版本不对。
5. 模组初始化失败，导致管线没有注册。

## 日志定位

1. 看 `pipeline` 前面的命名空间：`minecraft:` 是原版，`modernui:` 等是模组。
2. 搜索日志前面的 `Failed to initialize`、`OpenGL`、`GL capability`、`Shader` 错误。
3. 看崩溃报告 `Description`，判断是启动、界面渲染还是世界渲染阶段。
4. 记录显卡型号和 OpenGL 版本。

## 排查步骤

1. 先移除最近添加的界面/渲染模组测试。
2. 关闭光影和资源包，确认是否恢复。
3. 更新渲染模组到与游戏版本匹配的版本，避免混装分支。
4. 更新显卡驱动；如果显卡太旧，降低渲染要求或换后端。
5. 如果错误点名 Quartz/ModernUI，优先更新或移除对应模组。

## 解决方法

### 情况 A：模组版本不匹配

更新/更换渲染模组。不要跨游戏版本直接复制。

### 情况 B：多个渲染模组冲突

只保留一套渲染优化和界面模组，删除重复替换管线的模组。

### 情况 C：GL 能力不足

手机端不能单独换 GPU 驱动；先更新系统版本，关闭高级渲染或换 MG / Zink。

## 还解决不了怎么办


请提供：完整日志、显卡型号/驱动版本、OpenGL 版本、渲染模组列表、复现阶段。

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

- [渲染线程违规（RenderSystem called from wrong thread / render pass）](/error/错误码/illegal-state-render-thread)
- [着色器加载 / 编译失败（光影）（通用）](/error/错误码/shader-compile-failed)
- [非法状态（IllegalStateException）](/error/错误码/illegalstateexception)
