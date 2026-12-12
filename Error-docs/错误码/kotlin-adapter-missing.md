---
title: "缺少 Kotlin 语言适配器（Fabric / Forge）"
fingerprint:
  - "caused by: java.lang.exception: could not find adapter 'kotlin' (mod zoomify!)"
  - "caused by: java.util.serviceconfigurationerror: net.minecraftforge.forgespi.language.imodlanguageprovider: provider dev.nyon.klf.kotlinlanguageprovider not foun"
  - "Caused by: java.util.ServiceConfigurationError: net.minecraftforge.forgespi.language.IModLanguageProvider: Provider dev.nyon.klf.KotlinLanguageProvider not found"
aliases:
  - "java.lang.exception: could not find adapter 'kotlin' (mod zoomify!)"
  - "java.util.serviceconfigurationerror: net.minecraftforge.forgespi.language.imodlanguageprovider: provider dev.nyon.klf.kotlinlanguageprovider not found"
  - "ServiceConfigurationError: com.github.exopandora.shouldersurfing.api... Provider ... not found"
  - "ServiceConfigurationError: mezz.jei... Provider ... not found"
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

# 缺少 Kotlin 语言适配器（Fabric / Forge）

## 问题表现

启动失败，日志里出现以下之一：

**Fabric：**

```text
Caused by: java.lang.Exception: Could not find adapter 'kotlin' (mod zoomify!)
```

**Forge / NeoForge：**

```text
Caused by: java.util.ServiceConfigurationError: net.minecraftforge.forgespi.language.IModLanguageProvider: Provider dev.nyon.klf.KotlinLanguageProvider not found
```

括号里的 `zoomify` 或 `KotlinLanguageProvider` 都表示：有模组是用 Kotlin 写的，但当前加载器没有 Kotlin 语言适配器。

## 这类日志属于什么

- Fabric：缺 `fabric-language-kotlin`。
- Forge/NeoForge：缺 `Kotlin for Forge`（KLF）或版本不匹配。
- 不是 Java 版本问题，也不是 Kotlin 模组本身一定损坏。

## 可能原因

1. 只装了 Kotlin 模组，没有装语言适配器。
2. 适配器版本与 Minecraft/加载器不匹配。
3. 前置被禁用或放错 mods 目录。
4. 整合包漏打包了 Kotlin 前置。
5. 混用了 Fabric 与 Forge 的 Kotlin 前置（装错平台）。

## 日志定位

1. Fabric 看括号里的模组名；Forge 看 `Provider ... KotlinLanguageProvider`。
2. 在 mods 列表里搜索 `fabric-language-kotlin`、`kotlinforforge`、`klf`。
3. 看日志前面是否加载了对应前置。
4. 记录加载器（Fabric/Forge/NeoForge）和游戏版本。

## 排查步骤

1. 确认加载器类型，安装对应平台的 Kotlin 前置。
2. 版本要与游戏和加载器匹配。
3. 确认它不是 `.disabled`，且在 mods 根目录。
4. 更新 Kotlin 模组到与前置匹配的版本。
5. 如果不需要该模组，直接删除它。

## 解决方法

### 情况 A：Fabric 缺适配器

安装 `fabric-language-kotlin`。

### 情况 B：Forge/NeoForge 缺 KLF

安装/更新 `Kotlin for Forge`（KotlinLanguageProvider 由它提供）。

### 情况 C：版本不匹配

更新/回退 Kotlin 前置，直到与 Kotlin 模组要求一致。

### 情况 D：不需要该模组

删除对应 Kotlin 模组即可。

## 注意：不是所有 ServiceConfigurationError 都是 Kotlin

如果日志是：

```text
ServiceConfigurationError: com.github.exopandora.shouldersurfing.api... Provider ... not found
ServiceConfigurationError: mezz.jei... Provider ... not found
```

那是对应模组自己的服务提供者缺失，应更新该模组，不要盲目安装 Kotlin 前置。

## 还解决不了怎么办


请提供：完整日志、加载器类型、Kotlin 前置版本、游戏版本、mods 列表。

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [Fabric 入口点错误](/error/错误码/fabric-entrypoint)
- [缺少前置模组](/error/错误码/mod-dependency-missing)
