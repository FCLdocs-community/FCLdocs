---
title: "找不到文件（NoSuchFileException）"
fingerprint: "java.nio.file.NoSuchFileException: <path>"
aliases:
  - "Caused by: java.nio.file.NoSuchFileException: <path>"
  - "Caused by: java.nio.file.NoSuchFileException: <path> Files\\Microsoft\\jdk-#.#.#.#-hotspot\\conf\\security\\java.security"
  - "Caused by: java.nio.file.NoSuchFileException: <path> ATTACK"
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
mc_version: "1.7.10"
java_version: "17"
related_mods:
count: 58
confidence: "high"
status: "reviewed"
---

# 找不到文件（NoSuchFileException）

## 问题表现

日志里出现：

```text
java.nio.file.NoSuchFileException: D:\MC\...\config\jei\blacklist.cfg
Caused by: java.nio.file.NoSuchFileException: C:\Program Files\...\conf\security\java.security
```

## 这类日志属于什么

- 程序要读/写的文件不存在。
- 路径决定性质：`config/...` 多为配置未生成；`java.security` 多为 Java 安装损坏；模组 jar 路径多为文件缺失。

## 可能原因

1. 首次启动，配置文件还没生成。
2. 手动删除了配置/资源文件。
3. Java 安装不完整（缺 `java.security`）。
4. 模组 jar 被删除/移动。
5. 路径含中文/特殊字符导致找不到。

## 日志定位

1. 复制完整路径。
2. 判断是 config、Java 目录还是 mods 目录。
3. 看是 `Failed to load` 还是启动直接失败。

## 排查步骤

1. 配置类：让游戏重新生成，或手动创建空配置。
2. Java 类：重装 Java。
3. 模组类：重新下载模组。
4. 路径类：改用纯英文路径。

## 解决方法

### 情况 A：配置未生成

启动一次让游戏生成；或删除旧配置重建。

### 情况 B：Java 文件缺失

重装完整 64 位 Java 17/21，别用裁剪过的运行时。

### 情况 C：模组文件缺失

按缺失路径确认是哪个模组，重新下载完整 jar；别只补单个文件。

## 还解决不了怎么办


请提供：完整路径、是启动还是进游戏后、完整日志。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

