---
title: "除零错误（ArithmeticException: / by zero）"
fingerprint: "java.lang.ArithmeticException: / by zero"
aliases:
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.20.1"
java_version: "17"
related_mods:
count: 43
confidence: "high"
status: "reviewed"
---

# 除零错误（ArithmeticException: / by zero）

## 问题表现

崩溃：

```text
java.lang.ArithmeticException: / by zero
at java.lang.Math.floorDiv(Math.java:1225)
at net.minecraft.util.Mth.m_184652_(Mth.java:730)
at net.minecraft.client.gui.GuiGraphics.m_280358_(GuiGraphics.java:441)
```

## 这类日志属于什么

- 某个计算除了 0。常见于界面缩放、进度条、动画、模组数值计算。
- 需要看 `Math.floorDiv` 下面第一段模组包名，才能确定是谁。

## 可能原因

1. 模组把宽度/高度/进度算成了 0 再拿去做除数。
2. GUI 缩放/窗口尺寸异常（0 或极小）。
3. 配置项为 0 导致除零。
4. 模组自身 bug。

## 日志定位

1. 看 `at TRANSFORMER/模组名` 的第一行，这是触发模组。
2. 看崩溃报告 `Description`：`Rendering overlay`、`Ticking entity` 等。
3. 看最近是否改过 GUI 缩放/分辨率/配置。

## 排查步骤

1. 重置 GUI 缩放和窗口尺寸。
2. 更新触发模组。
3. 检查相关配置是否被设为 0。
4. 仍复现时移除该模组。

## 解决方法

### 情况 A：界面尺寸异常

恢复默认 GUI 缩放/分辨率。

### 情况 B：模组 bug

按堆栈点名的模组更新到同一游戏版本；仍崩溃就移出它，再恢复默认 GUI 缩放/分辨率复测。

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

