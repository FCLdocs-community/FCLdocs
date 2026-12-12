---
title: "Forge 启动器类缺失（BootstrapLauncher ClassNotFound）"
fingerprint:
  - "java.lang.classnotfoundexception: cpw.mods.bootstraplauncher.bootstraplauncher"
  - "caused by: java.lang.module.findexception: module cpw.mods.securejarhandler not found, required by cpw.mods.bootstraplauncher"
aliases:
  - "exception in thread \"main\" java.lang.illegalaccessexception: class com.modrinth.theseus.minecraftlaunch cannot access class cpw.mods.bootstraplauncher.bootstrap"
  - "java.lang.IllegalAccessException: class com.modrinth.theseus.MinecraftLaunch cannot access class cpw.mods.bootstraplauncher.BootstrapLauncher"
category: "file"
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

# Forge 启动器类缺失（BootstrapLauncher ClassNotFound）

## 问题表现

启动 Forge/NeoForge 时立即失败：

```text
java.lang.ClassNotFoundException: cpw.mods.bootstraplauncher.BootstrapLauncher
Caused by: java.lang.module.FindException: Module cpw.mods.securejarhandler not found, required by cpw.mods.bootstraplauncher
java.lang.IllegalAccessException: class com.modrinth.theseus.MinecraftLaunch cannot access class cpw.mods.bootstraplauncher.BootstrapLauncher
```

## 这类日志属于什么

- 属于 Forge/NeoForge 安装不完整或启动器库路径错误。
- `BootstrapLauncher` 是 Forge 的启动入口；找不到它，游戏无法进入 mod 加载阶段。
- `module ... not found` 说明 `libraries` 中缺少 securejarhandler 等库。

## 可能原因

1. Forge/NeoForge 安装不完整。
2. `libraries` 被手动删除或版本不匹配。
3. 启动器使用了错误的版本/库路径。
4. 手动混装不同版本的 Forge 库。
5. 第三方启动器没有正确设置 module path。

## 日志定位

1. 看缺失的是 `BootstrapLauncher` 还是某个 module。
2. 检查 `libraries/cpw/mods` 下是否存在对应库。
3. 看启动器日志里的版本与库路径。
4. 确认是否最近手动改过 libraries。

## 排查步骤

1. 用启动器重新安装对应 Forge/NeoForge 版本。
2. 删除损坏版本的 libraries 后重装。
3. 不要手动复制其他整合包的库。
4. 换官方/整合包指定启动器测试。
5. 确认 Java 版本匹配。

## 解决方法

### 情况 A：安装不完整

重新安装，等待全部库下载完成。

### 情况 B：库缺失/混装

删除该版本 libraries，重新安装；不要手动补单个 jar。

### 情况 C：启动器问题

换用官方或整合包指定启动器。

## 还解决不了怎么办


请提供：Forge/NeoForge 版本、启动器、完整日志、`libraries/cpw/mods` 列表。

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

- [Forge/NeoForge 安装损坏或库冲突](/error/错误码/forge-install-corrupted)
- [启动器找不到游戏核心 jar（Invalid paths argument）](/error/错误码/ioexception)
- [Forge / NeoForge 模组加载失败](/error/错误码/mod-loading-failed)
