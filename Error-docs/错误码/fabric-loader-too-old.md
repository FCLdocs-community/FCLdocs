---
title: "Fabric Loader 太旧（读不了 Java 25 类）"
fingerprint:
  - "java.lang.IllegalArgumentException: Unsupported class file major version 69"
  - "org.objectweb.asm.ClassReader.<init>"
aliases:
  - "McVersionLookup.fromAnalyzer"
  - "Unsupported class file major version 69"
category: "launcher"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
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

# Fabric Loader 太旧（读不了 Java 25 类）

## 问题表现

启动时在 Fabric 定位游戏版本处崩溃：

```text
java.lang.IllegalArgumentException: Unsupported class file major version 69
	at org.objectweb.asm.ClassReader.<init>(ClassReader.java:196)
	at net.fabricmc.loader.minecraft.McVersionLookup.fromAnalyzer(McVersionLookup.java:150)
```

## 这类日志属于什么

- major version 69 是 Java 25 的 class 文件。
- 不是 Java 太新，而是 Fabric Loader / ASM 太旧，读不了 Java 25 的游戏类。
- 常见于版本 JSON 里塞了 `fabric-loader 0.9.3` / `asm 8.0` 这类旧依赖。

## 解决方法

1. 重新安装该版本的 Fabric Loader（用 0.20.x），不要用 0.9.3 这种旧版。
2. 在启动器里重建对应版本的 Fabric 实例，让 Loader 与 Minecraft 匹配。
3. Java 25 可以保留，旧的是 Loader / ASM。
4. 仍然失败就更新启动器。

## 还解决不了怎么办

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

- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- [Fabric Loader 未初始化](/error/错误码/fabric-loader-not-initialized)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
