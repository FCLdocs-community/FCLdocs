---
title: "模组列表里找不到依赖模组（mod with id ... not found in modlist）"
fingerprint:
  - "java.lang.nullpointerexception: mod with id iris not found in modlist"
  - "java.lang.nullpointerexception: mod with id sodium_extra not found in modlist"
  - "java.lang.nullpointerexception: mod with id reeses_sodium_options not found in modlist"
aliases:
  - "java.lang.nullpointerexception: mod with id sodium not found in modlist"
  - "java.lang.nullpointerexception: mod with id chunksfadein not found in modlist"
category: "mods"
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

# 模组列表里找不到依赖模组（mod with id ... not found in modlist）

## 问题表现

启动或进入世界时崩溃，日志里出现类似：

```text
java.lang.NullPointerException: Mod with id iris not found in modlist
java.lang.NullPointerException: Mod with id sodium_extra not found in modlist
```

这里的 `iris`、`sodium_extra` 是模组 ID，不是 Java 包名。它的意思是：某个模组按 ID 去查另一个模组，但加载器说这个模组不在本次加载列表里。

## 这类日志属于什么

- 属于模组依赖/安装问题，不是显卡或 Java 安装问题。
- 常见于光影或优化模组的附属：Iris 附属找不到 Iris，Sodium 附属找不到 Sodium Extra。
- 如果只是某一两个附属报这个错，通常删除该附属或补上前置即可，不需要重装整个游戏。

## 可能原因

1. 只装了附属模组，没有装它依赖的主体模组（例如只装 Sodium Extra，没有 Sodium）。
2. 前置模组被禁用、放进了错误的 mods 文件夹，或换了启动器/整合包实例。
3. 前置模组版本太旧，附属要求的模组 ID 在该版本里不存在。
4. 客户端和服务端模组不一致：某一端缺少前置。

## 日志定位

1. 记下 `mod with id` 后面的 ID，例如 `iris`、`sodium_extra`、`reeses_sodium_options`。
2. 在日志前面的 `Found mod file` 或模组列表里搜索这个 ID，确认它到底有没有被加载。
3. 如果列表里有同名模组但 ID 不同，说明装的不是这个附属要求的那一个。
4. 往上看第一个 `Caused by`，它通常会指出是哪个模组在查询这个 ID。

## 排查步骤

1. 先确认游戏版本、加载器（Forge / NeoForge / Fabric）和附属模组要求一致。
2. 打开 mods 文件夹，确认主体模组和附属模组都在，且没有被改名成 `.disabled`。
3. 如果确实缺主体模组，安装与当前游戏版本匹配的版本；不要只装附属。
4. 如果主体模组已经存在，检查是不是装成了另一套分支（例如不同作者维护的 Sodium 分支），ID 对不上。
5. 如果这个附属不是必需的，直接删除附属模组，通常就能进入游戏。

## 解决方法

### 情况 A：缺少主体模组

补装日志里点名的模组 ID 对应的主体模组。例如：

- `iris`：安装 Iris（或整合包指定的光影加载器）。
- `sodium_extra`：安装 Sodium Extra，并确认 Sodium 已安装。
- `reeses_sodium_options`：安装 Reese's Sodium Options，并确认 Sodium 已安装。

安装后版本必须与当前 Minecraft 版本、加载器版本匹配。

### 情况 B：模组存在但 ID 对不上

删除旧的或重复的附属，换回整合包作者指定的版本。不要同时放两个功能相同、ID 不同的优化模组。

### 情况 C：只有客户端报错

检查服务端是否也装了对应前置。纯客户端模组不要放到服务端，服务端模组也不要在客户端缺失。

## 还解决不了怎么办


请提供：完整 `latest.log`、`mods` 文件夹截图、游戏版本和加载器版本。重点保留报错前 50 行，那里通常能看到实际加载了哪些模组。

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

- [重复模组与配置加载失败](/error/错误码/configfiletypehandler-configloadingexception)
- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [找不到类（ClassNotFoundException）](/error/错误码/classnotfoundexception)
