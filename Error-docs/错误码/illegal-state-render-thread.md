---
title: "渲染线程违规（RenderSystem called from wrong thread / render pass）"
fingerprint:
  - "java.lang.illegalstateexception: rendersystem called from wrong thread"
  - "java.lang.illegalstateexception: close the existing render pass before performing additional commands"
  - "java.lang.illegalstateexception: preparedframe already in use"
aliases:
  - "java.lang.illegalstateexception: not building!"
  - "java.lang.illegalstateexception: pose stack not empty"
  - "java.lang.illegalstateexception: image is not allocated."
  - "java.lang.IllegalStateException: PreparedFrame already in use"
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

# 渲染线程违规（RenderSystem called from wrong thread / render pass）

## 问题表现

渲染阶段崩溃，日志里出现以下之一：

```text
java.lang.IllegalStateException: RenderSystem called from wrong thread
java.lang.IllegalStateException: Close the existing render pass before performing additional commands
java.lang.IllegalStateException: PreparedFrame already in use
java.lang.IllegalStateException: Pose stack not empty
java.lang.IllegalStateException: Not building!
java.lang.IllegalStateException: Image is not allocated.
```

这些消息的共同点是：渲染状态被用错了顺序，或从错误的线程调用。

## 这类日志属于什么

- 属于渲染模组/渲染线程问题，不是普通 Java 异常。
- 常见于光影、优化、粒子、界面美化、区块渲染类模组。
- 多发生在进入世界、打开界面、切换维度、截图或关闭游戏时。

## 可能原因

1. 模组在非渲染线程调用渲染 API。
2. 模组没有正确结束上一帧/上一个 render pass，就开始新的绘制。
3. 多个渲染优化模组同时修改同一段渲染流程（例如 Sodium 与它的分支/附属混装）。
4. 光影包或渲染器版本与当前游戏不匹配。
5. 显卡驱动过旧，导致渲染后端行为异常（相对少见，先排查模组）。

## 日志定位

1. 看崩溃报告的 `Description`：`Rendering overlay`、`Render Frame`、`Rendering screen` 能判断阶段。
2. 看 `Caused by` 下第一个模组包名，那通常是直接触发者。
3. 搜日志前面的 `OpenGL`、`Shader`、`Pipeline`、`Sodium`、`Iris`、`Oculus` 相关错误。
4. 如果堆栈里同时出现 Sodium 和 Iris，重点检查两者版本是否配套。

## 排查步骤

1. 先关闭光影/ shader 包，确认是否仍崩溃。
2. 如果关闭光影后恢复，换一个与当前 Iris/Oculus 版本匹配的光影包。
3. 检查是否混装了多个 Sodium 分支或附属，只保留整合包指定的一套。
4. 更新所有渲染类模组，尤其是最近添加的。
5. 如果仍复现，用折半法禁用渲染模组定位。
6. 最后再更新显卡驱动。

## 解决方法

### 情况 A：光影/渲染器不匹配

关闭光影测试；恢复后更换匹配的光影包或 Iris/Oculus 版本。不要同时装两个光影加载器。

### 情况 B：Sodium 分支混装

只保留一套 Sodium 及其配套附属。删除重复的优化模组，使用整合包作者指定的版本。

### 情况 C：某个渲染模组自身问题

更新该模组；仍不行则移除。向作者反馈时附上完整崩溃报告和显卡型号。

## 还解决不了怎么办


请提供：完整崩溃报告、显卡型号与驱动版本、是否使用光影、Sodium/Iris 版本、复现阶段（进世界/开界面/切维度）。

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

- [非法状态（IllegalStateException）](/error/错误码/illegalstateexception)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
- [着色器加载 / 编译失败（光影）（通用）](/error/错误码/shader-compile-failed)
