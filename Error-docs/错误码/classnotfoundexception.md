---
title: "找不到类（ClassNotFoundException）（通用）"
fingerprint:
  - "java.lang.ClassNotFoundException: cpw.mods.bootstraplauncher.BootstrapLauncher"
  - "caused by: java.lang.classnotfoundexception"
  - "suppressed: java.lang.classnotfoundexception"
  - "java.lang.classnotfoundexception:"
  - "Caused by: java.lang.ClassNotFoundException: ..."
  - "Suppressed: java.lang.ClassNotFoundException: ..."
aliases:
  - "Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V#"
  - ": Error loading class: org<path> (java.lang.ClassNotFoundException: org.jetbrains.annotations.ApiStatus$Internal)"
  - ": Error loading class: net<path> (java.lang.ClassNotFoundException: net.minecraft.core.MappedRegistry)"
  - "caused by: java.lang.classnotfoundexception:"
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
mc_version: "1.20.1"
java_version: "17"
related_mods: []
count: 2756
confidence: "high"
status: "reviewed"
---

# 找不到类（ClassNotFoundException）（通用）

## 问题表现

日志里出现：

```text
Caused by: java.lang.ClassNotFoundException: ...
Suppressed: java.lang.ClassNotFoundException: ...
```

冒号后面是缺失的完整类名。

> 如果日志只是 `[Mixin/WARN] Error loading class ...` 且游戏成功进入，通常是可选 mixin 目标缺失，可忽略；只有 `Caused by` 导致启动失败时才需要处理。

## 这篇文章负责什么

- 只负责**初步识别**：判断缺失的类属于原版、模组、库，还是可选 mixin 目标。
- 已有独立专题的情况，请优先看专题：
  - `customskinloader.fake.itf.IFakeIResourceManager` → [CustomSkinLoader 版本不匹配](/error/错误码/classnotfound-customskinloader)
  - `net.minecraft.core.MappedRegistry`、`Overlay`、`LoadingOverlay`、`Main` → [找不到原版类](/error/错误码/classnotfound-vanilla-version)
  - `The specified mixin ... was not found` → [Mixin 目标类/方法不存在](/error/错误码/mixin-class-target-missing)
  - `cpw.mods.bootstraplauncher.BootstrapLauncher` → [Forge 启动器类缺失](/error/错误码/classnotfound-bootstraplauncher)
  - `zone.rong.mixinbooter.IEarlyMixinLoader` → 缺少 MixinBooter，见下方补充

## 先判断缺失的类属于谁

1. `net.minecraft.*`、`com.mojang.*`：原版类。多数是模组与游戏版本不匹配，或版本文件损坏。
2. `org.lwjgl.*`、`oshi.*`、`com.google.*`：库。常见于库缺失或版本冲突。
3. `net.fabricmc.*`、`net.minecraftforge.*`、`cpw.mods.*`：加载器/安装问题。
4. 其他包名：可能属于模组或库。结合调用方、模组列表和加载器提示确认来源。
5. `org.jetbrains.annotations.*`：编译期注解库，通常不影响运行；若导致崩溃，说明模组打包不完整。

## 日志定位

1. 复制完整类名。
2. 看它是 `Caused by` 还是 `[Mixin/WARN] Error loading class`。后者可能只是可选目标警告。
3. 看缺失类下面一层堆栈，谁在加载它。
4. 看日志开头的游戏/加载器版本。

## 排查步骤

1. 如果只是 `Error loading class` 警告且游戏能进，先更新相关模组，不必重装。
2. 如果是 `Caused by` 且启动失败，查看异常栈中的调用方，并检查后续是否有明确的前置缺失提示。
3. 检查是否混装不同游戏版本的模组。
4. 重新下载报错涉及的模组，排除 jar 损坏。
5. 仍失败时用折半法定位。

## 解决方法

### 情况 A：缺模组/库

加载器明确列出缺失前置时，安装支持当前 Minecraft 和加载器、且满足日志版本范围的前置。

### 情况 B：版本不匹配

换用当前游戏版本的模组；不要跨版本复制。

### 情况 C：加载器/安装损坏

重新安装 Forge/NeoForge/Fabric，或按专题文章处理。

## 实战补充（缺少 MixinBooter）

日志是：

```text
java.lang.NoClassDefFoundError: zone/rong/mixinbooter/IEarlyMixinLoader
Caused by: java.lang.ClassNotFoundException: zone.rong.mixinbooter.IEarlyMixinLoader
```

这是 1.12.2 Forge 的 coremod 在启动时找不到 MixinBooter。

处理：

1. 下载对应 1.12.2 / Forge 版本的 MixinBooter，放进 mods 文件夹。
2. 删除重复的 MixinBooter 或 MixinBootstrap，只保留一个版本。

## 还解决不了怎么办


请提供：完整类名、完整日志、游戏/加载器版本、mods 列表、是警告还是崩溃。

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

- [找不到原版类（MappedRegistry / Overlay / Main）](/error/错误码/classnotfound-vanilla-version)
- [CustomSkinLoader 版本不匹配（IFakeIResourceManager）](/error/错误码/classnotfound-customskinloader)
- [Mixin 目标类/方法不存在](/error/错误码/mixin-class-target-missing)
- [类链接 / 字节码错误（LinkageError、VerifyError 等）](/error/错误码/linkageerror)
