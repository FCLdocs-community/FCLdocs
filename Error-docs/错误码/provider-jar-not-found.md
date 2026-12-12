---
title: "缺少 jar 文件系统提供者（ProviderNotFoundException: jar）"
fingerprint:
  - "java.nio.file.ProviderNotFoundException: Provider \"jar\" not found"
aliases:
  - "FileSystems.getFileSystem"
  - "FileSystemReference.open"
category: "java"
severity: "blocking"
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
related_mods:
confidence: "high"
status: "reviewed"
---

# 缺少 jar 文件系统提供者（ProviderNotFoundException: jar）

## 问题表现

Fabric/启动器启动失败：

```text
Caused by: java.nio.file.ProviderNotFoundException: Provider "jar" not found
at java.base/java.nio.file.FileSystems.getFileSystem(FileSystems.java:238)
at net.fabricmc.loader.impl.lib.tinyremapper.FileSystemReference.open(FileSystemReference.java:71)
```

## 这类日志属于什么

- Java 运行时缺少 `jdk.zipfs` 模块，无法把 jar 当文件系统打开。
- 常见于精简版 JRE、自己裁剪的 Java、某些手机启动器自带运行时。
- 不是模组问题。

## 可能原因

1. 使用的是精简 JRE，删除了 `jdk.zipfs`。
2. Java 版本/发行版不完整。
3. 启动器自带的 Java 运行时缺模块。
4. 手动替换过 `lib/modules`。

## 日志定位

1. 看 `Provider "jar" not found`。
2. 看日志开头的 Java 版本/路径。
3. 确认是否是启动器自带 Java。

## 排查步骤

1. 换用完整 JDK/JRE（官方 Temurin/Zulu 等）。
2. 或在启动参数加入 `--add-modules jdk.zipfs`（仅缺模块时）。
3. 重新安装启动器自带运行时。
4. 不要手动删 Java 的 `lib/modules`。

## 解决方法

### 情况 A：精简 JRE

换一个完整的 64 位 Java 17/21，别用裁剪过的运行时；再重装启动器。

### 情况 B：启动器运行时

更新/重装启动器，或手动指定完整 Java。

## 还解决不了怎么办


请提供：Java 版本与发行版、启动器、完整日志、是否手动替换过 Java。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

