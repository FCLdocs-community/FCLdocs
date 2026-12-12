---
title: "找不到原版类（MappedRegistry / Overlay / Main）——模组与游戏版本不匹配"
fingerprint:
  - "[main/warn]: error loading class: net/minecraft/core/mappedregistry (java.lang.classnotfoundexception: net.minecraft.core.mappedregistry)"
  - "caused by: java.lang.classnotfoundexception: net.minecraft.client.gui.screens.overlay"
  - "caused by: java.lang.classnotfoundexception: net.minecraft.client.gui.screens.loadingoverlay"
  - "java.lang.classnotfoundexception: net.minecraft.client.main.main"
aliases:
  - "[main] [mixin/warn]: error loading class: net/minecraft/client/gui/components/abstractscrollarea (java.lang.classnotfoundexception: net.minecraft.client.gui.com"
  - "caused by: java.lang.classnotfoundexception: net.minecraft.client.gui.screens.loadingoverlay"
  - "[main] [Mixin/WARN]: Error loading class: net/minecraft/client/gui/components/AbstractScrollArea"
  - "java.lang.ClassNotFoundException: net.minecraft.client.main.Main"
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

# 找不到原版类（MappedRegistry / Overlay / Main）——模组与游戏版本不匹配

## 问题表现

日志里出现找不到 `net.minecraft.*` 原版类的错误，例如：

```text
[main/WARN]: Error loading class: net/minecraft/core/MappedRegistry (java.lang.ClassNotFoundException: net.minecraft.core.MappedRegistry)
Caused by: java.lang.ClassNotFoundException: net.minecraft.client.gui.screens.Overlay
Caused by: java.lang.ClassNotFoundException: net.minecraft.client.gui.screens.LoadingOverlay
[main] [Mixin/WARN]: Error loading class: net/minecraft/client/gui/components/AbstractScrollArea
java.lang.ClassNotFoundException: net.minecraft.client.main.Main
```

## 这类日志属于什么

- 属于“模组引用的原版类在当前游戏版本里不存在”。
- 最常见原因是：模组是为另一个 Minecraft 版本编译的，或启动器实际加载的不是你以为的那个版本。
- 注意区分警告和崩溃：`Error loading class` 出现在 `[Mixin/WARN]` 里时，可能只是可选 mixin 目标不存在，游戏仍能启动；只有它后面紧跟崩溃/大量注册失败时，才是致命问题。

## 可能原因

1. 模组与游戏版本不匹配（例如 1.20.1 模组装进 1.21.1）。
2. 启动器实例选错版本，或版本 JSON 指向了错误的客户端 jar。
3. 整合包升级了游戏，但 mods 文件夹还是旧版本的模组。
4. 混装了 Forge/Fabric/NeoForge 不同加载器版本的模组。
5. 手动替换过 `versions` 或 `libraries` 里的文件。

## 日志定位

1. 记下缺失的类名，看它属于哪个原版包：`net.minecraft.core`、`net.minecraft.client.gui`、`net.minecraft.client.main`。
2. 搜索日志开头的 `Minecraft Version`、`Loading Minecraft`、`--version`，确认实际启动版本。
3. 如果缺失的是 `net.minecraft.client.main.Main`，优先怀疑版本安装/启动器配置，而不是某个模组。
4. 看这条错误后面是否紧接 `Failed to load registries`、`Mixin apply failed` 或崩溃报告。

## 排查步骤

1. 确认游戏版本与每个模组的支持版本一致，尤其是最近更新的模组。
2. 在启动器里选择正确实例，检查版本隔离是否开启。
3. 如果刚升级过整合包，先只保留整合包自带的模组测试。
4. 如果缺失 `Main`，用启动器重新安装该版本，不要手动复制客户端 jar。
5. 如果只是 Mixin 的可选目标警告，且游戏能进，可以先不动；但仍建议更新相关模组。

## 解决方法

### 情况 A：模组版本不匹配

在模组发布页选择支持当前 Minecraft 和加载器的版本，替换原文件。模组版本号不一定包含游戏版本号。

### 情况 B：启动器实例/版本错误

在启动器里重新选择实例，确认“游戏版本”不是另一个整合包的版本。必要时重新创建实例。

### 情况 C：版本文件损坏

用启动器重新安装对应版本。缺失 `net.minecraft.client.main.Main` 基本都指向版本文件不完整。

### 情况 D：只是可选 Mixin 警告

更新对应模组即可；如果游戏正常运行，不必为了这一条警告重装。

## 还解决不了怎么办


请提供：日志开头的版本信息、完整 `mods` 列表、缺失类的完整名字、是启动崩溃还是进游戏后崩溃。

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

- [找不到类（ClassNotFoundException）](/error/错误码/classnotfoundexception)
- [Mixin 目标类/方法不存在（The specified mixin ... was not found）](/error/错误码/mixin-class-target-missing)
- [类链接 / 字节码错误（LinkageError、VerifyError 等）](/error/错误码/linkageerror)
