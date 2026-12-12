---
title: "Sodium 配置缺失（Sodium's config could not be found）"
fingerprint:
  - "java.lang.runtimeexception: sodium's config could not be found; the game is in a broken state most likely caused by an earlier error from another mod. please ch"
  - "java.lang.RuntimeException: Sodium's config could not be found; the game is in a broken state most likely caused by an earlier error from another mod. Please check the game log (latest.log) for any errors first"
aliases:
  - "java.lang.runtimeexception: sodium's config could not be found; the game is in a broken state most likely caused by an earlier error. please check the game log"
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

# Sodium 配置缺失（Sodium's config could not be found）

## 问题表现

启动或进入世界时崩溃，日志里出现：

```text
java.lang.RuntimeException: Sodium's config could not be found; the game is in a broken state most likely caused by an earlier error from another mod. Please check the game log (latest.log) for any errors first
```

## 这类日志属于什么

- 这条消息本身已经说明了原因：**在它之前还有别的模组报错**，导致 Sodium 的配置没有注册成功。
- 它不是让你去删 Sodium，而是让你往上找第一条真正的错误。
- 如果只删 Sodium 配置或重装 Sodium，而不处理前面的错误，通常还会复现。

## 可能原因

1. 另一个模组在初始化/配置阶段崩溃，打断了后续配置注册。
2. Sodium 与某个附属/分支版本不匹配。
3. 配置文件被异常退出写坏。
4. 资源/数据包加载失败，导致客户端初始化提前中断。

## 日志定位

1. 在 `latest.log` 里搜索 `Sodium's config could not be found`。
2. 从这一行往上翻，找第一条 `ERROR`、`FATAL`、`Caused by` 或 `Failed to`。
3. 那条更早的错误才是根因；记录它涉及的模组名。
4. 如果往上没有任何错误，再检查 Sodium 配置目录是否可写。

## 排查步骤

1. 先处理更早的错误，不要先动 Sodium。
2. 如果更早的错误是某个模组初始化失败，按堆栈点名模组更新；仍失败就移除它，或换整合包指定的版本。
3. 确认 Sodium 与游戏版本、加载器、附属版本匹配。
4. 如果配置确实损坏，退出游戏后删除 `config/sodium-options.json` 等 Sodium 配置文件，让它重建。
5. 重启验证。

## 解决方法

### 情况 A：前面的模组错误

按那条错误对应的文章处理。处理完后 Sodium 通常会自动恢复。

### 情况 B：Sodium 配置损坏

备份后删除 Sodium 的配置文件，重新生成。只删配置，不要删整个 Sodium。

### 情况 C：版本不匹配

把 Sodium 及其附属统一到整合包指定版本，不要混装分支。

## 还解决不了怎么办


请提供：`Sodium's config could not be found` 往上 100 行日志、Sodium 版本、完整 mods 列表。只发这一行无法判断前面的根因。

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
- [非法状态（IllegalStateException）](/error/错误码/illegalstateexception)
- [着色器加载 / 编译失败（光影）（通用）](/error/错误码/shader-compile-failed)
