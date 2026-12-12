---
title: "启动器找不到游戏核心 jar（Invalid paths argument）"
fingerprint:
  - "Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [<path> <path>"
  - "Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [/storage/emulated/0/FCL/.minecraft/libraries/net/minecraft/client/1.20.1-.../client-1.20.1-...-srg.jar, ...]"
  - "caused by: java.io.ioexception: invalid paths argument, contained no existing paths: [/storage/emulated/0/fcl/.minecraft/libraries/net/minecraft/client/1.20.1-#"
  - "caused by: java.io.ioexception: invalid paths argument, contained no existing paths: [/storage/emulated/0/fcl/.minecraft/libraries/net/minecraftforge/fmlcore/1."
aliases:
  - "Caused by: java.io.IOException: Invalid paths argument, contained no existing paths:"
category: "file"
severity: "blocking"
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
count: 766
confidence: "high"
status: "reviewed"
---

# 启动器找不到游戏核心 jar（Invalid paths argument）

## 问题表现

启动即失败，日志里出现：

```text
Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [/storage/emulated/0/FCL/.minecraft/libraries/net/minecraft/client/1.20.1-.../client-1.20.1-...-srg.jar, ...]
```

错误信息会列出它期望存在的 jar 路径。

## 这类日志属于什么

- 属于启动器/版本文件不完整，不是模组冲突。
- 游戏启动需要 `libraries/net/minecraft/client/...` 下的客户端 jar；文件不存在时，Forge 的 securejarhandler 直接失败。
- 常见于手机启动器（FCL、Zalith 等）、下载中断、存储权限不足、手动清理 libraries。

## 可能原因

1. 版本下载不完整，客户端 jar 或 Forge 库缺失。
2. 启动器没有存储权限，无法读取/写入 `.minecraft/libraries`。
3. 手动删除了 libraries，或从别的设备复制了不完整的 `.minecraft`。
4. 启动器使用了错误的游戏目录/版本隔离路径。
5. 磁盘空间不足，文件写入失败。

## 日志定位

1. 复制 `contained no existing paths:` 后面的第一个路径。
2. 用文件管理器按这个路径检查文件是否真的存在。
3. 如果路径是 `/storage/emulated/0/...`，确认启动器有存储权限。
4. 看日志开头 `--gameDir`、`--version`，确认启动器实际使用的目录。

## 排查步骤

1. 在启动器里重新下载/修复该游戏版本，不要只复制 mods。
2. 检查设备剩余空间，至少留出几 GB。
3. 给启动器授予存储权限，然后重启启动器。
4. 如果刚迁移过 `.minecraft`，重新安装版本比手动补文件更可靠。
5. 确认启动器里选择的版本与整合包要求一致。

## 解决方法

### 情况 A：版本文件缺失

用启动器重新安装对应版本（Forge/NeoForge/Fabric 都要重新安装），让它自动补齐 `libraries`。

### 情况 B：权限/路径问题

授予存储权限，或把游戏目录放到启动器可访问的位置。不要使用被系统限制的目录。

### 情况 C：手动清理过 libraries

删除该版本的 `libraries` 后重新安装；不要只补单个 jar，依赖关系容易漏。

## 还解决不了怎么办


请提供：启动器名称与版本、完整日志、`--gameDir` 行、报错里缺失的完整路径、设备剩余空间。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 其他 IOException

如果日志不是 `Invalid paths argument`，而是 `Could not load image: Out of memory`、`Could not retrieve profile key pair` 等，请分别参考 [资源解析失败](/error/错误码/modelblockdefinition-missingvariantexception) 与账号认证相关页面；本页只负责启动器缺游戏核心 jar。

## 相关问题

- [Forge/NeoForge 安装损坏或库冲突](/error/错误码/forge-install-corrupted)
- [启动器找不到游戏（Cannot find launch target）](/error/错误码/launcher-game-not-found)
- [JVM 启动失败（参数 / 内存设置）](/error/错误码/jvm-option-invalid)
