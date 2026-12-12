---
title: "反射库初始化失败（BurningWave / ToolFactory，TIL）"
fingerprint:
  - "io.github.toolfactory.jvm.util.ObjectProvider$BuildingException"
  - "java.lang.NoClassDefFoundError: Could not initialize class org.burningwave.core.assembler.StaticComponentContainer"
aliases:
  - "ObjectProvider$BuildingException: Exception occurred while retrieving the implementation of class"
  - "ServiceConfigurationError: net.minecraftforge.forgespi.locating.IModLocator: Provider mods.thecomputerizer.theimpossiblelibrary.forge.core.bootstrap.TILServiceLauncherForge could not be instantiated"
keywords:
  - "objectprovider$buildingexception"
  - "burningwave"
  - "theimpossiblelibrary"
  - "imodlocator"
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
  - "theimpossiblelibrary"
confidence: "medium"
status: "reviewed"
---

# 反射库初始化失败（BurningWave / ToolFactory，TIL）

## 问题表现

游戏还没进入主界面就退出，日志里能看到反射库构建失败，随后模组定位器（IModLocator）无法实例化：

```text
ObjectProvider$BuildingException: Exception occurred while retrieving the implementation of class io.github.toolfactory.jvm.function.catalog.GetDeclaredFieldsFunction (jvm architecture: x64, jvm version: 17, jvm vendor: N/A)
...
Failed to load mod locator list
java.util.ServiceConfigurationError: net.minecraftforge.forgespi.locating.IModLocator: Provider mods.thecomputerizer.theimpossiblelibrary.forge.core.bootstrap.TILServiceLauncherForge could not be instantiated
```

## 可能原因

- 某个模组依赖 BurningWave / ToolFactory 反射库去改 JDK 内部结构，当前 Java 或平台不兼容（常见于 Java 17 与 AArch64 / Android）。
- 反射库把运行环境识别成 `x64`，而设备实际是 `aarch64`，native 实现加载失败。
- 用到这个反射库的模组版本过旧，没适配当前加载器或 Java。

## 排查方法

- 在日志里搜 `ObjectProvider$BuildingException`、`Could not initialize class org.burningwave`。
- 看 `LAYER .../theimpossiblelibrary@...` 或 `Moving module theimpossiblelibrary`，确认是哪个模组。
- 对比日志开头的 `OS Linux arch aarch64` 与报错里的 `jvm architecture`。

## 解决方法

1. 先移除日志里点名的那个用到 BurningWave 的模组，确认游戏能正常启动。
2. 把 FCL 里该版本使用的 Java 换回加载器推荐的大版本（1.20.1 Forge 用 Java 17），不要用 Java 21/25 跑老模组。
3. 确认设备架构是 arm64，反射库对 Android / AArch64 的兼容性差，尽量用 Java 17 且不要加自定义 JVM 架构参数。
4. 如果这个模组只是别的前置库，同时更新依赖它的模组，或等作者适配新版 Java。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. `ObjectProvider$BuildingException` 那一行完整内容
> 2. 日志开头 `OS ... arch ...` 与 `java version`
> 3. 完整 mods 列表
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- [缺失前置模组](/error/错误码/mod-dependency-missing)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
